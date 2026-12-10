# FreeTune Stage 5 — frozen 120-take held-out evaluation

**Run:** [GitHub Actions #48647729069](https://github.com/Pro100Dimka/guitar-chords-app/actions/runs/48647729069), completed SUCCESS on 2026-12-10, archived artifact `stage5-locked-120-guitarset-comparison`. This evaluation was locked before inspecting its TEST performance. Exactly **120 complete GuitarSet v1.1 microphone takes** from six performers and previously untested backing families (`BN3`, `Funk3`, `Jazz3`, `Rock3`, `SS3`); 3,935.103 total audio seconds, **22,980** ground-truth notes. No annotations or titles entered inference. All native/library and TS paths were built from fixed SHAs and scored with the existing exact-MIDI, ±50-ms one-to-one onset comparator and unchanged offset/duration conventions. This is NOT 120 different commercial studio songs.

| Frozen metric | Original 29884a6 | Stage-5 production candidate 97daa8c | Research-only Viterbi 97daa8c |
|---|---:|---:|---:|
| Native note precision | 77.94% | 77.91% | 81.77% |
| Native note recall | 85.25% | 85.25% | **83.07%** |
| Native note F1 | 80.59% | 80.58% | 81.57% |
| Native matched onset + release recall | 63.02% | 63.00% | **59.67%** |
| Tab precision | 79.16% | 79.14% | 83.88% |
| Tab recall | 84.69% | 84.69% | **82.30%** |
| Tab onset F1 | 80.99% | 80.98% | 82.20% |
| Tab written-duration recall | **58.12%** | 58.10% | 57.83% |
| Correct tempo within ±2% | 82.50% | 82.50% | 82.50% |
| Barline F1 | 48.14% | 48.14% | 48.14% |

Event totals, not macro percentages:

| Decoder | Reference | Native matched | Native misses | Native extras | Tab matched | Tab misses | Tab extras |
|---|---:|---:|---:|---:|---:|---:|---:|
| Original | 22,980 | 18,329 | 4,651 | 5,663 | 18,178 | 4,802 | 5,276 |
| Stage-5 production | 22,980 | 18,329 | 4,651 | 5,669 | 18,178 | 4,802 | 5,281 |
| Research Viterbi | 22,980 | 17,685 | 5,295 | 4,355 | 17,463 | 5,517 | 3,771 |

**Decision.** The experimental Viterbi F1 gain (+1.22 pp over Stage-5 production) generalizes to this held-out GuitarSet music **as a precision/false-positive tradeoff**, but it misses **644 more native notes** and worsens native release recall by 3.33 pp and tab duration recall by 0.27 pp. It must NOT replace production without correcting the recall/offset regression. Stage-5 production heuristics also yield no material verified F1 gain over the fixed baseline; a few extra events are a tiny negative regression. All versions remain far from the demanded 95% onset/duration targets.

Two separate research-only trained postprocessors were subsequently evaluated using **a different development validation performer**: a tiny MLP obtained 37.04% proxy onset F1 vs 81.23% raw Basic Pitch onset-head proxy (model produced 1,203 extras vs 140); a 3-epoch temporal CNN achieved best macro **frame-level** F1 ~29.09% on sparse onset/sustain/offset heads, with onset and offset precision below 4% in that run. Neither number is comparable to the main 120-take tab/onset F1. These initial trained models fail the quality gate and **must not be bundled** in mobile apps. Validation threshold calibration is a subsequent offline research task, not evidence of generalization.

**Remaining required tests:** genuine full studio guitar-vocal-bass-drum mixes, multiple independent guitars and source attribution, accurate fingerings against GP5 and invisible later song sections, Android/iOS physical timing/peak memory, and separate note-off and notated-duration verification. No future development decisions should be tuned against these locked TEST results; freeze new independent audio before further final evaluations.
