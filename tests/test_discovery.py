from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import sys
from threading import Thread
from unittest import TestCase

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "platform"))
from discovery import probe


class RejectedCameraLogin(TestCase):
    def test_failed_digest_is_listed_after_one_attempt(self):
        attempts = []

        class Camera(BaseHTTPRequestHandler):
            def do_GET(self):
                attempts.append(bool(self.headers.get("Authorization")))
                self.send_response(401)
                self.send_header("WWW-Authenticate", 'Digest realm="camera", nonce="abc", qop="auth"')
                self.end_headers()

            def log_message(self, *args):
                pass

        with ThreadingHTTPServer(("127.0.0.1", 0), Camera) as camera:
            thread = Thread(target=camera.serve_forever)
            thread.start()
            try:
                host = f"127.0.0.1:{camera.server_port}"
                result = probe(host, "fixture", "incorrect")
                self.assertEqual(result["status"], "wrong_credentials")
                self.assertEqual(result["host"], host)
                self.assertEqual(attempts, [False, True])
            finally:
                camera.shutdown()
                thread.join()

    def test_onvif_reply_is_filtered_and_named(self):
        from unittest.mock import MagicMock, patch
        import socket
        from discovery import onvif_cameras
        packet = b'''<Envelope xmlns:d="http://schemas.xmlsoap.org/ws/2005/04/discovery">
        <RelatesTo>uuid:test</RelatesTo><d:ProbeMatch>
        <d:Scopes>onvif://www.onvif.org/name/Front%20door</d:Scopes></d:ProbeMatch></Envelope>'''
        receiver, route = MagicMock(), MagicMock()
        receiver.__enter__.return_value = receiver
        route.__enter__.return_value = route
        route.getsockname.return_value = ("192.168.1.10", 40001)
        receiver.recvfrom.side_effect = [(packet, ("192.168.1.99", 3702)),
                                         (packet, ("192.168.1.64", 3702)), socket.timeout()]
        with patch("socket.socket", side_effect=[receiver, route]), patch("uuid.uuid4", return_value="test"):
            found = onvif_cameras(["192.168.1.64"])
        self.assertEqual(list(found), ["192.168.1.64"])
        self.assertEqual(found["192.168.1.64"]["name"], "Front door")
