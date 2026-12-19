"""Aggregate free-to-keep games from Epic Games, Steam, and GamerPower into docs/data/free_games.json."""

from __future__ import annotations

import hashlib
import json
import os
import re
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Callable

try:
    import requests
except ImportError:  # pragma: no cover - stdlib fallback
    requests = None

CST = timezone(timedelta(hours=8))
DEFAULT_USER_AGENT = (
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"
)
ROOT_DIR = Path(__file__).resolve().parent.parent
DEFAULT_OUTPUT_PATH = ROOT_DIR / "docs" / "data" / "free_games.json"

EPIC_API_URL = (
    "https://store-site-backend-static.ak.epicgames.com/freeGamesPromotions"
    "?locale=zh-CN&country=US&allowCountries=US"
)
GAMERPOWER_API_URL = "https://www.gamerpower.com/api/giveaways?type=game"
STEAM_SEARCH_URL = (
    "https://store.steampowered.com/search/results/"
    "?query&start=0&count=25&maxprice=free&specials=1&cc=us&l=schinese&json=1"
)

PLATFORM_LABELS = {
    "epic": "Epic Games",
    "steam": "Steam",
    "gog": "GOG",
    "ubisoft": "Ubisoft",
    "mobile": "移动端",
    "other": "PC / 其他",
}
PLATFORM_PRIORITY = {
    "epic": 0,
    "steam": 1,
    "gog": 2,
    "ubisoft": 3,
    "other": 4,
    "mobile": 5,
}
OFFICIAL_HOSTS = (
    "store.epicgames.com",
    "store.steampowered.com",
    "www.gog.com",
    "store.ubisoft.com",
)
_GP_TITLE_CLEAN_RE = re.compile(
    r"\s*(?:\([^)]*(?:epic|steam|gog|stove|ubisoft|mobile|pc|android|ios|itch|prime|amazon)[^)]*\)\s*)?"
    r"giveaway\s*$",
    re.IGNORECASE,
)
_STEAM_APP_ID_RE = re.compile(r"/apps/(\d+)/")
_NORM_TITLE_RE = re.compile(r"[^a-z0-9\u4e00-\u9fff]+")


def now_cst() -> datetime:
    """Return current datetime in Asia/Shanghai (+08:00)."""
    return datetime.now(CST)


def normalize_game_title(title: str) -> str:
    """Normalize a game title for cross-source deduplication."""
    return _NORM_TITLE_RE.sub("", str(title or "").lower()).strip()


def clean_gamerpower_title(title: str) -> str:
    """Strip aggregator suffixes such as '(Epic Games) Giveaway'."""
    cleaned = str(title or "").strip()
    cleaned = _GP_TITLE_CLEAN_RE.sub("", cleaned).strip()
    return cleaned or str(title or "").strip()


def make_game_id(platform: str, title: str, status: str) -> str:
    """Generate a deterministic short ID for a free-game offer."""
    raw = f"{platform}|{normalize_game_title(title)}|{status}"
    return hashlib.sha1(raw.encode("utf-8")).hexdigest()[:12]


def to_cst_iso(raw_date: str | None) -> str:
    """Parse ISO or 'YYYY-MM-DD HH:MM:SS' timestamps and convert to CST ISO string."""
    s = str(raw_date or "").strip()
    if not s or s.upper() == "N/A":
        return ""
    if s.endswith("Z"):
        s = s[:-1] + "+00:00"
    try:
        dt = datetime.fromisoformat(s)
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return dt.astimezone(CST).isoformat(timespec="seconds")
    except ValueError:
        pass
    for fmt in ("%Y-%m-%d %H:%M:%S", "%Y-%m-%d"):
        try:
            dt = datetime.strptime(s, fmt).replace(tzinfo=timezone.utc)
            return dt.astimezone(CST).isoformat(timespec="seconds")
        except ValueError:
            continue
    return ""


def is_expired(end_iso: str, ref_time: datetime | None = None) -> bool:
    """Return True if an ISO timestamp is strictly in the past."""
    if not end_iso:
        return False
    try:
        end_dt = datetime.fromisoformat(end_iso)
        if end_dt.tzinfo is None:
            end_dt = end_dt.replace(tzinfo=CST)
        ref = ref_time or now_cst()
        return end_dt < ref
    except ValueError:
        return False


def detect_platform(platforms_text: str, title: str = "") -> str:
    """Classify a giveaway into a canonical platform bucket."""
    combined = f"{platforms_text} {title}".lower()
    if "epic" in combined:
        return "epic"
    if "steam" in combined:
        return "steam"
    if "gog" in combined:
        return "gog"
    if "ubisoft" in combined or "uplay" in combined:
        return "ubisoft"
    if ("android" in combined or "ios" in combined or "mobile" in combined) and "pc" not in combined:
        return "mobile"
    return "other"


