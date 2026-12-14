# Actual iPhone check of dba7138

Capture `1797289132193-96h1enha`, complete, no diagnostic write errors.
The native/JS diagnostic token matches the delivered IPA. Native engine:
`small0-hierarchy-v2`, 66.939902 BPM, first measure starts at 5.665863 s.
The first written G2 is at tick zero. The first three attacks are individual
G2, Bb3 and F4, each written as a six-tick sixteenth; their acoustic sustain
is separately retained through let-ring metadata.

The saved song in the device database equals the captured final tablature.
Replaying the captured native JSON through commit dba7138 reproduces it exactly,
including the application save/reopen path. Native JSON SHA256:
`c68a6c7f20d5f0aa0b9af571704e7618c3b2488ad3328f7d4585606faa41cbc4`.

The frozen reference and alignment are unchanged. Only GP5 Guitar is scored;
Voice and Strings are excluded. First eight measures: 128 reference attacks,
99 pitch/onset matches, 29 missing and 110 unmatched predicted attacks.
98 notes have the correct written measure and quarter position. 77 of the
99 matched notes have the correct written duration; 22 remain incorrect.

Against the last actually installed c9f0141 result: 97 → 99 attack matches,
no previously correct match lost, two recovered; 75 previously matched
durations corrected. The two recovered notes also have correct durations.
Against the pre-fix 9da6cea local replay on device evidence, 77 durations were
corrected with the same 99 matched attacks. These are different baselines.

| Measure | Matched attacks | Correct written durations |
| --- | ---: | ---: |
| 1 | 12 | 11 |
| 2 | 9 | 9 |
| 3 | 16 | 15 |
| 4 | 14 | 12 |
| 5 | 11 | 3 |
| 6 | 8 | 5 |
| 7 | 14 | 10 |
| 8 | 15 | 12 |

Remaining examples pinpoint distinct stages:

- Bb3 at 6.571973 s is still in a two-note `strum` group. Its 18-tick
  physical-length estimate survives phrase writing; GP writes six ticks.
- F3 at 19.364535 s is followed by another detected F3 at 19.434195 s.
  Their ticks are 366 and 367.5. The first note is already shortened to
  1.5 ticks by articulation/string placement, before phrase duration resolution.
- C3 at 31.463583 s enters duration resolution with 30.75 ticks and leaves
  unchanged despite the next gesture being only six ticks away.

Thus the remaining faults include unremoved reattack candidates and insufficient
picked-phrase/independent-voice discrimination, not merely tempo scaling.

All 1919 native pitch observations exactly match the original device capture.
Its duration differs by 41 ms at the file tail; no alignment was refitted.
Later 20-second pulse windows stay approximately 66–67 BPM. Full late-section
GP note/duration accuracy is not claimed: their alignment is not validated.
One former final-score acoustic identity, D6 at 295.378866 s, is absent; D6 is
outside the GP guitar track's observed MIDI range 41–65. Source observations
are preserved. This does not establish correctness of the entire ending.
