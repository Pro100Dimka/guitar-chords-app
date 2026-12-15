# Supplementary GuitarSet performer-holdout-60

This frozen protocol tests **entire real microphone performances**, not a selected
intro, a synthesized replay, or unrelated tracks assembled after inspecting
errors. It supplements, and does not replace, the existing 360-recording
family-disjoint GuitarSet evaluation.

## Fixed data and separation

The source is [GuitarSet, Zenodo 3371780](https://zenodo.org/records/3371780)
(Xi et al., ISMIR 2018; [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)).
The manifest pins full archive sizes and MD5 hashes, individual source WAV/JAMS
SHA-256 hashes, and exactly 60 recording IDs. Each performer contributes one
full solo and one full accompaniment recording in each of five styles: Bossa
Nova, Funk, Jazz, Rock, and Singer-Songwriter.

| Split | Performer IDs | Takes |
|---|---|---:|
| train | 00, 01, 02, 03 | 40 |
| validation | 04 | 10 |
| holdout | 05 | 10 |

Development and model fitting use train only. Use validation to select a
candidate, freeze it before running the holdout, and never tune on holdout
outcomes. This split excludes performer overlap, not necessarily repeated
backing composition families; it is not proof of generalization to all
electric guitars, mixed full songs, or physical phones.

No WAVs, annotation payloads, user's recordings, or private reference scores
are published by these scripts. References and inputs are regenerated locally
from the official licensed files.

## Reproduction using the existing benchmark

Follow the main [README](README.md) for dependencies, native library compilation
and the existing `fetch_public.py` download. In particular, use that script to
obtain the official `mono.zip` and `annotation.zip`; this supplemental adapter
does not implement another downloader.

Keep this protocol's workspace separate from the primary benchmark:

```sh
BENCH=/absolute/path/to/scripts/recognition-benchmark
DATA=/absolute/path/to/official-benchmark-downloads
WORK=/absolute/path/to/new-performer-benchmark-directory
REPO=/absolute/path/to/git-checkout-with-built-native-library

# Reuse DATA/mono.zip and DATA/annotation.zip from fetch_public.py.
python "$BENCH/performer_holdout.py" \
    --annotations "$DATA/annotation.zip" \
    --mic-zip "$DATA/mono.zip" \
    --output "$WORK"
cd "$WORK"
ln -s "$DATA/mono.zip" mono.zip

# Development only; run each revision into a fresh output directory.
python "$BENCH/run_audio.py" "$REPO" trial-train \
    --performer-holdout-60 --split train -j 4
python "$BENCH/evaluate.py" trial-train \
    --performer-holdout-60 --split train

# Validation of a candidate; no holdout access in this step.
python "$BENCH/run_audio.py" "$REPO" trial-validation \
    --performer-holdout-60 --split validation -j 4
python "$BENCH/evaluate.py" trial-validation \
    --performer-holdout-60 --split validation

# Only AFTER freezing the candidate, assess all 60 takes without trimming.
python "$BENCH/run_audio.py" "$REPO" frozen-all \
    --performer-holdout-60 --split all -j 4
python "$BENCH/evaluate.py" frozen-all \
    --performer-holdout-60 --split all
```

The adapter also accepts `--mic-dir` instead of `--mic-zip` for verification
when the original selected WAV members were acquired independently. This
creates standard references and input lists without native analysis. The
existing native benchmark runner still expects its official `mono.zip`
(or its already prepared `gset/*.pcm` inputs).

The prepared directory contains `input-list.tsv`, `tasks.json` (the runner's
standard `(id, split, dataset)` tuples), `references/` (standard
`[onset, offset, MIDI]` tuples plus per-string diagnostic information),
`references_raw/`, and the manifest marker. New runner/evaluator flags are
opt-in: the usual primary benchmark paths and split rules are unchanged.
The marker prevents accidental use of another protocol's cached references.

## Ground-truth timing corrections

The GuitarSet maintainers' [issue #5](https://github.com/marl/GuitarSet/issues/5)
documents two note annotations aligned to the second onset instead of the
first. Both recordings occur in validation:

- `04_BN3-154-E_comp`: subtract 0.409 s.
- `04_Jazz1-200-B_comp`: subtract 0.309 s.

Use these externally specified offsets, not an alignment estimated from
recognizer output. The corrected onset of any initial note preceding time zero
by a few milliseconds is clamped to the recording boundary. The original
reference is preserved in `references_raw/`; the corrected reference for
the two takes is in `references/`. These corrections concern the note
annotations; published bars and chord timelines remain unchanged. Independent
waveform spectral flux confirmed these two offsets; the other 58 recordings
did not show a global onset offset above 50 ms. The duplicate-note take
documented by [issue #4](https://github.com/marl/GuitarSet/issues/4) is absent
from the frozen selection.

Ground-truth note events remain distinct when two strings play the same
pitch. MIDI pitch is rounded to nearest integer, as in the native benchmark;
the original fractional MIDI and annotated string remain available as
diagnostics. Note intervals aligned to score or MIDI are not automatically
physical string-release measurements.

Report complete-file note precision/recall/F1, correct, extra, and missed
events per split and per style/take, as well as the existing score timing,
duration and re-open checks. Do not report a partial run as a frozen result.