def http_get_json(url: str, timeout: int = 12) -> Any:
    """Fetch and parse JSON using requests when available, falling back to urllib."""
    headers = {"User-Agent": DEFAULT_USER_AGENT, "Accept": "application/json"}
    if requests is not None:
        resp = requests.get(url, headers=headers, timeout=timeout)
        resp.raise_for_status()
        return resp.json()
    req = urllib.request.Request(url, headers=headers)
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read().decode("utf-8"))


def http_post_json(url: str, payload: dict[str, Any], timeout: int = 10) -> None:
    """Send a JSON POST request without logging URL or payload secrets."""
    data = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    headers = {"Content-Type": "application/json; charset=utf-8", "User-Agent": DEFAULT_USER_AGENT}
    if requests is not None:
        resp = requests.post(url, data=data, headers=headers, timeout=timeout)
        resp.raise_for_status()
        return
    req = urllib.request.Request(url, data=data, headers=headers, method="POST")
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        resp.read()


def http_post_text(url: str, text: str, headers: dict[str, str] | None = None, timeout: int = 10) -> None:
    """Send a plain-text POST request (e.g. ntfy)."""
    req_headers = {"User-Agent": DEFAULT_USER_AGENT}
    if headers:
        req_headers.update(headers)
    if requests is not None:
        resp = requests.post(url, data=text.encode("utf-8"), headers=req_headers, timeout=timeout)
        resp.raise_for_status()
        return
    req = urllib.request.Request(url, data=text.encode("utf-8"), headers=req_headers, method="POST")
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        resp.read()


def _pick_epic_image(key_images: list[dict[str, Any]]) -> str:
    preferred = ("OfferImageWide", "DieselStoreFrontWide", "Thumbnail", "OfferImageTall")
    by_type = {str(img.get("type") or ""): str(img.get("url") or "").strip() for img in key_images or []}
    for key in preferred:
        if by_type.get(key):
            return by_type[key]
    for img in key_images or []:
        u = str(img.get("url") or "").strip()
        if u:
            return u
    return ""


def _pick_epic_url(elem: dict[str, Any]) -> str:
    slug = ""
    catalog_mappings = (elem.get("catalogNs") or {}).get("mappings") or []
    if catalog_mappings and isinstance(catalog_mappings[0], dict):
        slug = str(catalog_mappings[0].get("pageSlug") or "").strip()
    if not slug:
        offer_mappings = elem.get("offerMappings") or []
        if offer_mappings and isinstance(offer_mappings[0], dict):
            slug = str(offer_mappings[0].get("pageSlug") or "").strip()
    if not slug:
        prod_slug = str(elem.get("productSlug") or "").strip()
        if prod_slug and prod_slug != "[]":
            slug = prod_slug
    slug = slug.strip("/")
    if slug.endswith("/home"):
        slug = slug[: -len("/home")]
    if slug and "mysterygame" not in slug.lower():
        return f"https://store.epicgames.com/zh-CN/p/{slug}"
    return "https://store.epicgames.com/zh-CN/free-games"


def parse_epic_free_games(data: dict[str, Any], ref_time: datetime | None = None) -> list[dict[str, Any]]:
    """Extract active and upcoming 100%-off games from Epic's freeGamesPromotions JSON."""
    elements = (
        (data or {}).get("data", {}).get("Catalog", {}).get("searchStore", {}).get("elements") or []
    )
    items: list[dict[str, Any]] = []
    ref = ref_time or now_cst()

    for elem in elements:
        if not isinstance(elem, dict):
            continue
        title = str(elem.get("title") or "").strip()
        if not title:
            continue
        promos = elem.get("promotions") or {}
        if not isinstance(promos, dict):
            continue

        selected_offer = None
        status = ""
        for group in promos.get("promotionalOffers") or []:
            for offer in (group or {}).get("promotionalOffers") or []:
                pct = (offer.get("discountSetting") or {}).get("discountPercentage")
                if pct == 0:
                    selected_offer = offer
                    status = "active"
                    break
            if selected_offer:
                break

        if not selected_offer:
            for group in promos.get("upcomingPromotionalOffers") or []:
                for offer in (group or {}).get("promotionalOffers") or []:
                    pct = (offer.get("discountSetting") or {}).get("discountPercentage")
                    if pct == 0:
                        selected_offer = offer
                        status = "upcoming"
                        break
                if selected_offer:
                    break

        if not selected_offer:
            continue

        start_at = to_cst_iso(selected_offer.get("startDate"))
        end_at = to_cst_iso(selected_offer.get("endDate"))
        if status == "active" and is_expired(end_at, ref):
            continue

        fmt_orig = (
            ((elem.get("price") or {}).get("totalPrice") or {}).get("fmtPrice") or {}
        ).get("originalPrice")
        original_price = str(fmt_orig or "").strip()
        if original_price in {"0", "0.00", "Free", "免费"}:
            original_price = ""

        desc = str(elem.get("description") or "").strip()
        if desc == title:
            desc = "Epic Games 限时免费领取" if status == "active" else "即将限时免费（敬请期待）"

        items.append(
            {
                "id": make_game_id("epic", title, status),
                "title": title,
                "platform": "epic",
                "platform_label": PLATFORM_LABELS["epic"],
                "status": status,
                "original_price": original_price,
                "url": _pick_epic_url(elem),
                "image_url": _pick_epic_image(elem.get("keyImages") or []),
                "description": desc,
                "start_at": start_at,
                "end_at": end_at,
                "source": "Epic Games 官方",
            }
        )
    return items


