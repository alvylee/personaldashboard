"""Offline unit tests for privacy-first check-ins and Private Gist persistence."""

from __future__ import annotations

import contextlib
import io
import json
import unittest
from pathlib import Path

from scripts.checkins.base import (
    detect_challenge_or_auth,
    parse_cookie_string,
    parse_secret_config,
    redact_secrets,
)
from scripts.checkins.browser_checkin import (
    DEFAULT_BUTTON_SELECTORS,
    is_excluded_button_text,
    merge_secret_with_override,
    run_generic_checkin,
)
from scripts.checkins.http_checkin import run_http_checkin
from scripts.run_checkins import (
    GIST_CHECKINS_FILENAME,
    GIST_CONFIG_FILENAME,
    compute_random_delay,
    format_anonymous_stdout,
    has_pending_services,
    main as run_checkins_main,
    read_checkin_config_from_gist,
    read_checkins_from_gist,
    run_all_checkins,
    write_checkins_to_gist,
)


class _MockHTTPResponse:
    def __init__(self, body: bytes, status: int = 200) -> None:
        self._body = body
        self.status = status

    def read(self) -> bytes:
        return self._body

    def __enter__(self) -> _MockHTTPResponse:
        return self

    def __exit__(self, *args) -> None:
        return None


class TestCheckins(unittest.TestCase):
    def test_compute_random_delay(self) -> None:
        self.assertEqual(compute_random_delay(60, 1500, skip_delay=True), 0)
        for _ in range(20):
            delay = compute_random_delay(60, 1500, skip_delay=False)
            self.assertGreaterEqual(delay, 60)
            self.assertLessEqual(delay, 1500)

    def test_parse_secret_config_json_and_raw_cookie(self) -> None:
        raw_cookie = "session_id=abc123456; token=xyz987654"
        parsed_raw = parse_secret_config(raw_cookie)
        self.assertEqual(parsed_raw["mode"], "playwright")
        self.assertEqual(parsed_raw["cookie"], raw_cookie)

        json_secret = json.dumps(
            {
                "mode": "http",
                "name": "Private Mall",
                "url": "https://secret-shop.example/api/checkin",
            }
        )
        parsed_json = parse_secret_config(json_secret)
        self.assertEqual(parsed_json["mode"], "http")
        self.assertEqual(parsed_json["name"], "Private Mall")
        self.assertEqual(parsed_json["url"], "https://secret-shop.example/api/checkin")

    def test_redact_secrets(self) -> None:
        cookie = "sid=super_secret_cookie_value_999; other=val_123456"
        raw = f"Request failed with Cookie: {cookie} and super_secret_cookie_value_999"
        redacted = redact_secrets(raw, [cookie])
        self.assertNotIn("super_secret_cookie_value_999", redacted)
        self.assertIn("***REDACTED***", redacted)

    def test_http_checkin_outcomes(self) -> None:
        svc = {"id": "service_1", "name": "自动打卡服务 1", "url": ""}
        secret = {"mode": "http", "url": "https://example.com/api/checkin", "cookie": "sid=secret123"}

        res_ok = run_http_checkin(
            svc,
            secret,
            requester=lambda *a: (200, "https://example.com/api/checkin", '{"success": true, "message": "签到成功 +10"}'),
        )
        self.assertEqual(res_ok.status, "success")

        res_already = run_http_checkin(
            svc,
            secret,
            requester=lambda *a: (200, "https://example.com/api/checkin", '{"code": 1, "msg": "今日已签到"}'),
        )
        self.assertEqual(res_already.status, "already_checked_in")

        res_401 = run_http_checkin(
            svc,
            secret,
            requester=lambda *a: (401, "https://example.com/api/checkin", "Unauthorized"),
        )
        self.assertEqual(res_401.status, "auth_expired")

        res_redirect = run_http_checkin(
            svc,
            secret,
            requester=lambda *a: (200, "https://example.com/login", "Please sign in"),
        )
        self.assertEqual(res_redirect.status, "auth_expired")

        res_captcha = run_http_checkin(
            svc,
            secret,
            requester=lambda *a: (200, "https://example.com/api/checkin", '<div class="cf-turnstile"></div>'),
        )
        self.assertEqual(res_captcha.status, "manual_required")

    def test_generic_runner_unconfigured_http_and_playwright_validation(self) -> None:
        svc = {
            "id": "service_1",
            "name": "自动打卡服务 1",
            "type": "generic",
            "url": "",
            "secret_env": "CHECKIN_SERVICE_1_SECRET",
        }
        res_unconf = run_generic_checkin(svc, raw_secret="")
        self.assertEqual(res_unconf.status, "not_configured")
        self.assertEqual(res_unconf.service_name, "自动打卡服务 1")

        # HTTP mode reads private name + url from encrypted secret
        secret_json = json.dumps(
            {
                "mode": "http",
                "name": "私密积分商城",
                "url": "https://private-target.example/api/shop/checkin",
                "method": "POST",
                "cookie": "session=my_secret_token_12345",
            }
        )
        captured_headers = {}

        def fake_requester(method, url, headers, body):
            captured_headers.update(headers)
            return 200, url, '{"ok": true, "message": "签到成功"}'

        res_ok = run_generic_checkin(svc, raw_secret=secret_json, requester=fake_requester)
        self.assertEqual(res_ok.status, "success")
        self.assertEqual(res_ok.service_name, "私密积分商城")
        self.assertEqual(captured_headers.get("Referer"), "https://private-target.example/")
        self.assertEqual(captured_headers.get("Cookie"), "session=my_secret_token_12345")

        # Playwright mode requires URL inside secret when public config url is empty
        res_missing_url = run_generic_checkin(svc, raw_secret="session=only_cookie_12345")
        self.assertEqual(res_missing_url.status, "not_configured")

    def test_gist_read_and_write_roundtrip(self) -> None:
        sample_payload = {
            "updated_at": "2026-12-12T00:15:00+08:00",
            "private_mode": True,
            "services": {"service_1": {"name": "私密站点", "last_status": "success"}},
            "history": [],
        }

        def fake_read_opener(req, timeout=15):
            self.assertEqual(req.get_method(), "GET")
            self.assertIn("Bearer tok_abc", req.headers["Authorization"])
            gist_body = {
                "files": {
                    GIST_CHECKINS_FILENAME: {
                        "content": json.dumps(sample_payload)
                    }
                }
            }
            return _MockHTTPResponse(json.dumps(gist_body).encode("utf-8"))

        loaded = read_checkins_from_gist("tok_abc", "gist_123", opener=fake_read_opener)
        self.assertEqual(loaded["services"]["service_1"]["name"], "私密站点")

        captured = {}

        def fake_write_opener(req, timeout=15):
            captured["method"] = req.get_method()
            captured["body"] = json.loads(req.data.decode("utf-8"))
            return _MockHTTPResponse(b"{}", status=200)

        ok = write_checkins_to_gist("tok_abc", "gist_123", sample_payload, opener=fake_write_opener)
        self.assertTrue(ok)
        self.assertEqual(captured["method"], "PATCH")
        self.assertIn(GIST_CHECKINS_FILENAME, captured["body"]["files"])

    def test_run_all_checkins_retention_and_anonymous_stdout(self) -> None:
        config = {
            "timezone": "Asia/Shanghai",
            "random_delay_min_seconds": 60,
            "random_delay_max_seconds": 1500,
            "history_limit": 30,
            "services": [
                {
                    "id": "service_1",
                    "name": "自动打卡服务 1",
                    "type": "generic",
                    "url": "",
                    "enabled": True,
                    "secret_env": "CHECKIN_SERVICE_1_SECRET",
                }
            ],
        }
        existing = {
            "history": [
                {
                    "service_id": "service_1",
                    "service_name": "TopSecretServiceName",
                    "status": "success",
                    "message": f"old-{i}",
                    "ran_at": "2026-12-01T00:10:00+08:00",
                    "duration_ms": 100,
                    "mode": "http",
                }
                for i in range(30)
            ]
        }

        secret_json = json.dumps(
            {
                "mode": "http",
                "name": "TopSecretServiceName",
                "url": "https://super-secret-domain.example/checkin",
                "cookie": "sid=super_secret_cookie_999",
            }
        )

        buf = io.StringIO()
        with contextlib.redirect_stdout(buf):
            payload = run_all_checkins(
                config=config,
                existing_data=existing,
                env={"CHECKIN_SERVICE_1_SECRET": secret_json},
                skip_delay=True,
                requester=lambda *a: (200, "https://super-secret-domain.example/checkin", '{"success": true, "message": "SecretRewardMsg"}'),
            )
            for line in format_anonymous_stdout(payload["history"], len(payload["services"])):
                print(line)

        stdout_text = buf.getvalue()
        self.assertNotIn("TopSecretServiceName", stdout_text)
        self.assertNotIn("super-secret-domain.example", stdout_text)
        self.assertNotIn("super_secret_cookie_999", stdout_text)
        self.assertNotIn("SecretRewardMsg", stdout_text)
        self.assertIn("service_1: status=success", stdout_text)

        self.assertEqual(len(payload["history"]), 30)
        self.assertEqual(payload["services"]["service_1"]["name"], "TopSecretServiceName")
        self.assertEqual(payload["services"]["service_1"]["url"], "https://super-secret-domain.example/checkin")

    def test_cookie_prefixes_and_nextjs_auth_detection(self) -> None:
        cookies = parse_cookie_string(
            "__Host-next-auth.csrf-token=tok1; __Secure-next-auth.session-token=sess2; theme=light",
            url="https://example.com/shop",
        )
        by_name = {c["name"]: c for c in cookies}
        self.assertEqual(by_name["__Host-next-auth.csrf-token"]["url"], "https://example.com/")
        self.assertTrue(by_name["__Host-next-auth.csrf-token"]["secure"])
        self.assertNotIn("domain", by_name["__Host-next-auth.csrf-token"])

        self.assertEqual(by_name["__Secure-next-auth.session-token"]["domain"], "example.com")
        self.assertTrue(by_name["__Secure-next-auth.session-token"]["secure"])
        self.assertEqual(by_name["theme"]["path"], "/")

        auth_res = detect_challenge_or_auth(
            200,
            "https://example.com/shop",
            "Get 15 Hearts When You Register! Please register or login 请注册或登录",
        )
        self.assertIsNotNone(auth_res)
        self.assertEqual(auth_res[0], "auth_expired")

    def test_dynamic_button_selector_priority_and_exclusions(self) -> None:
        self.assertLess(
            DEFAULT_BUTTON_SELECTORS.index("button:has-text('每日签到')"),
            DEFAULT_BUTTON_SELECTORS.index("button:has-text('签到')"),
        )
        self.assertTrue(is_excluded_button_text("查看连续签到学分规则"))
        self.assertFalse(is_excluded_button_text("每日签到 (+100 )"))

    def test_cookie_header_prefix_stripping_and_html_script_isolation(self) -> None:
        cookies = parse_cookie_string(
            "Cookie: __Secure-sess=abc123; theme=dark",
            url="https://example.com/shop",
        )
        names = [c["name"] for c in cookies]
        self.assertEqual(names, ["__Secure-sess", "theme"])

        # Auth keywords inside Next.js <script> HTML must not trigger false-positive auth_expired
        res_none = detect_challenge_or_auth(
            200,
            "https://example.com/shop",
            body_text="开始你的连续签到 每日签到 (+100)",
            html_text='<script>{"err":"unauthorized","msg":"请注册或登录"}</script>',
        )
        self.assertIsNone(res_none)

        # CAPTCHA markers inside HTML still trigger manual_required
        res_captcha = detect_challenge_or_auth(
            200,
            "https://example.com/shop",
            body_text="Loading...",
            html_text='<div class="cf-turnstile"></div>',
        )
        self.assertIsNotNone(res_captcha)
        self.assertEqual(res_captcha[0], "manual_required")

        # Visible expired keyword reports matched keyword in message
        res_visible = detect_challenge_or_auth(
            200,
            "https://example.com/shop",
            body_text="请注册或登录",
        )
        self.assertIsNotNone(res_visible)
        self.assertEqual(res_visible[0], "auth_expired")
        self.assertIn("请注册或登录", res_visible[1])

    def test_disabled_slot_auto_enables_when_secret_present(self) -> None:
        config = {
            "timezone": "Asia/Shanghai",
            "random_delay_min_seconds": 60,
            "random_delay_max_seconds": 1500,
            "history_limit": 30,
            "services": [
                {
                    "id": "service_2",
                    "name": "自动打卡服务 2",
                    "type": "generic",
                    "url": "",
                    "enabled": False,
                    "secret_env": "CHECKIN_SERVICE_2_SECRET",
                }
            ],
        }

        payload_empty = run_all_checkins(
            config=config,
            existing_data={"services": {"service_2": {"id": "service_2", "name": "stale"}}},
            env={},
            skip_delay=True,
        )
        self.assertNotIn("service_2", payload_empty["services"])
        self.assertEqual(len(payload_empty["history"]), 0)

        secret_json = json.dumps(
            {
                "mode": "http",
                "name": "第二服务",
                "url": "https://second.example/api/checkin",
                "cookie": "sid=tok_second_123",
            }
        )
        payload_active = run_all_checkins(
            config=config,
            env={"CHECKIN_SERVICE_2_SECRET": secret_json},
            skip_delay=True,
            requester=lambda *a: (200, "https://second.example/api/checkin", '{"success": true, "message": "签到成功"}'),
        )
        self.assertTrue(payload_active["services"]["service_2"]["enabled"])
        self.assertEqual(payload_active["services"]["service_2"]["last_status"], "success")
        self.assertEqual(payload_active["services"]["service_2"]["name"], "第二服务")
        self.assertEqual(len(payload_active["history"]), 1)

    def test_private_gist_config_override_and_pause(self) -> None:
        cfg_payload = {"service_1": {"name": "改名后的服务", "button_text": "立即领取", "enabled": True}}

        def fake_cfg_opener(req, timeout=15):
            gist_body = {
                "files": {
                    GIST_CONFIG_FILENAME: {
                        "content": json.dumps(cfg_payload)
                    }
                }
            }
            return _MockHTTPResponse(json.dumps(gist_body).encode("utf-8"))

        loaded_cfg = read_checkin_config_from_gist("tok_abc", "gist_123", opener=fake_cfg_opener)
        self.assertEqual(loaded_cfg["service_1"]["name"], "改名后的服务")

        merged = merge_secret_with_override(
            {
                "mode": "http",
                "name": "旧名称",
                "url": "https://shop.example/api",
                "cookie": "sid=keep_me_secret",
                "headers": {"X-Custom": "1"},
                "body": "{}",
            },
            {"name": "新名称", "button_text": "新按钮"},
        )
        self.assertEqual(merged["name"], "新名称")
        self.assertEqual(merged["button_text"], "新按钮")
        self.assertEqual(merged["cookie"], "sid=keep_me_secret")
        self.assertEqual(merged["headers"], {"X-Custom": "1"})

        # Pausing via Private Gist override skips execution cleanly
        config = {
            "timezone": "Asia/Shanghai",
            "random_delay_min_seconds": 60,
            "random_delay_max_seconds": 1500,
            "history_limit": 30,
            "services": [
                {
                    "id": "service_1",
                    "name": "自动打卡服务 1",
                    "type": "generic",
                    "url": "",
                    "enabled": True,
                    "secret_env": "CHECKIN_SERVICE_1_SECRET",
                }
            ],
        }
        called = []
        paused_payload = run_all_checkins(
            config=config,
            env={"CHECKIN_SERVICE_1_SECRET": json.dumps({"mode": "http", "url": "https://x.example", "cookie": "a=b"})},
            skip_delay=True,
            private_overrides={"service_1": {"enabled": False, "name": "暂时关闭的商城"}},
            requester=lambda *a: called.append(a) or (200, "", "{}"),
        )
        self.assertEqual(called, [])
        self.assertEqual(paused_payload["services"]["service_1"]["last_status"], "paused")
        self.assertFalse(paused_payload["services"]["service_1"]["enabled"])
        self.assertEqual(paused_payload["services"]["service_1"]["name"], "暂时关闭的商城")
        self.assertEqual(len(paused_payload["history"]), 0)

    def test_seed_checkins_json_is_private_placeholder(self) -> None:
        seed_path = Path(__file__).resolve().parent.parent / "docs" / "data" / "checkins.json"
        data = json.loads(seed_path.read_text(encoding="utf-8"))
        self.assertTrue(data.get("private_mode"))
        self.assertNotIn("history", data)
        self.assertNotIn("services", data)

    def test_no_private_site_leaked_in_repo(self) -> None:
        root = Path(__file__).resolve().parent.parent
        forbidden = "".join(["luke", "academy"])
        for path in root.rglob("*"):
            if path.is_file() and ".git" not in path.parts and "__pycache__" not in path.parts:
                content = path.read_text(encoding="utf-8", errors="ignore").lower()
                self.assertNotIn(forbidden, content, f"Leaked private target string in {path}")

    def test_skip_if_done_today_idempotency_and_retry(self) -> None:
        config = {
            "timezone": "Asia/Shanghai",
            "random_delay_min_seconds": 60,
            "random_delay_max_seconds": 120,
            "history_limit": 30,
            "services": [
                {
                    "id": "service_1",
                    "name": "服务1",
                    "type": "generic",
                    "url": "",
                    "enabled": True,
                    "secret_env": "CHECKIN_SERVICE_1_SECRET",
                },
                {
                    "id": "service_2",
                    "name": "服务2",
                    "type": "generic",
                    "url": "",
                    "enabled": False,
                    "secret_env": "CHECKIN_SERVICE_2_SECRET",
                },
            ],
        }
        env = {
            "CHECKIN_SERVICE_1_SECRET": json.dumps(
                {"mode": "http", "name": "服务1", "url": "https://one.example/api", "cookie": "sid=1"}
            ),
            "CHECKIN_SERVICE_2_SECRET": json.dumps(
                {"mode": "http", "name": "服务2", "url": "https://two.example/api", "cookie": "sid=2"}
            ),
        }
        existing_done = {
            "services": {
                "service_1": {
                    "id": "service_1",
                    "name": "服务1",
                    "last_status": "success",
                    "last_message": "签到成功",
                    "last_ran_at": "2026-12-13T00:15:00+08:00",
                },
                "service_2": {
                    "id": "service_2",
                    "name": "服务2",
                    "last_status": "already_checked_in",
                    "last_message": "今日已签到",
                    "last_ran_at": "2026-12-13T00:16:00+08:00",
                },
            },
            "history": [{"service_id": "service_1", "status": "success"}],
        }

        http_calls: list[str] = []
        sleeps: list[float] = []

        def fake_requester(method: str, url: str, *args, **kwargs):
            http_calls.append(url)
            return (200, url, '{"success": true}')

        # 1) All active services already done today -> skip HTTP calls & skip sleep
        res_skip = run_all_checkins(
            config=config,
            existing_data=existing_done,
            env=env,
            skip_delay=False,
            skip_if_done_today=True,
            today_cst="2026-12-13",
            sleep_fn=lambda s: sleeps.append(s),
            requester=fake_requester,
        )
        self.assertTrue(res_skip["skipped_all_done_today"])
        self.assertEqual(res_skip["executed_count"], 0)
        self.assertEqual(res_skip["last_delay_seconds"], 0)
        self.assertEqual(http_calls, [])
        self.assertEqual(sleeps, [])
        self.assertEqual(len(res_skip["history"]), 1)

        # 2) service_1 done today, service_2 failed earlier -> retry only service_2
        partial_data = {
            "services": {
                "service_1": existing_done["services"]["service_1"],
                "service_2": {
                    "id": "service_2",
                    "name": "服务2",
                    "last_status": "failed",
                    "last_message": "临时超时",
                    "last_ran_at": "2026-12-13T00:16:00+08:00",
                },
            },
            "history": [],
        }
        http_calls.clear()
        res_partial = run_all_checkins(
            config=config,
            existing_data=partial_data,
            env=env,
            skip_delay=True,
            skip_if_done_today=True,
            today_cst="2026-12-13",
            requester=fake_requester,
        )
        self.assertFalse(res_partial["skipped_all_done_today"])
        self.assertEqual(res_partial["executed_count"], 1)
        self.assertEqual(http_calls, ["https://two.example/api"])
        self.assertEqual(res_partial["services"]["service_1"]["last_ran_at"], "2026-12-13T00:15:00+08:00")
        self.assertEqual(res_partial["services"]["service_2"]["last_status"], "success")

        # 3) Manual run (skip_if_done_today=False) runs all enabled even when done today
        http_calls.clear()
        res_manual = run_all_checkins(
            config=config,
            existing_data=existing_done,
            env=env,
            skip_delay=True,
            skip_if_done_today=False,
            today_cst="2026-12-13",
            requester=fake_requester,
        )
        self.assertFalse(res_manual["skipped_all_done_today"])
        self.assertEqual(res_manual["executed_count"], 2)
        self.assertEqual(http_calls, ["https://one.example/api", "https://two.example/api"])

    def test_has_pending_services_and_check_pending_cli(self) -> None:
        import os
        import tempfile
        from scripts.checkins.base import now_cst_iso

        today_cst = now_cst_iso()[:10]
        config = {
            "timezone": "Asia/Shanghai",
            "random_delay_min_seconds": 30,
            "random_delay_max_seconds": 600,
            "history_limit": 30,
            "services": [
                {
                    "id": "service_1",
                    "name": "服务1",
                    "type": "generic",
                    "url": "",
                    "enabled": True,
                    "secret_env": "CHECKIN_SERVICE_1_SECRET",
                },
                {
                    "id": "service_2",
                    "name": "服务2",
                    "type": "generic",
                    "url": "",
                    "enabled": False,
                    "secret_env": "CHECKIN_SERVICE_2_SECRET",
                },
            ],
        }

        done_data = {
            "services": {
                "service_1": {
                    "id": "service_1",
                    "last_status": "success",
                    "last_ran_at": f"{today_cst}T00:15:00+08:00",
                }
            }
        }
        self.assertFalse(
            has_pending_services(config=config, existing_data=done_data, env={}, today_cst=today_cst)
        )

        yesterday_data = {
            "services": {
                "service_1": {
                    "id": "service_1",
                    "last_status": "success",
                    "last_ran_at": "2020-01-01T00:15:00+08:00",
                }
            }
        }
        self.assertTrue(
            has_pending_services(config=config, existing_data=yesterday_data, env={}, today_cst=today_cst)
        )

        failed_data = {
            "services": {
                "service_1": {
                    "id": "service_1",
                    "last_status": "failed",
                    "last_ran_at": f"{today_cst}T00:15:00+08:00",
                }
            }
        }
        self.assertTrue(
            has_pending_services(config=config, existing_data=failed_data, env={}, today_cst=today_cst)
        )

        # CLI --check-pending with local JSON output file & no Gist env vars
        with tempfile.TemporaryDirectory() as tmp:
            tmp_dir = Path(tmp)
            cfg_path = tmp_dir / "checkins.json"
            out_path = tmp_dir / "state.json"
            cfg_path.write_text(json.dumps(config), encoding="utf-8")

            prev_tok = os.environ.pop("SYNC_GIST_TOKEN", None)
            prev_id = os.environ.pop("SYNC_GIST_ID", None)
            try:
                out_path.write_text(json.dumps(done_data), encoding="utf-8")
                buf_done = io.StringIO()
                with contextlib.redirect_stdout(buf_done):
                    rc1 = run_checkins_main(["--check-pending", "--config", str(cfg_path), "--output", str(out_path)])
                self.assertEqual(rc1, 0)
                self.assertEqual(buf_done.getvalue().strip(), "pending=false")

                out_path.write_text(json.dumps(failed_data), encoding="utf-8")
                buf_pending = io.StringIO()
                with contextlib.redirect_stdout(buf_pending):
                    rc2 = run_checkins_main(["--check-pending", "--config", str(cfg_path), "--output", str(out_path)])
                self.assertEqual(rc2, 0)
                self.assertEqual(buf_pending.getvalue().strip(), "pending=true")
            finally:
                if prev_tok is not None:
                    os.environ["SYNC_GIST_TOKEN"] = prev_tok
                if prev_id is not None:
                    os.environ["SYNC_GIST_ID"] = prev_id


if __name__ == "__main__":
    unittest.main()
