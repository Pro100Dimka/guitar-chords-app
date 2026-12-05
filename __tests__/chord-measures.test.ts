import {
  fitMeasuresToScale,
  measurePosition,
  scaleChordChoices
} from "../src/screens/play/chord-measures";
import { reorderChords } from "../src/screens/play/chord-order";

test("the tonic and scale mode determine chord membership, with no filter when cleared", () => {
  const chords = ["Am", "A", "C", "E", "Em", "E7", "F", "F#m"];
  expect(
    scaleChordChoices({ root: "A", mode: "naturalMinor" }, chords)
  ).toEqual(["Am", "C", "Em", "F"]);
  expect(
    scaleChordChoices({ root: "A", mode: "harmonicMinor" }, chords)
  ).toEqual(["Am", "E", "E7", "F"]);
  expect(
    scaleChordChoices({ root: "A", mode: "melodicMinor" }, chords)
  ).toEqual(["Am", "E", "E7"]);
  expect(scaleChordChoices(null, chords)).toEqual(chords);
});

test("incompatible chords adapt individually while measure groups stay intact", () => {
  const measures = [
    ["Am", "C"],
    ["E", "Am"]
  ];
  expect(fitMeasuresToScale(measures, ["A", "C#m", "E", "F#m"])).toEqual([
    ["A", "C#m"],
    ["E", "A"]
  ]);
  expect(measures).toEqual([
    ["Am", "C"],
    ["E", "Am"]
  ]);
});

test.each([3, 4])(
  "two and three chords share a %s-beat measure, then advance and loop",
  (beats) => {
    const measures = [["Am", "F"], ["C", "G", "Em"], ["Dm"]];
    expect(measurePosition(measures, 0, 0, beats)).toEqual({
      index: 0,
      part: 0
    });
    expect(measurePosition(measures, 0, beats / 2 - 0.001, beats)).toEqual({
      index: 0,
      part: 0
    });
    expect(measurePosition(measures, 0, beats / 2, beats)).toEqual({
      index: 0,
      part: 1
    });
    expect(measurePosition(measures, 1, beats / 3 + 0.001, beats)).toEqual({
      index: 1,
      part: 1
    });
    expect(
      measurePosition(measures, 1, (2 * beats) / 3 + 0.001, beats)
    ).toEqual({ index: 1, part: 2 });
    expect(measurePosition(measures, 1, beats, beats)).toEqual({
      index: 2,
      part: 0
    });
    expect(measurePosition(measures, 1, 2 * beats, beats)).toEqual({
      index: 0,
      part: 0
    });
  }
);

test("reordering carries all parts of a divided measure and preserves its selection", () => {
  const measures = [["Am", "F", "G"], ["C"], ["Em"]];
  const moved = reorderChords(measures, 0, null, 0, 2);
  expect(moved.chords).toEqual([["C"], ["Em"], ["Am", "F", "G"]]);
  expect(moved.selected).toBe(2);
  expect(measures[0]).toEqual(["Am", "F", "G"]);
});
