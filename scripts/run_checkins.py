"""Orchestrate scheduled or manual daily check-ins and persist results to Private Gist."""

from __future__ import annotations

import argparse
import json
import os
import random
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any, Callable

# Ensure direct execution `python scripts/run_checkins.py` can import `scripts.*`
ROOT_DIR = Path(__file__).resolve().parent.parent
if str(ROOT_DIR) not in sys.path:
    sys.path.insert(0, str(ROOT_DIR))

from scripts.checkins.base import (  # noqa: E402
    CheckinResult,
    now_cst_iso,
    parse_secret_config,
    redact_secrets,
)
from scripts.checkins.browser_checkin import (  # noqa: E402
    merge_secret_with_override,
    run_generic_checkin,
)
from scripts.checkins.http_checkin import default_http_request  # noqa: E402

DEFAULT_CONFIG_PATH = ROOT_DIR / "config" / "checkins.json"
GIST_CHECKINS_FILENAME = "daily_hub_checkins.json"
GIST_CONFIG_FILENAME = "daily_hub_checkin_config.json"
ALERT_STATUSES = {"auth_expired", "manual_required", "failed"}
DONE_STATUSES = {"success", "already_checked_in"}


def is_service_done_today(existing_service: dict[str, Any] | None, today_cst: str) -> bool:
    """Return True if a service already completed successfully on the given CST date (YYYY-MM-DD)."""
    if not isinstance(existing_service, dict):
        return False
    return (
        existing_service.get("last_status") in DONE_STATUSES
        and str(existing_service.get("last_ran_at") or "").startswith(today_cst)
    )


def compute_random_delay(min_seconds: int, max_seconds: int, skip_delay: bool) -> int:
    """Return random jitter delay in seconds, or 0 when skipped."""
    if skip_delay:
        return 0
    low = max(0, int(min_seconds))
    high = max(low, int(max_seconds))
    return random.randint(low, high)


def _read_gist_json_file(
    token: str,
    gist_id: str,
    filename: str,
    opener: Callable[..., Any] = urllib.request.urlopen,
) -> dict[str, Any]:
    """Read a JSON file from a Private GitHub Gist."""
    clean_token = (token or "").strip()
    clean_id = (gist_id or "").strip()
    if not clean_token or not clean_id:
        return {}

    req = urllib.request.Request(
        f"https://api.github.com/gists/{urllib.parse.quote(clean_id)}",
        headers={
            "Accept": "application/vnd.github+json",
            "Authorization": f"Bearer {clean_token}",
            "X-GitHub-Api-Version": "2022-11-28",
        },
        method="GET",
    )
    try:
        with opener(req, timeout=15) as resp:
            data = json.loads(resp.read().decode("utf-8"))
        file_obj = (data.get("files") or {}).get(filename)
        if not file_obj or not file_obj.get("content"):
            return {}
        parsed = json.loads(file_obj["content"])
        return parsed if isinstance(parsed, dict) else {}
    except Exception:  # noqa: BLE001
        return {}


def read_checkins_from_gist(
    token: str,
    gist_id: str,
    opener: Callable[..., Any] = urllib.request.urlopen,
) -> dict[str, Any]:
    """Read private check-in state and history from a Private GitHub Gist."""
    return _read_gist_json_file(token, gist_id, GIST_CHECKINS_FILENAME, opener=opener)


def read_checkin_config_from_gist(
    token: str,
    gist_id: str,
    opener: Callable[..., Any] = urllib.request.urlopen,
) -> dict[str, Any]:
    """Read web-edited private service overrides from a Private GitHub Gist."""
    return _read_gist_json_file(token, gist_id, GIST_CONFIG_FILENAME, opener=opener)


def write_checkins_to_gist(
    token: str,
    gist_id: str,
    payload: dict[str, Any],
    opener: Callable[..., Any] = urllib.request.urlopen,
) -> bool:
    """Persist private check-in status and 30-day history to a Private GitHub Gist."""
    clean_token = (token or "").strip()
    clean_id = (gist_id or "").strip()
    if not clean_token or not clean_id:
        return False

    body = json.dumps(
        {
            "files": {
                GIST_CHECKINS_FILENAME: {
                    "content": json.dumps(payload, ensure_ascii=False, indent=2) + "\n"
                }
            }
        },
        ensure_ascii=False,
    ).encode("utf-8")

    req = urllib.request.Request(
        f"https://api.github.com/gists/{urllib.parse.quote(clean_id)}",
        data=body,
        headers={
            "Accept": "application/vnd.github+json",
            "Authorization": f"Bearer {clean_token}",
            "Content-Type": "application/json",
            "X-GitHub-Api-Version": "2022-11-28",
        },
        method="PATCH",
    )
    try:
        with opener(req, timeout=15) as resp:
            return 200 <= getattr(resp, "status", 200) < 300
    except Exception:  # noqa: BLE001
        return False


