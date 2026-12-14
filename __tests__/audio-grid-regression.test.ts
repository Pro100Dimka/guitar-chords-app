import { resolveStringVoices } from "../src/components/transcription-grid";
import {
  recordedGuitarTablature,
  recordedGuitarScore
} from "../src/components/recorded-guitar-tablature";
import {
  TAB_METERS,
  tabNoteEnd,
  tablatureLength,
  normalizeTablature
} from "../src/components/tablature";
import { tabBarCoverage } from "../src/screens/play/tablature-editor";
import { audioTime } from "../src/components/score-grid";

const event = (
  start: number,
  end: number,
  midi = 52,
  onsetEvidence = 0.75
) => ({ start, end, midi, onsetEvidence, noteEvidence: 0.9 });
const score = (
  count: number,
  beats: number,
  bpm: number,
  division: number,
  lead = 0,
  withTempo = true
) => {
  const duration = lead + (count * beats * 60) / bpm;
  return recordedGuitarTablature(
    {
      tempo: withTempo ? bpm : null,
      segments: [],
      noteEventsVersion: 1,
      noteEvents: Array.from({ length: count * beats * division }, (_, i) => {
        const start = lead + (i * 60) / bpm / division;
        return event(
          start,
          start + 60 / bpm / division - 0.02,
          [40, 47, 52, 55][i % 4],
          i % (beats * division) === 0 ? 0.98 : 0.67
        );
      })
    },
    duration
  )!;
};
test.each([
  [8, 3, 120],
  [90, 4, 119.6],
  [13, 5, 114.85],
  [31, 3, 77.3],
  [75, 4, 156.72]
])("keeps full bars %i × %i/4 at %f", (n, m, bpm) => {
  const tab = score(n, m, bpm, 1);
  expect(tab.tempo).toBe(bpm);
  expect(tab.beatsPerBar).toBe(m);
  expect(tab.barCount).toBe(n);
  expect(audioTime(tab, tablatureLength(tab))).toBeCloseTo(
    (n * m * 60) / bpm,
    5
  );
});
test("short releases give eight written eighths and a complete measure", () => {
  const tab = score(1, 4, 120, 2);
  expect(tab.notes.map((n) => n.duration)).toEqual(Array(8).fill(12));
  expect(tab.notes[0].soundingSeconds).toBeCloseTo(0.23);
  expect(tabBarCoverage(tab, 0)).toEqual({
    covered: 96,
    expected: 96,
    overflow: false
  });
  expect(tab.rests).toEqual([]);
});
test("unknown chords cannot override the pulse or initial silence", () => {
  const tab = score(12, 4, 137, 1, 2.73, false);
  expect(tab.tempo).toBeCloseTo(137);
  expect(tab.audioOffset).toBeCloseTo(2.73);
  expect(tab.notes[0].tick).toBe(0);
  expect(tab.barCount).toBe(12);
});
const bars = [
  { numerator: 3, denominator: 4, beats: [0, 0.5, 1, 1.5] },
  { numerator: 4, denominator: 4, beats: [1.5, 2, 2.55, 3.2, 4] }
];
test("ties continuing strings across a meter change without stealing another voice", () => {
  const tab = recordedGuitarTablature(
    {
      tempo: 120,
      rhythmGrid: { bars },
      noteEventsVersion: 1,
      noteEvents: [event(1, 2, 40), event(1.5, 2.55, 64)]
    },
    4
  )!;
  expect(tab.notes[0]).toMatchObject({
    string: 0,
    tick: 48,
    duration: 24,
    tie: true
  });
  expect(tabNoteEnd(tab, tab.notes[0])).toBe(96);
  expect(tab.notes.find((n) => n.string === 5)).toMatchObject({
    tick: 72,
    duration: 48
  });
  expect(tab.rests).toEqual([
    { tick: 0, duration: 48 },
    { tick: 120, duration: 48 }
  ]);
});
test("shares native beat anchors across separately tuned parts and allows mid-bar changes", () => {
  const part = {
    duration: 4,
    noteEventsVersion: 1,
    noteEvents: [event(2, 3.2, 38)],
    tuning: [38, 45, 50, 55, 59, 64]
  };
  const tab = recordedGuitarScore(
    {
      tempo: 120,
      rhythmGrid: { bars },
      guitarParts: [part, { ...part, capo: 2, noteEvents: [event(2, 3.2, 40)] }]
    },
    4,
    [{ start: 2, end: 4, chord: "D/F#", confidence: 0.88 }]
  )!;
  expect(tab.tracks?.[0].grid).toEqual(tab.grid);
  expect(tab.tracks?.[0].notes[0]).toMatchObject({
    tick: 96,
    string: 0,
    fret: 0
  });
  expect(tab.notes[0]).toMatchObject({ tick: 96, string: 0, fret: 0 });
  expect(tab.chords).toEqual([{ tick: 96, name: "D/F#" }]);
});
test("a measured pulse beyond the manual tempo slider keeps the source score", () => {
  const tempo = 200.115656;
  const beats = [0, 1, 2, 3, 4].map((n) => (n * 60) / tempo);
  const tab = recordedGuitarTablature(
    {
      tempo,
      noteEventsVersion: 1,
      noteEvents: [event(0, beats[1])],
      rhythmGrid: { bars: [{ numerator: 4, denominator: 4, beats }] }
    },
    beats[4]
  );
  expect(tab?.tempo).toBe(tempo);
  expect(tab?.notes[0].duration).toBe(24);
});
test("labels a changing gesture without synthesizing a preset", () => {
  const events = [
    event(0, 0.28, 40),
    event(0.009, 0.32, 47),
    event(0.019, 0.31, 52),
    event(0.5, 0.55, 52),
    event(0.5, 0.56, 59),
    event(1, 1.9, 40),
    event(1.25, 2, 47),
    event(1.5, 2.6, 52),
    event(1.75, 2.6, 59)
  ];
  const tab = recordedGuitarTablature(
    {
      tempo: 120,
      rhythmGrid: { bars },
      noteEventsVersion: 1,
      noteEvents: events
    },
    4
  )!;
  expect(tab.notes[0]).toMatchObject({
    attackKind: "strum",
    pick: "downBrush"
  });
  expect(tab.notes[3].attackKind).toBe("muted");
  expect(tab.notes.some((n) => n.attackKind === "arpeggio")).toBe(true);
  expect(tab.notes.filter((n) => n.attackKind)).toHaveLength(events.length);
});

