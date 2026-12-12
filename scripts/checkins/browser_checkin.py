"""Generic secret-driven check-in runner supporting HTTP API and Playwright browser modes."""

from __future__ import annotations

import os
import time
from typing import Any, Callable
from urllib.parse import urlsplit

from .base import (
    DEFAULT_ALREADY_KEYWORDS,
    DEFAULT_SUCCESS_KEYWORDS,
    DEFAULT_USER_AGENT,
    CheckinResult,
    detect_challenge_or_auth,
    now_cst_iso,
    parse_cookie_string,
    parse_secret_config,
    redact_secrets,
)
from .http_checkin import default_http_request, run_http_checkin

DEFAULT_BUTTON_SELECTORS = [
    "button:has-text('每日签到')",
    "button:has-text('立即签到')",
    "button:has-text('点击签到')",
    "button:has-text('Daily Check-in')",
    "button:has-text('Check in')",
    "button:has-text('Check-in')",
    "button:has-text('签到')",
    "a:has-text('每日签到')",
    "[data-checkin]",
    "[class*='checkin']",
]

EXCLUDED_BUTTON_KEYWORDS = ("规则", "说明", "rules", "faq", "help")


def is_excluded_button_text(text: str) -> bool:
    """Skip rule/help links whose text happens to mention check-in."""
    lowered = (text or "").strip().lower()
    if not lowered:
        return False
    return any(kw in lowered for kw in EXCLUDED_BUTTON_KEYWORDS)


def _should_use_http_mode(secret_cfg: dict[str, Any]) -> bool:
    mode = str(secret_cfg.get("mode") or "").lower().strip()
    if mode == "http":
        return True
    if mode == "playwright":
        return False
    has_http_fields = bool(
        secret_cfg.get("headers") or secret_cfg.get("body") or secret_cfg.get("method")
    )
    return bool(secret_cfg.get("url") and has_http_fields)


def _origin_from_url(url: str) -> str:
    parsed = urlsplit(url)
    if parsed.scheme and parsed.netloc:
        return f"{parsed.scheme}://{parsed.netloc}"
    return ""


