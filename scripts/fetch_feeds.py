"""Aggregate curated RSS/Atom feeds and community hot lists into docs/data/feeds.json."""

from __future__ import annotations

import email.utils
import hashlib
import html
import json
import os
import re
import urllib.error
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timedelta, timezone
from html.parser import HTMLParser
from pathlib import Path
from typing import Any, Callable

try:
    import requests
except ImportError:  # pragma: no cover - stdlib fallback
    requests = None

try:
    import feedparser
except ImportError:  # pragma: no cover - stdlib fallback
    feedparser = None

try:
    from bs4 import BeautifulSoup
except ImportError:  # pragma: no cover - stdlib fallback
    BeautifulSoup = None

CST = timezone(timedelta(hours=8))
DEFAULT_USER_AGENT = (
    "Mozilla/5.0 (compatible; PersonalDailyHub/1.0; +https://github.com)"
)
REDDIT_USER_AGENT = "PersonalDailyHub/1.0 (RSS reader)"
ROOT_DIR = Path(__file__).resolve().parent.parent
DEFAULT_CONFIG_PATH = ROOT_DIR / "config" / "feeds.json"
DEFAULT_OUTPUT_PATH = ROOT_DIR / "docs" / "data" / "feeds.json"
GIST_PODCAST_CONFIG_FILENAME = "daily_hub_podcast_config.json"
GIST_PODCAST_DATA_FILENAME = "daily_hub_podcasts_data.json"

_TAG_RE = re.compile(r"<[^>]+>")
_BLOCK_BREAK_RE = re.compile(
    r"</?(?:br|p|div|li|tr|h[1-6]|blockquote|section)\b[^>]*>",
    re.IGNORECASE,
)
_HSPACE_RE = re.compile(r"[ \t\r\f\v]+")
_MULTI_NL_RE = re.compile(r"\n{3,}")
_WS_RE = re.compile(r"\s+")
_APPLE_PODCAST_ID_RE = re.compile(r"(?:podcasts|itunes)\.apple\.com/.*?\bid(\d+)", re.IGNORECASE)
_NEXT_DATA_RE = re.compile(
    r'<script\s+id="__NEXT_DATA__"[^>]*>(.*?)</script>',
    re.DOTALL | re.IGNORECASE,
)


def now_cst() -> datetime:
    """Return current datetime in Asia/Shanghai (+08:00)."""
    return datetime.now(CST)


def make_item_id(url: str, title: str) -> str:
    """Generate a stable short identifier for a feed item."""
    raw = f"{normalize_url(url)}|{title.strip()}"
    return hashlib.sha1(raw.encode("utf-8")).hexdigest()[:12]


def normalize_url(url: str) -> str:
    """Normalize URL for deduplication (strip tracking query params and trailing slash)."""
    if not url:
        return ""
    parsed = urllib.parse.urlsplit(url.strip())
    query_pairs = [
        (k, v)
        for k, v in urllib.parse.parse_qsl(parsed.query, keep_blank_values=True)
        if not k.lower().startswith("utm_") and k.lower() not in {"ref", "spm"}
    ]
    clean_path = parsed.path.rstrip("/") or "/"
    return urllib.parse.urlunsplit(
        (
            parsed.scheme.lower(),
            parsed.netloc.lower(),
            clean_path,
            urllib.parse.urlencode(query_pairs),
            "",
        )
    )


def clean_text(raw: str | None, max_len: int = 160) -> str:
    """Strip HTML tags, unescape entities, collapse whitespace, and truncate cleanly."""
    if not raw:
        return ""
    text = html.unescape(_TAG_RE.sub(" ", raw))
    text = _WS_RE.sub(" ", text).strip()
    if len(text) <= max_len:
        return text
    return text[: max_len - 1].rstrip() + "…"


def clean_shownotes(raw: str | None, max_len: int = 4000) -> str:
    """Strip HTML tags while preserving line breaks, paragraphs, and timestamps."""
    if not raw:
        return ""
    with_breaks = _BLOCK_BREAK_RE.sub("\n", raw)
    unescaped = html.unescape(_TAG_RE.sub(" ", with_breaks))
    lines = [_HSPACE_RE.sub(" ", line).strip() for line in unescaped.splitlines()]
    text = "\n".join(lines)
    text = _MULTI_NL_RE.sub("\n\n", text).strip()
    if len(text) <= max_len:
        return text
    return text[: max_len - 1].rstrip() + "…"


def to_cst_iso(raw_date: str | float | int | None, fallback: datetime | None = None) -> str:
    """Convert RSS/Atom date strings or Unix timestamps to ISO-8601 +08:00."""
    fallback_dt = fallback or now_cst()
    if raw_date is None or raw_date == "":
        return fallback_dt.isoformat(timespec="seconds")

    if isinstance(raw_date, (int, float)):
        dt = datetime.fromtimestamp(float(raw_date), tz=timezone.utc).astimezone(CST)
        return dt.isoformat(timespec="seconds")

    text = str(raw_date).strip()
    try:
        iso_candidate = text[:-1] + "+00:00" if text.endswith("Z") else text
        dt = datetime.fromisoformat(iso_candidate)
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=CST)
        return dt.astimezone(CST).isoformat(timespec="seconds")
    except ValueError:
        pass

    try:
        dt = email.utils.parsedate_to_datetime(text)
        if dt is not None:
            if dt.tzinfo is None:
                dt = dt.replace(tzinfo=timezone.utc)
            return dt.astimezone(CST).isoformat(timespec="seconds")
    except (TypeError, ValueError):
        pass

    return fallback_dt.isoformat(timespec="seconds")


