import {
  emptyTablature,
  normalizeTablature,
  type Tablature
} from "../src/components/tablature";
import {
  scorePlaybackTab,
  tablatureHasEvents,
  tablatureNoteCount,
  tablatureTrack
} from "../src/components/tablature-tracks";
import { tablatureMusicXml } from "../src/components/tablature-score";

const manyPartScore = (): Tablature => {
  const score = { ...emptyTablature(120), version: 3 as const, barCount: 4 };
  return {
    ...score,
    // An empty primary track is legal when other detected instruments play.
    tracks: Array.from({ length: 8 }, (_, index) => ({
      ...score,
      notes: [
        { string: 0, fret: index, tick: index * 12, duration: 12 }
      ]
    }))
  };
};

test("retains more than four independent guitar parts and their note slots", () => {
  const original = manyPartScore();
  const result = normalizeTablature(original);
  expect(result?.tracks).toHaveLength(8);
  expect(result?.notes).toEqual([]);
  expect(tablatureHasEvents(result)).toBe(true);
  expect(tablatureNoteCount(result)).toBe(8);
  const playback = scorePlaybackTab(result!);
  expect(playback.notes).toHaveLength(8);
  expect(playback.notes.map((note) => note.string)).toEqual([
    7, 13, 19, 25, 31, 37, 43, 49
  ]);
  expect(tablatureTrack(result!, 8).notes[0].fret).toBe(7);
});

test("multitrack MusicXML and persisted JSON preserve every part", () => {
  const original = normalizeTablature(manyPartScore())!;
  const restored = normalizeTablature(JSON.parse(JSON.stringify(original)))!;
  expect(restored.tracks).toHaveLength(8);
  const musicxml = tablatureMusicXml(restored, "Multitrack");
  expect(musicxml.match(/<score-part id="P\d+">/g)).toHaveLength(9);
  expect(musicxml).toContain('<part id="P9">');
});

test("legacy one-track scores remain unchanged", () => {
  const legacy = emptyTablature();
  legacy.notes = [{ string: 0, fret: 0, tick: 0, duration: 24 }];
  expect(normalizeTablature(legacy)?.notes).toHaveLength(1);
  expect(scorePlaybackTab(legacy)).toBe(legacy);
});


test("Mute and Solo preserve tracks and selectively route playback", () => {
  const base = manyPartScore();
  const muted = normalizeTablature({
    ...base,
    tracks: base.tracks!.map((track, i) => ({
      ...track,
      muted: i === 0
    }))
  })!;
  expect(scorePlaybackTab(muted).notes).toHaveLength(7);
  const mixed = normalizeTablature({
    ...muted,
    tracks: muted.tracks!.map((track, i) => ({
      ...track,
      solo: i === 4
    }))
  })!;
  expect(scorePlaybackTab(mixed).notes.map((note) => note.string)).toEqual([31]);
  expect(mixed.tracks).toHaveLength(8);
  expect(JSON.parse(JSON.stringify(mixed)).tracks[4].solo).toBe(true);
});

test("part names are portable in MusicXML without changing recorded pitches", () => {
  const original = manyPartScore();
  const renamed = normalizeTablature({
    ...original,
    tracks: original.tracks!.map((track, i) => ({
      ...track,
      ...(i === 2 ? { trackName: "Guitar & Lead" } : {})
    }))
  })!;
  expect(renamed.tracks![2].trackName).toBe("Guitar & Lead");
  expect(tablatureMusicXml(renamed, "Song")).toContain(
    "<part-name>Guitar &amp; Lead</part-name>"
  );
});
