import { importMusicXml, importMusicXmlAsync } from "../src/components/tablature-musicxml-import";
import { tablatureMusicXml } from "../src/components/tablature-score";
import { withTabSnapshot } from "../src/components/tablature-xml-snapshot";
import { performedTick } from "../src/components/score-grid";
import { importer, Settings } from "@coderline/alphatab";
import {
  normalizeTablature,
  tabNoteEnd,
  TAB_DEFAULT_TEMPO,
  TAB_TUNING,
  type Tablature
} from "../src/components/tablature";

const guitar: Tablature = {
  version: 3,
  tempo: 112,
  beatsPerBar: 4,
  beatUnit: 4,
  barCount: 2,
  trackName: "First guitar",
  tuning: [42, 47, 52, 57, 61, 66],
  capo: 2,
  notes: [
    { string: 1, fret: 3, tick: 0, duration: 24 },
    { string: 4, fret: 2, tick: 0, duration: 24 },
    { string: 5, fret: 7, tick: 96, duration: 18 }
  ],
  repeats: [{ startBar: 0, endBar: 1, passes: 3 }]
};

test("a fractional chord offset on the last track keeps full resolution for all parts", () => {
  const second = { ...guitar, chords: [{ tick: 96.125, name: "Am" }] };
  const xml = tablatureMusicXml({ ...guitar, tracks: [second] }, "Band", true, true);
  expect(xml.match(/<divisions>23040<\/divisions>/g)).toHaveLength(2);
  expect(xml).toContain("<offset>120</offset>");
});

test("background import keeps title entities and spaces across XML chunks", async () => {
  const xml = tablatureMusicXml(guitar, "A & B", true).split("<!--")[0];
  const expected = importMusicXml(xml, "tab.xml");
  expect(expected.title).toBe("A & B");
  for (const offset of [0, 2, 5]) {
    const padding = 16384 - xml.indexOf("&amp;") - offset;
    const padded = xml.replace("<work>", " ".repeat(padding) + "<work>");
    await expect(importMusicXmlAsync(padded, "tab.xml")).resolves.toEqual(expected);
  }
});

test("leaving the library cancels queued MusicXML parsing", async () => {
  const controller = new AbortController();
  const loading = importMusicXmlAsync("<invalid/>", "tab.xml", controller.signal);
  controller.abort();
  await expect(loading).rejects.toMatchObject({ name: "AbortError" });
});

test.each([false, true])("default bass tuning matches explicit tuning in MusicXML (TAB: %s)", asTab => {
  const bass: Tablature = {
    version: 3, tempo: 120, beatsPerBar: 4, instrument: "bass",
    notes: [0, 1, 2, 3].map(string => ({ string, fret: 0, tick: 24 * string, duration: 24 }))
  };
  const normalized = normalizeTablature(bass)!;
  expect(normalized.tuning).toEqual([28, 33, 38, 43]);
  const xml = tablatureMusicXml(bass, "Bass", asTab);
  const pitches = (s: string) => s.match(/<pitch>.*?<\/pitch>/g);
  expect(pitches(xml)).toEqual(pitches(tablatureMusicXml(normalized, "Bass", asTab)));
  if (asTab) expect(xml).toContain("<staff-lines>4</staff-lines>");
  const restored = importMusicXml(xml, "Bass.xml").tab;
  expect(restored.instrument).toBe("bass");
  expect(restored.tuning).toEqual(normalized.tuning);
  expect(restored.notes.map(n => restored.tuning![n.string] + n.fret)).toEqual(normalized.tuning);
});

test.each([
  { tuning: [28, 33, 38, 43] },
  { tuning: [26, 33, 38, 43] }
])("bass strings survive MusicXML independently of embedded metadata ($tuning)", ({ tuning }) => {
  const bass: Tablature = {
    ...guitar,
    instrument: "bass",
    trackName: "Low",
    tuning,
    capo: 0,
    notes: [
      { string: 0, fret: 0, tick: 0, duration: 24 },
      { string: 3, fret: 5, tick: 24, duration: 24 }
    ]
  };
  const xml = tablatureMusicXml({ ...guitar, tracks: [bass] }, "Band", true, true).split("<!--FreeTune")[0];
  expect(xml).toContain("<staff-lines>4</staff-lines>");
  expect(xml).toContain("<midi-program>34</midi-program>");
  expect(importMusicXml(xml, "Band.xml").tab.tracks?.[0]).toMatchObject({
    instrument: "bass",
    tuning: bass.tuning,
    notes: bass.notes
  });
  expect(normalizeTablature({ ...bass, notes: [{ ...bass.notes[0], string: 4 }] })).toBeUndefined();
});

