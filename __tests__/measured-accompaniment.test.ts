import { markAttack } from "../src/components/guitar-articulation";
import {
  measuredAccompaniment,
  performedStrokes
} from "../src/components/measured-accompaniment";
import type { Tablature, TabNote } from "../src/components/tablature";
const score = (notes: TabNote[]) =>
  ({
    version: 3,
    tempo: 120,
    grid: [
      { tick: 0, numerator: 4, denominator: 4, beats: [0, 0.5, 1, 1.5, 2] }
    ],
    beatsPerBar: 4,
    barCount: 1,
    chords: [
      { name: "Bm", tick: 0 },
      { name: "A", tick: 30 }
    ],
    notes
  }) as Tablature;
test("irregular mixed strokes and their skipped slots are not synthesized preset hits", () => {
  const tab = score(
    [0, 1, 2]
      .map(
        (string) =>
          ({
            string,
            tick: 0,
            fret: 2,
            attackKind: "strum" as const
          }) as TabNote
      )
      .concat(
        [18, 30, 36, 52, 63, 81].map((tick, i) => ({
          tick,
          string: i % 3,
          fret: 3,
          attackKind: "picking" as const
        }))
      )
  );
  const strokes = performedStrokes(tab);
  expect(strokes[0].notes.map((n) => n.string)).toEqual([0, 1, 2]);
  expect(strokes.map((s) => s.tick)).toEqual([0, 18, 30, 36, 52, 63, 81]);
  expect(strokes[2].chord).toBe("A");
  const result = measuredAccompaniment(tab, undefined, 2)!;
  expect(result.sections.map((s) => s.kind)).toEqual(["strum", "picking"]);
  expect(result.sections.every((s) => !s.preset)).toBe(true);
});
test("directions and omissions are required for exact preset agreement", () => {
  const tab = score(
    [0, 24, 48, 72].map((tick) => ({
      string: 1,
      fret: 2,
      tick,
      pick: "downBrush",
      attackKind: "strum"
    }))
  );
  expect(measuredAccompaniment(tab, undefined, 2)!.sections[0].preset).toBe(
    "quarter"
  );
  delete tab.notes[1].pick;
  expect(measuredAccompaniment(tab, undefined, 2)!.sections[0].preset).toBe("");
});

test("a local accent follows isolated energy independently of confidence or input gain", () => {
  const stroke = (scale: number) => {
    const groups = [12, 19, 14, 48, 16, 10, 9].map((level, i) => ({
      tick: 12 * i,
      attack: [
        {
          midi: 40,
          start: i / 4,
          end: i / 4 + 0.18,
          guitarLevel: scale * level
        }
      ]
    }));
    const n: TabNote = { string: 0, fret: 0, tick: 36 };
    markAttack([n], groups, 3, [40, 45, 50, 55, 59, 64]);
    return n.accent;
  };
  expect(stroke(1)).toBe("accent");
  expect(stroke(0.001)).toBe("accent");
  expect(stroke(0)).toBeUndefined();
});
