import {
  isTablaturePreview,
  normalizeTablature,
  tablatureLength,
  tablatureText
} from "../src/components/tablature";
import {
  audioTick,
  audioTime,
  barStart,
  barAt,
  readGrid,
  performedTick,
  musicalTick
} from "../src/components/score-grid";
import {
  tabBarCoverage,
  changeTabMeter,
  copyTabBar,
  deleteTabBar,
  insertTabBar
} from "../src/screens/play/tablature-editor";
import { indexStaffRows } from "../src/screens/play/tablature-rows";
import { tablatureMusicXml } from "../src/components/tablature-score";
import { importMusicXml } from "../src/components/tablature-musicxml-import";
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
test("portable XML and library preview agree when appended bars resume the base meter", () => {
  const tab = normalizeTablature({
    ...source,
    barCount: 5,
    notes: [{ tick: 180, duration: 24, string: 0, fret: 3, voice: 1 }],
    tracks: [
      {
        ...source,
        notes: [{ tick: 96, duration: 12, string: 1, fret: 2, voice: 1 }]
      }
    ]
  })!;
  const xml = tablatureMusicXml(tab, "Mixed", true).split("<!--FreeTune")[0];
  const restored = importMusicXml(xml, "mixed.xml").tab;
  expect(restored.tracks?.[0].notes).toEqual(tab.tracks?.[0].notes);
  expect(restored.notes).toEqual(tab.notes);
  expect(
    restored.grid?.map((b) => [b.tick, b.numerator, b.denominator])
  ).toEqual([
    [0, 3, 4],
    [24, 3, 4],
    [96, 7, 8],
    [180, 3, 4],
    [252, 3, 4]
  ]);
  const preview = tablatureText(tab);
  expect(preview.match(/^\d+.*$/gm)).toEqual([
    "1 · 3/4",
    "2",
    "3 · 7/8",
    "4 · 3/4",
    "5"
  ]);
  const old = preview.replace("4 · 3/4", "4");
  expect(isTablaturePreview(old, tab)).toBe(true);
  const compact = old
    .split("\n")
    .filter((line) => !line.includes("|"))
    .join("\n");
  expect(isTablaturePreview(compact, tab)).toBe(true);
  expect(isTablaturePreview(old + "\nMy lyrics", tab)).toBe(false);
  expect(isTablaturePreview(preview.replace("4 · 3/4", "4 · 5/4"), tab)).toBe(
    false
  );
});

test("an unchanged meter is not printed again beyond the measured grid", () => {
  const preview = tablatureText(
    normalizeTablature({
      ...source,
      grid: source.grid.slice(0, 2),
      barCount: 3
    })!
  );
  expect(preview.match(/^\d+.*$/gm)).toEqual(["1 · 3/4", "2", "3"]);
});

test.each([[2, 2], [8, 4], [5, 8], [1, 8], [32, 2]])(
  "tempo changes preserve %i/%i through MusicXML and editor reload",
  (numerator, denominator) => {
    const note = "<note><pitch><step>E</step><octave>3</octave></pitch><duration>1</duration></note>";
    const xml = `<score-partwise><part id="P">
      <measure number="1"><attributes><divisions>2</divisions>
      <time><beats>${numerator}</beats><beat-type>${denominator}</beat-type></time>
      </attributes><sound tempo="120"/>${note}</measure>
      <measure number="2"><sound tempo="60"/>${note}</measure>
    </part></score-partwise>`;
    const tab = importMusicXml(xml, "changes.xml").tab;
    const width = numerator * 96 / denominator;
    const seconds = numerator * 6 / denominator;
    const saved = normalizeTablature(JSON.parse(JSON.stringify(tab)))!;
    const portable = tablatureMusicXml(saved, "Meter", true).split("<!--FreeTune")[0];
    const reopened = importMusicXml(portable, "portable.xml").tab;
    for (const score of [tab, saved, reopened]) {
      expect(score.grid?.map(bar => bar.denominator)).toEqual([denominator, denominator]);
      expect(score.notes.map(note => note.tick)).toEqual([0, width]);
      expect(audioTime(score, 2 * width)).toBeCloseTo(seconds);
      expect(audioTick(score, seconds)).toBeCloseTo(2 * width);
    }
    // The audio tracker still accepts only its own supported meters.
    expect(readGrid(tab.grid, 2)).toBeUndefined();
  }
);

