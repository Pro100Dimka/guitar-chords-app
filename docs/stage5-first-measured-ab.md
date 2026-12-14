# Stage 5: first measured development A/B (read before interpreting later tests)

Recorded 2026-12-10; fixed original commit `29884a6acd71b43b1910a0c977a9da9ee6772a4e`; experimental candidate `83b9bf0a8f24d105700d7c9ca9899efc105a41b2` (after weak pitch-rise reattack support). GitHub Actions run [48618758877](https://github.com/Pro100Dimka/guitar-chords-app/actions/runs/48618758877), artifact `stage5-guitarset-24-development`. Two full native Rust analyzers + app TypeScript score adapter were built with fixed code and evaluated against unchanged GuitarSet JAMS labels.

**Critical selection limitation:** the old CLI sorted by performer and then applied `--limit 24`. All 24 full GuitarSet takes in this first report therefore belong to player `00`: 12 accompaniment and 12 solo. These are complete excerpts, **not 24 independent studio songs and not six-player coverage**. This mistake is fixed for subsequent development reports by `--balanced-guitarset`. Do not use this result as the final generalization gate.

## Unchanged one-to-one metric rules

Pitch exact MIDI, onset within 50 ms; all detected extras and missing notes count; no octave folding. Offset success within max(50 ms, 20% of reference duration). Tab notated duration uses the existing reference proxy. These metrics were not changed for the comparison.

| Macro over 24 takes | Baseline | Candidate | Delta (percentage points) |
|---|---:|---:|---:|
| Native pitch/onset F1 | 80.29% | 80.28% | -0.01 |
| Native precision | 81.09% | 81.07% | -0.02 |
| Native recall | 81.12% | 81.12% | 0.00 |
| Native offset/release recall | 59.64% | 59.63% | -0.01 |
| App tab pitch/onset F1 | 80.28% | 80.27% | -0.01 |
| App tab note-duration recall | 55.95% | 55.95% | 0.00 |
| Correct BPM | 75.00% | 75.00% | 0.00 |
| Barline onset F1 | 61.85% | 61.85% | 0.00 |

**Micro event counts (same 4,233 reference notes):** both native revisions matched **3,157** attacks and missed **1,076**; the candidate reported **657** extras vs **655** baseline, a two-note regression. The app score matched **3,097** attacks and missed **1,136**; extras **590** vs **588** baseline. The extra native detections occurred in `00_Funk1-97-C_comp` and `00_Funk2-119-G_comp`. No recovered reference attack was measured in this sample. The two additional notes are not proof that all pitch-rise reattacks are false; they do demonstrate that this first implementation **cannot be claimed as an accuracy improvement**.

The previous 162-take reported D2 score, 32 Slakh mixes, and user-supplied Lumen/GP5 verification are distinct experiments and may not be mixed with these denominators.

## Follow-up gates

1. Compare the same baseline against the latest branch on **balanced** GuitarSet development takes from all six performers (not only player `00`). Preserve full per-take CSV, misses/extras and score duration.
2. Use independent post-inference diagnostics for weak onset proposals, potential harmonic extras, shifted onsets and release errors. Do not train the recognizer on withheld labels.
3. After a frozen candidate actually improves development metrics without unacceptable regression, run the complete 120-take withheld GuitarSet set, GAPS/EGSet12 and matched mix/multiguitar controls. Measure Android and iOS memory/latency separately.
4. A zero change in F1 is a negative result for the objective even if unit tests pass.
