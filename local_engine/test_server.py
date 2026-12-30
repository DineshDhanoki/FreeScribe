import http.client
import json
import threading
import unittest

from server import create_server


class FakeS2T:
    def transcribe_with_vad(self, files, **kwargs):
        return [[{"text": "Local speech", "start_time": 0.1, "end_time": 0.9}]]


class LocalServerTests(unittest.TestCase):
    def setUp(self):
        self.calls = []

        def factory(*args, **kwargs):
            self.calls.append((args, kwargs))
            return FakeS2T()

        self.server = create_server(0, ["http://localhost:5173"], "secret-token", factory)
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join(timeout=2)

    def request(self, method, path, body=b"", origin="http://localhost:5173", token="secret-token"):
        connection = http.client.HTTPConnection("127.0.0.1", self.server.server_port, timeout=3)
        connection.request(method, path, body, {
            "Origin": origin,
            "Authorization": f"Bearer {token}",
            "Content-Length": str(len(body)),
        })
        response = connection.getresponse()
        status, headers, payload = response.status, dict(response.getheaders()), response.read()
        connection.close()
        return status, headers, payload

    def test_health_and_real_http_transcription_contract(self):
        status, headers, payload = self.request("GET", "/health")
        self.assertEqual(status, 200)
        self.assertEqual(headers["Access-Control-Allow-Origin"], "http://localhost:5173")
        self.assertEqual(json.loads(payload)["engine"], "whisper-s2t")
        status, _, payload = self.request("POST", "/transcribe?filename=voice.wav&language=hi&task=translate", b"fake audio")
        self.assertEqual(status, 200)
        result = json.loads(payload)
        self.assertEqual(result["languageId"], "en")
        self.assertEqual(result["segments"][0]["text"], "Local speech")
        self.assertEqual(len(self.calls), 1)

    def test_rejects_unapproved_origin_missing_token_and_invalid_upload(self):
        self.assertEqual(self.request("GET", "/health", origin="https://untrusted.example")[0], 403)
        self.assertEqual(self.request("GET", "/health", token="wrong")[0], 403)
        self.assertEqual(self.request("POST", "/transcribe?filename=voice.exe&language=en", b"fake audio")[0], 400)
        self.assertEqual(self.request("POST", "/transcribe?filename=voice.wav&language=en", b"")[0], 413)
        self.assertEqual(len(self.calls), 0)

    def test_preflight_is_limited_to_approved_origin(self):
        status, headers, _ = self.request("OPTIONS", "/transcribe")
        self.assertEqual(status, 204)
        self.assertEqual(headers["Access-Control-Allow-Private-Network"], "true")
        self.assertEqual(self.request("OPTIONS", "/transcribe", origin="https://untrusted.example")[0], 403)


if __name__ == "__main__":
    unittest.main()
