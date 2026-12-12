"""Shared utilities, types, secret redaction, and challenge detection for check-ins."""

from __future__ import annotations

import json
import re
from dataclasses import asdict, dataclass
from datetime import datetime, timedelta, timezone
from typing import Any, Iterable
from urllib.parse import urlsplit

CST = timezone(timedelta(hours=8))

DEFAULT_USER_AGENT = (
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) "
    "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
)

CHALLENGE_PATTERNS = (
    "cf-turnstile",
    "challenges.cloudflare.com",
    "just a moment",
    "checking your browser",
    "g-recaptcha",
    "recaptcha",
    "hcaptcha",
    "h-captcha",
    "captcha",
    "verify you are human",
    "人机验证",
    "安全验证",
    "滑块验证",
    "请输入验证码",
)

DEFAULT_EXPIRED_KEYWORDS = (
    "请先登录",
    "请注册或登录",
    "未登录",
    "登录已过期",
    "登录失效",
    "重新登录",
    "unauthorized",
    "not logged in",
    "login required",
    "please register or login",
    "please sign in",
    "please login",
    "session expired",
    "invalid token",
)

DEFAULT_ALREADY_KEYWORDS = (
    "已签到",
    "今日已签",
    "已经签到",
    "重复签到",
    "明日再来",
    "明天再来",
    "already checked",
    "already signed",
    "checked in today",
    "come back tomorrow",
)

DEFAULT_SUCCESS_KEYWORDS = (
    "签到成功",
    "打卡成功",
    "领取成功",
    "check-in success",
    "checked in",
    "check in success",
)

_COOKIE_HEADER_RE = re.compile(r"(?i)(cookie|authorization|x-auth-token)\s*[:=]\s*[^\s,;\"']+(?:\s*;\s*[^\s,;\"']+)*")


@dataclass
class CheckinResult:
    """Normalized check-in execution outcome."""

    service_id: str
    service_name: str
    status: str  # success | already_checked_in | auth_expired | manual_required | not_configured | failed
    message: str
    ran_at: str
    duration_ms: int
    mode: str
    http_status: int | None = None

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


def now_cst_iso() -> str:
    """Return current Beijing Time (+08:00) ISO-8601 string."""
    return datetime.now(CST).isoformat(timespec="seconds")


def redact_secrets(text: str, secret_values: Iterable[str] = ()) -> str:
    """Remove sensitive cookie/token substrings and auth headers from logs or UI text."""
    if not text:
        return ""
    cleaned = str(text)
    for secret in secret_values:
        val = (secret or "").strip()
        if len(val) >= 6:
            cleaned = cleaned.replace(val, "***REDACTED***")
            # Also redact individual cookie pair values if a full Cookie string was supplied
            for part in val.split(";"):
                if "=" in part:
                    _, cookie_val = part.split("=", 1)
                    cookie_val = cookie_val.strip()
                    if len(cookie_val) >= 6:
                        cleaned = cleaned.replace(cookie_val, "***REDACTED***")
    cleaned = _COOKIE_HEADER_RE.sub(lambda m: f"{m.group(1)}=***REDACTED***", cleaned)
    return cleaned


def parse_secret_config(raw_value: str | None) -> dict[str, Any]:
    """Parse secret string (JSON config or raw Cookie header) into normalized dict."""
    raw = (raw_value or "").strip()
    if not raw:
        return {}
    if raw.startswith("{"):
        try:
            data = json.loads(raw)
            if isinstance(data, dict):
                return data
        except json.JSONDecodeError:
            pass
    return {
        "mode": "playwright",
        "cookie": raw,
    }


def parse_cookie_string(
    cookie_str: str,
    domain: str = "",
    url: str = "",
) -> list[dict[str, Any]]:
    """Split a HTTP Cookie header string into Playwright-compatible cookie dicts."""
    cookies: list[dict[str, Any]] = []
    cleaned_raw = (cookie_str or "").strip().strip("'\"")
    cleaned_raw = re.sub(r"(?i)^cookie\s*:\s*", "", cleaned_raw)
    cleaned_raw = re.sub(r"[\r\n\t]+", " ", cleaned_raw).strip()
    if not cleaned_raw:
        return cookies

    parsed_url = urlsplit(url) if url else None
    raw_domain = domain or (parsed_url.netloc if parsed_url else "")
    clean_domain = raw_domain.lstrip(".").split(":")[0]
    is_https = (parsed_url.scheme.lower() == "https") if (parsed_url and parsed_url.scheme) else True
    origin_url = (
        f"{parsed_url.scheme}://{parsed_url.netloc}/"
        if (parsed_url and parsed_url.scheme and parsed_url.netloc)
        else (f"https://{clean_domain}/" if clean_domain else "")
    )

    for part in cleaned_raw.split(";"):
        piece = part.strip()
        if not piece or "=" not in piece:
            continue
        name, value = piece.split("=", 1)
        name = name.strip()
        value = value.strip()
        if not name:
            continue

        if name.startswith("__Host-"):
            if origin_url:
                cookies.append(
                    {
                        "name": name,
                        "value": value,
                        "url": origin_url,
                        "secure": True,
                    }
                )
        elif name.startswith("__Secure-"):
            cookies.append(
                {
                    "name": name,
                    "value": value,
                    "domain": clean_domain,
                    "path": "/",
                    "secure": True,
                }
            )
        else:
            cookies.append(
                {
                    "name": name,
                    "value": value,
                    "domain": clean_domain,
                    "path": "/",
                    "secure": is_https,
                }
            )
    return cookies


def detect_challenge_or_auth(
    status_code: int | None,
    final_url: str,
    body_text: str,
    expired_keywords: Iterable[str] = (),
    html_text: str = "",
) -> tuple[str, str] | None:
    """Detect anti-bot challenge or expired auth without attempting any bypass."""
    lowered_body = (body_text or "").lower()
    lowered_challenge_haystack = f"{body_text or ''}\n{html_text or ''}".lower()
    lowered_url = (final_url or "").lower()

    for pattern in CHALLENGE_PATTERNS:
        if pattern in lowered_challenge_haystack:
            return (
                "manual_required",
                "检测到人机验证或安全拦截，请手动打开网页完成（系统不绕过人机验证）",
            )

    if status_code in {401, 403}:
        return (
            "auth_expired",
            f"登录状态已失效（HTTP {status_code}），请在网页「凭据管理」中更新 Cookie/凭据",
        )

    parsed_path = urlsplit(lowered_url).path
    if any(seg in parsed_path for seg in ("/login", "/signin", "/sign-in", "/auth/login")):
        return (
            "auth_expired",
            "页面已跳转至登录页，Cookie 可能已过期，请在网页「凭据管理」中更新凭据",
        )

    keywords = [str(k).lower() for k in expired_keywords if str(k).strip()]
    keywords.extend(DEFAULT_EXPIRED_KEYWORDS)
    for kw in keywords:
        if kw and kw in lowered_body:
            return (
                "auth_expired",
                f"检测到未登录提示（命中「{kw}」），请在网页「凭据管理」中更新 Cookie/凭据",
            )

    return None
