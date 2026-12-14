# Follow-up: device confirmation, quiet replucks and bar phase

2026-12-14, branch `codex/mobile-audio-import`. This continues
[the frozen iPhone source-attack comparison](iphone-recognition-source-attacks.md).
The main pulse/duration problem is still open.

## What the new iPhone import establishes

After installing `FreeTune-c9f0141.ipa`, the owner imported the complete recording
again. The saved song fetched from the new app container equals the previously
computed `c9f0141` score exactly. Thus the source-attack correction is confirmed
on the actual device, not just through Node replay. Native tempo remains
133.643745; display rounding does not change the score clock.

Diagnostic mode was off in this container. There is no new intermediate trace
for this import; the saved score and the prior complete device capture are the
available evidence. No new native decoding parity claim follows from this.

## Quiet centre replucks

The lateral recovery path substituted the selected side phrase and retained a
centre event only with a dominant guitar stem estimate and a large pluck score.
This could discard a genuine repeated pluck while both side views continued
hearing the old pitch. It is distinct from adding a false side onset.

The added path requires strong pitch and onset heads in the mix, tonal/physical
pluck evidence, no dominant competing source, and an already-held pitch in both
auxiliary views. Those views support the pitch only; they do not provide or
duplicate the attack. Missing corroboration, onset-free ringing and dominant
vocal cases do not pass. Pitch-interval sweeps keep cost linear after indexing.

On the frozen device native JSON it restores Eb3 at 29.205079 seconds and C3 at
32.160181 seconds. Against the unchanged first-eight-measure reference alignment:

| Metric | Original device baseline 502e963 | c9f0141, device-confirmed | New replay |
| --- | --- | --- | --- |
| Reference attacks | 128 | 128 | 128 |
| Matched attacks | 97 | 97 | 99 |
| Missed attacks | 31 | 31 | 29 |
| Extra attacks | 117 | 110 | 110 |
| Previously correct attacks lost | — | 0 | 0 |
| Corrected written quarter durations | — | 0 | 0 |

Relative to c9f0141, exactly these two acoustic attacks are added across the full
recording and no acoustic attack is removed. Later sections have no added or
removed acoustic attacks from this repluck correction. This does not establish
that the existing late-section notes, written durations or source ownership are
correct. The new replay equals its saved/reopened score.

The same 15 independent recordings / 30 original-and-panned inputs remain at
the previous matched-note counts: no previously matched note lost or recovered,
5 development and 7 held-out extras removed relative to 502e963. These are reused
regression controls, not a newly unseen final evaluation. Four earlier controlled
three-source mixtures also produce identical before/after scores, but their
single-track outputs do not prove successful independent-guitar separation.

## Native repeating-figure phase and recording edges

Two concrete limitations in `rhythm::repeating_figure` are corrected:

1. `count % span == 0` rejected a repeating timbral figure solely because the
   recording stopped inside a measure. Compare observed repetitions without
   requiring a complete final measure; normalize accent means by actual returns.
2. Only the first attack was tested as the dark recurring bar accent. Search
   beat-aligned candidate phases using at least four observed returns, and
   retain the initial pickup before the selected recurring downbeat.

The last clock boundary continues the observed period if it lies beyond the
last attack. No note, pause or playback-speed change is introduced. Candidate
meters and tempo subdivisions remain in competition; the change neither forces
4/4 nor halves tempo.

The two regressions fail before the corresponding corrections and pass after
them. All 17 production-rhythm module tests pass, including fast quarters,
subdivisions, 3/4, 5/4, compound meters, tempo changes, rests and quiet pickups.
The native release library builds with production `offline-chords` features.

Actual route-3 desktop inference on all 15 complete independent recordings and
both channel conditions gives exactly the old rhythm grids, native notes and
saved/reopened scores. On the full Lumen desktop probe, notes and rhythm grid
also remain identical: tempo 133.834515 before and after. This differs from the
device decoder's result and is explicitly not a new iPhone engine measurement.
These fixes address supported repeating figures; they **do not repair the
octave selection on Lumen**, where that path does not accept the observed train.