test("GP6 output restores the original sweep, long note and explicit rests in FreeTune", () => {
  const original = normalizeTablature({
    ...guitar,
    trackName: "Гитара 🎸",
    notes: [
      ...Array.from({ length: 6 }, (_, string) => ({
        tick: string * 3,
        duration: 24,
        fret: 2,
        string
      })),
      { tick: 90, duration: 24, fret: 3, string: 1 }
    ],
    rests: [{ tick: 48, duration: 12 }],
    tracks: [{ ...guitar, repeats: undefined }]
  })!;
  const xml = tablatureMusicXml(original, "Бой", true, true);
  expect(xml).toContain('<tie type="stop"/>');
  expect(importMusicXml(xml, "song.xml")).toEqual({
    title: "Бой",
    tab: original
  });
});

test.each([false, true])("portable accents survive without the FreeTune snapshot (GP6 %s)", compatibility => {
  const tab: Tablature = { ...guitar, notes: [
    { tick: 72, string: 2, fret: 3, duration: 48, accent: "accent" },
    { tick: 144, string: 5, fret: 5, duration: 24, accent: "strong" }
  ] };
  const xml = tablatureMusicXml(tab, "Accents", true, compatibility).split("<!--FreeTune")[0];
  expect(xml.match(/<accent\/>/g)).toHaveLength(1);
  expect(xml.match(/<strong-accent\/>/g)).toHaveLength(1);
  // Portable MusicXML retains both written segments of the cross-bar tie.
  const notes = importMusicXml(xml, "Accents.xml").tab.notes;
  expect(notes.map(n => [n.tick, !!n.tie, n.accent])).toEqual([
    [72, true, "accent"], [96, false, undefined], [144, false, "strong"]
  ]);
});

test("GP6 reads raw drum keys without splitting the snare into a hand clap track", () => {
  const drums: Tablature = {
    version: 3,
    tempo: 112,
    beatsPerBar: 4,
    beatUnit: 4,
    instrument: "drums",
    notes: Array.from({ length: 7 }, (_, string) => ({
      tick: 12 * string,
      duration: 12,
      string: Math.min(5, string),
      fret: string === 6 ? 1 : 0
    }))
  };
  const keys = (xml: string) =>
    Array.from(xml.matchAll(/<midi-unpitched>(\d+)/g), (m) => Number(m[1]));
  const gp6 = tablatureMusicXml(drums, "Drums", true, true);
  expect(keys(gp6)).toEqual([36, 38, 38, 42, 46, 49, 51]);
  expect(gp6.match(/<volume>100<\/volume>/g)).toHaveLength(7);
  expect(gp6).toContain("<notehead>circle-x</notehead>");
  expect(gp6).toContain('<notehead font-weight="bold">x</notehead>');
  expect(keys(tablatureMusicXml(drums, "Drums"))).toEqual([
    37, 39, 39, 43, 47, 50, 52
  ]);
  const raw = gp6.split("<!--FreeTune")[0];
  expect(
    importMusicXml(raw, "drums.xml").tab.notes.map((n) => n.string)
  ).toEqual([0, 1, 2, 3, 4, 5, 5]);
  expect(importMusicXml(raw, "drums.xml").tab.notes.at(-1)?.fret).toBe(1);
});

