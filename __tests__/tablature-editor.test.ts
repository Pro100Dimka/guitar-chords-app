import {
  emptyTablature,
  normalizeTablature,
  TAB_MAX_BARS,
  TAB_MAX_NOTES,
  Tablature
} from "../src/components/tablature";
import {
  changeTabMeter,
  tabBarCoverage,
  copyTabSelection,
  deleteTabSelection,
  pasteTabSelection,
  copyTabBar,
  copyTabBars,
  deleteTabBar,
  durationLabel,
  durationTicks,
  insertTabBar,
  pasteTabBar,
  pitchFingerings,
  putScoreEvents,
  putTabNote,
  putTabRest
} from "../src/screens/play/tablature-editor";

const score = (patch: Partial<Tablature> = {}) =>
  normalizeTablature({ ...emptyTablature(), ...patch })!;

test("fingerings respect simultaneous attacks and the longest dotted release", () => {
  const tab = score({
    notes: [
      {
        string: 0,
        fret: 3,
        tick: 0,
        duration: durationTicks(1, "doubleDotted")
      },
      { string: 2, fret: 14, tick: 167, duration: 1 },
      { string: 4, fret: 5, tick: 167, duration: 1 }
    ]
  });
  const selected = tab.notes[1];
  const choices = pitchFingerings(tab, selected, 64, selected);
  expect(choices.map((note) => note.string)).toEqual([5, 3, 2, 1]);
  expect(pitchFingerings(tab, { tick: 168, string: 0 }, 64)).toContainEqual({
    string: 0,
    fret: 24
  });
});

test("a chord splits only covered rests and leaves the undo snapshot intact", () => {
  const tab = score({
    notes: [{ tick: 96, string: 0, fret: 1, duration: 6 }],
    rests: [0, 24, 48, 72].map((tick) => ({ tick, duration: 24 }))
  });
  const chord = [3, 1].map((string) => ({
    string,
    fret: 3,
    tick: 30,
    duration: 30
  }));
  const edited = putScoreEvents(tab, chord, "C").tab!;
  expect(edited.rests).toEqual([
    { tick: 0, duration: 24 },
    { tick: 24, duration: 6 },
    { tick: 60, duration: 12 },
    { tick: 72, duration: 24 }
  ]);
  expect(edited.notes).toEqual([chord[1], chord[0], tab.notes[0]]);
  expect(tab.rests?.map((rest) => rest.duration)).toEqual([24, 24, 24, 24]);
});

test("local edits keep fractional chords ordered before transport validation", () => {
  const tab = score({
    version: 3,
    notes: [0, 2, 5].flatMap((string) =>
      [0, 57.6, 96].map((tick) => ({ string, tick, fret: 3, duration: 6 }))
    )
  });
  const original = tab.notes.slice();
  for (const previous of [undefined, tab.notes[1], tab.notes[7]]) {
    const note = { string: 1, tick: 38.4 + 19.2, fret: 7, duration: 6 };
    const result = putTabNote(tab, note, previous, (candidate) => {
      const ordered = [...candidate.notes].sort(
        (a, b) => Math.round(a.tick * 960) - Math.round(b.tick * 960) || a.string - b.string
      );
      expect(candidate.notes).toEqual(ordered);
      return normalizeTablature(candidate, tab);
    });
    expect(result.tab?.notes).toContainEqual({ ...note, tick: 57.6 });
    expect(result.tab?.notes.at(-1)).toBe(original.at(-1));
    expect(tab.notes).toEqual(original);
  }
});

test("bar edits keep untouched notes shared and clipboard attacks ordered", () => {
  const tab = score({
    version: 3,
    notes: [
      { string: 0, tick: 0, duration: 12, fret: 2 },
      { string: 1, tick: 90.5, duration: 12, fret: 3 },
      { string: 2, tick: 96, duration: 6, fret: 4 },
      { string: 3, tick: 192, duration: 6, fret: 5 }
    ]
  });
  const clip = copyTabBar(tab, 0);
  const finish = (candidate: Tablature) => {
    expect(candidate.notes).toEqual(
      [...candidate.notes].sort((a, b) => a.tick - b.tick || a.string - b.string)
    );
    return normalizeTablature(candidate, tab);
  };
  for (const result of [
    insertTabBar(tab, 1, clip, finish),
    pasteTabBar(tab, 1, clip, finish),
    deleteTabBar(tab, 1, finish)
  ]) {
    expect(result.tab?.notes[0]).toBe(tab.notes[0]);
    expect(result.tab?.notes[1].duration).toBe(5.5);
  }
  const appended = insertTabBar(tab, 3, undefined, finish);
  tab.notes.forEach((note, i) => expect(appended.tab?.notes[i]).toBe(note));
  expect(tab.notes[1].duration).toBe(12);
});