test("cut time preserves a pickup and an incomplete final bar without extra silence", () => {
  const note = "<note><pitch><step>E</step><octave>3</octave></pitch><duration>2</duration></note>";
  const xml = `<score-partwise><part id="P">
    <measure number="0" implicit="yes"><attributes><time><beats>2</beats><beat-type>2</beat-type></time></attributes>
    <sound tempo="120"/>${note}</measure>
    <measure number="1">${note}${note}</measure>
    <measure number="2" implicit="yes">${note}</measure>
  </part></score-partwise>`;
  const tab = importMusicXml(xml, "cut.xml").tab;
  expect(tab.notes.map(note => note.tick)).toEqual([0, 48, 96, 144]);
  expect(tab.grid?.[0]).toMatchObject({ pickup: true, beats: [0, 1] });
  expect(tab.grid?.[2]).toMatchObject({ incomplete: true, beats: [3, 4] });
  expect(barStart(tab, 3)).toBe(192);
});

test.each([[0, 4], [33, 8], [2.5, 2], [2, 16]])(
  "a later bar with invalid meter %i/%i rejects the whole tablature grid",
  (numerator, denominator) => {
    expect(readGrid([
      { numerator: 2, denominator: 2, beats: [0, 1, 2] },
      { numerator, denominator, beats: [2, 3], incomplete: true }
    ], 2, "tablature")).toBeUndefined();
  }
);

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
test.each([
  [0, 4, 4, 96],
  [1, 4, 4, 96],
  [1, 7, 8, 84]
])(
  "insert before an incomplete last bar at index %i in %i/%i",
  (index, numerator, denominator, width) => {
    const tick = index * 96;
    const tab = normalizeTablature({
      version: 3,
      tempo: 120,
      beatsPerBar: 4,
      grid: [
        ...Array.from({ length: index }, () => ({
          numerator: 4,
          denominator: 4,
          beats: [0, 0.5, 1, 1.5, 2]
        })),
        { numerator, denominator, beats: [2, 2.4, 3], incomplete: true }
      ],
      notes: [{ tick, duration: 12, string: 0, fret: 3 }],
      chords: [{ tick, name: "G" }],
      rests: [{ tick: tick + 12, duration: 12 }]
    })!;
    const inserted = insertTabBar(tab, index).tab!;
    expect(inserted).toBeDefined();
    expect(barStart(inserted, index + 1)).toBe(tick + width);
    expect(inserted.notes[0].tick).toBe(tick + width);
    expect(inserted.chords?.[0].tick).toBe(tick + width);
    expect(inserted.rests?.[0].tick).toBe(tick + width + 12);
    expect(inserted.grid?.at(-1)?.incomplete).toBe(true);
    const reopened = normalizeTablature(JSON.parse(JSON.stringify(inserted)))!;
    expect(reopened).toEqual(inserted);
    const restored = deleteTabBar(reopened, index).tab!;
    expect(restored.notes).toEqual(tab.notes);
    expect(restored.chords).toEqual(tab.chords);
    expect(restored.rests).toEqual(tab.rests);
    expect(insertTabBar(tab, index, copyTabBar(tab, index)).error).toBe(
      "TabClipboardMeter"
    );
    if (index && width === 96)
      expect(insertTabBar(tab, index, copyTabBar(tab, 0)).tab).toEqual(
        inserted
      );
  }
);

