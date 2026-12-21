import { toByteArray } from "base64-js";
import { bassNoteKey, prepareBassNote } from "../src/components/bass-audio";
import { performanceAudio } from "../src/components/performance-audio";
import {
  emptyTablature,
  normalizeTablature,
  tablatureText,
  type TabNote
} from "../src/components/tablature";
import { scorePlaybackTab } from "../src/components/tablature-tracks";

jest.mock("../src/components/performance-audio", () => ({
  performanceAudio: {
    prepareGuitar: jest.fn(),
    preparedFingeringSupported: false
  }
}));

const first = { tick: 0, fret: 0, string: 0, duration: 24 };
test("bass keeps four strings in saved tabs and reserves playback channels before another part", () => {
  const guitar = { ...emptyTablature(), notes: [{ ...first, string: 5 }] };
  const bass = normalizeTablature({
    ...emptyTablature(),
    instrument: "bass",
    notes: [first]
  })!;
  expect(bass.tuning).toEqual([28, 33, 38, 43]);
  expect(tablatureText(bass).match(/^[A-Ge]\|/gm)).toEqual([
    "G|",
    "D|",
    "A|",
    "E|"
  ]);
  const score = scorePlaybackTab({ ...bass, tracks: [bass, guitar] });
  expect(
    score.notes.map((note) => [note.string, score.tuning![note.string]])
  ).toEqual([
    [0, 28],
    [7, 28],
    [18, 64]
  ]);
});

test("the bass uses stereo samples, transposes intermediate frets and selects separate articulations", async () => {
  const play = performanceAudio.prepareGuitar as jest.Mock;
  const variants: TabNote[] = [
    first,
    { ...first, techniques: ["palmMute"] },
    { ...first, accent: "dead" },
    { ...first, fret: 1 }
  ];
  const keys = variants.map((n) => bassNoteKey(n, 0, 28));
  expect(new Set(keys).size).toBe(4);
  for (const [i, note] of variants.entries()) {
    await prepareBassNote(note, 0, 28);
    const [key, encoded] = play.mock.calls[i];
    expect(key).toBe(keys[i]);
    const bytes = toByteArray(encoded);
    const wav = new DataView(bytes.buffer, bytes.byteOffset);
    expect(wav.getUint16(22, true)).toBe(2);
    expect(wav.getUint32(24, true)).toBe(i === 3 ? 50854 : 48000);
    expect(wav.getUint32(40, true)).toBe(bytes.length - 44);
  }
});
