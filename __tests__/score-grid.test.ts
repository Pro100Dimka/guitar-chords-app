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
import {
  tabBarCoverage,
  copyTabBar,
  deleteTabBar,
  insertTabBar
} from "../src/screens/play/tablature-editor";
import { indexStaffRows } from "../src/screens/play/tablature-rows";
import { tablatureMusicXml } from "../src/components/tablature-score";
import { localSongFragment } from "../src/components/local-song-fragment";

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

test("editor, virtualized staff and notation export use the same real measures", () => {
  const tab = normalizeTablature({
    ...source,
    rests: [
      { tick: 0, duration: 24 },
      { tick: 24, duration: 72 },
      { tick: 96, duration: 84 }
    ]
  })!;
  expect(tabBarCoverage(tab, 0)).toEqual({
    expected: 24,
    covered: 24,
    overflow: false
  });
  expect(tabBarCoverage(tab, 2)).toEqual({
    expected: 84,
    covered: 84,
    overflow: false
  });
  expect(copyTabBar(tab, 2).ticks).toBe(84);
  const rows = indexStaffRows(tab, 280, 6);
  expect(rows.get(rows.atTick(96)).start).toBe(96);
  expect(rows.get(rows.count - 1).end).toBe(180);
  const xml = tablatureMusicXml(tab, "A");
  expect(xml).toContain('implicit="yes"');
  expect(xml).toContain("<beats>7</beats><beat-type>8</beat-type>");
  const inserted = insertTabBar(tab, 1).tab!;
  expect(barStart(inserted, 3)).toBe(168);
  const restored = deleteTabBar(inserted, 1).tab!;
  expect(restored.rests).toEqual(tab.rests);
  expect(audioTime(restored, 180)).toBeCloseTo(6.67);
});
test("cutting inside an opening beat preserves absolute alignment for every track", () => {
  const part = {
    ...source,
    notes: [
      { string: 0, fret: 0, tick: 48, duration: 24 },
      { string: 0, fret: 2, tick: 108, duration: 12 }
    ]
  };
  const tab = normalizeTablature({ ...part, tracks: [part] })!;
  const fragment = localSongFragment(
    { artist: "", title: "", segments: [], duration: 6.67, tablature: tab },
    { start: 3.42, end: 5.11 }
  ).tablature!;
  expect(fragment.tracks?.[0].notes).toEqual(fragment.notes);
  expect(fragment.barCount).toBe(2);
  expect(fragment.grid?.at(-1)?.incomplete).toBe(true);
  expect(audioTime(fragment, tablatureLength(fragment))).toBeCloseTo(
    5.11 - 3.42,
    5
  );
  expect(audioTime(fragment, fragment.notes[0].tick)).toBeCloseTo(
    3.73 - 3.42,
    4
  );
  expect(audioTime(fragment, fragment.notes[1].tick)).toBeCloseTo(5 - 3.42, 4);
  expect(
    audioTime(fragment, fragment.notes[1].tick + fragment.notes[1].duration!)
  ).toBeCloseTo(5.11 - 3.42, 4);
});
