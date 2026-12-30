"""Optional local CTranslate2 batch transcriber for FreeScribe projects."""

import argparse
import json
import math
import re
import sys
from datetime import datetime, timezone
from pathlib import Path


SUPPORTED_EXTENSIONS = {".aac", ".flac", ".m4a", ".mp3", ".mp4", ".ogg", ".wav", ".webm"}
MODEL_IDS = {
    "tiny": "Xenova/whisper-tiny",
    "tiny.en": "Xenova/whisper-tiny.en",
    "base": "Xenova/whisper-base",
    "base.en": "Xenova/whisper-base.en",
}
LANGUAGE_IDS = {
    "en", "hi", "bn", "mr", "te", "ta", "gu", "ur", "kn", "ml", "pa", "or", "as", "ne", "sa",
    "es", "fr", "de", "it", "pt", "ru", "ar", "ja", "ko", "zh", "id", "tr", "vi", "th",
    "nl", "pl", "uk", "sw",
}


def timestamp(seconds: float, separator: str = ",") -> str:
    milliseconds = max(0, round(seconds * 1000))
    hours, remainder = divmod(milliseconds, 3_600_000)
    minutes, remainder = divmod(remainder, 60_000)
    secs, millis = divmod(remainder, 1000)
    return f"{hours:02}:{minutes:02}:{secs:02}{separator}{millis:03}"


def export_text(segments: list[dict], format_name: str) -> str:
    if format_name == "txt":
        return "\n".join(segment["text"] for segment in segments)
    cues = [
        f"{timestamp(segment['start'], '.' if format_name == 'vtt' else ',')} --> "
        f"{timestamp(segment['end'], '.' if format_name == 'vtt' else ',')}\n{segment['text']}"
        for segment in segments
    ]
    if format_name == "vtt":
        return "WEBVTT\n\n" + "\n\n".join(cues)
    return "\n\n".join(f"{index}\n{cue}" for index, cue in enumerate(cues, 1))


def project_payload(path: Path, segments: list[dict], model_name: str, language: str) -> dict:
    now = datetime.now(timezone.utc).isoformat()
    return {
        "exportVersion": 1,
        "exportedAt": now,
        "project": {
            "name": path.stem[:120] or "Untitled transcript",
            "segments": segments,
            "translation": None,
            "translationLanguageId": None,
            "modelId": MODEL_IDS[model_name],
            "languageId": language,
            "metrics": None,
            "createdAt": now,
        },
    }


def run_batch(paths, output_dir, model_factory, model_name="base", device="cpu", compute_type="int8", language=None):
    if model_name.endswith(".en") and language not in (None, "en"):
        raise ValueError("English-only models require --language en or automatic English detection.")
    output_dir = Path(output_dir)
    output_dir.mkdir(parents=True, exist_ok=True)
    failures = []
    successes = []
    model = None
    for position, raw_path in enumerate(paths, 1):
        path = Path(raw_path)
        try:
            if not path.is_file() or path.suffix.lower() not in SUPPORTED_EXTENSIONS:
                raise ValueError("File does not exist or has an unsupported audio extension.")
            safe_stem = re.sub(r"[^\w.-]+", "_", path.stem, flags=re.UNICODE)[:80] or "audio"
            output_stem = f"{position:02}-{safe_stem}"
            targets = {extension: output_dir / f"{output_stem}.{extension}" for extension in ("freescribe.json", "txt", "srt", "vtt")}
            if any(target.exists() or target.is_symlink() for target in targets.values()):
                raise FileExistsError("An output file already exists; choose another output directory.")
            if model is None:
                model = model_factory(model_name, device=device, compute_type=compute_type)
            result, info = model.transcribe(str(path), language=language, task="transcribe")
            segments = []
            for part in result:
                text = str(part.text).strip()
                start, end = float(part.start), float(part.end)
                if not text or not all(math.isfinite(value) for value in (start, end)) or start < 0 or end < start:
                    continue
                segments.append({"index": len(segments), "text": text, "start": start, "end": end})
            detected_language = language or getattr(info, "language", None)
            if detected_language not in LANGUAGE_IDS:
                raise ValueError(f"Detected language {detected_language!r} cannot be imported by FreeScribe; choose --language explicitly.")
            contents = {
                "freescribe.json": json.dumps(project_payload(path, segments, model_name, detected_language), ensure_ascii=False, indent=2),
                **{extension: export_text(segments, extension) for extension in ("txt", "srt", "vtt")},
            }
            written = []
            try:
                for extension, content in contents.items():
                    with targets[extension].open("x", encoding="utf-8") as output:
                        written.append(targets[extension])
                        output.write(content)
            except Exception:
                for target in written:
                    target.unlink(missing_ok=True)
                raise
            successes.append(path)
            print(f"Done: {path.name} -> {output_stem}.freescribe.json")
        except Exception as error:
            failures.append((path, str(error)))
            print(f"Failed: {path.name}: {error}", file=sys.stderr)
    return successes, failures


def main(argv=None):
    parser = argparse.ArgumentParser(description="Transcribe audio locally with CTranslate2 and import results into FreeScribe.")
    parser.add_argument("files", nargs="+", type=Path, help="Audio files to process in order")
    parser.add_argument("--output-dir", type=Path, required=True, help="Directory for transcripts and FreeScribe project files")
    parser.add_argument("--model", choices=MODEL_IDS, default="base")
    parser.add_argument("--language", choices=sorted(LANGUAGE_IDS), help="Spoken language; omit to auto-detect each file")
    parser.add_argument("--device", choices=("cpu", "cuda", "auto"), default="cpu")
    parser.add_argument("--compute-type", choices=("int8", "float16", "float32", "auto"), default="int8")
    args = parser.parse_args(argv)
    try:
        from faster_whisper import WhisperModel
    except ImportError:
        parser.exit(2, "Install the optional local engine first: pip install -r local_engine/requirements.txt\n")
    _, failures = run_batch(args.files, args.output_dir, WhisperModel, args.model, args.device, args.compute_type, args.language)
    return 1 if failures else 0


if __name__ == "__main__":
    raise SystemExit(main())
