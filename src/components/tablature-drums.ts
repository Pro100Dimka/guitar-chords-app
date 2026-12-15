/** Lane order in the score runs from the bottom of the staff to the top. */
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
    step: "A",
    octave: 5
  },
  {
    sample: "cymbal",
    label: "TabDrumCymbal",
    short: "CY",
    midi: 49,
    step: "B",
    octave: 5
  }
] as const;

export const drumScoreKey = (lane: number) =>
  `score:drum:${TAB_DRUMS[lane].sample}`;
