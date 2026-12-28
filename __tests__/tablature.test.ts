import {
  emptyTablature,
  isTablaturePreview,
  legacyTablatureText,
  normalizeTablature,
  sameTablature,
  TAB_MAX_BARS,
  TAB_MAX_NOTES,
  TAB_TICKS_PER_BEAT,
  tabBarTicks,
  tabBeatTicks,
  tabNoteEnd,
  tabRingingHead,
  type TabNote,
  tablatureLength,
  tablatureText
} from "../src/components/tablature";
import {
  scorePitch,
  tablatureMusicXml
} from "../src/components/tablature-score";

test("score comparison skips shared notes when another track changes", () => {
  const part = {
    ...emptyTablature(),
    notes: [{ string: 0, fret: 0, tick: 0 }]
  };
  const score = { ...part, tracks: [part, part, part] };
  const edited = {
    ...score,
    tracks: [
      part,
      part,
      { ...part, beatUnit: 8 as const, notes: [...part.notes] }
    ]
  };
  const restored = JSON.parse(JSON.stringify(score));
  const stringify = jest.spyOn(JSON, "stringify");
  let equal: boolean;
  let calls: number;
  try {
    equal = sameTablature(score, edited);
    calls = stringify.mock.calls.length;
  } finally {
    stringify.mockRestore();
  }
  expect(equal).toBe(false);
  expect(calls).toBe(0);
  expect(sameTablature(score, restored)).toBe(true);
});

test("distant edits skip shared notes even after reverting the first edit", () => {
  const original = {
    ...emptyTablature(),
    notes: Array.from({ length: 8192 }, (_, index) => ({
      string: index % 6,
      fret: index % 12,
      tick: index * 3
    }))
  };
  const notes = original.notes.slice();
  notes[0] = { ...notes[0] };
  notes[8191] = { ...notes[8191], fret: 24 };
  const edited = { ...original, notes };
  const restored = JSON.parse(JSON.stringify(edited));
  const stringify = jest.spyOn(JSON, "stringify");
  let sizes: number[];
  let equal: boolean;
  try {
    equal = sameTablature(original, edited);
    sizes = stringify.mock.calls
      .map(([value]) => value)
      .filter(Array.isArray)
      .map((value) => value.length);
  } finally {
    stringify.mockRestore();
  }
  expect(sizes).toEqual([]);
  expect(equal).toBe(false);
  expect(sameTablature(edited, restored)).toBe(true);
  restored.notes[4096].tuplet = { actual: 3, normal: 2, denominator: 8 };
  expect(sameTablature(edited, restored)).toBe(false);
  const copy = JSON.parse(JSON.stringify(restored));
  expect(sameTablature(copy, restored)).toBe(true);
  copy.notes[4096].tuplet.actual = 5;
  expect(sameTablature(copy, restored)).toBe(false);
});

test("empty positions respect rounded attacks on each string and the last duration", () => {
  const tab = normalizeTablature({
    ...emptyTablature(),
    version: 3,
    notes: [
      { string: 5, tick: 1.5, fret: 1, duration: 1 },
      { string: 0, tick: 1.5, fret: 3, duration: 1 }
    ],
    emptyPositions: [
      { string: 5, tick: 1.5001, duration: 1 },
      { string: 0, tick: 1.5, duration: 1 },
      { string: 2, tick: 1.5, duration: 2 },
      { string: 5, tick: 4, duration: 1 },
      { string: 2, tick: 1.4999, duration: 3 }
    ]
  });
  expect(tab?.emptyPositions).toEqual([
    { string: 2, tick: 1.5, duration: 3 },
    { string: 5, tick: 4, duration: 1 }
  ]);
});

test("editing another part reuses validated primary notes until the tick bounds change", () => {
  const chord = {
    string: 0,
    fret: 5,
    tick: TAB_MAX_BARS * 48 + 24,
    duration: 24
  };
  const previous = normalizeTablature({
    ...emptyTablature(),
    notes: [chord],
    rests: [{ tick: 0, duration: 24 }],
    tracks: [emptyTablature()]
  })!;
  const edited = normalizeTablature(
    {
      ...previous,
      tracks: [
        { ...emptyTablature(), notes: [{ ...chord, tick: 24, fret: 7 }] }
      ]
    },
    previous
  )!;
  expect(edited.notes).toBe(previous.notes);
  expect(edited.rests).toBe(previous.rests);
  expect(edited.tracks?.[0].notes[0]).toMatchObject({ tick: 24, fret: 7 });
  expect(
    normalizeTablature({ ...edited, beatsPerBar: 2 }, edited)
  ).toBeUndefined();
  expect(
    normalizeTablature(
      { ...edited, rests: [{ tick: chord.tick, duration: 24 }] },
      edited
    )
  ).toBeUndefined();
});

test("note edits share validated rests and chords but still check collisions and bounds", () => {
  const tick = TAB_MAX_BARS * 48 + 24;
  const previous = normalizeTablature({
    ...emptyTablature(),
    rests: [{ tick, duration: 24 }],
    chords: [{ tick, name: "Am" }]
  })!;
  const note = { string: 0, fret: 5, tick: tick - 24, duration: 24 };
  const edited = normalizeTablature({ ...previous, notes: [note] }, previous)!;
  expect(edited.rests).toBe(previous.rests);
  expect(edited.chords).toBe(previous.chords);
  for (const start of [tick - 23, tick, tick + 23]) {
    expect(
      normalizeTablature(
        { ...previous, notes: [{ ...note, tick: start }] },
        previous
      )
    ).toBeUndefined();
  }
  for (const change of [{ rests: [] }, { chords: [] }]) {
    expect(
      normalizeTablature({ ...previous, ...change, beatsPerBar: 2 }, previous)
    ).toBeUndefined();
  }
});

