import {
  chordDropIndex,
  movedChordIndex,
  reorderChords
} from "../src/screens/play/chord-order";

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
  expect(chordDropIndex([32, 102, 182, 272], 0, 250)).toBe(3);
  expect(chordDropIndex([32, 102, 182, 272], 3, -500)).toBe(0);
  expect(chordDropIndex([32, 102, 182, 272], 1, 5)).toBe(1);
  expect(reorderChords(["Am"], 0, null, 0, 8).chords).toEqual(["Am"]);
});