test.each([
  ["Guitar Pro 6", 0],
  ["Standard exporter", 1]
] as const)("reads drum keys in a second part from %s", (software, offset) => {
  const keys = [35, 42, 38, 46, 49, 51, 57, 59];
  const instruments = keys
    .map(
      (key, i) =>
        `<midi-instrument id="D${i}"><midi-unpitched>${key + offset}</midi-unpitched></midi-instrument>`
    )
    .join("");
  const hits = keys
    .map(
      (_, i) =>
        `<note><unpitched><display-step>G</display-step><display-octave>5</display-octave></unpitched><duration>1</duration><instrument id="D${i}"/></note>`
    )
    .join("");
  const xml = `<score-partwise>
    <identification><encoding><software>${software}</software></encoding></identification>
    <part-list><score-part id="G"><part-name>Guitar</part-name></score-part>
      <score-part id="D"><part-name>Drumkit</part-name>${instruments}</score-part></part-list>
    <part id="G"><measure><attributes><divisions>2</divisions></attributes>
      <note><pitch><step>E</step><octave>4</octave></pitch><duration>8</duration></note>
    </measure></part>
    <part id="D"><measure><attributes><divisions>2</divisions></attributes>${hits}</measure></part>
  </score-partwise>`;
  const { tab } = importMusicXml(xml, "band.xml");
  expect(tab.notes).toHaveLength(1);
  const drums = tab.tracks?.[0];
  expect(drums?.instrument).toBe("drums");
  expect(drums?.notes.map((n) => [n.string, n.fret])).toEqual([
    [0, 0],
    [3, 0],
    [1, 0],
    [4, 0],
    [5, 0],
    [5, 1],
    [5, 0],
    [5, 1]
  ]);
});

test.each([
  ["floorTom", 43],
  ["midTom", 45],
  ["highTom", 48],
  ["Low floor tom", 42]
] as const)("imports %s alongside snare and hat in either order", (sample, key) => {
  const drum = (id: string, chord: boolean) =>
    `<note>${chord ? "<chord/>" : ""}<unpitched><display-step>C</display-step><display-octave>5</display-octave></unpitched><duration>1</duration><instrument id="${id}"/></note>`;
  for (const ids of [["tom", "hat", "snare"], ["snare", "hat", "tom"]]) {
    const xml = `<score-partwise><part-list><score-part id="D"><part-name>Kit</part-name>
      <score-instrument id="tom"><instrument-name>${sample}</instrument-name></score-instrument>
      <midi-instrument id="tom"><midi-unpitched>${key}</midi-unpitched></midi-instrument>
      <midi-instrument id="hat"><midi-unpitched>43</midi-unpitched></midi-instrument>
      <midi-instrument id="snare"><midi-unpitched>39</midi-unpitched></midi-instrument>
      </score-part></part-list><part id="D"><measure><attributes><divisions>1</divisions></attributes>
      ${ids.map((id, i) => drum(id, i > 0)).join("")}
      </measure></part></score-partwise>`;
    const { tab } = importMusicXml(xml, "kit.xml");
    expect(tab.instrument).toBe("drums");
    expect(tab.notes.map((n) => n.string).sort()).toEqual([1, 2, 3]);
    expect(new Set(tab.notes.map((n) => n.tick)).size).toBe(1);
  }
});

test("Direct joins a held string across an intervening attack but keeps re-plucks", () => {
  const note = (string: number, tie: string, chord = "") =>
    `<note>${chord}<pitch><step>E</step><octave>4</octave></pitch><duration>1</duration>
     ${tie}<notations><technical><string>${string}</string><fret>0</fret></technical></notations></note>`;
  const xml = `<score-partwise><identification><encoding><software>FreeTune Direct</software></encoding></identification>
    <part id="P1"><measure><attributes><divisions>4</divisions></attributes>
    ${note(1, '<tie type="start"/>')}${note(1, '<tie type="stop"/>')}
    ${note(2, "", "<chord/>")}${note(1, "")}</measure></part></score-partwise>`;
  const { tab } = importMusicXml(xml, "FreeTune.xml");
  expect(tab.notes.map((n) => [n.tick, n.duration, n.string])).toEqual([
    [0, 12, 5],
    [6, 6, 4],
    [12, 6, 5]
  ]);
});

test("snapshot import checks all roots and reads titles after a namespaced part", async () => {
  const score = `<m:score-partwise xmlns:m="urn:musicxml">
    <m:part><m:measure><m:note/><m:note/></m:measure></m:part>
    <m:work><m:work-title>A <![CDATA[&]]> B</m:work-title></m:work>
  </m:score-partwise>`;
  const xml = withTabSnapshot(score, guitar);
  await expect(importMusicXmlAsync(xml, "tab.xml")).resolves.toEqual({
    title: "A & B",
    tab: normalizeTablature(guitar)
  });
  const extra = withTabSnapshot(score + "<other/>", guitar);
  expect(() => importMusicXml(extra, "tab.xml")).toThrow("TabXmlInvalid");
});