def send_failure_notification(webhook_url: str, failed_results: list[CheckinResult]) -> bool:
    """Send a sanitized failure/expiration alert to Bark or a generic JSON webhook."""
    url = (webhook_url or "").strip()
    if not url or not failed_results:
        return False

    summary_lines = [
        f"- {r.service_name} ({r.status}): {redact_secrets(r.message)}"
        for r in failed_results
    ]
    title = "个人每日入口：自动打卡需要处理"
    content = "\n".join(summary_lines)

    try:
        if "api.day.app" in url:
            base = url.rstrip("/")
            bark_url = f"{base}/{urllib.parse.quote(title)}/{urllib.parse.quote(content)}"
            req = urllib.request.Request(bark_url, method="GET")
            with urllib.request.urlopen(req, timeout=10):
                return True

        payload = json.dumps(
            {
                "title": title,
                "content": content,
                "text": f"{title}\n{content}",
                "msg_type": "text",
            },
            ensure_ascii=False,
        ).encode("utf-8")
        req = urllib.request.Request(
            url,
            data=payload,
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=10):
            return True
    except Exception:  # noqa: BLE001
        print("[run_checkins] Webhook notification delivery failed.")
        return False


def execute_service(
    service_cfg: dict[str, Any],
    env: dict[str, str] | None = None,
    requester: Callable[..., tuple[int, str, str]] = default_http_request,
    override_cfg: dict[str, Any] | None = None,
) -> CheckinResult:
    """Dispatch a single service config to the generic secret-driven runner."""
    env_map = env if env is not None else os.environ
    secret_env = str(service_cfg.get("secret_env") or "")
    raw_secret = env_map.get(secret_env, "") if secret_env else ""
    return run_generic_checkin(
        service_cfg,
        raw_secret=raw_secret,
        requester=requester,
        override_cfg=override_cfg,
    )


def _plan_service_executions(
    config: dict[str, Any],
    existing_services: dict[str, Any],
    env_map: dict[str, str],
    overrides_map: dict[str, Any],
    target_service: str = "",
    skip_if_done_today: bool = False,
    today_cst: str | None = None,
    mutate_services: bool = True,
) -> tuple[list[tuple[dict[str, Any], dict[str, Any], Any, str, str]], int]:
    """Collect services that need execution after applying pause, target, and daily done filters."""
    resolved_today = (today_cst or now_cst_iso()[:10]).strip()
    services_cfg = config.get("services") or []
    pending_services: list[tuple[dict[str, Any], dict[str, Any], Any, str, str]] = []
    skipped_done_count = 0

    for svc in services_cfg:
        svc_id = svc["id"]
        if target_service and svc_id != target_service:
            continue

        secret_env = str(svc.get("secret_env") or "")
        raw_secret = (env_map.get(secret_env) or "").strip() if secret_env else ""
        override_cfg = overrides_map.get(svc_id) if isinstance(overrides_map.get(svc_id), dict) else {}

        base_enabled = bool(svc.get("enabled", True)) or bool(raw_secret)
        override_enabled = override_cfg.get("enabled")

        # Unconfigured reserved slot with no override -> keep clean by omitting stale card
        if not base_enabled and not override_cfg and not target_service:
            if mutate_services:
                existing_services.pop(svc_id, None)
            continue

        parsed_secret = parse_secret_config(raw_secret)
        effective_cfg = merge_secret_with_override(parsed_secret, override_cfg)
        private_name = str(effective_cfg.get("name") or svc["name"]).strip() or svc["name"]
        private_url = str(effective_cfg.get("url") or svc.get("url") or "").strip()

        if override_enabled is False and not target_service:
            if mutate_services:
                existing_services[svc_id] = {
                    "id": svc_id,
                    "secret_env": secret_env,
                    "name": private_name,
                    "url": private_url,
                    "enabled": False,
                    "schedule_desc": svc.get("schedule_desc", ""),
                    "last_status": "paused",
                    "last_message": "已在网页端暂停自动执行",
                    "last_ran_at": existing_services.get(svc_id, {}).get("last_ran_at", ""),
                    "mode": "paused",
                }
            continue

        if (
            skip_if_done_today
            and not target_service
            and is_service_done_today(existing_services.get(svc_id), resolved_today)
        ):
            skipped_done_count += 1
            continue

        pending_services.append((svc, override_cfg, override_enabled, secret_env, private_url))

    return pending_services, skipped_done_count