def http_get_text(
    url: str,
    timeout: int = 12,
    headers: dict[str, str] | None = None,
) -> str:
    """Fetch URL content as decoded text using requests or urllib."""
    req_headers = {"User-Agent": DEFAULT_USER_AGENT}
    if headers:
        req_headers.update(headers)

    if requests is not None:
        resp = requests.get(url, headers=req_headers, timeout=timeout)
        resp.raise_for_status()
        if not resp.encoding or resp.encoding.lower() == "iso-8859-1":
            resp.encoding = resp.apparent_encoding or "utf-8"
        return resp.text

    req = urllib.request.Request(url, headers=req_headers)
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        charset = resp.headers.get_content_charset() or "utf-8"
        return resp.read().decode(charset, errors="replace")


def http_get_json(
    url: str,
    timeout: int = 12,
    headers: dict[str, str] | None = None,
) -> Any:
    """Fetch URL and parse JSON response."""
    return json.loads(http_get_text(url, timeout=timeout, headers=headers))


def format_duration(raw: str | int | None) -> str:
    """Format iTunes duration (seconds or HH:MM:SS) cleanly for display."""
    if raw is None:
        return ""
    text = str(raw).strip()
    if not text:
        return ""
    if text.isdigit():
        total = int(text)
        hours, rem = divmod(total, 3600)
        minutes, seconds = divmod(rem, 60)
        if hours > 0:
            return f"{hours}:{minutes:02d}:{seconds:02d}"
        return f"{minutes}:{seconds:02d}"
    parts = text.split(":")
    if len(parts) == 3 and parts[0].isdigit() and int(parts[0]) == 0:
        return f"{parts[1]}:{parts[2]}"
    return text


def _local_name(tag: str) -> str:
    return tag.split("}", 1)[-1].lower() if "}" in tag else tag.lower()


def _child_text(elem: ET.Element, *names: str) -> str:
    by_name: dict[str, str] = {}
    wanted = {n.lower() for n in names}
    for child in elem:
        lname = _local_name(child.tag)
        if lname in wanted and lname not in by_name:
            text = "".join(child.itertext()).strip()
            if text:
                by_name[lname] = text
    for name in names:
        val = by_name.get(name.lower())
        if val:
            return val
    return ""


def _safe_http_url(raw: str | None) -> str:
    """Return stripped http/https URL or empty string."""
    val = (raw or "").strip()
    if val.lower().startswith(("http://", "https://")):
        return val
    return ""


def normalize_podcast_audio_url(url: str | None) -> str:
    """Rewrite Ximalaya wrapped/403 audio hosts to browser-playable aod.cos.tx.xmcdn.com."""
    clean = _safe_http_url(url)
    if not clean:
        return ""
    parsed = urllib.parse.urlsplit(clean)
    host = parsed.netloc.lower()
    if host.endswith("ximalaya.com"):
        qs = urllib.parse.parse_qs(parsed.query)
        jt_vals = qs.get("jt") or []
        if jt_vals:
            jt_target = _safe_http_url(jt_vals[0])
            if jt_target:
                clean = jt_target
                parsed = urllib.parse.urlsplit(clean)
                host = parsed.netloc.lower()
    if host == "podcast.xmcdn.com":
        return urllib.parse.urlunsplit(
            ("https", "aod.cos.tx.xmcdn.com", parsed.path, parsed.query, "")
        )
    return clean


def _extract_image_from_xml_elem(elem: ET.Element | None) -> str:
    """Extract podcast/article artwork URL from an RSS/Atom element."""
    if elem is None:
        return ""
    for child in elem:
        name = _local_name(child.tag)
        if name == "image":
            href = _safe_http_url(child.attrib.get("href"))
            if href:
                return href
            nested = _safe_http_url(_child_text(child, "url"))
            if nested:
                return nested
        elif name in {"thumbnail", "icon", "logo"}:
            cand = _safe_http_url(child.attrib.get("url") or child.attrib.get("href") or "".join(child.itertext()))
            if cand:
                return cand
        elif name == "content":
            medium = child.attrib.get("medium", "").lower()
            ctype = child.attrib.get("type", "").lower()
            if medium == "image" or ctype.startswith("image/"):
                cand = _safe_http_url(child.attrib.get("url"))
                if cand:
                    return cand
    return ""


