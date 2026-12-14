# FreeTune Stage 5 — acoustic event and score reconstruction audit

Scope: `feature/universal-audio-recognition`. Reference commit `29884a6`. Development notes, **not a claim of measured accuracy gains**. `main` is outside scope.

## Existing data path

1. `android/song-fingerprint/src/chord_notes.rs`: Spotify Basic Pitch NNEF produces the 88-note activity head and 88-note onset head. There is no separately trained offset head in the bundled runtime.
2. `android/song-fingerprint/src/note_events.rs`: converts these frame activities into note intervals. Onsets are model peaks, optionally supported by pitch-activity recovery for repeated plucks. Releases are currently inferred from an activity threshold/hysteresis, or cut at a later same-pitch attack. The newly recorded `offsetFallEvidence` distinguishes an observed fall from an event cutoff, **not an acoustic ground-truth release**.
3. `android/song-fingerprint/src/chords.rs` and `chord_bridge.rs`: serialize note evidence, rhythm estimates and source estimates separately. These evidence scores are not calibrated probabilities.
4. `src/components/recorded-guitar-tablature.ts`: rejects unsupported onsets, estimates tuning and string/fret placement, then delegates quantization. Existing Mute/Solo, many tracks, exports and import must be preserved.
5. `src/components/transcription-grid.ts`: chooses a local subdivision per attack, determines written lengths using estimated releases/inter-onset gaps, and represents polyphonic continuations. `src/components/phrase-durations.ts` applies a heuristic four-state phrase model.
6. `android/song-fingerprint/src/rhythm.rs`: tempo, meter and downbeat tracking use spectral periodicity and accent hypotheses; a systematic tempo-octave error is still possible.
7. `src/components/stereo-guitar-parts.ts`: relies on independent stereo support and different chord attack patterns to split guitars. Identically panned or similar-sounding guitars cannot be reliably disentangled from the current evidence alone.

## Confirmed architecture limitations

- Pitch, onset and offset are not three separately supervised heads. A new onset can truncate an event even though the old sound may continue in another guitar/voice.
- The conversion from measured acoustic seconds to a **notated duration** is not a dedicated score-level sequence model. A 100 ms sound decay does not necessarily imply a sixteenth note, and a next attack does not necessarily end a previous voice.
- Guitar attribution is an inference over an overlapping mixture, not a fully independent guitar-source-separated signal. Increasing the number of output tracks cannot itself improve attribution.
- The same MIDI pitch can be performed at different frets/strings, so one-to-one fingering accuracy from mono audio must not be assumed observable.

## Measurement gates (unchanged, no retuning to targets)

- **A, isolated instrument**: GuitarSet and electric-guitar held-out takes, including all available notes and silence; native note F1, joint offset recall and tab scores kept separate. A paired 24-take *development* comparison against `29884a6` is defined in `.github/workflows/stage5-isolated-guitar-benchmark.yml`; this is not the held-out result.
- **B, same notes in a mix**: use identical fixed reference note events for isolated guitar and the corresponding guitar+voice+bass+drums+keys render. Compare the delta attributable to source separation and to note detection, not only total score F1.
- **C, multiple independent guitars**: compare pitch/onset scores with and without track identity, exact number of nonempty guitar tracks, track-assignment F1, Mute/Solo and per-part exports.
- Maintain 50 ms one-to-one pitch/onset matches; offset tolerance `max(50 ms, 20% reference duration)`. Musical score duration, note release, tempo-octave, barline and fret-string metrics remain separate. Report misses, extras and failures. Exclude no hard files.
- GuitarSet/GAPS/Slakh annotations are for evaluation only, never passed into the recognizer. Preserve train/validation/held-out splits and user-provided unseen GP5 challenge data.
- A passing unit test or desktop Linux build is not Android/iOS accuracy or runtime validation.

## Next evidence-driven algorithm experiments

1. Measure strong/weak reattack recovery on full isolated takes against the frozen baseline, and report new false positives separately.
2. Evaluate a **separate offset-state sequence head** and an onset/pitch/offset event tracker; retain a fallback path for offline mobile and legacy JSON.
3. Train or adapt a guitar-domain multi-pitch transcription head with independent attack, sustain, mute and release labels. Establish model size, RAM and heat limits on real Android/iOS devices before shipping.
4. Replace greedy note-length rounding with a phrase-level notation decoder whose state includes musical voices, rests, ties and articulation; enforce measure conservation without inserting fake notes.
5. Address guitar-to-guitar attribution only after (1) and (2) demonstrate isolated-instrument performance. Re-use stereo and timbral cues, but score ambiguous identical-pan mixtures honestly.

## Existing reported benchmarks, not Stage 5 verification

The earlier `scripts/recognition-benchmark/RESULTS.md` reports 81.31% note F1 across 162 recorded held-out takes (GuitarSet, GAPS and EGSet12) for the D2 setup and 33.74% note F1 on 32 Slakh mixtures. These are not the Lumen/GP5 result and are not interchangeable with it. A separate prior Lumen test supplied by the project owner reported 53.31% note F1, 9 matched durations and zero fully matching fingerings. None of these figures establishes improvement from Stage 5 edits.
