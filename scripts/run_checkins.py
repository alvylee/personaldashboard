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
from scripts.checkins.browser_checkin import run_generic_checkin  # noqa: E402
from scripts.checkins.http_checkin import default_http_request  # noqa: E402

DEFAULT_CONFIG_PATH = ROOT_DIR / "config" / "checkins.json"
GIST_CHECKINS_FILENAME = "daily_hub_checkins.json"
ALERT_STATUSES = {"auth_expired", "manual_required", "failed"}


def compute_random_delay(min_seconds: int, max_seconds: int, skip_delay: bool) -> int:
    """Return random jitter delay in seconds, or 0 when skipped."""
    if skip_delay:
        return 0
    low = max(0, int(min_seconds))
    high = max(low, int(max_seconds))
    return random.randint(low, high)


def read_checkins_from_gist(
    token: str,
    gist_id: str,
    opener: Callable[..., Any] = urllib.request.urlopen,
) -> dict[str, Any]:
    """Read private check-in state and history from a Private GitHub Gist."""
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
        file_obj = (data.get("files") or {}).get(GIST_CHECKINS_FILENAME)
        if not file_obj or not file_obj.get("content"):
            return {}
        parsed = json.loads(file_obj["content"])
        return parsed if isinstance(parsed, dict) else {}
    except Exception:  # noqa: BLE001
        return {}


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
) -> CheckinResult:
    """Dispatch a single service config to the generic secret-driven runner."""
    env_map = env if env is not None else os.environ
    secret_env = str(service_cfg.get("secret_env") or "")
    raw_secret = env_map.get(secret_env, "") if secret_env else ""
    return run_generic_checkin(service_cfg, raw_secret=raw_secret, requester=requester)


def run_all_checkins(
    config: dict[str, Any],
    existing_data: dict[str, Any] | None = None,
    env: dict[str, str] | None = None,
    target_service: str = "",
    skip_delay: bool = False,
    delay_seconds_override: int | None = None,
    requester: Callable[..., tuple[int, str, str]] = default_http_request,
    sleep_fn: Callable[[float], None] = time.sleep,
) -> dict[str, Any]:
    """Run enabled check-ins and merge results into private status + bounded history."""
    env_map = env if env is not None else os.environ
    history_limit = int(config.get("history_limit", 30))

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

    services_cfg = config.get("services") or []
    existing_services = dict((existing_data or {}).get("services") or {})
    existing_history = list((existing_data or {}).get("history") or [])

    new_results: list[CheckinResult] = []
    for svc in services_cfg:
        if target_service and svc.get("id") != target_service:
            continue
        secret_env = str(svc.get("secret_env") or "")
        raw_secret = (env_map.get(secret_env) or "").strip() if secret_env else ""
        is_enabled = bool(svc.get("enabled", True)) or bool(raw_secret)

        if not is_enabled and not target_service:
            existing_services.setdefault(
                svc["id"],
                {
                    "id": svc["id"],
                    "name": svc["name"],
                    "url": "",
                    "enabled": False,
                    "schedule_desc": svc.get("schedule_desc", ""),
                    "last_status": "not_configured",
                    "last_message": "服务未启用",
                    "last_ran_at": "",
                    "mode": "disabled",
                },
            )
            continue

        secret_cfg = parse_secret_config(raw_secret)
        private_url = str(secret_cfg.get("url") or svc.get("url") or "").strip()

        result = execute_service(svc, env=env_map, requester=requester)
        new_results.append(result)
        existing_services[svc["id"]] = {
            "id": svc["id"],
            "name": result.service_name,
            "url": private_url,
            "enabled": True,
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
    args = parser.parse_args(argv)

    config = json.loads(args.config.read_text(encoding="utf-8"))
    gist_token = os.environ.get("SYNC_GIST_TOKEN", "").strip()
    gist_id = os.environ.get("SYNC_GIST_ID", "").strip()

    existing_data: dict[str, Any] = {}
    if gist_token and gist_id:
        existing_data = read_checkins_from_gist(gist_token, gist_id)
    elif args.output and args.output.exists():
        try:
            existing_data = json.loads(args.output.read_text(encoding="utf-8"))
        except json.JSONDecodeError:
            existing_data = {}

    payload = run_all_checkins(
        config=config,
        existing_data=existing_data,
        target_service=args.service.strip(),
        skip_delay=args.skip_delay,
    )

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

    for line in format_anonymous_stdout(payload["history"], len(payload["services"])):
        print(line)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
