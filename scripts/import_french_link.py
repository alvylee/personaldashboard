"""Import a French learning Markdown note from a Gemini share URL or raw .md URL via Private Gist."""

from __future__ import annotations

import argparse
import html as html_lib
import json
import os
import re
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timedelta, timezone
from html.parser import HTMLParser
from typing import Any, Callable

try:
    import requests
except ImportError:  # pragma: no cover - stdlib fallback
    requests = None

CST = timezone(timedelta(hours=8))
GIST_FRENCH_FILENAME = "daily_hub_french.json"
USER_AGENT = "personal-daily-hub/1.0"
GEMINI_WAIT_SELECTOR = (
    "message-content, .markdown-main-panel, .markdown, "
    "model-response, structured-content-container, response-container"
)


def now_ms() -> int:
    return int(datetime.now(CST).timestamp() * 1000)


def today_cst_str() -> str:
    return datetime.now(CST).strftime("%Y-%m-%d")


def extract_url_from_text(raw: str) -> str:
    """Extract the first http(s) URL from arbitrary text (e.g. mobile share sheet text)."""
    m = re.search(r"https?://[^\s<>\"'）)]+", str(raw or ""))
    if not m:
        return ""
    return m.group(0).rstrip(".,;!?。，；！？")


def is_gemini_share_url(url: str) -> bool:
    try:
        parsed = urllib.parse.urlsplit(str(url or "").strip())
        host = parsed.netloc.lower()
        path = parsed.path.lower()
        return (
            host == "share.gemini.google"
            or (host == "gemini.google.com" and path.startswith("/share/"))
            or (host == "g.co" and path.startswith("/gemini/share/"))
        )
    except Exception:
        return False


def clean_jina_markdown(raw_text: str) -> str:
    text = str(raw_text or "").replace("\r\n", "\n")
    marker = "Markdown Content:"
    idx = text.find(marker)
    if idx >= 0:
        text = text[idx + len(marker) :]
    lines: list[str] = []
    for line in text.split("\n"):
        trimmed = line.strip()
        if (
            re.match(r"^\[Sign in\]\(https://accounts\.google\.com", trimmed, re.I)
            or re.match(r"^\[\]\(https://www\.google\.com/intl/", trimmed, re.I)
            or re.match(r"^Google apps$", trimmed, re.I)
            or re.match(r"^Opens in a new window$", trimmed, re.I)
            or re.match(r"^Gemini can make mistakes", trimmed, re.I)
            or re.match(r"^Try Gemini$", trimmed, re.I)
            or re.match(r"^Created with Gemini", trimmed, re.I)
        ):
            continue
        lines.append(line)
    cleaned = "\n".join(lines)
    cleaned = re.sub(r"^(\s*\d+\.)\s{2,}", r"\1 ", cleaned, flags=re.M)
    cleaned = re.sub(r"^(\s*)[*+-]\s{2,}", r"\1- ", cleaned, flags=re.M)
    cleaned = re.sub(r"\n{3,}", "\n\n", cleaned)
    return cleaned.strip()


def extract_note_meta(markdown: str, fallback_date: str = "") -> tuple[str, str]:
    md = str(markdown or "")
    title = ""
    h_match = re.search(r"^#{1,2}\s+(.+)$", md, re.M)
    if h_match:
        raw_t = h_match.group(1).strip()
        raw_t = re.sub(r"\*\*([^*]+)\*\*", r"\1", raw_t)
        raw_t = re.sub(r"`([^`]+)`", r"\1", raw_t)
        raw_t = re.sub(r"[（(][^）)]+[）)]\s*$", "", raw_t).strip()
        title = raw_t
    d_match = re.search(r"(?:整理日期|日期|更新日期)\*{0,2}\s*[:：]\s*\*{0,2}(\d{4}-\d{2}-\d{2})", md)
    date_str = d_match.group(1) if d_match else (fallback_date or today_cst_str())
    return title or "法语阶段学习总结", date_str