def _run_playwright_checkin(
    service_id: str,
    private_name: str,
    target_url: str,
    secret_cfg: dict[str, Any],
) -> CheckinResult:
    start = time.monotonic()
    cookie_str = str(secret_cfg.get("cookie") or "").strip()
    secret_values = [cookie_str, target_url]

    if not target_url:
        return CheckinResult(
            service_id=service_id,
            service_name=private_name,
            status="not_configured",
            message="浏览器模式缺少目标网址，请在网页「凭据管理」中填写目标 URL 并保存",
            ran_at=now_cst_iso(),
            duration_ms=0,
            mode="playwright",
        )

    if not cookie_str:
        return CheckinResult(
            service_id=service_id,
            service_name=private_name,
            status="not_configured",
            message="浏览器模式缺少 Cookie，请在网页「凭据管理」中重新保存 Cookie",
            ran_at=now_cst_iso(),
            duration_ms=0,
            mode="playwright",
        )

    try:
        from playwright.sync_api import sync_playwright
    except ImportError:
        return CheckinResult(
            service_id=service_id,
            service_name=private_name,
            status="failed",
            message="当前环境未安装 Playwright，请安装依赖或改用「粘贴 cURL（HTTP 模式）」",
            ran_at=now_cst_iso(),
            duration_ms=int((time.monotonic() - start) * 1000),
            mode="playwright",
        )

    domain = urlsplit(target_url).netloc
    cookies = parse_cookie_string(cookie_str, domain=domain, url=target_url)
    if not domain or not cookies:
        return CheckinResult(
            service_id=service_id,
            service_name=private_name,
            status="auth_expired",
            message="目标网址或 Cookie 格式无效，请在网页「凭据管理」中重新配置",
            ran_at=now_cst_iso(),
            duration_ms=int((time.monotonic() - start) * 1000),
            mode="playwright",
        )

    selectors = list(secret_cfg.get("button_selectors") or DEFAULT_BUTTON_SELECTORS)
    custom_text = str(secret_cfg.get("button_text") or "").strip()
    if custom_text:
        selectors = [f"button:has-text('{custom_text}')", f"a:has-text('{custom_text}')"] + selectors

    already_kws = [
        str(k).lower()
        for k in (secret_cfg.get("already_keywords") or DEFAULT_ALREADY_KEYWORDS)
        if str(k).strip()
    ]
    success_kws = [
        str(k).lower()
        for k in (secret_cfg.get("success_keywords") or DEFAULT_SUCCESS_KEYWORDS)
        if str(k).strip()
    ]
    expired_kws = secret_cfg.get("expired_keywords") or []

    try:
        with sync_playwright() as p:
            browser = p.chromium.launch(headless=True)
            context = browser.new_context(user_agent=DEFAULT_USER_AGENT)
            context.add_cookies(cookies)
            page = context.new_page()
            response = page.goto(target_url, wait_until="domcontentloaded", timeout=30000)
            try:
                page.wait_for_load_state("networkidle", timeout=8000)
            except Exception:  # noqa: BLE001
                pass
            page.wait_for_timeout(1500)

            status_code = response.status if response else None
            final_url = page.url
            page_text = page.inner_text("body") if page.locator("body").count() else ""
            html_text = page.content()

            challenge = detect_challenge_or_auth(
                status_code, final_url, page_text, expired_kws, html_text=html_text
            )
            if challenge is not None:
                browser.close()
                status, msg = challenge
                if status == "auth_expired":
                    msg = f"{msg}（已注入 {len(cookies)} 个 Cookie）"
                return CheckinResult(
                    service_id=service_id,
                    service_name=private_name,
                    status=status,
                    message=msg,
                    ran_at=now_cst_iso(),
                    duration_ms=int((time.monotonic() - start) * 1000),
                    mode="playwright",
                    http_status=status_code,
                )

            lowered_text = page_text.lower()
            if any(kw in lowered_text for kw in already_kws):
                browser.close()
                return CheckinResult(
                    service_id=service_id,
                    service_name=private_name,
                    status="already_checked_in",
                    message="页面显示今日已完成签到",
                    ran_at=now_cst_iso(),
                    duration_ms=int((time.monotonic() - start) * 1000),
                    mode="playwright",
                    http_status=status_code,
                )

            clicked_selector = ""
            found_disabled_match = False
            for selector in selectors:
                loc = page.locator(selector)
                count = loc.count()
                for idx in range(min(count, 10)):
                    candidate = loc.nth(idx)
                    if not candidate.is_visible():
                        continue
                    try:
                        btn_text = candidate.inner_text(timeout=1000)
                    except Exception:  # noqa: BLE001
                        btn_text = ""
                    if is_excluded_button_text(btn_text):
                        continue
                    if not candidate.is_enabled():
                        found_disabled_match = True
                        continue
                    candidate.click(timeout=5000)
                    clicked_selector = selector
                    break
                if clicked_selector:
                    break

            if not clicked_selector and found_disabled_match:
                browser.close()
                return CheckinResult(
                    service_id=service_id,
                    service_name=private_name,
                    status="already_checked_in",
                    message="签到按钮当前为不可点击状态，今日可能已完成签到",
                    ran_at=now_cst_iso(),
                    duration_ms=int((time.monotonic() - start) * 1000),
                    mode="playwright",
                    http_status=status_code,
                )

            if not clicked_selector:
                browser.close()
                return CheckinResult(
                    service_id=service_id,
                    service_name=private_name,
                    status="failed",
                    message=(
                        "已打开目标页面但未找到可点击的签到按钮。"
                        "建议在浏览器点击一次签到并复制 cURL，改用 HTTP 模式"
                    ),
                    ran_at=now_cst_iso(),
                    duration_ms=int((time.monotonic() - start) * 1000),
                    mode="playwright",
                    http_status=status_code,
                )

            page.wait_for_timeout(3000)
            after_text = page.inner_text("body") if page.locator("body").count() else ""
            after_html = page.content()
            after_challenge = detect_challenge_or_auth(
                status_code, page.url, after_text, expired_kws, html_text=after_html
            )
            button_now_disabled = False
            try:
                post_btn = page.locator(clicked_selector).first
                if post_btn.count() == 0 or not post_btn.is_visible() or not post_btn.is_enabled():
                    button_now_disabled = True
            except Exception:  # noqa: BLE001
                pass
            browser.close()

            if after_challenge is not None:
                status, msg = after_challenge
                return CheckinResult(
                    service_id=service_id,
                    service_name=private_name,
                    status=status,
                    message=msg,
                    ran_at=now_cst_iso(),
                    duration_ms=int((time.monotonic() - start) * 1000),
                    mode="playwright",
                    http_status=status_code,
                )

            lowered_after = after_text.lower()
            if any(kw in lowered_after for kw in already_kws):
                return CheckinResult(
                    service_id=service_id,
                    service_name=private_name,
                    status="already_checked_in",
                    message="点击后页面显示今日已签到",
                    ran_at=now_cst_iso(),
                    duration_ms=int((time.monotonic() - start) * 1000),
                    mode="playwright",
                    http_status=status_code,
                )

            if any(kw in lowered_after for kw in success_kws) or button_now_disabled:
                return CheckinResult(
                    service_id=service_id,
                    service_name=private_name,
                    status="success",
                    message="已自动点击签到按钮并确认成功",
                    ran_at=now_cst_iso(),
                    duration_ms=int((time.monotonic() - start) * 1000),
                    mode="playwright",
                    http_status=status_code,
                )

            return CheckinResult(
                service_id=service_id,
                service_name=private_name,
                status="success",
                message=f"已点击签到元素（{clicked_selector}），未检测到异常提示",
                ran_at=now_cst_iso(),
                duration_ms=int((time.monotonic() - start) * 1000),
                mode="playwright",
                http_status=status_code,
            )
    except Exception as exc:  # noqa: BLE001
        return CheckinResult(
            service_id=service_id,
            service_name=private_name,
            status="failed",
            message=f"浏览器自动签到失败：{redact_secrets(str(exc), secret_values)[:160]}",
            ran_at=now_cst_iso(),
            duration_ms=int((time.monotonic() - start) * 1000),
            mode="playwright",
        )


