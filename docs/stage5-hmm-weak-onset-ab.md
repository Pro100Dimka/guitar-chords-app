# Stage 5 — independent corroboration of weak Viterbi onsets

**Completed, measured real-audio A/B:** [GitHub Actions 48628265694](https://github.com/Pro100Dimka/guitar-chords-app/actions/runs/48628265694), archived artifact `stage5-hmm-weak-attack-24-diverse-guitarset`.

Frozen HMM baseline `7d8fd0b96c600e92971704770e8caa52407f0de5` vs revised event model `4f04892dedbc03c5b60ee4faedb83da29db07783`. Native model, 50-ms exact MIDI onset matcher, app TypeScript score path and the same **24 complete GuitarSet TRAIN microphone takes** were used without changing any labels, song/tuning lookup or evaluation tolerance. Six performers, ten backing families, accompaniment and solo. This is a **development** result, NOT a sealed withheld result or a full studio-song benchmark.

Revised model retains 0.55 strong-onset threshold. A borderline 0.50–0.55 onset is accepted **only if the independent Basic Pitch pitch-activity head rises again in nearby source frames**. We did not globally lower the threshold to 0.50: that previous independent experiment added 166 extras for only 29 recovered notes.

| Frozen development metric | HMM baseline | Corroborated weak onsets | Delta (pp) |
|---|---:|---:|---:|
| Native pitch/onset precision | 78.14% | 78.13% | -0.02 |
| Native pitch/onset recall | 85.47% | 85.50% | +0.03 |
| Native pitch/onset F1 | 80.99% | 81.00% | +0.01 |
| Native joint release recall | 60.10% | 60.16% | +0.06 |
| App tab onset precision | 80.62% | 80.60% | -0.03 |
| App tab onset recall | 84.33% | 84.59% | +0.26 |
| App tab onset F1 | 81.78% | 81.89% | +0.11 |
| App tab written-duration recall | 57.20% | 57.46% | +0.26 |
| Correct BPM | 83.33% | 83.33% | 0.00 |
| Downbeat F1 | 48.14% | 48.14% | 0.00 |

Exactly **3,469 reference notes** in both revisions. Native: 2,813→2,815 correct, 656→654 missed, 853→854 extras. Tab: 2,765→2,773 correct, 704→696 missed, 738→740 extras. New native true positives came from two different accompaniment excerpts; the single added native false positive came from a solo excerpt. Seven complete takes changed their exported score event matching; the other 17 had no count difference. These are small, sample-specific changes; they are not causal proof of a universal improvement.

**Decision:** keep research decoder behind `experimental-note-hmm` Cargo feature. Do not replace the production decoder based on +0.11 pp development F1. Perform a **single frozen independent all-120 GuitarSet TEST evaluation** across 29884a6, production candidate and HMM ([workflow](https://github.com/Pro100Dimka/guitar-chords-app/actions/workflows/stage5-heldout-guitar-comparison.yml)), then test mixed recordings, multiple guitars, Lumen GP5 and physical Android/iOS timing. No claims of 95% accuracy or trained independent acoustic offset model at this stage.