test("keeps independently corroborated weak reattacks without admitting bare pitch bumps", () => {
  const tab = recordedGuitarTablature(
    {
      tempo: 120,
      rhythmGrid: {
        bars: [{ numerator: 4, denominator: 4, beats: [0, 0.5, 1, 1.5, 2] }]
      },
      noteEventsVersion: 1,
      noteEvents: [
        event(0.105, 0.405, 52, 0.92),
        {
          ...event(0.405, 0.9, 52, 0.42),
          onsetRiseEvidence: 0.44
        },
        event(1.02, 1.6, 57, 0.4)
      ]
    },
    2
  )!;
  const attacks = tab.notes
    .filter((n) => n.attackSeconds !== undefined)
    .map((n) => n.attackSeconds);
  expect(attacks).toHaveLength(2);
  expect(attacks![0]).toBeCloseTo(0.105);
  expect(attacks![1]).toBeCloseTo(0.405);
});

test("an unmetered passage retains its exact releases, padding and continuations", () => {
  const tab = recordedGuitarTablature(
    {
      tempo: null,
      noteEventsVersion: 1,
      noteEvents: [event(0.6, 4.31, 45), event(4.9, 6.25, 61)]
    },
    7.11
  )!;
  expect(tab.unmetered).toBe(true);
  expect(tab.grid).toBeUndefined();
  expect(tab.notes[0].tie).toBe(true);
  expect(audioTime(tab, tabNoteEnd(tab, tab.notes[0]))).toBeCloseTo(4.31, 4);
  for (let i = 0; i < tab.barCount!; i++)
    expect(tabBarCoverage(tab, i)).toEqual({
      covered: 96,
      expected: 96,
      overflow: false
    });
});

