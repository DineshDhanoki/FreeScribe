"""Opt-in loopback bridge between FreeScribe's browser UI and WhisperS2T."""

import argparse
import json
import logging
import secrets
import tempfile
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Lock
from urllib.parse import parse_qs, urlsplit

from transcribe import LANGUAGE_IDS, MODEL_IDS, SUPPORTED_EXTENSIONS, transcribe_segments


MAX_AUDIO_BYTES = 200 * 1024 * 1024


class LocalHandler(BaseHTTPRequestHandler):
    def log_message(self, format_string, *args):
        # File names and tokens do not belong in server logs.
        pass

    def _allowed(self):
        host = self.headers.get("Host", "")
        origin = self.headers.get("Origin", "")
        return host == f"127.0.0.1:{self.server.server_port}" and origin in self.server.allowed_origins

    def _headers(self, status, size):
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(size))
        self.send_header("Cache-Control", "no-store")
        self.send_header("Access-Control-Allow-Origin", self.headers["Origin"])
        self.send_header("Vary", "Origin")
        self.end_headers()

    def _json(self, status, payload):
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self._headers(status, len(body))
        self.wfile.write(body)

    def _authorized(self):
        return secrets.compare_digest(self.headers.get("Authorization", ""), f"Bearer {self.server.auth_token}")

    def do_OPTIONS(self):
        if not self._allowed():
            self.send_error(403)
            return
        self.send_response(204)
        self.send_header("Access-Control-Allow-Origin", self.headers["Origin"])
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Authorization, Content-Type")
        self.send_header("Access-Control-Allow-Private-Network", "true")
        self.send_header("Access-Control-Max-Age", "600")
        self.send_header("Content-Length", "0")
        self.send_header("Vary", "Origin")
        self.end_headers()

    def do_GET(self):
        if not self._allowed():
            self.send_error(403)
            return
        if not self._authorized():
            self._json(403, {"error": "Invalid connection token."})
            return
        if urlsplit(self.path).path != "/health":
            self._json(404, {"error": "Unknown endpoint."})
            return
        self._json(200, {"engine": "whisper-s2t", "model": self.server.model_name, "device": self.server.device})

    def do_POST(self):
        if not self._allowed():
            self.send_error(403)
            return
        if not self._authorized():
            self._json(403, {"error": "Invalid connection token."})
            return
        url = urlsplit(self.path)
        if url.path != "/transcribe":
            self._json(404, {"error": "Unknown endpoint."})
            return
        params = parse_qs(url.query)
        filename = params.get("filename", [""])[0]
        language = params.get("language", [""])[0]
        task = params.get("task", ["transcribe"])[0]
        if Path(filename).suffix.lower() not in SUPPORTED_EXTENSIONS or language not in LANGUAGE_IDS or task not in ("transcribe", "translate"):
            self._json(400, {"error": "Choose a supported audio file, language, and task."})
            return
        if self.server.model_name.endswith(".en") and (language != "en" or task == "translate"):
            self._json(400, {"error": "This English-only model cannot use that language or task."})
            return
        try:
            length = int(self.headers.get("Content-Length", ""))
        except ValueError:
            length = 0
        if not 0 < length <= MAX_AUDIO_BYTES:
            self._json(413, {"error": "Audio must be between 1 byte and 200 MB."})
            return
        try:
            with tempfile.TemporaryDirectory(prefix="freescribe-local-") as directory:
                path = Path(directory) / ("input" + Path(filename).suffix.lower())
                with path.open("wb") as output:
                    remaining = length
                    while remaining:
                        chunk = self.rfile.read(min(remaining, 1024 * 1024))
                        if not chunk:
                            raise ValueError("The audio upload was incomplete.")
                        output.write(chunk)
                        remaining -= len(chunk)
                with self.server.model_lock:
                    if self.server.model is None:
                        self.server.model = self.server.model_factory(
                            self.server.model_name, device=self.server.device, compute_type=self.server.compute_type,
                        )
                    segments, output_language = transcribe_segments(
                        self.server.model, path, language, task, "whisper-s2t", self.server.batch_size,
                    )
            self._json(200, {"segments": segments, "languageId": output_language, "modelId": MODEL_IDS[self.server.model_name]})
        except ValueError as error:
            self._json(422, {"error": str(error)})
        except Exception:
            logging.exception("Local transcription failed")
            self._json(500, {"error": "Local transcription failed. Check the local service terminal for model or device errors."})


def create_server(port, origins, token, model_factory, model_name="base", device="cpu", compute_type="float32", batch_size=16):
    server = ThreadingHTTPServer(("127.0.0.1", port), LocalHandler)
    server.allowed_origins = frozenset(origins)
    server.auth_token = token
    server.model_factory = model_factory
    server.model_name = model_name
    server.device = device
    server.compute_type = compute_type
    server.batch_size = batch_size
    server.model = None
    server.model_lock = Lock()
    return server


def main(argv=None):
    parser = argparse.ArgumentParser(description="Run a private, opt-in WhisperS2T service for FreeScribe.")
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--origin", action="append", help="Exact FreeScribe origin allowed to connect; repeat for multiple origins")
    parser.add_argument("--model", choices=MODEL_IDS, default="base")
    parser.add_argument("--device", choices=("cpu", "cuda"), default="cpu")
    parser.add_argument("--compute-type", choices=("float32", "float16", "bfloat16"))
    parser.add_argument("--batch-size", type=int, default=16)
    args = parser.parse_args(argv)
    if not 0 <= args.port <= 65535 or not 1 <= args.batch_size <= 200:
        parser.error("Port or batch size is out of range.")
    origins = args.origin or ["http://localhost:5173", "http://127.0.0.1:5173"]
    if any(not origin.startswith(("http://localhost:", "http://127.0.0.1:", "https://")) or "/" in origin.split("://", 1)[1] for origin in origins):
        parser.error("Each --origin must be an exact localhost or HTTPS origin without a path.")
    compute_type = args.compute_type or ("float32" if args.device == "cpu" else "float16")
    if args.device == "cpu" and compute_type != "float32":
        parser.error("WhisperS2T on CPU requires float32 precision.")
    try:
        import whisper_s2t
    except ImportError:
        parser.exit(2, "Install the engine first: pip install -r local_engine/requirements-whisper-s2t.txt\n")

    def model_factory(name, device, compute_type):
        return whisper_s2t.load_model(model_identifier=name, device=device, compute_type=compute_type)

    token = secrets.token_urlsafe(32)
    server = create_server(args.port, origins, token, model_factory, args.model, args.device, compute_type, args.batch_size)
    print(f"FreeScribe local service: http://127.0.0.1:{server.server_port}", flush=True)
    print(f"Allowed origins: {', '.join(origins)}", flush=True)
    print(f"Connection token: {token}", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
