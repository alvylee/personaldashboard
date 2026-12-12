"""Generic HTTP check-in runner supporting JSON APIs and form endpoints."""

from __future__ import annotations

import json
import time
import urllib.error
import urllib.request
from typing import Any, Callable

from .base import (
    DEFAULT_ALREADY_KEYWORDS,
    DEFAULT_SUCCESS_KEYWORDS,
    DEFAULT_USER_AGENT,
    CheckinResult,
    detect_challenge_or_auth,
    now_cst_iso,
    redact_secrets,
)

try:
    import requests
except ImportError:  # pragma: no cover - stdlib fallback
    requests = None


def default_http_request(
    method: str,
    url: str,
    headers: dict[str, str],
    body: str | None = None,
    timeout: int = 20,
) -> tuple[int, str, str]:
    """Execute HTTP request via requests or urllib, returning (status, final_url, text)."""
    if requests is not None:
        resp = requests.request(
            method=method.upper(),
            url=url,
            headers=headers,
            data=body.encode("utf-8") if body is not None else None,
            timeout=timeout,
            allow_redirects=True,
        )
        if not resp.encoding or resp.encoding.lower() == "iso-8859-1":
            resp.encoding = resp.apparent_encoding or "utf-8"
        return resp.status_code, str(resp.url), resp.text

    data_bytes = body.encode("utf-8") if body is not None else None
    req = urllib.request.Request(url, data=data_bytes, headers=headers, method=method.upper())
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            charset = resp.headers.get_content_charset() or "utf-8"
            return resp.status, resp.geturl(), resp.read().decode(charset, errors="replace")
    except urllib.error.HTTPError as err:
        raw = err.read().decode("utf-8", errors="replace") if err.fp else ""
        return err.code, err.geturl() or url, raw


def _extract_json_message(body_text: str) -> tuple[bool | None, str]:
    """Inspect JSON response for common success indicators and message fields."""
    stripped = (body_text or "").strip()
    if not (stripped.startswith("{") or stripped.startswith("[")):
        return None, ""
    try:
        data = json.loads(stripped)
    except json.JSONDecodeError:
        return None, ""
    if not isinstance(data, dict):
        return None, ""

    msg = ""
    for key in ("message", "msg", "detail", "error", "info"):
        if data.get(key):
            msg = str(data[key])
            break

    if data.get("success") is True or data.get("ok") is True:
        return True, msg
    if data.get("code") in (0, 200, "0", "200"):
        return True, msg
    if data.get("success") is False or data.get("ok") is False:
        return False, msg
    return None, msg


def run_http_checkin(
    service_cfg: dict[str, Any],
    secret_cfg: dict[str, Any],
    requester: Callable[..., tuple[int, str, str]] = default_http_request,
) -> CheckinResult:
    """Run an HTTP-based check-in using URL, method, headers, cookie, and body from secret_cfg."""
    start = time.monotonic()
    service_id = service_cfg["id"]
    service_name = service_cfg["name"]
    target_url = str(secret_cfg.get("url") or service_cfg.get("url") or "").strip()
    method = str(secret_cfg.get("method") or "POST").upper()

    if not target_url:
        return CheckinResult(
            service_id=service_id,
            service_name=service_name,
            status="not_configured",
            message="未配置签到请求 URL",
            ran_at=now_cst_iso(),
            duration_ms=0,
            mode="http",
        )

    headers: dict[str, str] = {"User-Agent": DEFAULT_USER_AGENT}
    raw_headers = secret_cfg.get("headers") or {}
    if isinstance(raw_headers, dict):
        for k, v in raw_headers.items():
            if k and v is not None:
                headers[str(k)] = str(v)

    cookie = str(secret_cfg.get("cookie") or "").strip()
    if cookie and not any(k.lower() == "cookie" for k in headers):
        headers["Cookie"] = cookie

    raw_body = secret_cfg.get("body")
    body_str: str | None
    if isinstance(raw_body, (dict, list)):
        body_str = json.dumps(raw_body, ensure_ascii=False)
        headers.setdefault("Content-Type", "application/json")
    elif raw_body is None or raw_body == "":
        body_str = None
    else:
        body_str = str(raw_body)

    secret_values = [
        cookie,
        headers.get("Authorization", ""),
        headers.get("authorization", ""),
    ]

    try:
        status_code, final_url, body_text = requester(method, target_url, headers, body_str)
    except Exception as exc:  # noqa: BLE001
        elapsed = int((time.monotonic() - start) * 1000)
        return CheckinResult(
            service_id=service_id,
            service_name=service_name,
            status="failed",
            message=f"请求异常：{redact_secrets(str(exc), secret_values)[:160]}",
            ran_at=now_cst_iso(),
            duration_ms=elapsed,
            mode="http",
        )

    elapsed = int((time.monotonic() - start) * 1000)
    expired_kws = secret_cfg.get("expired_keywords") or []
    challenge = detect_challenge_or_auth(status_code, final_url, body_text, expired_kws)
    if challenge is not None:
        status, msg = challenge
        return CheckinResult(
            service_id=service_id,
            service_name=service_name,
            status=status,
            message=msg,
            ran_at=now_cst_iso(),
            duration_ms=elapsed,
            mode="http",
            http_status=status_code,
        )

    lowered_body = body_text.lower()
    already_kws = [
        str(k).lower()
        for k in (secret_cfg.get("already_keywords") or DEFAULT_ALREADY_KEYWORDS)
        if str(k).strip()
    ]
    if any(kw in lowered_body for kw in already_kws):
        return CheckinResult(
            service_id=service_id,
            service_name=service_name,
            status="already_checked_in",
            message="今日已完成签到（接口提示已签到）",
            ran_at=now_cst_iso(),
            duration_ms=elapsed,
            mode="http",
            http_status=status_code,
        )

    success_kws = [
        str(k).lower()
        for k in (secret_cfg.get("success_keywords") or DEFAULT_SUCCESS_KEYWORDS)
        if str(k).strip()
    ]
    json_ok, json_msg = _extract_json_message(body_text)
    if 200 <= status_code < 300 and (
        any(kw in lowered_body for kw in success_kws) or json_ok is True
    ):
        detail = redact_secrets(json_msg, secret_values)[:100] if json_msg else "签到成功"
        return CheckinResult(
            service_id=service_id,
            service_name=service_name,
            status="success",
            message=detail,
            ran_at=now_cst_iso(),
            duration_ms=elapsed,
            mode="http",
            http_status=status_code,
        )

    snippet_source = json_msg or body_text
    snippet = redact_secrets(" ".join(snippet_source.split()), secret_values)[:160]
    return CheckinResult(
        service_id=service_id,
        service_name=service_name,
        status="failed",
        message=f"HTTP {status_code} 未匹配成功标识：{snippet or '空响应'}",
        ran_at=now_cst_iso(),
        duration_ms=elapsed,
        mode="http",
        http_status=status_code,
    )