test("inserting a longer clipboard preserves the last attack at an overlap", () => {
  const tab = score({
    barCount: 3,
    notes: [
      { string: 1, tick: 96, duration: 12, fret: 2 },
      { string: 1, tick: 192, duration: 12, fret: 4 }
    ]
  });
  const clip = copyTabBars(tab, 1, 2);
  const inserted = insertTabBar(tab, 1, clip);
  expect(inserted.tab?.notes.map(({ tick, fret }) => [tick, fret])).toEqual([
    [96, 2],
    [192, 4],
    [288, 4]
  ]);
});

test("inserting and moving notes never overwrites an occupied string onset", () => {
  const tab = score({ notes: [{ string: 5, fret: 3, tick: 0, duration: 12 }] });
  const original = JSON.stringify(tab);
  const inserted = putTabNote(tab, {
    string: 5,
    fret: 5,
    tick: 12,
    duration: 6
  });
  expect(inserted.tab?.notes).toHaveLength(2);
  expect(
    putTabNote(tab, { string: 5, fret: 5, tick: 0, duration: 6 }).error
  ).toBe("TabNoteCollision");
  expect(
    putTabNote(
      inserted.tab!,
      { string: 5, fret: 5, tick: 0, duration: 6 },
      { string: 5, tick: 12 }
    ).error
  ).toBe("TabNoteCollision");
  expect(JSON.stringify(tab)).toBe(original);
});

test("pasting a phrase checks every string at its last simultaneous onset", () => {
  const note = { tick: 48, fret: 3, duration: 6 };
  const tab = score({
    notes: [0, 2, 5].map((string) => ({ ...note, string }))
  });
  const paste = (string: number) =>
    pasteTabSelection(tab, 24, {
      ticks: 30,
      rests: [],
      notes: [
        { ...note, tick: 0, string: 1 },
        { ...note, tick: 24, string }
      ]
    });
  expect(paste(5).error).toBe("TabNoteCollision");
  expect(paste(4).tab?.notes).toHaveLength(5);
});

test("rests require silence across all strings and retain their exact duration", () => {
  const tab = score({
    notes: [{ string: 5, fret: 3, tick: 24, duration: 12 }]
  });
  const inserted = putTabRest(tab, { tick: 0, duration: 12 });
  expect(inserted.tab?.rests).toEqual([{ tick: 0, duration: 12 }]);
  expect(putTabRest(tab, { tick: 18, duration: 12 }).error).toBe(
    "TabRestCollision"
  );
  expect(
    putTabNote(inserted.tab!, { string: 0, fret: 3, tick: 6, duration: 6 })
      .error
  ).toBe("TabRestCollision");
  expect(
    putTabRest(inserted.tab!, { tick: 6, duration: 12 }, 0).tab?.rests
  ).toEqual([{ tick: 6, duration: 12 }]);
});

test("dotted and triplet note values are exact quarter-note ticks", () => {
  expect(durationTicks(4)).toBe(24);
  expect(durationTicks(16, "dotted")).toBe(9);
  expect(durationTicks(8, "triplet")).toBe(8);
  expect(durationTicks(16, "triplet")).toBe(4);
  expect(durationLabel(36)).toBe("1/4.");
  expect(durationLabel(8)).toBe("1/8 ×⅔");
});

test("inserting an empty bar shifts later events and cuts earlier sustain", () => {
  const tab = score({
    barCount: 2,
    notes: [
      { string: 5, fret: 3, tick: 72, duration: 48 },
      { string: 0, fret: 5, tick: 120, duration: 12 }
    ],
    rests: [{ tick: 144, duration: 12 }]
  });
  const inserted = insertTabBar(tab, 1).tab!;
  expect(inserted.barCount).toBe(3);
  expect(inserted.notes).toEqual([
    { string: 5, fret: 3, tick: 72, duration: 24 },
    { string: 0, fret: 5, tick: 216, duration: 12 }
  ]);
  expect(inserted.rests).toEqual([{ tick: 240, duration: 12 }]);
  expect(tab.notes[0].duration).toBe(48);
});

