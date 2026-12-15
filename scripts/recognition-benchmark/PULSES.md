# Isolated rhythm and notation benchmark

Use the same driver and two installed checkouts. Requires Rust with the
project's chfft dependency cached and Node with project dependencies. The
selected checkout supplies its own rhythm.rs and TypeScript transcriber, with
no app edits. Compare with the initial feature commit 106b6c2, whose
public native track entry has the same signature.

```sh
bash scripts/recognition-benchmark/run_pulses.sh "$OLD" original.csv balanced
bash scripts/recognition-benchmark/run_pulses.sh "$NEW" revised.csv balanced
```

This isolates timing errors. The tracker receives a 16 ms decay envelope and
a zero high-band envelope, no reference tempo, meter, source cues or chord
labels. To isolate the notation stage, the transcriber receives unquantized
synthetic pitch events on the measured grid. Notes release up to 20 ms early.
These tests do not exercise pitch extraction, separation, or music decoding.

Each mask crosses 33 starting quarter tempos (40 through 200 BPM, step 5),
seven signatures, and four note rates (1, 2, 4 and 3 attacks per quarter).
Each scenario contains twelve full measures and optionally an anacrusis. A
bar ending on a fractional step shortens the last note. The bit mask selects
the following independent variations, with all enabled effects combined.

| Bit value | Variation |
|---:|---|
| 1 | Reduced accent contrast |
| 2 | Shift selected onsets half a subdivision later |
| 4 | Leading silence |
| 8 | Single denominator-unit pickup |
| 16 | Gradual deceleration across successive bars |
| 32 | Abrupt deceleration halfway through |
| 64 | Meter change halfway through |
| 128 | Change note rate every third measure |

The default balanced mode runs the sixteen rows of a strength-two orthogonal
array plus eight single-factor probes, 22,176 cases. Every pair of binary
factors occurs in all four combinations on top of every base case. The
`all` mode enumerates the entire eight-factor product of 236,544 cases.
`smoke` runs the 924 regular cases. Do not describe pairwise coverage
as full enumeration.

The CSV reports duration-weighted meter accuracy, whole-measure count
(excluding pickup), one-to-one 70 ms downbeat and denominator-beat matches
including each partial measure's beats, and quarter tempo within 2%. Tempo
with changes is total written quarters per minute. A musical duration match
requires exact pitch, onset within 50 ms and duration within 1/48 quarter
after ties. No grid scores zero. The maximum error is only among matched
beats. The all_ok flag additionally requires both beat F1s and duration recall
to equal one and meter accuracy at least 98%.

Some equally accented pulse patterns are ambiguous. For example, two triplet
beats and six eighth notes can encode the same sound. Rates near the search
boundary can leave the normal range after a tempo change. These cases stay
in the totals.