def _parse_xml_stdlib(xml_text: str) -> list[dict[str, str]]:
    """Pure-stdlib RSS 2.0 / Atom XML parser."""
    root = ET.fromstring(xml_text.strip())
    root_name = _local_name(root.tag)
    entries: list[dict[str, str]] = []

    if root_name == "feed":
        feed_image = _extract_image_from_xml_elem(root)
        for entry in root:
            if _local_name(entry.tag) != "entry":
                continue
            title = _child_text(entry, "title")
            link = ""
            for child in entry:
                if _local_name(child.tag) == "link":
                    rel = child.attrib.get("rel", "alternate")
                    href = child.attrib.get("href", "").strip()
                    if href and (rel == "alternate" or not link):
                        link = href
            if not link:
                link = _child_text(entry, "id")
            summary = _child_text(entry, "summary", "content")
            published = _child_text(entry, "published", "updated")
            entries.append(
                {
                    "title": title,
                    "url": link,
                    "summary": summary,
                    "published": published,
                    "audio_url": "",
                    "duration": "",
                    "image_url": _extract_image_from_xml_elem(entry) or feed_image,
                }
            )
        return entries

    # RSS 2.0 or RDF
    channel_elem = None
    for elem in root:
        if _local_name(elem.tag) == "channel":
            channel_elem = elem
            break
    channel_image = _extract_image_from_xml_elem(channel_elem)

    items: list[ET.Element] = []
    for elem in root.iter():
        if _local_name(elem.tag) == "item":
            items.append(elem)

    for item in items:
        audio_url = ""
        transcript_url = ""
        transcript_rank = 99
        for child in item:
            tag_name = _local_name(child.tag)
            if tag_name == "enclosure" and not audio_url:
                enc_url = child.attrib.get("url", "").strip()
                enc_type = child.attrib.get("type", "").lower()
                if enc_url and ("audio" in enc_type or not enc_type or enc_url.lower().endswith((".mp3", ".m4a", ".ogg", ".wav"))):
                    audio_url = enc_url
            elif tag_name == "transcript":
                t_url = _safe_http_url(child.attrib.get("url"))
                t_type = child.attrib.get("type", "").lower()
                if t_url:
                    rank = 0 if "vtt" in t_type else 1 if "srt" in t_type else 2 if "json" in t_type else 3 if "text" in t_type else 4
                    if rank < transcript_rank:
                        transcript_rank = rank
                        transcript_url = t_url
        desc_text = _child_text(item, "description", "summary")
        encoded_text = _child_text(item, "encoded")
        shownotes_text = encoded_text if len(encoded_text) > len(desc_text) else desc_text
        entries.append(
            {
                "title": _child_text(item, "title"),
                "url": _child_text(item, "link", "guid") or audio_url,
                "summary": desc_text or encoded_text,
                "shownotes": shownotes_text,
                "published": _child_text(item, "pubdate", "date", "published", "updated"),
                "audio_url": audio_url,
                "duration": _child_text(item, "duration"),
                "image_url": _extract_image_from_xml_elem(item) or channel_image,
                "transcript_url": transcript_url,
            }
        )
    return entries


_ITUNES_IMAGE_RE = re.compile(
    r"""<itunes:image\b[^>]*\bhref\s*=\s*["'](https?://[^"']+)["']""",
    re.IGNORECASE,
)


def _extract_channel_image_from_xml(xml_text: str) -> str:
    """Extract feed-level artwork via XML tree or regex fallback."""
    try:
        root = ET.fromstring(xml_text.strip())
        if _local_name(root.tag) == "feed":
            cand = _extract_image_from_xml_elem(root)
            if cand:
                return cand
        for elem in root:
            if _local_name(elem.tag) == "channel":
                cand = _extract_image_from_xml_elem(elem)
                if cand:
                    return cand
    except ET.ParseError:
        pass
    match = _ITUNES_IMAGE_RE.search(xml_text or "")
    return _safe_http_url(match.group(1)) if match else ""


def _feedparser_image_url(obj: Any) -> str:
    if not obj:
        return ""
    for key in ("image", "itunes_image"):
        val = obj.get(key)
        if isinstance(val, dict):
            cand = _safe_http_url(val.get("href") or val.get("url"))
            if cand:
                return cand
        elif isinstance(val, str):
            cand = _safe_http_url(val)
            if cand:
                return cand
    for thumb in obj.get("media_thumbnail") or []:
        if isinstance(thumb, dict):
            cand = _safe_http_url(thumb.get("url"))
            if cand:
                return cand
    for media in obj.get("media_content") or []:
        if isinstance(media, dict):
            medium = str(media.get("medium") or "").lower()
            mtype = str(media.get("type") or "").lower()
            if medium == "image" or mtype.startswith("image/"):
                cand = _safe_http_url(media.get("url"))
                if cand:
                    return cand
    for link in obj.get("links") or []:
        if isinstance(link, dict):
            rel = str(link.get("rel") or "").lower()
            ltype = str(link.get("type") or "").lower()
            if rel == "image" or ltype.startswith("image/"):
                cand = _safe_http_url(link.get("href"))
                if cand:
                    return cand
    return _safe_http_url(obj.get("logo") or obj.get("icon"))