test("copy and duplicate crop attacks at the bar boundary, preserving later bars", () => {
  const tab = score({
    barCount: 2,
    notes: [
      { string: 5, fret: 7, tick: 72, duration: 48 },
      { string: 0, fret: 2, tick: 144, duration: 24 }
    ]
  });
  const copied = copyTabBar(tab, 0);
  expect(copied.notes).toEqual([
    { string: 5, fret: 7, tick: 72, duration: 24 }
  ]);
  const duplicate = insertTabBar(tab, 1, copied).tab!;
  expect(duplicate.notes).toEqual([
    { string: 5, fret: 7, tick: 72, duration: 24 },
    { string: 5, fret: 7, tick: 168, duration: 24 },
    { string: 0, fret: 2, tick: 240, duration: 24 }
  ]);
  expect(duplicate.barCount).toBe(3);
});

test("deleting bars keeps later timing relative and leaves one empty bar at minimum", () => {
  const tab = score({
    barCount: 3,
    notes: [
      { string: 5, fret: 3, tick: 72, duration: 48 },
      { string: 0, fret: 5, tick: 144, duration: 24 },
      { string: 3, fret: 2, tick: 216, duration: 24 }
    ]
  });
  const deleted = deleteTabBar(tab, 1).tab!;
  expect(deleted.barCount).toBe(2);
  expect(deleted.notes).toEqual([
    { string: 5, fret: 3, tick: 72, duration: 24 },
    { string: 3, fret: 2, tick: 120, duration: 24 }
  ]);
  expect(
    deleteTabBar(
      score({ notes: [{ string: 0, fret: 0, tick: 0, duration: 24 }] }),
      0
    ).tab
  ).toEqual(emptyTablature());
});

test("copying late bars and selections only reads nearby notes and overlapping rests", () => {
  const notes = Array.from({ length: 4096 }, (_, index) => ({
    string: 0,
    fret: 2,
    tick: index * 2,
    duration: 1
  }));
  let reads = 0;
  const tab = {
    ...emptyTablature(),
    notes: new Proxy(notes, {
      get(target, key, receiver) {
        if (typeof key === "string" && /^\d+$/.test(key)) reads++;
        return Reflect.get(target, key, receiver);
      }
    }),
    rests: [{ tick: 8158, duration: 2 }]
  };
  const copied = copyTabBars(tab, 85, 85);
  const selection = copyTabSelection(tab, 8160, 8192);
  expect(copied.notes).toHaveLength(16);
  expect(selection.notes).toEqual(copied.notes);
  expect(copied.rests).toEqual([]);
  expect(copyTabSelection(tab, 8159, 8162).rests).toEqual([
    { tick: 0, duration: 1 }
  ]);
  expect(reads).toBeLessThan(200);
});

test("bar insert and paste truncate an earlier empty position at the edit boundary", () => {
  const empty = { string: 1, tick: 84, duration: 36 };
  const tab = score({ barCount: 3, emptyPositions: [empty] });
  const source = score({
    notes: [{ string: 1, tick: 0, fret: 2, duration: 24 }]
  });
  const clipboard = copyTabBar(source, 0);
  const expected = [{ ...empty, duration: 12 }];
  expect(insertTabBar(tab, 1, clipboard).tab?.emptyPositions).toEqual(expected);
  expect(pasteTabBar(tab, 1, clipboard).tab?.emptyPositions).toEqual(expected);
});

test("repeated copies reuse the ordering of legacy empty positions", () => {
  const entries = Array.from({ length: 4096 }, (_, index) => ({
    string: 1,
    tick: (4095 - index) * 2,
    duration: 2
  }));
  let reads = 0;
  const tab = {
    ...emptyTablature(),
    emptyPositions: new Proxy(entries, {
      get(target, key, receiver) {
        if (typeof key === "string" && /^\d+$/.test(key)) reads++;
        return Reflect.get(target, key, receiver);
      }
    })
  };
  const expected = copyTabBars(tab, 85, 85);
  expect(expected.emptyPositions).toHaveLength(16);
  expect(expected.emptyPositions?.[0]?.tick).toBe(0);
  reads = 0;
  expect(copyTabBars(tab, 85, 85)).toEqual(expected);
  expect(reads).toBe(0);
});