test("a position shift releases only incompatible fretted voices and keeps measured sustain", () => {
  const tab = recordedGuitarTablature(
    {
      tempo: 120,
      rhythmGrid: { bars },
      noteEventsVersion: 1,
      noteEvents: [event(0, 2, 41), event(0, 2, 45), event(1, 2, 83)]
    },
    4
  )!;
  const low = tab.notes.find((n) => n.string === 0)!;
  const open = tab.notes.find((n) => n.string === 1)!;
  expect(low.soundingSeconds).toBe(2);
  expect(audioTime(tab, tabNoteEnd(tab, low))).toBe(1);
  expect(audioTime(tab, tabNoteEnd(tab, open))).toBe(2);
  expect(tab.notes.find((n) => n.fret === 19)).toBeTruthy();
});

test("short gates in a steady voice retain eighths without lengthening a true short attack", () => {
  const result = recordedGuitarTablature(
    {
      tempo: 120,
      noteEventsVersion: 1,
      rhythmGrid: {
        bars: [{ numerator: 4, denominator: 4, beats: [0, 0.5, 1, 1.5, 2] }]
      },
      noteEvents: Array.from({ length: 8 }, (_, i) =>
        event(i / 4, i / 4 + (i === 4 ? 0.061 : 0.18), i % 2 ? 57 : 52)
      )
    },
    2
  )!;
  expect(result.notes.map((n) => n.duration)).toEqual([
    12, 12, 12, 12, 3, 12, 12, 12
  ]);
  expect(result.notes[4].attackSeconds).toBe(1);
  expect(result.notes[1].soundingSeconds).toBeCloseTo(0.18);
  expect(result.rests).toEqual([{ tick: 51, duration: 9 }]);
});
test("polyphony keeps an independent bass release across a change in local pulse", () => {
  const result = recordedGuitarTablature(
    {
      tempo: 120,
      noteEventsVersion: 1,
      rhythmGrid: { bars },
      noteEvents: [event(1, 2.55, 40), event(1.5, 2, 64), event(2, 2.55, 66)]
    },
    4
  )!;
  expect(result.notes.find((n) => n.fret === 2)?.voice).toBe(2);
  expect(result.notes[0].tie).toBe(true);
  expect(audioTime(result, tabNoteEnd(result, result.notes[0]))).toBeCloseTo(
    2.55,
    4
  );
  expect(
    result.notes.filter((n) => n.attackSeconds !== undefined)
  ).toHaveLength(3);
});

test("rounding a string release cannot reopen an incompatible fretted position", () => {
  const notes = [
    {
      string: 0,
      fret: 1,
      tick: 0,
      duration: 21,
      attackSeconds: 0,
      soundingSeconds: 0.5
    },
    {
      string: 2,
      fret: 9,
      tick: 21,
      duration: 3,
      attackSeconds: 0.44,
      soundingSeconds: 0.055
    },
    {
      string: 0,
      fret: 1,
      tick: 24,
      duration: 12,
      attackSeconds: 0.5,
      soundingSeconds: 0.25
    }
  ];
  resolveStringVoices(notes, {
    tempo: 120,
    beatsPerBar: 4,
    grid: [
      { tick: 0, numerator: 4, denominator: 4, beats: [0, 0.5, 1, 1.5, 2] }
    ]
  });
  expect(notes[0].duration).toBe(21);
  expect(notes[0].soundingSeconds).toBe(0.5);
  notes[0].fret = 0;
  resolveStringVoices(notes, {
    tempo: 120,
    beatsPerBar: 4,
    grid: [
      { tick: 0, numerator: 4, denominator: 4, beats: [0, 0.5, 1, 1.5, 2] }
    ]
  });
  expect(notes[0].duration).toBe(24);
});

test("preserves a native 9/8 grid when the recording ends in silence", () => {
  const raw = {
    tempo: 120,
    rhythmGrid: {
      bars: [
        {
          numerator: 9,
          denominator: 8,
          beats: Array.from({ length: 10 }, (_, i) => 0.75 + i / 4)
        }
      ]
    },
    noteEventsVersion: 1,
    noteEvents: Array.from({ length: 9 }, (_, i) =>
      event(0.75 + i / 4, 0.98 + i / 4)
    )
  };
  const clean = recordedGuitarTablature(raw, 3)!;
  expect(clean).toMatchObject({
    barCount: 1,
    audioOffset: 0.75,
    beatsPerBar: 9,
    beatUnit: 8
  });
  expect(recordedGuitarTablature(raw, 11)).toEqual(clean);
  expect(tabBarCoverage(clean, 0).covered).toBe(108);
  expect(TAB_METERS).toContainEqual([clean.beatsPerBar, clean.beatUnit]);
});

