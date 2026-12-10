# Stage 2 evaluation

This extends [the protocol](PROTOCOL.md). Use the same Python environment, Linux build, prepared 486 recordings, matching Node dependencies per checkout and empty external working directory described in [the setup guide](README.md). The benchmark scripts use the revised checkout throughout. The Rust library and application code under test come from each respective checkout. No labels, title, path, reference pitches or reference stems enter normal recognition.

## Frozen challenge

[Slakh2100](http://www.slakh.com/) by Manilow et al. contains MIDI-driven multitrack renders. This experiment uses a [pinned copy of the reduced FLAC release](https://huggingface.co/datasets/DreamyWanderer/Slakh2100-FLAC-Redux-Reduced/tree/368add9a2d203ba8a416c44dff8936e720f83704/data/test), CC BY-NC-SA 4.0, for evaluation only. Keep the audio and annotations outside the app and repository. The [file list](slakh_holdout.csv) fixes the test IDs, MIDI SHA-256, decoded 16 kHz mono signed little-endian PCM SHA-256 and sample count before quality comparisons.

Selection used MIDI metadata from the test split in ascending file order. Require duration at most 890 s, tempo and time signature events, more than 20 bass and 50 percussion attacks, at least two non-percussion guitar tracks (zero-based GM programs 24–31) with at least 30 attacks and distinct successive pitch-difference sequences. Reject exact pitch-difference sequences seen in previously selected works. Stop at 32. The evaluation itself covers **all** guitar events in those recordings, including short parts. A later audit found one pair with identical pitch/onset sets at 1/16-second resolution, Track01886 and Track01954. Both renders remain in the table. Count conservatively as 31 distinct scores. This is independent multitrack material with 100 guitar parts, 60,790 labelled guitar attacks, 3,439 reference bar starts and 13 variable-tempo renders. It does not validate voice separation on studio recordings.

MIDI time starts at zero with the supplied tempo map. Count starts under the supplied time signatures until the last musical event, excluding the unlabelled render tail. MIDI note-off is a gate proxy and its tick length is a score proxy. Both may differ from audible decay or an engraved duration. All 32 inputs have paired note releases and no guitar attacks outside the audio. Keep rare meters outside the supported set in the denominator. Only the 14 designed arrangements have six named song sections. Elsewhere the first, middle and final time windows are localization aids, without guessed section names.

## Measurements

- All recordings run front to back. Missing predictions on annotated material score zero. Blank reference fields stay out of that metric. An explicitly unmetered score or a legacy fallback without a measured tempo or grid has no downbeats, meter or detected tempo. Its playback clock still determines the actual played notes. Half and double tempo receive no credit.
- `bar_exact` requires the exact number of full bar starts, excluding pickups. `bar_all_correct` also requires every reference to match one prediction within 70 ms. The per-barline CSV contains each match, miss and extra. The signed error is predicted minus reference. The nearest absolute error is a diagnostic only and may reuse a prediction.
- `track_exact` measures the number of nonempty guitar parts. Track P/R/F1 uses one global maximum-weight one-to-one assignment of predicted to labelled tracks per file, with exact MIDI and 50 ms onset tolerance. An additional predicted track counts as extras. A missing part counts as misses. The pooled note metrics ignore track identity.
- `native_duration_recall` compares raw acoustic durations in seconds. `tab_physical_duration_recall` compares stored sounding seconds on measured attacks. Earlier outputs without the field score zero on this diagnostic. `tab_duration_recall` compares score playback lengths in seconds. Each requires a matched onset plus length within the larger of 50 ms or 20% of reference length. The release metrics instead compare absolute end times. `tab_notated_duration_recall` compares lengths in quarter notes within 1/48 quarter when labels exist. All recalls divide by every reference attack.
- The adapter calls the app submission code against in-memory SQLite, clears preferences, reloads them and applies the playback tempo policy. The Node adapter replaces the platform driver. It does not measure the sound output device. Reopened metrics repeat the full timing comparison. `reopen_changed_notes` counts missing/extra attacks and timing changes above one microsecond in matched ordered per-track, per-pitch and per-string events. `reopen_timing_exact` also requires a nonempty original score.
- The primary BPM comparison keeps the constant-tempo subset with ±2% tolerance. A supplementary local tempo diagnostic integrates the exact time overlap of beat intervals with the MIDI tempo map or generated reference bars. Each observed beat with denominator d and length s implies 240/(d × s) quarter notes per minute. Count only seconds within ±2% of truth. Uncovered labelled seconds score zero. No smoothing, time shifting or octave correction. Report static and changing songs separately.
- `comparison.csv` gives macro means in percent with the applicable file count. Note and bar totals are sums. Absolute changes on percentage rows are percentage points. Relative changes are 100 × (last − earlier) / earlier, blank for zero baseline. Negative changes in misses or extras are improvements. Joined detail CSVs and local tempo files use fractions. Existing means all 486, recorded means the 472 recorded files, recorded_test means the 162 test takes. Evaluate GAPS static MusicXML separately as before.

## Reproduction

Use the paths from the setup guide. Set MAIN and PREV to checkouts of the baseline and 106b6c2. Build the release library with offline-chords in each checkout. Run from the prepared working directory. The 486-input SHA manifest must already match. Prepare Slakh while online. After setup the analysis is local.

```bash
python "$BENCH/test_metrics.py"
python "$BENCH/slakh_holdout.py" phase2/holdout
for v in main prev; do
  repo="$MAIN"
  if [ "$v" = prev ]; then repo="$PREV"; fi
  python "$BENCH/run_audio.py" "$repo" "phase2/$v" --stage raw
  python "$BENCH/slakh_holdout.py" phase2/holdout --repo "$repo" --output "phase2/holdout/$v"
done
LIB="$NEW/android/song-fingerprint/target/release/libfreetune_song_fingerprint.so"
python "$BENCH/run_routes.py" phase2/new --library "$LIB" --set existing --route D
python "$BENCH/run_routes.py" phase2/holdout/new --library "$LIB" --set slakh --route D -j 2
for v in main prev new; do
  case "$v" in
    main) repo="$MAIN" ;;
    prev) repo="$PREV" ;;
    new) repo="$NEW" ;;
  esac
  python "$BENCH/run_audio.py" "$repo" "phase2/$v" --stage tab
  python "$BENCH/slakh_holdout.py" phase2/holdout --repo "$repo" --output "phase2/holdout/$v" --stage tab
  python "$BENCH/evaluate.py" "phase2/$v" --split all
  python "$BENCH/gaps_meter.py" "phase2/$v"
  python "$BENCH/evaluate.py" "phase2/holdout/$v" --slakh phase2/holdout --split all
done
python "$BENCH/compare_runs.py" phase2
python "$BENCH/local_tempo.py" phase2
```

## Paired source test

`prepare_routes.py` reproduces the original 14 arrangements and checks unchanged PCM and labels. It also exports the two original guitar buses summed at the same gain, and a second full mix with unrelated real a cappella singing from [Vocadito](https://zenodo.org/records/5578807). Use the first 14 WAV filenames in lexical order. Repeat each voice to the mix length, at −6 dB RMS relative to the instrumental, then jointly peak-normalize. No matching by key, content or tempo. The repeated vocal is interference. These conditions do not increase the number of independent compositions. The guitar-only audio is an isolated diagnostic without rhythm backing. It is never used to select a route.

A processes the original input. B suppresses predicted singing. C uses a predicted guitar projection. D combines full-mix timing with the automatic source path. For every condition all compared paths receive identical PCM and the same release library. Each native measurement uses a fresh Linux process. Elapsed and CPU seconds cover library loading, push, finish and cleanup, excluding PCM I/O, JSON parsing, Node and evaluation. RSS includes Python, input PCM and the loaded library, in MiB. Real-time factor is summed elapsed divided by summed audio duration. Load from concurrent processes can affect elapsed time. These figures are host diagnostics only.

```bash
root=phase2/routes
python "$BENCH/prepare_routes.py" "$root"
for f in mix vocal guitar; do
  for route in A B C D; do
    if [ "$f" = guitar ] && [ "$route" != A ]; then break; fi
    out="$root/$f/$route"
    python "$BENCH/run_routes.py" "$out" --library "$LIB" --set "$f" --route "$route" -j 1
    python "$BENCH/run_audio.py" "$NEW" "$out" --stage tab --dataset synth
    python "$BENCH/evaluate.py" "$out" --split all --dataset synth
  done
done
python "$BENCH/compare_runs.py" "$root" --ablation
```

`summary.csv` reports quality rates as percentages, counts as totals and resource use per condition. `songs.csv` reports each file and its timing, RSS and input hash, with quality rates as fractions.

## Development-only comparison

For a separate experiment on the 240 development GuitarSet takes and 70 development GAPS recordings use `--train-only` before inference. The runner accepts this switch only with the existing manifest. It orders the 310 files by PCM hash. Evaluate each input pair across routes on the same checkout. Partial reports during processing are for diagnostics. The final comparison requires all 310 pairs.

```bash
for route in C D; do
  out="phase2/dev$route"
  nice -n 5 python "$BENCH/run_routes.py" "$out" --library "$LIB" --set existing --train-only --route "$route" -j 2
  python "$BENCH/run_audio.py" "$NEW" "$out" --stage tab --split train
  python "$BENCH/evaluate.py" "$out" --split train
done
python "$BENCH/route_overlap.py" phase2/devC phase2/devD phase2/devC
```

The overlap diagnostic reads only development IDs. Match raw C and D predictions one-to-one by exact MIDI and a 50 ms onset window. Shared attacks are scored against the complete reference for each respective route. For attacks unique to either route, first match the other route against truth and reserve all of its hits. Only an unclaimed labelled onset can make the unique prediction a further correct hit. These two diagnostics have different denominators. Do not sum their hits. The summary bins note, onset and guitar evidence into fixed quarter-width ranges and shows pooled precision in each range. It never changes the recognition path.

## Kotlin and JNI smoke test on a Linux build host

The optional [StereoClock](StereoClock.kt) probe uses the production resampler
and native declarations, including `createSources` and `pushStereo`.
Build the host library with JNI entry points enabled and compile the three
Kotlin files together. From the repository root, set ANDROID_JAR to platform
36's android.jar and RN_CLASSES to the classes.jar from react-android 0.84.1.
The extra cfg applies only to the root Rust crate for this probe. This tests
buffer lengths, JNI symbol resolution and event production in a JVM. It cannot
validate MediaCodec, R8, deployment on a phone or iOS decoding.

```sh
cd android/song-fingerprint
CARGO_PROFILE_RELEASE_LTO=false cargo rustc --locked --release --lib --features offline-chords -- --cfg 'target_os="android"' -Aexplicit_builtin_cfgs_in_flags
cd ../..
kotlin_src=android/app/src/main/java/com/freetune
kotlinc -jvm-target 17 -classpath "$ANDROID_JAR:$RN_CLASSES" "$kotlin_src/OfflineChordAnalysisModule.kt" "$kotlin_src/ChordPcmStream.kt" scripts/recognition-benchmark/StereoClock.kt -d /tmp/stereo-clock.jar
kotlin -J-Djava.library.path=android/song-fingerprint/target/release -classpath "/tmp/stereo-clock.jar:$ANDROID_JAR:$RN_CLASSES" com.freetune.StereoClockKt
```

## Do extra notes follow the singer?

This diagnostic was added after the main comparison. It does not change any
acceptance metric or recognizer. Run it on the saved A–D outputs.

```sh
python "$BENCH/test_vocal_leakage.py"
python "$BENCH/vocal_leakage.py" phase2/routes2 synth phase2/routes/vocadito.zip phase2/routes2/leakage.csv
```

Match reopened predictions to both reference guitar parts first. Match the
remaining extras to each of the two Vocadito note annotations separately,
rounding frequency to nearest MIDI pitch and using the existing one-to-one
50 ms onset window. Repeat the annotations at the exact decoded sample period
used in prepare_routes.py. The counterfactual counts coincidences with the
same singing annotations when the actual voice is absent. Report the two
counts and their signed difference separately for each annotator. These
coincidences indicate likely leakage, without proving attribution of each note.
They exclude vocal harmonics and any singing notes already matched to guitar.

## Overlap with other instruments in the Slakh runs

After exporting A, B, C and D to separate folders under phase2/slakh-routes,
run the following from the benchmark working directory.

```sh
python "$BENCH/test_instrument_overlap.py"
python "$BENCH/instrument_overlap.py" phase2/holdout phase2/slakh-routes phase2/slakh-routes/instrument-overlap.csv
```

This is an additional diagnostic after scoring. It reads existing JSON scores
and hashed MIDI. It checks that reference guitar pitches and onsets agree
with the independently parsed MIDI tempo map. First match and set aside all
correct guitar predictions using the existing 50 ms onset and pitch criterion.
For the remaining extras, match each MIDI instrument family independently.
Zero-based General MIDI programs 0–7 and 16–23 form the piano and organ group,
32–39 the bass group, 24–31 guitars. Other programs go into a residual group.
Exclude channel 10 because percussion note numbers do not encode sounding pitch.
The pooled nonguitar count matches to all three groups together and counts each
predicted note at most once. Individual groups can overlap, so do not sum them.
Separate octave diagnostics compare extras against bass or guitar pitches raised
by 12 semitones. These coincidences show where to investigate. Note density,
doubled parts and MIDI notes not audible in the mix may also produce matches.