test("edited scores and damaged snapshots fall back to the portable notes", () => {
  const xml = tablatureMusicXml(guitar, "Riff", true, true);
  const edited = xml.replace("<fret>3</fret>", "<fret>5</fret>");
  expect(importMusicXml(edited, "song.xml").tab.notes[0].fret).toBe(5);
  const damaged = xml.replace("FreeTune-tab-v1:", "FreeTune-tab-v1:bad:");
  expect(importMusicXml(damaged, "song.xml").tab).toEqual(
    importMusicXml(xml.split("<!--FreeTune")[0], "song.xml").tab
  );
});

test.each([false, true])(
  "portable TAB keeps both hands and articulation without a snapshot (GP6 %s)",
  (compatibility) => {
    const notes: Tablature["notes"] = [
      {
        tick: 0,
        duration: 24,
        string: 1,
        fret: 3,
        leftFinger: 2,
        rightFinger: "p",
        techniques: ["palmMute"]
      },
      {
        tick: 24,
        duration: 12,
        string: 4,
        fret: 2,
        rightFinger: "m",
        techniques: ["letRing"]
      }
    ];
    const xml = tablatureMusicXml(
      { ...guitar, notes },
      "Fingers",
      true,
      compatibility
    ).split("<!--FreeTune")[0];
    expect(xml).toContain("<pluck>p</pluck>");
    expect(xml).toContain("<other-technical>P.M.</other-technical>");
    expect(xml).toContain(
      compatibility
        ? "<other-technical>let ring</other-technical>"
        : '<tied type="let-ring"/>'
    );
    expect(importMusicXml(xml, "portable.xml").tab.notes).toMatchObject(notes);
  }
);

test("edited GP6 plucking and technique marks supersede the embedded copy", () => {
  const tab: Tablature = {
    ...guitar,
    notes: [{ ...guitar.notes[0], rightFinger: "i", techniques: ["letRing"] }]
  };
  const xml = tablatureMusicXml(tab, "Edited", true, true)
    .replace("<pluck>i</pluck>", "<pluck>a</pluck>")
    .replace(">let ring<", ">P.M.<");
  expect(importMusicXml(xml, "edited.xml").tab.notes[0]).toMatchObject({
    rightFinger: "a",
    techniques: ["palmMute"]
  });
});

test("portable technique marks stay local to each note and ignore unsupported plucks", () => {
  const xml = `<score-partwise><part id="P1"><measure number="1">
    <attributes><divisions>24</divisions></attributes>
    <note><duration>24</duration><notations><tied type="let-ring"/><technical>
      <string>2</string><fret>1</fret><pluck>c</pluck>
      <other-technical>let ring</other-technical>
    </technical></notations></note>
    <note><duration>24</duration><notations><technical>
      <string>3</string><fret>2</fret><pluck>pick</pluck>
      <other-technical>pick scrape</other-technical>
    </technical></notations></note>
  </measure></part></score-partwise>`;
  const [ring, picked] = importMusicXml(xml, "handwritten.xml").tab.notes;
  expect(ring.rightFinger).toBe("c");
  expect(ring.techniques).toEqual(["letRing"]);
  expect(picked).toEqual({ tick: 24, duration: 24, string: 3, fret: 2 });
});

test("opens exported TAB XML with its exact strings, frets, duration, capo, repeats and drum track", () => {
  const drums: Omit<Tablature, "tracks"> = {
    ...guitar,
    tuning: undefined,
    capo: undefined,
    repeats: undefined,
    instrument: "drums",
    trackName: "Rhythm",
    notes: [{ tick: 0, duration: 24, string: 2, fret: 0 }]
  };
  const { title, tab } = importMusicXml(
    tablatureMusicXml({ ...guitar, tracks: [drums] }, "Рифф & бас", true),
    "original.xml"
  );
  expect(title).toBe("Рифф & бас");
  expect(tab).toMatchObject({
    tempo: 112,
    capo: 2,
    tuning: guitar.tuning,
    repeats: guitar.repeats,
    barCount: 2
  });
  expect(tab.notes).toMatchObject(guitar.notes);
  expect(tab.tracks).toMatchObject([
    { instrument: "drums", trackName: "Rhythm", notes: drums.notes }
  ]);
});