def parse_rss_or_atom(
    xml_text: str,
    source_meta: dict[str, Any],
    limit: int = 12,
    fallback_time: datetime | None = None,
) -> list[dict[str, Any]]:
    """Parse RSS 2.0 or Atom XML text into normalized feed item dictionaries."""
    raw_entries: list[dict[str, str]] = []
    meta_image = _safe_http_url(source_meta.get("image_url"))

    if feedparser is not None:
        parsed = feedparser.parse(xml_text)
        channel_image = (
            _feedparser_image_url(parsed.get("feed"))
            or _extract_channel_image_from_xml(xml_text)
            or meta_image
        )
        for entry in parsed.entries[:limit]:
            summary_raw = entry.get("summary") or ""
            content_raw = entry["content"][0].get("value", "") if entry.get("content") else ""
            if not summary_raw and content_raw:
                summary_raw = content_raw
            shownotes_raw = content_raw if len(content_raw) > len(summary_raw) else summary_raw
            audio_url = ""
            for enc in entry.get("enclosures") or []:
                href = (enc.get("href") or enc.get("url") or "").strip()
                enc_type = str(enc.get("type") or "").lower()
                if href and ("audio" in enc_type or not enc_type):
                    audio_url = href
                    break
            transcript_url = ""
            t_raw = entry.get("podcast_transcript")
            if isinstance(t_raw, dict):
                transcript_url = _safe_http_url(t_raw.get("url"))
            elif isinstance(t_raw, list):
                best_rank = 99
                for tc in t_raw:
                    if isinstance(tc, dict):
                        tu = _safe_http_url(tc.get("url"))
                        tt = str(tc.get("type") or "").lower()
                        if tu:
                            r = 0 if "vtt" in tt else 1 if "srt" in tt else 2 if "json" in tt else 3
                            if r < best_rank:
                                best_rank = r
                                transcript_url = tu
            raw_entries.append(
                {
                    "title": entry.get("title", ""),
                    "url": entry.get("link", "") or audio_url,
                    "summary": summary_raw,
                    "shownotes": shownotes_raw,
                    "published": (
                        entry.get("published")
                        or entry.get("updated")
                        or entry.get("created")
                        or ""
                    ),
                    "audio_url": audio_url,
                    "duration": str(entry.get("itunes_duration") or ""),
                    "image_url": _feedparser_image_url(entry) or channel_image,
                    "transcript_url": transcript_url,
                }
            )

    if not raw_entries:
        raw_entries = _parse_xml_stdlib(xml_text)[:limit]

    category = source_meta.get("category", "rss")
    items: list[dict[str, Any]] = []
    for entry in raw_entries[:limit]:
        title = clean_text(entry.get("title"), max_len=140)
        audio_url = normalize_podcast_audio_url(entry.get("audio_url"))
        url = (entry.get("url") or "").strip() or audio_url
        if not title or not url:
            continue
        duration = format_duration(entry.get("duration"))
        meta_badge = source_meta.get("meta_badge", "")
        if category == "podcast" and not meta_badge:
            meta_badge = f"🎧 {duration}" if duration else "🎧 播客"
        item_dict: dict[str, Any] = {
            "id": make_item_id(url, title),
            "title": title,
            "url": url,
            "summary": clean_text(entry.get("summary"), max_len=160),
            "source_id": source_meta["id"],
            "source_name": source_meta["name"],
            "category": category,
            "tag": source_meta.get("tag", "订阅"),
            "published_at": to_cst_iso(entry.get("published"), fallback=fallback_time),
            "meta_badge": meta_badge,
            "discussion_url": "",
            "audio_url": audio_url,
            "duration": duration,
            "image_url": _safe_http_url(entry.get("image_url")),
        }
        if category == "podcast":
            item_dict["shownotes"] = clean_shownotes(
                entry.get("shownotes") or entry.get("summary"), max_len=4000
            )
            item_dict["transcript_url"] = _safe_http_url(entry.get("transcript_url"))
        items.append(item_dict)
    return items


def is_xiaoyuzhou_podcast_url(url: str) -> bool:
    """Return True if URL points to a XiaoYuZhou podcast web page."""
    return "xiaoyuzhoufm.com/podcast/" in (url or "").lower()


def extract_apple_podcast_id(url: str) -> str:
    """Extract numeric Apple Podcasts show ID from podcasts.apple.com URLs, or empty string."""
    match = _APPLE_PODCAST_ID_RE.search(url or "")
    return match.group(1) if match else ""


def resolve_apple_podcast_feed_url(
    url: str,
    json_fetcher: Callable[..., Any] = http_get_json,
) -> str:
    """Resolve an Apple Podcasts web URL to its official RSS feedUrl via iTunes Lookup API."""
    pod_id = extract_apple_podcast_id(url)
    if not pod_id:
        raise ValueError("Invalid Apple Podcasts URL (missing id)")
    lookup_url = f"https://itunes.apple.com/lookup?id={pod_id}&entity=podcast"
    data = json_fetcher(lookup_url)
    results = data.get("results") if isinstance(data, dict) else None
    feed_url = ""
    if isinstance(results, list) and results:
        feed_url = _safe_http_url((results[0] or {}).get("feedUrl"))
    if not feed_url:
        raise ValueError("Apple Podcasts show has no public RSS feedUrl")
    return feed_url


