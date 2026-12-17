import { importMusicXml } from "../src/components/tablature-musicxml-import";
import { tablatureMusicXml } from "../src/components/tablature-score";
import {
  normalizeTablature,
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

test("edited scores and damaged snapshots fall back to the portable notes", () => {
  const xml = tablatureMusicXml(guitar, "Riff", true, true);
  const edited = xml.replace("<fret>3</fret>", "<fret>5</fret>");
  expect(importMusicXml(edited, "song.xml").tab.notes[0].fret).toBe(5);
  const damaged = xml.replace("FreeTune-tab-v1:", "FreeTune-tab-v1:bad:");
  expect(importMusicXml(damaged, "song.xml").tab).toEqual(
    importMusicXml(xml.split("<!--FreeTune")[0], "song.xml").tab
  );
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

test("rejects XML that is not a score", () => {
  expect(() => importMusicXml("<settings/>", "settings.xml")).toThrow(
    "TabXmlInvalid"
  );
});