test("editing an attack shares untouched notes without shortening the undo snapshot", () => {
  const previous = normalizeTablature({
    ...emptyTablature(),
    notes: [
      { string: 0, fret: 2, tick: 0, duration: 24 },
      { string: 1, fret: 4, tick: 0, duration: 48, techniques: ["vibrato"] }
    ]
  })!;
  const edited = normalizeTablature(
    {
      ...previous,
      notes: [...previous.notes, { string: 0, fret: 7, tick: 12, duration: 12 }]
    },
    previous
  )!;
  expect(edited.notes[0]).toMatchObject({ duration: 12 });
  expect(edited.notes[1]).toBe(previous.notes[1]);
  expect(previous.notes[0].duration).toBe(24);
});

test("length reuses normalized releases but still responds to meter and edits", () => {
  const tab = normalizeTablature({
    ...emptyTablature(),
    notes: [{ string: 0, fret: 2, tick: 84, duration: 12 }],
    rests: [{ tick: 96, duration: 24 }]
  })!;
  const noteTick = jest.spyOn(
    Object.defineProperty(tab.notes[0], "tick", {
      get: () => 84,
      configurable: true
    }),
    "tick",
    "get"
  );
  expect(tablatureLength({ ...tab, tempo: 120 })).toBe(192);
  expect(tablatureLength({ ...tab, tempo: 120, beatsPerBar: 3 })).toBe(144);
  expect(noteTick).not.toHaveBeenCalled();
  expect(
    tablatureLength({
      ...tab,
      notes: [...tab.notes, { string: 0, fret: 2, tick: 192, duration: 24 }]
    })
  ).toBe(288);
  noteTick.mockRestore();
});

test("changing the score tempo reuses untouched backing track events", () => {
  const part = {
    ...emptyTablature(),
    notes: [{ string: 0, fret: 2, tick: 0, duration: 24 }],
    rests: [{ tick: 24, duration: 24 }]
  };
  const original = normalizeTablature({ ...part, tracks: [part] })!;
  const updated = normalizeTablature({ ...original, tempo: 121 }, original)!;
  expect(updated.tracks?.[0]?.tempo).toBe(121);
  expect(updated.tracks?.[0]?.notes).toBe(original.tracks?.[0]?.notes);
  expect(updated.tracks?.[0]?.rests).toBe(original.tracks?.[0]?.rests);
  expect(tablatureLength(updated)).toBe(tablatureLength(original));
  expect(original.tracks?.[0]?.tempo).toBe(original.tempo);
});

test("extra parts extend the normalized score in the shared meter", () => {
  const base = emptyTablature(80, 3);
  const part = {
    ...emptyTablature(),
    notes: [{ string: 0, fret: 1, tick: 130, duration: 15 }]
  };
  const tab = normalizeTablature({ ...base, tracks: [part] })!;
  expect(tab.barCount).toBe(3);
  expect(tablatureLength(tab)).toBe(216);
  const shortened = normalizeTablature({
    ...base,
    tracks: [{ ...part, notes: [{ ...part.notes[0], duration: 14 }] }]
  })!;
  expect(shortened.barCount).toBe(2);
});

test.each([undefined, 4])("MusicXML shares repeat boundaries and %s passes between guitars", (passes) => {
  const first = {
    ...emptyTablature(),
    notes: [{ string: 0, fret: 0, tick: 0, duration: 24 }]
  };
  const second = {
    ...first,
    barCount: 3,
    notes: [{ string: 0, fret: 2, tick: 96, duration: 24 }]
  };
  const xml = tablatureMusicXml(
    { ...first, tracks: [second], repeats: [{ startBar: 0, endBar: 2, passes }] },
    "Duet"
  );
  for (const part of xml.split(/<part id="P[12]">/).slice(1)) {
    expect(part.match(/<measure number=/g)).toHaveLength(3);
    expect(part).toContain(`<repeat direction="backward" times="${passes ?? 2}"/>`);
  }
});

test("MusicXML preserves written double accidentals, fermata and both fingerings", () => {
  const tab = normalizeTablature({
    ...emptyTablature(),
    version: 3,
    notes: [
      { string: 5, fret: 2, tick: 0, duration: 24, accidental: "double-sharp", fermata: true, leftFinger: 2, rightFinger: "i" },
      { string: 5, fret: 3, tick: 24, duration: 24, accidental: "flat-flat" }
    ]
  })!;
  const xml = tablatureMusicXml(tab, "Accidentals");
  expect(xml).toContain("<step>E</step><alter>2</alter>");
  expect(xml).toContain("<accidental>double-sharp</accidental>");
  expect(xml).toContain("<step>A</step><alter>-2</alter>");
  expect(xml).toContain("<accidental>flat-flat</accidental>");
  expect(xml).toContain("<fermata/>");
  expect(xml).toContain("<fingering>2</fingering><pluck>i</pluck>");
});

