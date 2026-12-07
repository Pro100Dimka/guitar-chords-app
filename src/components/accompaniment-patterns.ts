export const ninePattern = "D-------D-----U---U-D---D---D-DU";
export const MAX_RHYTHM_STEPS = 32;

export const rhythms: {
  id: string;
  title: string;
  pattern: string;
  meter: 2 | 3 | 4;
  division: number;
  aliases?: string[];
}[] = [
  {
    id: "six",
    title: "RhythmSix",
    pattern: "D-DU-UDU",
    meter: 4,
    division: 2,
    aliases: ["шестерка", "шістка", "six", "6"]
  },
  {
    id: "four",
    aliases: ["четверка", "четвірка", "four", "4"],
    title: "RhythmFour",
    pattern: "D-U-D-U-",
    meter: 4,
    division: 2
  },
  {
    id: "quarter",
    title: "RhythmQuarter",
    pattern: "D-D-D-D-",
    meter: 4,
    division: 2
  },
  {
    id: "eighth",
    aliases: ["восьмерка", "вісімка", "eight", "8"],
    title: "RhythmEighth",
    pattern: "DUDUDUDU",
    meter: 4,
    division: 2
  },
  {
    id: "muted",
    aliases: [
      "шестерка с глушением",
      "шістка з глушінням",
      "шістка з глушкою",
      "шістка з приглушенням"
    ],
    title: "RhythmMuted",
    pattern: "D-XUD-XU",
    meter: 4,
    division: 2
  },
  {
    id: "five",
    aliases: ["пятерка", "п'ятірка", "п’ятірка", "five", "5"],
    title: "RhythmFive",
    pattern: "D-DU-UD-",
    meter: 4,
    division: 2
  },
  {
    id: "ballad",
    title: "RhythmBallad",
    pattern: "D--U-UDU",
    meter: 4,
    division: 2
  },
  {
    id: "bass",
    title: "RhythmBass",
    pattern: "B-D-B-D-",
    meter: 4,
    division: 2
  },
  {
    id: "waltz",
    title: "RhythmWaltz",
    pattern: "D-D-D-",
    meter: 3,
    division: 2
  },
  {
    id: "half",
    title: "RhythmHalf",
    pattern: "D---D---",
    meter: 4,
    division: 2
  },
  {
    id: "rock",
    title: "RhythmRock",
    pattern: "DDDDDDDD",
    meter: 4,
    division: 2
  },
  {
    id: "offbeat",
    title: "RhythmOffbeat",
    pattern: "-U-U-U-U",
    meter: 4,
    division: 2
  },
  {
    id: "shuffle",
    title: "RhythmShuffle",
    pattern: "D-UD-UD-UD-U",
    meter: 4,
    division: 3
  },
  {
    id: "gallop",
    title: "RhythmGallop",
    pattern: "D-DUD-DUD-DUD-DU",
    meter: 4,
    division: 4
  },
  {
    id: "syncopated-sixteenth",
    title: "RhythmSyncopatedSixteenth",
    // Attacks at sixteenth slots 0,4,7,10,12,13. Directions are a practical
    // alternating-hand rendition; a rhythmic score alone does not specify them.
    pattern: "D---D--U--D-DU--",
    meter: 4,
    division: 4
  },
  {
    id: "nine",
    aliases: ["девятка", "дев'ятка", "дев’ятка", "nine", "9"],
    title: "RhythmNine",
    pattern: "D--UD--U-U-UDUD-",
    meter: 4,
    division: 2
  },
  {
    id: "nine-alt",
    title: "RhythmNineVariant",
    aliases: ["девятка вариант 2", "дев’ятка варіант 2", "nine variant 2"],
    pattern: ninePattern,
    meter: 4,
    division: 4
  }
];
export const pickingPatterns: (typeof rhythms)[number][] = [
  {
    id: "pick-eight",
    title: "PickingEight",
    pattern: "B3231323",
    meter: 4,
    division: 2,
    aliases: ["восьмерка", "вісімка", "eight", "8"]
  },
  {
    id: "pick-four",
    title: "PickingFour",
    pattern: "B-3-2-1-",
    meter: 4,
    division: 2,
    aliases: ["четверка", "четвірка", "four", "4"]
  },
  {
    id: "pick-six",
    title: "PickingSix",
    pattern: "B32123",
    meter: 2,
    division: 3,
    aliases: ["шестерка 6/8", "шістка 6/8", "six notes 6/8", "6/8"]
  },
  {
    id: "pick-waltz",
    title: "PickingWaltz",
    pattern: "B32123",
    meter: 3,
    division: 2,
    aliases: ["вальс", "waltz", "3/4"]
  },
  {
    id: "pick-inside",
    title: "PickingInside",
    pattern: "B3A2B3A2",
    meter: 4,
    division: 2
  },
  {
    id: "pick-travis",
    title: "PickingTravis",
    pattern: "B2A1B2A1",
    meter: 4,
    division: 2
  },
  {
    id: "pick-rise",
    title: "PickingRise",
    pattern: "B4321234",
    meter: 4,
    division: 2
  }
];
export const allRhythms = [...rhythms, ...pickingPatterns];
