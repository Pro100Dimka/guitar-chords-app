/** Stable instrument IDs. The last two instruments share the top editor row. */
export const TAB_DRUMS = [
  {
    sample: "kick",
    label: "TabDrumKick",
    short: "BD",
    midi: 36,
    step: "F",
    octave: 4
  },
  {
    sample: "snare",
    label: "TabDrumSnare",
    short: "SD",
    midi: 38,
    step: "C",
    octave: 5
  },
  {
    sample: "snareSoft",
    label: "TabDrumSoftSnare",
    short: "SS",
    midi: 38,
    step: "D",
    octave: 5
  },
  {
    sample: "hat",
    label: "TabDrumHat",
    short: "HH",
    midi: 42,
    step: "G",
    octave: 5
  },
  {
    sample: "hatOpen",
    label: "TabDrumOpenHat",
    short: "OH",
    midi: 46,
    step: "G",
    octave: 5
  },
  {
    sample: "cymbal",
    label: "TabDrumCymbal",
    short: "C/R",
    midi: 49,
    step: "G",
    octave: 5
  },
  {
    sample: "ride",
    label: "TabDrumRide",
    short: "RD",
    midi: 51,
    step: "F",
    octave: 5
  }
] as const;

export const drumPosition = (lane: number) =>
  lane === 6 ? { string: 5, fret: 1 } : { string: lane, fret: 0 };

export const drumLane = (string: number, fret: number) =>
  string === 5 && fret === 1 ? 6 : string;

export const drumScoreKey = (lane: number, volume = 100) =>
  `score:drum:${TAB_DRUMS[lane].sample}${volume === 100 ? "" : `:v${volume}`}`;
