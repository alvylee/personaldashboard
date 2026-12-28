"""Unit tests for scripts/fetch_newspaper.py."""

from __future__ import annotations

import unittest
from datetime import datetime, timedelta, timezone

from scripts import fetch_newspaper as fn

CST = timezone(timedelta(hours=8))


class TestFetchNewspaper(unittest.TestCase):
    def test_is_valid_news_image_filters_logos_and_svgs(self):
        self.assertTrue(fn.is_valid_news_image("https://ichef.bbci.co.uk/news/800/photo.jpg"))
        self.assertFalse(fn.is_valid_news_image(""))
        self.assertFalse(fn.is_valid_news_image("data:image/png;base64,abc"))
        self.assertFalse(fn.is_valid_news_image("https://example.com/site-logo.png"))
        self.assertFalse(fn.is_valid_news_image("https://example.com/icon.svg"))
        self.assertFalse(fn.is_valid_news_image("https://example.com/favicon.ico"))

    def test_extract_image_prefers_largest_media_and_upgrades_bbc(self):
        entry = {
            "media_content": [
                {"url": "https://ichef.bbci.co.uk/ace/standard/240/cpsprodpb/abc.jpg", "width": "240", "type": "image/jpeg"},
                {"url": "https://ichef.bbci.co.uk/news/480/cpsprodpb/xyz.jpg", "width": "480", "type": "image/jpeg"},
            ],
            "media_thumbnail": [
                {"url": "https://example.com/small.jpg", "width": "120"},
            ],
        }
        url, _ = fn.extract_image_from_entry(entry)
        self.assertEqual(url, "https://ichef.bbci.co.uk/news/800/cpsprodpb/xyz.jpg")

    def test_extract_og_image_handles_attribute_orders(self):
        html1 = '<html><head><meta property="og:image" content="/img/lead.jpg"></head></html>'
        self.assertEqual(fn.extract_og_image(html1, "https://news.example.com/story"), "https://news.example.com/img/lead.jpg")

        html2 = "<html><head><meta content='https://cdn.example.com/tw.jpg' name='twitter:image'></head></html>"
        self.assertEqual(fn.extract_og_image(html2), "https://cdn.example.com/tw.jpg")

    def test_parse_rss_xml_extracts_items_and_images(self):
        rss = """<?xml version="1.0" encoding="UTF-8"?>
        <rss version="2.0" xmlns:media="http://search.yahoo.com/mrss/">
          <channel>
            <title>Test Wire</title>
            <item>
              <title>Global summit reaches clean energy accord</title>
              <link>https://news.example.com/a</link>
              <description><![CDATA[<p>Leaders signed a grid pact. Read more</p>]]></description>
              <pubDate>Mon, 28 Dec 2026 08:00:00 +0000</pubDate>
              <media:thumbnail url="https://cdn.example.com/a.jpg" width="640" />
            </item>
          </channel>
        </rss>"""
        src = {"id": "test", "name": "Test Wire", "section": "world", "region": "GLOBAL", "lang": "en", "weight": 9}
        now = datetime(2026, 12, 28, 18, 0, tzinfo=CST)
        items = fn.parse_rss_xml(rss, src, now=now)
        self.assertEqual(len(items), 1)
        self.assertEqual(items[0]["image_url"], "https://cdn.example.com/a.jpg")
        self.assertNotIn("Read more", items[0]["summary"])
        self.assertEqual(items[0]["published_label"], "2h ago")

    def test_cluster_stories_groups_multi_outlet_coverage(self):
        s1 = {"id": "1", "source": "BBC World", "lang": "en", "title": "European leaders approve cross-border clean energy grid blueprint"}
        s2 = {"id": "2", "source": "CBC News", "lang": "en", "title": "Clean energy grid blueprint approved by European leaders today"}
        s3 = {"id": "3", "source": "NPR Culture", "lang": "en", "title": "Winter film festival honors restored silent cinema classics"}
        clusters = fn.cluster_stories([s1, s2, s3])
        self.assertIn("1", clusters)
        self.assertEqual([x["id"] for x in clusters["1"]], ["2"])
        self.assertNotIn("3", clusters)

    def test_extract_french_vocab_matches_glossary_and_fallback(self):
        def fake_tx(word: str, lang: str) -> str:
            return {"ferroviaire": "铁路的", "corridor": "走廊"}.get(word, "")

        vocab = fn.extract_french_vocab(
            "Un accord sur la transition énergétique et le réseau ferroviaire",
            "Le gouvernement soutient ce projet.",
            fake_tx,
            max_items=3,
        )
        self.assertEqual(len(vocab), 3)
        fr_terms = [v["fr"] for v in vocab]
        self.assertIn("transition énergétique", fr_terms)
        self.assertIn("accord", fr_terms)

    def test_translate_to_zh_uses_cache_and_falls_back_cleanly(self):
        calls = 0

        def fake_ok(text: str, lang: str) -> str:
            nonlocal calls
            calls += 1
            return "测试译文"

        cache: dict[tuple[str, str], str] = {}
        self.assertEqual(fn.translate_to_zh("Hello world", "en", cache, fetcher=fake_ok), "测试译文")
        self.assertEqual(fn.translate_to_zh("Hello world", "en", cache, fetcher=fake_ok), "测试译文")
        self.assertEqual(calls, 1)

        def fake_fail(text: str, lang: str) -> str:
            raise RuntimeError("network down")

        self.assertEqual(fn.translate_to_zh("Fallback sentence", "en", cache, fetcher=fake_fail), "Fallback sentence")

    def test_compose_and_merge_editions_replaces_sample_and_caps_archive(self):
        now = datetime(2026, 12, 28, 18, 45, tzinfo=CST)
        raw_items = [
            {
                "id": "w1", "source_id": "bbc-world", "source": "BBC World", "section": "world", "region": "UK",
                "lang": "en", "weight": 10, "title": "Global grid accord finalized in Geneva",
                "summary": "Ministers agreed on winter power sharing.", "url": "https://bbc.example/1",
                "image_url": "https://cdn.example/1.jpg", "image_caption_raw": "",
                "published_at": now.isoformat(timespec="seconds"), "published_ts": now.timestamp(), "published_label": "1h ago",
            },
            {
                "id": "ca1", "source_id": "cbc-top", "source": "CBC News", "section": "americas", "region": "CA",
                "lang": "en", "weight": 10, "title": "Canada expands winter rail funding across Quebec",
                "summary": "Dedicated passenger corridors advance.", "url": "https://cbc.example/1",
                "image_url": "https://cdn.example/ca.jpg", "image_caption_raw": "",
                "published_at": now.isoformat(timespec="seconds"), "published_ts": now.timestamp(), "published_label": "2h ago",
            },
            {
                "id": "fr1", "source_id": "lemonde", "source": "Le Monde", "section": "french", "region": "FR",
                "lang": "fr", "weight": 10, "title": "Un accord pour le logement et la santé",
                "summary": "La réforme vise à améliorer le pouvoir d'achat.", "url": "https://lemonde.example/1",
                "image_url": "https://cdn.example/fr.jpg", "image_caption_raw": "",
                "published_at": now.isoformat(timespec="seconds"), "published_ts": now.timestamp(), "published_label": "2h ago",
            },
        ]
        ed = fn.compose_edition(raw_items, now=now, translate_fetcher=lambda t, l: f"译:{t}")
        self.assertEqual(ed["id"], "2026-12-28-evening")
        self.assertEqual(ed["vol"], "VOL. I · NO. 001")
        self.assertIsNotNone(ed["lead"])
        self.assertEqual(len(ed["french_kiosque"]), 1)
        self.assertTrue(len(ed["french_kiosque"][0]["vocab"]) >= 2)

        sample_existing = {"is_sample": True, "editions": [{"id": "sample-1"}]}
        merged = fn.merge_editions(ed, sample_existing, now=now, max_editions=2)
        self.assertFalse(merged["is_sample"])
        self.assertEqual(len(merged["editions"]), 1)

        ed2 = dict(ed, id="2026-12-29-morning")
        ed3 = dict(ed, id="2026-12-29-evening")
        m2 = fn.merge_editions(ed2, merged, now=now, max_editions=2)
        m3 = fn.merge_editions(ed3, m2, now=now, max_editions=2)
        self.assertEqual([e["id"] for e in m3["editions"]], ["2026-12-29-evening", "2026-12-29-morning"])


if __name__ == "__main__":
    unittest.main()