def has_pending_services(
    config: dict[str, Any],
    existing_data: dict[str, Any] | None = None,
    env: dict[str, str] | None = None,
    private_overrides: dict[str, Any] | None = None,
    today_cst: str | None = None,
) -> bool:
    """Return True if at least one enabled, non-paused service has not succeeded today (CST)."""
    env_map = env if env is not None else os.environ
    existing_services = dict((existing_data or {}).get("services") or {})
    overrides_map = private_overrides if isinstance(private_overrides, dict) else {}
    pending_services, _ = _plan_service_executions(
        config=config,
        existing_services=existing_services,
        env_map=env_map,
        overrides_map=overrides_map,
        skip_if_done_today=True,
        today_cst=today_cst,
        mutate_services=False,
    )
    return bool(pending_services)


def run_all_checkins(
    config: dict[str, Any],
    existing_data: dict[str, Any] | None = None,
    env: dict[str, str] | None = None,
    target_service: str = "",
    skip_delay: bool = False,
    delay_seconds_override: int | None = None,
    requester: Callable[..., tuple[int, str, str]] = default_http_request,
    sleep_fn: Callable[[float], None] = time.sleep,
    private_overrides: dict[str, Any] | None = None,
    skip_if_done_today: bool = False,
    today_cst: str | None = None,
) -> dict[str, Any]:
    """Run enabled check-ins and merge results into private status + bounded history."""
    env_map = env if env is not None else os.environ
    history_limit = int(config.get("history_limit", 30))

    existing_services = dict((existing_data or {}).get("services") or {})
    existing_history = list((existing_data or {}).get("history") or [])
    overrides_map = private_overrides if isinstance(private_overrides, dict) else {}

    pending_services, skipped_done_count = _plan_service_executions(
        config=config,
        existing_services=existing_services,
        env_map=env_map,
        overrides_map=overrides_map,
        target_service=target_service,
        skip_if_done_today=skip_if_done_today,
        today_cst=today_cst,
        mutate_services=True,
    )

    if skip_if_done_today and not target_service and skipped_done_count > 0 and not pending_services:
        return {
            "updated_at": now_cst_iso(),
            "private_mode": True,
            "timezone": config.get("timezone", "Asia/Shanghai"),
            "last_delay_seconds": 0,
            "services": existing_services,
            "history": existing_history,
            "skipped_all_done_today": True,
            "executed_count": 0,
        }

    if delay_seconds_override is not None:
        delay_seconds = max(0, int(delay_seconds_override))
    else:
        delay_seconds = compute_random_delay(
            int(config.get("random_delay_min_seconds", 60)),
            int(config.get("random_delay_max_seconds", 1500)),
            skip_delay=skip_delay,
        )

    if delay_seconds > 0:
        print(f"[run_checkins] CST {now_cst_iso()} waiting {delay_seconds}s random jitter...")
        sleep_fn(delay_seconds)

    new_results: list[CheckinResult] = []
    for svc, override_cfg, override_enabled, secret_env, private_url in pending_services:
        svc_id = svc["id"]
        result = execute_service(svc, env=env_map, requester=requester, override_cfg=override_cfg)
        new_results.append(result)
        existing_services[svc_id] = {
            "id": svc_id,
            "secret_env": secret_env,
            "name": result.service_name,
            "url": private_url,
            "enabled": True if override_enabled is None else bool(override_enabled),
            "schedule_desc": svc.get("schedule_desc", ""),
            "last_status": result.status,
            "last_message": result.message,
            "last_ran_at": result.ran_at,
            "duration_ms": result.duration_ms,
            "mode": result.mode,
            "http_status": result.http_status,
        }

    new_history_entries = [r.to_dict() for r in new_results]
    merged_history = (new_history_entries + existing_history)[:history_limit]

    alert_results = [r for r in new_results if r.status in ALERT_STATUSES]
    webhook_url = env_map.get("NOTIFY_WEBHOOK_URL", "")
    if webhook_url and alert_results:
        send_failure_notification(webhook_url, alert_results)

    return {
        "updated_at": now_cst_iso(),
        "private_mode": True,
        "timezone": config.get("timezone", "Asia/Shanghai"),
        "last_delay_seconds": delay_seconds,
        "services": existing_services,
        "history": merged_history,
        "skipped_all_done_today": False,
        "executed_count": len(new_results),
    }


