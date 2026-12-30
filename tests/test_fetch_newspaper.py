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

    def test_front_page_avoids_duplicate_events_and_balances_counts(self):
        now = datetime(2026, 12, 28, 18, 45, tzinfo=CST)
        base_ts = now.timestamp()

        def mk(i, sid, src, sec, reg, title, img=""):
            return {
                "id": f"st-{i}", "source_id": sid, "source": src, "section": sec, "region": reg,
                "lang": "en", "weight": 9, "title": title, "summary": f"Summary {i}",
                "url": f"https://ex.com/{i}", "image_url": img, "image_caption_raw": "",
                "published_at": now.isoformat(timespec="seconds"), "published_ts": base_ts - i * 60,
                "published_label": "1h ago",
            }

        items = [
            mk(1, "nyt-world", "NYT", "world", "US", "Major diplomatic summit reaches maritime treaty accord", "https://img/1.jpg"),
            # Duplicate event from two other outlets — must appear in perspectives, NOT sub_leads/wire
            mk(2, "npr-world", "NPR", "world", "US", "Maritime treaty accord signed at major diplomatic summit", "https://img/2.jpg"),
            mk(3, "cna-world", "CNA", "world", "SG", "Diplomatic summit finalizes maritime treaty accord today", "https://img/3.jpg"),
            # Distinct sub-leads (3)
            mk(4, "cbc-top", "CBC", "americas", "CA", "Canada expands high-frequency winter rail corridor", "https://img/4.jpg"),
            mk(5, "bbc-europe", "BBC Europe", "europe", "EU", "European libraries digitize historical morning newspapers", "https://img/5.jpg"),
            mk(6, "bbc-asia", "BBC Asia", "asia", "APAC", "Regional cities open night museum passes for winter", "https://img/6.jpg"),
            # Distinct wire items (7)
            mk(7, "dw-top", "DW", "world", "DE", "Alpine operators introduce quiet sleeper carriages"),
            mk(8, "aljazeera", "AJ", "world", "ME", "Solar desalination cuts coastal water tariffs"),
            mk(9, "euronews", "Euronews", "europe", "EU", "Repair cafes win municipal right-to-repair grants"),
            mk(10, "cna-asia", "CNA Asia", "asia", "SG", "ASEAN ports adopt paperless customs clearance"),
            mk(11, "cbc-canada", "CBC Canada", "americas", "CA", "Great Lakes towns restore coastal wetland buffers"),
            mk(12, "bbc-world", "BBC World", "world", "UK", "Andean vault doubles drought-hardy potato seeds"),
            mk(13, "france24-en", "France 24", "europe", "FR", "Paris expands electric river barges along Seine"),
            # Distinct analysis items (3)
            mk(14, "aeon", "Aeon", "culture", "GLOBAL", "Finite morning editions calm algorithmic attention fatigue"),
            mk(15, "atlantic", "Atlantic", "culture", "US", "Hand-bound paper notebooks outlast productivity apps"),
            mk(16, "mit-tech", "MIT Tech", "business_tech", "US", "Compact on-device speech models improve offline audio"),
        ]
        ed = fn.compose_edition(items, now=now, translate_fetcher=lambda t, l: f"译:{t}")
        self.assertEqual(len(ed["sub_leads"]), 3)
        self.assertEqual(len(ed["world_wire"]), 6)
        self.assertEqual(len(ed["analysis"]), 2)
        lead_persp_sources = {p["source"] for p in ed["lead"]["perspectives"]}
        self.assertIn("NPR", lead_persp_sources)
        self.assertIn("CNA", lead_persp_sources)
        fp_ids = {ed["lead"]["id"]} | {x["id"] for x in ed["sub_leads"]} | {x["id"] for x in ed["world_wire"]}
        self.assertNotIn("st-2", fp_ids)
        self.assertNotIn("st-3", fp_ids)

    def test_parse_rss_xml_applies_filter_keywords(self):
        rss = """<?xml version="1.0" encoding="UTF-8"?>
        <rss version="2.0"><channel><title>NYT 中文</title>
          <item><title>欧洲议会讨论农业补贴改革</title><link>https://cn.ex/1</link><description>欧盟各国部长在布鲁塞尔开会。</description></item>
          <item><title>中国央行调整中期借贷便利操作</title><link>https://cn.ex/2</link><description>市场关注北京最新货币政策动向。</description></item>
        </channel></rss>"""
        src = {"id": "nyt-zh", "name": "NYT 中文", "section": "china", "region": "US", "lang": "zh", "filter_keywords": ["中国", "北京"]}
        items = fn.parse_rss_xml(rss, src)
        self.assertEqual(len(items), 1)
        self.assertIn("中国央行", items[0]["title"])

    def test_china_desk_balances_regions_and_limits_mainland_dominance(self):
        now = datetime(2026, 12, 28, 19, 0, tzinfo=CST)
        ts = now.timestamp()

        def mk(i, sid, src, reg, title, img="https://img/x.jpg", lang="en"):
            return {
                "id": f"cn-{i}", "source_id": sid, "source": src, "section": "china", "region": reg,
                "lang": lang, "weight": 10, "title": title, "summary": f"Summary {i}",
                "url": f"https://cn-ex.com/{i}", "image_url": img, "image_caption_raw": "",
                "published_at": now.isoformat(timespec="seconds"), "published_ts": ts - i * 60,
                "published_label": "1h ago",
            }

        items = [
            mk(1, "chinanews", "中国新闻网", "CN", "大陆高铁网络年度客运量创新高", lang="zh"),
            mk(2, "sixthtone", "Sixth Tone", "CN", "Shanghai independent bookstores attract young evening readers"),
            mk(3, "other-cn", "内地快讯", "CN", "内地新能源车出口同比持续增长", lang="zh"),
            mk(4, "scmp-china", "SCMP China", "HK", "Hong Kong expands cross-border green finance corridor"),
            mk(5, "bbc-china", "BBC China", "UK", "Analysts weigh Beijing stimulus outlook for manufacturing"),
            mk(6, "nyt-zh", "NYT 中文", "US", "中美企业评估新一轮供应链关税影响", lang="zh"),
            mk(7, "rfi-china", "RFI 中国", "FR", "法中高层就航运与气候议题交换意见", lang="zh"),
            mk(8, "cna-tw-mainland", "中央社 · 两岸", "TW", "两岸直航冬季航班恢复进度受关注", lang="zh"),
        ]
        ed = fn.compose_edition(items, now=now, translate_fetcher=lambda t, l: f"译:{t}")
        china_desk = ed["desks"]["china"]
        self.assertEqual(len(china_desk), 6)
        regions = [x["region"] for x in china_desk]
        self.assertLessEqual(regions.count("CN"), 2)
        self.assertTrue(any(r in {"HK", "UK", "US", "FR", "TW"} for r in regions))
        self.assertGreaterEqual(len(set(regions)), 5)

    def test_extract_article_excerpt_skips_boilerplate_and_joins_paragraphs(self):
        html = """<html><body>
          <nav><p>Home World Opinion Subscribe to newsletter today for unlimited access</p></nav>
          <article>
            <p>Cookie policy: please accept all cookies before continuing to read.</p>
            <p>Transport planners unveiled updated rail blueprints connecting Montreal and Quebec City with dedicated passenger tracks this winter.</p>
            <p>Officials said the project will shorten travel times and expand bilingual service across regional hubs in eastern Canada.</p>
          </article>
          <footer><p>All rights reserved. Contact our editorial team anytime.</p></footer>
        </body></html>"""
        excerpt = fn.extract_article_excerpt(html, max_len=400)
        self.assertIn("Montreal and Quebec City", excerpt)
        self.assertIn("bilingual service", excerpt)
        self.assertNotIn("Cookie policy", excerpt)
        self.assertNotIn("All rights reserved", excerpt)

    def test_french_kiosque_balances_france_and_canada_without_duplicate_events(self):
        now = datetime(2026, 12, 28, 19, 0, tzinfo=CST)
        ts = now.timestamp()

        def mk(i, sid, src, reg, title):
            return {
                "id": f"fr-{i}", "source_id": sid, "source": src, "section": "french", "region": reg,
                "lang": "fr", "weight": 10, "title": title, "summary": f"Résumé complet numéro {i}.",
                "url": f"https://fr-ex.com/{i}", "image_url": "https://img/fr.jpg", "image_caption_raw": "",
                "published_at": now.isoformat(timespec="seconds"), "published_ts": ts - i * 60,
                "published_label": "1h ago",
            }

        items = [
            {
                "id": "w-lead", "source_id": "bbc-world", "source": "BBC World", "section": "world", "region": "UK",
                "lang": "en", "weight": 10, "title": "Global leaders meet for winter energy summit",
                "summary": "Delegates discussed power grid sharing.", "url": "https://bbc.ex/lead",
                "image_url": "https://img/lead.jpg", "image_caption_raw": "",
                "published_at": now.isoformat(timespec="seconds"), "published_ts": ts, "published_label": "1h ago",
            },
            mk(1, "lemonde", "Le Monde", "FR", "Énergie : un nouveau plan éolien en mer pour 2030"),
            mk(2, "lefigaro", "Le Figaro", "FR", "Budget : le gouvernement défend une réforme fiscale"),
            mk(3, "franceinfo", "Franceinfo", "FR", "Transports : les trains de nuit gagnent des voyageurs"),
            mk(4, "radio-canada", "Radio-Canada", "CA", "Québec investit dans les logements abordables cet hiver"),
            mk(5, "lapresse", "La Presse", "CA", "Ottawa annonce un soutien accru aux PME exportatrices"),
            mk(6, "ledevoir", "Le Devoir", "CA", "Culture : les bibliothèques montréalaises battent des records"),
        ]
        ed = fn.compose_edition(items, now=now, translate_fetcher=lambda t, l: f"译:{t}")
        fr = ed["french_kiosque"]
        self.assertEqual(len(fr), 6)
        self.assertEqual([x["region"] for x in fr], ["FR", "CA", "FR", "CA", "FR", "CA"])

    def test_enrichment_fills_short_summary_and_missing_image(self):
        now = datetime(2026, 12, 28, 19, 0, tzinfo=CST)
        raw_items = [
            {
                "id": "e1", "source_id": "euronews", "source": "Euronews", "section": "europe", "region": "EU",
                "lang": "en", "weight": 10, "title": "European cities expand winter night rail network",
                "summary": "Short teaser.", "url": "https://eu.ex/1", "image_url": "", "image_caption_raw": "",
                "published_at": now.isoformat(timespec="seconds"), "published_ts": now.timestamp(),
                "published_label": "1h ago",
            }
        ]
        long_excerpt = (
            "European rail operators announced new low-energy sleeper carriages connecting Zurich, Vienna, "
            "and Milan directly for the upcoming winter travel schedule."
        )
        ed = fn.compose_edition(
            raw_items,
            now=now,
            translate_fetcher=lambda t, l: f"译:{t}",
            og_fetcher=lambda url: ("https://cdn.eu.ex/photo.jpg", long_excerpt),
        )
        self.assertEqual(ed["lead"]["image_url"], "https://cdn.eu.ex/photo.jpg")
        self.assertEqual(ed["lead"]["summary"], long_excerpt)

    def test_edition_wide_dedup_eliminates_cross_section_and_cross_language_duplicates(self):
        now = datetime(2026, 12, 29, 3, 0, tzinfo=CST)
        ts = now.timestamp()

        def mk(i, sid, src, sec, reg, lang, title):
            return {
                "id": f"dd-{i}", "source_id": sid, "source": src, "section": sec, "region": reg,
                "lang": lang, "weight": 10, "title": title, "summary": f"Summary {i}",
                "url": f"https://dd.ex/{i}", "image_url": "https://img/dd.jpg", "image_caption_raw": "",
                "published_at": now.isoformat(timespec="seconds"), "published_ts": ts - i * 60,
                "published_label": "1h ago",
            }

        items = [
            # Cuba strike cluster across EN, ZH, FR (must appear ONLY ONCE as lead)
            mk(1, "nyt-world", "NYT", "world", "US", "en", "Live Updates: Trump Says U.S. Has Launched Military Strike on Cuba"),
            mk(2, "france24-en", "France 24", "europe", "FR", "en", "Havana port strikes: Trump talks of 'freeing Cuba'"),
            mk(3, "bbc-zh", "BBC 中文", "asia", "APAC", "zh", "特朗普稱美軍「精準攻擊」哈瓦那設施 古巴斥違反國際法"),
            mk(4, "radio-canada", "Radio-Canada", "french", "CA", "fr", "Trump annonce une frappe de précision contre Cuba"),
            mk(5, "lefigaro", "Le Figaro", "french", "FR", "fr", "Cuba : la classe politique française condamne les frappes américaines"),
            # Distinct Trump stories (must NOT be falsely merged with Cuba)
            mk(6, "cbc-world", "CBC World", "americas", "CA", "en", "Trump says chips export control bill can become law"),
            mk(7, "scmp-china", "SCMP China", "china", "HK", "en", "In U-turn, Trump won't sign China chip bill"),
            # Meta glasses cluster (must appear ONLY ONCE)
            mk(8, "bbc-europe", "BBC Europe", "europe", "EU", "en", "Sale of Meta smart glasses banned in Netherlands"),
            mk(9, "cbc-business", "CBC Business", "business_tech", "CA", "en", "Dutch court bans sale of Meta glasses in the Netherlands"),
            # Fresh unique stories
            mk(10, "cbc-canada", "CBC Canada", "americas", "CA", "en", "Powerful B.C. storm topples Haida Gwaii Balance Rock"),
            mk(11, "lapresse", "La Presse", "french", "CA", "fr", "Bilan des meurtres 2026 : une année record au Québec"),
            mk(12, "rfi-fr", "RFI", "french", "FR", "fr", "Liban : des explosions retentissent au sud de Beyrouth"),
        ]
        ed = fn.compose_edition(items, now=now, translate_fetcher=lambda t, l: f"译:{t}")
        all_cards = (
            ([ed["lead"]] if ed["lead"] else [])
            + ed["sub_leads"]
            + ed["world_wire"]
            + ed["analysis"]
            + [x for dlist in ed["desks"].values() for x in dlist]
            + ed["french_kiosque"]
        )
        ids = {x["id"] for x in all_cards}
        # Only 1 Cuba story (lead) should appear across the entire edition
        cuba_ids = ids & {"dd-1", "dd-2", "dd-3", "dd-4", "dd-5"}
        self.assertEqual(len(cuba_ids), 1)
        self.assertEqual(ed["lead"]["id"], "dd-1")
        # Only 1 China chip bill story
        self.assertEqual(len(ids & {"dd-6", "dd-7"}), 1)
        # Only 1 Meta glasses story
        self.assertEqual(len(ids & {"dd-8", "dd-9"}), 1)
        # Distinct fresh stories kept
        self.assertIn("dd-10", ids)
        self.assertIn("dd-11", ids)
        self.assertIn("dd-12", ids)

    def test_normalize_zh_and_polish_translation_fixes_mistranslations(self):
        self.assertEqual(fn.normalize_zh_text("Nvidia 晶片醜聞：臺灣與美國"), "Nvidia 芯片丑闻：台湾与美国")
        self.assertEqual(
            fn.polish_zh_translation("EN DIRECT - Cuba : frappes américaines", "直接——古巴：美国的罢工", "fr"),
            "【直播】古巴：美国的打击",
        )
        # Genuine labor strike must NOT be replaced
        self.assertIn(
            "罢工",
            fn.polish_zh_translation("Rail workers union announces 24-hour strike", "铁路工人工会宣布24小时罢工", "en"),
        )

    def test_extract_article_paragraphs_returns_multiple_clean_paragraphs(self):
        html = """<html><body>
          <p>Cookie policy: please accept cookies to continue reading this website.</p>
          <p>First real paragraph about clean power grids linking coastal cities across Europe this winter.</p>
          <p>Second real paragraph describing how battery storage helps stabilize overnight renewable supply.</p>
          <p>Third real paragraph noting lower household heating bills projected by regional regulators.</p>
        </body></html>"""
        paras = fn.extract_article_paragraphs(html, max_paras=3)
        self.assertEqual(len(paras), 3)
        self.assertIn("First real paragraph", paras[0])
        self.assertIn("Third real paragraph", paras[2])

    def test_parse_french_listening_xml_extracts_audio_duration_and_vocab(self):
        rss = """<?xml version="1.0" encoding="UTF-8"?>
        <rss version="2.0" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd">
          <channel>
            <item>
              <title>Climat: un accord historique sur la transition énergétique</title>
              <link>https://francaisfacile.rfi.fr/fr/podcasts/jff/ep1</link>
              <description><![CDATA[<p>Le Journal en français facile du lundi 28 décembre 2026.</p>Retrouvez votre épisode avec la transcription synchronisée...]]></description>
              <pubDate>Mon, 28 Dec 2026 17:00:00 +0100</pubDate>
              <itunes:duration>00:10:00</itunes:duration>
              <enclosure url="https://audio.example.com/jff-1.mp3" type="audio/mpeg" />
            </item>
            <item>
              <title>Radiojournal 12h</title>
              <pubDate>Mon, 28 Dec 2026 12:00:00 -0500</pubDate>
              <itunes:duration>605</itunes:duration>
              <enclosure url="https://audio.example.com/rc-1.mp3" type="audio/mpeg" />
            </item>
            <item>
              <title>Episode without audio</title>
              <description>Should be skipped</description>
            </item>
          </channel>
        </rss>"""
        cfg = {"id": "rfi-jff", "name": "RFI · JFF", "region": "FR", "level": "慢速 10 分钟", "max_items": 5}
        now = datetime(2026, 12, 29, 2, 0, tzinfo=CST)
        eps = fn.parse_french_listening_xml(
            rss,
            cfg,
            now=now,
            translate_fn=lambda txt, lang: "气候协议" if "Climat" in txt else "",
        )
        self.assertEqual(len(eps), 2)
        self.assertEqual(eps[0]["duration"], "10:00")
        self.assertEqual(eps[0]["audio_url"], "https://audio.example.com/jff-1.mp3")
        self.assertEqual(eps[0]["title_zh"], "气候协议")
        self.assertNotIn("Retrouvez votre épisode", eps[0]["summary"])
        self.assertTrue(any(v["fr"] == "accord" for v in eps[0]["vocab"]))
        self.assertEqual(eps[1]["duration"], "10:05")

    def test_merge_editions_preserves_and_falls_back_french_listening(self):
        now = datetime(2026, 12, 29, 2, 0, tzinfo=CST)
        ep = {"id": "e1", "title": "JFF", "audio_url": "https://audio.example.com/1.mp3"}
        merged = fn.merge_editions({"id": "2026-12-29-morning"}, None, now, french_listening=[ep])
        self.assertEqual(merged["french_listening"], [ep])
        fallback = fn.merge_editions({"id": "2026-12-29-evening"}, merged, now, french_listening=[])
        self.assertEqual(fallback["french_listening"], [ep])

    def test_extract_rfi_transcript_paragraphs_and_build_cues(self):
        sample_html = """
        <div class="m-transcription">
          <div class="m-transcription__content">
            <div class="m-box-expand">
              <div class="m-box-expand__content" data-box-expand-content>
                <p>[Cette transcription restitue fidèlement les propos tenus.]</p>
                <p>Bonjour à toutes et à tous.</p>
                <p>Nous sommes le lundi 28 décembre. Il est 17 heures à Paris.</p>
                <p>""" + ("Le gouvernement annonce une réforme importante pour le climat. " * 6) + """</p>
              </div>
            </div>
          </div>
        </div>
        """
        paras = fn.extract_rfi_transcript_paragraphs(sample_html)
        self.assertGreaterEqual(len(paras), 4)
        self.assertFalse(any("Cette transcription" in p for p in paras))
        cues = fn.build_synced_transcript_cues(paras, 600.0)
        self.assertEqual(len(cues), len(paras))
        self.assertEqual(cues[0]["start"], 3.0)
        self.assertEqual(cues[-1]["end"], 596.0)
        for i in range(len(cues) - 1):
            self.assertLessEqual(cues[i]["end"], cues[i + 1]["start"] + 0.2)

        def fake_batch_tx(text: str, lang: str) -> str:
            parts = text.split("\n§§§\n")
            return "\n§§§\n".join(f"译文{idx + 1}" for idx in range(len(parts)))

        translated = fn.translate_transcript_cues(cues, fake_batch_tx)
        self.assertEqual(translated[0]["zh"], "译文1")
        self.assertEqual(len(translated), len(cues))

        # Fallback when separator is dropped by translator
        fallback = fn.translate_transcript_cues(cues[:2], lambda txt, lang: "单句译文")
        self.assertEqual(fallback[0]["zh"], "单句译文")
        self.assertEqual(fallback[1]["zh"], "单句译文")

    def test_extract_rfi_direct_audio_and_alignment_and_polish(self):
        html = '{"sources":[{"name":"x","url":"https:\\/\\/aod-fle.akamaized.net\\/rfi\\/francais\\/audio\\/jff\\/202612\\/ep.mp3","duration":600.02}]}'
        url, dur = fn.extract_rfi_direct_audio(html)
        self.assertEqual(url, "https://aod-fle.akamaized.net/rfi/francais/audio/jff/202612/ep.mp3")
        self.assertAlmostEqual(dur, 600.02, places=2)

        paras = [
            "Bonjour à toutes et à tous.",
            "Le gouvernement annonce un accord historique.",
        ]
        # Speech starts at 12.0s after intro jingle
        whisper_words = [
            ("Bonjour", 12.0, 12.5), ("à", 12.5, 12.7), ("toutes", 12.7, 13.0),
            ("et", 13.0, 13.2), ("à", 13.2, 13.3), ("tous", 13.3, 13.8),
            ("Le", 20.0, 20.2), ("gouvernement", 20.2, 20.9), ("annonce", 20.9, 21.3),
            ("un", 21.3, 21.5), ("accord", 21.5, 22.0), ("historique", 22.0, 22.8),
        ]
        aligned = fn.align_paragraphs_to_word_timestamps(paras, whisper_words, 600.0)
        self.assertEqual(aligned[0]["start"], 12.0)
        self.assertEqual(aligned[0]["end"], 13.8)
        self.assertEqual(aligned[1]["start"], 20.0)
        self.assertEqual(aligned[1]["end"], 22.8)

        self.assertIn("RFI", fn.polish_fr_transcript_zh("RFI. 17 heures à Paris.", "射频干扰。下午5点在巴黎。"))
        self.assertIn("《简易法语新闻》", fn.polish_fr_transcript_zh("Le Journal en français facile.", "简单法语的《华尔街日报》。"))
        self.assertIn("行动", fn.polish_fr_transcript_zh("L'opération militaire à 3 heures.", "手术于3点进行。"))

    def test_split_french_beginner_clauses_keeps_natural_short_chunks(self):
        long_sent = (
            "Les frappes ont ciblé des installations militaires et le chantier naval du port de La Havane, "
            "où Cuba construisait et testait des drones d'attaque, selon Donald Trump, "
            "dans une conférence de presse donnée depuis sa résidence de Mar-a-Lago, en Floride."
        )
        chunks = fn.split_french_beginner_clauses(long_sent)
        self.assertGreaterEqual(len(chunks), 2)
        self.assertLessEqual(len(chunks), 4)
        for c in chunks:
            self.assertLessEqual(len(c), 125)
            self.assertGreaterEqual(len(c), 20)
        # Re-joined text matches original words
        self.assertEqual(" ".join(chunks), long_sent)

        quoted = "« Pour beaucoup de gens, c'est un soulagement. » Une manière de justifier."
        q_chunks = fn.split_french_beginner_clauses(quoted)
        self.assertFalse(any(c.strip() in {"»", "«", "."} for c in q_chunks))
        self.assertTrue(any("soulagement. »" in c for c in q_chunks))

    def test_enrich_transcript_cues_with_vocab_filters_noise_and_attaches_per_cue(self):
        cues = [
            {"start": 3.0, "end": 8.0, "fr": "Les frappes américaines selon Donald lundi."},
            {"start": 8.0, "end": 14.0, "fr": "Cette année, ils ont dérobé des logiciels de cryptomonnaies."},
        ]

        def fake_tx(txt: str, lang: str) -> str:
            parts = txt.split("\n§§§\n")
            mapping = {"cryptomonnaies": "加密货币"}
            return "\n§§§\n".join(mapping.get(p, p) for p in parts)

        out_cues, ep_vocab = fn.enrich_transcript_cues_with_vocab(cues, fake_tx)
        c0_fr = [v["fr"] for v in out_cues[0].get("vocab", [])]
        c1_fr = [v["fr"] for v in out_cues[1].get("vocab", [])]
        self.assertIn("frappes", c0_fr)
        self.assertNotIn("américaines", c0_fr)
        self.assertNotIn("donald", c0_fr)
        self.assertNotIn("lundi", c0_fr)
        self.assertIn("dérobé", c1_fr)
        self.assertIn("logiciels", c1_fr)
        self.assertIn("cryptomonnaies", c1_fr)
        self.assertGreaterEqual(len(ep_vocab), 3)


if __name__ == "__main__":
    unittest.main()
