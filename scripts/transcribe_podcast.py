"""Generate or fetch timestamped podcast transcripts and store them in Private Gist."""

from __future__ import annotations

import html
import json
import os
import re
import shutil
import subprocess
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Callable
from urllib.parse import urljoin, urlsplit

try:
    import requests
except ImportError:  # pragma: no cover - stdlib fallback
    requests = None

CST = timezone(timedelta(hours=8))
DEFAULT_USER_AGENT = (
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"
)
GIST_PODCAST_DATA_FILENAME = "daily_hub_podcasts_data.json"
GIST_STATE_FILENAME = "daily_hub_state.json"
GIST_TRANSCRIPTS_FILENAME = "daily_hub_podcast_transcripts.json"
MAX_STORED_TRANSCRIPTS = 25

_TS_ARROW_RE = re.compile(
    r"^\s*((?:\d{1,2}:)?\d{2}:\d{2}(?:[.,]\d{1,3})?)\s*-->\s*((?:\d{1,2}:)?\d{2}:\d{2}(?:[.,]\d{1,3})?)"
)
_TAG_RE = re.compile(r"<[^>]+>")
_WS_RE = re.compile(r"\s+")
_CJK_HAN_RE = re.compile(r"[\u4e00-\u9fff]")
_JP_KANA_RE = re.compile(r"[\u3040-\u30ff]")


def infer_episode_language(episode: dict[str, Any], requested_lang: str = "auto") -> str:
    """Infer transcription language from episode metadata when auto is requested."""
    req = str(requested_lang or "").strip().lower()
    if req and req != "auto":
        return req
    meta_text = f"{episode.get('source_name') or ''} {episode.get('title') or ''} {episode.get('summary') or ''}"
    if len(_JP_KANA_RE.findall(meta_text)) >= 3:
        return "ja"
    if len(_CJK_HAN_RE.findall(meta_text)) >= 2:
        return "zh"
    return "auto"


def now_ms() -> int:
    return int(datetime.now(CST).timestamp() * 1000)


def parse_timestamp_seconds(ts_str: str) -> float:
    """Parse HH:MM:SS.mmm, HH:MM:SS,mmm, MM:SS.mmm, or MM:SS to seconds."""
    clean = str(ts_str or "").strip().replace(",", ".")
    if not clean:
        return 0.0
    parts = clean.split(":")
    try:
        if len(parts) == 3:
            return int(parts[0]) * 3600 + int(parts[1]) * 60 + float(parts[2])
        if len(parts) == 2:
            return int(parts[0]) * 60 + float(parts[1])
        return float(parts[0])
    except ValueError:
        return 0.0


