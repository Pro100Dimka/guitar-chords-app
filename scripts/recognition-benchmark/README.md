# FreeTune offline recognition benchmark

These are desktop validation tools. They use the mobile Rust streaming C ABI and the app's TypeScript chord, accompaniment and tablature functions. Neither the public recordings nor their labels are shipped with the app. Network access is used only to prepare dependencies and public evaluation material. The offline analysis runs on mono PCM, without identity lookups, lyric APIs, injected stems or reference data.

The Node adapter calls `recognizeLocalSong` with lyrics upload disabled. It stubs the picker, native analyzer return value, and platform file APIs, and disables fetch. Both revisions receive the original Rust JSON, including optional side channels when supplied. The public benchmark uses mono. This includes the optional secondary pattern pass and app validation. An earlier component-only comparison omitted the secondary pass. The integrated runner is the primary result.

See the [stage 2 results](RESULTS.md), [paired protocol](VALIDATION.md) and [source estimates](SEPARATION.md).

## Sources

- [GAPS v1.1](https://huggingface.co/datasets/xavriley/GAPS/tree/b4c89a33a639c7ae903e74102dfbb3e147e1417f), Riley et al., ISMIR 2024. The list contains 100 different titles. Keep all 30 official test assignments held out, with 70 shorter works from the training pool for development. Compare fine-aligned MIDI events and manually reviewed syncpoint downbeats. The last syncpoint is the terminal boundary. Ignore the constant MIDI header tempo and meter since these are alignment defaults. These are mostly solo classical performances with natural tempo changes. A score-derived release time is not an acoustic measurement.
- [GuitarSet](https://zenodo.org/records/3371780), Xi et al., ISMIR 2018. Use all 360 full microphone takes, grouped by backing family, 240 development and 120 withheld. Repeated takes are not different compositions. All are in 4/4. Verified chord labels are evaluated on accompaniment takes only.
- [EGSet12](https://zenodo.org/records/11406378), Pedroza et al., 2024. All 12 original electric guitar recordings from a single performer are withheld. Use the JAMS pitch events and tempo.
- 14 entirely separate synthetic arrangements. Each features an intro, verse, chorus, break, solo and ending. The arrangements include a second guitar part, bass, drums and varying distortion. Half change tempo and meter. All are withheld. These designed tests do not establish performance on commercially mixed tracks.

The protocol defines time tolerances, missing data, and what each measurement means. No unofficial band section labels were invented for the real recordings. The files contain no copied audio, MIDI or reference tablature. The PCM hashes allow identifying input drift across decoder versions.

## Reproduction on Linux

Use Python 3.12, Node 24 with project dependencies installed in each checkout, Rust, curl and FFmpeg. The reference run used FFmpeg 7.1.6. Set the following variables to the absolute paths of this directory, the baseline checkout at 1e54414754347e7af69ad135bb28808066c00494 and the revised checkout. Run in an empty working directory outside either repository. Python writes CSV files as UTF-8 with a BOM. The complete run needs several GB of free space.

```sh
BENCH=/absolute/path/to/benchmark
OLD=/absolute/path/to/baseline
NEW=/absolute/path/to/revised
python -m venv env
. env/bin/activate
python -m pip install -r "$BENCH/requirements.txt"
python "$BENCH/test_metrics.py"
python "$BENCH/fetch_public.py"
python "$BENCH/get_gaps.py"
python "$BENCH/generate_mixes.py"
for REPO in "$OLD" "$NEW"; do
  CARGO_PROFILE_RELEASE_LTO=false cargo build --manifest-path "$REPO/android/song-fingerprint/Cargo.toml" --release --features offline-chords --locked --lib
done
python "$BENCH/run_audio.py" "$OLD" before -j 6
python "$BENCH/manifest.py" > inputs.csv
diff -u "$BENCH/inputs.csv" inputs.csv
python "$BENCH/run_audio.py" "$NEW" after -j 6
python "$BENCH/evaluate.py" before --split all
python "$BENCH/evaluate.py" after --split all
python "$BENCH/short_notes.py"
```

During development use only `--split train` for both programs. Evaluation defaults to train. The full comparison is reserved for frozen revisions. Use a fresh output directory for each revision, since results in an existing directory are reused. The optional `--stage raw` and `--stage tab` allow generating native results and the TypeScript outputs separately. For a quick development check use `--dataset GuitarSet --split train --limit 24` on the runner and `--partial` on the scorer. Partial results are not suitable for the final report.

The runner writes separate raw and score JSON files per take. The scorer produces file, section and summary tables. Rates are fractions from zero to one. Empty cells denote an unavailable reference or optional field. The suffix _n reports the number of files with an available measurement when smaller than the group size. Per-file averages give every recording equal weight within each dataset and split. Missing tablatures count as zero for the primary score measures. Optional labelled attacks and physical release fields are additional diagnostics.

A successful run here does not demonstrate Android or iOS release compilation, native stereo decoding, device throughput or real-time playback. Re-run the regression tests for import and playback on target devices.

## Supplementary real-meter check

For [GAPS MusicXML](https://zenodo.org/records/17152440), run the following after the full benchmark. The script downloads the 7 MB score archive once and verifies each aligned MIDI file and syncpoint list byte-for-byte against the recording release before using a score.

```sh
python "$BENCH/gaps_meter.py" before
python "$BENCH/gaps_meter.py" after
```

This supplementary analysis checks exact meter over the interval between the first and last syncpoints on the 87 scores containing one explicit static time signature. It reports both all static files and those within the seven requested meters. Thirteen other pieces remain in the main evaluation but have no static meter result. The primary benchmark methodology is unchanged.

## Structural score audit

Run the same revised validator on both sets. This measures gaps or overflow on
the written timeline, ties, string conflicts, fretted range including holds,
time ordering and playback clock reversibility. A fully covered measure can
still have a wrong meter or downbeat in the original recording.

```sh
node "$BENCH/audit_scores.cjs" "$NEW" before/scores > before/structure.csv
node "$BENCH/audit_scores.cjs" "$NEW" after/scores > after/structure.csv
```
