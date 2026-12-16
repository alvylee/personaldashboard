"""Offline unit tests for scripts.fetch_feeds."""

from __future__ import annotations

import json
import unittest
from datetime import datetime
from pathlib import Path

from scripts.fetch_feeds import (
    CST,
    GIST_PODCAST_CONFIG_FILENAME,
    GIST_PODCAST_DATA_FILENAME,
    _extract_channel_image_from_xml,
    build_feeds_payload,
    clean_shownotes,
    extract_apple_podcast_id,
    format_duration,
    is_xiaoyuzhou_podcast_url,
    normalize_podcast_audio_url,
    parse_github_trending_html,
    parse_rss_or_atom,
    parse_xiaoyuzhou_podcast,
    resolve_apple_podcast_feed_url,
    sync_private_podcasts_to_gist,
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


PODCAST_RSS_SAMPLE = """<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd">
  <channel>
    <title>Tech Podcast</title>
    <itunes:image href="https://cdn.example/show-logo.jpg" />
    <item>
      <title>Episode 42: AI Workflows</title>
      <description>Deep dive into daily automation.</description>
      <pubDate>Fri, 12 Dec 2026 04:00:00 +0000</pubDate>
      <enclosure url="https://cdn.example/ep42.mp3" type="audio/mpeg" length="123456" />
      <itunes:duration>2538</itunes:duration>
    </item>
    <item>
      <title>Episode 43: Custom Cover</title>
      <description>Episode with its own cover artwork.</description>
      <pubDate>Fri, 12 Dec 2026 03:00:00 +0000</pubDate>
      <enclosure url="https://cdn.example/ep43.mp3" type="audio/mpeg" length="123456" />
      <itunes:duration>1800</itunes:duration>
      <itunes:image href="https://cdn.example/ep43-cover.jpg" />
    </item>
  </channel>
</rss>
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

    def test_format_duration_and_podcast_rss_parsing(self) -> None:
        self.assertEqual(format_duration("2538"), "42:18")
        self.assertEqual(format_duration("3930"), "1:05:30")
        self.assertEqual(format_duration("00:28:10"), "28:10")

        items = parse_rss_or_atom(
            PODCAST_RSS_SAMPLE,
            {"id": "pod_1", "name": "硅谷101", "category": "podcast", "tag": "科技"},
            limit=5,
        )
        self.assertEqual(len(items), 2)
        ep1, ep2 = items[0], items[1]
        self.assertEqual(ep1["category"], "podcast")
        self.assertEqual(ep1["audio_url"], "https://cdn.example/ep42.mp3")
        self.assertEqual(ep1["url"], "https://cdn.example/ep42.mp3")
        self.assertEqual(ep1["duration"], "42:18")
        self.assertEqual(ep1["meta_badge"], "🎧 42:18")
        self.assertEqual(ep1["image_url"], "https://cdn.example/show-logo.jpg")
        self.assertEqual(ep2["image_url"], "https://cdn.example/ep43-cover.jpg")

        # Regex fallback handles non-strict XML when XML parser fails
        malformed_xml = '<rss><channel><itunes:image href="https://cdn.example/fallback.png" /><unclosed>'
        self.assertEqual(_extract_channel_image_from_xml(malformed_xml), "https://cdn.example/fallback.png")

    def test_build_payload_includes_podcasts_with_fault_isolation(self) -> None:
        config = {
            "max_items_per_source": 5,
            "rss_feeds": [
                {"id": "rss_1", "name": "RSS 1", "category": "rss", "tag": "效率", "url": "https://rss.test/feed"}
            ],
            "podcasts": [
                {"id": "pod_ok", "name": "Pod OK", "category": "podcast", "tag": "科技", "url": "https://pod.test/ok", "limit": 3},
                {"id": "pod_bad", "name": "Pod Bad", "category": "podcast", "tag": "科技", "url": "https://pod.test/bad", "limit": 3},
            ],
            "aggregators": {},
        }

        def fake_text_fetcher(url: str, **kwargs) -> str:
            if "rss.test" in url:
                return RSS_SAMPLE
            if "pod.test/ok" in url:
                return PODCAST_RSS_SAMPLE
            raise RuntimeError("podcast feed unreachable")

        payload = build_feeds_payload(config, text_fetcher=fake_text_fetcher)
        status_by_id = {s["id"]: s for s in payload["sources_status"]}
        self.assertTrue(status_by_id["rss_1"]["ok"])
        self.assertTrue(status_by_id["pod_ok"]["ok"])
        self.assertFalse(status_by_id["pod_bad"]["ok"])
        self.assertEqual(payload["total_items"], 4)
        pod_items = [i for i in payload["items"] if i["category"] == "podcast"]
        self.assertEqual(len(pod_items), 2)
        self.assertEqual(pod_items[0]["audio_url"], "https://cdn.example/ep42.mp3")
        self.assertEqual(pod_items[0]["image_url"], "https://cdn.example/show-logo.jpg")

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

    def test_parse_xiaoyuzhou_podcast_and_routing(self) -> None:
        xyz_url = "https://www.xiaoyuzhoufm.com/podcast/60de7c003dd577b40d5a40f3"
        self.assertTrue(is_xiaoyuzhou_podcast_url(xyz_url))
        self.assertFalse(is_xiaoyuzhou_podcast_url("https://feeds.fireside.fm/sv101/rss"))

        sample_data = {
            "props": {
                "pageProps": {
                    "podcast": {
                        "title": "声动早咖啡",
                        "image": {"picUrl": "https://image.xyzcdn.net/show.jpeg"},
                        "episodes": [
                            {
                                "eid": "ep_101",
                                "title": "最新早咖啡单集",
                                "description": "<p>测试简介内容</p>",
                                "pubDate": "2026-12-13T23:00:00.000Z",
                                "duration": 1033,
                                "enclosure": {"url": "https://media.xyzcdn.net/ep101.m4a"},
                            },
                            {
                                "eid": "ep_102",
                                "title": "带独立封面的单集",
                                "description": "独立简介",
                                "pubDate": "2026-12-10T23:00:00.000Z",
                                "duration": 977,
                                "enclosure": {"url": "https://media.xyzcdn.net/ep102.m4a"},
                                "image": {"picUrl": "https://image.xyzcdn.net/ep102.jpeg"},
                            },
                        ],
                    }
                }
            }
        }
        html_sample = f'<html><head><script id="__NEXT_DATA__" type="application/json">{json.dumps(sample_data)}</script></head></html>'
        source_meta = {
            "id": "podcast_sheng_espresso",
            "name": "声动早咖啡",
            "category": "podcast",
            "tag": "商业科技",
            "url": xyz_url,
            "limit": 6,
        }
        items = parse_xiaoyuzhou_podcast(html_sample, source_meta, limit=6)
        self.assertEqual(len(items), 2)
        self.assertEqual(items[0]["url"], "https://www.xiaoyuzhoufm.com/episode/ep_101")
        self.assertEqual(items[0]["audio_url"], "https://media.xyzcdn.net/ep101.m4a")
        self.assertEqual(items[0]["duration"], "17:13")
        self.assertEqual(items[0]["meta_badge"], "🎧 17:13")
        self.assertEqual(items[0]["published_at"], "2026-12-14T07:00:00+08:00")
        self.assertEqual(items[0]["image_url"], "https://image.xyzcdn.net/show.jpeg")
        self.assertEqual(items[1]["image_url"], "https://image.xyzcdn.net/ep102.jpeg")

        payload = build_feeds_payload(
            {
                "max_items_per_source": 6,
                "rss_feeds": [],
                "podcasts": [source_meta],
                "aggregators": {},
            },
            text_fetcher=lambda u, **kw: html_sample,
        )
        self.assertTrue(payload["sources_status"][0]["ok"])
        self.assertEqual(payload["total_items"], 2)

    def test_apple_podcast_lookup_and_private_gist_sync(self) -> None:
        import contextlib
        import io

        apple_url = "https://podcasts.apple.com/us/podcast/lex-fridman-podcast/id1434243584"
        self.assertEqual(extract_apple_podcast_id(apple_url), "1434243584")
        self.assertEqual(extract_apple_podcast_id("https://feeds.daopub.com/all.xml"), "")

        resolved = resolve_apple_podcast_feed_url(
            apple_url,
            json_fetcher=lambda u, **kw: {"results": [{"feedUrl": "https://cdn.example/apple.rss"}]},
        )
        self.assertEqual(resolved, "https://cdn.example/apple.rss")

        # Verify Apple Podcasts URL routes inside build_feeds_payload
        apple_payload = build_feeds_payload(
            {
                "max_items_per_source": 6,
                "rss_feeds": [],
                "podcasts": [
                    {
                        "id": "pod_apple",
                        "name": "Apple Test Show",
                        "category": "podcast",
                        "tag": "英文",
                        "url": apple_url,
                        "limit": 5,
                    }
                ],
                "aggregators": {},
            },
            text_fetcher=lambda u, **kw: (
                '<rss version="2.0"><channel><title>A</title><item><title>Ep 1</title>'
                '<enclosure url="https://cdn.example/ep1.mp3" type="audio/mpeg" />'
                "<pubDate>Sun, 14 Dec 2026 01:00:00 +0000</pubDate></item></channel></rss>"
                if u == "https://cdn.example/apple.rss"
                else ""
            ),
            json_fetcher=lambda u, **kw: {"results": [{"feedUrl": "https://cdn.example/apple.rss"}]},
        )
        self.assertEqual(apple_payload["total_items"], 1)
        self.assertEqual(apple_payload["items"][0]["audio_url"], "https://cdn.example/ep1.mp3")

        # Verify Private Gist sync reads private podcast config, writes data, and logs anonymously
        secret_show_name = "MyPrivateShowXYZ"
        secret_url = "https://secret-pod.example/private.xml"
        patched_bodies: list[dict] = []

        class _FakeResp:
            def __init__(self, obj: dict, status: int = 200) -> None:
                self._raw = json.dumps(obj).encode("utf-8")
                self.status = status

            def read(self) -> bytes:
                return self._raw

            def __enter__(self):
                return self

            def __exit__(self, *args) -> None:
                return None

        def fake_opener(req, timeout=15):
            if req.get_method() == "GET":
                return _FakeResp(
                    {
                        "files": {
                            GIST_PODCAST_CONFIG_FILENAME: {
                                "content": json.dumps(
                                    {
                                        "podcasts": [
                                            {
                                                "id": "pod_priv",
                                                "name": secret_show_name,
                                                "category": "podcast",
                                                "tag": "私密",
                                                "url": secret_url,
                                                "limit": 4,
                                            }
                                        ]
                                    }
                                )
                            }
                        }
                    }
                )
            patched_bodies.append(json.loads(req.data.decode("utf-8")))
            return _FakeResp({"ok": True}, status=200)

        rss_secret = (
            '<rss version="2.0"><channel><title>Secret</title><item><title>SecretEpTitle999</title>'
            '<enclosure url="https://cdn.example/priv.mp3" type="audio/mpeg" />'
            "<pubDate>Sun, 14 Dec 2026 02:00:00 +0000</pubDate></item></channel></rss>"
        )
        stdout_buf = io.StringIO()
        with contextlib.redirect_stdout(stdout_buf):
            synced = sync_private_podcasts_to_gist(
                "tok_123",
                "gist_456",
                max_items_per_source=6,
                text_fetcher=lambda u, **kw: rss_secret if u == secret_url else "",
                opener=fake_opener,
            )

        self.assertIsNotNone(synced)
        self.assertTrue(synced["private_mode"])
        self.assertEqual(synced["total_items"], 1)
        self.assertEqual(len(patched_bodies), 1)
        written_content = json.loads(
            patched_bodies[0]["files"][GIST_PODCAST_DATA_FILENAME]["content"]
        )
        self.assertEqual(written_content["items"][0]["source_name"], secret_show_name)
        logs = stdout_buf.getvalue()
        self.assertNotIn(secret_show_name, logs)
        self.assertNotIn(secret_url, logs)
        self.assertNotIn("SecretEpTitle999", logs)

        # Public config/feeds.json must have empty podcasts list
        public_cfg = json.loads(
            (Path(__file__).resolve().parent.parent / "config" / "feeds.json").read_text(encoding="utf-8")
        )
        self.assertEqual(public_cfg.get("podcasts"), [])

    def test_normalize_ximalaya_audio_url(self) -> None:
        wrapped = (
            "https://jt.ximalaya.com//GKwRIW4O9G2RAGzASgUMzR8z.m4a"
            "?channel=rss&album_id=109369793&track_id=1040854165&uid=130911639"
            "&jt=https://podcast.xmcdn.com/storages/015b-audiofreehighqps/7D/12/GKwRIW4O9G2RAGzASgUMzR8z.m4a"
        )
        expected = "https://aod.cos.tx.xmcdn.com/storages/015b-audiofreehighqps/7D/12/GKwRIW4O9G2RAGzASgUMzR8z.m4a"
        self.assertEqual(normalize_podcast_audio_url(wrapped), expected)
        self.assertEqual(
            normalize_podcast_audio_url("https://podcast.xmcdn.com/storages/test.m4a"),
            "https://aod.cos.tx.xmcdn.com/storages/test.m4a",
        )
        self.assertEqual(
            normalize_podcast_audio_url("https://cdn.example/ep1.mp3"),
            "https://cdn.example/ep1.mp3",
        )
        rss_xm = (
            '<rss version="2.0"><channel><title>XM</title><item><title>新闻早报</title>'
            f'<enclosure url="{wrapped.replace("&", "&amp;")}" type="audio/x-m4a" />'
            "<pubDate>Sun, 14 Dec 2026 07:00:00 +0800</pubDate></item></channel></rss>"
        )
        parsed = parse_rss_or_atom(
            rss_xm,
            {"id": "xm_test", "name": "XM", "category": "podcast", "tag": "新闻"},
            limit=3,
        )
        self.assertEqual(parsed[0]["audio_url"], expected)

    def test_clean_shownotes_and_podcast_shownotes_extraction(self) -> None:
        html_notes = (
            "<p>本期导语：聊聊个人工具。</p>"
            "<p>时间轴：<br/>04:20 第一部分<br/>1:12:05 问答环节</p>"
            "<p>相关链接：https://example.com/guide</p>"
        )
        cleaned = clean_shownotes(html_notes)
        self.assertIn("本期导语：聊聊个人工具。", cleaned)
        self.assertIn("04:20 第一部分\n1:12:05 问答环节", cleaned)
        self.assertIn("https://example.com/guide", cleaned)

        rss_with_encoded = (
            '<?xml version="1.0" encoding="UTF-8"?>'
            '<rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/">'
            "<channel><title>Show</title><item>"
            "<title>EP01</title>"
            "<description>Short summary</description>"
            f"<content:encoded><![CDATA[{html_notes}]]></content:encoded>"
            '<enclosure url="https://cdn.example/ep01.mp3" type="audio/mpeg" />'
            "<pubDate>Sun, 14 Dec 2026 07:00:00 +0800</pubDate>"
            "</item></channel></rss>"
        )
        parsed = parse_rss_or_atom(
            rss_with_encoded,
            {"id": "pod1", "name": "Show", "category": "podcast", "tag": "文化"},
            limit=3,
        )
        self.assertIn("shownotes", parsed[0])
        self.assertIn("04:20 第一部分", parsed[0]["shownotes"])
        self.assertIn("1:12:05 问答环节", parsed[0]["shownotes"])


if __name__ == "__main__":
    unittest.main()