def parse_xiaoyuzhou_podcast(
    html_text: str,
    source_meta: dict[str, Any],
    limit: int = 6,
    fallback_time: datetime | None = None,
) -> list[dict[str, Any]]:
    """Parse XiaoYuZhou podcast SSR HTML (__NEXT_DATA__) into normalized episode items."""
    match = _NEXT_DATA_RE.search(html_text or "")
    if not match:
        raise ValueError("XiaoYuZhou page missing __NEXT_DATA__ payload")

    payload = json.loads(match.group(1))
    pod = ((payload.get("props") or {}).get("pageProps") or {}).get("podcast")
    if not isinstance(pod, dict):
        raise ValueError("XiaoYuZhou __NEXT_DATA__ missing podcast object")

    pod_img_obj = pod.get("image") if isinstance(pod.get("image"), dict) else {}
    show_image = (
        _safe_http_url(pod_img_obj.get("picUrl") or pod_img_obj.get("largePicUrl"))
        or _safe_http_url(source_meta.get("image_url"))
    )
    category = source_meta.get("category", "podcast")
    episodes = pod.get("episodes") or []

    items: list[dict[str, Any]] = []
    for ep in episodes[:limit]:
        if not isinstance(ep, dict):
            continue
        title = clean_text(ep.get("title"), max_len=140)
        enc_url = (ep.get("enclosure") or {}).get("url") if isinstance(ep.get("enclosure"), dict) else ""
        media_url = (
            ((ep.get("media") or {}).get("source") or {}).get("url")
            if isinstance(ep.get("media"), dict)
            else ""
        )
        audio_url = _safe_http_url(enc_url or media_url)
        eid = str(ep.get("eid") or "").strip()
        url = f"https://www.xiaoyuzhoufm.com/episode/{eid}" if eid else audio_url
        if not title or not url:
            continue

        duration = format_duration(ep.get("duration"))
        meta_badge = source_meta.get("meta_badge", "")
        if category == "podcast" and not meta_badge:
            meta_badge = f"🎧 {duration}" if duration else "🎧 播客"

        ep_img_obj = ep.get("image") if isinstance(ep.get("image"), dict) else {}
        image_url = (
            _safe_http_url(ep_img_obj.get("picUrl") or ep_img_obj.get("largePicUrl"))
            or show_image
        )
        notes_raw = ep.get("shownotes") or ep.get("description") or ""
        items.append(
            {
                "id": make_item_id(url, title),
                "title": title,
                "url": url,
                "summary": clean_text(ep.get("description") or ep.get("shownotes"), max_len=160),
                "shownotes": clean_shownotes(notes_raw, max_len=4000),
                "source_id": source_meta["id"],
                "source_name": source_meta["name"],
                "category": category,
                "tag": source_meta.get("tag", "订阅"),
                "published_at": to_cst_iso(ep.get("pubDate"), fallback=fallback_time),
                "meta_badge": meta_badge,
                "discussion_url": "",
                "audio_url": audio_url,
                "duration": duration,
                "image_url": image_url,
            }
        )
    return items


class _GitHubTrendingHTMLParser(HTMLParser):
    """Minimal pure-stdlib fallback parser for GitHub Trending Box-row articles."""

    def __init__(self) -> None:
        super().__init__()
        self.rows: list[dict[str, str]] = []
        self._in_article = False
        self._article_depth = 0
        self._capture: str | None = None
        self._buf: list[str] = []
        self._current: dict[str, str] = {}

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        attr_map = {k: (v or "") for k, v in attrs}
        classes = attr_map.get("class", "").split()

        if tag == "article" and "Box-row" in classes:
            self._in_article = True
            self._article_depth = 1
            self._current = {"repo": "", "desc": "", "lang": "", "stars": ""}
            return

        if not self._in_article:
            return

        self._article_depth += 1
        if tag == "a" and not self._current["repo"]:
            href = attr_map.get("href", "").strip("/")
            if href and href.count("/") == 1 and "stargazers" not in href:
                self._current["repo"] = href
                return

        if tag == "p" and not self._current["desc"]:
            self._capture = "desc"
            self._buf = []
        elif tag == "span" and attr_map.get("itemprop") == "programmingLanguage":
            self._capture = "lang"
            self._buf = []
        elif tag == "span" and "float-sm-right" in classes:
            self._capture = "stars"
            self._buf = []

    def handle_data(self, data: str) -> None:
        if self._capture:
            self._buf.append(data)

    def handle_endtag(self, tag: str) -> None:
        if not self._in_article:
            return

        if self._capture and tag in {"p", "span"}:
            text = _WS_RE.sub(" ", "".join(self._buf)).strip()
            if text and not self._current[self._capture]:
                self._current[self._capture] = text
            self._capture = None
            self._buf = []

        self._article_depth -= 1
        if self._article_depth <= 0:
            if self._current.get("repo"):
                self.rows.append(self._current)
            self._in_article = False


def parse_github_trending_html(
    html_text: str,
    limit: int = 12,
    fetched_at: datetime | None = None,
) -> list[dict[str, Any]]:
    """Parse GitHub Trending page HTML into normalized feed items."""
    timestamp = (fetched_at or now_cst()).isoformat(timespec="seconds")
    parsed_rows: list[dict[str, str]] = []

    if BeautifulSoup is not None:
        soup = BeautifulSoup(html_text, "html.parser")
        for article in soup.select("article.Box-row")[:limit]:
            link_el = article.select_one("h2 a")
            if not link_el or not link_el.get("href"):
                continue
            repo_path = link_el["href"].strip("/")
            desc_el = article.select_one("p")
            lang_el = article.select_one('[itemprop="programmingLanguage"]')
            stars_el = article.select_one("span.d-inline-block.float-sm-right")
            parsed_rows.append(
                {
                    "repo": repo_path,
                    "desc": desc_el.get_text(" ", strip=True) if desc_el else "",
                    "lang": lang_el.get_text(strip=True) if lang_el else "",
                    "stars": stars_el.get_text(" ", strip=True) if stars_el else "",
                }
            )
    else:
        parser = _GitHubTrendingHTMLParser()
        parser.feed(html_text)
        parsed_rows = parser.rows[:limit]

    items: list[dict[str, Any]] = []
    for row in parsed_rows[:limit]:
        repo = _WS_RE.sub("", row["repo"])
        url = f"https://github.com/{repo}"
        badge_parts = [p for p in (row.get("lang"), row.get("stars")) if p]
        items.append(
            {
                "id": make_item_id(url, repo),
                "title": repo,
                "url": url,
                "summary": clean_text(row.get("desc"), max_len=160) or "GitHub 今日热门开源项目",
                "source_id": "github_trending",
                "source_name": "GitHub Trending",
                "category": "github",
                "tag": row.get("lang") or "开源",
                "published_at": timestamp,
                "meta_badge": " · ".join(badge_parts),
                "discussion_url": "",
            }
        )
    return items


