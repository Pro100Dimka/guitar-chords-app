# iPhone recognition: source attack correction, 2026-12-14

This is an incremental source-event correction. Musical pulse selection and
overall transcription accuracy remain unresolved. No BPM or note duration is
unconditionally divided by two.

## Frozen device baseline

- Branch: `codex/mobile-audio-import`.
- Installed JS: `502e9636a1bbbc10615efb9b48753c4b727336b4`.
- Native executable: iOS archive built from `eeb00f8bef69889fff0e21f086ecd4ca344c9cf6`.
- Device: iPhone15,2; adaptive source route 3. Full 319.2-second import.
- Native diagnostic JSON SHA256:
  `87ba00685b20a146f5f8a8a6378931662246f34b54dd05dfd772d4a8d38b6681`.
- Audio SHA256:
  `7b9af6b10925d7b46446ec38af1bb5a5010951163e1922597ddd0601a033edda`.
- GP5 SHA256:
  `7c29e1cd7b0fddc6df1f6931b13e99405f0359a4b36a5c06db321cd36462a11f`.

Model files are unchanged: Basic Pitch `nmp.nnef.tar`
`274e46d8b4eec2d6a9da1d52d60744feb7f7dfdf6207dc12db10f5ddd9f3416f`,
`source-masks.txt` `00a8fd83e7696a26782941f7df3c70f4a0cb728516ec5128f704ed41d6f38480`,
`spatial-masks.txt` `babae48a867533109ea70d0cf5d9466386d8aa86ce438b2c3b7c13d7f93b3988`,
`lateral-voice.txt` `480cb1b3245059742c2307868d0f32c353f4a69e0cf3ea3bc028557ba705fc06`.

The capture contains native output, source selection, accepted and playable
events, rhythm clock, grouped attacks, articulation, duration/voice results and
final tablature. Its manifest is complete with no write errors. The two saved
device songs equal the captured final tablature. Historical JS replay equals
that tablature, including the score obtained through submission, SQLite and
reopening. This establishes parity **from native JSON onward**, not equivalence
between desktop audio decoding and the Swift decoder/resampler.

The GP5 has 81 measures, three named tracks (Voice, Guitar, Strings), no repeats
or capo, D-standard guitar tuning and a late tempo change from 70 to 25.
Voice and Strings rest in its first measure. Track count is not guitar count.
Pitch matching here does not credit or validate string/fret selection.

## Causal first-measure trace

| Error | First responsible stage | Correction |
| --- | --- | --- |
| G4 beside the first G2 | Native pitch head, retained after lateral projection | Recheck weak octave/fourth-harmonic heads against restored fundamental evidence; preserve independent attacks, strong upper notes and longer tails |
| Premature Bb3 beside G2 | Lateral recovery moves 5.732971 to 5.663311 seconds | A trusted phrase cannot promote every sustained pitch into an attack; a corroborating view that hears the pitch without its attack can veto that promotion |
| G3 beside the third F4 | Native head during held G2 | Require stationary, unplucked source evidence before suppressing a weak harmonic inside a held fundamental |
| Second Bb3 beside the third F4 | Side stream splits a continuous Bb3 at 6.1161 seconds | Merge only with weak physical excitation, a different-string pluck, continuous corroboration and a later independent same-pitch attack |
| Single picking receives `strum` | Articulation sees the false multi-note group | Correct the upstream events; the first three groups become G2, Bb3, F4, classified as arpeggio/arpeggio/picking |

The fragment correction extends the existing bass-only case using physical and
cross-view evidence. It preserves a same-pitch repluck with its own excitation.
Acoustic attack/release fields remain separate from written duration. Suppression
does not run across already separated independent guitar parts.

## Fixed comparison

Alignment is fitted once to baseline acoustic events for GP5 measures 1–8:
`audio_seconds = 5.684156994377831 + 1.0464495075315483 * GP_seconds`.
It is never refitted for the candidate. This gives an initial musical quarter
tempo of 66.89286; the detector still chooses 133.643745.

Same-pitch attack windows are 50 ms, written-duration tolerance is 1/48 quarter,
barline tolerance is 70 ms. Matching consumes each reference and prediction
once. Acoustic-time and written-time comparisons are separate. Per-bar reports
reuse the global assignment. A correct attack is identified by reference event,
so losing one and recovering another cannot conceal a regression.

| GP measure | Matched before/after | Extra before | Extra after |
| --- | --- | --- | --- |
| 1 | 12 / 12 | 15 | 11 |
| 2 | 9 / 9 | 17 | 16 |
| 3 | 16 / 16 | 15 | 15 |
| 4 | 14 / 14 | 11 | 10 |
| 5 | 11 / 11 | 15 | 15 |
| 6 | 8 / 8 | 18 | 17 |
| 7 | 13 / 13 | 17 | 17 |
| 8 | 14 / 14 | 9 | 9 |

Across these eight measures: 128 reference attacks, 97 matched and 31 missed
before and after; extras 117 → 110; previously correct attacks lost **0**;
written quarter durations corrected **0**. The first three gesture durations
become regular 12-tick values with separate ringing tails, but the wrong pulse
still makes them eighths rather than the GP sixteenths. This is not a completed
duration fix.

The entire recording is replayed and saved, not just eight measures. However,
the initial affine alignment is not validated for late sections, so its global
and late-section note scores must not be presented as transcription accuracy.
Late arrangement/tempo alignment, pulse selection, remaining durations, tuning,
guitar/vocal separation and independent multitrack accuracy remain open.

## Independent check

Development: six complete GuitarSet takes, players 0–2. Held-out: six complete
GuitarSet takes, players 3–5, and EGSet12 takes 01, 04, 09. These are independent
of Lumen and this correction, but were available in prior project validation.
Each is processed as original mono and as controlled stereo panning of the same
performance; 30 inputs are **15 recordings**, not 30 independent songs. All
original reference notes are retained, including out-of-fret-range notes.

Native route-3 packets and references are checksummed before comparison. No GP
or corpus reference enters recognition. Desktop decoding differs from iOS, so
this checks JS regressions on independent native packets, not device parity.

Development extras removed: **5**, correct attacks lost/recovered: **0 / 0**.
Held-out extras removed: **7**, correct attacks lost/recovered: **0 / 0**.
Every before/after score equals its saved and reopened form. These physical
note annotations do not establish correct written note lengths. This corpus
does not validate dense vocal/full-band source rejection.

## Reproduction

Use a complete diagnostic directory from the installed baseline:

```text
python scripts/recognition-benchmark/replay_capture.py --capture <device-run> --baseline 502e963 --output <output> --reference <aligned-reference.json> --alignment <frozen-alignment.json>
```

The command checks historical replay against the actual device final score,
checks baseline/candidate save/reopen identity and frozen input checksums, records
the application source digest, saves both scores and candidate diagnostic stages,
then evaluates with the same reference. It never switches branches. The optional
reference is loaded only after both imports complete.

Targeted checks: 30 Jest tests across source evidence, fragment handling and
diagnostics; four fixed-metric tests; end-to-end pickup clock tests covering
isolated and regular pickup attacks plus valid 3/4. Types pass; application
ESLint passes. The rejected-grid cases stay explicitly unmetered after save and
reopen, instead of silently fabricating a regular 4/4 clock. No new native engine
is implied by these JS-only corrections.