def format_anonymous_stdout(results_history: list[dict[str, Any]], count: int) -> list[str]:
    """Build sanitized log lines safe for public GitHub Actions stdout (no URLs or names)."""
    lines: list[str] = []
    for entry in results_history[:count]:
        lines.append(
            f"[run_checkins] {entry['service_id']}: status={entry['status']} "
            f"mode={entry.get('mode', '-')} (details saved privately)"
        )
    return lines


def main(argv: list[str] | None = None) -> int:
    """CLI entrypoint for scheduled or manual check-in runs."""
    parser = argparse.ArgumentParser(description="Run configured daily check-in services.")
    parser.add_argument("--config", type=Path, default=DEFAULT_CONFIG_PATH)
    parser.add_argument("--output", type=Path, default=None)
    parser.add_argument("--service", type=str, default=os.environ.get("TARGET_SERVICE", ""))
    parser.add_argument(
        "--skip-delay",
        action="store_true",
        default=os.environ.get("SKIP_RANDOM_DELAY", "").lower() in {"1", "true", "yes"},
    )
    parser.add_argument(
        "--skip-if-done-today",
        action="store_true",
        default=os.environ.get("SKIP_IF_DONE_TODAY", "").lower() in {"1", "true", "yes"},
    )
    parser.add_argument(
        "--check-pending",
        action="store_true",
        help="Only check if any enabled service still needs check-in today (prints pending=true|false).",
    )
    args = parser.parse_args(argv)

    config = json.loads(args.config.read_text(encoding="utf-8"))
    gist_token = os.environ.get("SYNC_GIST_TOKEN", "").strip()
    gist_id = os.environ.get("SYNC_GIST_ID", "").strip()

    existing_data: dict[str, Any] = {}
    private_overrides: dict[str, Any] = {}
    if gist_token and gist_id:
        existing_data = read_checkins_from_gist(gist_token, gist_id)
        private_overrides = read_checkin_config_from_gist(gist_token, gist_id)
    elif args.output and args.output.exists():
        try:
            existing_data = json.loads(args.output.read_text(encoding="utf-8"))
        except json.JSONDecodeError:
            existing_data = {}

    if args.check_pending:
        if not (gist_token and gist_id) and not (args.output and args.output.exists()):
            print("pending=true")
            return 0
        pending = has_pending_services(
            config=config,
            existing_data=existing_data,
            private_overrides=private_overrides,
        )
        print(f"pending={'true' if pending else 'false'}")
        return 0

    payload = run_all_checkins(
        config=config,
        existing_data=existing_data,
        target_service=args.service.strip(),
        skip_delay=args.skip_delay,
        private_overrides=private_overrides,
        skip_if_done_today=args.skip_if_done_today,
    )

    if payload.get("skipped_all_done_today"):
        print("[run_checkins] All enabled services already succeeded today (CST); skipping duplicate scheduled run.")
        return 0

    if gist_token and gist_id:
        ok = write_checkins_to_gist(gist_token, gist_id, payload)
        if not ok:
            print("[run_checkins] Failed to write private check-in state to Private Gist.")
            return 1
        print("[run_checkins] Check-in results persisted to Private Gist.")
    elif args.output is not None:
        args.output.parent.mkdir(parents=True, exist_ok=True)
        tmp_path = args.output.with_suffix(".json.tmp")
        tmp_path.write_text(
            json.dumps(payload, ensure_ascii=False, indent=2) + "\n",
            encoding="utf-8",
        )
        tmp_path.replace(args.output)
    else:
        print(
            "[run_checkins] SYNC_GIST_TOKEN / SYNC_GIST_ID not set; "
            "skipping persistence so nothing is written to the public repo."
        )

    for line in format_anonymous_stdout(
        payload["history"],
        payload.get("executed_count", len(payload["services"])),
    ):
        print(line)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
