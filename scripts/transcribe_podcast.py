"""Generate or fetch timestamped podcast transcripts and store them in Private Gist."""

from __future__ import annotations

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
    tmap[episode_id] = record
    tmap = prune_transcripts_map(tmap, MAX_STORED_TRANSCRIPTS)

    payload = {
        "updatedAt": now_ms(),
        "private_mode": True,
        "transcripts": tmap,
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

    attempts = max(1, int(max_retries))
    for attempt in range(1, attempts + 1):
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
            if exc.code in (403, 429, 500, 502, 503, 504) and attempt < attempts:
                retry_after = None
                try:
                    raw_ra = exc.headers.get("Retry-After") if exc.headers else None
                    if raw_ra:
                        retry_after = max(5.0, min(120.0, float(raw_ra)))
                except Exception:
                    retry_after = None
                delay = retry_after if retry_after is not None else min(60.0, 15.0 * attempt)
                sleep_fn(delay)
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
) -> dict[str, Any]:
    """Fetch official transcript if available, otherwise transcribe audio in cloud."""
    transcript_url = str(episode.get("transcript_url") or "").strip()
    if transcript_url:
        try:
            segs = fetch_official_transcript(transcript_url)
            if segs:
                return {
                    "segments": segs,
                    "language": language,
                    "engine": "rss_transcript",
                    "audioDuration": round(float(segs[-1]["e"]), 1),
                    "updatedAt": now_ms(),
                }
        except Exception as exc:
            print(f"[transcribe] Official transcript fetch failed ({type(exc).__name__}); falling back to AI.")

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
        resolved_lang = infer_episode_language(episode, language)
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

    if not token or not gist_id:
        raise SystemExit("Missing SYNC_GIST_TOKEN or SYNC_GIST_ID.")
    if not episode_id:
        raise SystemExit("Missing EPISODE_ID.")

    files = _gist_get_files(token, gist_id)
    episode = find_episode_in_files(files, episode_id)
    if not episode:
        raise SystemExit(f"Episode ID not found in Private Gist: {episode_id}")

    existing_map = read_transcripts_from_files(files, token=token)
    record = transcribe_episode(episode, language=language, model_size=model_size)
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
