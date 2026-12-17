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

test("rejects XML that is not a score", () => {
  expect(() => importMusicXml("<settings/>", "settings.xml")).toThrow(
    "TabXmlInvalid"
  );
});
