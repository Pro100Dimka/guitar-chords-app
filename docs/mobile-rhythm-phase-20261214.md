# Mobile rhythm phase correction — 14 December 2026

Branch: `codex/mobile-audio-import`. Baseline application HEAD:
`f680ce7eac86956b3eb47a76afbdcb87632e82bd` (the intervening commits after
`d9ee206` include existing interface, metronome, notation and playback-scroll
changes). No changes to `main`.

## Reproduced defects and change

The coherent pulse estimator multiplied all evidence at the first attack's
phase by up to 3.5. It also allowed the recording's right edge to reset an
otherwise supported phase to that first attack. Both mechanisms can turn an
offbeat pickup into the pulse. The first attack now contributes one bounded
observation, and the file edge no longer overrides that evidence.

The measure decoder charged a pickup an initialization penalty derived from
pulse uncertainty, up to 20.32 score units. Uncertain periodicity does not
establish that the first attack is a downbeat. This prior now contributes
only a bounded initial accent. Meter alternatives and their acoustic scores
remain in the decoder; there is no forced 4/4 or tempo division.

Two regression cases failed before the change: an offbeat introduction with
repeated stronger pulse evidence, and a strong initial pickup followed by
3/4, 4/4 and 5/4 phrases. All 15 rhythm tests pass with the change. These are
algorithm checks, not a mobile audio quality benchmark.

The app also accepted a grid whose first beat was later than an observed
pickup, then clamped that earlier attack to tick zero. `transcriptionClock`
now checks leading acoustic coverage as well as trailing coverage, allowing
only the existing short onset-jitter tolerance. An unsupported clock falls
back to the existing note-based clock or unmetered representation, retaining
the acoustic times. A high rhythm confidence cannot bypass this check.
The new reproducer failed first; the clock and adjacent quantization tests
pass (25 tests), as do TypeScript and the changed production file's linter.
The test directory is outside the repository's ESLint configuration.

## Full-recording diagnostic and limits

Inputs found locally: `E:/Музыка/Lumen - Гореть.mp3` and
`C:/Users/YOJIK/Downloads/lumen-goret.gp5`. The GP5 contains Voice (program 26,
403 notes), Guitar (25, 1,643 notes), Strings (49, 67 notes), 81 measures,
4/4, tuning D G C F A D, no capo or repeats, initial tempo 70 and a late
tempo automation to 25. Instrument programs alone do not establish that
Voice is another guitar. Reference data was never passed to inference.

The complete 319.2-second audio was processed before and after the patch
through the shared native route 3 using `stereo_probe.py`, then through
`score.cjs` and the application's submit/reopen code. Both versions return
1,917 acoustic events, 176 measures, tempo 133.834515, periodicity confidence
0.2506 and separation mixWeight 0.168. Their native grids and acoustic events
are identical. The resulting notation survives save/reopen unchanged.
**This patch has not improved the measured Lumen result.** It fixes the
reproduced phase cases, not the recording's unstable pulse or octave choice.

This is a desktop diagnostic, not iPhone parity: the helper uses FFmpeg
resampling and lacks the production Swift high-pass side view and preferred
channel selection. The GP5/audio arrangement and performance-time mapping
have not yet been validated. A bar-count comparison alone would be invalid.
Vocal rejection, independent guitar separation, notation-duration accuracy,
and export stability have not been newly verified or claimed improved.

Raw evidence, original/reopened notation, native build logs and failed/passing
regression logs are under `D:/CodexTemp/freetune-recognition-20261214/`.
The embedded model remains Basic Pitch NNEF SHA-256
`274e46d8b4eec2d6a9da1d52d60744feb7f7dfdf6207dc12db10f5ddd9f3416f`,
tract 0.23.9, with unchanged separator weights and route parameters.

Per the owner's updated instruction, no broad corpus or platform test suite
was run. The iPhone IPA is an intermediate build for owner testing; the
overall transcription-quality task remains incomplete.
