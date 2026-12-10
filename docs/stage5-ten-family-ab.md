# Stage 5 — six players, ten backing families: independent 24-take development A/B

**GitHub Actions run:** [48623112027](https://github.com/Pro100Dimka/guitar-chords-app/actions/runs/48623112027), artifact `stage5-guitarset-24-development` includes `paired-results.md`, `paired-event-diagnostics.md`, both scored per-file CSVs. Fixed baseline `29884a6acd71b43b1910a0c977a9da9ee6772a4e`, candidate `66d212f0e556084075a5e804b4e2b811869c9822`.

These **24 full GuitarSet microphone takes are development excerpts**, not 24 independent full studio songs. All six players contribute four takes each, 12 comp + 12 solo, spanning 10 TRAIN backing families and >=8 nominal tempi. The exact MIDI-pitch and ±50 ms one-to-one event matching and official note/bar/duration denominators were unchanged. Ground truth entered evaluation *after* both inferences; not recognition.

| Macro metric | Baseline | Candidate | Difference (pp) |
|---|---:|---:|---:|
| Native pitch/onset F1 | 79.77% | 79.78% | +0.01 |
| Native precision | 74.41% | 74.42% | +0.01 |
| Native recall | 87.25% | 87.27% | +0.02 |
| Native offset recall | 61.58% | 61.60% | +0.02 |
| Saved tab note F1 | 80.00% | 80.02% | +0.01 |
| Saved tab duration recall | 56.26% | 56.30% | +0.04 |
| Correct BPM | 83.33% | 83.33% | 0.00 |
| Barline F1 | 48.14% | 48.14% | 0.00 |

**Event totals:** 3,469 annotated notes, 3,469 is the same for both. For accompaniment (2,492 references), native matches **2,007→2,008**, misses **485→484**, extras **797→797**. For solo (977 references), native matches **905 unchanged**, misses **72 unchanged**, extras **286 unchanged**. Total native matches 2,912→2,913, misses 557→556, extras 1,083 unchanged. The one newly recovered true note is on `02_Jazz1-130-D_comp`, where note F1 changed 72.25→72.58%. The weak pitch-rise events were 1/1 correct on this subset, versus no events baseline. This is the first measurable but *negligible* signal of benefit, far from the 95% target. The two earlier development tests had zero recall improvement and one/two extra notes (documented in `stage5-first-measured-ab.md` and `stage5-six-player-ab.md`).

## Diagnostic error breakdown: after, 24 full takes

These categories are **proximity hypotheses**, not physical-source proof. A predicted octave may be a genuine voice, and a spectral harmonic may coincide with another note.

| Missed acoustic reference, unique categories | Count |
|---|---:|
| Same pitch already competing within tolerance | 6 |
| Same-pitch prediction onset 50–150 ms away | 98 |
| Predicted octave near onset | 85 |
| Nearby ±1 or 2 semitone pitch | 29 |
| No near-time prediction | 338 |
| **Total missed** | **556** |

| Extra predicted notes, unique categories | Count |
|---|---:|
| Same-pitch reference already matched | 3 |
| Same pitch reference 50–150 ms away | 226 |
| Possible +12/+19/+24/+28 semitone harmonic relative to reference | 134 |
| Nearby ±1 or 2 semitone reference | 76 |
| No nearby reference | 644 |
| **Total extras** | **1,083** |

Worst note F1 on `04_SS2-107-Ab_comp`: **63.51%** (51 missed and 157 extra), followed by `04_SS1-100-C#_comp`: **67.26%** (10 missed, 138 extra). Their tab-duration recalls were respectively **22.41% and 25.31%**. Avoid tuning specifically to their names; use them as examples of broader dynamics/strumming challenges, then evaluate on other styles and held-out performers.

## Decisions

1. The weak-pitch-rise option improves native recall by only **one matched note**, not enough to warrant declaring Stage 5 complete or a ≥95% detection result.
2. Prioritize a **different sequence model** (feature-gated experimental Viterbi state tracker), evaluated on the exact same audio via `stage5-hmm-ablation.yml`. The HMM has passed synthetic onset/sustain unit tests but has **not** demonstrated real-audio improvement at time of this document.
3. Preserve the original Basic Pitch production decoder, editor, multitrack, Mute/Solo, and all existing exports. Do not create per-song heuristics.
4. Only after an experimental route passes development A/B should it enter fixed independent **GuitarSet withheld**, **EGSet12/GAPS**, Slakh A/B/C comparison with track labels, user Lumen GP5, and actual Android/iOS resource checks.