test("MusicXML uses the same pitch spelling across an explicit tie", () => {
  const tab = normalizeTablature({
    ...emptyTablature(),
    version: 3,
    notes: [
      {
        string: 0,
        fret: 2,
        tick: 0,
        duration: 24,
        tie: true,
        accidental: "sharp"
      },
      { string: 0, fret: 2, tick: 24, duration: 24, accidental: "flat" },
      { string: 0, fret: 2, tick: 48, duration: 24, accidental: "flat" }
    ]
  })!;
  const xml = tablatureMusicXml(tab, "Enharmonic tie");
  expect(
    [...xml.matchAll(/<pitch><step>(\w)<\/step><alter>(-?\d)<\/alter>/g)].map(
      ([, step, alter]) => [step, alter]
    )
  ).toEqual([
    ["F", "1"],
    ["F", "1"],
    ["G", "-1"]
  ]);
  expect(xml).toContain('<tie type="stop"/>');
});

test.each([
  [{ voice: 1 }, { voice: 2 }],
  [{ accent: "dead" }, {}],
  [{}, { accent: "dead" }]
])("MusicXML and playback keep separate attacks for %j followed by %j", (first, second) => {
  const tab = normalizeTablature({
    ...emptyTablature(),
    version: 3,
    notes: [
      { string: 0, fret: 2, tick: 0, duration: 24, tie: true, accidental: "sharp", ...first },
      { string: 0, fret: 2, tick: 24, duration: 24, accidental: "flat", ...second }
    ]
  })!;
  const xml = tablatureMusicXml(tab, "Separate attacks");
  expect(xml.match(/<tie type="(start|stop)"\/>/g)).toBeNull();
  expect(xml).toContain("<step>G</step><alter>-1</alter>");
  expect(tabNoteEnd(tab, tab.notes[0])).toBe(24);
});

test("a ringing tie crosses the bar into voice one but stops at a voice change", () => {
  const tab = normalizeTablature({
    ...emptyTablature(),
    version: 3,
    notes: [
      { string: 2, fret: 7, tick: 84, duration: 12, tie: true, techniques: ["letRing"] },
      { string: 2, fret: 7, tick: 96, duration: 12, voice: 1, tie: true },
      { string: 2, fret: 7, tick: 108, duration: 12, voice: 2 }
    ]
  })!;
  const [head, continuation, attack] = tab.notes;
  expect(tabNoteEnd(tab, head)).toBe(108);
  expect(tabRingingHead(tab.notes, continuation)).toBe(head);
  expect(tabRingingHead(tab.notes, attack)).toBe(attack);
  const xml = tablatureMusicXml(tab, "Cross-bar tie");
  expect(xml.match(/<tie type="(start|stop)"\/>/g)).toEqual([
    '<tie type="start"/>', '<tie type="stop"/>'
  ]);
});

test("MusicXML preserves an explicit second voice when the first is silent", () => {
  const tab = normalizeTablature({
    ...emptyTablature(),
    version: 3,
    barCount: 2,
    notes: [
      { string: 0, fret: 0, tick: 0, duration: 24, voice: 1 },
      { string: 5, fret: 0, tick: 108, duration: 24, voice: 2 }
    ]
  })!;
  const measure = tablatureMusicXml(tab, "Two voices").split(
    '<measure number="2">'
  )[1];
  expect(measure).toContain(
    "<backup><duration>92160</duration></backup><forward><duration>11520</duration><voice>2</voice></forward>"
  );
  expect(measure).toMatch(
    /<pitch>.*?<\/pitch><duration>23040<\/duration><voice>2<\/voice>/
  );
});

test("MusicXML writes ordinary rests for a composite gap and marks an empty 5/4 bar", () => {
  const tab = normalizeTablature({
    ...emptyTablature(80, 5),
    barCount: 2,
    notes: [{ string: 0, fret: 0, tick: 30, duration: 24 }]
  })!;
  const xml = tablatureMusicXml(tab, "Rests");
  expect(xml).toContain(
    "<rest/><duration>23040</duration><voice>1</voice><type>quarter</type>"
  );
  expect(xml).toContain(
    "<rest/><duration>5760</duration><voice>1</voice><type>16th</type>"
  );
  expect(xml).toContain('<rest measure="yes"/><duration>115200</duration>');
});

test("a chord crossing a bar splits its composite duration into tied written values", () => {
  const tab = normalizeTablature({
    ...emptyTablature(),
    notes: [0, 1].map((string) => ({ string, fret: 0, tick: 66, duration: 42 }))
  })!;
  const xml = tablatureMusicXml(tab, "Tied chord");
  const pitched = [
    ...xml.matchAll(/<note>((?:(?!<\/note>).)*<pitch>.*?)<\/note>/g)
  ].map((match) => match[1]);
  expect(
    pitched.map((note) => Number(/<duration>(\d+)<\/duration>/.exec(note)?.[1]))
  ).toEqual([23040, 23040, 5760, 5760, 11520, 11520]);
  expect(pitched.filter((note) => note.includes("<chord/>"))).toHaveLength(3);
  expect(pitched[2]).toContain('<tie type="stop"/><tie type="start"/>');
  expect(pitched[4]).toContain('<tie type="stop"/>');
});

test("MusicXML retains a fractional tuplet that begins after the start of a measure", () => {
  const tab = normalizeTablature({
    ...emptyTablature(),
    version: 3,
    notes: [
      {
        string: 0,
        fret: 0,
        tick: 24,
        duration: 4.8,
        tuplet: { actual: 5, normal: 4, denominator: 16 }
      }
    ]
  })!;
  const xml = tablatureMusicXml(tab, "Tuplet");
  expect(xml).toContain(
    "<duration>4608</duration><voice>1</voice><type>16th</type><time-modification><actual-notes>5</actual-notes><normal-notes>4</normal-notes></time-modification>"
  );
});

