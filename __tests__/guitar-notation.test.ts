import { normalizeTablature, tabNoteEnd } from "../src/components/tablature";
import { audioTime } from "../src/components/score-grid";
import { tablatureMusicXml } from "../src/components/tablature-score";
import { localSongFragment } from "../src/components/local-song-fragment";

const ringing = {
  version: 3,
  tempo: 120,
  beatsPerBar: 4,
  grid: [{ numerator: 4, denominator: 4, beats: [0, 0.5, 1, 1.5, 2] }],
  notes: [
    {
      string: 0,
      fret: 0,
      tick: 0,
      duration: 6,
      ringTicks: 20.25,
      techniques: ["letRing"]
    },
    { string: 3, fret: 2, tick: 6, duration: 6, techniques: ["palmMute"] },
    { string: 1, fret: 0, tick: 36, duration: 6 },
    { string: 0, fret: 3, tick: 48, duration: 12 }
  ]
};

test("measured resonance ends before a distant reattack and survives serialization", () => {
  const tab = normalizeTablature(ringing)!;
  const restored = normalizeTablature(JSON.parse(JSON.stringify(tab)))!;
  expect(restored).toEqual(tab);
  const note = restored.notes[0];
  expect(note.duration).toBe(6);
  expect(tabNoteEnd(restored, note)).toBe(20.25);
  note.ringTicks = 70;
  expect(tabNoteEnd(restored, note)).toBe(48);
  restored.rests = [{ tick: 12, duration: 18 }];
  expect(tabNoteEnd(restored, note)).toBe(12);
});

test("an excerpt ending within a beat rebases the measured sustain on its shortened clock", () => {
  const tab = normalizeTablature(ringing)!;
  const cut = localSongFragment(
    { artist: "", title: "", duration: 2, segments: [], tablature: tab },
    { start: 0, end: 0.46 }
  ).tablature!;
  expect(audioTime(cut, tabNoteEnd(cut, cut.notes[0]))).toBeCloseTo(
    20.25 / 48,
    4
  );
});

test.each([false, true])(
  "MusicXML emits a let-ring indication without creating a new attack, asTab=%s",
  (asTab) => {
    const xml = tablatureMusicXml(
      normalizeTablature(ringing)!,
      "Sustain",
      asTab
    );
    expect(xml).toContain('<tied type="let-ring"/>');
    expect(xml).toContain("<other-technical>P.M.</other-technical>");
    expect(xml).toContain("<type>16th</type>");
    expect(xml).not.toContain('<tie type="start"/>');
    expect(xml.match(/<pitch>/g)).toHaveLength(4);
  }
);
