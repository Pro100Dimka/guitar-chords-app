import { refineGuitarHarmony } from "../src/components/harmonic-events";

function input(onsets: [number, number[]][]) {
  const noteEvents = onsets.flatMap(([time, pitches]) =>
    pitches.map((midi) => ({
      midi,
      start: time,
      end: time + 0.2,
      onsetEvidence: 0.93,
      noteEvidence: 0.85
    }))
  );
  return {
    noteEventsVersion: 1,
    noteEvents,
    sourceEvidence: { version: 1, masks: noteEvents.map(() => [75, 55, 5, 2]) }
  };
}

const draft = [
  { start: 0, end: 1.4, chord: "C", confidence: 0.72 },
  { start: 1.4, end: 3, chord: "G", confidence: 0.74 }
];

test.each([1.24, 1.58])(
  "use a played change at %f in both adjacent chords",
  (time) => {
    const result = refineGuitarHarmony(
      input([
        [0, [48, 52, 55]],
        [0.7, [48, 52, 55]],
        [time, [43, 47, 50]],
        [2.2, [43, 47, 50]]
      ]),
      draft,
      3
    );
    expect(result.map((s) => [s.start, s.end])).toEqual([
      [0, time],
      [time, 3]
    ]);
    expect(draft[0].end).toBe(1.4);
  }
);

test("a melody, shared pitch or an explicit silence cannot pull the harmony", () => {
  const raw = input([
    [0, [48, 52, 55]],
    [1.22, [47]],
    [1.45, [43, 55]],
    [2.2, [43, 47, 50]]
  ]);
  expect(refineGuitarHarmony(raw, draft, 3)).toEqual(draft);
  const pause = [draft[0], { ...draft[1], start: 2 }];
  expect(refineGuitarHarmony(raw, pause, 3)).toEqual(pause);
});