test("notation metadata round-trips and exports pitched MusicXML with cross-bar ties and repeats", () => {
  const tab = normalizeTablature({
    ...emptyTablature(),
    version: 3,
    keySignature: { fifths: -2, mode: "major" },
    repeats: [{ startBar: 0, endBar: 1 }],
    notes: [
      { string: 5, fret: 2, tick: 72, duration: 48, accidental: "flat" },
      { string: 4, fret: 1, tick: 72, duration: 48, accidental: "natural" }
    ]
  })!;
  expect(normalizeTablature(JSON.parse(JSON.stringify(tab)))).toEqual(tab);
  expect(scorePitch(66, tab.keySignature, "flat")).toEqual({
    letter: 4,
    alter: -1,
    octave: 4
  });
  const xml = tablatureMusicXml(tab, "Sketch & riff");
  expect(xml).toContain("<work-title>Sketch &amp; riff</work-title>");
  expect(xml).toContain("<fifths>-2</fifths><mode>major</mode>");
  expect(xml).toContain("<note><chord/><pitch>");
  expect(xml).toContain('<tie type="start"/>');
  expect(xml).toContain('<tie type="stop"/>');
  expect(xml).toContain('<repeat direction="forward"/>');
  expect(xml).toContain('<repeat direction="backward" times="2"/>');
  expect(xml).not.toContain("<fret>");
});

const example = () => ({
  ...emptyTablature(),
  notes: [
    { string: 0, fret: 0, tick: 0, duration: 24 },
    { string: 5, fret: 12, tick: 0, duration: 48 },
    { string: 2, fret: 7, tick: 36, duration: 12 }
  ]
});

test("expressive notes survive a document round trip without mutating their settings", () => {
  const note = {
    string: 2,
    fret: 7,
    tick: 0,
    duration: 24,
    velocity: 92,
    techniques: ["bend", "vibrato"],
    bend: 1.5,
    bendRelease: true,
    accent: "strong",
    fade: "out",
    pick: "down",
    leftFinger: 3,
    rightFinger: "m",
    voice: 2,
    tie: true,
    fermata: true,
    tuplet: { actual: 7, normal: 5, denominator: 8 }
  };
  const input = { ...emptyTablature(), version: 3, notes: [note] };
  const normalized = normalizeTablature(input);
  expect(normalized?.notes[0]).toEqual(note);
  expect(normalizeTablature(JSON.parse(JSON.stringify(normalized)))).toEqual(
    normalized
  );
  expect(normalized?.notes[0]).not.toBe(note);
});

test("note expression keeps zero and false values and copies techniques in first-use order", () => {
  const techniques = ["bend", "vibrato", "bend"];
  const note = {
    string: 0, fret: 3, tick: 0, duration: 12,
    techniques, tie: false, bendRelease: false, fermata: false,
    attackSeconds: 0, offsetEvidence: 0, gateRatio: 1,
    sourceFret: 0, bend: 0, velocity: 127, accidental: "flat-flat"
  };
  const result = normalizeTablature({ ...emptyTablature(), version: 3, notes: [note] });
  expect(result?.notes[0]).toEqual({ ...note, techniques: ["bend", "vibrato"] });
  expect(techniques).toEqual(["bend", "vibrato", "bend"]);
});

test("the new score format supports short and tuplet note values", () => {
  const input = {
    ...emptyTablature(),
    version: 3,
    notes: [{ string: 5, fret: 5, tick: 0.75, duration: 0.5 }]
  };
  expect(normalizeTablature(input)?.notes).toEqual(input.notes);
});

test.each([
  { velocity: 0 },
  { attackKind: "unknown" },
  { attackSeconds: -1 },
  { soundingSeconds: 0 },
  { gateRatio: 0 },
  { offsetEvidence: Infinity },
  { ringTicks: 1 / 1920 },
  { bendRelease: 0 },
  { fermata: null },
  { techniques: new Array(1) },
  { velocity: 128 },
  { voice: 0 },
  { leftFinger: 5 },
  { techniques: ["unknown"] },
  { bend: NaN },
  { bend: 4 },
  { accent: "unknown" },
  { fade: "unknown" },
  { pick: "unknown" },
  { tie: "true" },
  { rightFinger: "z" },
  { sourceFret: -1 },
  { tuplet: { actual: 0, normal: 5, denominator: 4 } }
])("rejects invalid note expression rather than discarding it: %j", (patch) => {
  expect(
    normalizeTablature({
      ...emptyTablature(),
      version: 3,
      notes: [{ string: 0, fret: 3, tick: 0, duration: 24, ...patch }]
    })
  ).toBeUndefined();
});

test("ties and let-ring notes stop at the next physical attack or rest", () => {
  const tied = normalizeTablature({
    ...emptyTablature(),
    version: 3,
    notes: [
      { string: 0, fret: 3, tick: 0, duration: 24, tie: true },
      { string: 0, fret: 3, tick: 24, duration: 24 },
      { string: 0, fret: 5, tick: 72, duration: 24 }
    ]
  })!;
  expect(tabNoteEnd(tied, tied.notes[0])).toBe(48);
  tied.notes[0].techniques = ["letRing"];
  expect(tabNoteEnd(tied, tied.notes[0])).toBe(72);
  tied.rests = [{ tick: 60, duration: 12 }];
  expect(tabNoteEnd(tied, tied.notes[0])).toBe(60);
});

