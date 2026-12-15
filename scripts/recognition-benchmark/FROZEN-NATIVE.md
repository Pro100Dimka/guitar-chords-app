# Frozen native attack comparison

`compare_frozen_native.py` is a supplementary **offline** check of native
`noteEvents` across an entire recording and every annotated section. It reuses
the official fixed-tolerance, one-to-one MIDI matching from `score_metrics.py`.
It does not align a score to the decoder, infer notes or measure notated
durations, timing grids, source separation, or device performance. Use the
existing full benchmark (`README.md`) and `compare_frozen_score.py` for those
other score-level checks.

Freeze a reference and a manifest **before** comparing decoder outputs. Keep
the identical PCM and reference for both versions. Labels must be independently
aligned, using either recording-time seconds directly, or a supplied monotone
reference-to-recording time map. Never tune the map, tolerance, corpus or
section boundaries to either decoder's predictions. A different studio
arrangement may contain unmatched real sounds; an unmatched prediction is an
extra **relative to these labels**, not proof of a false acoustic attack.

## Input

Example `reference.json` (dummy data):

```json
{
  "notes": [
    {"start": 0.5, "midi": 64},
    {"start": 1.0, "end": 1.22, "midi": 60}
  ],
  "sections": [
    {"name": "intro", "start": 0.0, "end": 1.0},
    {"name": "verse", "start": 1.0, "end": 2.0}
  ]
}
```

Notes may alternatively be `[start, end, midi]` rows. Reference releases are
optional; matching tests only onset and MIDI. Section names must be unique.
Half-open section intervals must not overlap. Gaps and pre-/post-roll are legal:
every unmatched event and reference outside the sections is accounted for in
`__unassigned__`. Assign matched predictions to their reference's section,
including pairs crossing a section boundary. One match never counts twice.

If the reference is not already in recording time, include `time_maps` inside
the checksummed reference document, for example:

```json
"time_maps": {
  "primary": [[0.0, 0.1], [2.0, 2.15]],
  "independent_alternative": [[0.0, 0.11], [2.0, 2.16]]
}
```

This is a JSON member within the reference object. Each map supplies at least
two `[reference_seconds, recording_seconds]` knots; both axes must strictly
increase. All reference attack times and section boundaries must lie within
the knot range. No fitted shifts, extrapolation, best-map selection or score
feedback. A `null` map means identity. Every supplied map is gated separately;
corpus totals use the primary map only (no denominator inflation).

Create a manifest with one entry per frozen recording, with file paths relative
to the manifest or absolute, and the SHA-256 of the exact reference JSON bytes
(e.g. `sha256sum reference.json`). Example:

```json
{
  "schema_version": 1,
  "tolerance_ms": 50,
  "songs": [
    {
      "id": "recording-001",
      "split": "test",
      "duration": 3.0,
      "reference": "reference.json",
      "reference_sha256": "<64 lowercase hexadecimal characters>",
      "before": "before/raw/recording-001.json",
      "after": "after/raw/recording-001.json"
    }
  ]
}
```

Native input is the unmodified JSON object with `noteEvents`: each event must
have finite `start`, `end` and integer `midi`. A reported truncated stream or
inconsistent duration/coverage fails closed; an explicitly empty event array is
legal. Use `--require-coverage` to require the native declarations `duration`,
`noteEventsCoverageEnd` and `noteEventsTruncated: false` (older JSON may not
declare them). Use `--require-holdout` for frozen test/holdout comparisons;
a diagnostic single recording is not a held-out corpus. The manifest must list
all intended songs; this tool cannot verify which recordings were used for
training or whether the reference alignment is valid.

## Run

```sh
python scripts/recognition-benchmark/test_compare_frozen_native.py
python scripts/recognition-benchmark/compare_frozen_native.py manifest.json \
  --require-holdout --require-coverage --output comparison.json
```

The report contains exact checksums, full totals, section counts, missing and
unmatched event indices, possible same-pitch competitors, exact duplicate rows
(not automatically errors), and lost/recovered reference attack indices.
Corpus totals are reported by split and held-out union. The gate exits **1**
if extra or missed attacks increase anywhere for any song, section or supplied
map, even if aggregate F1 improves. Invalid/missing input exits **2** instead
of dropping a recording. The report is still written when the gate fails
because of a regression. Exit **0** means no count regression against these
labels, not that the output is accurate or all recordings have been evaluated.
Reference IDs can be ambiguous when same-pitch windows overlap, so changed
match identity is reported separately from the count gate.
