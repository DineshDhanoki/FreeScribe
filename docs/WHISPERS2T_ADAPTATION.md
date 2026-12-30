# WhisperS2T adaptation assessment

FreeScribe can use the MIT-licensed [WhisperS2T-reborn engine](https://github.com/BBC-Esq/WhisperS2T-reborn) without copying code from the [WhisperS2T-transcriber desktop application](https://github.com/BBC-Esq/WhisperS2T-transcriber). The desktop application's repository did not declare a license when this assessment was made. This integration calls the documented engine API from FreeScribe's own local CLI.

| Observed desktop workflow | FreeScribe coverage in this change |
| --- | --- |
| Select multiple files or scan a folder | Browser multi-file selection; local CLI accepts files and folders, with optional recursive scan |
| Batch transcription with VAD and audio chunk batch size | Local WhisperS2T engine calls `transcribe_with_vad` with a configurable batch size; browser batch uses its existing Whisper worker |
| Choose model, language, device, and precision | Local CLI exposes Tiny/Base, explicit language, CPU/CUDA, and compute type; browser keeps its own Tiny/Base settings |
| Transcribe or translate speech to English | Local WhisperS2T engine supports both tasks; browser retains its separate NLLB text translation |
| Save TXT, SRT, VTT, or JSON | Browser exports those formats and ZIP; local CLI saves TXT/SRT/VTT plus a FreeScribe-importable JSON project |
| Desktop GUI, hotkeys, recording controls, clipboard, and local API | FreeScribe keeps its browser recording/editor; desktop hotkeys, clipboard automation, and server API are not implemented |

The browser and local engine do not share an inference process. A user runs the local CLI, then imports a `.freescribe.json` project through FreeScribe's existing Projects menu. This is an explicit handoff, not a one-click engine switch. It keeps the browser version usable without a Python installation or a local server.

## Checks required before release

1. Run consented real-world recordings through both task modes on supported CPU and CUDA systems.
2. Import the resulting project in FreeScribe; check timestamps, editing, subtitles, and translation.
3. Measure cold model download, warm processing time, memory, and accuracy against FreeScribe's browser engine on the same recordings.
4. Confirm model and platform guidance, including CUDA requirements and the behavior of empty or unsupported files.

The adapter was also run with `whisper-s2t-reborn==1.8.0`, PyTorch 2.15.0, the Tiny model, and CPU `float32` on an Apple Silicon Mac. A synthetic speech recording produced a timed transcript with the expected words, and FreeScribe's `parseProjectTransfer` accepted the generated project. A silence fixture correctly produced no transcript. This confirms one real CPU path, not translation quality, other platforms, CUDA, long recordings, or real-world accuracy. PyTorch 2.16.0 failed at VAD initialization because it removed `torch.jit.load`; the requirements therefore constrain PyTorch below 2.16.
