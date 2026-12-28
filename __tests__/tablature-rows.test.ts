import { emptyTablature, normalizeTablature } from "../src/components/tablature";
import {
  indexStaffRows,
  sameStaffRowInputs,
  staffNotes,
  staffScore,
  staffRests
} from "../src/screens/play/tablature-rows";

test("fret edits share the document grid and display gaps until timing changes", () => {
  const grid = [
    { tick: 0, numerator: 4, denominator: 4, beats: [0, 1, 2, 3, 4] }
  ];
  const note = { tick: 0, duration: 12, string: 1, fret: 3, attackSeconds: 0 };
  const original = normalizeTablature({
    ...emptyTablature(),
    grid,
    notes: [note],
    tracks: [emptyTablature()]
  })!;
  grid[0].beats[1] = 0;
  expect(original.grid![0].beats[1]).toBe(1);
  expect(original.tracks![0].grid).toBe(original.grid);
  const edited = normalizeTablature(
    { ...original, notes: [{ ...note, fret: 7 }] },
    original
  )!;
  expect(edited.tracks![0]).toBe(original.tracks![0]);
  expect(sameStaffRowInputs(original, edited)).toBe(true);
  expect(staffScore(edited).rests).toBe(staffScore(original).rests);
  expect(staffScore(edited).notes[0].fret).toBe(7);
  expect(edited.rests).toEqual([]);
  expect(normalizeTablature({ ...edited, grid }, edited)).toBeUndefined();
  expect(sameStaffRowInputs(edited, { ...edited, sourceTempo: 77 })).toBe(false);
  const manual = { ...edited, notes: [{ ...note, attackSeconds: undefined }] };
  expect(sameStaffRowInputs(edited, manual)).toBe(false);
  expect(staffScore(manual)).toBe(manual);
  const longer = { ...edited, notes: [{ ...note, duration: 24 }] };
  expect(sameStaffRowInputs(edited, longer)).toBe(false);
  expect(staffScore(longer).rests![0].tick).toBe(24);
});

test.each([327, 328, 329, 720])("bars per row respect the exact width boundary at %i", width => {
  const tab = { ...emptyTablature(), barCount: 7 };
  for (const limit of [1, 2, 3]) {
    const rows = indexStaffRows(tab, width, 24, 7 * 96, limit);
    const perRow = Math.min(limit, width < 328 ? 2 : 3);
    expect(rows.count).toBe(Math.ceil(7 / perRow));
    for (let bar = 0; bar < 7; bar++) {
      const index = Math.floor(bar / perRow);
      expect(rows.atTick(bar * 96)).toBe(index);
      expect(rows.get(index).end).toBe(Math.min(7, (index + 1) * perRow) * 96);
    }
  }
});

test.each([328, 329, 393])("short endings share time scale only if attacks fit at %i", width => {
  for (const count of [4, 5]) {
    const tab = { ...emptyTablature(), barCount: count };
    const last = indexStaffRows(tab, width, 24, count * 96, 3).get(1);
    expect(last.fraction).toBeCloseTo((count - 3) / 3);
    const dense = { ...tab, notes: [288, 294].map(tick => ({
      tick, string: 0, fret: 12, duration: 6
    })) };
    expect(indexStaffRows(dense, width, 24, count * 96, 3).get(1).fraction).toBeUndefined();
  }
});

test.each([390, 393, 430])("requested rows let tied continuations share space, but keep actual attacks apart at %i", width => {
  const tab = {
    ...emptyTablature(), barCount: 3,
    notes: [0, 96, 192].flatMap(tick => [
      { tick, string: 1, fret: 2, duration: 42 },
      { tick, string: 2, fret: 3, duration: 48 },
      { tick: tick + 48, string: 2, fret: 5, duration: 48 }
    ])
  };
  const rows = indexStaffRows(tab, width, 24, 288, 3);
  expect(rows.count).toBe(1);
  const attack = { tick: 42, string: 1, fret: 1, duration: 6 };
  const attacked = { ...tab, notes: [...tab.notes, attack].sort((a,b) => a.tick - b.tick) };
  expect(indexStaffRows(attacked, width, 24, 288, 3).count).toBeGreaterThan(1);
});

test("an attack just before a downbeat needs room for the intervening bar line", () => {
  const tab = {
    ...emptyTablature(), barCount: 3,
    notes: [84, 96].map(tick => ({tick, string: 2, fret: 12, duration: 12}))
  };
  expect(indexStaffRows(tab, 393, 24, 288, 3).count).toBe(2);
  expect(indexStaffRows(tab, 720, 24, 288, 3).count).toBe(1);
});

test("written rests respect pickups, overlapping strings, carried notes and explicit rests", () => {
  const explicit = { tick: 42, duration: 6 };
  const tab = {
    ...emptyTablature(),
    grid: [
      {
        tick: 0,
        numerator: 4,
        denominator: 4 as const,
        beats: [0, 1],
        pickup: true as const
      },
      {
        tick: 24,
        numerator: 4,
        denominator: 4 as const,
        beats: [1, 2, 3, 4, 5]
      }
    ],
    notes: [
      { tick: 6, duration: 30, string: 1, fret: 2, attackSeconds: 0.25 },
      { tick: 12, duration: 6, string: 0, fret: 0 },
      { tick: 48, duration: 68, string: 2, fret: 0 }
    ],
    rests: [explicit]
  };
  const display = staffScore(tab);
  expect(display.rests).toEqual([
    { tick: 0, duration: 6, implicit: true },
    { tick: 36, duration: 6, implicit: true },
    explicit,
    { tick: 116, duration: 4, implicit: true }
  ]);
  expect(display.rests?.[2]).toBe(explicit);
  expect(tab.rests).toEqual([explicit]);
  expect(staffScore(tab)).toBe(display);
  const draft = { ...tab, notes: tab.notes.slice(1) };
  expect(staffScore(draft)).toBe(draft);
});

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
