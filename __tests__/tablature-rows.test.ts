import { emptyTablature } from "../src/components/tablature";
import { indexStaffRows } from "../src/screens/play/tablature-rows";

test("off-grid chords, rests and blank positions keep their place when bars split or share a row", () => {
  const tab = {
    ...emptyTablature(),
    barCount: 5,
    notes: [0, 1].map((string) => ({ tick: 6, fret: 3, string })),
    rests: [{ tick: 7, duration: 1 }],
    emptyPositions: [{ tick: 8, duration: 1, string: 2 }]
  };
  // Six columns per row. Bar 1 has 0, 6, 7, 8, 24, 48, 72.
  const rows = indexStaffRows(tab, 196);
  expect(Array.from({ length: rows.count }, (_, i) => rows.get(i))).toEqual([
    { bar: 0, start: 0, end: 72 },
    { bar: 0, start: 72, end: 192 },
    { bar: 2, start: 192, end: 288 },
    { bar: 3, start: 288, end: 384 },
    { bar: 4, start: 384, end: 480 }
  ]);
  for (let i = 0; i < rows.count; i++) {
    const row = rows.get(i);
    expect(rows.atTick(row.start)).toBe(i);
    expect(rows.atTick(row.end - 1 / 960)).toBe(i);
  }
  expect(rows.atTick(480)).toBe(-1);
});

test("the smallest supported duration allows direct access to the last row of a full score", () => {
  const tab = { ...emptyTablature(), barCount: 256 };
  const rows = indexStaffRows(tab, 390, 1 / 960);
  const rowsPerBar = Math.ceil((96 * 960) / 14);
  expect(rows.count).toBe(256 * rowsPerBar);
  for (const i of [0, 1, rowsPerBar - 1, rowsPerBar, rows.count - 1]) {
    const row = rows.get(i);
    expect(rows.atTick(row.start)).toBe(i);
    expect(rows.atTick(row.end - 1 / 960)).toBe(i);
  }
  expect(rows.get(rows.count - 1).end).toBe(256 * 96);
});