test("assigns distinct strings to simultaneous pitches in standard MusicXML and respects guitar transposition", () => {
  const { tab } = importMusicXml(
    tablatureMusicXml(guitar, "Riff"),
    "riff.musicxml"
  );
  expect(
    tab.notes
      .filter(({ tick }) => tick === 0)
      .map(({ string, fret }) => TAB_TUNING[string] + fret)
      .sort((a, b) => a - b)
  ).toEqual([50, 63]);
  expect(tab.notes.at(-1)).toMatchObject({ tick: 96, duration: 18 });
  expect(
    tab.rests?.some(({ tick, duration }) => tick === 24 && duration === 72)
  ).toBe(true);
});

test.each([12, 24])(
  "prefers the TAB staff and preserves a pickup of %s ticks",
  (pickup) => {
    const { title, tab } = importMusicXml(
      `<score-partwise><part id="P1">
    <measure number="0" implicit="yes"><attributes><divisions>24</divisions>
      <time><beats>4</beats><beat-type>4</beat-type></time>
      <clef number="1"><sign>G</sign></clef><clef number="2"><sign>TAB</sign></clef>
    </attributes>
    <note><pitch><step>A</step><octave>2</octave></pitch><duration>${pickup}</duration><staff>1</staff></note>
    <backup><duration>${pickup}</duration></backup>
    <note><pitch><step>A</step><octave>2</octave></pitch><duration>${pickup}</duration><staff>2</staff>
      <notations><technical><string>6</string><fret>5</fret></technical></notations></note>
    </measure><measure number="1"><note><rest measure="yes"/><duration>96</duration><staff>2</staff></note></measure>
    </part></score-partwise>`,
      "pickup.xml"
    );
    expect(title).toBe("pickup");
    expect(tab.grid?.[0]).toMatchObject({ pickup: true, tick: 0 });
    expect(tab.notes).toEqual([
      { string: 0, fret: 5, tick: 24 - pickup, duration: pickup }
    ]);
    expect(tab.rests).toEqual([{ tick: 24, duration: 96 }]);
  }
);

test.each([false, true])(
  "a unison attack leaves the tied string in its voice (continuation first %s)",
  (first) => {
    const pitch = "<pitch><step>E</step><octave>4</octave></pitch>";
    const note = (voice: number, tie = "") =>
      `<note>${pitch}<duration>1</duration>${tie}<voice>${voice}</voice></note>`;
    const held = note(2, '<tie type="start"/>') + note(2, '<tie type="stop"/>');
    const attack = "<forward><duration>1</duration></forward>" + note(1);
    const xml = `<score-partwise><part id="P1"><measure number="1">
      ${first ? held : attack}<backup><duration>2</duration></backup>${first ? attack : held}
    </measure></part></score-partwise>`;
    const { tab } = importMusicXml(xml, "unison.xml");
    const [head, continuation] = tab.notes.filter((note) => note.voice === 2);
    expect(continuation.string).toBe(head.string);
    expect(tabNoteEnd(tab, head)).toBe(48);
    expect(tab.notes.find((note) => note.voice === 1)?.string).not.toBe(
      head.string
    );
  }
);

test("simultaneous tie stops follow the original voice even without repeated fingering", () => {
  const voice = (n: number, string: number, fret: number) => `
    <note><duration>1</duration><tie type="start"/><voice>${n}</voice>
      <notations><technical><string>${string}</string><fret>${fret}</fret></technical></notations>
    </note>
    <note><pitch><step>E</step><octave>4</octave></pitch><duration>1</duration>
      <tie type="stop"/><voice>${n}</voice></note>`;
  const xml = `<score-partwise><part id="P1"><measure number="1">
    ${voice(1, 2, 5)}<backup><duration>2</duration></backup>${voice(2, 1, 0)}
  </measure></part></score-partwise>`;
  const { tab } = importMusicXml(xml, "voices.xml");
  expect(tab.notes.filter((note) => note.tick === 24)).toMatchObject([
    { voice: 1, string: 4, fret: 5 },
    { voice: 2, string: 5, fret: 0 }
  ]);
  expect(tab.notes.slice(0, 2).map((note) => tabNoteEnd(tab, note))).toEqual([
    48, 48
  ]);
});