test.each([event(3.9, 5.1), event(4.2, 5.9)])(
  "an incomplete grid cannot discard a late attack or a sustained tail",
  (last) => {
    const tab = recordedGuitarTablature(
      {
        tempo: 120,
        rhythmGrid: { bars },
        noteEventsVersion: 1,
        noteEvents: [event(1, 1.2), last]
      },
      6
    )!;
    expect(tab.grid).toBeUndefined();
    expect(audioTime(tab, tabNoteEnd(tab, tab.notes.at(-1)!))).toBeCloseTo(
      last.end,
      3
    );
  }
);

const straightBar = (noteEvents: ReturnType<typeof event>[]) =>
  recordedGuitarTablature(
    {
      tempo: 120,
      rhythmGrid: {
        bars: [{ numerator: 4, denominator: 4, beats: [0, 0.5, 1, 1.5, 2] }]
      },
      noteEventsVersion: 1,
      noteEvents
    },
    2
  )!;

test("preserves independent acoustic release evidence across score normalization", () => {
  const input = [
    { ...event(0, 0.18, 52), offsetFallEvidence: 0.79 },
    event(0.5, 0.67, 55)
  ];
  const tab = straightBar(input);
  expect(tab.notes[0].offsetEvidence).toBeCloseTo(0.79);
  expect(tab.notes[0].soundingSeconds).toBeCloseTo(0.18);
  expect(tab.notes[0].attackSeconds).toBeCloseTo(0);
  const reopened = normalizeTablature(JSON.parse(JSON.stringify(tab)))!;
  expect(reopened.notes[0].offsetEvidence).toBeCloseTo(0.79);
  expect(reopened.notes[0].soundingSeconds).toBeCloseTo(0.18);
  expect(reopened.notes[0].duration).toBe(tab.notes[0].duration);
  expect(
    normalizeTablature({
      ...tab,
      notes: [{ ...tab.notes[0], offsetEvidence: 1.2 }, ...tab.notes.slice(1)]
    })
  ).toBeUndefined();
});

test("a repeated brush shares one musical value despite staggered starts and damped releases", () => {
  const tab = straightBar(
    Array.from({ length: 8 }, (_, i) =>
      [40, 47, 52].map((midi, string) =>
        event(i / 4 + 0.009 * string, i / 4 + 0.16, midi)
      )
    ).flat()
  );
  expect(tab.notes.map((n) => n.duration)).toEqual(Array(24).fill(12));
  expect(tab.notes[2].soundingSeconds).toBeCloseTo(0.142);
  expect(tab.notes[2].attackSeconds).toBeCloseTo(0.018);
  expect(tab.rests).toEqual([]);
});

test("natural overlap in a picked figure cannot erase a longer bass or a real short note", () => {
  const tab = straightBar(
    Array.from({ length: 8 }, (_, i) =>
      event(
        i / 4,
        Math.min(2, i / 4 + (i === 0 ? 0.5 : i === 5 ? 0.0625 : 0.32)),
        [40, 47, 52, 55][i % 4]
      )
    )
  );
  expect(tab.notes.map((n) => n.duration)).toEqual([
    24, 12, 12, 12, 12, 3, 12, 12
  ]);
  expect(tab.notes[1].soundingSeconds).toBeCloseTo(0.32);
  expect(tab.rests).toEqual([{ tick: 63, duration: 9 }]);
});

test("a long-short triplet correctly tags both the quarter and the eighth", () => {
  const tab = straightBar(
    Array.from({ length: 4 }, (_, i) => [
      event(i / 2, i / 2 + 0.3, 45),
      event(i / 2 + 1 / 3, i / 2 + 0.49, 52)
    ]).flat()
  );
  expect(tab.notes.map((n) => n.tuplet?.denominator)).toEqual([
    4, 8, 4, 8, 4, 8, 4, 8
  ]);
  expect(tab.notes.map((n) => n.duration)).toEqual([
    16, 8, 16, 8, 16, 8, 16, 8
  ]);
  expect(tab.rests).toEqual([]);
});
