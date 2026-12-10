import {
  normalizeTablature,
  tablatureLength,
  tablatureText
} from "../src/components/tablature";
import {
  audioTick,
  audioTime,
  barStart,
  barAt,
  performedTick,
  musicalTick
} from "../src/components/score-grid";
const source = {
  version: 3,
  tempo: 119.6,
  beatsPerBar: 3,
  notes: [],
  audioOffset: 2.75,
  grid: [
    { numerator: 3, denominator: 4, pickup: true, beats: [2.75, 3.2] },
    { numerator: 3, denominator: 4, beats: [3.2, 3.73, 4.2, 4.71] },
    {
      numerator: 7,
      denominator: 8,
      beats: [4.71, 5, 5.26, 5.53, 5.8, 6.09, 6.37, 6.67]
    }
  ]
};
test("preserves a pickup, fractional tempo, long leading silence and changing meter", () => {
  const tab = normalizeTablature(source)!;
  expect(normalizeTablature(JSON.parse(JSON.stringify(tab)))).toEqual(tab);
  expect(tab.barCount).toBe(3);
  expect(tablatureLength(tab)).toBe(180);
  expect(barStart(tab, 2)).toBe(96);
  expect(barAt(tab, 95.999)).toBe(1);
  expect(barAt(tab, 96)).toBe(2);
  expect(audioTime(tab, 48)).toBeCloseTo(3.73);
  expect(audioTick(tab, 5)).toBeCloseTo(108);
  expect(tablatureText(tab)).toContain("7/8");
  for (let t = 0; t <= 200; t += 0.25) {
    expect(audioTick(tab, audioTime(tab, t))).toBeCloseTo(t, 8);
    expect(musicalTick(tab, performedTick(tab, t))).toBeCloseTo(t, 8);
  }
});
test("rejects backwards, missing, non-finite and inconsistent beat anchors", () => {
  for (const beats of [
    [2, 2],
    [2, 1],
    [2, NaN],
    [3],
    [1, 2, 3, 4, 5],
    [1, 4]
  ]) {
    expect(
      normalizeTablature({
        ...source,
        grid: [{ ...source.grid[0], beats }, ...source.grid.slice(1)]
      })
    ).toBeUndefined();
  }
});