## Remaining alignment limitation

An evaluation-only section experiment fits low-register attacks from the frozen
original native packet and checks treble attacks not used in fitting. It observes
roughly 0.18–1.3 seconds of drift relative to the initial affine map in several
middle sections. One later section reaches the allowed scale boundary, and the
last section has too few bass anchors. This is insufficient to validate the
arrangement throughout the song. These exploratory section matches are not
published as final whole-song accuracy and do not alter inference or the frozen
first-eight-measure comparison.

No tolerance is changed: one-to-one same-MIDI onset matching remains 50 ms,
written-duration tolerance 1/48 quarter, barline tolerance 70 ms. The pulse still
needs an independently supported musical hierarchy. Written durations, late
arrangement alignment, dense vocal attribution and guitar-part separation remain
unfinished; the above measurements must not be read as completion of those tasks.

## Source-route ablation and decoder parity check

All three desktop routes process the full 319.2-second FFmpeg-decoded recording,
then use the same frozen initial alignment, exact pitches and one-to-one 50 ms
matching on the first eight reference measures:

| Native note input | Matched | Missed | Extra |
| --- | --- | --- | --- |
| Original mix, route 0 | 98 | 30 | 118 |
| Guitar mask, route 2 | 91 | 37 | 115 |
| Current adaptive processing, route 3 | 97 | 31 | 110 |

The available guitar mask loses seven reference matches to remove three extras
relative to the mix. This does not justify replacing the phone's adaptive route.
Route 2's standalone rhythm detector receives the processed signal, whereas
mobile route 3 tracks rhythm on the original mix; its tempo/notation must not be
represented as the phone feature's result. No HTDemucs result is substituted.

`stereo_probe.py --route {0,1,2,3}` makes the source ablation explicit, with route
3 remaining its default. `ios_frontend_probe.py` separately reproduces the Swift
high-pass, preferred-channel decision, 257-phase sinc conversion and Int16
rounding at the original file sample rate. The polyphase implementation produces
the same complete native JSON as its vector evaluation on this recording.

This still **fails device decoder parity**. FFmpeg yields 14,076,720 source
frames at 44.1 kHz / 319.2 seconds. The device's native duration is 319.242437
seconds, and its events/grid differ. The MP3 packet metadata reports 1,105
leading skipped samples; compressed-audio priming/padding is a remaining decoder
boundary to investigate. FFmpeg explicitly accounts for decoder delay when
writing the leading skip ([FFmpeg source](https://www.ffmpeg.org/doxygen/trunk/mp3enc_8c_source.html)).
No song-specific time shift is added to recognition to conceal this difference.
Only replay **after captured device native JSON** has established exact device
score parity so far.

## Inspecting individual notes

`render_score_diff.py` produces a standalone offline HTML table with a measure
selector and before/after changes filter. It shows reference positions, exact
pitches, acoustic attack seconds, written musical values and separate string/fret
choices. Strings use conventional thin-to-thick numbering, 1–6. Every reference
and prediction is displayed at most once. The command refuses to render a range
whose alignment is not validated and verifies the frozen reference checksum:

```text
python scripts/recognition-benchmark/render_score_diff.py --reference <aligned-reference.json> --alignment <frozen-alignment.json> --before <baseline-score.json> --after <candidate-score.json> --duration 319.242437 --reference-meter 4/4 --output <comparison.html>
```

An independent read with PyGuitarPro 0.11 agrees with AlphaTab on every note in
all three GP5 tracks (403 / 1643 / 67), including starts, durations, pitches,
strings, frets and ties. This rules out a parser discrepancy in those events,
but does not establish that the tab's arrangement exactly matches the recording.
The meter argument annotates only the finished report's GP positions for this
uniform reference range; it never enters recognition or scoring. Without it,
the report displays elapsed fractions of the reference measure. App positions
come from the score's own saved clock; unmetered layout pages are not shown as
detected measures.