test.each([
  ["", 4, 5],
  ["<forward><duration>1</duration></forward>", 5, 0]
] as const)(
  "only a contiguous tie retains the original fret (gap %s)",
  (gap, string, fret) => {
    const xml = `<score-partwise><part id="P1"><measure number="1">
    <note><duration>1</duration><tie type="start"/>
      <notations><technical><string>2</string><fret>5</fret></technical></notations>
    </note>${gap}
    <note><pitch><step>E</step><octave>4</octave></pitch><duration>1</duration>
      <tie type="stop"/><voice>1</voice></note>
  </measure></part></score-partwise>`;
    const { tab } = importMusicXml(xml, "gap.xml");
    expect(tab.notes[1]).toMatchObject({ string, fret });
    expect(tabNoteEnd(tab, tab.notes[0])).toBe(gap ? 24 : 48);
  }
);

test("GP6 rewind counts simultaneous notes but voice two still starts at zero", () => {
  const note = (string: number, chord = "") =>
    `<note>${chord}<duration>4</duration><voice>1</voice><notations><technical><string>${string}</string><fret>3</fret></technical></notations></note>`;
  const xml = `<score-partwise><part id="P0"><measure number="1">
    <attributes><divisions>4</divisions></attributes>
    ${note(1)}${note(2, "<chord/>")}<note><rest/><duration>12</duration></note>
    <backup><duration>20</duration></backup>
    <note><rest/><duration>6</duration><voice>2</voice></note>
    ${note(5).replace("<voice>1", "<voice>2")}
  </measure></part></score-partwise>`;
  const read = (value: string) => importMusicXml(value, "gp.xml").tab;
  expect(read(xml)).toEqual(read(xml.replace(">20<", ">16<")));
  expect(read(xml).notes).toContainEqual(
    expect.objectContaining({ voice: 2, tick: 36, string: 1, fret: 3 })
  );
  expect(() => read(xml.replace(">20<", ">21<"))).toThrow("TabXmlInvalid");
});

test.each([false, true])(
  "one marked tie stop and its plain TAB duplicate share a string (stop first %s)",
  (stopFirst) => {
    const note = (ties: string, chord = false, fret = 2, duration = 1, voice = 1) =>
      `<note>${chord ? "<chord/>" : ""}<duration>${duration}</duration><voice>${voice}</voice>${ties}<notations><technical><string>3</string><fret>${fret}</fret></technical></notations></note>`;
    const start = '<tie type="start"/>';
    const stop = '<tie type="stop"/>';
    const read = (group: string) => importMusicXml(
      `<score-partwise><part id="P1"><measure>${note(start)}${group}${note(stop)}</measure></part></score-partwise>`,
      "band.xml"
    ).tab;
    const group = note(stopFirst ? stop + start : "") + note(stopFirst ? "" : stop + start, true);
    expect(read(group).notes.map(n => [n.tick, n.string, !!n.tie])).toEqual([
      [0, 3, true], [24, 3, true], [48, 3, false]
    ]);
    for (const conflict of [note("", true, 4), note("", true, 2, 2), note("", true, 2, 1, 2)])
      expect(() => read(note(stop) + conflict)).toThrow("TabXmlInvalid");
    expect(() => read(note("") + note("", true))).toThrow("TabXmlInvalid");
  }
);

test.each([true, false])(
  "GP6 duplicate tie stops preserve the chain (continuation first: %s)",
  (first) => {
    const note = (ties: string, chord = "") =>
      `<note>${chord}<duration>1</duration>${ties}<notations><technical><string>5</string><fret>3</fret></technical></notations></note>`;
    const start = '<tie type="start"/>';
    const stop = '<tie type="stop"/>';
    const xml = `<score-partwise><part id="P0"><measure number="1">
    ${note(start)}${note(first ? stop + start : stop)}
    ${note(first ? stop : stop + start, "<chord/>")}${note(stop)}
  </measure></part></score-partwise>`;
    const { tab } = importMusicXml(xml, "gp.xml");
    expect(tab.notes.map((n) => [n.tick, !!n.tie])).toEqual([
      [0, true],
      [24, true],
      [48, false]
    ]);
    expect(() =>
      importMusicXml(
        xml.replace(/<chord\/>.*?<fret>3/, (s) =>
          s.replace("<fret>3", "<fret>4")
        ),
        "gp.xml"
      )
    ).toThrow("TabXmlInvalid");
  }
);

