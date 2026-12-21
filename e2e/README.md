# Cross-platform application audit

## Android recording interrupted during startup

1. In a test library, save one take and note its name and size. Open My recordings again.
2. Tap Start recording and immediately press Home. Return to FreeTune. Exercise both orderings of microphone startup and pause.
3. If the module emits `processing` before `startTake` rejects, verify that it emits a terminal `error` for the same path. The failed take must disappear without closing and reopening the sheet.
4. Check the list against the app's performances directory. The original take must remain playable and unchanged. Start and stop a fresh take and verify that it becomes playable.

## Android local analysis regression (debug build)

1. Create a valid silent WAV with `ffmpeg -f lavfi -i anullsrc=r=44100:cl=stereo -t 5 silence.wav` and copy it to the test device's Downloads folder.
2. Start `adb logcat -T 1 -s FreeTuneStems:I FreeTuneScore:E`. In Library, choose Create Song → Recognize chords → Recognize on this device and select the WAV.
3. Verify that separation reaches 220500/220500 frames and the Python analysis error is logged as `AudioAnalysisFailed`. Fail if the log reports `AudioDecodeFailed` or a song is created.
4. Retry with a recording containing a clear guitar part. Verify that the editor opens and the saved tablature reopens from Library.

## Paired release passes

One **paired pass** means the same numbered end-to-end journey on both an installed Android release APK and a self-contained iPhone simulator release app. Each starts with cleared application data, exercises the tuner, Play, tablature editing and practice, song creation/editing/favorites/search, native recording and playback, restart/persistence, deletion, recognition routes/file picker cancellation, settings and guide. It reopens the saved tablature at the end. Inputs vary by pass.

The pilot on each platform must pass before the 20 x 50 batches per platform can start. Pilots are numbered zero and are not counted. A failed assertion stops its batch; the matrix stops on the first failure. Each numbered success requires Maestro to exit successfully and emit a nonempty, passing JUnit report. Only a pair of successes on the same SHA counts as one complete cross-platform pass. The final ledger verifier requires all 1,000 pairs and rejects duplicates.

This is an emulator/simulator UI campaign, not a claim of exhaustive paths or physical-device verification. It does not make real purchases or repeatedly query live recognition/chord/lyrics services, and does not establish microphone fidelity or speaker latency on hardware. Existing CI checks cover additional parsers, database transactions, native methods and live recognition smoke tests. An infrastructure or selector failure must be distinguished from a product defect before changing the product.

The audit is intentionally triggered only by audit-file changes on the dedicated audit branch, not ordinary main pushes or every code edit. Standard hosted runners and the local Maestro CLI are used; no paid device service is configured. The matrix is gated by the two pilot results. See GitHub Actions artifacts for logs, failed-step screenshots, JUnit reports and the per-pass ledger. Do not claim completion from a planned or interrupted run.
