import json
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace

from transcribe import run_batch


class FakeModel:
    def __init__(self, *args, **kwargs):
        self.calls = []

    def transcribe(self, path, **kwargs):
        self.calls.append(path)
        parts = [SimpleNamespace(text=" Hello world ", start=0.0, end=1.5)]
        return iter(parts), SimpleNamespace(language="en")


class LocalEngineTests(unittest.TestCase):
    def test_batch_creates_importable_projects_and_keeps_duplicate_names_separate(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            first = root / "first" / "talk.wav"
            second = root / "second" / "talk.wav"
            first.parent.mkdir()
            second.parent.mkdir()
            first.write_bytes(b"audio")
            second.write_bytes(b"audio")
            model = FakeModel()
            successes, failures = run_batch([first, second], root / "out", lambda *args, **kwargs: model)

            self.assertEqual(len(successes), 2)
            self.assertEqual(failures, [])
            self.assertEqual(len(model.calls), 2)
            for position in (1, 2):
                payload = json.loads((root / "out" / f"{position:02}-talk.freescribe.json").read_text())
                self.assertEqual(payload["exportVersion"], 1)
                self.assertEqual(payload["project"]["segments"][0]["text"], "Hello world")
                self.assertEqual(payload["project"]["languageId"], "en")
            self.assertIn("00:00:00,000 --> 00:00:01,500", (root / "out" / "01-talk.srt").read_text())

    def test_bad_file_does_not_prevent_later_file_and_existing_output_is_preserved(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            valid = root / "valid.wav"
            valid.write_bytes(b"audio")
            output = root / "out"
            successes, failures = run_batch([root / "missing.wav", valid], output, FakeModel)
            self.assertEqual(successes, [valid])
            self.assertEqual(len(failures), 1)
            existing = output / "02-valid.txt"
            existing.write_text("edited")
            _, failures = run_batch([root / "missing.wav", valid], output, FakeModel)
            self.assertEqual(len(failures), 2)
            self.assertEqual(existing.read_text(), "edited")


if __name__ == "__main__":
    unittest.main()