function tempoScore(first: string, second: string, timewise = false) {
  const note = "<note><pitch><step>E</step><octave>3</octave></pitch><duration>4</duration></note>";
  const bars = [first, second].map((mark, i) => {
    const data = mark + note;
    return `<measure number="${i + 1}">${timewise ? `<part id="P">${data}</part>` : data}</measure>`;
  }).join("");
  const xml = timewise
    ? `<score-timewise>${bars}</score-timewise>`
    : `<score-partwise><part id="P">${bars}</part></score-partwise>`;
  return importMusicXml(xml, "tempo.xml").tab;
}

test.each([false, true])("standalone sound tempo changes (timewise %s)", timewise => {
  const tab = tempoScore('<sound tempo="120"/>', '<sound tempo="60"/>', timewise);
  expect(tab.tempo).toBe(120);
  expect(tab.grid?.map(bar => bar.beats)).toEqual([[0, 0.5, 1, 1.5, 2], [2, 3, 4, 5, 6]]);
  expect(tab.notes.map(note => note.tick)).toEqual([0, 96]);
});

test.each([false, true])("metronome and chord survive either direction-type order (timewise %s)", timewise => {
  const chord = "<direction-type><words>Am</words></direction-type>";
  const tempo = "<direction-type><metronome><beat-unit>quarter</beat-unit><per-minute>112</per-minute></metronome></direction-type>";
  const tab = tempoScore(
    `<direction>${chord}${tempo}</direction>`,
    `<direction>${tempo}${chord}</direction>`,
    timewise
  );
  expect({ tempo: tab.tempo, chords: tab.chords }).toEqual({
    tempo: 112,
    chords: [{ tick: 0, name: "Am" }, { tick: 96, name: "Am" }]
  });
  expect(tab.grid).toBeUndefined();
});

test("a text instruction leaves the chord and explicit playback tempo intact", () => {
  const direction = `<direction>
    <direction-type><words>Moderato</words></direction-type>
    <direction-type><metronome><beat-unit>quarter</beat-unit><per-minute>112</per-minute></metronome></direction-type>
    <direction-type><words>Dm</words></direction-type>
    <offset>1</offset><sound tempo="108"/>
  </direction>`;
  const tab = tempoScore(direction, "");
  expect(tab.tempo).toBe(108);
  expect(tab.chords).toEqual([{ tick: 24, name: "Dm" }]);
});

function metronomeMark(unit: string, dots: number, bpm: number) {
  return `<direction><direction-type><metronome><beat-unit>${unit}</beat-unit>${"<beat-unit-dot/>".repeat(dots)}<per-minute>${bpm}</per-minute></metronome></direction-type></direction>`;
}

test.each([
  ["quarter", 0, 120, 120],
  ["eighth", 1, 160, 120],
  ["quarter", 2, 60, 105],
  ["half", 3, 40, 150],
  ["32nd", 0, 320, 40],
  ["64th", 1, 640, 60],
  ["breve", 0, 15, 120],
  ["unknown", 0, 120, TAB_DEFAULT_TEMPO]
] as const)("metronome %s with %i dots at %i yields %i quarter notes per minute", (unit, dots, bpm, expected) => {
  const tab = tempoScore(metronomeMark(unit, dots, bpm), "");
  expect(tab.tempo).toBe(expected);
  expect(tab.grid).toBeUndefined();
});

test("a change of metronome unit preserves score positions and adjusts playback seconds", () => {
  const tab = tempoScore(metronomeMark("quarter", 0, 120), metronomeMark("eighth", 2, 80), true);
  expect(tab.notes.map(note => note.tick)).toEqual([0, 96]);
  expect(tab.grid?.[0].beats.at(-1)).toBe(2);
  expect(tab.grid?.[1].beats.at(-1)).toBeCloseTo(2 + 240 / 70);
});