def parse_gamerpower_free_games(
    data: list[dict[str, Any]] | Any, ref_time: datetime | None = None
) -> list[dict[str, Any]]:
    """Extract active free-to-keep games from GamerPower giveaways API."""
    if not isinstance(data, list):
        return []
    ref = ref_time or now_cst()
    items: list[dict[str, Any]] = []

    for row in data:
        if not isinstance(row, dict):
            continue
        if str(row.get("status") or "").lower() != "active":
            continue
        end_at = to_cst_iso(row.get("end_date"))
        if is_expired(end_at, ref):
            continue
        raw_title = str(row.get("title") or "").strip()
        if not raw_title:
            continue
        title = clean_gamerpower_title(raw_title)
        platforms_text = str(row.get("platforms") or "")
        platform = detect_platform(platforms_text, raw_title)

        worth = str(row.get("worth") or "").strip()
        original_price = "" if worth.upper() in {"", "N/A", "FREE"} else worth
        url = str(row.get("open_giveaway_url") or row.get("gamerpower_url") or "").strip()
        if not url:
            continue

        items.append(
            {
                "id": make_game_id(platform, title, "active"),
                "title": title,
                "platform": platform,
                "platform_label": PLATFORM_LABELS.get(platform, PLATFORM_LABELS["other"]),
                "status": "active",
                "original_price": original_price,
                "url": url,
                "image_url": str(row.get("image") or row.get("thumbnail") or "").strip(),
                "description": str(row.get("description") or "").strip()[:220],
                "start_at": to_cst_iso(row.get("published_date")),
                "end_at": end_at,
                "source": "GamerPower",
            }
        )
    return items


def parse_steam_free_games(data: dict[str, Any] | Any) -> list[dict[str, Any]]:
    """Extract 100%-off games from Steam Store specials search JSON."""
    raw_items = (data or {}).get("items") if isinstance(data, dict) else None
    if not isinstance(raw_items, list):
        return []
    items: list[dict[str, Any]] = []
    for row in raw_items:
        if not isinstance(row, dict):
            continue
        title = str(row.get("name") or "").strip()
        logo = str(row.get("logo") or "").strip()
        if not title:
            continue
        match = _STEAM_APP_ID_RE.search(logo)
        app_id = match.group(1) if match else ""
        if not app_id:
            continue
        items.append(
            {
                "id": make_game_id("steam", title, "active"),
                "title": title,
                "platform": "steam",
                "platform_label": PLATFORM_LABELS["steam"],
                "status": "active",
                "original_price": "",
                "url": f"https://store.steampowered.com/app/{app_id}/",
                "image_url": f"https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/{app_id}/header.jpg",
                "description": "Steam 商店限时免费（100% Off）",
                "start_at": "",
                "end_at": "",
                "source": "Steam 官方",
            }
        )
    return items


def _is_official_url(url: str) -> bool:
    try:
        host = urllib.parse.urlsplit(url).netloc.lower()
        return any(host == h or host.endswith("." + h) for h in OFFICIAL_HOSTS)
    except Exception:
        return False


