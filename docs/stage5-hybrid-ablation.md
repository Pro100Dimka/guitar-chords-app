# Stage 5 — independent strong-onset hybrid: measured negative result

**Development A/B run:** [GitHub Actions 48677369182](https://github.com/Pro100Dimka/guitar-chords-app/actions/runs/48677369182). Reproducibility artifact `stage5-hybrid-24-diverse-guitarset`. Both engines were compiled from frozen SHA `cff49bfe802637be5d9146d235c4f21fa4f9a04f` using the exact same Basic Pitch weights, input audio, TypeScript note-to-score adapter and unchanged one-to-one scorer. 24 GuitarSet TRAIN mic takes, six guitarists, ten backing families, 3,469 independent annotated events. No reference notes were passed to either decoder.

The alternative decoder **keeps the temporal Viterbi events** and restores an original Basic Pitch event only if its independent native onset strength ≥0.75 and note-head activity ≥0.70 and there is no same-MIDI Viterbi event within 70ms. The production path was not changed; the experiment is activated only by `experimental-hybrid` Cargo feature.

| Metric | Temporal Viterbi | Selective strong-onset hybrid |
|---|---:|---:|
| Native note F1 | 81.00% | 80.99% |
| Native correct attacks | **2,815** | **2,815** |
| Native missed attacks | 654 | 654 |
| Native false attacks | **854** | **855** |
| App tab onset F1 | **81.89%** | 81.88% |
| Correct tab attacks | 2,773 | 2,773 |
| Extra tab attacks | **740** | **741** |
| Notated duration recall | 57.46% | 57.46% |
| Offset recall | 60.16% | 60.16% |

**Decision:** reject hybrid promotion. It added one false native event and **recovered no correct attacks**. A previous broad threshold reduction likewise recovered 29 correct events but introduced 166 false detections. More filtering or hand-tuning to the 24 selected recordings is not supported.

The hybrid source remains **separately feature-gated, inactive in release Android/iOS**, as an auditable failed ablation. There is no claim of 95% accuracy or studio-mix generalization. The next high-value work is an independently trained event model and a principled score/beat-phase decoder, not further tuning of strong fallback thresholds. No output from this experiment is shipped to users.