class _SimpleHtmlToMdParser(HTMLParser):
    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.out: list[str] = []
        self.in_pre = False
        self.in_code = False
        self.in_table_row = False
        self.current_cell: list[str] = []
        self.current_row: list[str] = []
        self.table_rows: list[list[str]] = []
        self.list_stack: list[int] = []

    def _emit(self, text: str) -> None:
        if self.in_table_row:
            self.current_cell.append(text)
        else:
            self.out.append(text)

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        t = tag.lower()
        if t in ("h1", "h2", "h3", "h4"):
            self._emit("\n\n" + ("#" * int(t[1])) + " ")
        elif t == "p":
            if not self.in_table_row:
                self._emit("\n\n")
        elif t == "br":
            self._emit(" " if self.in_table_row else "\n")
        elif t in ("strong", "b"):
            self._emit("**")
        elif t == "code":
            if not self.in_pre:
                self.in_code = True
                self._emit("`")
        elif t == "pre":
            self.in_pre = True
            self._emit("\n\n```\n")
        elif t == "blockquote":
            self._emit("\n\n> ")
        elif t == "details":
            self._emit("\n\n<details>")
        elif t == "summary":
            self._emit("<summary>")
        elif t == "ul":
            self.list_stack.append(-1)
            self._emit("\n")
        elif t == "ol":
            self.list_stack.append(0)
            self._emit("\n")
        elif t == "li":
            if self.list_stack and self.list_stack[-1] >= 0:
                self.list_stack[-1] += 1
                self._emit(f"\n{self.list_stack[-1]}. ")
            else:
                self._emit("\n- ")
        elif t == "table":
            self.table_rows = []
            self._emit("\n\n")
        elif t == "tr":
            self.in_table_row = True
            self.current_row = []
        elif t in ("th", "td"):
            self.current_cell = []

    def handle_endtag(self, tag: str) -> None:
        t = tag.lower()
        if t in ("h1", "h2", "h3", "h4"):
            self._emit("\n")
        elif t in ("strong", "b"):
            self._emit("**")
        elif t == "code":
            if not self.in_pre and self.in_code:
                self.in_code = False
                self._emit("`")
        elif t == "pre":
            self.in_pre = False
            self._emit("\n```\n\n")
        elif t == "summary":
            self._emit("</summary>\n\n")
        elif t == "details":
            self._emit("\n\n</details>\n\n")
        elif t in ("ul", "ol"):
            if self.list_stack:
                self.list_stack.pop()
            self._emit("\n")
        elif t in ("th", "td"):
            cell_txt = re.sub(r"\s+", " ", "".join(self.current_cell)).strip()
            self.current_row.append(cell_txt)
            self.current_cell = []
        elif t == "tr":
            self.in_table_row = False
            if self.current_row:
                self.table_rows.append(self.current_row)
            self.current_row = []
        elif t == "table":
            if self.table_rows:
                md_lines = []
                for idx, row in enumerate(self.table_rows):
                    md_lines.append("| " + " | ".join(row) + " |")
                    if idx == 0:
                        md_lines.append("| " + " | ".join(["---"] * len(row)) + " |")
                self.out.append("\n".join(md_lines) + "\n\n")
            self.table_rows = []

    def handle_data(self, data: str) -> None:
        if self.in_pre:
            self._emit(data)
        else:
            self._emit(data)


def html_to_simple_markdown(html_str: str) -> str:
    parser = _SimpleHtmlToMdParser()
    parser.feed(html_lib.unescape(str(html_str or "")))
    text = "".join(parser.out)
    text = re.sub(r"[ \t]+\n", "\n", text)
    text = re.sub(r"\n{3,}", "\n\n", text)
    return text.strip()