def merge_secret_with_override(
    secret_cfg: dict[str, Any],
    override_cfg: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Overlay non-empty Private Gist config overrides onto parsed secret config."""
    merged = dict(secret_cfg)
    if not override_cfg:
        return merged

    for key in ("name", "url", "mode", "button_text"):
        val = str(override_cfg.get(key) or "").strip()
        if val:
            merged[key] = val

    for list_key in ("success_keywords", "expired_keywords", "already_keywords"):
        raw_list = override_cfg.get(list_key)
        if isinstance(raw_list, list) and any(str(x).strip() for x in raw_list):
            merged[list_key] = [str(x).strip() for x in raw_list if str(x).strip()]

    return merged


def run_generic_checkin(
    service_cfg: dict[str, Any],
    raw_secret: str | None = None,
    requester: Callable[..., tuple[int, str, str]] = default_http_request,
    override_cfg: dict[str, Any] | None = None,
) -> CheckinResult:
    """Execute a check-in service whose real name, URL, and credentials live in Secrets."""
    service_id = service_cfg["id"]
    fallback_name = service_cfg["name"]
    secret_env = service_cfg.get("secret_env", "")
    raw = raw_secret if raw_secret is not None else (os.environ.get(secret_env, "") if secret_env else "")
    secret_cfg = parse_secret_config(raw)

    if not secret_cfg:
        override_name = str((override_cfg or {}).get("name") or fallback_name).strip() or fallback_name
        return CheckinResult(
            service_id=service_id,
            service_name=override_name,
            status="not_configured",
            message="尚未配置服务凭据，请在网页「凭据管理」中粘贴 cURL 或 Cookie",
            ran_at=now_cst_iso(),
            duration_ms=0,
            mode="unconfigured",
        )

    effective_cfg = merge_secret_with_override(secret_cfg, override_cfg)
    private_name = str(effective_cfg.get("name") or fallback_name).strip() or fallback_name
    target_url = str(effective_cfg.get("url") or service_cfg.get("url") or "").strip()

    if _should_use_http_mode(effective_cfg):
        private_svc_cfg = {
            **service_cfg,
            "name": private_name,
            "url": target_url,
        }
        merged_secret = dict(effective_cfg)
        headers = dict(merged_secret.get("headers") or {})
        origin = _origin_from_url(target_url)
        if origin and not any(k.lower() == "referer" for k in headers):
            headers["Referer"] = origin + "/"
        merged_secret["headers"] = headers
        return run_http_checkin(private_svc_cfg, merged_secret, requester=requester)

    return _run_playwright_checkin(service_id, private_name, target_url, effective_cfg)
