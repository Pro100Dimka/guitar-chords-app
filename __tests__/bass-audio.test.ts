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

describe("native stereo bass preparation", () => {
  const original = performanceAudio.hasInstrumentFLAC;
  const prepare = jest.fn();
  beforeEach(() => {
    performanceAudio.hasInstrumentFLAC = true;
    performanceAudio.preparedFingeringSupported = true;
    performanceAudio.prepareFingering = prepare.mockReset();
  });
  afterEach(() => {
    performanceAudio.hasInstrumentFLAC = original;
    performanceAudio.preparedFingeringSupported = false;
  });

  test("one compressed write on a miss and only a probe on a hit", async () => {
    const note = { ...first, fret: 1, velocity: 100 };
    const key = bassNoteKey(note, 0, 28, 50);
    const asset = require("../assets/bass/finger-0.json")[0];
    const { signal } = new AbortController();
    prepare.mockResolvedValueOnce(false).mockResolvedValue(true);
    await prepareBassNote(note, 0, 28, 50, signal);
    await prepareBassNote(note, 0, 28, 50, signal);
    expect(prepare.mock.calls).toEqual([
      [key, "", signal],
      [key, "bass-flac:50854:0.625:" + asset.slice(2), signal],
      [key, "", signal]
    ]);
  });

  test("native refusal falls back to the same stereo wave as an older bridge", async () => {
    const note = { ...first, accent: "dead" } as const;
    prepare.mockImplementation(async (_, wave: string) => wave.startsWith("UklG"));
    await prepareBassNote(note, 0, 28, 45);
    expect(prepare.mock.calls[1][1]).toMatch(/^bass-flac:48000:0\.45:/);
    const fallback = prepare.mock.calls[2][1];
    performanceAudio.hasInstrumentFLAC = false;
    await prepareBassNote(note, 0, 28, 45);
    expect(prepare.mock.calls).toHaveLength(5);
    expect(prepare.mock.calls[4][1] === fallback).toBe(true);
  });

  test("cancelled native preparation never schedules fallback work", async () => {
    const controller = new AbortController();
    prepare.mockResolvedValueOnce(false).mockImplementationOnce(async () => {
      controller.abort();
      return false;
    });
    await prepareBassNote(first, 0, 28, 100, controller.signal);
    expect(prepare).toHaveBeenCalledTimes(2);
  });
});

test("concurrent bass voices share only the source PCM within one playback", async () => {
  const codec = require("../src/components/audio-asset-codec");
  const decode = jest.spyOn(codec, "decodeAudioAssetInChunks");
  const play = performanceAudio.prepareGuitar as jest.Mock;
  const { signal } = new AbortController();
  const next = { ...first, fret: 1 };
  play.mockClear();
  try {
    await Promise.all([
      prepareBassNote(first, 0, 28, 50, signal),
      prepareBassNote(next, 0, 28, 100, signal),
      prepareBassNote(next, 0, 28, 100, new AbortController().signal)
    ]);
    expect(decode).toHaveBeenCalledTimes(2);
    const full = play.mock.calls.filter(([key]) => key === bassNoteKey(next, 0, 28));
    expect(full).toHaveLength(2);
    expect(full[0][1] === full[1][1]).toBe(true);
    const half = play.mock.calls.find(([key]) => key === bassNoteKey(first, 0, 28, 50))!;
    const original = new DataView(toByteArray(full[0][1]).buffer);
    const quieter = new DataView(toByteArray(half[1]).buffer);
    expect(original.getUint32(24, true)).toBe(50854);
    expect(quieter.getUint32(24, true)).toBe(48000);
    for (let i = 44; i < original.byteLength; i += 2) {
      if (quieter.getInt16(i, true) !== Math.round(original.getInt16(i, true) / 2))
        throw new Error(`Bass gain mismatch at byte ${i}`);
    }
    await prepareBassNote(first, 0, 28, 50, signal);
    expect(decode).toHaveBeenCalledTimes(3);
  } finally {
    decode.mockRestore();
    play.mockClear();
  }
});

test("a cancelled bass preview stops between encoded blocks before a native write", async () => {
  const codec = require("../src/components/audio-asset-codec");
  const encode = codec.encodeAudioBase64;
  const controller = new AbortController();
  const play = performanceAudio.prepareGuitar as jest.Mock;
  play.mockClear();
  jest.useFakeTimers();
  const spy = jest.spyOn(codec, "encodeAudioBase64").mockImplementation((bytes) => {
    const block = encode(bytes);
    jest.setSystemTime(Date.now() + 5);
    controller.abort();
    return block;
  });
  try {
    await expect(prepareBassNote(first, 0, 28, 75, controller.signal))
      .rejects.toMatchObject({ name: "AbortError" });
    expect(spy).toHaveBeenCalledTimes(1);
    expect(play).not.toHaveBeenCalled();
  } finally {
    spy.mockRestore();
    jest.useRealTimers();
  }
});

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
