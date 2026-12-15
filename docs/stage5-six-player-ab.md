# Stage 5 — paired six-performer development check (two-family sample)

Measurement: 2026-12-10. [GitHub Actions run 48621069779](https://github.com/Pro100Dimka/guitar-chords-app/actions/runs/48621069779). Baseline `29884a6acd71b43b1910a0c977a9da9ee6772a4e`, experimental branch snapshot `96856bcd509cd96716fe4ce101a31f5fee9c4e28`. Identical GuitarSet microphone PCM and official JAMS references, through each revision's native Rust analyzer and TypeScript score adapter.

**Sampling caveat:** this test fixed the single-player problem: four takes for each of six players (12 accompaniment and 12 solo). But the naïve per-player lexical order still sampled only two backing families, BN1-129-Eb and BN1-147-Gb. It therefore tests performer variation **without** broad musical-style or tempo coverage. The next stratified benchmark is pinned to 10 training backing families. Do not mix this result with a later broad-style test.

| Macro metric over 24 full excerpts | Before | After | Difference (pp) |
|---|---:|---:|---:|
| Native pitch/onset F1 | 83.36% | 83.35% | -0.01 |
| Native precision | 79.29% | 79.26% | -0.03 |
| Native recall | 89.09% | 89.09% | 0.00 |
| Native offset recall | 68.86% | 68.88% | +0.02 |
| Score pitch/onset F1 | 83.93% | 83.92% | -0.01 |
| Score duration recall | 62.35% | 62.37% | +0.02 |
| BPM correctness | 95.83% | 95.83% | 0.00 |
| Downbeat onset F1 | 74.64% | 74.64% | 0.00 |

Event totals are not macro-average percentages. Across **2,416** annotated notes, both versions matched **2,091** native attacks and missed **325**. Extras increased from **602 to 603**, the extra candidate event occurring in `02_BN1-147-Gb_comp`. After score generation both matched **2,069** attacks and missed **347**, while extras rose from **543 to 544**.

The supported weak-pitch-rise path still did **not** recover any reference attack on this sample. No claim of improved note accuracy is justified. The tiny offset/duration increases are not evidence of a large generalization gain. Synthetic unit tests are regression checks, not proof of musical recognition quality.

The GuitarSet holds complete annotated microphone **excerpts**, not entire commercial recordings. Full independent checks against unseen GuitarSet/EGSet12, GAPS, paired mixtures, Slakh multi-guitar material and owner GP5 references are still required before release.