test("repeating a constant tempo preserves cut time without requiring a timing grid", () => {
  const cut = "<attributes><time><beats>2</beats><beat-type>2</beat-type></time></attributes>";
  const mark = '<sound tempo="112.5"/>';
  const tab = tempoScore(cut + mark, mark);
  expect(tab).toMatchObject({ beatsPerBar: 2, beatUnit: 2, tempo: 112.5 });
  expect(tab.grid).toBeUndefined();
});

test("the first tempo change in a later bar does not retime the opening", () => {
  const tab = tempoScore("", '<direction><direction-type><words>Allegro</words></direction-type><sound tempo="120"/></direction>');
  expect(tab.tempo).toBe(TAB_DEFAULT_TEMPO);
  expect(tab.grid?.[0].beats.at(-1)).toBe(240 / TAB_DEFAULT_TEMPO);
  expect(tab.grid?.[1].beats.at(-1)).toBe(240 / TAB_DEFAULT_TEMPO + 2);
});

test.each([
  ['<offset sound="yes">1</offset>', '<offset>2</offset>', 5],
  ['<offset sound="yes">1</offset>', "", 5.5],
  ["<offset>1</offset>", "", 6]
])("sound timing respects %s and %s independently of chord position", (offset, audio, end) => {
  const tab = tempoScore('<sound tempo="120"/>',
    `<direction><direction-type><words>Am</words></direction-type>${offset}<sound tempo="60">${audio}</sound></direction>`);
  expect(tab.chords).toEqual([{ tick: 120, name: "Am" }]);
  expect(tab.grid?.[1].beats.at(-1)).toBe(end);
});

test.each([false, true])("portable XML keeps a mid-bar tempo change after a tempo edit (GP6 %s)", compatibility => {
  const source = tempoScore('<sound tempo="120"/>', '<sound tempo="60"><offset>2</offset></sound>');
  const tab = { ...source, tempo: 90, tracks: [source] };
  const xml = tablatureMusicXml(tab, "Tempo", true, compatibility).split("<!--FreeTune")[0];
  const imported = importMusicXml(xml, "portable.xml").tab;
  const score = importer.ScoreLoader.loadScoreFromBytes(Buffer.from(xml), new Settings());
  expect(score.masterBars[1].tempoAutomations).toMatchObject([
    { value: 45, ratioPosition: 0.5 }
  ]);
  expect(imported.tempo).toBe(90);
  expect(imported.tracks).toHaveLength(1);
  for (const tick of [0, 96, 144, 168, 192]) {
    expect(performedTick(imported, tick) / imported.tempo).toBeCloseTo(
      performedTick(tab, tick) / tab.tempo, 7
    );
  }
});

test("portable XML respects eighth-note beats and ignores the recording's start offset", () => {
  const tab: Tablature = {
    version: 3, tempo: 120, beatsPerBar: 6, beatUnit: 8,
    grid: [{ tick: 0, numerator: 6, denominator: 8, beats: [5, 5.25, 5.5, 5.75, 6.25, 6.75, 7.25] }],
    notes: [{ tick: 0, string: 2, fret: 3, duration: 12 }]
  };
  const xml = tablatureMusicXml(tab, "Compound", true);
  expect(importMusicXml(xml, "compound.xml").tab.grid?.[0].beats).toEqual(
    [0, 0.25, 0.5, 0.75, 1.25, 1.75, 2.25]
  );
});

test("one opening tempo and a return to the score tempo after the measured bars", () => {
  const tab: Tablature = {
    ...guitar,
    tempo: 120,
    grid: [{ tick: 0, numerator: 4, denominator: 4, beats: [0, 1, 2, 3, 4] }]
  };
  const xml = tablatureMusicXml(tab, "Intro", true);
  expect(xml.match(/<sound tempo="[^"]+"/g)).toEqual([
    '<sound tempo="60"', '<sound tempo="120"'
  ]);
  const restored = importMusicXml(xml, "intro.xml").tab;
  expect(restored.grid?.[1].beats).toEqual([4, 4.5, 5, 5.5, 6]);
});

test("rejects XML that is not a score", () => {
  expect(() => importMusicXml("<settings/>", "settings.xml")).toThrow(
    "TabXmlInvalid"
  );
});
