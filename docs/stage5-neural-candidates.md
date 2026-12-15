# Stage 5: guitar-domain transcription models — technical survey

Research snapshot: 2026-12-10. This is an experiment shortlist, **not installed mobile functionality or a claimed performance gain**. `main` is untouched.

## Candidate 1 — retain Basic Pitch as a measured baseline

- [Spotify Basic Pitch](https://github.com/spotify/basic-pitch), Apache-2.0.
- The repository currently bundles an NNEF conversion of the **note** and **onset** outputs, but omits Basic Pitch's contour output. There is no independently trained offset head. Both release times and weak repeat detection are inferred from the activity stream.
- Low integration risk and existing 16 kHz chunked Android/iOS native ABI; maintain as an A/B reference and fallback, not an assumed final architecture.

## Candidate 2 — guitar-domain HCQT+Mel multitask decoder

- [ErenReyhanlioglu/Guitar-Transcription](https://github.com/ErenReyhanlioglu/Guitar-Transcription) and its [weights repository](https://github.com/ErenReyhanlioglu/Guitar-Transcription-Weights) both declare MIT licenses. Confirm file-level notices and redistributions before embedding models.
- Uses harmonic CQT and mel-spectrogram features, joint pitch-class/string-activity/fret-region/multi-pitch supervision before mapping to strings/frets. The HCQT+Mel cascade has ~6.65M parameters. Reported six-player GuitarSet cross-validation: tablature F1 0.776; tab-disambiguation rate 0.943; auxiliary multi-pitch F1 0.858.
- The reported CPU RTF 0.615 uses a six-thread desktop processor and excludes feature extraction. It is **not** an Android/iOS measurement. A float32 weight estimate alone is ~26.6 MB (6.65M×4 bytes), excluding CQT buffers, code and temporary activations.
- All released fold models were trained on overlapping GuitarSet players. Evaluating one of those fold models on an arbitrary subset of GuitarSet that may have been present during its training is **not independent hold-out evidence**. A fair comparison must train a new frozen split, use appropriately unseen folds, or use independent recordings such as EGSet12 and user-held GP5/audio.
- Recommendation: offline desktop feasibility experiment with model license, end-to-end pre/postprocessing and **pinned test split**, then static export and mobile profiling if it actually beats Basic Pitch on unseen guitar audio. No mandatory server or Python on-device.

## Candidate 3 — other stage-1 and audio-to-tab approaches

- [maxdubakov/gtp](https://github.com/maxdubakov/gtp): describes a guitar-finetuned CRNN and a second-stage string/fret transformer, reporting GuitarSet onset F1 93.5% on its held-out player. **The public GitHub repository has no declared license as of this audit**, so do not vendor source or weights into commercial FreeTune without explicit licensing. Its result is not comparable until the full timing tolerance, data split and decoding path match ours.
- [TART (Gupta et al., 2026)](https://huggingface.co/papers/2609.11904): modular audio→MIDI, technique classifier, audio-conditioned string/fret decoder and tab generator. Paper reports 81.35% audio-to-MIDI F50, 71.8% tab F1 and 54.08% end-to-end tab F1 across four clean/noisy benchmarks. Research evidence for modular architecture, not evidence that the 95% target is solved or that code/weights may be redistributed.
- [aguilasa/tabgen](https://github.com/aguilasa/tabgen) (MIT) combines separation, CRNN transcription, fret DP, notation and exports; mostly a desktop Python architecture reference, not a plug-in Android/iOS solution. Each model dependency requires an independent license review.

## Multi-instrument model investigated, but NOT usable in commercial mobile builds

- [Kyutai/Mirelo MuScriptor (2026)](https://github.com/muscriptor/muscriptor) offers genuine multi-instrument transcription with note events. Its code is MIT, **but published pretrained weights are CC BY-NC 4.0**, require accepting a model license, and cannot be silently redistributed in a monetized FreeTune release. The `small` variant alone has approximately 103M parameters (vs ~6.65M for the guitar-domain model above), making an offline mobile inference path expensive even aside from licensing.
- [Official research article](https://kyutai.org/blog/2026-07-10-muscriptor/) reports onset F1 60.4%, offset F1 49.0% and multi-instrument F1 48.2% on its own multi-instrument held-out test. **These are not our GuitarSet / Slakh metrics and are not transferable to FreeTune.** They illustrate how difficult 95% generic full-mix transcription remains.
- Use the architecture as a research reference only; do not add its weights to the app or download gated checkpoints in CI. Any commercial candidate needs independently confirmed permissions for **both code and weights**, an offline on-device path, and improvement on a fixed unseen benchmark.
- The benchmarked [GuitarSet v1.1.0](https://zenodo.org/records/3371780) release is listed as CC BY 4.0 in the [NLM dataset catalog](https://datasetcatalog.nlm.nih.gov/dataset?q=0002257599); do not confuse its license with the older [GuitarSet 2018 archive](https://zenodo.org/records/1302060), which uses CC BY-NC 4.0. We use the pinned v1.1.0 audio/annotations only for experiments, do not redistribute it with FreeTune, and preserve attribution.

## Proposed architecture experiment

1. **Acoustic event model**: independent heads for onset, pitch/frame occupancy and offset/release, with separate instrument evidence. Keep the three evidences and uncertainties through score conversion; never mistake a harmonic amplitude rise for a physical pluck or an end at the next onset for a mute.
2. **Fingering model**: conditioned on tuning/capo and the whole phrase; treat acoustically indistinguishable equivalent string-fret options as ambiguous, not guaranteed errors. Allow open strings, shifts, and genuine overlap.
3. **Score-level temporal model**: decode beat phase, tempo candidates BPM/2, BPM, BPM×2, independent polyphonic voices, rests, ties, tuplets, dotting and Let Ring with a constrained rhythmic decoder. Audio decay seconds are not the same as a notated duration.
4. **Attribution model**: isolate guitar(s) and compare isolated note detection against paired mixes of precisely the same annotated performance. Track counts and separate-track F1 require independent ground truth.
5. **Mobile export path**: after proof on unseen recordings, choose a small, licensable quantized model and native Rust/Swift/Kotlin inference with no Python, mandatory API or network. Measure cold start, peak RAM, CPU/GPU cost, battery and heating on Android and iOS.

## Release gates

Use exactly the existing benchmark rules in `scripts/recognition-benchmark/PROTOCOL.md` and `VALIDATION.md`. Keep separate the original stage-5 baseline `29884a6`, development comparisons, locked held-outs and tests on unseen user-provided GP5. Judge every major change by misses, extras, onset F1, joint offset recall, notated duration, BPM, barlines and track identity, not by a single aggregate F1. **Targets ≥95% are aspirational and must not be reported as reached without measurements.**