def _merge_item(base: dict[str, Any], other: dict[str, Any]) -> dict[str, Any]:
    merged = dict(base)
    if _is_official_url(other.get("url", "")) and not _is_official_url(merged.get("url", "")):
        merged["url"] = other["url"]
        merged["source"] = other.get("source") or merged.get("source", "")
    if not merged.get("original_price") and other.get("original_price"):
        merged["original_price"] = other["original_price"]
    if not merged.get("end_at") and other.get("end_at"):
        merged["end_at"] = other["end_at"]
    if not merged.get("start_at") and other.get("start_at"):
        merged["start_at"] = other["start_at"]
    if len(str(other.get("description") or "")) > len(str(merged.get("description") or "")):
        merged["description"] = other["description"]
    if not merged.get("image_url") and other.get("image_url"):
        merged["image_url"] = other["image_url"]
    return merged


def merge_and_dedupe_games(raw_items: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Deduplicate free-game offers across sources, merge richer metadata, and sort cleanly."""
    bucket: dict[tuple[str, str, str], dict[str, Any]] = {}
    for item in raw_items:
        platform = str(item.get("platform") or "other")
        norm_title = normalize_game_title(item.get("title", ""))
        status = str(item.get("status") or "active")
        if not norm_title:
            continue
        key = (platform, norm_title, status)
        if key not in bucket:
            item_copy = dict(item)
            item_copy["id"] = make_game_id(platform, item_copy.get("title", ""), status)
            bucket[key] = item_copy
        else:
            bucket[key] = _merge_item(bucket[key], item)

    results = list(bucket.values())
    results.sort(
        key=lambda g: (
            0 if g.get("status") == "active" else 1,
            PLATFORM_PRIORITY.get(g.get("platform", "other"), 9),
            0 if g.get("end_at") else 1,
            str(g.get("end_at") or "9999"),
            str(g.get("title") or "").lower(),
        )
    )
    return results


def load_previous_games(path: Path) -> list[dict[str, Any]]:
    """Load previously saved free_games.json items if present."""
    if not path.exists():
        return []
    try:
        parsed = json.loads(path.read_text(encoding="utf-8"))
        items = parsed.get("items")
        return items if isinstance(items, list) else []
    except Exception:
        return []


def detect_new_active_games(
    previous_items: list[dict[str, Any]],
    current_items: list[dict[str, Any]],
    notify_on_init: bool = False,
) -> list[dict[str, Any]]:
    """Return active games that were not active in the previous snapshot."""
    if not previous_items and not notify_on_init:
        return []
    prev_active_ids = {
        str(item.get("id") or "")
        for item in previous_items
        if isinstance(item, dict) and item.get("status") == "active"
    }
    return [
        item
        for item in current_items
        if item.get("status") == "active" and str(item.get("id") or "") not in prev_active_ids
    ]


def format_notification_message(new_games: list[dict[str, Any]]) -> tuple[str, str]:
    """Build concise push notification title and body for newly found free games."""
    title = f"🎁 喜加一：发现 {len(new_games)} 款新免费游戏"
    lines = []
    for g in new_games[:8]:
        price = f"（原价 {g['original_price']}）" if g.get("original_price") else ""
        end_hint = f" · 截止 {g['end_at'][:16].replace('T', ' ')}" if g.get("end_at") else ""
        lines.append(f"• [{g.get('platform_label', 'PC')}] {g.get('title', '')}{price}{end_hint}")
        if g.get("url"):
            lines.append(f"  {g['url']}")
    if len(new_games) > 8:
        lines.append(f"…还有 {len(new_games) - 8} 款，请前往每日入口查看。")
    return title, "\n".join(lines)


def build_webhook_request(webhook_url: str, title: str, body: str) -> tuple[str, str, Any, dict[str, str]]:
    """Build (mode, target_url, payload, headers) for common push webhook providers."""
    lower = webhook_url.lower()
    if "api.day.app" in lower:
        base = webhook_url.rstrip("/")
        return ("json", f"{base}/{urllib.parse.quote(title)}/{urllib.parse.quote(body)}", {"title": title, "body": body}, {})
    if "ntfy.sh" in lower or "/ntfy" in lower:
        return ("text", webhook_url, body, {"Title": title})
    if "sctapi.ftqq.com" in lower:
        return ("json", webhook_url, {"title": title, "desp": body}, {})
    if "feishu.cn" in lower or "larksuite.com" in lower:
        return ("json", webhook_url, {"msg_type": "text", "content": {"text": f"{title}\n\n{body}"}}, {})
    if "oapi.dingtalk.com" in lower or "qyapi.weixin.qq.com" in lower:
        return ("json", webhook_url, {"msgtype": "text", "text": {"content": f"{title}\n\n{body}"}}, {})
    if "discord.com/api/webhooks" in lower or "discordapp.com/api/webhooks" in lower:
        return ("json", webhook_url, {"content": f"**{title}**\n{body}"}, {})
    return ("json", webhook_url, {"title": title, "body": body, "text": f"{title}\n{body}"}, {})


def send_new_games_notification(
    new_games: list[dict[str, Any]],
    webhook_url: str = "",
    tg_bot_token: str = "",
    tg_chat_id: str = "",
) -> bool:
    """Send notifications via configured webhook or Telegram secrets. Never raises."""
    if not new_games:
        return False
    title, body = format_notification_message(new_games)
    sent = False

    if webhook_url:
        try:
            mode, target_url, payload, headers = build_webhook_request(webhook_url, title, body)
            if mode == "text":
                http_post_text(target_url, str(payload), headers=headers)
            else:
                http_post_json(target_url, payload)
            sent = True
        except Exception as exc:
            print(f"[notify] webhook skipped/failed: {type(exc).__name__}")

    if tg_bot_token and tg_chat_id:
        try:
            tg_url = f"https://api.telegram.org/bot{tg_bot_token}/sendMessage"
            http_post_json(
                tg_url,
                {
                    "chat_id": tg_chat_id,
                    "text": f"{title}\n\n{body}",
                    "disable_web_page_preview": True,
                },
            )
            sent = True
        except Exception as exc:
            print(f"[notify] telegram skipped/failed: {type(exc).__name__}")

    return sent


def build_free_games_payload(
    fetcher: Callable[[str], Any] = http_get_json,
    ref_time: datetime | None = None,
) -> dict[str, Any]:
    """Fetch all configured free-game sources with fault isolation."""
    ref = ref_time or now_cst()
    sources_meta: list[dict[str, Any]] = []
    raw_items: list[dict[str, Any]] = []

    source_specs = [
        ("epic", "Epic Games", EPIC_API_URL, lambda d: parse_epic_free_games(d, ref)),
        ("gamerpower", "GamerPower", GAMERPOWER_API_URL, lambda d: parse_gamerpower_free_games(d, ref)),
        ("steam", "Steam", STEAM_SEARCH_URL, parse_steam_free_games),
    ]

    for sid, sname, url, parser in source_specs:
        try:
            data = fetcher(url)
            parsed = parser(data)
            raw_items.extend(parsed)
            sources_meta.append(
                {
                    "id": sid,
                    "name": sname,
                    "status": "ok",
                    "count": len(parsed),
                    "error": "",
                }
            )
        except Exception as exc:
            sources_meta.append(
                {
                    "id": sid,
                    "name": sname,
                    "status": "error",
                    "count": 0,
                    "error": str(exc)[:180],
                }
            )

    items = merge_and_dedupe_games(raw_items)
    active_count = sum(1 for g in items if g.get("status") == "active")
    upcoming_count = sum(1 for g in items if g.get("status") == "upcoming")

    return {
        "generated_at": ref.isoformat(timespec="seconds"),
        "is_seed": False,
        "counts": {
            "active": active_count,
            "upcoming": upcoming_count,
            "total": len(items),
        },
        "sources": sources_meta,
        "items": items,
    }


def main() -> int:
    output_path = Path(os.environ.get("FREE_GAMES_OUTPUT", str(DEFAULT_OUTPUT_PATH)))
    previous_items = load_previous_games(output_path)

    payload = build_free_games_payload()
    if payload["counts"]["total"] == 0 and previous_items:
        print("All sources returned 0 games; keeping existing snapshot.")
        for s in payload["sources"]:
            print(f"  - {s['name']}: {s['status']} ({s['error'] or s['count']})")
        return 0

    output_path.parent.mkdir(parents=True, exist_ok=True)
    output_path.write_text(
        json.dumps(payload, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )

    new_games = detect_new_active_games(
        previous_items,
        payload["items"],
        notify_on_init=os.environ.get("FREE_GAMES_NOTIFY_ON_INIT") == "1",
    )
    if new_games:
        sent = send_new_games_notification(
            new_games,
            webhook_url=os.environ.get("FREE_GAMES_NOTIFY_WEBHOOK", "").strip(),
            tg_bot_token=os.environ.get("FREE_GAMES_TG_BOT_TOKEN", "").strip(),
            tg_chat_id=os.environ.get("FREE_GAMES_TG_CHAT_ID", "").strip(),
        )
        print(f"Detected {len(new_games)} new active free game(s); push_sent={sent}")
    else:
        print("No new active free games since previous snapshot.")

    print(
        f"Saved {payload['counts']['active']} active + {payload['counts']['upcoming']} upcoming "
        f"free game(s) to {output_path}"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
