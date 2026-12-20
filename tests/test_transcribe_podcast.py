"""Unit tests for podcast transcript parsing, lookup, pruning, and RSS extraction."""

from __future__ import annotations

import io
import json
import unittest
import urllib.error

from scripts import fetch_feeds, transcribe_podcast


class TestTranscribePodcast(unittest.TestCase):
    def test_parse_timestamp_seconds(self) -> None:
        self.assertAlmostEqual(transcribe_podcast.parse_timestamp_seconds("01:02:03,450"), 3723.45, places=2)
        self.assertAlmostEqual(transcribe_podcast.parse_timestamp_seconds("05:12.5"), 312.5, places=2)
        self.assertAlmostEqual(transcribe_podcast.parse_timestamp_seconds("42.75"), 42.75, places=2)
        self.assertEqual(transcribe_podcast.parse_timestamp_seconds("invalid"), 0.0)
        self.assertEqual(transcribe_podcast.parse_timestamp_seconds(""), 0.0)

    def test_parse_srt_and_vtt(self) -> None:
        srt = (
            "1\n"
            "00:00:01,000 --> 00:00:04,500\n"
            "Hello\nworld\n\n"
            "2\n"
            "00:00:05,200 --> 00:00:08,000\n"
            "Second line\n"
        )
        segs = transcribe_podcast.parse_srt_or_vtt(srt)
        self.assertEqual(
            segs,
            [
                {"s": 1.0, "e": 4.5, "t": "Hello world"},
                {"s": 5.2, "e": 8.0, "t": "Second line"},
            ],
        )

        vtt = (
            "WEBVTT\n\n"
            "NOTE comment block\n\n"
            "00:01.000 --> 00:03.250\n"
            "<b>Welcome</b> <c.speaker>back</c> <i>friends</i>\n\n"
            "00:04.000 --> 00:06.000\n"
            "Next sentence\n"
        )
        vtt_segs = transcribe_podcast.parse_srt_or_vtt(vtt)
        self.assertEqual(
            vtt_segs,
            [
                {"s": 1.0, "e": 3.25, "t": "Welcome back friends"},
                {"s": 4.0, "e": 6.0, "t": "Next sentence"},
            ],
        )

    def test_parse_json_transcript(self) -> None:
        p20 = {
            "segments": [
                {"startTime": 0.5, "endTime": 2.0, "body": "  Intro text  "},
                {"startTime": 2.0, "endTime": 5.5, "body": ""},
                {"startTime": 5.5, "endTime": 9.0, "body": "Main <b>topic</b>"},
            ]
        }
        self.assertEqual(
            transcribe_podcast.parse_json_transcript(p20),
            [
                {"s": 0.5, "e": 2.0, "t": "Intro text"},
                {"s": 5.5, "e": 9.0, "t": "Main topic"},
            ],
        )

        whisper = {
            "segments": [
                {"start": 10.2, "end": 14.8, "text": "Whisper segment one"},
                {"start": 0.0, "end": 3.1, "text": "Earlier segment"},
            ]
        }
        self.assertEqual(
            transcribe_podcast.parse_json_transcript(whisper),
            [
                {"s": 0.0, "e": 3.1, "t": "Earlier segment"},
                {"s": 10.2, "e": 14.8, "t": "Whisper segment one"},
            ],
        )

    def test_find_episode_in_files(self) -> None:
        files = {
            transcribe_podcast.GIST_PODCAST_DATA_FILENAME: {
                "content": json.dumps(
                    {
                        "items": [
                            {"id": "ep-data-1", "audio_url": "https://example.com/1.mp3"},
                        ]
                    }
                )
            },
            transcribe_podcast.GIST_STATE_FILENAME: {
                "content": json.dumps(
                    {
                        "podcasts": {
                            "currentEpisode": {"id": "ep-cur", "audio_url": "https://example.com/cur.mp3"},
                            "playlist": [{"id": "ep-pl", "audio_url": "https://example.com/pl.mp3"}],
                        }
                    }
                )
            },
        }
        self.assertEqual(
            transcribe_podcast.find_episode_in_files(files, "ep-data-1")["audio_url"],
            "https://example.com/1.mp3",
        )
        self.assertEqual(
            transcribe_podcast.find_episode_in_files(files, "ep-cur")["audio_url"],
            "https://example.com/cur.mp3",
        )
        self.assertEqual(
            transcribe_podcast.find_episode_in_files(files, "ep-pl")["audio_url"],
            "https://example.com/pl.mp3",
        )
        self.assertIsNone(transcribe_podcast.find_episode_in_files(files, "missing"))

    def test_prune_transcripts_map(self) -> None:
        tmap = {
            f"ep-{i}": {"segments": [{"s": 0, "e": 1, "t": "ok"}], "updatedAt": i * 100}
            for i in range(1, 31)
        }
        pruned = transcribe_podcast.prune_transcripts_map(tmap, max_items=25)
        self.assertEqual(len(pruned), 25)
        self.assertIn("ep-30", pruned)
        self.assertIn("ep-6", pruned)
        self.assertNotIn("ep-5", pruned)
        self.assertNotIn("ep-1", pruned)

    def test_rss_extracts_podcast_transcript_url(self) -> None:
        rss_xml = """<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:podcast="https://podcastindex.org/namespace/1.0" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd">
  <channel>
    <title>Example Show</title>
    <item>
      <title>Episode 1</title>
      <link>https://example.com/ep1</link>
      <guid>ep1-guid</guid>
      <enclosure url="https://example.com/ep1.mp3" length="12345" type="audio/mpeg" />
      <podcast:transcript url="https://example.com/ep1.vtt" type="text/vtt" />
      <description>Summary text</description>
    </item>
  </channel>
</rss>"""
        source = {
            "id": "example-show",
            "name": "Example Show",
            "category": "podcast",
            "limit": 5,
        }
        items = fetch_feeds.parse_rss_or_atom(rss_xml, source)
        self.assertEqual(len(items), 1)
        self.assertEqual(items[0].get("transcript_url"), "https://example.com/ep1.vtt")

    def test_save_transcript_retries_on_403_with_user_agent(self) -> None:
        calls: list[dict[str, object]] = []
        sleeps: list[float] = []

        class _FakeResp:
            status = 200

            def __enter__(self) -> "_FakeResp":
                return self

            def __exit__(self, *args: object) -> None:
                return None

        def fake_opener(req, timeout: int = 30):
            calls.append({"url": req.full_url, "ua": req.get_header("User-agent")})
            if len(calls) == 1:
                body = io.BytesIO(json.dumps({"message": "secondary rate limit"}).encode("utf-8"))
                raise urllib.error.HTTPError(req.full_url, 403, "Forbidden", {}, body)
            return _FakeResp()

        ok = transcribe_podcast.save_transcript_to_gist(
            "tok",
            "gid123",
            "ep-1",
            {"segments": [{"s": 0.0, "e": 1.0, "t": "hi"}], "updatedAt": 123},
            opener=fake_opener,
            max_retries=3,
            sleep_fn=sleeps.append,
        )
        self.assertTrue(ok)
        self.assertEqual(len(calls), 2)
        self.assertEqual(calls[0]["ua"], "personal-daily-hub/1.0")
        self.assertEqual(sleeps, [15.0])

    def test_read_transcripts_fetches_raw_url_when_truncated(self) -> None:
        seen_urls: list[str] = []

        class _FakeRawResp:
            def read(self) -> bytes:
                return json.dumps(
                    {"transcripts": {"ep-9": {"segments": [{"s": 0, "e": 2, "t": "big"}], "updatedAt": 999}}}
                ).encode("utf-8")

            def __enter__(self) -> "_FakeRawResp":
                return self

            def __exit__(self, *args: object) -> None:
                return None

        def fake_opener(req, timeout: int = 25):
            seen_urls.append(req.full_url)
            return _FakeRawResp()

        files = {
            transcribe_podcast.GIST_TRANSCRIPTS_FILENAME: {
                "truncated": True,
                "raw_url": "https://gist.githubusercontent.com/u/id/raw/daily_hub_podcast_transcripts.json",
                "content": "",
            }
        }
        tmap = transcribe_podcast.read_transcripts_from_files(files, token="tok", opener=fake_opener)
        self.assertEqual(len(seen_urls), 1)
        self.assertIn("ep-9", tmap)
        self.assertEqual(tmap["ep-9"]["segments"][0]["t"], "big")

    def test_infer_episode_language(self) -> None:
        zh_ep = {"source_name": "某中文播客", "title": "聊聊人工智能与社会", "summary": ""}
        en_ep = {"source_name": "Hard Fork", "title": "AI Agents and the Web", "summary": ""}
        ja_ep = {"source_name": "テック", "title": "最近のニュースについて", "summary": ""}
        self.assertEqual(transcribe_podcast.infer_episode_language(zh_ep, "auto"), "zh")
        self.assertEqual(transcribe_podcast.infer_episode_language(en_ep, "auto"), "auto")
        self.assertEqual(transcribe_podcast.infer_episode_language(ja_ep, "auto"), "ja")
        self.assertEqual(transcribe_podcast.infer_episode_language(zh_ep, "fr"), "fr")

    def test_slugify_and_title_similarity(self) -> None:
        self.assertEqual(transcribe_podcast.slugify_show_name("99% Invisible"), "99-invisible")
        self.assertEqual(transcribe_podcast.slugify_show_name("The Daily"), "the-daily")
        self.assertGreater(
            transcribe_podcast.title_similarity(
                "Are We in an AI Bubble? We're About to Find Out",
                "Are We in an AI Bubble We're About to Find Out",
            ),
            0.8,
        )
        self.assertGreater(
            transcribe_podcast.title_similarity(
                "专题｜人工智能与社会变革（文字版）",
                "专题｜人工智能与社会变革",
            ),
            0.8,
        )
        self.assertEqual(transcribe_podcast.title_similarity("Completely different topic", "Apple pie recipe"), 0.0)

    def test_parse_bracketed_timestamp_html(self) -> None:
        filler = "这是一段足够长的节目正片逐字稿内容，用来验证解析器能够准确提取时间戳和说话人姓名并自动切分长段落。" * 4
        html_doc = (
            "<header><p>Site Header</p></header>"
            "<article>"
            "<p>时间轴</p><p>00:00 Intro</p>"
            f"<p>[00:00:04]</p><p>主持人A：</p><p>{filler}</p>"
            f"<p>[00:01:20]</p><p>嘉宾B：</p><p>{filler}</p>"
            f"<p>[00:02:50]</p><p>主持人A：</p><p>{filler}</p>"
            f"<p>[00:03:40]</p><p>嘉宾B：</p><p>{filler}</p>"
            f"<p>[00:04:55]</p><p>主持人A：</p><p>{filler}</p>"
            "<p>Copyright © 2026 Example Podcast</p>"
            "<p>往期推荐文章标题不应该混入逐字稿</p>"
            "</article>"
            "<footer><p>Footer links</p></footer>"
        )
        segs = transcribe_podcast.parse_bracketed_timestamp_html(html_doc)
        self.assertGreaterEqual(len(segs), 5)
        self.assertAlmostEqual(segs[0]["s"], 4.0, places=1)
        self.assertTrue(segs[0]["t"].startswith("主持人A："))
        self.assertGreater(segs[-1]["s"], 280.0)
        joined = "\n".join(s["t"] for s in segs)
        self.assertNotIn("Copyright", joined)
        self.assertNotIn("往期推荐", joined)
        self.assertNotIn("Footer links", joined)

    def test_rejects_short_chapter_toc_without_brackets(self) -> None:
        toc_lines = [f"<p>{i:02d}:25 章节标题示例内容第{i}节讨论</p>" for i in range(1, 21)]
        html_doc = "<p>时间轴</p>" + "".join(toc_lines)
        self.assertEqual(transcribe_podcast.parse_bracketed_timestamp_html(html_doc), [])

    def test_parse_podscripts_html(self) -> None:
        spans = []
        for i in range(12):
            sec = i * 3.0
            spans.append(
                f'<span class="psb-ep__sentence" data-seconds="{sec:.2f}"><!--[-->'
                f'This is sentence number {i} from the show.<!--]--></span>'
            )
        segs = transcribe_podcast.parse_podscripts_html("<div>" + "".join(spans) + "</div>")
        self.assertGreaterEqual(len(segs), 6)
        self.assertEqual(segs[0]["s"], 0.0)
        self.assertIn("sentence number 0", segs[0]["t"])

    def test_save_transcript_retries_on_409_and_refetches(self) -> None:
        events: list[str] = []
        sleeps: list[float] = []

        class _FakeGetResp:
            def read(self) -> bytes:
                return json.dumps(
                    {
                        "files": {
                            transcribe_podcast.GIST_TRANSCRIPTS_FILENAME: {
                                "content": json.dumps(
                                    {"transcripts": {"other-ep": {"segments": [{"s": 0, "e": 1, "t": "keep"}], "updatedAt": 10}}}
                                )
                            }
                        }
                    }
                ).encode("utf-8")

            def __enter__(self) -> "_FakeGetResp":
                return self

            def __exit__(self, *args: object) -> None:
                return None

        class _FakePatchResp:
            status = 200

            def __enter__(self) -> "_FakePatchResp":
                return self

            def __exit__(self, *args: object) -> None:
                return None

        patch_count = 0

        def fake_opener(req, timeout: int = 30):
            nonlocal patch_count
            events.append(req.get_method())
            if req.get_method() == "GET":
                return _FakeGetResp()
            patch_count += 1
            if patch_count == 1:
                body = io.BytesIO(json.dumps({"message": "Gist cannot be updated."}).encode("utf-8"))
                raise urllib.error.HTTPError(req.full_url, 409, "Conflict", {}, body)
            payload = json.loads(req.data.decode("utf-8"))
            saved = json.loads(payload["files"][transcribe_podcast.GIST_TRANSCRIPTS_FILENAME]["content"])
            self.assertIn("other-ep", saved["transcripts"])
            self.assertIn("new-ep", saved["transcripts"])
            return _FakePatchResp()

        ok = transcribe_podcast.save_transcript_to_gist(
            "tok",
            "gid123",
            "new-ep",
            {"segments": [{"s": 0.0, "e": 2.0, "t": "new"}], "updatedAt": 20},
            opener=fake_opener,
            max_retries=3,
            sleep_fn=sleeps.append,
        )
        self.assertTrue(ok)
        self.assertEqual(events, ["PATCH", "GET", "PATCH"])
        self.assertEqual(sleeps, [3.0])

    def test_transcribe_episode_scrape_mode_returns_none_without_ai(self) -> None:
        from unittest import mock

        ep = {"id": "no-web", "source_name": "无网页字幕测试节目", "title": "测试单集", "audio_url": "https://example.com/a.mp3"}
        with (
            mock.patch.object(transcribe_podcast, "fetch_shownotes_or_wp_transcript", return_value=([], "")),
            mock.patch.object(transcribe_podcast, "fetch_podscripts_transcript", return_value=([], "")),
            mock.patch.object(transcribe_podcast, "fetch_episode_page_transcript", return_value=([], "")),
            mock.patch.object(transcribe_podcast, "download_audio_file") as dl_mock,
        ):
            res = transcribe_podcast.transcribe_episode(ep, mode="scrape")
            self.assertIsNone(res)
            dl_mock.assert_not_called()


if __name__ == "__main__":
    unittest.main()