test("duplicate retains the meter and pulse even when the next bar is equally long", () => {
  const tab = normalizeTablature({
    ...source,
    grid: [
      source.grid[1],
      {
        numerator: 6,
        denominator: 8,
        beats: [4.71, 5, 5.25, 5.5, 5.75, 6, 6.25]
      }
    ]
  })!;
  const duplicate = insertTabBar(
    tab,
    1,
    copyTabBar(tab, 0),
    undefined,
    "duplicate"
  ).tab!;
  expect(duplicate.grid?.map((b) => b.denominator)).toEqual([4, 4, 8]);
  expect(audioTime(duplicate, 96)).toBeCloseTo(4.71 + (3.73 - 3.2));
  expect(insertTabBar(tab, 1).tab?.grid?.map((b) => b.denominator)).toEqual([
    4, 8, 8
  ]);
});

test.each([[3, 4], [6, 8], [2, 2]])(
  "deleting the first measure preserves appended bars after a change to %i/%i",
  (numerator, denominator) => {
    const width = numerator * 96 / denominator;
    const tab = normalizeTablature({
      version: 3, tempo: 90, sourceTempo: 120, beatsPerBar: 4,
      grid: [
        { numerator: 4, denominator: 4, beats: [2, 2.5, 3, 3.5, 4] },
        { numerator, denominator, beats: Array.from({ length: numerator + 1 }, (_, i) => 4 + i * 2 / denominator) }
      ],
      notes: [{ tick: 0, duration: 24, string: 0, fret: 3 }]
    })!;
    const copied = copyTabBar(tab, 0);
    const third = insertTabBar(tab, 2, copied).tab!;
    const fourth = insertTabBar(third, 3, copied).tab!;
    const edited = deleteTabBar(fourth, 0).tab!;
    expect(edited.barCount).toBe(3);
    expect(edited.notes.map(note => note.tick)).toEqual([width, width + 96]);
    expect(barStart(edited, 2)).toBe(width + 96);
    expect(tablatureLength(edited)).toBe(width + 192);
    expect(audioTime(edited, width + 192)).toBeCloseTo(6 + width / 48);
    const xml = tablatureMusicXml(edited, "Changed meter", true).split("<!--FreeTune")[0];
    const restored = importMusicXml(xml, "meter.xml").tab;
    expect(restored.grid?.map(bar => bar.denominator)).toEqual([denominator, 4, 4]);
  }
);

test("deleting the opening bar keeps a short ending aligned with later appended notes", () => {
  const tab = normalizeTablature({
    version: 3, tempo: 120, beatsPerBar: 4,
    grid: [
      { numerator: 4, denominator: 4, beats: [0, 0.5, 1, 1.5, 2] },
      { numerator: 3, denominator: 4, beats: [2, 2.5, 3, 3.5] },
      { numerator: 3, denominator: 4, incomplete: true, beats: [3.5, 4, 4.5] }
    ],
    notes: [{ tick: 0, duration: 24, string: 0, fret: 3 }]
  })!;
  const appended = insertTabBar(tab, 3, copyTabBar(tab, 0)).tab!;
  expect(barStart(appended, 3)).toBe(216);
  const edited = deleteTabBar(appended, 0).tab!;
  expect(barStart(edited, 2)).toBe(120);
  expect(edited.notes[0].tick).toBe(barStart(edited, 2));
  expect(audioTime(edited, 120)).toBeCloseTo(2.5);
  expect(tablatureLength(edited)).toBe(216);
});

test.each([30, 39, 201, 300])(
  "clearing the only imported bar keeps its meter and tempo at %i BPM",
  tempo => {
    const xml = `<score-partwise><part id="P"><measure number="1">
      <attributes><time><beats>3</beats><beat-type>4</beat-type></time></attributes>
      <sound tempo="${tempo}"/>
      <note><pitch><step>E</step><octave>3</octave></pitch><duration>1</duration></note>
    </measure></part></score-partwise>`;
    const tab = importMusicXml(xml, "single.xml").tab;
    const result = deleteTabBar(tab, 0);
    expect(result.error).toBeUndefined();
    const reopened = normalizeTablature(JSON.parse(JSON.stringify(result.tab)))!;
    expect(reopened).toMatchObject({ tempo, beatsPerBar: 3, beatUnit: 4, barCount: 1, notes: [] });
    expect(audioTime(reopened, 72)).toBeCloseTo(180 / tempo);
  }
);

