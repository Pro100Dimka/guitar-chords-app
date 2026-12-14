# Stage 5 — Viterbi neural-activity event tracker, first real-audio A/B

**Independent GitHub Actions run** [48624254162](https://github.com/Pro100Dimka/guitar-chords-app/actions/runs/48624254162), artifact `stage5-hmm-24-diverse-guitarset`. Both engines were compiled from **the same Git SHA** `7d8fd0b96c600e92971704770e8caa52407f0de5`, using the normal `offline-chords` native decoder and the optional `experimental-note-hmm` feature respectively. The exact same 24 complete GuitarSet TRAIN mic takes (6 players, 10 backing families; 12 comp / 12 solo, >=8 nominal tempi), independent JAMS references, app TS adapter, timestamps and official ±50ms one-to-one scorer were used. Reference labels did not enter inference. The original Basic Pitch weights and source separation were unchanged.

**Research-only feature.** This is a temporal Viterbi decoder over the existing Basic Pitch pitch-activity and onset heads, *not* an independently trained three-head neural model or measured commercial mobile solution. Android/iOS production still use the original note decoder.

| Macro metric | Production decoder | Viterbi | Change (percentage points) |
|---|---:|---:|---:|
| Native pitch/onset precision | 74.42% | 78.14% | +3.73 |
| Native pitch/onset recall | 87.27% | 85.47% | **-1.80** |
| Native pitch/onset F1 | 79.78% | 80.99% | +1.21 |
| Native joint release recall | 61.60% | 60.10% | **-1.50** |
| App tab note precision | 75.53% | 80.62% | +5.09 |
| App tab note recall | 86.33% | 84.33% | **-2.00** |
| App tab note F1 | 80.02% | 81.78% | +1.76 |
| App tab-duration recall | 56.30% | 57.20% | +0.90 |
| Correct BPM | 83.33% | 83.33% | 0.00 |
| Barline F1 | 48.14% | 48.14% | 0.00 |

The gain in F1 comes from **reducing extras more than it loses matched notes**. On **3,469** annotated attacks, native matched attacks went **2,913→2,813** (100 lost), misses **556→656** (100 increased), extras **1,083→853** (230 fewer). Source breakdown:
- Accompaniment: 2,492 reference, native matches 2,008→1,913 (95 lost); misses 484→579; extras 797→619 (178 fewer).
- Solo: 977 reference, native matches 905→900 (5 lost); misses 72→77; extras 286→234 (52 fewer).

Examples for investigation, **not song-name rules**: `01_Funk2-119-G_comp` loses 38 matched attacks but removes 31 extra predictions, reducing its native F1 80.71→76.58%. Other notes and timings remain variable. Some tracks gained F1 through fewer false positives, e.g. `05_BN1-147-Gb_comp` 79.65→84.79% while keeping its matches.

Post-inference only HMM diagnostic report shows 83 missed attacks within 50–150ms of a same-pitch prediction, 96 near-time octave, 442 with no close prediction; 80 extras near possible harmonic relatives, 217 near delayed same-pitch truth and 478 with no nearby reference. **These are associations, not proven source causes.**

## Linux-host processing cost (not phone latency)

The same GitHub Actions job logged a cumulative **41.142 s** of native-analyzer elapsed time for the standard decoder and **43.226 s** for the experimental Viterbi decoder across **710.416 s** of audio (24 takes). Sum-of-call real-time factors: **0.05791** vs **0.06085**, respectively. The experimental change increased summed native elapsed time by about **5.1%** on that CI host. Per-file processes ran concurrently with three workers and include native initialization; these figures are *host diagnostic only*, not RAM or speed on Android/iOS, and are not a controlled CPU-cycle benchmark.

## Decision and next experiment

**Do not replace production**: the +1.76 pp tab F1 is promising but the -2 pp recall and -1.50 pp release recall are unacceptable for the user's ≥95% recall/duration goal. Keep the baseline pipeline, multitrack, Mute/Solo and all export functionality unchanged.

The next frozen development experiment tests a **generic, label-independent recall recovery**: lower experimental candidate onset admissibility from 0.55 to the production decoder's already-established 0.50 and minimum pitch activity from 0.40 to 0.35, while retaining the Viterbi temporal model. This is not a special rule for any recording. Compare frozen initial experimental SHA `7d8fd0b` to the revised feature build using `stage5-hmm-reattack-ablation.yml` with all 24 mic takes. Reject any change that inflates false positives or further reduces generalization. Locked GuitarSet TEST, EGSet12, GAPS, Slakh/multiguitar mixes, independent user GP5, and **physical-device** Android/iOS timings remain untested for this experimental engine.
