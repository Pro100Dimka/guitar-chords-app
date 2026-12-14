# Mobile pulse and picked durations

Native implementation: `dba7138` (pulse/phase, prefix, embedded MIT notice).
Picked-duration implementation: `4dbcae3`. Baseline: `9da6cea`.
All work remains on `codex/mobile-audio-import`.

## What changed

Beat This! small0 supplies independent full-mix beat/downbeat logits through
the existing Rust/Tract backend. Guitar pitch observations still use route 3.
The decoder compares half/original/double pulse hypotheses with one-to-one
precision-weighted peak agreement. It then chooses the primitive repeating
accent profile and its phase. A weaker mid-bar accent does not by itself
establish another bar. Actual timing follows the audio clock. Unsupported or
ambiguous evidence retains the previous detector; compound meters retain it.

Unobserved recording noise can no longer supply leading measures. Trimming
requires both absent pulse observations and no detected notes in those
measures. Percussion introductions and quiet pickups are protected separately.

Picked notation follows overlapping gestures across strings, including pinches
and legato releases. Short phrases no longer need very long acoustic tails to
establish their written spacing. Physical attack/release seconds remain stored.
An independently longer bass and genuinely short notes keep their articulation.

## Frozen comparison

The complete original MP3 is decoded once by FFmpeg to the same stereo 16 kHz
PCM for both versions, then passed through the real mobile Rust route-3 ABI,
the application import, SQLite save, and reopening. Auxiliary source packets
are identical; the primary native pitch-event arrays are also identical.
This validates the algorithm on identical PCM, **not iPhone codec/frontend
parity**. The new native clock still needs the new IPA's device capture.

Audio SHA256:
`7b9af6b10925d7b46446ec38af1bb5a5010951163e1922597ddd0601a033edda`.
GP5 SHA256:
`7c29e1cd7b0fddc6df1f6931b13e99405f0359a4b36a5c06db321cd36462a11f`.
Only the GP track **Guitar** (zero-based index 1) is evaluated. Voice and
Strings are excluded. All three GP tracks were independently cross-checked
with PyGuitarPro against the original AlphaTab extraction.

Alignment remains the original baseline fit: offset 5.684156994377831 s,
scale 1.0464495075315483. It is not refitted for candidates. First eight
measures are the validated range. Onset assignment is globally one-to-one
within 50 ms; barline assignment is one-to-one within 70 ms. Written duration
and quarter-position tolerances are 1/48 quarter. Positions come from actual
GP ticks, including tempo changes inside a measure; the GP meter must match.

| First eight measures | Before | After |
| --- | ---: | ---: |
| Reference guitar attacks | 128 | 128 |
| Pitch + written-onset matches | 96 | 98 |
| Correct bar and quarter position | 8 | 97 |
| Correct written duration among matched attacks | 0 | 67 |
| Unmatched predicted attacks | 119 | 117 |

66 previously matched durations were corrected. No previously correct attack
match or written position was lost in this range. A diagnostic division of
the old written lengths by two alone yields only 24 correct lengths out of
96 matches on these same inputs. It is an evaluation ablation, not the fix.

The audio-derived pulse is 66.869 BPM (displayed as 67). Across the full
recording's successive 30-second windows it stays around 66–69 BPM instead
of changing octave with texture. The first written G2 is at tick zero;
unsupported prefix bars are absent. Both complete versions round-trip through
save/reopen without changes.

## Other recordings and remaining uncertainty

Five complete previously selected guitar takes were retained in evaluation:

| Take | Note/onset matches before → after | Previously correct matches lost |
| --- | ---: | ---: |
| GuitarSet 003 | 82 → 82 | 0 |
| GuitarSet 031 | 84 → 84 | 0 |
| EGSet12 01 | 90 → 91 | 0 |
| EGSet12 04 | 127 → 127 | 0 |
| EGSet12 09 | 86 → 86 | 0 |

GuitarSet is in the pretrained model's training data, so these are regression
checks, not independent model generalization claims. The pre-existing half-tempo
error on GuitarSet 031 remains; the rejected development variant's additional
halving was fixed by accounting for omitted model peaks. EGSet references
provide acoustic notes, not validated written durations or meter.

The complete independent mix “Моя Леди” retains approximately 112 BPM rather
than being halved. Save/reopen is stable. A baseline-only first-eight-measure
alignment gives 47 guitar attack matches in both versions, with none lost;
its GP guitar tracks are 2, 3 and 4 (one-based), excluding choir, bass and drums.
That arrangement has not been manually confirmed for the entire recording.

Full-song GP accuracy is not claimed from the initial eight-measure affine
alignment. Late verses, choruses and ending were processed, but their complete
GP alignment remains unvalidated. Near the ending, the fingering stage selects
7 fewer previous acoustic identities and 8 different identities from the same
native evidence. Their correctness is unresolved; native observations are
preserved in diagnostics. Remaining source leakage and missed pitches are
visible in the unmatched-note counts, and 31 of the 98 matched first-eight
durations still differ from GP.

## Reproduction

Model provenance, checksums, frontend parameters and license are in
`android/song-fingerprint/models/beat-this/provenance.json`. The entire MIT
notice is embedded as NNEF graph comments and therefore travels with both
mobile binaries. Comment insertion gives exactly identical CPU logits.

Convert with `cargo run --release --locked --manifest-path
scripts/beat-model-converter/Cargo.toml -- INPUT.onnx OUTPUT.nnef.tar LICENSE`.
The converter expands exact GELU solely for NNEF serialization; weights and
the mathematical operation are unchanged. Original ONNX/Tract logit parity
on a full 1500-frame input has maximum absolute error below 0.000032.

`stereo_probe.py` exercises the PCM/native ABI. `score.cjs` exercises import,
save and reopen. `compare_frozen_score.py` measures attacks/durations;
`score_positions.py` additionally checks written bar membership and positions
against GP metadata without passing it to recognition. Both scorers consume
the existing checksummed reference and frozen alignment.

Targeted verification: 21 production rhythm tests, the streaming frontend's
chunk-invariance test, 38 phrase/grid Jest tests, type checking and linting.
The IPA enables one-import diagnostics automatically, so the device result
can be checked against these same stages after installation.