test("pasting several bars retains chord labels and empty positions on the copied timeline", () => {
  const tab = score({
    barCount: 5,
    chords: [
      { tick: 0, name: "Am" },
      { tick: 105, name: "C" },
      { tick: 205, name: "D" },
      { tick: 400, name: "G" }
    ],
    emptyPositions: [
      { tick: 98, string: 2, duration: 6 },
      { tick: 207, string: 1, duration: 6 }
    ]
  });
  const pasted = pasteTabBar(tab, 2, copyTabBars(tab, 0, 1)).tab!;
  expect(pasted.chords).toEqual([
    { tick: 0, name: "Am" },
    { tick: 105, name: "C" },
    { tick: 192, name: "Am" },
    { tick: 297, name: "C" },
    { tick: 400, name: "G" }
  ]);
  expect(pasted.emptyPositions).toEqual([
    { tick: 98, string: 2, duration: 6 },
    { tick: 290, string: 2, duration: 6 }
  ]);
  const duplicate = insertTabBar(tab, 2, copyTabBar(tab, 1)).tab!;
  expect(duplicate.chords).toContainEqual({ tick: 201, name: "C" });
  expect(duplicate.emptyPositions).toContainEqual({
    tick: 194,
    string: 2,
    duration: 6
  });
});

test("pasting replaces only the chosen bar without shifting subsequent attacks", () => {
  const tab = score({
    barCount: 3,
    notes: [
      { string: 0, fret: 3, tick: 0, duration: 12 },
      { string: 5, fret: 7, tick: 96, duration: 24 },
      { string: 3, fret: 2, tick: 216, duration: 24 }
    ],
    rests: [{ tick: 24, duration: 12 }]
  });
  const pasted = pasteTabBar(tab, 1, copyTabBar(tab, 0)).tab!;
  expect(pasted.barCount).toBe(3);
  expect(pasted.notes).toEqual([
    { string: 0, fret: 3, tick: 0, duration: 12 },
    { string: 0, fret: 3, tick: 96, duration: 12 },
    { string: 3, fret: 2, tick: 216, duration: 24 }
  ]);
  expect(pasted.rests).toEqual([
    { tick: 24, duration: 12 },
    { tick: 120, duration: 12 }
  ]);
});

test("meter changes keep absolute timing, trailing silence, and reject excessive length", () => {
  const tab = score({
    barCount: 2,
    notes: [{ string: 3, fret: 2, tick: 96, duration: 24 }]
  });
  const changed = changeTabMeter(tab, 6, 8).tab!;
  expect(changed).toMatchObject({
    beatsPerBar: 6,
    beatUnit: 8,
    barCount: 3,
    notes: tab.notes
  });
  expect(changeTabMeter(score({ barCount: TAB_MAX_BARS }), 6, 8).error).toBe(
    "TabEditLimit"
  );
  expect(pasteTabBar(changed, 0, copyTabBar(tab, 0)).error).toBe(
    "TabClipboardMeter"
  );
});

test("combined note and rest capacity reports a limit without changing the source", () => {
  const tab = score({
    notes: Array.from({ length: TAB_MAX_NOTES }, (_, index) => ({
      string: 0,
      fret: 0,
      tick: index * 2,
      duration: 1
    }))
  });
  expect(putTabRest(tab, { tick: 4096, duration: 1 }).error).toBe(
    "TabEditLimit"
  );
  expect(tab.notes).toHaveLength(TAB_MAX_NOTES);
  expect(
    insertTabBar(score({ barCount: TAB_MAX_BARS }), TAB_MAX_BARS).error
  ).toBe("TabEditLimit");
});

test("duplet and triplet durations fit their distinct rhythmic ratios", () => {
  expect(durationTicks(8, "duplet")).toBe(18);
  expect(durationTicks(8, "triplet")).toBe(8);
  const duplet = putTabNote(score(), {
    string: 5,
    fret: 3,
    tick: 0,
    duration: 18,
    tuplet: { actual: 2, normal: 3, denominator: 8 }
  });
  expect(duplet.tab?.notes[0].tuplet).toEqual({
    actual: 2,
    normal: 3,
    denominator: 8
  });
});

