# Two picked guitar parts

The spatial ensemble path required three accepted sources even after its
independence check had found two. It now accepts two, including centre/side
placement. The new two-part path additionally requires independent physical
pluck evidence; wandering sustained pitch heads cannot establish a duet.
Delayed copies, octave copies, mono and sequential pan automation remain
negative controls. No GP data enters the recognizer.

`python scripts/recognition-benchmark/check_picked_parts.py` exercises the real
JS import, SQLite save and reopen on a synthetic centre/side duet in 3/4.
Both resulting parts retain the exact notes, written durations and clock they
produce alone. This checks routing; it does not validate native separation.

Actual iPhone capture `1797289132193-96h1enha`, native SHA256
`c68a6c7f20d5f0aa0b9af571704e7618c3b2488ad3328f7d4585606faa41cbc4`:
the guarded change leaves the saved score exactly unchanged. The unguarded
two-part experiment lost 7 previously matched attacks and 37 previously correct
written durations in the frozen first-eight-bar evaluation and was rejected.
The retained change fixes a routing limitation, **not the remaining Lumen
recognition errors**. It is not evidence that the recording contains two guitars.

In the evaluation GP5, Voice and Strings are silent in all first eight bars;
their first sounding bars are 9 and 25 respectively. Guitar contains 16 attacks
per bar there. Strings remains excluded from evaluation. The current iPhone
score still has 99/128 matched attacks, 110 extras, 29 misses and 77/99 correct
matched written durations. Frozen alignment and one-to-one matching are unchanged.

Source preparation was also compared before/after on 35 cached independent
native inputs (30 original/panned inputs from 15 recordings plus five current
learned-clock runs); all prepared packets were unchanged. These correlated
variants are regression checks, not 35 independent songs or a new native run.
