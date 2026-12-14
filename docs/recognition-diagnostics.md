# One-import recognition diagnostics

Diagnostics are off by default, including in unsigned device builds. To arm
one import, create the empty JSON file `Documents/recognition-diagnostics-next.json`
inside FreeTune's container. The file can be placed through the existing paired
USB House Arrest connection. No filename, GP5 content, tempo, meter or reference
notes are read from the marker. No recording is copied or uploaded.

The next accepted file selection consumes the marker and writes a new directory
under `Documents/recognition-diagnostics/<timestamp>-<random>/`. Cancelling the
picker does not consume it. Another import requires another marker. Output
stages are numbered so optional guitar parts cannot overwrite one another:

- `native`: the entire unmodified native response, including source masks,
  separation route/levels, note evidence, full-mix rhythm and stereo views.
  A string bridge response is additionally retained as `native-wire`.
- `sources`: the packet after source selection/recovery and per-event source roles.
- `accepted-events`: validated attacks before fragment joining and fingering.
- `rhythm`: the incoming grid and tempo and the selected score clock, or null.
- `playable-events`: post-joining events and inferred tuning/capo.
- `groups`: actual grouped attacks, their original seconds and initial written
  durations on the selected clock.
- `articulation`: placed notes after attack classification, before voice decoding.
- `durations-and-voices`: notes after string/phrase duration decoding.
- `final-tablature`: the normalized score, including independent guitar tracks.

Legacy ungridded paths emit `groups` and `legacy-durations` instead of the
gridded articulation/voice stages. `manifest.json` records completion/cancellation/
failure, stage filenames and failed writes. Diagnostic snapshots are serialized
at the observation point, before later mutations. File writes are ordered;
diagnostic storage failures do not alter recognition. No observers or snapshots
are created during a normal import.

For a desktop replay of an already frozen native JSON, set
`FREETUNE_TRACE_DIRECTORY` before invoking `scripts/recognition-benchmark/score.cjs`.
This enables the same writer and stage observers while that adapter runs the
real import, submission, SQLite persistence and reopen path. Its stdout retains
the original score/reopened-score schema. A replay does not establish decoder,
resampler or source-view parity with iPhone.

Past iPhone runs that did not retain native JSON cannot be reconstructed from
the saved tablature: rejected model notes, source masks and independent stereo
views are absent. A fresh one-import capture is required before attributing an
iPhone-specific discrepancy to a native or source-filtering stage.