test.each([
  [2, 2],
  [2, 4],
  [3, 4],
  [4, 4],
  [5, 4],
  [6, 8],
  [7, 8],
  [12, 8]
] as const)(
  "approved time signature %s/%s preserves notes and remains serializable",
  (beats, unit) => {
    const original = score({
      notes: [{ string: 5, fret: 3, tick: 0, duration: 12 }]
    });
    const changed = changeTabMeter(original, beats, unit).tab!;
    expect(changed.notes).toEqual(original.notes);
    expect(normalizeTablature(JSON.parse(JSON.stringify(changed)))).toEqual(
      changed
    );
  }
);

test("bar coverage counts a six-string chord once and distinguishes missing duration from overflow", () => {
  const full = score({
    notes: Array.from({ length: 6 }, (_, string) => ({
      string,
      fret: 0,
      tick: 0,
      duration: 96
    }))
  });
  expect(tabBarCoverage(full, 0)).toEqual({
    covered: 96,
    expected: 96,
    overflow: false
  });
  expect(
    tabBarCoverage(
      score({ notes: [{ string: 5, fret: 3, tick: 0, duration: 24 }] }),
      0
    ).covered
  ).toBe(24);
  expect(
    tabBarCoverage(
      score({ notes: [{ string: 5, fret: 3, tick: 72, duration: 48 }] }),
      0
    ).overflow
  ).toBe(true);
});

test("a tied string cannot hide overflow from a different string in the same chord", () => {
  const tab = score({
    version: 3,
    notes: [
      { string: 0, fret: 3, tick: 72, duration: 48, tie: true },
      { string: 1, fret: 5, tick: 72, duration: 48 }
    ]
  });
  expect(tabBarCoverage(tab, 0).overflow).toBe(true);
  expect(tabBarCoverage({ ...tab, notes: [tab.notes[0]] }, 0).overflow).toBe(
    false
  );
});

test("deleting a chord pitch retains the other strings and adds no global rest", () => {
  const tab = score({
    notes: [
      { string: 5, fret: 3, tick: 0, duration: 24 },
      { string: 4, fret: 2, tick: 0, duration: 24 }
    ]
  });
  const next = deleteTabSelection(tab, [tab.notes[1]]).tab!;
  expect(next.notes).toEqual([tab.notes[0]]);
  expect(next.rests).toEqual([]);
});

test("deleting a pitch retains its editable position without adding a rest", () => {
  const tab = score({
    notes: [
      { string: 5, fret: 3, tick: 0, duration: 48 },
      { string: 4, fret: 2, tick: 0, duration: 24 }
    ]
  });
  const next = deleteTabSelection(tab, [tab.notes[1]]).tab!;
  expect(next.rests).toEqual([]);
  expect(next.emptyPositions).toEqual([{ string: 5, tick: 0, duration: 48 }]);
  expect(next.notes).toEqual([tab.notes[0]]);
  expect(tab.notes).toHaveLength(2);
});

test("range deletion clears selected events and preserves later events and bar count", () => {
  const tab = score({
    barCount: 2,
    notes: [
      { string: 5, fret: 3, tick: 0, duration: 12 },
      { string: 5, fret: 5, tick: 24, duration: 24 },
      { string: 0, fret: 0, tick: 96, duration: 24 }
    ],
    rests: [{ tick: 12, duration: 12 }]
  });
  const next = deleteTabSelection(tab, tab.notes.slice(0, 2), {
    start: 0,
    end: 48
  }).tab!;
  expect(next.notes).toEqual([tab.notes[2]]);
  expect(next.barCount).toBe(2);
  expect(next.rests).toEqual([]);
  expect(next.emptyPositions).toEqual([
    { string: 5, tick: 0, duration: 12 },
    { string: 5, tick: 24, duration: 24 }
  ]);
});

test("selection clipboard retains relative timing, rests, chord strings and expression without shared mutable metadata", () => {
  const tab = score({
    version: 3,
    notes: [
      {
        string: 5,
        fret: 3,
        tick: 24,
        duration: 12,
        velocity: 48,
        techniques: ["vibrato"],
        tuplet: { actual: 3, normal: 2, denominator: 4 }
      },
      { string: 4, fret: 2, tick: 24, duration: 12 }
    ],
    rests: [{ tick: 36, duration: 12 }]
  });
  const copied = copyTabSelection(tab, 24, 48);
  expect(copied.ticks).toBe(24);
  expect(copied.notes.map((note) => note.tick)).toEqual([0, 0]);
  expect(copied.rests).toEqual([{ tick: 12, duration: 12 }]);
  expect(copied.notes[1].techniques).not.toBe(tab.notes[1].techniques);
  const pasted = pasteTabSelection(tab, 96, copied).tab!;
  expect(
    pasted.notes.filter((note) => note.tick === 96).map((note) => note.string)
  ).toEqual([4, 5]);
  expect(pasted.rests).toContainEqual({ tick: 108, duration: 12 });
  expect(pasted.barCount).toBe(2);
});

