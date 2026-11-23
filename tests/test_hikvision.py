import io
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import Mock, patch
from urllib.parse import urlsplit, unquote

from tools import hikvision_test as camera


class HikvisionTest(unittest.TestCase):
    def test_credentials_and_loopback_services(self):
        cfg = camera.media_config("operator", "p@:/%#?", Path("/tmp/record"), (1111, 2222), "102")
        source = urlsplit(cfg["paths"]["hikvision"]["source"])
        self.assertEqual(unquote(source.password), "p@:/%#?")
        self.assertEqual(source.path, "/Streaming/Channels/102")
        self.assertEqual(cfg["hlsAddress"], "127.0.0.1:1111")
        self.assertEqual(cfg["playbackAddress"], "127.0.0.1:2222")

    def test_short_spans_do_not_pass(self):
        spans = [{"duration": 2}, {"duration": 6, "start": "2026-01-01T12:00:00Z"}]
        with patch.object(camera.OPENER, "open", return_value=io.BytesIO(json.dumps(spans).encode())):
            self.assertEqual(camera.recorded_span(2222, Mock(poll=lambda: None)), spans[1])

    def test_decoder_must_emit_frames(self):
        with patch.object(camera.subprocess, "run", return_value=Mock(returncode=0, stdout=b"#format\n")):
            with self.assertRaises(RuntimeError):
                camera.verify_decode("empty.mp4")

    def test_recorded_input_selected_in_viewer(self):
        with TemporaryDirectory() as tmp:
            camera.build_view(Path(tmp), "http://127.0.0.1:1111/hikvision/")
            page = (Path(tmp)/"index.html").read_text()
            self.assertIn('"url": "./capture.mp4"', page)
            self.assertIn('rel="noopener"', page)
            self.assertNotIn("rtsp://", page)
