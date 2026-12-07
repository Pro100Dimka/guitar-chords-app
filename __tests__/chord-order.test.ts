import {
  chordDropIndex,
  movedChordIndex,
  reorderChords
} from "../src/screens/play/chord-order";

test("dropping a chord on its original slot keeps the same progression", () => {
  const progression = ["Am", "C", "Am"];
  const pattern = { 0: 0, 4: 2 };
  const next = reorderChords(progression, 2, pattern, 0, 0);
  expect(next.chords).toBe(progression);
  expect(next.pattern).toBe(pattern);
  expect(next.selected).toBe(2);
});

test("reorders duplicate names by identity and remaps the selected chord and recorded rhythm", () => {
  expect(
    reorderChords(["Am", "C", "Am", "G"], 2, { 0: 0, 4: 2, 8: 3 }, 0, 3)
  ).toEqual({
    chords: ["C", "Am", "G", "Am"],
    selected: 1,
    pattern: { 0: 3, 4: 1, 8: 2 }
  });
  expect(reorderChords(["Am", "C", "G"], 2, null, 2, 0)).toEqual({
    chords: ["G", "Am", "C"],
    selected: 0,
    pattern: null
  });
});
test.each([
  [0, 0, 0],
  [3, 1, 2],
  [1, 3, 2]
])(
  "a moved sequence has exactly one position per original chord (%i,%i,%i)",
  (_, from, to) => {
    expect(
      [0, 1, 2, 3].map((i) => movedChordIndex(i, from, to)).sort()
    ).toEqual([0, 1, 2, 3]);
  }
);
test("drop positions use measured centers and clamp at both ends", () => {
  const frames = [0, 70, 150, 240].map((x) => ({
    x,
    y: 0,
    width: 64,
    height: 44
  }));
  expect(chordDropIndex(frames, 0, { x: 250, y: 0 })).toBe(3);
  expect(chordDropIndex(frames, 3, { x: -500, y: 0 })).toBe(0);
  expect(chordDropIndex(frames, 1, { x: 5, y: 0 })).toBe(1);
  const wrapped = [...frames, { x: 0, y: 50, width: 64, height: 44 }];
  expect(chordDropIndex(wrapped, 3, { x: 0, y: 50 })).toBe(4);
  expect(chordDropIndex(wrapped, 4, { x: 150, y: -50 })).toBe(2);
  expect(reorderChords(["Am"], 0, null, 0, 8).chords).toEqual(["Am"]);
});
