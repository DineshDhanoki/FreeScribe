# Privacy

FreeScribe's Browser Whisper option processes recordings locally in the browser. The optional WhisperS2T local service sends only audio selected for that option to a process bound to `127.0.0.1` on the same computer. The application does not send audio to a FreeScribe-hosted backend.

Important limitations:

- Model files are downloaded from the model hosting infrastructure used by Transformers.js.
- WhisperS2T downloads its own model files on first use. The local service writes each selected upload to a temporary file for transcription and deletes it after processing. Its connection token remains in tab memory only. The service accepts only explicitly allowed browser origins and requires that token.
- Cancelling a local request stops the browser waiting for it; a transcription already running in the local service may continue to completion.
- The browser may cache downloaded model files locally.
- Browser extensions, compromised dependencies, and the hosting environment are outside FreeScribe's control.
- Users must obtain appropriate consent before recording another person.
- Do not use this prototype for regulated or sensitive workloads until it has undergone a formal security and compliance review.
- When the user chooses “Save locally,” transcript data is stored in the browser's IndexedDB on that device.
- The Projects menu provides explicit deletion of saved local transcripts.
- The Projects menu also provides an explicit, confirmation-gated control to delete all saved local projects.
- The Projects menu provides a separate, confirmation-gated best-effort control to clear downloaded model files; models are downloaded again when needed.
- Deleting projects removes transcript, translation, model metadata, language metadata, and performance metadata from the FreeScribe IndexedDB store. Model-cache cleanup is a separate operation because the runtime owns those browser cache entries.
- The persistence layer uses an explicit schema and does not intentionally store source audio, arbitrary caller fields, or file objects with saved projects.
- Project backups are user-triggered JSON exports containing transcript/project metadata only; source audio is not included. Imports are sanitized and saved as a new local project.
- Saved records include an explicit schema version so future retention or migration changes can be audited.
- After a successful transcription, the active source `File`/recorded `Blob` reference is released from application state; failed or cancelled runs retain it temporarily so the user can retry without re-uploading.
- Audio uploads are bounded by a 200 MB size limit in both modes. Browser Whisper also checks the decoded duration against a 30-minute limit. The local service does not currently enforce a duration limit.
- Microphone recordings automatically stop at the same duration limit and release their media tracks.

## Keeping a copy of your work

Local saves are not synced or permanent. They belong to this site in this browser profile.
Storage limits vary; clearing site data, browser eviction, or ending a private session can remove projects.
Keep a separate JSON backup of important work. If saving fails, stay on the page and choose
**Download project backup** to keep the current edits without audio. After storage is available,
use **Projects → Import project backup** to restore a new copy (up to 5 MiB). Keep the original
audio separately. Unreadable or newer project records are left in place; try a newer version
of FreeScribe before clearing any site data.