def fetch_github_trending(cfg: dict[str, Any], fetcher: Callable[..., str] = http_get_text) -> list[dict[str, Any]]:
    """Fetch and parse GitHub Trending repositories."""
    since = cfg.get("since", "daily")
    limit = int(cfg.get("limit", 12))
    url = f"https://github.com/trending?since={urllib.parse.quote(str(since))}"
    html_text = fetcher(url)
    return parse_github_trending_html(html_text, limit=limit)


def fetch_hacker_news(
    cfg: dict[str, Any],
    json_fetcher: Callable[..., Any] = http_get_json,
) -> list[dict[str, Any]]:
    """Fetch top stories from Hacker News Firebase API."""
    limit = int(cfg.get("limit", 12))
    story_ids = json_fetcher("https://hacker-news.firebaseio.com/v0/topstories.json")
    target_ids = [int(i) for i in (story_ids or [])[:limit]]

    def _get_story(sid: int) -> dict[str, Any] | None:
        return json_fetcher(f"https://hacker-news.firebaseio.com/v0/item/{sid}.json")

    stories_by_id: dict[int, dict[str, Any]] = {}
    with ThreadPoolExecutor(max_workers=6) as pool:
        future_map = {pool.submit(_get_story, sid): sid for sid in target_ids}
        for fut in as_completed(future_map):
            sid = future_map[fut]
            try:
                data = fut.result()
                if data and data.get("title"):
                    stories_by_id[sid] = data
            except Exception:
                continue

    items: list[dict[str, Any]] = []
    for sid in target_ids:
        data = stories_by_id.get(sid)
        if not data:
            continue
        discussion_url = f"https://news.ycombinator.com/item?id={sid}"
        url = data.get("url") or discussion_url
        score = data.get("score", 0)
        comments = data.get("descendants", 0)
        domain = urllib.parse.urlsplit(url).netloc.removeprefix("www.")
        items.append(
            {
                "id": make_item_id(url, data["title"]),
                "title": clean_text(data["title"], max_len=140),
                "url": url,
                "summary": clean_text(data.get("text"), max_len=160) or f"来源域名：{domain or 'news.ycombinator.com'}",
                "source_id": "hacker_news",
                "source_name": "Hacker News",
                "category": "hn",
                "tag": "HN 热榜",
                "published_at": to_cst_iso(data.get("time")),
                "meta_badge": f"{score} 分 · {comments} 评论",
                "discussion_url": discussion_url,
            }
        )
    return items


def fetch_v2ex_hot(
    cfg: dict[str, Any],
    json_fetcher: Callable[..., Any] = http_get_json,
) -> list[dict[str, Any]]:
    """Fetch hot topics from V2EX public JSON API."""
    limit = int(cfg.get("limit", 12))
    topics = json_fetcher("https://www.v2ex.com/api/topics/hot.json")
    items: list[dict[str, Any]] = []
    for topic in (topics or [])[:limit]:
        title = clean_text(topic.get("title"), max_len=140)
        url = (topic.get("url") or "").strip()
        if not title or not url:
            continue
        node_title = (topic.get("node") or {}).get("title") or "V2EX"
        replies = topic.get("replies", 0)
        items.append(
            {
                "id": make_item_id(url, title),
                "title": title,
                "url": url,
                "summary": clean_text(topic.get("content"), max_len=160) or f"节点：{node_title}",
                "source_id": "v2ex_hot",
                "source_name": "V2EX 热门",
                "category": "v2ex",
                "tag": node_title,
                "published_at": to_cst_iso(topic.get("created")),
                "meta_badge": f"{replies} 回复",
                "discussion_url": url,
            }
        )
    return items


def fetch_reddit_rss(
    cfg: dict[str, Any],
    text_fetcher: Callable[..., str] = http_get_text,
) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    """Fetch selected subreddits via official RSS endpoints."""
    subreddits = cfg.get("subreddits") or []
    limit_per_sub = int(cfg.get("limit_per_sub", 6))
    all_items: list[dict[str, Any]] = []
    statuses: list[dict[str, Any]] = []

    for sub in subreddits:
        sub_name = str(sub).strip()
        if not sub_name:
            continue
        source_meta = {
            "id": f"reddit_{sub_name.lower()}",
            "name": f"r/{sub_name}",
            "category": "reddit",
            "tag": "Reddit",
        }
        rss_url = f"https://www.reddit.com/r/{urllib.parse.quote(sub_name)}/.rss"
        try:
            xml_text = text_fetcher(rss_url, headers={"User-Agent": REDDIT_USER_AGENT})
            items = parse_rss_or_atom(xml_text, source_meta, limit=limit_per_sub)
            all_items.extend(items)
            statuses.append(
                {
                    "id": source_meta["id"],
                    "name": source_meta["name"],
                    "category": "reddit",
                    "ok": True,
                    "count": len(items),
                    "error": "",
                }
            )
        except Exception as exc:  # noqa: BLE001
            statuses.append(
                {
                    "id": source_meta["id"],
                    "name": source_meta["name"],
                    "category": "reddit",
                    "ok": False,
                    "count": 0,
                    "error": str(exc)[:180],
                }
            )
    return all_items, statuses


