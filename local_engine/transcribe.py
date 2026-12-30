"""Optional local WhisperS2T or faster-whisper transcriber for FreeScribe projects."""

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


def project_payload(path: Path, segments: list[dict], model_name: str, language: str, task: str = "transcribe") -> dict:
    now = datetime.now(timezone.utc).isoformat()
    return {
        "exportVersion": 1,
        "exportedAt": now,
        "project": {
            "name": (path.stem + (" (English speech translation)" if task == "translate" else ""))[:120] or "Untitled transcript",
            "segments": segments,
            "translation": None,
            "translationLanguageId": None,
            "modelId": MODEL_IDS[model_name],
            "languageId": language,
            "metrics": None,
            "createdAt": now,
        },
    }


def scan_inputs(paths, recursive=False):
    """Expand folders in stable order without processing the same file twice."""
    found = []
    seen = set()
    for raw_path in paths:
        path = Path(raw_path)
        if not path.is_dir():
            # Keep explicit bad paths so run_batch reports each failure and exits nonzero.
            resolved = path.resolve()
            if resolved not in seen:
                seen.add(resolved)
                found.append(path)
            continue
        candidates = sorted(path.rglob("*") if recursive else path.iterdir())
        for candidate in candidates:
            if not candidate.is_file() or candidate.suffix.lower() not in SUPPORTED_EXTENSIONS:
                continue
            resolved = candidate.resolve()
            if resolved not in seen:
                seen.add(resolved)
                found.append(candidate)
    return found


def transcribe_segments(model, path, language, task="transcribe", engine="whisper-s2t", batch_size=16):
    """Return FreeScribe segments and their spoken language from one local engine call."""
    if engine == "whisper-s2t":
        batches = model.transcribe_with_vad(
            [str(path)], lang_codes=[language], tasks=[task], initial_prompts=[None], batch_size=batch_size,
        )
        result = batches[0] if batches else []
        detected_language = language
    else:
        result, info = model.transcribe(str(path), language=language, task=task)
        detected_language = language or getattr(info, "language", None)
    segments = []
    for part in result:
        text = str(part.get("text", "") if isinstance(part, dict) else part.text).strip()
        start = float(part.get("start_time", 0) if isinstance(part, dict) else part.start)
        end = float(part.get("end_time", start) if isinstance(part, dict) else part.end)
        if not text or not all(math.isfinite(value) for value in (start, end)) or start < 0 or end < start:
            continue
        segments.append({"index": len(segments), "text": text, "start": start, "end": end})
    if not segments:
        raise ValueError("No speech found; no output written.")
    if detected_language not in LANGUAGE_IDS:
        raise ValueError(f"Detected language {detected_language!r} cannot be imported by FreeScribe; choose --language explicitly.")
    return segments, ("en" if task == "translate" else detected_language)


def run_batch(paths, output_dir, model_factory, model_name="base", device="cpu", compute_type="int8", language=None, engine="faster-whisper", batch_size=16, task="transcribe"):
    if model_name.endswith(".en") and language not in (None, "en"):
        raise ValueError("English-only models require --language en or automatic English detection.")
    if model_name.endswith(".en") and task == "translate":
        raise ValueError("English-only models cannot translate speech to English.")
    if engine == "whisper-s2t" and not language:
        raise ValueError("WhisperS2T requires an explicit spoken language.")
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
            segments, output_language = transcribe_segments(model, path, language, task, engine, batch_size)
            contents = {
                "freescribe.json": json.dumps(project_payload(path, segments, model_name, output_language, task), ensure_ascii=False, indent=2),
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
    parser.add_argument("files", nargs="+", type=Path, help="Audio files or folders to process in order")
    parser.add_argument("--output-dir", type=Path, required=True, help="Directory for transcripts and FreeScribe project files")
    parser.add_argument("--engine", choices=("faster-whisper", "whisper-s2t"), default="faster-whisper")
    parser.add_argument("--recursive", action="store_true", help="Search input folders recursively")
    parser.add_argument("--model", choices=MODEL_IDS, default="base")
    parser.add_argument("--language", choices=sorted(LANGUAGE_IDS), help="Spoken language; omit to auto-detect each file")
    parser.add_argument("--task", choices=("transcribe", "translate"), default="transcribe", help="Translate speech to English or transcribe in its original language")
    parser.add_argument("--batch-size", type=int, default=16, help="WhisperS2T audio chunk batch size (1-200)")
    parser.add_argument("--device", choices=("cpu", "cuda", "auto"), default="cpu")
    parser.add_argument("--compute-type", choices=("int8", "float16", "float32", "bfloat16", "auto"), help="Defaults to int8 for faster-whisper or float32 for WhisperS2T on CPU")
    args = parser.parse_args(argv)
    if not 1 <= args.batch_size <= 200:
        parser.error("--batch-size must be between 1 and 200")
    if args.model.endswith(".en") and args.task == "translate":
        parser.error("English-only models cannot run the translate task")
    if args.engine == "whisper-s2t" and not args.language:
        parser.error("--language is required with --engine whisper-s2t")
    if args.engine == "whisper-s2t" and args.device == "auto":
        parser.error("Choose --device cpu or cuda with --engine whisper-s2t")
    compute_type = args.compute_type or ("float32" if args.engine == "whisper-s2t" and args.device == "cpu" else "float16" if args.device == "cuda" else "int8")
    if args.engine == "whisper-s2t" and args.device == "cpu" and compute_type != "float32":
        parser.error("WhisperS2T on CPU requires --compute-type float32")
    inputs = scan_inputs(args.files, args.recursive)
    if not inputs:
        parser.error("No supported audio files found")
    try:
        if args.engine == "whisper-s2t":
            import whisper_s2t

            def model_factory(name, device, compute_type):
                return whisper_s2t.load_model(model_identifier=name, device=device, compute_type=compute_type)
        else:
            from faster_whisper import WhisperModel
            model_factory = WhisperModel
    except ImportError:
        requirement = "requirements-whisper-s2t.txt" if args.engine == "whisper-s2t" else "requirements.txt"
        parser.exit(2, f"Install the selected local engine first: pip install -r local_engine/{requirement}\n")
    _, failures = run_batch(inputs, args.output_dir, model_factory, args.model, args.device, compute_type, args.language, args.engine, args.batch_size, args.task)
    return 1 if failures else 0


if __name__ == "__main__":
    raise SystemExit(main())