test("playing through a tie reuses its end but applies rests per position", () => {
  let reads = 0;
  const notes: TabNote[] = Array.from({ length: 256 }, (_, i) => ({
    string: 0,
    get fret() {
      reads++;
      return 2;
    },
    tick: i * 6,
    duration: 6,
    tie: i !== 255
  }));
  const tab = { ...emptyTablature(), notes, rests: [{ tick: 96, duration: 6 }] };
  const ends = notes.map((note) => tabNoteEnd(tab, note));
  expect(reads).toBeLessThan(notes.length * 10);
  expect(ends).toEqual(notes.map(({ tick }) => (tick <= 96 ? 96 : 1536)));
  const edited = { ...tab, notes: notes.slice(0, 128) };
  expect(tabNoteEnd(edited, notes[32])).toBe(768);
  expect(tabNoteEnd(tab, { ...notes[32], fret: 3 })).toBe(198);
});

test("repeated let-ring calculations skip the other strings", () => {
  const ringing: TabNote = {
    string: 0,
    fret: 3,
    tick: 0,
    duration: 24,
    techniques: ["letRing"]
  };
  const next = { string: 0, fret: 5, tick: 4096, duration: 24 };
  const notes = [
    ringing,
    ...Array.from({ length: 4095 }, (_, index) => ({
      string: 1,
      fret: 2,
      tick: index + 1,
      duration: 1
    })),
    next
  ];
  let reads = 0;
  const tab = {
    ...emptyTablature(),
    notes: new Proxy(notes, {
      get(target, key, receiver) {
        if (typeof key === "string" && /^\d+$/.test(key)) reads++;
        return Reflect.get(target, key, receiver);
      }
    })
  };
  expect(tabNoteEnd(tab, ringing)).toBe(next.tick);
  reads = 0;
  expect(tabNoteEnd(tab, ringing)).toBe(next.tick);
  expect(reads).toBe(0);
});

test("let-ring jumps over attacks inside the written duration", () => {
  const ringing: TabNote = {
    string: 0,
    fret: 3,
    tick: 0,
    duration: 96,
    techniques: ["letRing"]
  };
  let tickReads = 0;
  const overlapping = Array.from({ length: 95 }, (_, index) => ({
    string: 0,
    fret: 4,
    get tick() {
      tickReads++;
      return index + 1;
    },
    duration: 1
  }));
  const next = { string: 0, fret: 5, tick: 96, duration: 24 };
  const tab = { ...emptyTablature(), notes: [ringing, ...overlapping, next] };
  expect(tabNoteEnd(tab, ringing)).toBe(96);
  expect(tickReads).toBeLessThan(12);
});

test("fractional quintuplet releases touch rests and tied attacks exactly", () => {
  const tied = normalizeTablature({
    ...emptyTablature(),
    version: 3,
    notes: [
      { string: 0, fret: 3, tick: 38.4, duration: 19.2, tie: true },
      { string: 0, fret: 3, tick: 57.6, duration: 19.2 }
    ]
  })!;
  expect(tabNoteEnd(tied, tied.notes[0])).toBe(76.8);
  const adjacent = {
    ...emptyTablature(),
    version: 3,
    notes: [{ string: 0, fret: 3, tick: 17.4, duration: 0.6 }],
    rests: [
      { tick: 16.2, duration: 0.6 },
      { tick: 16.8, duration: 0.6 },
      { tick: 18, duration: 0.6 }
    ]
  };
  expect(normalizeTablature(adjacent)).toEqual(adjacent);
  expect(
    normalizeTablature({
      ...adjacent,
      notes: [{ ...adjacent.notes[0], tick: 17.4 - 1 / 960 }]
    })
  ).toBeUndefined();
});

test("normalization copies, orders and merges identical string onsets", () => {
  const input = {
    ...emptyTablature(),
    notes: [
      { string: 5, fret: 12, tick: 24, duration: 12 },
      { string: 0, fret: 0, tick: 0, duration: 48 },
      { string: 1, fret: 3, tick: 24, duration: 8 },
      { string: 5, fret: 14, tick: 24, duration: 6 }
    ]
  };
  const original = JSON.stringify(input);
  const result = normalizeTablature(input)!;
  expect(result.notes).toEqual([
    { string: 0, fret: 0, tick: 0, duration: 48 },
    { string: 1, fret: 3, tick: 24, duration: 8 },
    { string: 5, fret: 14, tick: 24, duration: 6 }
  ]);
  expect(JSON.stringify(input)).toBe(original);
  result.notes[0].fret = 9;
  expect(input.notes[1].fret).toBe(0);
});

test("migrates v1 with quarter durations, clipped reattacks and the original final bar", () => {
  const old = {
    version: 1,
    tempo: 80,
    beatsPerBar: 4,
    notes: [
      { string: 0, fret: 0, tick: 0 },
      { string: 0, fret: 3, tick: 8 },
      { string: 5, fret: 7, tick: 95 }
    ]
  };
  const result = normalizeTablature(old)!;
  expect(result).toEqual({
    ...emptyTablature(),
    notes: [
      { string: 0, fret: 0, tick: 0, duration: 8 },
      { string: 0, fret: 3, tick: 8, duration: 24 },
      { string: 5, fret: 7, tick: 95, duration: 1 }
    ]
  });
  expect(tablatureLength(result)).toBe(96);
  expect(normalizeTablature(result)).toEqual(result);
  expect(old.notes[0]).not.toHaveProperty("duration");
});

