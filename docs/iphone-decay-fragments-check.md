# Correlated side decay fragments

Baseline: installed `dba7138` IPA; complete iPhone capture
`1797289132193-96h1enha`, native SHA256
`c68a6c7f20d5f0aa0b9af571704e7618c3b2488ad3328f7d4585606faa41cbc4`.
Source fingerprint after the change:
`21817554ea4f98da8571b3f8225b59e6042cf92f79bed110dad587646a03af57`.

The original and filtered stereo-difference views can both fragment a decay.
Their agreement alone previously promoted the fragment to another pluck. The
new rule joins a touching, weaker fragment to its preceding side event only
when both side views show declining onset heads and the primary projection
hears a continuous tone with little physical pluck evidence. A coincident or
intervening primary attack vetoes joining, including attacks displaced beyond
the usual matching radius. Strong side attacks and a continuous filtered view
remain separate. The original native JSON stays immutable; the joined event
retains the full decay. `sources.decayFragments` records before/fragment/merged
events for device diagnosis.

The import recognizer receives no reference data. Evaluation uses the unchanged
frozen affine alignment (offset 5.684156994377831 s, scale 1.0464495075315483),
one-to-one same-pitch onset matching within 50 ms, barlines within 70 ms and
written durations/positions within 1/48 quarter. Only GP track Guitar is scored.

| First eight bars | Installed baseline | Candidate |
| --- | ---: | ---: |
| Matched attacks / 128 | 99 | 99 |
| Extra attacks | 110 | 107 |
| Missed attacks | 29 | 29 |
| Correct written durations / 99 matches | 77 | 78 |
| Correct bar and quarter positions | 98 | 98 |

Zero previously correct notes or written durations are lost in this window.
Removed fragments are F4 at 6.583583 s, Bb3 at 14.676463 s and Eb4 at
29.448889 s. Removing the first fragment also fixes the adjacent Bb3 duration.

The full recording joins eight candidate fragments, including late sections
at 170.615873, 181.489705, 183.303946 and 269.926893 s. The fixed whole-song
comparison loses no previously matched attacks/durations, but late GP alignment
is unvalidated: the other five joins must not be advertised as five proven
false notes. The tempo and rhythm grid are unchanged.

Historical replay exactly reproduces the installed iPhone score. Candidate
import, SQLite save and reopen produce identical scores; this verifies parity
from native JSON onward, not a new device run. Source preparation is unchanged
on 35 cached regression inputs from 15 independent recordings plus five
learned-clock variants. The complete Nervy mix also produces exactly the same
saved score. These checks detect regressions; they do not establish source
separation quality for vocals or a dense mix. Targeted source and clock tests,
type checking and lint pass. Major transcription errors remain.
