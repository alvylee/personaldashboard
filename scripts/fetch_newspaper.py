"""Aggregate global news RSS feeds into a bilingual broadsheet edition (docs/data/newspaper.json)."""

from __future__ import annotations

import argparse
import email.utils
import hashlib
import html
import json
import os
import re
import unicodedata
import urllib.error
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timedelta, timezone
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

CST = timezone(timedelta(hours=8))
ROOT_DIR = Path(__file__).resolve().parent.parent
DEFAULT_CONFIG_PATH = ROOT_DIR / "config" / "newspaper_sources.json"
DEFAULT_OUTPUT_PATH = ROOT_DIR / "docs" / "data" / "newspaper.json"
DEFAULT_USER_AGENT = (
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) "
    "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36"
)

_TAG_RE = re.compile(r"<[^>]+>")
_WS_RE = re.compile(r"\s+")
_IMG_SRC_RE = re.compile(r'<img[^>]+src=["\']([^"\']+)["\']', re.IGNORECASE)
_IMG_ALT_RE = re.compile(r'<img[^>]+alt=["\']([^"\']*)["\']', re.IGNORECASE)
_META_TAG_RE = re.compile(r"<meta\b[^>]*>", re.IGNORECASE)
_META_ATTR_RE = re.compile(
    r'([a-zA-Z_:][\w:.-]*)\s*=\s*(?:"([^"]*)"|\'([^\']*)\'|([^\s>]+))'
)
_CJK_RE = re.compile(r"[\u4e00-\u9fff]")
_BBC_ICHEF_RE = re.compile(
    r"(https?://ichef\.bbci\.co\.uk/(?:ace/standard|news)/)(\d+)(/)",
    re.IGNORECASE,
)
_NON_PHOTO_URL_RE = re.compile(
    r"(?:logo|favicon|avatar|sprite|pixel|1x1|blank|placeholder|badge|default[-_]?share|site[-_]?icon)",
    re.IGNORECASE,
)
_READ_MORE_RE = re.compile(
    r"\s*(?:Continue reading|Read more|Lire la suite)(?:[.…\s]*$)",
    re.IGNORECASE,
)

_EN_STOP = {
    "the", "and", "for", "with", "that", "this", "from", "have", "has", "had",
    "were", "was", "are", "been", "being", "will", "would", "could", "should",
    "about", "after", "before", "into", "over", "under", "between", "through",
    "during", "against", "says", "said", "what", "when", "where", "which",
    "while", "who", "whom", "whose", "their", "there", "these", "those",
    "more", "most", "some", "such", "than", "then", "them", "they", "news",
    "report", "reports", "world", "year", "years", "first", "last", "next",
}
_FR_STOP = {
    "dans", "pour", "avec", "plus", "sans", "sous", "entre", "vers", "chez",
    "elle", "elles", "nous", "vous", "leur", "leurs", "sont", "cette", "ces",
    "tout", "tous", "toute", "toutes", "mais", "donc", "comme", "aussi",
    "après", "avant", "autre", "autres", "faire", "fait", "être", "avoir",
    "était", "selon", "contre", "depuis", "pendant", "encore", "toujours",
    "moins", "quel", "quelle", "quels", "quelles", "france", "monde",
    "déclare", "annonce", "nouveau", "nouvelle", "nouvelles",
}

FRENCH_NEWS_GLOSSARY: list[tuple[str, str]] = [
    ("pouvoir d'achat", "购买力"),
    ("taux d'intérêt", "利率"),
    ("fin de semaine", "周末（魁北克用法）"),
    ("changement climatique", "气候变化"),
    ("transition énergétique", "能源转型"),
    ("intelligence artificielle", "人工智能"),
    ("sécurité sociale", "社会保障"),
    ("droits de douane", "关税"),
    ("cessez-le-feu", "停火"),
    ("négociations", "谈判"),
    ("gouvernement", "政府"),
    ("manifestation", "示威游行"),
    ("environnement", "环境"),
    ("immigration", "移民"),
    ("inflation", "通货膨胀"),
    ("chômage", "失业率"),
    ("croissance", "经济增长"),
    ("réforme", "改革"),
    ("sanctions", "制裁"),
    ("frontière", "边境"),
    ("pénurie", "短缺"),
    ("élections", "选举"),
    ("élection", "选举"),
    ("logement", "住房"),
    ("budget", "预算"),
    ("grève", "罢工"),
    ("sommet", "峰会"),
    ("accord", "协议"),
    ("frappe", "打击 / 袭击"),
    ("frappes", "打击 / 袭击"),
    ("retour", "回归 / 返回"),
    ("dirigeant", "领导人"),
    ("dirigeante", "女性领导人"),
    ("québec", "魁北克"),
    ("ottawa", "渥太华"),
    ("hiver", "冬季"),
    ("hausse", "上涨 / 增加"),
    ("baisse", "下降 / 下调"),
    ("crise", "危机"),
    ("débat", "辩论"),
    ("enjeu", "关键议题 / 赌注"),
    ("enjeux", "关键议题"),
    ("enquête", "调查"),
    ("soutien", "支持"),
    ("menace", "威胁"),
    ("marché", "市场"),
    ("réseau", "网络"),
    ("énergie", "能源"),
    ("climat", "气候"),
    ("santé", "健康 / 医疗"),
    ("emploi", "就业"),
    ("mesure", "措施"),
    ("mesures", "措施"),
    ("projet", "项目 / 草案"),
    ("rapport", "报告"),
    ("décision", "决定"),
    ("économie", "经济"),
    ("économique", "经济的"),
    ("politique", "政治 / 政策"),
    ("diplomatie", "外交"),
    ("défense", "国防"),
    ("conflit", "冲突"),
    ("paix", "和平"),
    ("retraite", "退休 / 养老金"),
    ("impôts", "税收"),
    ("impôt", "税"),
    ("dette", "债务"),
    ("déficit", "赤字"),
    ("commerce", "贸易"),
    ("exportations", "出口"),
    ("industrie", "工业"),
    ("transport", "交通"),
    ("transports", "交通运输"),
    ("logements", "住宅"),
    ("éducation", "教育"),
    ("université", "大学"),
    ("recherche", "研究"),
    ("technologie", "科技"),
    ("dérobé", "偷走 / 窃取"),
    ("pirate", "黑客 / 窃取者"),
    ("pirates", "黑客 / 窃取者"),
    ("logiciel", "软件"),
    ("logiciels", "软件"),
    ("opposant", "反对派人士"),
    ("opposants", "反对派人士"),
    ("arrestation", "逮捕"),
    ("interpellé", "被拘留 / 盘查"),
    ("bombardement", "轰炸"),
    ("hors du commun", "非凡的 / 不同寻常"),
    ("réalisé", "完成 / 实现"),
    ("performance", "表现 / 壮举"),
    ("menaçant", "有威胁的"),
    ("prétexte", "借口"),
    ("régime", "政权 / 制度"),
    ("chantier", "工地 / 船厂"),
    ("installation", "设施 / 安装"),
    ("installations", "设施"),
    ("conférence", "会议 / 发布会"),
    ("résidence", "住所 / 官邸"),
    ("trêve", "休战 / 停火"),
    ("inondation", "洪水"),
    ("inondations", "洪水"),
    ("réchauffement", "变暖"),
    ("conséquence", "后果"),
    ("conséquences", "后果"),
    ("témoigner", "作证 / 见证"),
    ("scientifique", "科学家 / 科学的"),
    ("scientifiques", "科学家们"),
    ("victime", "受害者"),
    ("victimes", "受害者们"),
    ("témoin", "目击者"),
    ("autorités", "当局"),
    ("sécurité", "安全"),
    ("entreprise", "企业"),
    ("entreprises", "企业"),
    ("travail", "工作 / 劳动"),
    ("numérique", "数字的"),
    ("données", "数据"),
    ("ciblé", "瞄准 / 针对"),
    ("déployer", "部署"),
    ("améliorer", "改善 / 提升"),
    ("expliquer", "解释"),
    ("annoncer", "宣布"),
    ("confirmer", "证实"),
    ("dénoncer", "谴责 / 揭露"),
    ("proposer", "提议"),
    ("refuser", "拒绝"),
    ("accepter", "接受"),
    ("numérique", "数字化的"),
    ("données", "数据"),
    ("cybersécurité", "网络安全"),
    ("sécurité", "安全"),
    ("justice", "司法"),
    ("tribunal", "法院"),
    ("loi", "法律"),
    ("parlement", "议会"),
    ("sénat", "参议院"),
    ("ministre", "部长"),
    ("président", "总统"),
    ("élu", "当选者"),
    ("électeurs", "选民"),
    ("réseau électrique", "电网"),
    ("éolien", "风电"),
    ("solaire", "太阳能"),
    ("nucléaire", "核能"),
    ("carbone", "碳排放"),
    ("émissions", "排放量"),
    ("sécheresse", "干旱"),
    ("inondations", "洪水"),
    ("incendies", "火灾"),
    ("séisme", "地震"),
    ("bilan", "统计 / 伤亡结果"),
    ("témoignage", "证词 / 亲历讲述"),
    ("alerte", "警报"),
    ("campagne", "竞选 / 行动"),
    ("objectif", "目标"),
    ("stratégie", "战略"),
    ("investissement", "投资"),
    ("investissements", "投资"),
    ("bénéfice", "利润 / 收益"),
    ("salaire", "工资"),
    ("salaires", "工资"),
    ("coût de la vie", "生活成本"),
    ("réseau social", "社交网络"),
    ("médias", "媒体"),
    ("culture", "文化"),
    ("patrimoine", "遗产"),
    ("réfugiés", "难民"),
    ("migrants", "移民群体"),
    ("aide", "援助"),
    ("alliance", "联盟"),
    ("coopération", "合作"),
]

_DESK_NAMES = {
    "world": "WORLD · LEAD DISPATCH",
    "china": "CHINA · MULTI-PERSPECTIVE",
    "asia": "ASIA-PACIFIC · DISPATCH",
    "europe": "EUROPE · DISPATCH",
    "americas": "AMERICAS & CANADA · DISPATCH",
    "business_tech": "BUSINESS & TECH · DISPATCH",
    "culture": "CULTURE & IDEAS · ESSAY",
    "french": "FR · KIOSQUE",
}

_WEEKDAY_ZH = ["星期一", "星期二", "星期三", "星期四", "星期五", "星期六", "星期日"]


def now_cst() -> datetime:
    return datetime.now(CST)


def normalize_url(url: str) -> str:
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


def make_item_id(url: str, title: str) -> str:
    raw = f"{normalize_url(url)}|{title.strip()}"
    return "np-" + hashlib.sha1(raw.encode("utf-8")).hexdigest()[:12]


def clean_text(raw: str | None, max_len: int = 320) -> str:
    if not raw:
        return ""
    text = html.unescape(_TAG_RE.sub(" ", str(raw)))
    text = _WS_RE.sub(" ", text).strip()
    text = _READ_MORE_RE.sub("", text).strip()
    if len(text) <= max_len:
        return text
    return text[: max_len - 1].rstrip() + "…"


def is_mostly_cjk(text: str) -> bool:
    if not text:
        return False
    cjk_count = len(_CJK_RE.findall(text))
    return cjk_count >= max(2, int(len(text) * 0.25))


def to_cst_datetime(raw_date: str | None, fallback: datetime | None = None) -> datetime:
    fb = fallback or now_cst()
    if not raw_date:
        return fb
    text = str(raw_date).strip()
    try:
        iso_candidate = text[:-1] + "+00:00" if text.endswith("Z") else text
        dt = datetime.fromisoformat(iso_candidate)
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=CST)
        return dt.astimezone(CST)
    except ValueError:
        pass
    try:
        dt = email.utils.parsedate_to_datetime(text)
        if dt is not None:
            if dt.tzinfo is None:
                dt = dt.replace(tzinfo=timezone.utc)
            return dt.astimezone(CST)
    except (TypeError, ValueError):
        pass
    return fb