test.each([
  null,
  [],
  {},
  { ...example(), version: 4 },
  { ...example(), tempo: 39 },
  { ...example(), tempo: 201 },
  { ...example(), tempo: 80.5 },
  { ...example(), tempo: "80" },
  { ...example(), beatsPerBar: 0 },
  { ...example(), beatsPerBar: 33 },
  { ...example(), beatsPerBar: 3.5 },
  { ...example(), beatUnit: 16 },
  { ...example(), beatUnit: "4" },
  { ...example(), barCount: 0 },
  { ...example(), barCount: TAB_MAX_BARS + 1 },
  { ...example(), barCount: 1.5 },
  { ...example(), notes: {} },
  { ...example(), notes: new Array(2) },
  { ...example(), rests: null }
])("rejects a damaged document (%#)", (value) => {
  expect(normalizeTablature(value)).toBeUndefined();
});

test.each([
  { string: -1 },
  { string: 6 },
  { string: 1.5 },
  { fret: -1 },
  { fret: 25 },
  { fret: 2.5 },
  { tick: -1 },
  { tick: 0.5 },
  { tick: Number.NaN },
  { tick: Number.POSITIVE_INFINITY },
  { tick: TAB_MAX_BARS * 4 * TAB_TICKS_PER_BEAT },
  { duration: 0 },
  { duration: -1 },
  { duration: 0.5 },
  { duration: null },
  { duration: Number.NaN },
  { duration: TAB_MAX_BARS * 4 * TAB_TICKS_PER_BEAT + 1 }
])("rejects the entire document when one note is invalid: %j", (patch) => {
  expect(
    normalizeTablature({
      ...example(),
      notes: [...example().notes, { string: 0, fret: 0, tick: 0, ...patch }]
    })
  ).toBeUndefined();
});

test("enforces the combined event limit before deduplication", () => {
  const repeated = Array.from({ length: TAB_MAX_NOTES }, () => ({
    string: 0,
    fret: 0,
    tick: 0
  }));
  expect(
    normalizeTablature({
      ...emptyTablature(),
      notes: [...repeated, repeated[0]]
    })
  ).toBeUndefined();
  expect(
    normalizeTablature({
      ...emptyTablature(),
      notes: repeated,
      rests: [{ tick: 24, duration: 12 }]
    })
  ).toBeUndefined();
});

test("accepts inclusive pitch bounds and the final tick with a bounded release", () => {
  const tab = {
    ...emptyTablature(200, 8),
    barCount: TAB_MAX_BARS,
    notes: [
      { string: 0, fret: 0, tick: 0, duration: 24 },
      {
        string: 5,
        fret: 24,
        tick: TAB_MAX_BARS * 8 * TAB_TICKS_PER_BEAT - 1,
        duration: 1
      }
    ]
  };
  expect(normalizeTablature(tab)).toEqual(tab);
  expect(tablatureLength(tab)).toBe(TAB_MAX_BARS * 8 * TAB_TICKS_PER_BEAT);
  expect(
    normalizeTablature({ ...tab, notes: [{ ...tab.notes[1], duration: 2 }] })
  ).toBeUndefined();
});

test("length includes releases, rests and deliberately empty final bars", () => {
  expect(tablatureLength(emptyTablature(80, 3))).toBe(72);
  expect(tablatureLength(example())).toBe(96);
  expect(
    tablatureLength({
      ...emptyTablature(),
      notes: [{ string: 0, fret: 3, tick: 90, duration: 24 }]
    })
  ).toBe(192);
  expect(
    tablatureLength({
      ...emptyTablature(),
      notes: [],
      rests: [{ tick: 96, duration: 96 }]
    })
  ).toBe(192);
  expect(tablatureLength({ ...example(), barCount: 4 })).toBe(384);
  expect(
    normalizeTablature({
      ...emptyTablature(),
      notes: [{ string: 0, fret: 3, tick: 90, duration: 24 }]
    })?.barCount
  ).toBe(2);
});

test("2/2 preserves half-note beats in newly created tablature", () => {
  const tab = emptyTablature(90, 2, 2);
  expect(tab.beatUnit).toBe(2);
  expect(tabBeatTicks(tab)).toBe(48);
  expect(tabBarTicks(tab)).toBe(96);
  expect(normalizeTablature(tab)).toEqual(tab);
});

test("6/8 counts eighth beats while quarter-based tick durations remain stable", () => {
  const tab = emptyTablature(90, 6, 8);
  expect(tabBeatTicks(tab)).toBe(12);
  expect(tabBarTicks(tab)).toBe(72);
  expect(tablatureLength(tab)).toBe(72);
  expect(
    normalizeTablature({
      ...tab,
      notes: [{ string: 0, fret: 0, tick: 66, duration: 12 }]
    })?.barCount
  ).toBe(2);
});

test("rests reject malformed and overlapping silence, including note sustain", () => {
  for (const rests of [
    [{ tick: 0, duration: 0 }],
    [{ tick: 0.5, duration: 12 }],
    [
      { tick: 0, duration: 12 },
      { tick: 6, duration: 12 }
    ],
    [{ tick: 24, duration: 12 }],
    [{ tick: 0, duration: TAB_MAX_BARS * 96 + 1 }]
  ])
    expect(normalizeTablature({ ...example(), rests })).toBeUndefined();
  expect(
    normalizeTablature({ ...example(), rests: [{ tick: 48, duration: 24 }] })
      ?.rests
  ).toEqual([{ tick: 48, duration: 24 }]);
});

