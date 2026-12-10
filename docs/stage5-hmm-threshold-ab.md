# Stage 5 — HMM onset-threshold experiment: measured negative result

[GitHub Actions run 48626148130](https://github.com/Pro100Dimka/guitar-chords-app/actions/runs/48626148130), artifact `stage5-hmm-reattack-24-diverse-guitarset`.

Compared original **frozen Viterbi** `7d8fd0b96c600e92971704770e8caa52407f0de5` with revised decoder `c88f386c6abd23862a118011da18d9cb7f13b18a` on exactly the same 24 GuitarSet TRAIN microphone takes (six players, ten backing families, comp/solo). Used the same TypeScript score adapter and unmodified official ±50ms onset, exact-MIDI, offset and duration evaluators. Annotations were held out of inference.

Revised experimental code changed onset admissibility from **0.55→0.50** and minimum pitch activity from **0.40→0.35**, but kept the same temporal Viterbi path. This was a generic baseline threshold alignment, not a song-specific patch.

| Macro metric | Frozen Viterbi | Softer threshold | Change (pp) |
|---|---:|---:|---:|
| Native precision | 78.14% | 75.45% | **-2.70** |
| Native recall | 85.47% | 86.05% | +0.58 |
| Native note F1 | **80.99%** | 79.72% | **-1.28** |
| Native offset recall | 60.10% | 59.51% | -0.59 |
| Tab precision | 80.62% | 77.51% | -3.11 |
| Tab recall | 84.33% | 85.35% | +1.02 |
| Tab note F1 | **81.78%** | 80.57% | **-1.21** |
| Tab duration recall | 57.20% | 57.00% | -0.19 |
| Correct BPM | 83.33% | 83.33% | 0.00 |
| Barline F1 | 48.14% | 48.14% | 0.00 |

Native event counts for the same 3,469 annotated notes: **2,813→2,842** matched (29 recovered), **656→627** missed, but **853→1,019** extras (166 new). Tab counts: matches **2,765→2,810**, misses **704→659**, extras **738→917**. A marginal recall gain did not compensate for the surplus false events. The new revision is **rejected as a replacement for the original research HMM** and cannot enter the production Android/iOS decoder.

## Follow-up hypothesis, without fitting a specific title

Do not lower the absolute onset threshold globally. Instead allow a *borderline* learned onset only when a **second independent observation** corroborates a new pluck: a sufficiently large rise in the model's pitch-activity head around that instant. Both heads must agree. Preserve strong onset events unconditionally and all original notes on ambiguous pitches. Test in a separate feature-gated research comparator against frozen HMM and locked split before enabling anything in the shipping path.

No evidence of achieving ≥95% note F1/recall, offset or duration accuracy. No withheld-test or studio-mix generalization claims.