def format_relative_label(published: datetime, now: datetime) -> str:
    delta = now - published
    minutes = int(delta.total_seconds() // 60)
    if minutes < 5:
        return "just now"
    if minutes < 60:
        return f"{minutes}m ago"
    hours = minutes // 60
    if hours < 24:
        return f"{hours}h ago"
    days = hours // 24
    return f"{days}d ago"


def is_valid_news_image(url: str | None) -> bool:
    if not url:
        return False
    u = str(url).strip()
    if not u.startswith(("http://", "https://")):
        return False
    lower = u.lower()
    path = urllib.parse.urlsplit(lower).path
    if path.endswith((".svg", ".ico", ".gif")) or lower.startswith("data:"):
        return False
    if _NON_PHOTO_URL_RE.search(lower):
        return False
    return True


def normalize_image_url(url: str | None) -> str:
    if not url:
        return ""
    clean = html.unescape(str(url).strip())
    if clean.startswith("//"):
        clean = "https:" + clean
    if not is_valid_news_image(clean):
        return ""
    m = _BBC_ICHEF_RE.search(clean)
    if m and int(m.group(2)) < 640:
        clean = _BBC_ICHEF_RE.sub(r"\g<1>800\g<3>", clean)
    return clean


def fetch_text(url: str, timeout: int = 12, max_bytes: int | None = None) -> str:
    headers = {"User-Agent": DEFAULT_USER_AGENT, "Accept": "*/*"}
    if requests is not None:
        resp = requests.get(
            url,
            headers=headers,
            timeout=timeout,
            stream=bool(max_bytes),
        )
        resp.raise_for_status()
        if max_bytes:
            chunks = []
            read = 0
            for chunk in resp.iter_content(chunk_size=8192):
                chunks.append(chunk)
                read += len(chunk)
                if read >= max_bytes:
                    break
            resp.close()
            raw = b"".join(chunks)[:max_bytes]
            encoding = resp.encoding or "utf-8"
            return raw.decode(encoding, errors="replace")
        return resp.text

    req = urllib.request.Request(url, headers=headers)
    with urllib.request.urlopen(req, timeout=timeout) as r:
        raw = r.read(max_bytes) if max_bytes else r.read()
        return raw.decode("utf-8", errors="replace")


def _safe_int(val: Any) -> int:
    try:
        return int(val)
    except (TypeError, ValueError):
        return 0


def extract_image_from_entry(entry: dict[str, Any]) -> tuple[str, str]:
    """Return (image_url, caption) from a feedparser entry dict."""
    candidates: list[tuple[int, str, str]] = []

    for mc in entry.get("media_content") or []:
        if not isinstance(mc, dict):
            continue
        mtype = str(mc.get("type") or "").lower()
        medium = str(mc.get("medium") or "").lower()
        url = normalize_image_url(mc.get("url"))
        if not url:
            continue
        if mtype and not mtype.startswith("image/") and medium != "image":
            continue
        width = _safe_int(mc.get("width"))
        cap = clean_text(mc.get("description") or mc.get("title") or "", max_len=140)
        candidates.append((width or 500, url, cap))

    for mt in entry.get("media_thumbnail") or []:
        if not isinstance(mt, dict):
            continue
        url = normalize_image_url(mt.get("url"))
        if not url:
            continue
        width = _safe_int(mt.get("width"))
        candidates.append((width or 320, url, ""))

    for enc in entry.get("enclosures") or []:
        if not isinstance(enc, dict):
            continue
        etype = str(enc.get("type") or "").lower()
        url = normalize_image_url(enc.get("href") or enc.get("url"))
        if not url:
            continue
        if etype.startswith("image/") or re.search(r"\.(?:jpe?g|png|webp)(?:$|\?)", url, re.I):
            candidates.append((450, url, ""))

    if candidates:
        candidates.sort(key=lambda t: t[0], reverse=True)
        _, best_url, best_cap = candidates[0]
        return best_url, best_cap

    html_blobs = []
    for c in entry.get("content") or []:
        if isinstance(c, dict) and c.get("value"):
            html_blobs.append(str(c["value"]))
    if entry.get("summary"):
        html_blobs.append(str(entry["summary"]))
    if entry.get("description"):
        html_blobs.append(str(entry["description"]))

    for blob in html_blobs:
        for match in _IMG_SRC_RE.finditer(blob):
            url = normalize_image_url(match.group(1))
            if url:
                alt_m = _IMG_ALT_RE.search(blob[max(0, match.start() - 10) : match.end() + 180])
                cap = clean_text(alt_m.group(1) if alt_m else "", max_len=140)
                return url, cap

    return "", ""


def _matches_filter_keywords(title: str, summary: str, keywords: list[str] | None) -> bool:
    if not keywords:
        return True
    blob = f"{title} {summary}".lower()
    return any(str(kw).strip().lower() in blob for kw in keywords if str(kw).strip())


def _parse_rss_stdlib(xml_text: str, source: dict[str, Any], now: datetime) -> list[dict[str, Any]]:
    """Fallback RSS 2.0 / Atom / RDF XML parser when feedparser isn't installed."""
    items: list[dict[str, Any]] = []
    try:
        root = ET.fromstring(xml_text)
    except ET.ParseError:
        return items

    def local(tag: str) -> str:
        return tag.split("}", 1)[-1].lower() if "}" in tag else tag.lower()

    entries = [el for el in root.iter() if local(el.tag) in {"item", "entry"}]
    limit = int(source.get("max_items", 10))
    keywords = source.get("filter_keywords")
    for el in entries:
        if len(items) >= limit:
            break
        title = ""
        link = ""
        summary = ""
        pub_raw = ""
        media_items: list[dict[str, Any]] = []
        thumbs: list[dict[str, Any]] = []
        enclosures: list[dict[str, Any]] = []

        for child in el:
            cname = local(child.tag)
            if cname == "title" and not title:
                title = (child.text or "").strip()
            elif cname == "link":
                href = child.attrib.get("href", "").strip()
                if href and (not link or child.attrib.get("rel", "alternate") == "alternate"):
                    link = href
                elif (child.text or "").strip() and not link:
                    link = child.text.strip()
            elif cname in {"description", "summary", "encoded"} and not summary:
                summary = (child.text or "").strip()
            elif cname in {"pubdate", "published", "updated", "date"} and not pub_raw:
                pub_raw = (child.text or "").strip()
            elif cname == "content" and child.attrib.get("url"):
                media_items.append(dict(child.attrib))
            elif cname == "thumbnail" and child.attrib.get("url"):
                thumbs.append(dict(child.attrib))
            elif cname == "enclosure" and child.attrib.get("url"):
                enclosures.append(dict(child.attrib))

        clean_title = clean_text(title, max_len=180)
        clean_sum = clean_text(summary, max_len=680)
        if not clean_title or not link:
            continue
        if not _matches_filter_keywords(clean_title, clean_sum, keywords):
            continue
        img_url, img_cap = extract_image_from_entry(
            {
                "media_content": media_items,
                "media_thumbnail": thumbs,
                "enclosures": enclosures,
                "summary": summary,
            }
        )
        pub_dt = to_cst_datetime(pub_raw, fallback=now)
        items.append(
            {
                "id": make_item_id(link, clean_title),
                "source_id": source.get("id", ""),
                "source": source.get("name", ""),
                "section": source.get("section", "world"),
                "region": source.get("region", "GLOBAL"),
                "lang": source.get("lang", "en"),
                "weight": int(source.get("weight", 5)),
                "title": clean_title,
                "summary": clean_sum,
                "url": link,
                "image_url": img_url,
                "image_caption_raw": img_cap,
                "published_at": pub_dt.isoformat(timespec="seconds"),
                "published_ts": pub_dt.timestamp(),
                "published_label": format_relative_label(pub_dt, now),
            }
        )
    return items


def parse_rss_xml(xml_text: str, source: dict[str, Any], now: datetime | None = None) -> list[dict[str, Any]]:
    ref_now = now or now_cst()
    if feedparser is None:
        return _parse_rss_stdlib(xml_text, source, ref_now)

    parsed = feedparser.parse(xml_text)
    items: list[dict[str, Any]] = []
    limit = int(source.get("max_items", 10))
    keywords = source.get("filter_keywords")

    for entry in parsed.entries or []:
        if len(items) >= limit:
            break
        title = clean_text(entry.get("title"), max_len=180)
        link = str(entry.get("link") or "").strip()
        if not title or not link:
            continue

        raw_summary = entry.get("summary") or entry.get("description") or ""
        if not raw_summary and entry.get("content"):
            first = entry["content"][0]
            if isinstance(first, dict):
                raw_summary = first.get("value") or ""
        clean_sum = clean_text(raw_summary, max_len=680)
        if not _matches_filter_keywords(title, clean_sum, keywords):
            continue

        pub_raw = (
            entry.get("published")
            or entry.get("updated")
            or entry.get("dc_date")
            or ""
        )
        pub_dt = to_cst_datetime(pub_raw, fallback=ref_now)
        img_url, img_cap = extract_image_from_entry(entry)

        items.append(
            {
                "id": make_item_id(link, title),
                "source_id": source.get("id", ""),
                "source": source.get("name", ""),
                "section": source.get("section", "world"),
                "region": source.get("region", "GLOBAL"),
                "lang": source.get("lang", "en"),
                "weight": int(source.get("weight", 5)),
                "title": title,
                "summary": clean_sum,
                "url": link,
                "image_url": img_url,
                "image_caption_raw": img_cap,
                "published_at": pub_dt.isoformat(timespec="seconds"),
                "published_ts": pub_dt.timestamp(),
                "published_label": format_relative_label(pub_dt, ref_now),
            }
        )
    return items


_STRIP_BLOCK_RE = re.compile(
    r"<(script|style|nav|header|footer|aside|figcaption|noscript)\b[^>]*>.*?</\1>",
    re.DOTALL | re.IGNORECASE,
)
_P_TAG_RE = re.compile(r"<p\b[^>]*>(.*?)</p>", re.DOTALL | re.IGNORECASE)
_BOILERPLATE_RE = re.compile(
    r"(?:cookie|javascript|subscribe|sign\s+up|all\s+rights\s+reserved|newsletter|"
    r"privacy\s+policy|terms\s+of\s+(?:use|service)|abonn(?:er|ez|ement)|"
    r"connectez-vous|tous\s+droits\s+r[ée]serv[ée]s|politique\s+de\s+confidentialit[ée]|"
    r"版權所有|版权所有|訂閱|订阅|Cookie)",
    re.IGNORECASE,
)


def normalize_zh_text(text: str) -> str:
    """Unify common Traditional Chinese news characters & HK/TW terms into Simplified Chinese."""
    if not text:
        return ""
    out = str(text).translate(_TRAD_TO_SIMP)
    replacements = (
        ("特朗普（川普）", "特朗普"),
        ("川普", "特朗普"),
        ("晶片", "芯片"),
        ("报道", "报道"),
        ("媒體", "媒体"),
        ("精準", "精准"),
        ("搶救", "抢救"),
        ("罷黜", "罢黜"),
        ("傷勢", "伤势"),
        ("司機", "司机"),
        ("網友", "网友"),
        ("報復", "报复"),
        ("社會", "社会"),
        ("臺灣", "台湾"),
        ("美國", "美国"),
        ("中國", "中国"),
        ("英國", "英国"),
        ("法國", "法国"),
        ("烏克蘭", "乌克兰"),
        ("俄羅斯", "俄罗斯"),
        ("荷蘭", "荷兰"),
        ("孟加拉國", "孟加拉国"),
    )
    for src, dst in replacements:
        out = out.replace(src, dst)
    return out


_MILITARY_CTX_RE = re.compile(
    r"\b(?:military|missile|drone|port|airstrike|bomb|war|troop|weapon|attack|cuba|havana|iran|gaza|lebanon|hezbollah|frappes?)\b",
    re.IGNORECASE,
)
_LABOR_CTX_RE = re.compile(
    r"\b(?:union|labor|labour|worker|workers|walkout|wage|grève|syndicat)\b",
    re.IGNORECASE,
)


def polish_zh_translation(orig: str, zh: str, src_lang: str = "en") -> str:
    """Fix common news machine-translation artifacts and unify Simplified Chinese."""
    out = normalize_zh_text(zh)
    if not orig or not out:
        return out
    orig_s = str(orig).strip()
    if re.match(r"^(?:EN\s+)?DIRECT\s*[-–—:,]", orig_s, re.IGNORECASE):
        out = re.sub(r"^(?:直接|现场|实时)\s*[-–—:,：]*\s*", "【直播】", out)
    if re.match(r"^Live\s+Updates?\s*:", orig_s, re.IGNORECASE):
        out = re.sub(r"^(?:实时更新|即时更新|现场更新)\s*[:：]\s*", "实时追踪：", out)
    if _MILITARY_CTX_RE.search(orig_s) and not _LABOR_CTX_RE.search(orig_s):
        out = out.replace("罢工", "打击")
    return out.strip()


def extract_article_paragraphs(html_text: str, max_paras: int = 4, max_chars: int = 1300) -> list[str]:
    """Extract up to max_paras clean lead paragraphs from article HTML."""
    if not html_text:
        return []
    cleaned_html = _STRIP_BLOCK_RE.sub(" ", html_text)
    paragraphs: list[str] = []
    seen: set[str] = set()
    total_len = 0
    for m in _P_TAG_RE.finditer(cleaned_html):
        p = clean_text(m.group(1), max_len=480)
        if not p:
            continue
        min_chars = 20 if is_mostly_cjk(p) else 40
        if len(p) < min_chars:
            continue
        if _BOILERPLATE_RE.search(p):
            continue
        key = p.lower()
        if key in seen:
            continue
        seen.add(key)
        paragraphs.append(p)
        total_len += len(p) + 1
        if len(paragraphs) >= max_paras or total_len >= max_chars:
            break
    return paragraphs


def extract_article_excerpt(html_text: str, max_len: int = 620) -> str:
    """Extract clean lead paragraphs from article HTML, skipping boilerplate."""
    paragraphs = extract_article_paragraphs(html_text, max_paras=4, max_chars=max_len)
    if not paragraphs:
        return ""
    joined = " ".join(paragraphs).strip()
    if len(joined) <= max_len:
        return joined
    return joined[: max_len - 1].rstrip() + "…"


def extract_article_enrichment(html_text: str, base_url: str = "") -> tuple[str, str, list[str]]:
    """Return (og_image_url, lead_excerpt, paragraphs) from an article HTML page."""
    paras = extract_article_paragraphs(html_text, max_paras=4, max_chars=1300)
    excerpt = " ".join(paras).strip()
    if len(excerpt) > 620:
        excerpt = excerpt[:619].rstrip() + "…"
    return extract_og_image(html_text, base_url=base_url), excerpt, paras


def extract_og_image(html_text: str, base_url: str = "") -> str:
    if not html_text:
        return ""
    found: dict[str, str] = {}
    for tag_match in _META_TAG_RE.finditer(html_text):
        tag = tag_match.group(0)
        attrs: dict[str, str] = {}
        for m in _META_ATTR_RE.finditer(tag):
            k = m.group(1).lower()
            v = m.group(2) if m.group(2) is not None else (m.group(3) if m.group(3) is not None else (m.group(4) or ""))
            attrs[k] = html.unescape(v.strip())
        key = (attrs.get("property") or attrs.get("name") or "").lower()
        content = attrs.get("content") or ""
        if key in {"og:image", "og:image:url", "twitter:image", "twitter:image:src"} and content:
            resolved = urllib.parse.urljoin(base_url, content) if base_url else content
            norm = normalize_image_url(resolved)
            if norm and key not in found:
                found[key] = norm
    for preferred in ("og:image", "og:image:url", "twitter:image", "twitter:image:src"):
        if preferred in found:
            return found[preferred]
    return ""


def _strip_accents(text: str) -> str:
    return "".join(
        c for c in unicodedata.normalize("NFD", text) if unicodedata.category(c) != "Mn"
    )


_TRAD_TO_SIMP = str.maketrans({
    "臺": "台", "灣": "湾", "國": "国", "稱": "称", "軍": "军", "擊": "击",
    "設": "设", "施": "施", "醜": "丑", "聞": "闻", "訴": "诉", "關": "关",
    "稅": "税", "總": "总", "統": "统", "聯": "联", "儲": "储", "歐": "欧",
    "烏": "乌", "蘭": "兰", "東": "东", "華": "华", "電": "电", "車": "车",
    "經": "经", "濟": "济", "銀": "银", "與": "与", "為": "为", "對": "对",
    "會": "会", "長": "长", "黨": "党", "導": "导", "彈": "弹", "機": "机",
    "進": "进", "這": "这", "個": "个", "們": "们", "說": "说", "時": "时",
    "開": "开", "發": "发", "場": "场", "線": "线", "圖": "图", "書": "书",
    "術": "术", "體": "体", "實": "实", "無": "无", "後": "后", "來": "来",
    "動": "动", "點": "点", "應": "应", "網": "网", "絡": "络", "廣": "广",
    "業": "业", "產": "产", "報": "报", "條": "条", "決": "决", "議": "议",
    "選": "选", "舉": "举", "黨": "党", "兩": "两", "岸": "岸", "僑": "侨",
    "轎": "轿", "衝": "冲", "搶": "抢", "陸": "陆", "萬": "万", "億": "亿",
})

_ZH_FILLER = set("的了在是和与为对将被称说表示报道中上下个也都不有这那到从以于及就但而或吗呢啊吧")

_JOURNALISM_STOP = {
    "live", "updates", "update", "direct", "says", "said", "calls", "called",
    "talks", "talk", "chance", "free", "freeing", "warn", "warns", "warning",
    "annonce", "condamne", "classe", "politique", "francaise", "americaines",
    "amid", "over", "after", "before", "will", "wont", "become", "sign", "let",
    "turn", "former", "ousted", "exile", "party", "says", "attempt", "attempts",
    "attempting", "try", "tries", "news", "world", "story", "today", "watch",
    "video", "opinion", "analysis", "report", "reports", "questions", "needs",
    "ask", "make", "makes", "take", "takes", "get", "gets", "back", "return",
    "retour", "impossible", "pour", "sans", "dans", "avec", "plus", "chez",
}

_MULTILINGUAL_ALIASES: list[tuple[str, tuple[str, ...]]] = [
    ("cuba", ("cuba", "cuban", "cubain", "havana", "la havane", "古巴", "哈瓦那")),
    ("trump", ("trump", "特朗普", "川普")),
    ("bangladesh", ("bangladesh", "孟加拉")),
    ("hasina", ("hasina", "哈西娜")),
    ("fed", ("federal reserve", "fed", "美联储", "联储")),
    ("chip", ("chip", "chips", "semiconductor", "semiconducteur", "芯片", "晶片", "半导体")),
    ("strike", ("strike", "strikes", "attack", "attacks", "invad", "invasion", "frappe", "frappes", "bomb", "打击", "攻击", "袭击", "空袭", "入侵")),
    ("netherlands", ("netherlands", "dutch", "pays-bas", "neerlandais", "荷兰")),
    ("meta", ("meta", "facebook")),
    ("glasses", ("glasses", "lunettes", "眼镜")),
    ("nvidia", ("nvidia", "英伟达", "辉达")),
    ("tariff", ("tariff", "tariffs", "droits de douane", "douane", "关税")),
    ("china", ("china", "chinese", "beijing", "chine", "chinois", "pekin", "中国", "北京")),
    ("taiwan", ("taiwan", "台湾")),
    ("canada", ("canada", "canadian", "canadien", "ottawa", "quebec", "加拿大", "渥太华", "魁北克")),
    ("ukraine", ("ukraine", "ukrainian", "ukrainien", "kyiv", "乌克兰")),
    ("russia", ("russia", "russian", "russe", "moscow", "moscou", "俄罗斯", "莫斯科")),
    ("israel", ("israel", "israeli", "以色列")),
    ("gaza", ("gaza", "加沙")),
    ("lebanon", ("lebanon", "liban", "beirut", "beyrouth", "hezbollah", "黎巴嫩", "贝鲁特", "真主党")),
    ("iran", ("iran", "iranian", "tehran", "teheran", "伊朗")),
    ("serbia", ("serbia", "serbie", "塞尔维亚")),
    ("cameroon", ("cameroon", "cameroun", "喀麦隆")),
    ("singapore", ("singapore", "singapour", "新加坡")),
    ("pope", ("pope", "pape", "教宗", "教皇")),
    ("ban", ("ban", "bans", "banned", "interdit", "interdiction", "禁止", "禁令")),
    ("bill", ("bill", "legislation", "法案")),
    ("storm", ("storm", "snowfall", "tempete", "neige", "风暴", "暴雪", "降雪")),
    ("election", ("election", "elections", "vote", "presidential", "选举", "大选")),
]


def _stem_latin(word: str) -> str:
    if len(word) >= 5 and word.endswith("ies"):
        return word[:-3] + "y"
    if len(word) >= 6 and word.endswith("ing"):
        return word[:-3]
    if len(word) >= 5 and word.endswith("ed"):
        return word[:-2]
    if len(word) >= 5 and word.endswith("es"):
        return word[:-2]
    if len(word) >= 5 and word.endswith("s") and not word.endswith("ss"):
        return word[:-1]
    return word


def canonical_tokens(title: str, lang: str = "en") -> set[str]:
    """Extract normalized, stemmed, cross-language canonical event tokens from a headline."""
    raw = str(title or "").translate(_TRAD_TO_SIMP)
    norm_latin = _strip_accents(raw.lower())
    out: set[str] = set()

    # 1. Cross-language entity/event aliases (EN / FR / ZH -> single canonical key)
    combined = norm_latin
    for canon, terms in _MULTILINGUAL_ALIASES:
        for term in terms:
            if any("\u4e00" <= ch <= "\u9fff" for ch in term):
                if term in raw:
                    out.add(canon)
                    break
            elif " " in term or "-" in term:
                if term in combined:
                    out.add(canon)
                    break
            else:
                if re.search(rf"\b{re.escape(term)}\b", combined):
                    out.add(canon)
                    break

    # 2. Stemmed Latin content words
    stop = (_FR_STOP if lang == "fr" else _EN_STOP) | _JOURNALISM_STOP
    for word in re.findall(r"[a-z0-9]{3,}", norm_latin):
        if word in stop:
            continue
        stemmed = _stem_latin(word)
        if stemmed in stop or len(stemmed) < 3:
            continue
        out.add(stemmed)

    # 3. CJK content bigrams for Chinese-to-Chinese event matching
    for run in re.findall(r"[\u4e00-\u9fff]{2,}", raw):
        if len(run) == 2:
            if not all(c in _ZH_FILLER for c in run):
                out.add(run)
        else:
            for idx in range(len(run) - 1):
                bg = run[idx : idx + 2]
                if bg[0] in _ZH_FILLER or bg[1] in _ZH_FILLER:
                    continue
                out.add(bg)

    return out


def tokenize_title(title: str, lang: str = "en") -> set[str]:
    return canonical_tokens(title, lang=lang)


def cluster_stories(stories: list[dict[str, Any]]) -> dict[str, list[dict[str, Any]]]:
    """Map story id -> sibling stories from distinct outlets covering the same topic."""
    tokens = {s["id"]: canonical_tokens(s.get("title", ""), s.get("lang", "en")) for s in stories}
    clusters: dict[str, list[dict[str, Any]]] = {}

    for i, a in enumerate(stories):
        ta = tokens[a["id"]]
        if len(ta) < 2:
            continue
        siblings: list[dict[str, Any]] = []
        seen_outlets = {a.get("source", "")}
        for j, b in enumerate(stories):
            if i == j or b.get("source", "") in seen_outlets:
                continue
            tb = tokens[b["id"]]
            if len(tb) < 2:
                continue
            inter = len(ta & tb)
            if inter < 2:
                continue
            union = len(ta | tb)
            jaccard = inter / union if union else 0.0
            overlap = inter / min(len(ta), len(tb))
            if inter >= 3 or jaccard >= 0.20 or overlap >= 0.35:
                siblings.append(b)
                seen_outlets.add(b.get("source", ""))
        if siblings:
            clusters[a["id"]] = siblings
    return clusters


def _google_translate_fetch(text: str, src_lang: str, timeout: int = 10) -> str:
    q = urllib.parse.quote(text)
    sl = src_lang if src_lang in {"en", "fr"} else "auto"
    url = (
        f"https://translate.googleapis.com/translate_a/single"
        f"?client=gtx&sl={sl}&tl=zh-CN&dt=t&q={q}"
    )
    raw = fetch_text(url, timeout=timeout)
    data = json.loads(raw)
    segments = data[0] if isinstance(data, list) and data else []
    translated = "".join(
        str(part[0]) for part in segments if isinstance(part, list) and part and part[0]
    )
    return translated.strip()


def translate_to_zh(
    text: str,
    src_lang: str,
    cache: dict[tuple[str, str], str],
    fetcher: Callable[[str, str], str] | None = None,
) -> str:
    clean = str(text or "").strip()
    if not clean or src_lang == "zh" or is_mostly_cjk(clean):
        return clean
    key = (src_lang, clean)
    if key in cache and cache[key]:
        return cache[key]
    fn = fetcher or _google_translate_fetch
    try:
        out = str(fn(clean, src_lang) or "").strip()
        if out:
            cache[key] = out
            return out
    except Exception:
        pass
    return clean


def seed_translation_cache(existing_data: dict[str, Any] | None) -> dict[tuple[str, str], str]:
    cache: dict[tuple[str, str], str] = {}
    if not isinstance(existing_data, dict) or existing_data.get("is_sample"):
        return cache

    def walk(obj: Any) -> None:
        if isinstance(obj, dict):
            lang = str(obj.get("lang") or "en")
            if lang in {"en", "fr"}:
                t, tz = str(obj.get("title") or "").strip(), str(obj.get("title_zh") or "").strip()
                if t and tz and t != tz:
                    cache[(lang, t)] = tz
                s, sz = str(obj.get("summary") or "").strip(), str(obj.get("summary_zh") or "").strip()
                if s and sz and s != sz:
                    cache[(lang, s)] = sz
            for v in obj.values():
                walk(v)
        elif isinstance(obj, list):
            for x in obj:
                walk(x)

    walk(existing_data)
    return cache


_FR_VOCAB_SKIP = {
    "americain", "americaine", "americains", "americaines",
    "francais", "francaise", "francaises",
    "chinois", "chinoise", "chinoises",
    "cubain", "cubaine", "cubains", "cubaines",
    "coreen", "coreenne", "coreens", "coreennes",
    "europeen", "europeenne", "europeens", "europeennes",
    "donald", "trump", "macron", "biden", "poutine",
    "france", "paris", "chine", "russie", "ukraine", "cuba", "kenya", "havane",
    "lundi", "mardi", "mercredi", "jeudi", "vendredi", "samedi", "dimanche",
    "janvier", "fevrier", "mars", "avril", "juin", "juillet", "aout",
    "septembre", "octobre", "novembre", "decembre",
    "heures", "bonjour", "journal", "facile", "toutes", "millions", "milliards",
    "dollars", "euros", "annees", "aujourd", "demain", "beaucoup", "quelques",
    "plusieurs", "pendant", "ensuite", "maintenant", "toujours", "encore",
    "vraiment", "seulement", "comment", "pourquoi", "notamment", "egalement",
    "environ", "quasiment", "apres", "avant", "depuis", "contre", "entre",
    "effet", "selon", "donc", "ainsi", "alors", "parce", "quand", "comme",
    "elles", "notre", "votre", "leurs", "cette", "autres", "avoir", "etait",
    "sommes", "etaient", "avaient", "serait", "aurait", "pouvait", "devait", "faisait",
}


def extract_french_vocab(
    title: str,
    summary: str,
    translate_fn: Callable[[str, str], str],
    max_items: int = 3,
) -> list[dict[str, str]]:
    blob = f"{title} {summary}".lower()
    picked: list[dict[str, str]] = []
    seen_fr: set[str] = set()

    for term, zh in FRENCH_NEWS_GLOSSARY:
        if len(picked) >= max_items:
            break
        pattern = rf"(?<![a-zàâçéèêëîïôûùüÿñæœ]){re.escape(term)}(?![a-zàâçéèêëîïôûùüÿñæœ])"
        norm_term = _strip_accents(term.lower())
        if norm_term not in seen_fr and re.search(pattern, blob):
            picked.append({"fr": term, "zh": zh})
            seen_fr.add(norm_term)

    if len(picked) < max_items:
        candidates = re.findall(r"\b[a-zàâçéèêëîïôûùüÿñæœ]{6,}\b", title.lower())
        for word in candidates:
            if len(picked) >= max_items:
                break
            norm = _strip_accents(word)
            if word in seen_fr or word in _FR_STOP or norm in _FR_STOP or norm in _FR_VOCAB_SKIP:
                continue
            zh = translate_fn(word, "fr").strip()
            if zh and zh.lower() != word:
                picked.append({"fr": word, "zh": zh})
                seen_fr.add(word)

    return picked


def enrich_transcript_cues_with_vocab(
    cues: list[dict[str, Any]],
    translate_fn: Callable[[str, str], str],
    max_per_cue: int = 4,
    max_episode: int = 10,
) -> tuple[list[dict[str, Any]], list[dict[str, str]]]:
    """Attach filtered per-cue French vocab and build a richer episode summary list."""
    out_cues = [dict(c) for c in cues]
    cue_terms: list[list[tuple[str, str | None]]] = []
    unknown_words: list[str] = []
    unknown_seen: set[str] = set()

    for cue in out_cues:
        fr_text = str(cue.get("fr") or "")
        low = fr_text.lower()
        picked: list[tuple[str, str | None]] = []
        seen_local: set[str] = set()

        for term, zh in FRENCH_NEWS_GLOSSARY:
            if len(picked) >= max_per_cue:
                break
            pattern = rf"(?<![a-zàâçéèêëîïôûùüÿñæœ]){re.escape(term)}(?![a-zàâçéèêëîïôûùüÿñæœ])"
            if re.search(pattern, low):
                picked.append((term, zh))
                seen_local.add(_strip_accents(term))

        if len(picked) < max_per_cue:
            for m in re.finditer(r"\b([A-Za-zÀ-ÖØ-öø-ÿŒœ]{6,})\b", fr_text):
                if len(picked) >= max_per_cue:
                    break
                raw_w = m.group(1)
                # Skip mid-sentence capitalized proper nouns
                if m.start() > 0 and raw_w[0].isupper():
                    continue
                word = raw_w.lower()
                norm = _strip_accents(word)
                if norm in seen_local or word in _FR_STOP or norm in _FR_STOP or norm in _FR_VOCAB_SKIP:
                    continue
                picked.append((word, None))
                seen_local.add(norm)
                if word not in unknown_seen:
                    unknown_seen.add(word)
                    unknown_words.append(word)
        cue_terms.append(picked)

    # Batch translate unknown words
    tx_map: dict[str, str] = {}
    sep = "\n§§§\n"
    sep_re = re.compile(r"\s*§§§\s*")
    for i in range(0, len(unknown_words), 25):
        batch = unknown_words[i : i + 25]
        try:
            res = translate_fn(sep.join(batch), "fr")
        except Exception:
            res = ""
        parts = [p.strip() for p in sep_re.split(res)] if res else []
        if len(parts) == len(batch):
            for w, zh in zip(batch, parts):
                if zh and zh.lower() != w:
                    tx_map[w] = zh
        else:
            for w in batch:
                try:
                    zh = translate_fn(w, "fr").strip()
                except Exception:
                    zh = ""
                if zh and zh.lower() != w:
                    tx_map[w] = zh

    ep_vocab: list[dict[str, str]] = []
    ep_seen: set[str] = set()
    glossary_set = {t for t, _ in FRENCH_NEWS_GLOSSARY}

    for cue, terms in zip(out_cues, cue_terms):
        vlist: list[dict[str, str]] = []
        for term, known_zh in terms:
            zh = known_zh if known_zh else tx_map.get(term, "")
            if not zh:
                continue
            vlist.append({"fr": term, "zh": zh})
        if vlist:
            cue["vocab"] = vlist
            for item in vlist:
                norm = _strip_accents(item["fr"].lower())
                if norm in ep_seen:
                    continue
                if len(ep_vocab) < max_episode and item["fr"] in glossary_set:
                    ep_seen.add(norm)
                    ep_vocab.append(item)

    # Fill episode highlights up to max_episode with non-glossary terms
    if len(ep_vocab) < max_episode:
        for cue in out_cues:
            for item in cue.get("vocab") or []:
                if len(ep_vocab) >= max_episode:
                    break
                norm = _strip_accents(item["fr"].lower())
                if norm not in ep_seen:
                    ep_seen.add(norm)
                    ep_vocab.append(item)

    return out_cues, ep_vocab


def _story_score(story: dict[str, Any], now: datetime, cluster_size: int = 0) -> float:
    age_hours = max(0.0, (now.timestamp() - story.get("published_ts", now.timestamp())) / 3600.0)
    freshness = max(0.0, 24.0 - age_hours) * 0.65
    photo_bonus = 7.0 if story.get("image_url") else 0.0
    cluster_bonus = min(cluster_size, 4) * 5.0
    return float(story.get("weight", 5)) + freshness + photo_bonus + cluster_bonus


def _format_story(
    story: dict[str, Any],
    *,
    kicker: str = "",
    keep_photo: bool = True,
    title_zh: str | None = None,
    summary_zh: str | None = None,
) -> dict[str, Any]:
    out: dict[str, Any] = {
        "id": story["id"],
        "section": story["section"],
        "region": story.get("region", "GLOBAL"),
        "source": story.get("source", ""),
        "published_label": story.get("published_label", ""),
        "lang": story.get("lang", "en"),
        "title": story["title"],
        "title_zh": title_zh if title_zh else story["title"],
        "summary": story.get("summary", ""),
        "summary_zh": summary_zh if summary_zh is not None else story.get("summary", ""),
        "url": story["url"],
    }
    if kicker:
        out["kicker"] = kicker
    if keep_photo and story.get("image_url"):
        out["image_url"] = story["image_url"]
        raw_cap = story.get("image_caption_raw", "")
        src = story.get("source", "")
        out["image_caption_en"] = f"Photo: {src}" + (f" — {raw_cap}" if raw_cap else "")
        out["image_caption_zh"] = f"配图：{src}"
    return out


def compose_edition(
    items: list[dict[str, Any]],
    now: datetime,
    prev_editions: list[dict[str, Any]] | None = None,
    translate_cache: dict[tuple[str, str], str] | None = None,
    translate_fetcher: Callable[[str, str], str] | None = None,
    og_fetcher: Callable[[str], str] | None = None,
    outlet_count: int | None = None,
) -> dict[str, Any]:
    cache = translate_cache if translate_cache is not None else {}

    def t_fn(txt: str, lang: str) -> str:
        return translate_to_zh(txt, lang, cache, fetcher=translate_fetcher)

    # Deduplicate by normalized URL and lowercase title
    deduped: list[dict[str, Any]] = []
    seen_urls: set[str] = set()
    seen_titles: set[str] = set()
    for s in sorted(items, key=lambda x: x.get("published_ts", 0), reverse=True):
        nu = normalize_url(s.get("url", ""))
        nt = re.sub(r"\W+", "", s.get("title", "").lower())
        if not nu or nu in seen_urls or (nt and nt in seen_titles):
            continue
        seen_urls.add(nu)
        if nt:
            seen_titles.add(nt)
        deduped.append(dict(s))

    clusters = cluster_stories(deduped)
    title_tokens = {s["id"]: canonical_tokens(s.get("title", ""), s.get("lang", "en")) for s in deduped}
    used_ids: set[str] = set()
    edition_stories: list[dict[str, Any]] = []

    # Dynamic breaking-event anchor tokens: any specific country/person alias that
    # appears in 3+ distinct outlets (a hot breaking story) is limited to 1 card per edition.
    _SPECIFIC_ANCHORS = {
        "cuba", "hasina", "bangladesh", "serbia", "cameroon", "lebanon", "gaza",
        "iran", "israel", "ukraine", "nvidia", "pope",
    }
    def is_same_event(candidate: dict[str, Any], existing_list: list[dict[str, Any]]) -> bool:
        cid = candidate["id"]
        ctok = title_tokens.get(cid, set())
        c_anchors = ctok & _SPECIFIC_ANCHORS
        for ex in existing_list:
            eid = ex["id"]
            if any(sib["id"] == cid for sib in clusters.get(eid, [])):
                return True
            if any(sib["id"] == eid for sib in clusters.get(cid, [])):
                return True
            etok = title_tokens.get(eid, set())
            if c_anchors & etok:
                return True
            if len(ctok) < 2 or len(etok) < 2:
                continue
            inter = len(ctok & etok)
            if inter < 2:
                continue
            union = len(ctok | etok)
            jaccard = inter / union if union else 0.0
            overlap = inter / min(len(ctok), len(etok))
            if inter >= 3 or jaccard >= 0.20 or overlap >= 0.35:
                return True
        return False

    def pick_from(
        predicate: Callable[[dict[str, Any]], bool],
        count: int,
        prefer_distinct_outlets: bool = True,
        prefer_photo: bool = False,
        avoid_same_event: bool = False,
    ) -> list[dict[str, Any]]:
        pool = [s for s in deduped if s["id"] not in used_ids and predicate(s)]
        pool.sort(
            key=lambda s: _story_score(s, now, len(clusters.get(s["id"], [])))
            + (12.0 if prefer_photo and s.get("image_url") else 0.0),
            reverse=True,
        )
        chosen: list[dict[str, Any]] = []
        used_outlets: set[str] = set()
        for s in pool:
            if len(chosen) >= count:
                break
            if prefer_distinct_outlets and s.get("source") in used_outlets:
                continue
            if avoid_same_event and is_same_event(s, edition_stories + chosen):
                continue
            chosen.append(s)
            used_ids.add(s["id"])
            used_outlets.add(s.get("source", ""))
        if len(chosen) < count:
            for s in pool:
                if len(chosen) >= count:
                    break
                if s["id"] in used_ids:
                    continue
                if avoid_same_event and is_same_event(s, edition_stories + chosen):
                    continue
                chosen.append(s)
                used_ids.add(s["id"])
        return chosen

    # 1. Lead story (prefer world/americas/europe/asia with photo & cluster)
    lead_candidates = [
        s for s in deduped if s.get("section") in {"world", "americas", "europe", "asia"} and s.get("lang") == "en"
    ]
    lead_candidates.sort(
        key=lambda s: _story_score(s, now, len(clusters.get(s["id"], []))),
        reverse=True,
    )
    lead_raw = lead_candidates[0] if lead_candidates else (deduped[0] if deduped else None)
    if lead_raw:
        used_ids.add(lead_raw["id"])
        edition_stories.append(lead_raw)

    # 2. Sub-leads (full-width 3-col strip): prefer 1 Canada/CBC + 2 World/Asia/Europe/Business
    sub_leads_raw: list[dict[str, Any]] = []
    sub_leads_raw.extend(
        pick_from(
            lambda s: s.get("region") == "CA" and s.get("lang") == "en",
            1,
            prefer_photo=True,
            avoid_same_event=True,
        )
    )
    edition_stories.extend(sub_leads_raw)
    more_subs = pick_from(
        lambda s: s.get("section") in {"world", "asia", "europe", "business_tech"} and s.get("lang") == "en",
        3 - len(sub_leads_raw),
        prefer_photo=True,
        avoid_same_event=True,
    )
    sub_leads_raw.extend(more_subs)
    edition_stories.extend(more_subs)

    # 3. World wire (6 concise dispatches matching lead column height, no duplicate events)
    wire_raw = pick_from(
        lambda s: s.get("section") in {"world", "europe", "asia", "americas"},
        6,
        avoid_same_event=True,
    )
    edition_stories.extend(wire_raw)

    # 4. Analysis & essays (2 items matching left/center height, no duplicate events)
    analysis_raw = pick_from(
        lambda s: s.get("source_id") in {"aeon", "atlantic", "mit-tech", "bbc-science", "nyt-arts"},
        2,
        avoid_same_event=True,
    )
    edition_stories.extend(analysis_raw)
    if len(analysis_raw) < 2:
        more_ana = pick_from(
            lambda s: s.get("section") in {"culture", "business_tech"},
            2 - len(analysis_raw),
            avoid_same_event=True,
        )
        analysis_raw.extend(more_ana)
        edition_stories.extend(more_ana)

    # 5. Multi-perspective China desk (6 stories across HK/UK/US/FR/TW/CN, non-Mainland majority)
    def pick_china_desk(count: int = 6, max_mainland: int = 2) -> list[dict[str, Any]]:
        pool = [s for s in deduped if s["id"] not in used_ids and s.get("section") == "china"]
        pool.sort(
            key=lambda s: _story_score(s, now, len(clusters.get(s["id"], [])))
            + (12.0 if s.get("image_url") else 0.0),
            reverse=True,
        )
        chosen: list[dict[str, Any]] = []
        used_regions: set[str] = set()
        used_outlets: set[str] = set()
        cn_count = 0

        # Pass 1: 1 top story per distinct region (HK, UK, US, FR, TW, CN)
        for s in pool:
            if len(chosen) >= count:
                break
            reg = s.get("region", "")
            src = s.get("source", "")
            if reg in used_regions or src in used_outlets:
                continue
            if reg == "CN" and cn_count >= max_mainland:
                continue
            if is_same_event(s, edition_stories + chosen):
                continue
            chosen.append(s)
            used_ids.add(s["id"])
            used_regions.add(reg)
            used_outlets.add(src)
            if reg == "CN":
                cn_count += 1

        # Pass 2: fill remaining slots from distinct outlets (respect max_mainland first)
        for allow_extra_cn in (False, True):
            for s in pool:
                if len(chosen) >= count:
                    break
                if s["id"] in used_ids:
                    continue
                reg = s.get("region", "")
                src = s.get("source", "")
                if src in used_outlets:
                    continue
                if not allow_extra_cn and reg == "CN" and cn_count >= max_mainland:
                    continue
                if is_same_event(s, edition_stories + chosen):
                    continue
                chosen.append(s)
                used_ids.add(s["id"])
                used_outlets.add(src)
                if reg == "CN":
                    cn_count += 1
        return chosen

    def pick_french_kiosque(count: int = 6, max_per_region: int = 3) -> list[dict[str, Any]]:
        pool = [s for s in deduped if s["id"] not in used_ids and s.get("section") == "french"]
        pool.sort(
            key=lambda s: _story_score(s, now, len(clusters.get(s["id"], [])))
            + (12.0 if s.get("image_url") else 0.0),
            reverse=True,
        )
        fr_picks: list[dict[str, Any]] = []
        ca_picks: list[dict[str, Any]] = []
        used_outlets: set[str] = set()
        picked_all: list[dict[str, Any]] = []

        for s in pool:
            if len(fr_picks) >= max_per_region and len(ca_picks) >= max_per_region:
                break
            reg = s.get("region", "")
            src = s.get("source", "")
            if src in used_outlets or is_same_event(s, edition_stories + picked_all):
                continue
            if reg == "FR" and len(fr_picks) < max_per_region:
                fr_picks.append(s)
                picked_all.append(s)
                used_ids.add(s["id"])
                used_outlets.add(src)
            elif reg == "CA" and len(ca_picks) < max_per_region:
                ca_picks.append(s)
                picked_all.append(s)
                used_ids.add(s["id"])
                used_outlets.add(src)

        # Interleave FR & CA: [FR, CA, FR, CA, FR, CA]
        interleaved: list[dict[str, Any]] = []
        for idx in range(max(len(fr_picks), len(ca_picks))):
            if idx < len(fr_picks):
                interleaved.append(fr_picks[idx])
            if idx < len(ca_picks):
                interleaved.append(ca_picks[idx])

        if len(interleaved) < count:
            for s in pool:
                if len(interleaved) >= count:
                    break
                if s["id"] in used_ids:
                    continue
                if s.get("source", "") in used_outlets or is_same_event(s, edition_stories + interleaved):
                    continue
                interleaved.append(s)
                used_ids.add(s["id"])
                used_outlets.add(s.get("source", ""))

        return interleaved[:count]

    # Regional & topic desks (china first with 6 balanced multi-region stories, others 3 each)
    # Every desk enforces edition-wide cross-language deduplication against edition_stories.
    desks_raw: dict[str, list[dict[str, Any]]] = {"china": pick_china_desk(6, max_mainland=2)}
    edition_stories.extend(desks_raw["china"])
    for desk_key in ("asia", "europe", "americas", "business_tech", "culture"):
        picked_desk = pick_from(
            lambda s, dk=desk_key: s.get("section") == dk,
            3,
            prefer_photo=True,
            avoid_same_event=True,
        )
        desks_raw[desk_key] = picked_desk
        edition_stories.extend(picked_desk)

    # 6. French Kiosque (6 original French articles balanced FR + CA, no duplicate events)
    french_raw = pick_french_kiosque(count=6, max_per_region=3)
    edition_stories.extend(french_raw)

    # Optional og:image + excerpt enrichment for cards lacking photos or with short summaries (cap at 24)
    if og_fetcher is not None:
        visible_pool = (
            ([lead_raw] if lead_raw else [])
            + sub_leads_raw
            + wire_raw
            + analysis_raw
            + desks_raw.get("china", [])
            + desks_raw.get("asia", [])
            + desks_raw.get("europe", [])
            + desks_raw.get("americas", [])
            + desks_raw.get("business_tech", [])
            + desks_raw.get("culture", [])
            + french_raw
        )
        need_enrich = [
            s
            for s in visible_pool
            if s
            and (
                not s.get("image_url")
                or len(s.get("summary") or "") < (360 if lead_raw and s["id"] == lead_raw["id"] else 240)
            )
        ]
        # Prioritize no-photo cards first, then shortest summaries
        need_enrich.sort(key=lambda s: (0 if not s.get("image_url") else 1, len(s.get("summary") or "")))
        need_enrich = need_enrich[:24]

        def _enrich_one(story: dict[str, Any]) -> None:
            try:
                res = og_fetcher(story["url"])
                if isinstance(res, tuple) and len(res) == 3:
                    found_img, excerpt, paras = res
                elif isinstance(res, tuple) and len(res) == 2:
                    found_img, excerpt = res
                    paras = []
                else:
                    found_img, excerpt, paras = res, "", []
                if found_img and not story.get("image_url"):
                    norm = normalize_image_url(found_img)
                    if norm:
                        story["image_url"] = norm
                if excerpt and len(excerpt) > len(story.get("summary") or "") + 40:
                    story["summary"] = excerpt
                if isinstance(paras, list) and paras:
                    story["paragraphs"] = [str(p).strip() for p in paras if str(p).strip()][:4]
            except Exception:
                return

        if need_enrich:
            with ThreadPoolExecutor(max_workers=8) as ex:
                list(ex.map(_enrich_one, need_enrich))

    # Collect all stories to translate concurrently
    selected_stories: list[dict[str, Any]] = []
    if lead_raw:
        selected_stories.append(lead_raw)
    selected_stories.extend(sub_leads_raw)
    selected_stories.extend(wire_raw)
    selected_stories.extend(analysis_raw)
    for dlist in desks_raw.values():
        selected_stories.extend(dlist)
    selected_stories.extend(french_raw)

    # Gather lead perspective siblings (clustered first, then diverse same-section fallbacks)
    lead_perspectives_raw: list[dict[str, Any]] = []
    if lead_raw:
        seen_p_outlets = {lead_raw.get("source", "")}
        for sib in clusters.get(lead_raw["id"], []):
            if sib.get("source") not in seen_p_outlets:
                lead_perspectives_raw.append(sib)
                seen_p_outlets.add(sib.get("source", ""))
        if len(lead_perspectives_raw) < 3:
            for s in deduped:
                if len(lead_perspectives_raw) >= 4:
                    break
                if s.get("section") == lead_raw.get("section") and s.get("source") not in seen_p_outlets:
                    lead_perspectives_raw.append(s)
                    seen_p_outlets.add(s.get("source", ""))
        lead_perspectives_raw = lead_perspectives_raw[:4]

    to_translate: list[tuple[str, str]] = []
    seen_pairs: set[tuple[str, str]] = set()
    for s in selected_stories:
        lang = s.get("lang", "en")
        if lang == "zh":
            continue
        for field in ("title", "summary"):
            val = str(s.get(field) or "").strip()
            if val and (lang, val) not in cache and (lang, val) not in seen_pairs:
                seen_pairs.add((lang, val))
                to_translate.append((lang, val))
    for p in lead_perspectives_raw:
        lang = p.get("lang", "en")
        val = str(p.get("title") or "").strip()
        if lang != "zh" and val and (lang, val) not in cache and (lang, val) not in seen_pairs:
            seen_pairs.add((lang, val))
            to_translate.append((lang, val))

    if to_translate:
        with ThreadPoolExecutor(max_workers=4) as ex:
            futs = {ex.submit(t_fn, txt, lang): (lang, txt) for lang, txt in to_translate}
            for fut in as_completed(futs):
                try:
                    fut.result()
                except Exception:
                    pass

    def fmt(s: dict[str, Any], kicker: str = "", keep_photo: bool = True) -> dict[str, Any]:
        lang = s.get("lang", "en")
        if lang == "zh":
            t_zh = normalize_zh_text(s["title"])
            s_zh = normalize_zh_text(s.get("summary", ""))
        else:
            t_zh = polish_zh_translation(s["title"], t_fn(s["title"], lang), lang)
            s_zh = polish_zh_translation(s.get("summary", ""), t_fn(s.get("summary", ""), lang), lang)
        card = _format_story(s, kicker=kicker, keep_photo=keep_photo, title_zh=t_zh, summary_zh=s_zh)
        paras = s.get("paragraphs") or []
        if paras:
            card["paragraphs"] = paras[:4]
            if lang == "zh":
                card["paragraphs_zh"] = [normalize_zh_text(p) for p in paras[:4]]
            else:
                joined = "\n\n".join(paras[:4])
                tx_joined = polish_zh_translation(joined, t_fn(joined, lang), lang)
                split_zh = [p.strip() for p in re.split(r"\n{2,}", tx_joined) if p.strip()]
                if len(split_zh) == len(paras[:4]):
                    card["paragraphs_zh"] = split_zh
                elif split_zh:
                    card["paragraphs_zh"] = split_zh
        return card

    lead_out = None
    if lead_raw:
        lead_out = fmt(lead_raw, kicker=_DESK_NAMES.get(lead_raw["section"], "WORLD · LEAD"), keep_photo=True)
        lead_out["perspectives"] = [
            {
                "source": p.get("source", ""),
                "region": p.get("region", "GLOBAL"),
                "angle_zh": p["title"] if p.get("lang") == "zh" else t_fn(p["title"], p.get("lang", "en")),
                "url": p["url"],
            }
            for p in lead_perspectives_raw
        ]

    sub_leads_out = [fmt(s, kicker=_DESK_NAMES.get(s["section"], "DISPATCH"), keep_photo=True) for s in sub_leads_raw]
    wire_out = [fmt(s, keep_photo=True) for s in wire_raw]
    analysis_out = [fmt(s, kicker="ANALYSIS · ESSAY", keep_photo=True) for s in analysis_raw]
    desks_out = {
        dk: [fmt(s, keep_photo=True) for s in dlist]
        for dk, dlist in desks_raw.items()
    }
    french_out = []
    for s in french_raw:
        card = fmt(s, kicker=f"FR · {s.get('source', '')}", keep_photo=True)
        card["vocab"] = extract_french_vocab(s.get("title", ""), s.get("summary", ""), t_fn, max_items=3)
        french_out.append(card)

    # Auto-composed 3-minute bilingual briefing
    briefing: list[dict[str, str]] = []
    if lead_out:
        briefing.append(
            {
                "tag": "GLOBAL · 国际头条",
                "en": lead_out["title"],
                "zh": lead_out["title_zh"],
            }
        )
    ca_or_fr = next((x for x in sub_leads_out if x.get("region") == "CA"), None) or (french_out[0] if french_out else None)
    if ca_or_fr:
        briefing.append(
            {
                "tag": "CANADA & FR · 加拿大与法语区",
                "en": ca_or_fr["title"],
                "zh": ca_or_fr["title_zh"],
            }
        )
    bt_list = desks_out.get("business_tech") or []
    bt_first = bt_list[0] if bt_list else None
    if bt_first:
        briefing.append(
            {
                "tag": "BUSINESS & TECH · 财经与科技",
                "en": bt_first["title"],
                "zh": bt_first["title_zh"],
            }
        )

    slot = "morning" if now.hour < 15 else "evening"
    slot_zh = "早报" if slot == "morning" else "晚报"
    slot_en = "Morning Edition" if slot == "morning" else "Evening Edition"
    prev_real = [e for e in (prev_editions or []) if isinstance(e, dict) and e.get("id")]
    edition_id = f"{now.strftime('%Y-%m-%d')}-{slot}"
    existing_same = any(e.get("id") == edition_id for e in prev_real)
    issue_num = len(prev_real) if existing_same else len(prev_real) + 1
    distinct_outlets = outlet_count if outlet_count is not None else len({s.get("source") for s in deduped if s.get("source")})

    return {
        "id": edition_id,
        "label": f"{now.strftime('%Y-%m-%d')} {slot_zh} · {slot_en}",
        "vol": f"VOL. I · NO. {issue_num:03d}",
        "date_en": now.strftime("%A, %B %d, %Y").upper(),
        "date_zh": f"{now.year}年{now.month}月{now.day}日 {_WEEKDAY_ZH[now.weekday()]} · {slot_zh}",
        "edition_time": now.strftime("%H:%M CST"),
        "outlet_count": distinct_outlets,
        "briefing": briefing,
        "lead": lead_out,
        "sub_leads": sub_leads_out,
        "world_wire": wire_out,
        "analysis": analysis_out,
        "desks": desks_out,
        "french_kiosque": french_out,
    }


def merge_editions(
    new_edition: dict[str, Any],
    existing_data: dict[str, Any] | None,
    now: datetime,
    max_editions: int = 14,
    french_listening: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    prev_list: list[dict[str, Any]] = []
    prev_listening: list[dict[str, Any]] = []
    if isinstance(existing_data, dict):
        raw_fl = existing_data.get("french_listening")
        if isinstance(raw_fl, list):
            prev_listening = [x for x in raw_fl if isinstance(x, dict) and x.get("audio_url")]
        if not existing_data.get("is_sample"):
            raw_prev = existing_data.get("editions")
            if isinstance(raw_prev, list):
                prev_list = [e for e in raw_prev if isinstance(e, dict) and e.get("id") != new_edition.get("id")]
    merged = [new_edition] + prev_list
    resolved_listening = (
        [x for x in french_listening if isinstance(x, dict) and x.get("audio_url")]
        if french_listening
        else prev_listening
    )
    return {
        "is_sample": False,
        "generated_at": now.isoformat(timespec="seconds"),
        "editions": merged[: max(1, int(max_editions))],
        "french_listening": resolved_listening,
    }


FRENCH_LISTENING_FEEDS: list[dict[str, Any]] = [
    {
        "id": "rfi-jff",
        "name": "RFI · Journal en français facile",
        "region": "FR",
        "level": "慢速 A2–B2 · 10 分钟",
        "url": "https://apis.fle.rfi.fr/products/get_product/fle_getpodcast_by_nid_author_rfi?token_application=applepodcast_fle&program.entrepriseId=WBMZ39-FLE-FR-20220627",
        "max_items": 5,
    },
    {
        "id": "rc-radiojournal",
        "name": "Radio-Canada · Le Radiojournal",
        "region": "CA",
        "level": "魁北克原声 · 8–10 分钟",
        "url": "https://feeds.feedburner.com/LeRadiojournal",
        "max_items": 3,
    },
]


def _normalize_duration_label(raw_dur: str) -> str:
    txt = str(raw_dur or "").strip()
    if not txt:
        return ""
    if txt.isdigit():
        total_sec = int(txt)
        h, rem = divmod(total_sec, 3600)
        m, s = divmod(rem, 60)
        return f"{h}:{m:02d}:{s:02d}" if h > 0 else f"{m:02d}:{s:02d}"
    parts = [p.strip() for p in txt.split(":")]
    if len(parts) == 3 and all(p.isdigit() for p in parts):
        h, m, s = (int(parts[0]), int(parts[1]), int(parts[2]))
        return f"{h}:{m:02d}:{s:02d}" if h > 0 else f"{m:02d}:{s:02d}"
    if len(parts) == 2 and all(p.isdigit() for p in parts):
        return f"{int(parts[0]):02d}:{int(parts[1]):02d}"
    return txt


def _clean_listening_summary(raw_html: str) -> str:
    text = html.unescape(str(raw_html or ""))
    text = re.sub(r"Retrouvez votre épisode avec la transcription[\s\S]*$", "", text, flags=re.IGNORECASE)
    text = _TAG_RE.sub(" ", text)
    text = _WS_RE.sub(" ", text).strip()
    return text[:280]


def parse_french_listening_xml(
    xml_text: str,
    feed_cfg: dict[str, Any],
    now: datetime | None = None,
    translate_fn: Callable[[str, str], str] | None = None,
) -> list[dict[str, Any]]:
    """Parse an RSS podcast XML feed into structured French listening items."""
    ref_now = now or now_cst()
    if not xml_text or not xml_text.strip():
        return []
    try:
        root = ET.fromstring(xml_text)
    except ET.ParseError:
        return []

    max_items = int(feed_cfg.get("max_items", 5))
    feed_id = str(feed_cfg.get("id") or "fr-listen")
    out: list[dict[str, Any]] = []

    for it in root.findall(".//item"):
        if len(out) >= max_items:
            break
        enc = it.find("enclosure")
        audio_url = (enc.attrib.get("url") or "").strip() if enc is not None else ""
        if not re.match(r"^https?://", audio_url, re.IGNORECASE):
            continue

        title = _WS_RE.sub(" ", html.unescape(it.findtext("title") or "")).strip()
        if not title:
            continue
        page_url = (it.findtext("link") or "").strip()
        if not re.match(r"^https?://", page_url, re.IGNORECASE):
            page_url = ""
        pub_raw = (it.findtext("pubDate") or "").strip()
        pub_dt = ref_now
        if pub_raw:
            try:
                parsed_dt = email.utils.parsedate_to_datetime(pub_raw)
                if parsed_dt.tzinfo is None:
                    parsed_dt = parsed_dt.replace(tzinfo=timezone.utc)
                pub_dt = parsed_dt.astimezone(CST)
            except Exception:
                pub_dt = ref_now
        pub_ts = pub_dt.timestamp()
        age_sec = max(0, int(ref_now.timestamp() - pub_ts))
        if age_sec < 3600:
            pub_label = f"{max(1, age_sec // 60)}m ago"
        elif age_sec < 86400:
            pub_label = f"{age_sec // 3600}h ago"
        else:
            pub_label = f"{age_sec // 86400}d ago"

        raw_dur = ""
        for child in it:
            if child.tag.endswith("duration"):
                raw_dur = (child.text or "").strip()
                break
        duration = _normalize_duration_label(raw_dur)
        summary = _clean_listening_summary(it.findtext("description") or "")

        item_id = hashlib.sha1(f"{feed_id}:{audio_url}".encode("utf-8")).hexdigest()[:12]
        title_zh = title
        vocab: list[dict[str, str]] = []
        if translate_fn is not None:
            try:
                tx = translate_fn(title, "fr")
                if tx:
                    title_zh = tx
            except Exception:
                title_zh = title
            try:
                vocab = extract_french_vocab(title, summary, translate_fn, max_items=3)
            except Exception:
                vocab = []

        out.append({
            "id": item_id,
            "feed_id": feed_id,
            "show": str(feed_cfg.get("name") or feed_id),
            "region": str(feed_cfg.get("region") or "FR"),
            "level": str(feed_cfg.get("level") or ""),
            "title": title,
            "title_zh": title_zh,
            "summary": summary,
            "published_at": pub_dt.isoformat(timespec="seconds"),
            "published_ts": pub_ts,
            "published_label": pub_label,
            "duration": duration,
            "audio_url": audio_url,
            "page_url": page_url,
            "vocab": vocab,
        })
    return out


def _parse_duration_to_seconds(raw_dur: str, default: float = 600.0) -> float:
    txt = str(raw_dur or "").strip()
    if not txt:
        return default
    if txt.isdigit():
        return max(10.0, float(int(txt)))
    parts = [p.strip() for p in txt.split(":")]
    if len(parts) == 3 and all(p.isdigit() for p in parts):
        return max(10.0, float(int(parts[0]) * 3600 + int(parts[1]) * 60 + int(parts[2])))
    if len(parts) == 2 and all(p.isdigit() for p in parts):
        return max(10.0, float(int(parts[0]) * 60 + int(parts[1])))
    return default


TRANSCRIPT_CHUNK_VERSION = 3


def split_french_beginner_clauses(
    text: str,
    max_chars: int = 92,
    min_chars: int = 24,
) -> list[str]:
    """Split long French sentences into natural short breath-group clauses."""
    raw = _WS_RE.sub(" ", str(text or "")).strip()
    if not raw:
        return []
    raw_sents = [s.strip() for s in re.split(r"(?<=[.!?…])\s+", raw) if s.strip()]
    sents: list[str] = []
    for s in raw_sents:
        if not re.search(r"[A-Za-zÀ-ÖØ-öø-ÿ0-9]", s):
            if sents:
                sents[-1] = f"{sents[-1]} {s}"
            continue
        m_lead_q = re.match(r"^([»”\"\)]+)\s+(.+)$", s)
        if m_lead_q and sents:
            sents[-1] = f"{sents[-1]} {m_lead_q.group(1)}"
            s = m_lead_q.group(2).strip()
        sents.append(s)
    out: list[str] = []

    def split_long_unpunctuated(clause: str) -> list[str]:
        if len(clause) <= max_chars + 25:
            return [clause]
        parts = [
            p.strip()
            for p in re.split(
                r"\s+(?=(?:et|mais|ou|car|qui|que|qu'|où|pour|dans|avec|selon|après|avant|pendant|malgré|parce|alors|tandis)\b)",
                clause,
                flags=re.IGNORECASE,
            )
            if p.strip()
        ]
        if len(parts) < 2:
            return [clause]
        mid = len(clause) / 2.0
        best_idx = 1
        acc = len(parts[0])
        best_diff = abs(acc - mid)
        for idx in range(1, len(parts)):
            if abs(acc - mid) <= best_diff:
                best_diff = abs(acc - mid)
                best_idx = idx
            acc += 1 + len(parts[idx])
        left = " ".join(parts[:best_idx]).strip()
        right = " ".join(parts[best_idx:]).strip()
        if len(left) < min_chars or len(right) < min_chars:
            return [clause]
        return [left, right]

    for sent in sents:
        if len(sent) <= max_chars:
            out.append(sent)
            continue
        subs = [p.strip() for p in re.split(r"(?<=[,;:])\s+|\s+(?=[—–]\s)", sent) if p.strip()]
        packed: list[str] = []
        buf = ""
        for sub in subs:
            if not buf:
                buf = sub
            elif len(buf) + 1 + len(sub) <= max_chars:
                buf = f"{buf} {sub}"
            else:
                packed.append(buf)
                buf = sub
        if buf:
            packed.append(buf)

        # Avoid dangling tiny trailing fragments (< min_chars)
        merged: list[str] = []
        for chunk in packed:
            if merged and len(chunk) < min_chars and len(merged[-1]) + 1 + len(chunk) <= max_chars + 32:
                merged[-1] = f"{merged[-1]} {chunk}"
            elif merged and len(merged[-1]) < min_chars and len(merged[-1]) + 1 + len(chunk) <= max_chars + 32:
                merged[-1] = f"{merged[-1]} {chunk}"
            else:
                merged.append(chunk)

        for chunk in merged:
            out.extend(split_long_unpunctuated(chunk))
    return out


def extract_rfi_transcript_paragraphs(html_text: str) -> list[str]:
    """Extract verbatim French transcript from RFI's public page as beginner-friendly short clauses."""
    if not html_text:
        return []
    m = re.search(
        r'<div[^>]+class=["\'][^"\']*m-transcription__content[^"\']*["\'][^>]*>([\s\S]*?)</div>\s*</div>\s*</div>',
        html_text,
        re.IGNORECASE,
    )
    chunk = m.group(1) if m else ""
    if not chunk:
        m2 = re.search(
            r'data-box-expand-content[^>]*>([\s\S]*?)</div>',
            html_text,
            re.IGNORECASE,
        )
        chunk = m2.group(1) if m2 else ""
    if not chunk:
        return []

    raw_ps = re.findall(r"<p[^>]*>([\s\S]*?)</p>", chunk, re.IGNORECASE)
    cleaned: list[str] = []
    for p in raw_ps:
        txt = html.unescape(_TAG_RE.sub(" ", p))
        txt = _WS_RE.sub(" ", txt).strip()
        if not txt:
            continue
        if txt.startswith("[Cette transcription") or (txt.startswith("[") and txt.endswith("]")):
            continue
        cleaned.extend(split_french_beginner_clauses(txt))
    return cleaned


def build_synced_transcript_cues(
    paragraphs: list[str],
    duration_sec: float = 600.0,
) -> list[dict[str, Any]]:
    """Build monotonically increasing character-weighted timeline cues."""
    clean = [str(p or "").strip() for p in paragraphs if str(p or "").strip()]
    if not clean:
        return []
    start_floor = 3.0
    end_ceil = max(start_floor + 12.0, float(duration_sec) - 4.0)
    span = end_ceil - start_floor
    weights = [max(10, len(p)) for p in clean]
    total_w = float(sum(weights))
    cues: list[dict[str, Any]] = []
    cursor = start_floor
    for p, w in zip(clean, weights):
        seg_dur = span * (w / total_w)
        c_end = min(end_ceil, cursor + seg_dur)
        cues.append({
            "start": round(cursor, 1),
            "end": round(c_end, 1),
            "fr": p,
        })
        cursor = c_end
    if cues:
        cues[-1]["end"] = round(end_ceil, 1)
    return cues


def translate_transcript_cues(
    cues: list[dict[str, Any]],
    translate_fn: Callable[[str, str], str],
) -> list[dict[str, Any]]:
    """Translate transcript cues in compact batches, falling back per-cue if needed."""
    if not cues:
        return []
    sep = "\n§§§\n"
    sep_re = re.compile(r"\s*§§§\s*")
    batches: list[list[int]] = []
    cur_batch: list[int] = []
    cur_len = 0
    for idx, cue in enumerate(cues):
        seg_len = len(cue.get("fr", ""))
        if cur_batch and (len(cur_batch) >= 6 or cur_len + seg_len + len(sep) > 1400):
            batches.append(cur_batch)
            cur_batch = []
            cur_len = 0
        cur_batch.append(idx)
        cur_len += seg_len + len(sep)
    if cur_batch:
        batches.append(cur_batch)

    out = [dict(c) for c in cues]
    for batch in batches:
        joined = sep.join(out[i]["fr"] for i in batch)
        try:
            translated = translate_fn(joined, "fr")
        except Exception:
            translated = ""
        parts = [p.strip() for p in sep_re.split(translated)] if translated else []
        if len(parts) == len(batch) and all(parts):
            for i, zh in zip(batch, parts):
                out[i]["zh"] = polish_fr_transcript_zh(out[i]["fr"], zh)
        else:
            for i in batch:
                try:
                    zh = translate_fn(out[i]["fr"], "fr")
                except Exception:
                    zh = ""
                cleaned = zh.strip() if zh and zh.strip() != out[i]["fr"] else ""
                out[i]["zh"] = polish_fr_transcript_zh(out[i]["fr"], cleaned)
    return out


_WHISPER_MODEL: Any = None


def polish_fr_transcript_zh(fr: str, zh: str) -> str:
    """Fix frequent machine-translation mistakes in French news transcripts."""
    if not zh:
        return ""
    fl = (fr or "").lower()
    out = zh
    if "rfi" in fl:
        out = out.replace("射频干扰", "RFI（法国国际广播电台）")
    if "journal en français facile" in fl:
        out = re.sub(r"(?:简单法语|简易法语)的?《?华尔街日报》?", "《简易法语新闻》", out)
    if "opération" in fl and not any(
        w in fl for w in ("hôpital", "chirurg", "médecin", "patient", "clinique")
    ):
        out = out.replace("手术", "行动")
    return out


def extract_rfi_direct_audio(html_text: str) -> tuple[str, float]:
    """Extract ad-free Akamai MP3 URL and exact duration from RFI's episode page."""
    if not html_text:
        return "", 0.0
    m = re.search(
        r'"sources"\s*:\s*\[\s*\{[^}]*?"url"\s*:\s*"(https?:\\?/\\?/aod-fle\.akamaized\.net[^"]+\.mp3)"[^}]*?"duration"\s*:\s*([0-9]+(?:\.[0-9]+)?)',
        html_text,
        re.IGNORECASE,
    )
    if not m:
        m = re.search(
            r'(https?:\\?/\\?/aod-fle\.akamaized\.net\\?/rfi\\?/francais\\?/audio\\?/jff\\?/[^"\'\s<>]+\.mp3)',
            html_text,
            re.IGNORECASE,
        )
        if not m:
            return "", 0.0
        return m.group(1).replace(r"\/", "/"), 0.0
    return m.group(1).replace(r"\/", "/"), float(m.group(2))


def _normalize_fr_word(word: str) -> str:
    w = unicodedata.normalize("NFKD", str(word or "").lower())
    w = "".join(ch for ch in w if not unicodedata.combining(ch))
    return re.sub(r"[^a-z0-9]", "", w)


def align_paragraphs_to_word_timestamps(
    paragraphs: list[str],
    whisper_words: list[tuple[str, float, float]],
    duration_sec: float = 600.0,
) -> list[dict[str, Any]]:
    """Anchor verbatim French paragraphs to real Whisper word timestamps."""
    import difflib

    clean_paras = [str(p or "").strip() for p in paragraphs if str(p or "").strip()]
    if not clean_paras:
        return []
    if not whisper_words:
        return build_synced_transcript_cues(clean_paras, duration_sec)

    ref_words: list[str] = []
    para_spans: list[tuple[int, int]] = []
    for p in clean_paras:
        start_idx = len(ref_words)
        for tok in re.split(r"[\s'’\"«».,!?;:()\-–—]+", p):
            nw = _normalize_fr_word(tok)
            if nw:
                ref_words.append(nw)
        para_spans.append((start_idx, len(ref_words)))

    hyp_words: list[str] = []
    hyp_times: list[tuple[float, float]] = []
    for w, st, en in whisper_words:
        nw = _normalize_fr_word(w)
        if nw:
            hyp_words.append(nw)
            hyp_times.append((float(st), float(en)))

    if not ref_words or not hyp_words:
        return build_synced_transcript_cues(clean_paras, duration_sec)

    matcher = difflib.SequenceMatcher(None, ref_words, hyp_words, autojunk=False)
    anchors: list[tuple[float, float] | None] = [None] * len(ref_words)
    matched_count = 0
    for block in matcher.get_matching_blocks():
        for offset in range(block.size):
            anchors[block.a + offset] = hyp_times[block.b + offset]
            matched_count += 1

    if matched_count / max(1, len(ref_words)) < 0.15:
        return build_synced_transcript_cues(clean_paras, duration_sec)

    # Linearly interpolate unmatched words between nearest matched anchors
    dur_cap = max(10.0, float(duration_sec))
    known_indices = [i for i, a in enumerate(anchors) if a is not None]
    filled: list[tuple[float, float]] = [(0.0, 0.0)] * len(ref_words)
    for i in range(len(ref_words)):
        if anchors[i] is not None:
            filled[i] = anchors[i]  # type: ignore[assignment]
            continue
        left = next((k for k in reversed(known_indices) if k < i), None)
        right = next((k for k in known_indices if k > i), None)
        if left is not None and right is not None:
            ratio = (i - left) / float(right - left)
            ls, le = anchors[left]  # type: ignore[misc]
            rs, re_ = anchors[right]  # type: ignore[misc]
            t = ls + ratio * (rs - ls)
            filled[i] = (t, min(dur_cap, t + 0.25))
        elif left is not None:
            _, le = anchors[left]  # type: ignore[misc]
            filled[i] = (min(dur_cap, le), min(dur_cap, le + 0.25))
        elif right is not None:
            rs, _ = anchors[right]  # type: ignore[misc]
            filled[i] = (max(0.0, rs - 0.25), max(0.0, rs))

    cues: list[dict[str, Any]] = []
    prev_start = 0.0
    for p, (si, ei) in zip(clean_paras, para_spans):
        if ei <= si:
            st, en = prev_start, min(dur_cap, prev_start + 1.0)
        else:
            st = max(0.0, filled[si][0])
            en = max(st + 0.4, min(dur_cap, filled[ei - 1][1]))
        if st < prev_start:
            st = prev_start
            en = max(st + 0.4, en)
        prev_start = st
        cues.append({"start": round(st, 1), "end": round(en, 1), "fr": p})
    return cues


def align_rfi_episode_audio(
    audio_url: str,
    paragraphs: list[str],
    duration_sec: float = 600.0,
) -> tuple[list[dict[str, Any]], bool]:
    """Download RFI MP3 and run faster-whisper tiny to align transcript paragraphs."""
    global _WHISPER_MODEL
    if not audio_url or not paragraphs:
        return build_synced_transcript_cues(paragraphs, duration_sec), False
    import tempfile

    tmp_path = ""
    try:
        from faster_whisper import WhisperModel

        if _WHISPER_MODEL is None:
            _WHISPER_MODEL = WhisperModel("tiny", device="cpu", compute_type="int8")

        with tempfile.NamedTemporaryFile(suffix=".mp3", delete=False) as tf:
            tmp_path = tf.name
        if requests is not None:
            resp = requests.get(
                audio_url,
                headers={"User-Agent": DEFAULT_USER_AGENT},
                timeout=30,
                stream=True,
            )
            resp.raise_for_status()
            with open(tmp_path, "wb") as out_f:
                for chunk in resp.iter_content(chunk_size=65536):
                    if chunk:
                        out_f.write(chunk)
        else:
            req = urllib.request.Request(audio_url, headers={"User-Agent": DEFAULT_USER_AGENT})
            with urllib.request.urlopen(req, timeout=30) as r, open(tmp_path, "wb") as out_f:
                out_f.write(r.read())

        segments, _ = _WHISPER_MODEL.transcribe(
            tmp_path,
            language="fr",
            beam_size=1,
            vad_filter=True,
            word_timestamps=True,
        )
        words: list[tuple[str, float, float]] = []
        for seg in segments:
            for w in (seg.words or []):
                words.append((w.word, float(w.start), float(w.end)))
        cues = align_paragraphs_to_word_timestamps(paragraphs, words, duration_sec)
        return cues, len(words) > 20
    except Exception as exc:
        print(f"[newspaper] RFI_ALIGN fallback: {exc}")
        return build_synced_transcript_cues(paragraphs, duration_sec), False
    finally:
        if tmp_path and os.path.exists(tmp_path):
            try:
                os.unlink(tmp_path)
            except OSError:
                pass


def fetch_french_listening(
    now: datetime,
    translate_cache: dict[tuple[str, str], str] | None = None,
    translate_fetcher: Callable[[str, str], str] | None = None,
    existing_listening: list[dict[str, Any]] | None = None,
) -> list[dict[str, Any]]:
    """Best-effort fetch of daily slow French news audio feeds + aligned RFI transcripts."""
    cache = translate_cache if translate_cache is not None else {}
    prev_by_id = {
        str(x["id"]): x
        for x in (existing_listening or [])
        if isinstance(x, dict) and x.get("id")
    }

    def t_fn(txt: str, lang: str) -> str:
        return translate_to_zh(txt, lang, cache, fetcher=translate_fetcher)

    collected: list[dict[str, Any]] = []
    for cfg in FRENCH_LISTENING_FEEDS:
        try:
            xml_text = fetch_text(cfg["url"], timeout=14)
            eps = parse_french_listening_xml(xml_text, cfg, now=now, translate_fn=t_fn)
            if eps:
                if cfg["id"] == "rfi-jff":
                    for ep in eps:
                        prev_ep = prev_by_id.get(ep["id"])
                        if (
                            prev_ep
                            and prev_ep.get("transcript_aligned") is True
                            and prev_ep.get("transcript_chunk_v") == TRANSCRIPT_CHUNK_VERSION
                            and "akamaized.net" in str(prev_ep.get("audio_url") or "")
                            and isinstance(prev_ep.get("transcript"), list)
                            and prev_ep["transcript"]
                        ):
                            ep["audio_url"] = prev_ep["audio_url"]
                            ep["duration"] = prev_ep.get("duration") or ep.get("duration")
                            ep["transcript"] = prev_ep["transcript"]
                            ep["transcript_aligned"] = True
                            ep["transcript_chunk_v"] = TRANSCRIPT_CHUNK_VERSION
                            if isinstance(prev_ep.get("vocab"), list) and prev_ep["vocab"]:
                                ep["vocab"] = prev_ep["vocab"]
                            continue
                        if not ep.get("page_url"):
                            continue
                        try:
                            page_html = fetch_text(ep["page_url"], timeout=12, max_bytes=524288)
                            direct_url, direct_dur = extract_rfi_direct_audio(page_html)
                            dur_sec = _parse_duration_to_seconds(ep.get("duration", ""), 600.0)
                            if direct_url:
                                ep["audio_url"] = direct_url
                            if direct_dur > 10.0:
                                dur_sec = direct_dur
                                ep["duration"] = _normalize_duration_label(str(int(round(direct_dur))))
                            paras = extract_rfi_transcript_paragraphs(page_html)
                            if paras:
                                cues, aligned = align_rfi_episode_audio(ep["audio_url"], paras, dur_sec)
                                prev_zh_map = {
                                    str(c.get("fr", "")): str(c.get("zh", ""))
                                    for c in (prev_ep.get("transcript") or [])
                                    if isinstance(c, dict) and c.get("fr") and c.get("zh")
                                } if prev_ep else {}
                                if prev_zh_map and all(c["fr"] in prev_zh_map for c in cues):
                                    for c in cues:
                                        c["zh"] = polish_fr_transcript_zh(c["fr"], prev_zh_map[c["fr"]])
                                    translated_cues = cues
                                else:
                                    translated_cues = translate_transcript_cues(cues, t_fn)
                                enriched_cues, ep_vocab = enrich_transcript_cues_with_vocab(translated_cues, t_fn)
                                ep["transcript"] = enriched_cues
                                if ep_vocab:
                                    ep["vocab"] = ep_vocab
                                ep["transcript_aligned"] = aligned
                                ep["transcript_chunk_v"] = TRANSCRIPT_CHUNK_VERSION
                                print(
                                    f"[newspaper] RFI_ALIGN {'OK' if aligned else 'FALLBACK'} "
                                    f"{ep['id']}: {len(ep['transcript'])} cues (direct={'yes' if direct_url else 'no'})"
                                )
                        except Exception as exc:
                            print(f"[newspaper] RFI_TRANSCRIPT FAIL {ep['id']}: {exc}")
                collected.extend(eps)
                print(f"[newspaper] FRENCH_LISTEN OK {cfg['name']}: {len(eps)} episodes")
            else:
                print(f"[newspaper] FRENCH_LISTEN EMPTY {cfg['name']}")
        except Exception as exc:
            print(f"[newspaper] FRENCH_LISTEN FAIL {cfg['name']}: {exc}")

    collected.sort(key=lambda x: float(x.get("published_ts") or 0), reverse=True)
    return collected


def _fetch_source(source: dict[str, Any], now: datetime) -> tuple[str, list[dict[str, Any]]]:
    url = str(source.get("url") or "").strip()
    if not url:
        return source.get("name", ""), []
    xml_text = fetch_text(url, timeout=14)
    return source.get("name", ""), parse_rss_xml(xml_text, source, now=now)


def _fetch_og_for_url(url: str) -> tuple[str, str, list[str]]:
    html_head = fetch_text(url, timeout=6, max_bytes=131072)
    return extract_article_enrichment(html_head, base_url=url)


def _gemini_polish_edition(edition: dict[str, Any]) -> None:
    """Optionally polish lead & briefing headlines with Gemini if GEMINI_API_KEY is configured."""
    api_key = os.environ.get("GEMINI_API_KEY", "").strip()
    if not api_key:
        return
    try:
        items = []
        if edition.get("lead"):
            items.append(("lead", edition["lead"]["title"], edition["lead"]["title_zh"]))
        for idx, b in enumerate(edition.get("briefing") or []):
            items.append((f"brief_{idx}", b.get("en", ""), b.get("zh", "")))
        if not items:
            return
        prompt = (
            "你是资深中文国际新闻编辑。请将下列英文/法文新闻标题润色为简洁地道的简体中文新闻标题，"
            "仅返回 JSON 对象（key 与输入一致，value 为润色后中文标题）：\n"
            + json.dumps({k: {"orig": o, "draft": z} for k, o, z in items}, ensure_ascii=False)
        )
        url = (
            "https://generativelanguage.googleapis.com/v1beta/models/"
            f"gemini-2.5-flash:generateContent?key={urllib.parse.quote(api_key)}"
        )
        payload = json.dumps({
            "contents": [{"parts": [{"text": prompt}]}],
            "generationConfig": {"responseMimeType": "application/json", "temperature": 0.2},
        }).encode("utf-8")
        req = urllib.request.Request(url, data=payload, headers={"Content-Type": "application/json"}, method="POST")
        with urllib.request.urlopen(req, timeout=20) as r:
            body = json.loads(r.read().decode("utf-8"))
        raw = body["candidates"][0]["content"]["parts"][0]["text"]
        polished = json.loads(raw)
        if isinstance(polished, dict):
            if edition.get("lead") and polished.get("lead"):
                edition["lead"]["title_zh"] = normalize_zh_text(str(polished["lead"]).strip())
            for idx, b in enumerate(edition.get("briefing") or []):
                val = polished.get(f"brief_{idx}")
                if val:
                    b["zh"] = normalize_zh_text(str(val).strip())
        print("[newspaper] Gemini editorial polish applied.")
    except Exception as exc:
        print(f"[newspaper] Gemini polish skipped: {exc}")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Build bilingual global newspaper JSON from RSS feeds.")
    parser.add_argument("--config", default=str(DEFAULT_CONFIG_PATH))
    parser.add_argument("--output", default=str(DEFAULT_OUTPUT_PATH))
    parser.add_argument("--max-editions", type=int, default=0)
    args = parser.parse_args(argv)

    cfg_path = Path(args.config)
    out_path = Path(args.output)
    config = json.loads(cfg_path.read_text(encoding="utf-8"))
    sources = config.get("sources") or []
    max_editions = args.max_editions or int(config.get("max_editions", 14))

    existing_data: dict[str, Any] | None = None
    if out_path.is_file():
        try:
            existing_data = json.loads(out_path.read_text(encoding="utf-8"))
        except Exception:
            existing_data = None

    now = now_cst()
    all_items: list[dict[str, Any]] = []
    ok_outlets = 0

    with ThreadPoolExecutor(max_workers=8) as ex:
        futs = {ex.submit(_fetch_source, src, now): src for src in sources}
        for fut in as_completed(futs):
            src = futs[fut]
            try:
                name, fetched = fut.result()
                if fetched:
                    ok_outlets += 1
                    all_items.extend(fetched)
                    print(f"[newspaper] OK {name}: {len(fetched)} items")
                else:
                    print(f"[newspaper] EMPTY {name}")
            except Exception as exc:
                print(f"[newspaper] FAIL {src.get('name', '?')}: {exc}")

    if len(all_items) < 5:
        print(f"[newspaper] Too few items ({len(all_items)}); keeping existing output.")
        return 1

    prev_real = []
    if isinstance(existing_data, dict) and not existing_data.get("is_sample"):
        prev_real = existing_data.get("editions") or []

    cache = seed_translation_cache(existing_data)
    edition = compose_edition(
        all_items,
        now=now,
        prev_editions=prev_real,
        translate_cache=cache,
        og_fetcher=_fetch_og_for_url,
        outlet_count=ok_outlets,
    )
    _gemini_polish_edition(edition)
    french_listening = fetch_french_listening(
        now,
        translate_cache=cache,
        existing_listening=existing_data.get("french_listening") if isinstance(existing_data, dict) else None,
    )
    payload = merge_editions(
        edition,
        existing_data,
        now=now,
        max_editions=max_editions,
        french_listening=french_listening,
    )

    out_path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = out_path.with_suffix(".json.tmp")
    tmp_path.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    os.replace(tmp_path, out_path)
    print(
        f"[newspaper] Published {edition['id']} ({edition['vol']}) "
        f"from {ok_outlets} outlets ({len(all_items)} raw items) -> {out_path}"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