test("a same-string reattack clips the stored duration as well as the sounding tail", () => {
  const notes = [
    { string: 0, fret: 0, tick: 0, duration: 96 },
    { string: 0, fret: 3, tick: 12, duration: 12 }
  ];
  expect(
    normalizeTablature({
      ...emptyTablature(),
      notes,
      rests: [{ tick: 24, duration: 24 }]
    })?.notes
  ).toEqual([{ ...notes[0], duration: 12 }, notes[1]]);
  expect(
    normalizeTablature({
      ...emptyTablature(),
      notes: [{ ...notes[0], string: 1 }, notes[1]],
      rests: [{ tick: 24, duration: 24 }]
    })
  ).toBeUndefined();
});

test("cut-off note tails cannot add empty bars or return after deleting a reattack", () => {
  const input = {
    ...emptyTablature(),
    notes: [
      { string: 0, fret: 0, tick: 0, duration: 288 },
      { string: 0, fret: 3, tick: 24, duration: 12 }
    ],
    rests: [{ tick: 36, duration: 12 }]
  };
  const tab = normalizeTablature(input)!;
  expect(tab.notes[0].duration).toBe(24);
  expect(tab.barCount).toBe(1);
  expect(normalizeTablature({ ...tab, notes: [tab.notes[0]] })).toEqual({
    ...tab,
    notes: [tab.notes[0]]
  });
  expect(input.notes[0].duration).toBe(288);
});

test("preview keeps aligned strings and prints exact dotted, triplet and rest values", () => {
  const text = tablatureText({
    ...emptyTablature(),
    notes: [
      { string: 0, fret: 0, tick: 0, duration: 36 },
      { string: 5, fret: 12, tick: 0, duration: 16 },
      { string: 2, fret: 7, tick: 36, duration: 12 }
    ],
    rests: [{ tick: 48, duration: 24 }]
  });
  const lines = text.split("\n").filter((line) => /^[eBGDAE]\|/.test(line));
  expect(lines).toHaveLength(6);
  expect(lines.map((line) => line[0])).toEqual(["e", "B", "G", "D", "A", "E"]);
  expect(new Set(lines.map((line) => line.length)).size).toBe(1);
  expect(lines[0].indexOf("12")).toBe(lines[5].indexOf("0"));
  expect(lines[3].indexOf("7")).toBeGreaterThan(lines[5].indexOf("0"));
  expect(text).toContain("80 BPM");
  expect(text).toContain("E0@1=3/8");
  expect(text).toContain("e12@1=1/6");
  expect(text).toContain("D7@2+1/2=1/8");
  expect(text).toContain("R@3=1/4");
});

test("preview follows the first occupied part while retaining the score meter and bars", () => {
  const root = { ...emptyTablature(112, 3), barCount: 4 };
  const part = {
    ...emptyTablature(),
    notes: [{ string: 2, fret: 8, tick: 72, duration: 24 }]
  };
  const score = { ...root, tracks: [emptyTablature(), part] };
  const text = tablatureText(score);
  expect(text).toBe(tablatureText({ ...root, notes: part.notes }));
  expect(text).toContain("D8@1=1/4");
  expect(isTablaturePreview(text, score)).toBe(true);
  const old = tablatureText(root);
  expect(isTablaturePreview(old, score)).toBe(true);
  expect(isTablaturePreview(old + "\nMy lyrics", score)).toBe(false);
  const rests = [{ tick: 0, duration: 24 }];
  const restText = tablatureText({ ...root, rests });
  expect(tablatureText({ ...score, rests })).toBe(restText);
  expect(
    tablatureText({ ...root, tracks: [{ ...part, notes: [], rests }] })
  ).toBe(restText);
});

test("preview includes empty bars and remains within song content bounds at capacity", () => {
  const tab = {
    ...emptyTablature(80, 8),
    notes: Array.from({ length: TAB_MAX_NOTES }, (_, index) => ({
      string: index % 6,
      fret: index % 25,
      tick: Math.floor(
        (index * (TAB_MAX_BARS * 8 * TAB_TICKS_PER_BEAT - 1)) /
          (TAB_MAX_NOTES - 1)
      ),
      duration: 1
    }))
  };
  const text = tablatureText(tab);
  expect(text.split("\n").filter((line) => /^\d+$/.test(line))).toHaveLength(
    TAB_MAX_BARS
  );
  expect(text.length).toBeLessThan(200000);
  expect(isTablaturePreview(text, tab)).toBe(true);
});

test("preview recognition migrates hidden tails without treating user edits as generated text", () => {
  const tab = normalizeTablature({
    ...emptyTablature(),
    notes: [
      { string: 0, fret: 0, tick: 0, duration: 96 },
      { string: 0, fret: 3, tick: 24, duration: 12 }
    ],
    rests: [{ tick: 36, duration: 12 }]
  })!;
  const current = tablatureText(tab);
  const old = current.replace("E0@1=1/4", "E0@1=1");
  expect(old).not.toBe(current);
  expect(isTablaturePreview(old, tab)).toBe(true);
  expect(isTablaturePreview(current, tab)).toBe(true);
  const compact = old
    .split("\n")
    .filter((line) => !/^[eBGDAE]\|[\d-]+\|$/.test(line))
    .join("\r\n");
  expect(isTablaturePreview(compact, tab)).toBe(true);
  expect(isTablaturePreview(`${compact}\r\nMy own lyrics`, tab)).toBe(false);
  expect(isTablaturePreview(legacyTablatureText(tab), tab)).toBe(true);
  for (const custom of [
    `${old}\nMy own lyrics`,
    old.replace("E0@1=1", "E0@1=1=keep my comment"),
    old.replace("E0@1=1", "E0@1=1/0"),
    old.replace("E0@1=1", "E0@1=1/1"),
    old.replace("E0@1=1", "E0@1=1/8"),
    old.replace("E0@1=1", "E0@1=999999"),
    old.replace("E3@2=1/8", "E3@2=1/4"),
    old.replace("R@2+1/2=1/8", "R@2+1/2=1/4")
  ])
    expect(isTablaturePreview(custom, tab)).toBe(false);
});

