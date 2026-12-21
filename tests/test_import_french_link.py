"""Unit tests for private cloud French share-link Markdown importer."""

from __future__ import annotations

import unittest

from scripts import import_french_link


class TestImportFrenchLink(unittest.TestCase):
    def test_extract_url_from_text(self) -> None:
        self.assertEqual(
            import_french_link.extract_url_from_text("https://share.gemini.google/abc123"),
            "https://share.gemini.google/abc123",
        )
        self.assertEqual(
            import_french_link.extract_url_from_text("这是我今天的法语笔记：https://share.gemini.google/abc123。"),
            "https://share.gemini.google/abc123",
        )
        self.assertEqual(import_french_link.extract_url_from_text("没有链接"), "")

    def test_clean_jina_markdown(self) -> None:
        raw = (
            "Title: Gemini\n\n"
            "Markdown Content:\n"
            "[](https://www.google.com/intl/en/about/products)\n"
            "[Sign in](https://accounts.google.com/ServiceLogin)\n"
            "Google apps\n"
            "## 法语学习总结\n\n"
            "1.   第一题\n"
            "*   列表项\n"
            "Gemini can make mistakes.\n"
        )
        cleaned = import_french_link.clean_jina_markdown(raw)
        self.assertNotIn("Google apps", cleaned)
        self.assertNotIn("accounts.google.com", cleaned)
        self.assertNotIn("Gemini can make mistakes", cleaned)
        self.assertIn("1. 第一题", cleaned)
        self.assertIn("- 列表项", cleaned)

    def test_extract_note_meta(self) -> None:
        md = (
            "## 法语复合过去时（Passé Composé）\n\n"
            "> **更新日期**：2026-12-21 ｜ **当前总进度**：**90%**\n"
        )
        title, date_str = import_french_link.extract_note_meta(md)
        self.assertEqual(title, "法语复合过去时")
        self.assertEqual(date_str, "2026-12-21")

    def test_html_to_simple_markdown(self) -> None:
        html_doc = (
            "<h2>测试标题</h2>"
            "<p>包含<strong>加粗</strong>和<code>code</code></p>"
            "<table><tr><th>人称</th><th>变位</th></tr>"
            "<tr><td>je</td><td>suis</td></tr></table>"
            "<ol><li>第一项</li><li>第二项</li></ol>"
            "<details><summary>答案</summary><p><code>vends</code></p></details>"
        )
        md = import_french_link.html_to_simple_markdown(html_doc)
        self.assertIn("## 测试标题", md)
        self.assertIn("**加粗**", md)
        self.assertIn("| 人称 | 变位 |", md)
        self.assertIn("| --- | --- |", md)
        self.assertIn("1. 第一项", md)
        self.assertIn("<details><summary>答案</summary>", md)

    def test_merge_note_into_french_state(self) -> None:
        base_state = {
            "notes": [
                {
                    "id": "old-1",
                    "title": "旧笔记",
                    "date": "2026-12-18",
                    "sourceUrl": "https://share.gemini.google/old",
                    "markdown": "# 旧笔记\n内容",
                    "updatedAt": 100,
                }
            ],
            "practice": {"masteredCardIds": ["c1"]},
            "pendingImportUrl": "https://share.gemini.google/new",
        }
        md_new = "## 新笔记\n\n> **更新日期**：2026-12-21\n正文"
        updated, target = import_french_link.merge_note_into_french_state(
            base_state, "https://share.gemini.google/new", md_new, note_id="n-new"
        )
        self.assertEqual(len(updated["notes"]), 2)
        self.assertEqual(updated["notes"][0]["id"], "n-new")
        self.assertEqual(updated["pendingImportUrl"], "")
        self.assertTrue(updated["lastImportStatus"]["ok"])
        self.assertEqual(updated["practice"]["masteredCardIds"], ["c1"])

        # Re-importing same sourceUrl updates in place instead of duplicating
        updated2, _ = import_french_link.merge_note_into_french_state(
            updated, "https://share.gemini.google/new", md_new + " 更新"
        )
        self.assertEqual(len(updated2["notes"]), 2)
        self.assertIn("更新", updated2["notes"][0]["markdown"])
        self.assertEqual(target["id"], "n-new")


if __name__ == "__main__":
    unittest.main()