test("deleting the last measured bar keeps the timing of the appended bars", () => {
  const tab = normalizeTablature({
    version: 3, beatsPerBar: 2, beatUnit: 2, tempo: 240, sourceTempo: 120,
    grid: [{ numerator: 2, denominator: 2, beats: [1, 1.8, 3.5] }],
    notes: [{ tick: 0, duration: 24, string: 0, fret: 3 }]
  })!;
  const appended = insertTabBar(tab, 1, copyTabBar(tab, 0)).tab!;
  const result = deleteTabBar(appended, 0);
  expect(result.error).toBeUndefined();
  expect(result.tab?.notes).toEqual(tab.notes);
  expect(result.tab?.grid?.[0].beats).toEqual([1, 2, 3]);
  expect(performedTick(result.tab!, 96)).toBeCloseTo(96);
});

test.each([[3, 4], [6, 8], [2, 2]] as const)(
  "changing to %i/%i keeps measured attacks and releases on both tracks",
  (beats, unit) => {
    const tab = normalizeTablature({
      version: 3, beatsPerBar: 4, tempo: 90, sourceTempo: 120,
      grid: [
        { numerator: 4, denominator: 4, beats: [2, 2.5, 3, 3.6, 4.5] },
        { numerator: 4, denominator: 4, beats: [4.5, 5.5, 6.5, 7.5, 8.5] }
      ],
      notes: [{ tick: 72, duration: 48, string: 1, fret: 3 }],
      chords: [{ tick: 72, name: "Am" }],
      tracks: [{ version: 3, notes: [{ tick: 72, duration: 24, string: 2, fret: 1 }] }]
    })!;
    const changed = changeTabMeter(tab, beats, unit).tab!;
    const score = normalizeTablature(JSON.parse(JSON.stringify(changed)))!;
    const note = score.notes[0];
    expect(audioTime(score, note.tick)).toBeCloseTo(3.6, 4);
    expect(audioTime(score, note.tick + note.duration!)).toBeCloseTo(5.5, 4);
    expect(score.tracks![0].notes[0].tick).toBe(note.tick);
    expect(score.chords![0].tick).toBe(note.tick);
    expect(performedTick(score, note.tick)).toBeCloseTo(performedTick(tab, 72), 3);
    expect(tab.notes[0].tick).toBe(72);
  }
);

test("changing the meter preserves imported tempos beyond the manual tempo range", () => {
  const tab = normalizeTablature({
    version: 3, tempo: 240, beatsPerBar: 4,
    grid: [{ numerator: 4, denominator: 4, beats: [0, 0.25, 0.5, 0.75, 1] }],
    notes: [{ tick: 24, duration: 24, string: 0, fret: 2 }]
  })!;
  const result = changeTabMeter(tab, 6, 8);
  expect(result.error).toBeUndefined();
  expect(result.tab?.tempo).toBe(240);
  expect(audioTime(result.tab!, 96)).toBeCloseTo(1);
});

test("a fragment rebases percussion attacks without a measured release", () => {
  const tab = normalizeTablature({
    ...source,
    tracks: [
      {
        ...source,
        instrument: "drums",
        notes: [
          { string: 0, fret: 0, tick: 48, duration: 12, attackSeconds: 3.72 }
        ]
      }
    ]
  })!;
  const fragment = localSongFragment(
    { artist: "", title: "", segments: [], duration: 6.67, tablature: tab },
    { start: 3.42, end: 5.11 }
  ).tablature!;
  const hit = fragment.tracks![0].notes[0];
  expect(hit.attackSeconds).toBeCloseTo(3.72 - 3.42);
  expect(hit.soundingSeconds).toBeUndefined();
  expect(normalizeTablature(JSON.parse(JSON.stringify(fragment)))).toEqual(
    fragment
  );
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
