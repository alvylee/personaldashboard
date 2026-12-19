import json
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path

from scripts import fetch_free_games as fg

CST = timezone(timedelta(hours=8))


class TestFreeGames(unittest.TestCase):
    def setUp(self):
        self.ref = datetime(2026, 12, 20, 12, 0, 0, tzinfo=CST)

    def test_parse_epic_current_and_upcoming(self):
        sample = {
            "data": {
                "Catalog": {
                    "searchStore": {
                        "elements": [
                            {
                                "title": "1000xRESIST",
                                "description": "Sci-fi narrative adventure.",
                                "productSlug": "1000xresist-fd0537",
                                "catalogNs": {"mappings": []},
                                "offerMappings": [],
                                "keyImages": [
                                    {"type": "OfferImageWide", "url": "https://cdn.example.com/wide.jpg"},
                                    {"type": "OfferImageTall", "url": "https://cdn.example.com/tall.jpg"},
                                ],
                                "price": {"totalPrice": {"fmtPrice": {"originalPrice": "$19.99"}}},
                                "promotions": {
                                    "promotionalOffers": [
                                        {
                                            "promotionalOffers": [
                                                {
                                                    "startDate": "2026-12-19T16:00:00.000Z",
                                                    "endDate": "2026-12-21T16:00:00.000Z",
                                                    "discountSetting": {"discountPercentage": 0},
                                                }
                                            ]
                                        }
                                    ],
                                    "upcomingPromotionalOffers": [],
                                },
                            },
                            {
                                "title": "Mystery Game 5",
                                "description": "Mystery Game 5",
                                "productSlug": "[]",
                                "urlSlug": "holidaysale-mysterygame5-2026",
                                "keyImages": [],
                                "price": {"totalPrice": {"fmtPrice": {"originalPrice": "0"}}},
                                "promotions": {
                                    "promotionalOffers": [],
                                    "upcomingPromotionalOffers": [
                                        {
                                            "promotionalOffers": [
                                                {
                                                    "startDate": "2026-12-21T16:00:00.000Z",
                                                    "endDate": "2026-12-22T16:00:00.000Z",
                                                    "discountSetting": {"discountPercentage": 0},
                                                }
                                            ]
                                        }
                                    ],
                                },
                            },
                        ]
                    }
                }
            }
        }
        items = fg.parse_epic_free_games(sample, self.ref)
        self.assertEqual(len(items), 2)
        active = next(x for x in items if x["status"] == "active")
        upcoming = next(x for x in items if x["status"] == "upcoming")
        self.assertEqual(active["url"], "https://store.epicgames.com/zh-CN/p/1000xresist-fd0537")
        self.assertEqual(active["image_url"], "https://cdn.example.com/wide.jpg")
        self.assertEqual(active["original_price"], "$19.99")
        self.assertEqual(upcoming["url"], "https://store.epicgames.com/zh-CN/free-games")
        self.assertEqual(upcoming["original_price"], "")

    def test_parse_gamerpower_and_title_cleanup(self):
        sample = [
            {
                "title": "Vampire Party (Steam) Giveaway",
                "worth": "$1.99",
                "status": "Active",
                "platforms": "PC, Steam",
                "end_date": "2026-12-21 23:59:00",
                "published_date": "2026-12-18 12:00:00",
                "open_giveaway_url": "https://www.gamerpower.com/open/vampire-party",
                "image": "https://www.gamerpower.com/img.jpg",
                "description": "Free party game.",
            },
            {
                "title": "Expired Game (GOG) Giveaway",
                "worth": "$9.99",
                "status": "Active",
                "platforms": "PC, GOG",
                "end_date": "2026-12-10 00:00:00",
                "open_giveaway_url": "https://www.gamerpower.com/open/expired",
            },
        ]
        items = fg.parse_gamerpower_free_games(sample, self.ref)
        self.assertEqual(len(items), 1)
        self.assertEqual(items[0]["title"], "Vampire Party")
        self.assertEqual(items[0]["platform"], "steam")
        self.assertEqual(items[0]["original_price"], "$1.99")

    def test_parse_steam_free_games(self):
        sample = {
            "items": [
                {
                    "name": "Cool Game",
                    "logo": "https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/123456/capsule_sm_120.jpg",
                }
            ]
        }
        items = fg.parse_steam_free_games(sample)
        self.assertEqual(len(items), 1)
        self.assertEqual(items[0]["url"], "https://store.steampowered.com/app/123456/")
        self.assertIn("123456/header.jpg", items[0]["image_url"])

    def test_merge_and_dedupe_prefers_official_url_and_rich_meta(self):
        gp_item = {
            "title": "1000xRESIST",
            "platform": "epic",
            "platform_label": "Epic Games",
            "status": "active",
            "original_price": "$19.99",
            "url": "https://www.gamerpower.com/open/1000xresist",
            "image_url": "https://gp.example.com/img.jpg",
            "description": "Detailed free-to-keep description from aggregator.",
            "start_at": "2026-12-19T19:00:00+08:00",
            "end_at": "2026-12-21T07:59:00+08:00",
            "source": "GamerPower",
        }
        epic_item = {
            "title": "1000xRESIST",
            "platform": "epic",
            "platform_label": "Epic Games",
            "status": "active",
            "original_price": "",
            "url": "https://store.epicgames.com/zh-CN/p/1000xresist",
            "image_url": "",
            "description": "Short.",
            "start_at": "",
            "end_at": "",
            "source": "Epic Games 官方",
        }
        merged = fg.merge_and_dedupe_games([gp_item, epic_item])
        self.assertEqual(len(merged), 1)
        self.assertEqual(merged[0]["url"], "https://store.epicgames.com/zh-CN/p/1000xresist")
        self.assertEqual(merged[0]["original_price"], "$19.99")
        self.assertEqual(merged[0]["image_url"], "https://gp.example.com/img.jpg")
        self.assertEqual(merged[0]["end_at"], "2026-12-21T07:59:00+08:00")

    def test_detect_new_active_games(self):
        old_item = {"id": "a1", "title": "Old", "status": "active"}
        new_item = {"id": "b2", "title": "New", "status": "active"}
        upcoming = {"id": "c3", "title": "Soon", "status": "upcoming"}
        self.assertEqual(fg.detect_new_active_games([], [old_item, new_item], notify_on_init=False), [])
        found = fg.detect_new_active_games([old_item], [old_item, new_item, upcoming])
        self.assertEqual([x["id"] for x in found], ["b2"])

    def test_build_webhook_request_variants(self):
        mode, url, payload, headers = fg.build_webhook_request(
            "https://api.day.app/KEY", "Title", "Body"
        )
        self.assertEqual(mode, "json")
        self.assertIn("api.day.app/KEY/", url)
        mode, _, payload, _ = fg.build_webhook_request(
            "https://open.feishu.cn/open-apis/bot/v2/hook/abc", "Title", "Body"
        )
        self.assertEqual(mode, "json")
        self.assertEqual(payload["msg_type"], "text")
        mode, _, _, headers = fg.build_webhook_request("https://ntfy.sh/mytopic", "Title", "Body")
        self.assertEqual(mode, "text")
        self.assertEqual(headers["Title"], "Title")

    def test_seed_free_games_json_schema(self):
        path = Path("docs/data/free_games.json")
        if not path.exists():
            self.skipTest("docs/data/free_games.json not seeded yet")
        data = json.loads(path.read_text(encoding="utf-8"))
        self.assertIn("generated_at", data)
        self.assertIn("counts", data)
        self.assertIn("sources", data)
        self.assertIsInstance(data.get("items"), list)


if __name__ == "__main__":
    unittest.main()