test("legacy preview still exactly recognizes old generated song content", () => {
  const tab = normalizeTablature({
    version: 1,
    tempo: 80,
    beatsPerBar: 4,
    notes: [{ string: 0, fret: 3, tick: 0 }]
  })!;
  expect(legacyTablatureText(tab)).toBe(
    [
      "TAB · 80 BPM · 4/4",
      "",
      "1",
      "e|------------|",
      "B|------------|",
      "G|------------|",
      "D|------------|",
      "A|------------|",
      "E|3-----------|"
    ].join("\n")
  );
  expect(
    legacyTablatureText({
      ...tab,
      beatUnit: 8,
      barCount: 4,
      rests: [{ tick: 24, duration: 12 }]
    })
  ).toBe(legacyTablatureText(tab));
});

test("empty constructors validate defaults and text refuses invalid input", () => {
  expect(emptyTablature(Number.NaN, 0)).toEqual(emptyTablature());
  expect(normalizeTablature(emptyTablature())).toEqual(emptyTablature());
  expect(tablatureText({ ...example(), tempo: Number.POSITIVE_INFINITY })).toBe(
    ""
  );
});

test("rest collision sweep respects attacks, release boundaries and long earlier voices", () => {
  const rests = [
    { tick: 48, duration: 24 },
    { tick: 144, duration: 24 }
  ];
  const notes = [
    { string: 0, fret: 0, tick: 0, duration: 48 },
    { string: 5, fret: 7, tick: 24, duration: 12 },
    { string: 2, fret: 2, tick: 72, duration: 72 },
    { string: 4, fret: 3, tick: 168, duration: 24 }
  ];
  expect(
    normalizeTablature({ ...emptyTablature(), notes, rests })
  ).toBeDefined();
  for (const note of [
    { ...notes[0], duration: 49 },
    { ...notes[2], tick: 71 },
    { ...notes[3], tick: 167 },
    { string: 1, fret: 0, tick: 0, duration: 200 }
  ]) {
    expect(
      normalizeTablature({
        ...emptyTablature(),
        notes: [...notes.filter((entry) => entry.string !== note.string), note],
        rests
      })
    ).toBeUndefined();
  }
});

test("preview retains a rest spanning several bars without repeating note attacks", () => {
  const preview = tablatureText({
    ...emptyTablature(),
    barCount: 4,
    notes: [
      { string: 0, fret: 3, tick: 0, duration: 24 },
      { string: 5, fret: 7, tick: 288, duration: 24 }
    ],
    rests: [{ tick: 24, duration: 264 }]
  });
  expect(preview).toContain("E3@1=1/4; R@2=3/4");
  expect(preview.match(/R~@1=1/g)).toHaveLength(2);
  expect(preview.match(/e7@1=1\/4/g)).toHaveLength(1);
});

test("saved guitar tracks retain independent parts and share the score length", () => {
  const first = { string: 5, fret: 0, tick: 0, duration: 24 };
  const second = { string: 4, fret: 3, tick: 96, duration: 24 };
  const legacy = {
    version: 2 as const,
    tempo: 80,
    beatsPerBar: 4,
    notes: [first]
  };
  const normalized = normalizeTablature({
    ...legacy,
    tracks: [{ ...legacy, notes: [second] }]
  })!;
  expect(normalized.barCount).toBe(2);
  expect(normalizeTablature(JSON.parse(JSON.stringify(normalized)))).toEqual(
    normalized
  );
  expect(normalizeTablature(legacy)?.tracks).toBeUndefined();
  const xml = tablatureMusicXml(normalized, "Two guitars");
  expect(xml).toContain('<score-part id="P1"><part-name>Guitar 1</part-name>');
  expect(xml).toContain('<score-part id="P2"><part-name>Guitar 2</part-name>');
  const [partOne, partTwo] = xml.split(/<part id="P[12]">/).slice(1);
  expect(partOne).toContain("<step>E</step>");
  expect(partTwo).toContain("<step>D</step>");
});

test("MusicXML TAB preserves tuning, physical strings, sounding pitch and ties", () => {
  const t = normalizeTablature({
    ...emptyTablature(),
    version: 3,
    tuning: [38, 45, 50, 55, 59, 64],
    notes: [
      { tick: 0, duration: 24, string: 0, fret: 0, tie: true },
      { tick: 24, duration: 24, string: 0, fret: 0 }
    ]
  })!;
  const tab = tablatureMusicXml(t, "Drop D", true);
  expect(tab).toContain("<sign>TAB</sign>");
  expect(tab).toContain(
    '<staff-tuning line="1"><tuning-step>D</tuning-step><tuning-octave>2</tuning-octave>'
  );
  expect(tab).toContain("<pitch><step>D</step><octave>2</octave></pitch>");
  expect(tab).toContain(
    '<tied type="start"/><technical><string>6</string><fret>0</fret>'
  );
  expect(tablatureMusicXml(t, "Drop D")).not.toContain("<technical>");
});
