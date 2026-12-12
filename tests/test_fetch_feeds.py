"""Offline unit tests for scripts.fetch_feeds."""

from __future__ import annotations

import json
import unittest
from datetime import datetime
from pathlib import Path

from scripts.fetch_feeds import (
    CST,
    build_feeds_payload,
    parse_github_trending_html,
    parse_rss_or_atom,
)

RSS_SAMPLE = """<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
  <channel>
    <title>Test Blog</title>
    <item>
      <title>First &amp; Clean Article</title>
      <link>https://example.com/post-1?utm_source=rss</link>
      <description>&lt;p&gt;Hello &lt;strong&gt;world&lt;/strong&gt; summary.&lt;/p&gt;</description>
      <pubDate>Fri, 12 Dec 2026 02:00:00 +0000</pubDate>
    </item>
    <item>
      <title>Second Article</title>
      <link>https://example.com/post-2</link>
      <description>Plain summary</description>
      <pubDate>Fri, 12 Dec 2026 01:00:00 +0000</pubDate>
    </item>
  </channel>
</rss>
"""

ATOM_SAMPLE = """<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <title>Atom Feed</title>
  <entry>
    <title>Atom Entry One</title>
    <link rel="alternate" href="https://example.org/atom-1" />
    <summary type="html">&lt;div&gt;Atom &lt;em&gt;body&lt;/em&gt;&lt;/div&gt;</summary>
    <updated>2026-12-12T03:30:00Z</updated>
  </entry>
</feed>
"""

GH_TRENDING_HTML = """
<html><body>
  <article class="Box-row">
    <h2 class="h3 lh-condensed"><a href="/astral-sh/uv">astral-sh / uv</a></h2>
    <p class="col-9">An extremely fast Python package installer.</p>
    <span itemprop="programmingLanguage">Rust</span>
    <span class="d-inline-block float-sm-right">412 stars today</span>
  </article>
  <article class="Box-row">
    <h2 class="h3 lh-condensed"><a href="/openai/whisper">openai / whisper</a></h2>
    <p class="col-9">Robust speech recognition.</p>
    <span itemprop="programmingLanguage">Python</span>
    <span class="d-inline-block float-sm-right">198 stars today</span>
  </article>
</body></html>
"""