def merge_note_into_french_state(
    french_state: dict[str, Any],
    source_url: str,
    markdown: str,
    note_id: str | None = None,
) -> tuple[dict[str, Any], dict[str, Any]]:
    """Merge an imported note into daily_hub_french.json while preserving practice data."""
    notes = list(french_state.get("notes") or [])
    practice = french_state.get("practice") if isinstance(french_state.get("practice"), dict) else {}
    title, date_str = extract_note_meta(markdown)
    ts = now_ms()

    existing = None
    for n in notes:
        if not isinstance(n, dict):
            continue
        if (n.get("sourceUrl") and n.get("sourceUrl") == source_url) or (
            n.get("date") == date_str and n.get("title") == title
        ):
            existing = n
            break

    if existing is not None:
        existing["title"] = title
        existing["date"] = date_str
        existing["sourceUrl"] = source_url
        existing["markdown"] = markdown
        existing["updatedAt"] = ts
        target = existing
    else:
        target = {
            "id": note_id or f"fr_cloud_{ts:x}",
            "title": title,
            "date": date_str,
            "sourceUrl": source_url,
            "markdown": markdown,
            "updatedAt": ts,
        }
        notes.insert(0, target)

    updated_state = {
        "updatedAt": ts,
        "private_mode": True,
        "notes": notes,
        "practice": practice,
        "pendingImportUrl": "",
        "lastImportStatus": {
            "ok": True,
            "noteId": target["id"],
            "title": title,
            "message": f"云端已成功导入「{title}」",
            "at": ts,
        },
    }
    return updated_state, target


def _gist_get_french_state(
    token: str,
    gist_id: str,
    opener: Callable[..., Any] = urllib.request.urlopen,
) -> dict[str, Any]:
    req = urllib.request.Request(
        f"https://api.github.com/gists/{urllib.parse.quote(gist_id)}",
        headers={
            "Accept": "application/vnd.github+json",
            "Authorization": f"Bearer {token}",
            "User-Agent": USER_AGENT,
            "X-GitHub-Api-Version": "2022-11-28",
        },
        method="GET",
    )
    with opener(req, timeout=20) as resp:
        data = json.loads(resp.read().decode("utf-8"))
    fobj = (data.get("files") or {}).get(GIST_FRENCH_FILENAME) or {}
    content = str(fobj.get("content") or "")
    if not content:
        return {"notes": [], "practice": {}, "updatedAt": 0}
    return json.loads(content)


def _gist_save_french_state(
    token: str,
    gist_id: str,
    state: dict[str, Any],
    opener: Callable[..., Any] = urllib.request.urlopen,
    max_retries: int = 4,
) -> bool:
    body = json.dumps(
        {
            "files": {
                GIST_FRENCH_FILENAME: {
                    "content": json.dumps(state, ensure_ascii=False, indent=2)
                }
            }
        },
        ensure_ascii=False,
    ).encode("utf-8")
    for attempt in range(1, max_retries + 1):
        req = urllib.request.Request(
            f"https://api.github.com/gists/{urllib.parse.quote(gist_id)}",
            data=body,
            headers={
                "Accept": "application/vnd.github+json",
                "Authorization": f"Bearer {token}",
                "Content-Type": "application/json",
                "User-Agent": USER_AGENT,
                "X-GitHub-Api-Version": "2022-11-28",
            },
            method="PATCH",
        )
        try:
            with opener(req, timeout=25) as resp:
                return 200 <= getattr(resp, "status", 200) < 300
        except urllib.error.HTTPError as exc:
            if exc.code in (403, 409, 429, 500, 502, 503, 504) and attempt < max_retries:
                time.sleep(3.0 * attempt if exc.code == 409 else 10.0 * attempt)
                continue
            raise
    return False


