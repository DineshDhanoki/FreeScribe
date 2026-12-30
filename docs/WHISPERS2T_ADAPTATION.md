# WhisperS2T adaptation assessment

FreeScribe can use the MIT-licensed [WhisperS2T-reborn engine](https://github.com/BBC-Esq/WhisperS2T-reborn) without copying code from the [WhisperS2T-transcriber desktop application](https://github.com/BBC-Esq/WhisperS2T-transcriber). The desktop application's repository did not declare a license when this assessment was made. This integration calls the documented engine API from FreeScribe's own local CLI.

| Observed desktop workflow | FreeScribe coverage in this change |
| --- | --- |
| Select multiple files or scan a folder | Browser multi-file selection; local CLI accepts files and folders, with optional recursive scan |
| Batch transcription with VAD and audio chunk batch size | In-app local engine calls `transcribe_with_vad` with a configurable chunk batch size; files still run sequentially; browser engine keeps its existing worker |
| Choose model, language, device, and precision | Local CLI exposes Tiny/Base, explicit language, CPU/CUDA, and compute type; browser keeps its own Tiny/Base settings |
| Transcribe or translate speech to English | In-app local engine offers both tasks; browser retains its separate NLLB text translation |
| Save TXT, SRT, VTT, or JSON | In-app local results use the existing editor and exports, including batch ZIP; CLI saves TXT/SRT/VTT plus a FreeScribe-importable JSON project |
| Desktop GUI, hotkeys, recording controls, clipboard, and local API | FreeScribe keeps its browser recording/editor; desktop hotkeys, clipboard automation, and server API are not implemented |

The browser and local engine do not share an inference process. The in-app WhisperS2T option sends only user-selected audio to an opt-in loopback service protected by an exact origin check and a one-time token. The service returns timed segments to FreeScribe's editor. The CLI and project import workflow remain available. Browser Whisper remains usable without Python or a local server.

## Checks required before release

1. Run consented real-world recordings through both task modes on supported CPU and CUDA systems.
2. Test the in-app local service with real recordings, including timestamps, editing, subtitles, batch error recovery, and translation.
3. Measure cold model download, warm processing time, memory, and accuracy against FreeScribe's browser engine on the same recordings.
4. Confirm model and platform guidance, including CUDA requirements and the behavior of empty or unsupported files.

The CLI adapter and loopback service were run with `whisper-s2t-reborn==1.8.0`, PyTorch 2.15.0, the Tiny model, and CPU `float32` on an Apple Silicon Mac. An English synthetic speech recording produced a timed transcript with the expected words through both paths. A real Chromium session connected to the real local service and displayed that transcript in FreeScribe's editor. FreeScribe's `parseProjectTransfer` also accepted the CLI project. A silence fixture correctly produced no transcript. A real recorded English speech clip from [OpenAI Whisper's test set](https://github.com/openai/whisper/blob/main/tests/jfk.flac) produced the expected passage. A Hindi synthetic speech fixture exercised the speech-to-English task with Tiny and Base, but both outputs misrecognized the project name and sentence meaning. This confirms the task runs, not that translation quality is acceptable. Other platforms, CUDA, long recordings, and broader real-world accuracy remain unverified. PyTorch 2.16.0 failed at VAD initialization because it removed `torch.jit.load`; the requirements therefore constrain PyTorch below 2.16.