class TestFetchFeeds(unittest.TestCase):
    def test_parse_rss_2_strips_html_and_normalizes_time(self) -> None:
        items = parse_rss_or_atom(
            RSS_SAMPLE,
            {"id": "sspai", "name": "少数派", "category": "rss", "tag": "效率"},
            limit=10,
        )
        self.assertEqual(len(items), 2)
        self.assertEqual(items[0]["title"], "First & Clean Article")
        self.assertEqual(items[0]["summary"], "Hello world summary.")
        self.assertEqual(items[0]["published_at"], "2026-12-12T10:00:00+08:00")
        self.assertEqual(items[0]["category"], "rss")

    def test_parse_atom_namespaced(self) -> None:
        items = parse_rss_or_atom(
            ATOM_SAMPLE,
            {"id": "ruanyifeng", "name": "阮一峰", "category": "rss", "tag": "技术"},
            limit=10,
        )
        self.assertEqual(len(items), 1)
        self.assertEqual(items[0]["url"], "https://example.org/atom-1")
        self.assertEqual(items[0]["summary"], "Atom body")
        self.assertEqual(items[0]["published_at"], "2026-12-12T11:30:00+08:00")

    def test_parse_github_trending_html(self) -> None:
        ts = datetime(2026, 12, 12, 12, 0, 0, tzinfo=CST)
        items = parse_github_trending_html(GH_TRENDING_HTML, limit=5, fetched_at=ts)
        self.assertEqual(len(items), 2)
        self.assertEqual(items[0]["title"], "astral-sh/uv")
        self.assertEqual(items[0]["url"], "https://github.com/astral-sh/uv")
        self.assertEqual(items[0]["category"], "github")
        self.assertIn("Rust", items[0]["meta_badge"])
        self.assertIn("412 stars today", items[0]["meta_badge"])

    def test_build_payload_fault_isolation_and_dedup(self) -> None:
        config = {
            "max_items_per_source": 5,
            "rss_feeds": [
                {
                    "id": "good_rss",
                    "name": "Good RSS",
                    "category": "rss",
                    "tag": "效率",
                    "url": "https://good.test/rss",
                },
                {
                    "id": "bad_rss",
                    "name": "Bad RSS",
                    "category": "rss",
                    "tag": "故障",
                    "url": "https://bad.test/rss",
                },
                {
                    "id": "dup_rss",
                    "name": "Dup RSS",
                    "category": "rss",
                    "tag": "重复",
                    "url": "https://dup.test/rss",
                },
            ],
            "aggregators": {
                "github_trending": {"enabled": True, "name": "GitHub Trending", "limit": 5},
                "hacker_news": {"enabled": True, "name": "Hacker News", "limit": 2},
                "v2ex_hot": {"enabled": True, "name": "V2EX 热门", "limit": 2},
                "reddit": {"enabled": True, "subreddits": ["programming"], "limit_per_sub": 2},
            },
        }

        def fake_text_fetcher(url: str, **kwargs) -> str:
            if "bad.test" in url:
                raise RuntimeError("network timeout")
            if "good.test" in url or "dup.test" in url:
                return RSS_SAMPLE
            if "github.com/trending" in url:
                return GH_TRENDING_HTML
            if "reddit.com" in url:
                return ATOM_SAMPLE
            raise ValueError(f"Unexpected URL: {url}")

        def fake_json_fetcher(url: str, **kwargs):
            if "topstories.json" in url:
                return [101, 102]
            if "item/101.json" in url:
                return {
                    "id": 101,
                    "title": "HN Story 1",
                    "url": "https://hn.example/1",
                    "score": 250,
                    "descendants": 44,
                    "time": 1765500000,
                }
            if "item/102.json" in url:
                return {
                    "id": 102,
                    "title": "HN Story 2",
                    "url": "https://hn.example/2",
                    "score": 99,
                    "descendants": 12,
                    "time": 1765490000,
                }
            if "v2ex.com" in url:
                return [
                    {
                        "title": "V2EX Topic 1",
                        "url": "https://www.v2ex.com/t/1",
                        "replies": 30,
                        "created": 1765501000,
                        "node": {"title": "分享创造"},
                    }
                ]
            raise ValueError(f"Unexpected JSON URL: {url}")

        payload = build_feeds_payload(
            config,
            text_fetcher=fake_text_fetcher,
            json_fetcher=fake_json_fetcher,
        )

        self.assertFalse(payload["is_seed"])
        status_by_id = {s["id"]: s for s in payload["sources_status"]}
        self.assertTrue(status_by_id["good_rss"]["ok"])
        self.assertFalse(status_by_id["bad_rss"]["ok"])
        self.assertIn("network timeout", status_by_id["bad_rss"]["error"])
        self.assertTrue(status_by_id["github_trending"]["ok"])
        self.assertTrue(status_by_id["hacker_news"]["ok"])
        self.assertTrue(status_by_id["v2ex_hot"]["ok"])
        self.assertTrue(status_by_id["reddit_programming"]["ok"])

        # RSS_SAMPLE had 2 items duplicated in good_rss + dup_rss -> deduplicated to 2
        # Plus 2 GH + 2 HN + 1 V2EX + 1 Reddit = 8 unique items
        self.assertEqual(payload["total_items"], 8)
        urls = [i["url"] for i in payload["items"]]
        self.assertEqual(len(urls), len(set(urls)))

    def test_seed_feeds_json_schema(self) -> None:
        seed_path = Path(__file__).resolve().parent.parent / "docs" / "data" / "feeds.json"
        data = json.loads(seed_path.read_text(encoding="utf-8"))
        for key in ("updated_at", "total_items", "sources_status", "items"):
            self.assertIn(key, data)
        self.assertGreater(len(data["items"]), 0)
        required_item_keys = {
            "id",
            "title",
            "url",
            "summary",
            "source_id",
            "source_name",
            "category",
            "tag",
            "published_at",
            "meta_badge",
            "discussion_url",
        }
        self.assertTrue(required_item_keys.issubset(data["items"][0].keys()))


if __name__ == "__main__":
    unittest.main()