def _fetch_fast_markdown(url: str) -> str:
    parsed = urllib.parse.urlsplit(url)
    host = parsed.netloc.lower()
    path = parsed.path.lower()
    is_raw = host in ("raw.githubusercontent.com", "gist.githubusercontent.com") or path.endswith(
        (".md", ".markdown", ".txt")
    )
    if is_raw and requests is not None:
        try:
            resp = requests.get(url, headers={"User-Agent": USER_AGENT}, timeout=20)
            if resp.ok and len(resp.text.strip()) >= 20:
                return resp.text.replace("\r\n", "\n").strip()
        except Exception:
            pass

    headers = {"User-Agent": USER_AGENT, "X-Timeout": "45"}
    if is_gemini_share_url(url):
        headers["X-Wait-For-Selector"] = GEMINI_WAIT_SELECTOR

    if requests is not None:
        for _ in range(2):
            try:
                resp = requests.get(f"https://r.jina.ai/{url}", headers=headers, timeout=55)
                if resp.ok:
                    cleaned = clean_jina_markdown(resp.text)
                    if len(cleaned) >= 80:
                        return cleaned
            except Exception:
                continue
    return ""


def _fetch_playwright_markdown(url: str) -> str:
    from playwright.sync_api import sync_playwright  # type: ignore

    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True)
        try:
            page = browser.new_page(
                user_agent=(
                    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) "
                    "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"
                )
            )
            page.goto(url, wait_until="domcontentloaded", timeout=35000)
            page.wait_for_selector(GEMINI_WAIT_SELECTOR, timeout=25000)
            page.wait_for_timeout(1500)
            html_content = page.evaluate(
                """() => {
                  const sels = ['message-content', '.markdown-main-panel', '.markdown', 'model-response'];
                  let best = '';
                  for (const sel of sels) {
                    const els = Array.from(document.querySelectorAll(sel));
                    if (els.length) {
                      const joined = els.map(e => e.innerHTML || '').join('\\n\\n');
                      if (joined.length > best.length) best = joined;
                    }
                  }
                  return best || document.body.innerHTML || '';
                }"""
            )
        finally:
            browser.close()
    return html_to_simple_markdown(html_content)


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--fast-only", action="store_true")
    parser.add_argument("--playwright-only", action="store_true")
    args = parser.parse_args()

    token = os.environ.get("SYNC_GIST_TOKEN", "").strip()
    gist_id = os.environ.get("SYNC_GIST_ID", "").strip()
    if not token or not gist_id:
        raise SystemExit("Missing SYNC_GIST_TOKEN or SYNC_GIST_ID.")

    state = _gist_get_french_state(token, gist_id)
    pending_url = extract_url_from_text(str(state.get("pendingImportUrl") or ""))
    if not pending_url:
        print("[french-import] No pendingImportUrl found in Private Gist.")
        return 0

    markdown = ""
    if not args.playwright_only:
        markdown = _fetch_fast_markdown(pending_url)
        if not markdown and args.fast_only:
            print("[french-import] Fast fetch returned insufficient content; requesting Playwright fallback.")
            return 2

    if not markdown and not args.fast_only:
        try:
            markdown = _fetch_playwright_markdown(pending_url)
        except Exception as exc:
            print(f"[french-import] Playwright fallback error ({type(exc).__name__}).")

    if len(markdown) < 60:
        err_state = dict(state)
        err_state["pendingImportUrl"] = ""
        err_state["updatedAt"] = now_ms()
        err_state["lastImportStatus"] = {
            "ok": False,
            "noteId": "",
            "title": "",
            "message": "未能从该分享链接提取到正文，请确认已开启公开分享，或改用「粘贴 Markdown / 上传 .md」导入。",
            "at": now_ms(),
        }
        _gist_save_french_state(token, gist_id, err_state)
        print("[french-import] Recorded failure status to Private Gist.")
        return 0

    updated_state, target = merge_note_into_french_state(state, pending_url, markdown)
    _gist_save_french_state(token, gist_id, updated_state)
    print(f"[french-import] Successfully imported note (len={len(markdown)}, id={target['id']}).")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