def build_feeds_payload(
    config: dict[str, Any],
    text_fetcher: Callable[..., str] = http_get_text,
    json_fetcher: Callable[..., Any] = http_get_json,
    generated_at: datetime | None = None,
) -> dict[str, Any]:
    """Run all configured feed & community sources concurrently and build payload."""
    max_items = int(config.get("max_items_per_source", 12))
    rss_feeds = config.get("rss_feeds") or []
    podcasts = config.get("podcasts") or []
    aggregators = config.get("aggregators") or {}

    collected_items: list[dict[str, Any]] = []
    sources_status: list[dict[str, Any]] = []

    def _run_rss(feed_cfg: dict[str, Any], default_limit: int) -> tuple[list[dict[str, Any]], dict[str, Any]]:
        limit = int(feed_cfg.get("limit", default_limit))
        try:
            target_url = str(feed_cfg["url"])
            if extract_apple_podcast_id(target_url):
                target_url = resolve_apple_podcast_feed_url(target_url, json_fetcher=json_fetcher)
            raw_text = text_fetcher(target_url)
            if is_xiaoyuzhou_podcast_url(target_url):
                items = parse_xiaoyuzhou_podcast(raw_text, feed_cfg, limit=limit)
            else:
                items = parse_rss_or_atom(raw_text, feed_cfg, limit=limit)
            return items, {
                "id": feed_cfg["id"],
                "name": feed_cfg["name"],
                "category": feed_cfg.get("category", "rss"),
                "ok": True,
                "count": len(items),
                "error": "",
            }
        except Exception as exc:  # noqa: BLE001
            return [], {
                "id": feed_cfg["id"],
                "name": feed_cfg["name"],
                "category": feed_cfg.get("category", "rss"),
                "ok": False,
                "count": 0,
                "error": str(exc)[:180],
            }

    def _make_rss_task(
        feed_cfg: dict[str, Any],
        default_limit: int,
    ) -> Callable[[], tuple[list[dict[str, Any]], list[dict[str, Any]]]]:
        def _task() -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
            items, status = _run_rss(feed_cfg, default_limit)
            return items, [status]

        return _task

    tasks: list[Callable[[], tuple[list[dict[str, Any]], list[dict[str, Any]]]]] = []
    for feed_cfg in rss_feeds:
        tasks.append(_make_rss_task(feed_cfg, max_items))
    for pod_cfg in podcasts:
        pod_meta = {**pod_cfg, "category": pod_cfg.get("category", "podcast")}
        tasks.append(_make_rss_task(pod_meta, min(max_items, 6)))

    if (aggregators.get("github_trending") or {}).get("enabled"):
        gh_cfg = aggregators["github_trending"]

        def _run_gh() -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
            try:
                items = fetch_github_trending(gh_cfg, fetcher=text_fetcher)
                return items, [{
                    "id": "github_trending",
                    "name": gh_cfg.get("name", "GitHub Trending"),
                    "category": "github",
                    "ok": True,
                    "count": len(items),
                    "error": "",
                }]
            except Exception as exc:  # noqa: BLE001
                return [], [{
                    "id": "github_trending",
                    "name": gh_cfg.get("name", "GitHub Trending"),
                    "category": "github",
                    "ok": False,
                    "count": 0,
                    "error": str(exc)[:180],
                }]

        tasks.append(_run_gh)

    if (aggregators.get("hacker_news") or {}).get("enabled"):
        hn_cfg = aggregators["hacker_news"]

        def _run_hn() -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
            try:
                items = fetch_hacker_news(hn_cfg, json_fetcher=json_fetcher)
                return items, [{
                    "id": "hacker_news",
                    "name": hn_cfg.get("name", "Hacker News"),
                    "category": "hn",
                    "ok": True,
                    "count": len(items),
                    "error": "",
                }]
            except Exception as exc:  # noqa: BLE001
                return [], [{
                    "id": "hacker_news",
                    "name": hn_cfg.get("name", "Hacker News"),
                    "category": "hn",
                    "ok": False,
                    "count": 0,
                    "error": str(exc)[:180],
                }]

        tasks.append(_run_hn)

    if (aggregators.get("v2ex_hot") or {}).get("enabled"):
        v2_cfg = aggregators["v2ex_hot"]

        def _run_v2ex() -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
            try:
                items = fetch_v2ex_hot(v2_cfg, json_fetcher=json_fetcher)
                return items, [{
                    "id": "v2ex_hot",
                    "name": v2_cfg.get("name", "V2EX 热门"),
                    "category": "v2ex",
                    "ok": True,
                    "count": len(items),
                    "error": "",
                }]
            except Exception as exc:  # noqa: BLE001
                return [], [{
                    "id": "v2ex_hot",
                    "name": v2_cfg.get("name", "V2EX 热门"),
                    "category": "v2ex",
                    "ok": False,
                    "count": 0,
                    "error": str(exc)[:180],
                }]

        tasks.append(_run_v2ex)

    if (aggregators.get("reddit") or {}).get("enabled"):
        rd_cfg = aggregators["reddit"]
        tasks.append(lambda: fetch_reddit_rss(rd_cfg, text_fetcher=text_fetcher))

    with ThreadPoolExecutor(max_workers=6) as pool:
        futures = [pool.submit(fn) for fn in tasks]
        for fut in as_completed(futures):
            items, statuses = fut.result()
            collected_items.extend(items)
            sources_status.extend(statuses)

    # Deduplicate by normalized URL, preserving newest items first
    collected_items.sort(key=lambda item: item.get("published_at", ""), reverse=True)
    seen_urls: set[str] = set()
    deduped_items: list[dict[str, Any]] = []
    for item in collected_items:
        norm = normalize_url(item.get("url", ""))
        key = norm or item["id"]
        if key in seen_urls:
            continue
        seen_urls.add(key)
        deduped_items.append(item)

    sources_status.sort(key=lambda s: (not s["ok"], s["category"], s["name"]))
    timestamp = (generated_at or now_cst()).isoformat(timespec="seconds")
    return {
        "updated_at": timestamp,
        "is_seed": False,
        "total_items": len(deduped_items),
        "sources_status": sources_status,
        "items": deduped_items,
    }


