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

test.each<[number[], TabNote["pick"]]>([
  [[0, 0, 0.011, 0.022], "downBrush"],
  [[0.022, 0.011, 0.011, 0], "upBrush"],
  [[0, 0, 0, 0], undefined],
  [[0, 0.011, 0, 0.022], undefined],
  [[0, 0, 0.011, 0.011], undefined]
])(
  "brush direction uses separated string groups, including simultaneous frames %j",
  (times, expected) => {
    const tuning = [40, 45, 50, 55];
    const notes: TabNote[] = tuning.map((_, string) => ({
      tick: 0,
      string,
      fret: 0
    }));
    const attack = tuning
      .map((midi, i) => ({ midi, start: times[i], end: 0.4 }))
      .sort((a, b) => a.start - b.start);
    markAttack(notes, [{ tick: 0, attack }], 0, tuning);
    expect(notes.map((n) => n.pick)).toEqual(
      Array(notes.length).fill(expected)
    );
  }
);

test("slow detached arpeggios remain picking and cannot extend across a rest or a scale", () => {
  const groups = [40, 47, 52, 55, 64, 65, 67, 69].map((midi, i) => {
    const start = i * 0.8 + (i >= 4 ? 2.4 : 0);
    return {
      tick: i * 24 + (i >= 4 ? 72 : 0),
      attack: [{ midi, start, end: start + 0.4 }]
    };
  });
  const kinds = groups.map(({ tick }, i) => {
    const n: TabNote = { tick, string: 0, fret: 0 };
    markAttack([n], groups, i, [40, 45, 50, 55, 59, 64]);
    return n.attackKind;
  });
  expect(kinds).toEqual([
    "picking",
    "picking",
    "picking",
    "picking",
    "single",
    "single",
    "single",
    "single"
  ]);
});

test("pinching two strings in a picking figure does not split the surrounding plucks", () => {
  const groups = [[40], [52, 59], [47], [55, 64], [52]].map((pitches, i) => ({
    tick: i * 12,
    attack: pitches.map((midi) => ({ midi, start: i / 4, end: i / 4 + 0.39 }))
  }));
  const n: TabNote = { tick: 24, string: 1, fret: 2 };
  markAttack([n], groups, 2, [40, 45, 50, 55, 59, 64]);
  expect(n.attackKind).toBe("picking");
});