test("single-note clipboard never copies its chord peer, and insertion replaces a pause without erasing its remainder", () => {
  const tab = score({
    notes: [
      { string: 5, fret: 3, tick: 0, duration: 12 },
      { string: 4, fret: 2, tick: 0, duration: 12 }
    ],
    rests: [{ tick: 24, duration: 48 }]
  });
  const copied = copyTabSelection(tab, 0, 12, { tick: 0, string: 5 });
  expect(copied.notes).toHaveLength(1);
  const pasted = pasteTabSelection(tab, 36, copied, 3).tab!;
  expect(pasted.notes).toContainEqual({
    string: 3,
    fret: 3,
    tick: 36,
    duration: 12
  });
  expect(pasted.rests).toEqual([
    { tick: 24, duration: 12 },
    { tick: 48, duration: 24 }
  ]);
});

test("conflicting or oversized paste is atomic and leaves the original score unchanged", () => {
  const tab = score({ notes: [{ string: 5, fret: 3, tick: 0, duration: 24 }] });
  const before = JSON.stringify(tab),
    copied = copyTabSelection(tab, 0, 24);
  expect(pasteTabSelection(tab, 0, copied).error).toBe("TabNoteCollision");
  expect(pasteTabSelection(tab, TAB_MAX_BARS * 96, copied).error).toBe(
    "TabEditLimit"
  );
  expect(JSON.stringify(tab)).toBe(before);
});

test("fractional clipboard onsets cannot silently overwrite another note", () => {
  const tab = score({
    version: 3,
    notes: [
      { string: 0, fret: 9, tick: 19.2, duration: 19.2 },
      { string: 0, fret: 3, tick: 57.6, duration: 19.2 }
    ]
  });
  const copied = copyTabSelection(tab, 0, 38.4);
  expect(pasteTabSelection(tab, 38.4, copied).error).toBe("TabNoteCollision");
  expect(
    putTabNote(tab, { string: 0, fret: 7, tick: 38.4 + 19.2, duration: 1 })
      .error
  ).toBe("TabNoteCollision");
  expect(tab.notes.map((note) => note.fret)).toEqual([9, 3]);
});

test("fractional selection never copies a rest ending exactly at its start", () => {
  const tab = score({
    version: 3,
    rests: [{ tick: 16.8, duration: 0.6 }]
  });
  expect(copyTabSelection(tab, 17.4, 18)).toEqual({
    ticks: 0.6,
    notes: [],
    rests: []
  });
});

test("fractional range deletion does not insert an unplayable zero-length rest", () => {
  const tab = score({
    version: 3,
    notes: [
      { string: 0, fret: 3, tick: 38.4, duration: 19.2 },
      { string: 2, fret: 3, tick: 48, duration: 9.6 }
    ],
    rests: [{ tick: 57.6, duration: 19.2 }]
  });
  const deleted = deleteTabSelection(tab, [tab.notes[1]], {
    start: 40,
    end: 76.8
  }).tab!;
  expect(deleted.notes).toEqual([tab.notes[0]]);
  expect(deleted.rests).toEqual([]);
  expect(deleted.emptyPositions).toEqual([
    { string: 2, tick: 48, duration: 9.6 }
  ]);
});

test("dotted sustains reject new attacks inside their duration on the same string", () => {
  const dotted = { string: 5, fret: 3, tick: 0, duration: 36 };
  const tab = score({ notes: [dotted] });
  const attack = { string: 5, fret: 5, tick: 24, duration: 12 };
  expect(putTabNote(tab, attack).error).toBe("TabNoteCollision");
  expect(putTabNote(tab, { ...attack, tick: 36 }).tab?.notes).toEqual([
    dotted,
    { ...attack, tick: 36 }
  ]);
  expect(putTabNote(tab, { ...attack, string: 4 }).tab?.notes).toEqual([
    dotted,
    { ...attack, string: 4 }
  ]);
});
