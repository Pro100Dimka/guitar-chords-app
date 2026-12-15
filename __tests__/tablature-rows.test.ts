import { emptyTablature } from "../src/components/tablature";
import {
  indexStaffRows,
  staffNotes,
  staffRests
} from "../src/screens/play/tablature-rows";

test("off-grid chords, rests and blank positions keep the bar intact on a narrow row", () => {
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
    { bar: 0, start: 0, end: 96 },
    { bar: 1, start: 96, end: 192 },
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
  expect(rows.count).toBe(256);
  for (const i of [0, 1, 128, rows.count - 1]) {
    const row = rows.get(i);
    expect(rows.atTick(row.start)).toBe(i);
    expect(rows.atTick(row.end - 1 / 960)).toBe(i);
  }
  expect(rows.get(rows.count - 1).end).toBe(256 * 96);
});

test.each([260, 320, 390, 720])("a bar of sixteenths stays whole at width %s", (width) => {
  const tab = {
    ...emptyTablature(),
    barCount: 2,
    notes: Array.from({ length: 15 }, (_, i) => ({ tick: i * 6, duration: 6, string: i % 6, fret: i % 12 })),
    rests: [{ tick: 90, duration: 6 }]
  };
  const rows = indexStaffRows(tab, width);
  expect(rows.get(0).start).toBe(0);
  expect(rows.get(0).end).toBeGreaterThanOrEqual(96);
  expect(rows.atTick(90)).toBe(0);
  for (let i = 0; i < rows.count; i++) expect(rows.get(i).end % 96).toBe(0);
});

test("a row carries only the most recent ringing note per string and overlapping rests", () => {
  const notes = [
    { string: 0, fret: 4, tick: 0, duration: 192 },
    { string: 1, fret: 5, tick: 24, duration: 120 },
    { string: 0, fret: 7, tick: 72, duration: 12 },
    { string: 0, fret: 5, tick: 96, duration: 24 },
    { string: 0, fret: 6, tick: 192, duration: 24 }
  ];
  expect(staffNotes(notes, 96, 192)).toEqual([notes[1], notes[3]]);
  const rests = [
    { tick: 72, duration: 24 },
    { tick: 96, duration: 24 },
    { tick: 144, duration: 48 }
  ];
  expect(staffRests(rests, 108, 144)).toEqual([rests[1]]);
});
