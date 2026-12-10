# Stage 5 — rhythmic errors independently revealed by frozen GuitarSet TEST

Diagnostic-only post-hoc audit of the **frozen, already completed** 120-take GuitarSet TEST comparison [run 48647729069](https://github.com/Pro100Dimka/guitar-chords-app/actions/runs/48647729069). **Do not tune rhythm parameters against these 120 held-out recordings.** Candidate decisions require new development controls and then another genuinely independent corpus.

Dataset: 120 microphone takes, six performers, `BN3`/`Funk3`/`Jazz3`/`Rock3`/`SS3` musical families; 22,980 reference notes. Production candidate `97daa8c`. Barline success is one-to-one within 70 ms of the annotated downbeat. Tempo correct is within ±2% of annotated quarter BPM.

## Error counts with explicit denominators

- **35/120** recordings had **no correctly located barline at all**.
- **31/35** zero-barline recordings nevertheless had correct BPM.
- **30/120** had simultaneously zero barline hits, correct BPM, exact number of detected vs reference bars, and at least 90% meter agreement. This combination **suggests a phase/anchor problem** rather than simply an incorrect note rate, but is NOT proof of a specific musical phase offset: barline timestamp differences must still be inspected.
- Production F1 for downbeats across all 120 takes was only **48.14%**; meter accuracy **92.01%** and correct BPM **82.50%**. The gap makes bar *placement* a first-class task, independent of pitch and note-off.
- Of 21/120 incorrect quarter-note tempos, **3** were ≈2×, **3** ≈1/2×, **6** ≈3/2×, **3** ≈4/3×, and **6** did not fit one of these categories within 2%. This is not just a simple double-time bug; subdivision-group ambiguity also matters.

## Family-specific aggregate (production, n=24 each)

| Family | Zero barline matches | Incorrect BPM | Mean barline F1 | Mean duration recall |
|---|---:|---:|---:|---:|
| BN3 | 7 | 1 | 51.27% | 56.35% |
| Funk3 | 7 | 7 | 41.22% | 59.16% |
| Jazz3 | 8 | 0 | 48.03% | 62.68% |
| Rock3 | 8 | 2 | 42.86% | 56.76% |
| SS3 | 5 | 11 | 57.30% | 55.57% |

The largest confirmed notated-duration failures were in dense accompaniment. For example, one BN3 accompaniment performance produced tab duration recall **11.04%** despite correct BPM, and several SS3/Rock3 accompaniment tracks fell below 35%. This supports a combined onset/polyphony/release/notation investigation, not an assumption that tempo alone causes duration errors.

## Safe next development plan

1. On an explicitly marked TRAIN/dev set, log **per-bar residuals** of the existing beat grid and distinguish whole-beat vs half-beat phase shifts from actual meter/tempo mistakes.
2. Compare alternative downbeat/phase candidates using only observable **audio-derived** accent evidence; do not inject expected BPM or reference downbeat during inference.
3. Freeze the rule, then evaluate newly collected unseen full-song and multi-instrument recordings. Record barline F1 and tempo/meter separately; a higher note F1 is not a proxy for accurate bars.
4. Keep the current production path unchanged until a clear paired gain appears. Do not hardcode named recordings, family-specific rules, or a universal division of BPM above 160.

The reproducible post-inference classification helpers and unit tests are in `scripts/recognition-benchmark/notation_error_audit.py` and `tempo_octaves.py`. Neither helper affects FreeTune recognition.
