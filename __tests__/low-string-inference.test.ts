import { recordedGuitarTablature } from "../src/components/recorded-guitar-tablature";

const sequence = (bottom: number, shifted = 0, bass = 4) => {
  const noteEvents = Array.from({ length: 8 }, (_, i) =>
    [bottom, bottom + 7, bottom + 12].map((midi, j) => ({
      start: i * 0.5 + (j === 0 ? shifted : j * 0.01),
      end: i * 0.5 + 0.41,
      midi,
      noteEvidence: 0.86,
      onsetEvidence: 0.9
    }))
  ).flat();
  return {
    tempo: 120,
    noteEventsVersion: 1,
    noteEvents,
    separation: {
      version: 1,
      route: 3,
      events: noteEvents.map(() => [3, 1, bass, 78, 2, 5, 0])
    },
    sourceEvidence: { version: 1, masks: noteEvents.map(() => [85, 60, 4, 2]) }
  };
};
test("repeated plucked lows in a single guitar voicing permit a dropped sixth string", () => {
  const tab = recordedGuitarTablature(sequence(38), 4)!;
  expect(tab.tuning).toEqual([38, 45, 50, 55, 59, 64]);
  expect(tab.notes.filter((n) => n.string === 0 && n.fret === 0)).toHaveLength(
    8
  );
});
test("a bass line, an explicit tuning and ambiguous capo placement take precedence", () => {
  for (const raw of [
    sequence(38, 0.13),
    sequence(38, 0, 88),
    sequence(40),
    { ...sequence(38), separation: undefined }
  ])
    expect(recordedGuitarTablature(raw, 4)!.tuning).toBeUndefined();
  const explicit = [37, 45, 50, 55, 59, 64];
  expect(
    recordedGuitarTablature({ ...sequence(38), tuning: explicit }, 4)!.tuning
  ).toEqual(explicit);
});