def normalize_segments(segments: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Clean whitespace, drop empty entries, and ensure monotonic start/end timestamps."""
    cleaned: list[dict[str, Any]] = []
    for seg in segments or []:
        if not isinstance(seg, dict):
            continue
        text = _WS_RE.sub(" ", _TAG_RE.sub(" ", str(seg.get("t") or ""))).strip()
        if not text:
            continue
        try:
            start = max(0.0, float(seg.get("s", 0.0)))
            end = max(start, float(seg.get("e", start)))
        except (TypeError, ValueError):
            continue
        cleaned.append({"s": round(start, 2), "e": round(end, 2), "t": text})
    cleaned.sort(key=lambda item: (item["s"], item["e"]))
    return cleaned


def parse_srt_or_vtt(raw_text: str) -> list[dict[str, Any]]:
    """Parse SRT or WebVTT subtitles into normalized [{s, e, t}] segments."""
    text = str(raw_text or "").replace("\ufeff", "").replace("\r\n", "\n").replace("\r", "\n")
    blocks = re.split(r"\n{2,}", text)
    segments: list[dict[str, Any]] = []

    for block in blocks:
        lines = [line.strip() for line in block.split("\n") if line.strip()]
        if not lines:
            continue
        if lines[0].upper().startswith("WEBVTT") or lines[0].upper().startswith("NOTE"):
            continue
        arrow_idx = -1
        match = None
        for idx, line in enumerate(lines[:3]):
            m = _TS_ARROW_RE.match(line)
            if m:
                arrow_idx = idx
                match = m
                break
        if arrow_idx < 0 or not match:
            continue
        start = parse_timestamp_seconds(match.group(1))
        end = parse_timestamp_seconds(match.group(2))
        body = " ".join(lines[arrow_idx + 1 :]).strip()
        if body:
            segments.append({"s": start, "e": end, "t": body})

    return normalize_segments(segments)


def parse_json_transcript(data: Any) -> list[dict[str, Any]]:
    """Parse Podcasting 2.0 JSON or Whisper verbose_json transcripts."""
    if not isinstance(data, dict):
        return []
    raw_segments = data.get("segments")
    if not isinstance(raw_segments, list):
        return []
    out: list[dict[str, Any]] = []
    for seg in raw_segments:
        if not isinstance(seg, dict):
            continue
        if "startTime" in seg or "body" in seg:
            out.append(
                {
                    "s": seg.get("startTime", 0.0),
                    "e": seg.get("endTime", seg.get("startTime", 0.0)),
                    "t": seg.get("body", ""),
                }
            )
        else:
            out.append(
                {
                    "s": seg.get("start", 0.0),
                    "e": seg.get("end", seg.get("start", 0.0)),
                    "t": seg.get("text", ""),
                }
            )
    return normalize_segments(out)


def normalize_playable_audio_url(url: str) -> str:
    clean = str(url or "").strip()
    if not clean:
        return ""
    try:
        parsed = urllib.parse.urlsplit(clean)
        if parsed.netloc.lower().endswith("ximalaya.com"):
            jt_vals = urllib.parse.parse_qs(parsed.query).get("jt") or []
            if jt_vals and jt_vals[0].startswith(("http://", "https://")):
                clean = jt_vals[0]
                parsed = urllib.parse.urlsplit(clean)
        if parsed.netloc.lower() == "podcast.xmcdn.com":
            return urllib.parse.urlunsplit(("https", "aod.cos.tx.xmcdn.com", parsed.path, parsed.query, ""))
    except Exception:
        pass
    return clean


def _gist_get_files(
    token: str,
    gist_id: str,
    opener: Callable[..., Any] = urllib.request.urlopen,
) -> dict[str, Any]:
    req = urllib.request.Request(
        f"https://api.github.com/gists/{urllib.parse.quote(gist_id)}",
        headers={
            "Accept": "application/vnd.github+json",
            "Authorization": f"Bearer {token}",
            "User-Agent": "personal-daily-hub/1.0",
            "X-GitHub-Api-Version": "2022-11-28",
        },
        method="GET",
    )
    with opener(req, timeout=20) as resp:
        data = json.loads(resp.read().decode("utf-8"))
    return data.get("files") or {}


def find_episode_in_files(files: dict[str, Any], episode_id: str) -> dict[str, Any] | None:
    """Locate episode metadata from Private Gist file contents without leaking details."""
    target_id = str(episode_id or "").strip()
    if not target_id:
        return None

    data_file = files.get(GIST_PODCAST_DATA_FILENAME) or {}
    if data_file.get("content"):
        try:
            parsed = json.loads(data_file["content"])
            for item in parsed.get("items") or []:
                if isinstance(item, dict) and str(item.get("id") or "") == target_id:
                    return item
        except Exception:
            pass

    state_file = files.get(GIST_STATE_FILENAME) or {}
    if state_file.get("content"):
        try:
            parsed = json.loads(state_file["content"])
            podcasts = parsed.get("podcasts") or {}
            cur = podcasts.get("currentEpisode")
            if isinstance(cur, dict) and str(cur.get("id") or "") == target_id:
                return cur
            for item in podcasts.get("playlist") or []:
                if isinstance(item, dict) and str(item.get("id") or "") == target_id:
                    return item
        except Exception:
            pass

    return None


def prune_transcripts_map(transcripts: dict[str, Any], max_items: int = MAX_STORED_TRANSCRIPTS) -> dict[str, Any]:
    """Keep at most max_items newest transcripts sorted by updatedAt."""
    entries = [
        (k, v)
        for k, v in (transcripts or {}).items()
        if isinstance(v, dict) and isinstance(v.get("segments"), list)
    ]
    entries.sort(key=lambda pair: int(pair[1].get("updatedAt") or 0), reverse=True)
    return {k: v for k, v in entries[:max_items]}


def read_transcripts_from_files(
    files: dict[str, Any],
    token: str = "",
    opener: Callable[..., Any] = urllib.request.urlopen,
) -> dict[str, Any]:
    file_obj = files.get(GIST_TRANSCRIPTS_FILENAME) or {}
    raw_content = ""
    if file_obj.get("truncated") and file_obj.get("raw_url"):
        headers = {"User-Agent": "personal-daily-hub/1.0"}
        if token:
            headers["Authorization"] = f"Bearer {token}"
        req = urllib.request.Request(str(file_obj["raw_url"]), headers=headers, method="GET")
        try:
            with opener(req, timeout=25) as resp:
                raw_content = resp.read().decode("utf-8")
        except Exception:
            raw_content = str(file_obj.get("content") or "")
    else:
        raw_content = str(file_obj.get("content") or "")
    if not raw_content:
        return {}
    try:
        parsed = json.loads(raw_content)
        tmap = parsed.get("transcripts")
        return tmap if isinstance(tmap, dict) else {}
    except Exception:
        return {}


def _extract_http_error_message(exc: urllib.error.HTTPError) -> str:
    try:
        raw = exc.read().decode("utf-8", errors="replace")
        parsed = json.loads(raw)
        if isinstance(parsed, dict) and parsed.get("message"):
            return str(parsed["message"])[:200]
        return raw.strip()[:200] or str(exc.reason or "")
    except Exception:
        return str(exc.reason or "")


_EXCLUDED_WP_HOSTS = {
    "youtube.com",
    "www.youtube.com",
    "youtu.be",
    "twitter.com",
    "x.com",
    "bit.ly",
    "t.co",
    "apple.com",
    "podcasts.apple.com",
    "spotify.com",
    "open.spotify.com",
    "xiaoyuzhoufm.com",
    "www.xiaoyuzhoufm.com",
    "ximalaya.com",
    "www.ximalaya.com",
    "acast.com",
    "shows.acast.com",
    "fireside.fm",
    "audioboom.com",
    "siriusxm.com",
    "www.siriusxm.com",
    "nytimes.com",
    "www.nytimes.com",
    "cn.nytimes.com",
    "douban.com",
    "book.douban.com",
    "movie.douban.com",
    "feishu.cn",
    "mp.weixin.qq.com",
    "sourl.co",
    "instagram.com",
    "www.instagram.com",
    "facebook.com",
    "www.facebook.com",
    "patreon.com",
    "www.patreon.com",
}

_STOP_WORDS = {
    "the", "a", "an", "of", "to", "in", "on", "for", "and", "or", "is", "are",
    "with", "from", "at", "by", "as", "be", "this", "that", "it", "episode",
    "ep", "podcast", "transcript", "txt", "文字版", "逐字稿", "全文", "精剪", "直播",
}


def slugify_show_name(name: str) -> str:
    clean = str(name or "").lower().strip()
    clean = clean.replace("%", "").replace("&", " ")
    clean = re.sub(r"[^a-z0-9\s-]", " ", clean)
    clean = re.sub(r"[\s-]+", "-", clean).strip("-")
    return clean


def _title_tokens(text: str) -> set[str]:
    clean = re.sub(r"[｜|：:·\-—_（）()\[\]【】「」『』\"'.,!?，。！？/\\]+", " ", str(text or "").lower())
    tokens: set[str] = set()
    for word in re.findall(r"[a-z0-9]{2,}", clean):
        if word not in _STOP_WORDS:
            tokens.add(word)
    han = "".join(_CJK_HAN_RE.findall(clean))
    if len(han) >= 2:
        for i in range(len(han) - 1):
            bg = han[i : i + 2]
            if bg not in ("文字", "字版", "逐字", "字稿", "全文", "直播", "精剪", "播客"):
                tokens.add(bg)
    elif len(han) == 1:
        tokens.add(han)
    return tokens


def title_similarity(a: str, b: str) -> float:
    ta = _title_tokens(a)
    tb = _title_tokens(b)
    if not ta or not tb:
        return 0.0
    common = ta & tb
    if not common:
        return 0.0
    # Require at least 2 overlapping tokens unless a single long token matches identically
    if len(common) == 1 and max(len(t) for t in common) < 5:
        return 0.0
    return len(common) / max(1, min(len(ta), len(tb)))


def _http_get_text(url: str, timeout: int = 18) -> tuple[str, str]:
    headers = {"User-Agent": DEFAULT_USER_AGENT}
    if requests is not None:
        resp = requests.get(url, headers=headers, timeout=timeout, allow_redirects=True)
        resp.raise_for_status()
        if not resp.encoding or resp.encoding.lower() == "iso-8859-1":
            resp.encoding = resp.apparent_encoding or "utf-8"
        return str(resp.url), resp.text.lstrip("\ufeff")
    req = urllib.request.Request(url, headers=headers)
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        raw = resp.read().decode("utf-8", errors="replace").lstrip("\ufeff")
        return str(resp.geturl()), raw


def parse_bracketed_timestamp_html(raw_html: str) -> list[dict[str, Any]]:
    """Parse human-edited web transcripts containing [HH:MM:SS] or [MM:SS] markers."""
    text = str(raw_html or "")
    text = re.sub(r"<!--.*?-->", " ", text, flags=re.S)
    text = re.sub(r"<(script|style|noscript|footer|aside|nav|header)[^>]*>.*?</\1>", " ", text, flags=re.I | re.S)
    article_match = re.search(r"<article\b[^>]*>(.*)</article>", text, flags=re.I | re.S)
    if article_match and len(article_match.group(1)) >= 800:
        text = article_match.group(1)
    text = re.sub(r"<br\s*/?>", "\n", text, flags=re.I)
    text = re.sub(r"</(p|div|li|h[1-6]|tr|blockquote)>", "\n", text, flags=re.I)
    text = _TAG_RE.sub("", text)
    text = html.unescape(text).replace("\xa0", " ").replace("\r\n", "\n").replace("\r", "\n")

    lines = [re.sub(r"[ \t]+", " ", ln).strip() for ln in text.split("\n")]
    lines = [ln for ln in lines if ln]

    # Prefer bracketed timestamps like [00:00:04] if present (ignores TOC lines like 00:00 Intro)
    bracket_re = re.compile(r"^\[(\d{1,2}:\d{2}(?::\d{2})?)\]\s*(.*)$")
    bare_re = re.compile(r"^(\d{1,2}:\d{2}(?::\d{2})?)\s+(.{8,})$")
    stop_footer_re = re.compile(r"^(copyright\s*©|©\s*\d{4}|all rights reserved|相关推荐|近期文章|往期节目)", re.I)
    skip_line_re = re.compile(r"^(https?://\S+$|点击加入|点击捐赠|相关阅读|猜你喜欢|上一篇|下一篇)", re.I)

    has_bracket = any(bracket_re.match(ln) for ln in lines)
    marker_re = bracket_re if has_bracket else bare_re

    blocks: list[tuple[float, list[str]]] = []
    cur_sec: float | None = None
    cur_paras: list[str] = []
    pending_speaker = ""

    for ln in lines:
        if cur_sec is not None and stop_footer_re.match(ln):
            break
        m = marker_re.match(ln)
        if m:
            if cur_sec is not None and cur_paras:
                blocks.append((cur_sec, cur_paras))
            cur_sec = parse_timestamp_seconds(m.group(1))
            cur_paras = []
            pending_speaker = ""
            rest = m.group(2).strip()
            if rest:
                if re.match(r"^.{1,16}[：:]$", rest):
                    pending_speaker = rest
                elif not skip_line_re.match(rest):
                    cur_paras.append(rest)
            continue
        if cur_sec is None:
            continue
        if skip_line_re.match(ln):
            continue
        if re.match(r"^.{1,16}[：:]$", ln) and not pending_speaker:
            pending_speaker = ln
            continue
        if pending_speaker:
            cur_paras.append(f"{pending_speaker}{ln}")
            pending_speaker = ""
        else:
            cur_paras.append(ln)

    if cur_sec is not None and cur_paras:
        blocks.append((cur_sec, cur_paras))

    if len(blocks) < 3:
        return []

    segments: list[dict[str, Any]] = []
    for idx, (sec, paras) in enumerate(blocks):
        next_sec = blocks[idx + 1][0] if idx + 1 < len(blocks) else sec + max(10.0, sum(len(p) for p in paras) / 6.0)
        if next_sec <= sec:
            next_sec = sec + max(5.0, len(paras) * 3.0)
        total_len = max(1, sum(len(p) for p in paras))
        elapsed = 0
        for p in paras:
            # Split very long paragraphs into ~120-char readable chunks for smooth tracking
            chunks = [p] if len(p) <= 180 else [c.strip() for c in re.split(r"(?<=[。！？!?])\s*", p) if c.strip()]
            for ch in chunks:
                ch_start = sec + (next_sec - sec) * (elapsed / total_len)
                elapsed += len(ch)
                ch_end = sec + (next_sec - sec) * (elapsed / total_len)
                segments.append({"s": ch_start, "e": max(ch_start + 0.5, ch_end), "t": ch})

    norm = normalize_segments(segments)
    total_chars = sum(len(s["t"]) for s in norm)
    if has_bracket:
        if len(norm) < 5 or total_chars < 800:
            return []
    else:
        if len(norm) < 15 or total_chars < 2500 or (total_chars / max(1, len(norm))) < 40:
            return []
    return norm


def parse_podscripts_html(raw_html: str) -> list[dict[str, Any]]:
    """Parse Podscripts sentence-level HTML spans with data-seconds attributes."""
    pattern = re.compile(
        r'<span[^>]*class="[^"]*psb-ep__sentence[^"]*"[^>]*data-seconds="([0-9.]+)"[^>]*>(.*?)</span>',
        re.I | re.S,
    )
    raw_items: list[tuple[float, str]] = []
    for m in pattern.finditer(str(raw_html or "")):
        sec = float(m.group(1))
        body = re.sub(r"<!--.*?-->", "", m.group(2), flags=re.S)
        body = _TAG_RE.sub(" ", body)
        body = _WS_RE.sub(" ", html.unescape(body)).strip()
        if body:
            raw_items.append((sec, body))
    if len(raw_items) < 10:
        return []

    grouped: list[dict[str, Any]] = []
    buf_start = raw_items[0][0]
    buf_parts: list[str] = []
    last_sec = raw_items[0][0]
    for sec, txt in raw_items:
        if buf_parts and (sec - last_sec > 4.0 or len(" ".join(buf_parts)) >= 130):
            grouped.append({"s": buf_start, "e": max(buf_start + 0.5, sec), "t": " ".join(buf_parts)})
            buf_start = sec
            buf_parts = []
        if not buf_parts:
            buf_start = sec
        buf_parts.append(txt)
        last_sec = sec
        if txt.endswith((".", "?", "!", "。", "？", "！")) and len(" ".join(buf_parts)) >= 40:
            grouped.append({"s": buf_start, "e": max(buf_start + 0.5, sec + 2.5), "t": " ".join(buf_parts)})
            buf_parts = []
    if buf_parts:
        grouped.append({"s": buf_start, "e": buf_start + 4.0, "t": " ".join(buf_parts)})

    # Ensure end timestamps match next segment start
    for i in range(len(grouped) - 1):
        grouped[i]["e"] = max(grouped[i]["s"] + 0.5, grouped[i + 1]["s"])
    return normalize_segments(grouped)


def parse_unmarked_transcript_html(raw_html: str, duration_sec: float = 0.0) -> list[dict[str, Any]]:
    """Extract paragraph transcript from a /transcript page and distribute timestamps proportionally."""
    cleaned = re.sub(r"<(script|style|nav|header|footer|noscript)[^>]*>.*?</\1>", " ", str(raw_html or ""), flags=re.I | re.S)
    paras = re.findall(r"<p[^>]*>(.*?)</p>", cleaned, flags=re.I | re.S)
    lines: list[str] = []
    for p in paras:
        txt = _WS_RE.sub(" ", html.unescape(_TAG_RE.sub(" ", p))).strip()
        if len(txt) < 25:
            continue
        low = txt.lower()
        if any(bad in low for bad in ("submit search", "privacy policy", "cookie policy", "all rights reserved", "subscribe to")):
            continue
        lines.append(txt)

    total_chars = sum(len(ln) for ln in lines)
    if len(lines) < 25 or total_chars < 3000:
        return []
    total_dur = float(duration_sec) if duration_sec and duration_sec > 60 else max(600.0, total_chars / 15.0)
    elapsed = 0
    segs: list[dict[str, Any]] = []
    for ln in lines:
        s = total_dur * (elapsed / total_chars)
        elapsed += len(ln)
        e = total_dur * (elapsed / total_chars)
        segs.append({"s": s, "e": max(s + 0.5, e), "t": ln})
    return normalize_segments(segs)


def _extract_urls_from_episode(episode: dict[str, Any]) -> list[str]:
    blob = " ".join(
        [
            str(episode.get("url") or ""),
            str(episode.get("shownotes") or ""),
            str(episode.get("summary") or ""),
        ]
    )
    found = re.findall(r"https?://[^\s<>\"'）)]+", blob)
    out: list[str] = []
    seen: set[str] = set()
    for u in found:
        u = u.rstrip(".,;!?。，；！？")
        if u and u not in seen:
            seen.add(u)
            out.append(u)
    return out


def fetch_shownotes_or_wp_transcript(episode: dict[str, Any]) -> tuple[list[dict[str, Any]], str]:
    """Pass A: direct transcript links in shownotes; Pass B: generic WordPress REST API lookup."""
    ep_title = str(episode.get("title") or "")
    ep_dur = parse_timestamp_seconds(str(episode.get("duration") or ""))
    urls = _extract_urls_from_episode(episode)

    # Pass A: Direct transcript links in shownotes
    direct_candidates = [
        u for u in urls
        if any(k in u.lower() for k in ("-txt", "_txt", "transcript", "文字", "逐字稿"))
        and not any(bad in u.lower() for bad in ("donation", "donate", "subscribe", "yt-sub", "patreon"))
    ]
    for cand in direct_candidates[:3]:
        try:
            final_url, body = _http_get_text(cand, timeout=18)
            low = final_url.lower()
            if low.endswith((".vtt", ".srt")):
                segs = parse_srt_or_vtt(body)
            else:
                segs = parse_bracketed_timestamp_html(body)
                if not segs:
                    segs = parse_unmarked_transcript_html(body, duration_sec=ep_dur)
            if segs:
                print(f"[transcribe] Direct web transcript matched ({len(segs)} segments).")
                return segs, "web_direct_transcript"
        except Exception:
            continue

    # Pass B: Generic WordPress REST API discovery from episode / shownotes origins
    origins: list[str] = []
    for u in urls:
        try:
            sp = urlsplit(u)
            host = (sp.netloc or "").lower()
            if not host or host in _EXCLUDED_WP_HOSTS:
                continue
            origin = f"{sp.scheme}://{sp.netloc}"
            if origin not in origins:
                origins.append(origin)
        except Exception:
            continue

    # Pick a clean search query from the episode title
    parts = [p.strip() for p in re.split(r"[｜|：:]", ep_title) if len(p.strip()) >= 3]
    query = max(parts, key=len)[:24] if parts else ep_title[:20].strip()

    for origin in origins[:2]:
        try:
            api_url = f"{origin}/wp-json/wp/v2/posts?search={urllib.parse.quote(query)}&per_page=8"
            _, raw_json = _http_get_text(api_url, timeout=15)
            posts = json.loads(raw_json)
            if not isinstance(posts, list):
                continue
            best_score = 0.0
            best_html = ""
            for post in posts:
                if not isinstance(post, dict):
                    continue
                p_title = html.unescape(_TAG_RE.sub("", str((post.get("title") or {}).get("rendered") or "")))
                p_slug = str(post.get("slug") or "")
                p_html = str((post.get("content") or {}).get("rendered") or "")
                if len(p_html) < 2000:
                    continue
                sim = title_similarity(p_title, ep_title)
                if sim < 0.4:
                    continue
                is_txt = any(k in (p_title + " " + p_slug).lower() for k in ("文字版", "逐字稿", "transcript", "-txt"))
                score = sim + (0.6 if is_txt else 0.0) + min(0.2, len(p_html) / 50000.0)
                if score > best_score:
                    best_score = score
                    best_html = p_html
            if best_html:
                segs = parse_bracketed_timestamp_html(best_html)
                if not segs:
                    segs = parse_unmarked_transcript_html(best_html, duration_sec=ep_dur)
                if segs:
                    print(f"[transcribe] Companion WP transcript matched ({len(segs)} segments).")
                    return segs, "web_wp_transcript"
        except Exception:
            continue

    return [], ""


def fetch_podscripts_transcript(episode: dict[str, Any]) -> tuple[list[dict[str, Any]], str]:
    """Search podscripts.co by slugified show name and match episode title."""
    slug = slugify_show_name(str(episode.get("source_name") or ""))
    if not slug or len(slug) < 2:
        return [], ""
    ep_title = str(episode.get("title") or "")
    try:
        _, show_html = _http_get_text(f"https://podscripts.co/podcasts/{slug}", timeout=16)
    except Exception:
        return [], ""

    link_re = re.compile(rf'<a[^>]+href="(/podcasts/{re.escape(slug)}/[^"?#]+)"[^>]*>(.*?)</a>', re.I | re.S)
    by_href: dict[str, str] = {}
    for m in link_re.finditer(show_html):
        href = m.group(1)
        txt = _WS_RE.sub(" ", html.unescape(_TAG_RE.sub(" ", m.group(2)))).strip()
        if len(txt) > len(by_href.get(href, "")):
            by_href[href] = txt

    best_href = ""
    best_sim = 0.0
    for href, anchor_text in by_href.items():
        slug_hint = href.rsplit("/", 1)[-1].replace("-", " ")
        sim = max(title_similarity(anchor_text, ep_title), title_similarity(slug_hint, ep_title))
        if sim > best_sim:
            best_sim = sim
            best_href = href

    if not best_href or best_sim < 0.45:
        return [], ""

    try:
        _, ep_html = _http_get_text(f"https://podscripts.co{best_href}", timeout=20)
        segs = parse_podscripts_html(ep_html)
        if segs:
            print(f"[transcribe] Podscripts transcript matched ({len(segs)} segments, sim={best_sim:.2f}).")
            return segs, "podscripts"
    except Exception:
        return [], ""
    return [], ""


def fetch_episode_page_transcript(episode: dict[str, Any]) -> tuple[list[dict[str, Any]], str]:
    """Follow an official /transcript link on the episode's own webpage if available."""
    ep_url = str(episode.get("url") or "").strip()
    if not ep_url.startswith(("http://", "https://")):
        return [], ""
    ep_dur = parse_timestamp_seconds(str(episode.get("duration") or ""))
    try:
        final_url, page_html = _http_get_text(ep_url, timeout=16)
    except Exception:
        return [], ""

    if "transcript" in final_url.lower():
        segs = parse_bracketed_timestamp_html(page_html) or parse_unmarked_transcript_html(page_html, ep_dur)
        if segs:
            return segs, "web_page_transcript"

    t_links = re.findall(r'href="([^"]*transcript[^"]*)"', page_html, flags=re.I)
    for raw_href in t_links[:3]:
        target = urljoin(final_url, raw_href)
        try:
            _, t_html = _http_get_text(target, timeout=16)
            segs = parse_bracketed_timestamp_html(t_html) or parse_unmarked_transcript_html(t_html, ep_dur)
            if segs:
                print(f"[transcribe] Official page transcript matched ({len(segs)} segments).")
                return segs, "web_page_transcript"
        except Exception:
            continue
    return [], ""


def save_transcript_to_gist(
    token: str,
    gist_id: str,
    episode_id: str,
    record: dict[str, Any],
    existing_transcripts: dict[str, Any] | None = None,
    opener: Callable[..., Any] = urllib.request.urlopen,
    max_retries: int = 4,
    sleep_fn: Callable[[float], None] = time.sleep,
) -> bool:
    """Merge a transcript record into Private Gist and prune to MAX_STORED_TRANSCRIPTS."""
    tmap = dict(existing_transcripts or {})
    attempts = max(1, int(max_retries))
    for attempt in range(1, attempts + 1):
        tmap[episode_id] = record
        pruned = prune_transcripts_map(tmap, MAX_STORED_TRANSCRIPTS)

        payload = {
            "updatedAt": now_ms(),
            "private_mode": True,
            "transcripts": pruned,
        }
        body = json.dumps(
            {
                "files": {
                    GIST_TRANSCRIPTS_FILENAME: {
                        "content": json.dumps(payload, ensure_ascii=False, separators=(",", ":"))
                    }
                }
            },
            ensure_ascii=False,
        ).encode("utf-8")

        req = urllib.request.Request(
            f"https://api.github.com/gists/{urllib.parse.quote(gist_id)}",
            data=body,
            headers={
                "Accept": "application/vnd.github+json",
                "Authorization": f"Bearer {token}",
                "Content-Type": "application/json",
                "User-Agent": "personal-daily-hub/1.0",
                "X-GitHub-Api-Version": "2022-11-28",
            },
            method="PATCH",
        )
        try:
            with opener(req, timeout=30) as resp:
                return 200 <= getattr(resp, "status", 200) < 300
        except urllib.error.HTTPError as exc:
            msg = _extract_http_error_message(exc)
            print(f"[transcribe] Gist PATCH failed (HTTP {exc.code}: {msg}); attempt {attempt}/{attempts}")
            if exc.code in (403, 409, 429, 500, 502, 503, 504) and attempt < attempts:
                retry_after = None
                try:
                    raw_ra = exc.headers.get("Retry-After") if exc.headers else None
                    if raw_ra:
                        retry_after = max(5.0, min(120.0, float(raw_ra)))
                except Exception:
                    retry_after = None
                if exc.code == 409:
                    delay = min(15.0, 3.0 * attempt)
                else:
                    delay = retry_after if retry_after is not None else min(60.0, 15.0 * attempt)
                sleep_fn(delay)
                if exc.code == 409:
                    try:
                        latest_files = _gist_get_files(token, gist_id, opener=opener)
                        tmap = read_transcripts_from_files(latest_files, token=token, opener=opener)
                    except Exception:
                        pass
                continue
            raise RuntimeError(f"Failed to save transcript to Gist (HTTP {exc.code}: {msg})") from exc
    return False


def fetch_official_transcript(transcript_url: str) -> list[dict[str, Any]]:
    headers = {"User-Agent": DEFAULT_USER_AGENT}
    if requests is not None:
        resp = requests.get(transcript_url, headers=headers, timeout=25)
        resp.raise_for_status()
        raw_text = resp.text
        ctype = resp.headers.get("Content-Type", "").lower()
    else:
        req = urllib.request.Request(transcript_url, headers=headers)
        with urllib.request.urlopen(req, timeout=25) as resp:
            raw_text = resp.read().decode("utf-8", errors="replace")
            ctype = str(resp.headers.get("Content-Type", "")).lower()

    if "json" in ctype or transcript_url.lower().endswith(".json") or raw_text.lstrip().startswith("{"):
        try:
            return parse_json_transcript(json.loads(raw_text))
        except Exception:
            pass
    return parse_srt_or_vtt(raw_text)


def download_audio_file(audio_url: str, dest_path: Path) -> None:
    url = normalize_playable_audio_url(audio_url)
    headers = {"User-Agent": DEFAULT_USER_AGENT}
    if requests is not None:
        with requests.get(url, headers=headers, stream=True, timeout=60) as resp:
            resp.raise_for_status()
            with dest_path.open("wb") as f:
                for chunk in resp.iter_content(chunk_size=1024 * 64):
                    if chunk:
                        f.write(chunk)
        return
    req = urllib.request.Request(url, headers=headers)
    with urllib.request.urlopen(req, timeout=60) as resp, dest_path.open("wb") as f:
        shutil.copyfileobj(resp, f)


def _transcribe_via_whisper_api(
    audio_path: Path,
    api_url: str,
    api_key: str,
    model_name: str,
    language: str,
    engine_label: str,
) -> tuple[list[dict[str, Any]], str, str, float]:
    if requests is None:
        raise RuntimeError("requests is required for Whisper API transcription")

    headers = {"Authorization": f"Bearer {api_key}"}
    data: dict[str, Any] = {
        "model": model_name,
        "response_format": "verbose_json",
    }
    if language and language != "auto":
        data["language"] = language

    chunk_files = [audio_path]
    temp_dir: Path | None = None
    max_bytes = 20 * 1024 * 1024

    if audio_path.stat().st_size > max_bytes and shutil.which("ffmpeg"):
        temp_dir = Path(tempfile.mkdtemp(prefix="pod_chunks_"))
        pattern = str(temp_dir / "chunk_%03d.mp3")
        subprocess.run(
            [
                "ffmpeg",
                "-y",
                "-i",
                str(audio_path),
                "-vn",
                "-ac",
                "1",
                "-ar",
                "16000",
                "-b:a",
                "48k",
                "-f",
                "segment",
                "-segment_time",
                "1200",
                pattern,
            ],
            check=True,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        chunk_files = sorted(temp_dir.glob("chunk_*.mp3"))

    all_segments: list[dict[str, Any]] = []
    detected_lang = language if language != "auto" else "auto"
    offset = 0.0
    try:
        for chunk in chunk_files:
            with chunk.open("rb") as f:
                resp = requests.post(
                    api_url,
                    headers=headers,
                    data=data,
                    files={"file": (chunk.name, f, "audio/mpeg")},
                    timeout=180,
                )
            resp.raise_for_status()
            body = resp.json()
            if body.get("language"):
                detected_lang = str(body["language"])
            segs = parse_json_transcript(body)
            for s in segs:
                all_segments.append({"s": s["s"] + offset, "e": s["e"] + offset, "t": s["t"]})
            dur = float(body.get("duration") or (segs[-1]["e"] if segs else 0.0))
            offset += dur
    finally:
        if temp_dir and temp_dir.exists():
            shutil.rmtree(temp_dir, ignore_errors=True)

    return normalize_segments(all_segments), detected_lang, engine_label, round(float(offset), 1)


def _transcribe_via_faster_whisper(
    audio_path: Path,
    model_size: str = "small",
    language: str = "auto",
) -> tuple[list[dict[str, Any]], str, str, float]:
    from faster_whisper import WhisperModel  # type: ignore

    model = WhisperModel(model_size, device="cpu", compute_type="int8", cpu_threads=os.cpu_count() or 4)
    lang_arg = None if not language or language == "auto" else language
    prompt = "以下是中文播客逐字稿，请使用简体中文和规范标点。" if lang_arg == "zh" else None
    segments_iter, info = model.transcribe(
        str(audio_path),
        beam_size=1,
        vad_filter=True,
        condition_on_previous_text=False,
        language=lang_arg,
        initial_prompt=prompt,
    )
    raw = [{"s": seg.start, "e": seg.end, "t": seg.text} for seg in segments_iter]
    detected_lang = getattr(info, "language", None) or (language if language != "auto" else "auto")
    audio_dur = round(float(getattr(info, "duration", 0.0) or (raw[-1]["e"] if raw else 0.0)), 1)
    return normalize_segments(raw), str(detected_lang), f"faster_whisper:{model_size}", audio_dur


def transcribe_episode(
    episode: dict[str, Any],
    language: str = "auto",
    model_size: str = "small",
    mode: str = "scrape",
) -> dict[str, Any] | None:
    """Fetch official/public web transcript first; run cloud AI only when mode == 'ai'."""
    resolved_lang = infer_episode_language(episode, language)

    # 1. Official RSS <podcast:transcript>
    transcript_url = str(episode.get("transcript_url") or "").strip()
    if transcript_url:
        try:
            segs = fetch_official_transcript(transcript_url)
            if segs:
                return {
                    "segments": segs,
                    "language": resolved_lang,
                    "engine": "rss_transcript",
                    "audioDuration": round(float(segs[-1]["e"]), 1),
                    "updatedAt": now_ms(),
                }
        except Exception as exc:
            print(f"[transcribe] Official transcript fetch failed ({type(exc).__name__}); trying web sources.")

    # 2. Direct shownotes links & generic WordPress companion sites
    for fetcher in (
        fetch_shownotes_or_wp_transcript,
        fetch_podscripts_transcript,
        fetch_episode_page_transcript,
    ):
        try:
            segs, engine = fetcher(episode)
            if segs:
                return {
                    "segments": segs,
                    "language": resolved_lang,
                    "engine": engine,
                    "audioDuration": round(float(segs[-1]["e"]), 1),
                    "updatedAt": now_ms(),
                }
        except Exception as exc:
            print(f"[transcribe] Web fetcher {fetcher.__name__} failed ({type(exc).__name__}).")

    if mode != "ai":
        print("[transcribe] No public web transcript found (mode=scrape).")
        return None

    # 3. Optional AI fallback (only when explicitly requested with mode='ai')
    audio_url = str(episode.get("audio_url") or "").strip()
    if not audio_url:
        raise RuntimeError("Episode does not contain an audio_url.")

    suffix = ".m4a" if ".m4a" in audio_url.lower() else ".mp3"
    with tempfile.TemporaryDirectory(prefix="pod_transcribe_") as tmp:
        audio_path = Path(tmp) / f"episode{suffix}"
        print("[transcribe] Downloading episode audio...")
        download_audio_file(audio_url, audio_path)
        size_mb = audio_path.stat().st_size / (1024 * 1024)
        print(f"[transcribe] Audio downloaded ({size_mb:.1f} MB). Starting transcription...")

        groq_key = os.environ.get("GROQ_API_KEY", "").strip()
        openai_key = os.environ.get("OPENAI_API_KEY", "").strip()
        print(f"[transcribe] Resolved language: {resolved_lang} (requested={language or 'auto'})")

        if groq_key:
            segs, lang, engine, audio_dur = _transcribe_via_whisper_api(
                audio_path,
                "https://api.groq.com/openai/v1/audio/transcriptions",
                groq_key,
                "whisper-large-v3-turbo",
                resolved_lang,
                "groq_whisper",
            )
        elif openai_key:
            segs, lang, engine, audio_dur = _transcribe_via_whisper_api(
                audio_path,
                "https://api.openai.com/v1/audio/transcriptions",
                openai_key,
                "whisper-1",
                resolved_lang,
                "openai_whisper",
            )
        else:
            segs, lang, engine, audio_dur = _transcribe_via_faster_whisper(
                audio_path,
                model_size=model_size or "small",
                language=resolved_lang,
            )

    if not segs:
        raise RuntimeError("Transcription returned 0 segments.")
    return {
        "segments": segs,
        "language": lang,
        "engine": engine,
        "audioDuration": audio_dur,
        "updatedAt": now_ms(),
    }


def main() -> int:
    token = os.environ.get("SYNC_GIST_TOKEN", "").strip()
    gist_id = os.environ.get("SYNC_GIST_ID", "").strip()
    episode_id = os.environ.get("EPISODE_ID", "").strip()
    language = os.environ.get("TRANSCRIBE_LANG", "auto").strip() or "auto"
    model_size = os.environ.get("TRANSCRIBE_MODEL", "small").strip() or "small"
    mode = os.environ.get("TRANSCRIBE_MODE", "scrape").strip().lower() or "scrape"

    if not token or not gist_id:
        raise SystemExit("Missing SYNC_GIST_TOKEN or SYNC_GIST_ID.")
    if not episode_id:
        raise SystemExit("Missing EPISODE_ID.")

    files = _gist_get_files(token, gist_id)
    episode = find_episode_in_files(files, episode_id)
    if not episode:
        raise SystemExit(f"Episode ID not found in Private Gist: {episode_id}")

    existing_map = read_transcripts_from_files(files, token=token)
    record = transcribe_episode(episode, language=language, model_size=model_size, mode=mode)
    if record is None:
        print("[transcribe] Finished cleanly with no public transcript found.")
        return 0
    ok = save_transcript_to_gist(token, gist_id, episode_id, record, existing_transcripts=existing_map)
    if not ok:
        raise SystemExit("Failed to persist transcript to Private Gist.")

    print(
        f"[transcribe] Saved {len(record['segments'])} segments "
        f"(engine={record['engine']}, lang={record['language']}) to Private Gist."
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