def read_private_podcast_config_from_gist(
    token: str,
    gist_id: str,
    opener: Callable[..., Any] = urllib.request.urlopen,
) -> list[dict[str, Any]]:
    """Read private podcast subscription list from the user's Private GitHub Gist."""
    clean_token = (token or "").strip()
    clean_id = (gist_id or "").strip()
    if not clean_token or not clean_id:
        return []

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
        file_obj = (data.get("files") or {}).get(GIST_PODCAST_CONFIG_FILENAME)
        if not file_obj or not file_obj.get("content"):
            return []
        parsed = json.loads(file_obj["content"])
        if isinstance(parsed, dict) and isinstance(parsed.get("podcasts"), list):
            return [p for p in parsed["podcasts"] if isinstance(p, dict) and p.get("url")]
        if isinstance(parsed, list):
            return [p for p in parsed if isinstance(p, dict) and p.get("url")]
        return []
    except Exception:  # noqa: BLE001
        return []


def write_private_podcasts_to_gist(
    token: str,
    gist_id: str,
    payload: dict[str, Any],
    opener: Callable[..., Any] = urllib.request.urlopen,
) -> bool:
    """Persist fetched private podcast episodes to the user's Private GitHub Gist."""
    clean_token = (token or "").strip()
    clean_id = (gist_id or "").strip()
    if not clean_token or not clean_id:
        return False

    body = json.dumps(
        {
            "files": {
                GIST_PODCAST_DATA_FILENAME: {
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


def sync_private_podcasts_to_gist(
    token: str,
    gist_id: str,
    max_items_per_source: int = 6,
    text_fetcher: Callable[..., str] = http_get_text,
    json_fetcher: Callable[..., Any] = http_get_json,
    opener: Callable[..., Any] = urllib.request.urlopen,
) -> dict[str, Any] | None:
    """Fetch user's private podcast subscriptions and save only to Private Gist."""
    clean_token = (token or "").strip()
    clean_id = (gist_id or "").strip()
    if not clean_token or not clean_id:
        return None

    podcasts = read_private_podcast_config_from_gist(clean_token, clean_id, opener=opener)
    payload = build_feeds_payload(
        {
            "max_items_per_source": max_items_per_source,
            "rss_feeds": [],
            "podcasts": podcasts,
            "aggregators": {},
        },
        text_fetcher=text_fetcher,
        json_fetcher=json_fetcher,
    )
    payload["private_mode"] = True
    ok = write_private_podcasts_to_gist(clean_token, clean_id, payload, opener=opener)
    if ok:
        print(
            f"[fetch_feeds] Private podcasts synced to Private Gist: "
            f"{len(podcasts)} shows, {payload['total_items']} episodes (details kept private)."
        )
    else:
        print("[fetch_feeds] Warning: failed to persist private podcasts to Private Gist.")
    return payload


def main(
    config_path: Path = DEFAULT_CONFIG_PATH,
    output_path: Path = DEFAULT_OUTPUT_PATH,
) -> dict[str, Any]:
    """Load feed configuration, aggregate all sources, and write output JSON."""
    config = json.loads(config_path.read_text(encoding="utf-8"))
    payload = build_feeds_payload(config)

    # If every single source failed (e.g. transient outage), preserve existing items if any
    ok_sources = sum(1 for s in payload["sources_status"] if s["ok"])
    if ok_sources == 0 and output_path.exists():
        print("[fetch_feeds] All sources failed; keeping previous data file.")
    else:
        output_path.parent.mkdir(parents=True, exist_ok=True)
        tmp_path = output_path.with_suffix(".json.tmp")
        tmp_path.write_text(
            json.dumps(payload, ensure_ascii=False, indent=2) + "\n",
            encoding="utf-8",
        )
        tmp_path.replace(output_path)
        print(
            f"[fetch_feeds] Updated {output_path} with {payload['total_items']} items "
            f"({ok_sources}/{len(payload['sources_status'])} sources ok)."
        )

    gist_token = os.environ.get("SYNC_GIST_TOKEN", "").strip()
    gist_id = os.environ.get("SYNC_GIST_ID", "").strip()
    if gist_token and gist_id:
        sync_private_podcasts_to_gist(
            gist_token,
            gist_id,
            max_items_per_source=min(int(config.get("max_items_per_source", 6)), 10),
        )
    return payload


if __name__ == "__main__":
    main()
