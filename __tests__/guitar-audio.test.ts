import { yamahaHitWave } from "../src/components/yamaha-groove";
import { toByteArray } from "base64-js";
import { audioAssetBase64 } from "../src/components/audio-asset-codec";
import { expiredBrush, sustainWave } from "../src/components/guitar-sustain";
import { prepareGuitar, preparedGuitarWave, prepareLiveBrush, warmGuitar, releaseGuitarPreviews, liveBrushKey } from "../src/components/guitar-audio";
import { playGuitar, guitarNoteKey, tabNoteExpression } from "../src/components/guitar-audio";
import { TAB_TECHNIQUES, TabNote } from "../src/components/tablature";

test("extra guitar slots use their own tuning and the physical string of the sample", () => {
  const tuning = [38, 45, 50, 55, 59, 64];
  const merged = [40, 45, 50, 55, 59, 64, 0, ...tuning];
  for (let string = 0; string < 6; string++) {
    const note: TabNote = {
      tick: 0, string, duration: 24, fret: 5, velocity: 87,
      techniques: ["vibrato", "letRing", "slide"]
    };
    Object.freeze(note.techniques);
    const slot = { ...note, string: string + 7 };
    expect(guitarNoteKey(slot, 90, merged, 72, string)).toBe(
      guitarNoteKey(note, 90, tuning, 72)
    );
  }
});

test("the FLAC cutoff agrees with the PCM splice at the last playable millisecond", () => {
  for (const source of [
    require("../assets/guitar-live-strokes/C.json").down,
    require("../assets/guitar-live-strokes/Am.json").up,
    require("../assets/guitar-live-strokes/G.json").down
  ]) {
    const wave = audioAssetBase64(source);
    const header = new DataView(toByteArray(wave.slice(0, 60)).buffer);
    const end = Math.round(header.getUint32(40, true) * 500 / header.getUint32(24, true)) - 40;
    for (const age of [0, end - 2, end - 1, end, end + 1, end + 2])
      expect(expiredBrush(source, age)).toBe(sustainWave(wave, age) === undefined);
  }
});

test("revoicing keeps the elapsed time and ends with the original PCM samples", () => {
  for (const source of [
    audioAssetBase64(require("../assets/guitar-live-strokes/C.json").up),
    prepareGuitar([48], 440, 1)
  ]) {
    const bytes = toByteArray(source);
    const rate = new DataView(bytes.buffer).getUint32(24, true);
    const remaining = toByteArray(sustainWave(source, 735)!);
    const view = new DataView(remaining.buffer);
    expect(view.getUint32(4, true)).toBe(remaining.length - 8);
    expect(view.getUint32(40, true)).toBe(remaining.length - 44);
    expect(view.getInt16(44, true)).toBe(0);
    expect((bytes.length - remaining.length) / (2 * rate)).toBeCloseTo(0.735, 3);
    expect(remaining.slice(-128)).toEqual(bytes.slice(-128));
    expect(sustainWave(source, 4000)).toBeUndefined();
  }
});

const renderedNote = (patch: Partial<TabNote>) => {
  const note: TabNote = { string: 1, fret: 0, tick: 0, duration: 24, ...patch };
  const bytes = toByteArray(prepareGuitar([45 + note.fret], 440, 1, tabNoteExpression(note, 80)));
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return Array.from({ length: (bytes.length - 44) / 2 }, (_, index) => view.getInt16(44 + index * 2, true) / 32768);
};
const energy = (pcm: number[], from = 0.05, to = 0.5) => {
  const segment = pcm.slice(Math.round(from * 22050), Math.round(to * 22050));
  return Math.sqrt(segment.reduce((sum, value) => sum + value * value, 0) / segment.length);
};

test.each([55, 97])("ordinary plucks at velocity %i share identical PCM across short durations", velocity => {
  const short: TabNote = { string: 1, fret: 3, tick: 0, duration: 6, velocity };
  const long = { ...short, duration: 48 };
  const wave = (note: TabNote) => prepareGuitar([48], 440, 1, tabNoteExpression(note, 80));
  expect(wave(short) === wave(long)).toBe(true);
  expect(guitarNoteKey(short, 80)).toBe(guitarNoteKey(long, 80));
  expect(guitarNoteKey(short, 80)).not.toBe(guitarNoteKey({ ...short, duration: 120 }, 80));
  for (const effect of [{ accent: "staccato" }, { fade: "out" }, { techniques: ["bend"] }] as Partial<TabNote>[]) {
    const a = { ...short, ...effect }, b = { ...long, ...effect };
    expect(guitarNoteKey(a, 80)).not.toBe(guitarNoteKey(b, 80));
    expect(wave(a) === wave(b)).toBe(false);
  }
});

test("let ring reuses the same pluck across written durations without losing its tail", () => {
  const plain: TabNote = { string: 1, fret: 0, tick: 0, duration: 6 };
  const ringing: TabNote = { ...plain, techniques: ["letRing"] };
  expect(guitarNoteKey(ringing, 67)).toBe(guitarNoteKey(plain, 67));
  expect(guitarNoteKey({ ...ringing, duration: 12 }, 90)).toBe(guitarNoteKey(plain, 67));
  expect(energy(renderedNote(ringing), 0.4, 0.6)).toBeGreaterThan(0.001);
  expect(tabNoteExpression({ ...ringing, duration: 96 }, 60)?.seconds).toBe(4);
  expect(tabNoteExpression({ ...ringing, techniques: ["letRing", "vibrato"] }, 67)?.techniques).toContain("vibrato");
});

test("a plain chord matches all six voices of the neutral expression mixer", () => {
  const notes = [40, 45, 50, 55, 59, 64];
  const neutral = tabNoteExpression(
    { string: 0, fret: 0, tick: 0, duration: 120, velocity: 64 },
    60
  );
  expect(neutral).toBeDefined();
  const plain = new DataView(toByteArray(prepareGuitar(notes)).buffer);
  const reference = new DataView(
    toByteArray(prepareGuitar(notes, 440, undefined, neutral)).buffer
  );
  expect(plain.byteLength).toBe(reference.byteLength);
  let peak = 0;
  let error = 0;
  for (let i = 44; i < plain.byteLength; i += 2) {
    const sample = plain.getInt16(i, true);
    peak = Math.max(peak, Math.abs(sample));
    error = Math.max(error, Math.abs(sample - reference.getInt16(i, true)));
  }
  expect(peak).toBeGreaterThan(0);
  // Accumulating phase instead of multiplying the frame index can round
  // either side of an integer PCM boundary.
  expect(error).toBeLessThanOrEqual(1);
});

test("native brushes share uploaded prefixes and recover from native cache eviction", async () => {
  const pitches = [null, 48, 52, 55, 60, 64];
  const down = await prepareLiveBrush(pitches, "down");
  const up = await prepareLiveBrush(pitches, "up");
  releaseGuitarPreviews();
  const previous = performanceAudio.mixBrush;
  const mix = jest.fn().mockResolvedValueOnce(down).mockResolvedValueOnce(undefined);
  performanceAudio.mixBrush = mix;
  try {
    expect((await prepareLiveBrush(pitches, "down")) === down).toBe(true);
    expect((await prepareLiveBrush(pitches, "down")) === down).toBe(true);
    expect(mix).toHaveBeenCalledTimes(1);
    const first = mix.mock.calls[0][0];
    expect(first.voices.map(([index]: number[]) => index)).toEqual([1, 2, 3, 4, 5]);
    expect(first.sources.every(({ parts }: { parts: string[] }) => parts.length > 0)).toBe(true);
    expect((await prepareLiveBrush(pitches, "up")) === up).toBe(true);
    const next = mix.mock.calls[1][0];
    expect(next.voices.map(([index]: number[]) => index)).toEqual([5, 4, 3, 2, 1]);
    expect(next.sources.every(({ parts }: { parts: string[] }) => !parts.length)).toBe(true);
    await prepareLiveBrush([null, 49, 52, 55, 60, 64], "up");
    expect(mix.mock.calls[2][0].sources.every(({ start }: { start: number }) => !start)).toBe(true);
  } finally {
    performanceAudio.mixBrush = previous;
    releaseGuitarPreviews();
  }
});

test("native chord rendering leaves expressive plucks in JS and ignores cancelled results", async () => {
  const notes = [45, 52, 57, 60, 64];
  const chord = prepareGuitar(notes);
  const pitches = [null, ...notes];
  const brush = await prepareLiveBrush(pitches, "down");
  releaseGuitarPreviews();
  const previous = performanceAudio.mixBrush;
  const controller = new AbortController();
  const mix = jest.fn().mockResolvedValueOnce(chord).mockImplementationOnce(async () => {
    controller.abort();
    return brush;
  });
  performanceAudio.mixBrush = mix;
  try {
    await warmGuitar(notes, 440, controller.signal);
    expect(preparedGuitarWave("440:" + notes.join(",")) === chord).toBe(true);
    expect(mix.mock.calls[0][0].texture).toBe("");
    const effect = tabNoteExpression({ string: 0, fret: 3, tick: 0, duration: 48, techniques: ["slide"] }, 80);
    await warmGuitar(notes, 440, controller.signal, undefined, effect);
    expect(mix).toHaveBeenCalledTimes(1);
    await expect(prepareLiveBrush(pitches, "down", controller.signal)).rejects.toMatchObject({ name: "AbortError" });
    expect(preparedGuitarWave(liveBrushKey(pitches, "down"))).toBeUndefined();
  } finally {
    performanceAudio.mixBrush = previous;
    releaseGuitarPreviews();
  }
});

test("a mixed stroke has a strong front, a ringing tail and separate up/down attacks", async () => {
  const pitches = [42, 49, 52, 58, 61, 66];
  const pcm = async (direction: "down" | "up") => {
    const bytes = toByteArray(await prepareLiveBrush(pitches, direction));
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    return Array.from({ length: (bytes.length - 44) / 2 }, (_, i) =>
      view.getInt16(44 + i * 2, true) / 32768
    );
  };
  const [down, up] = await Promise.all([pcm("down"), pcm("up")]);
  for (const stroke of [down, up]) {
    expect(energy(stroke, 0, 0.075)).toBeGreaterThan(0.04);
    expect(energy(stroke, 0.35, 0.6)).toBeGreaterThan(0.015);
    expect(stroke.reduce((peak, value) => Math.max(peak, Math.abs(value)), 0))
      .toBeLessThanOrEqual(0.88);
  }
  expect(down.slice(0, 2200)).not.toEqual(up.slice(0, 2200));
});

test.each([40, 45, 50, 55, 59, 64])(
  "tuner reference %i matches the audible level of the same played string",
  (midi) => {
    const pcm = (wave: string) => {
      const bytes = toByteArray(wave);
      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      return Array.from({ length: (bytes.length - 44) / 2 }, (_, i) =>
        view.getInt16(44 + i * 2, true) / 32768
      );
    };
    const string = [40, 45, 50, 55, 59, 64].indexOf(midi);
    const reference = energy(pcm(prepareGuitar([midi])));
    // Both native string players reserve headroom for six simultaneous voices.
    const played = energy(pcm(prepareGuitar([midi], 440, string))) * 0.22;
    expect(20 * Math.log10(reference / played)).toBeGreaterThan(-0.1);
    expect(20 * Math.log10(reference / played)).toBeLessThan(0.1);
  }
);

test("note dynamics and palm muting change the audible signal without changing its rate", () => {
  const soft = renderedNote({ velocity: 16 });
  const loud = renderedNote({ velocity: 104 });
  const plain = renderedNote({});
  const muted = renderedNote({ techniques: ["palmMute"] });
  expect(loud.length).toBe(soft.length);
  expect(energy(loud)).toBeGreaterThan(energy(soft) * 1.8);
  expect(energy(muted, 0.3, 0.6)).toBeLessThan(energy(plain, 0.3, 0.6) * 0.2);
});

test("all expression combinations keep native sample keys bounded and reusable", () => {
  const note: TabNote = { string: 5, fret: 24, tick: 0, duration: 96, velocity: 127,
    techniques: Object.keys(TAB_TECHNIQUES) as NonNullable<TabNote["techniques"]>,
    bend: 3, bendRelease: true, sourceFret: 0, accent: "strong", fade: "diminuendo", pick: "downBrush" };
  expect(guitarNoteKey(note, 40).length).toBeLessThan(256);
  expect(guitarNoteKey(note, 40)).toBe(guitarNoteKey({ ...note, techniques: [...note.techniques!].reverse() }, 40));
  expect(guitarNoteKey({ string: 0, fret: 0, tick: 0 }, 80)).toBe("440:40:string0");
});

test("tremolo retriggers the recorded attack instead of only changing sustain volume", () => {
  const pcm = renderedNote({ techniques: ["tremolo"] });
  const period = Math.round(22050 * 60 / 80 / 8);
  expect(pcm.slice(period * 2 + 300, period * 2 + 900)).toEqual(pcm.slice(period * 3 + 300, period * 3 + 900));
  expect(energy(pcm, period * 2 / 22050, (period * 3) / 22050)).toBeGreaterThan(0.0001);
});

test.each(Object.keys(TAB_TECHNIQUES).filter((key) => key !== "letRing"))("%s produces a finite, non-silent audition", (technique) => {
  const pcm = renderedNote({ fret: 5, techniques: [technique as NonNullable<TabNote["techniques"]>[number]] });
  expect(pcm.every(Number.isFinite)).toBe(true);
  expect(energy(pcm)).toBeGreaterThan(0.00001);
});
import { performanceAudio } from "../src/components/performance-audio";
import { chordShapes, guitarMidi } from "../src/screens/song/chords";

test("background reference preparation yields, can be cancelled and keeps identical PCM", async () => {
  jest.useFakeTimers();
  const controller = new AbortController();
  jest.mocked(performanceAudio.prepareGuitar).mockClear();
  const cancelled = warmGuitar([43], 437, controller.signal);
  expect(jest.mocked(performanceAudio.prepareGuitar).mock.calls.length).toBe(0);
  controller.abort();
  await jest.runAllTimersAsync();
  await cancelled;
  expect(jest.mocked(performanceAudio.prepareGuitar).mock.calls.length).toBe(0);
  const pending = warmGuitar([43], 437, new AbortController().signal);
  await jest.runAllTimersAsync();
  await pending;
  const wave = jest
    .mocked(performanceAudio.prepareGuitar)
    .mock.calls.at(-1)![1];
  expect(prepareGuitar([43], 437)).toBe(wave);
  jest.useRealTimers();
});

test("a JS-cached string is prepared again before native playback after cache eviction", () => {
  prepareGuitar([40]);
  jest.mocked(performanceAudio.prepareGuitar).mockClear();
  playGuitar([40]);
  expect(performanceAudio.prepareGuitar).toHaveBeenCalledWith(
    "440:40",
    expect.any(String)
  );
  expect(performanceAudio.guitar).toHaveBeenCalledWith(
    expect.any(String),
    "440:40"
  );
});

test("returning to the tuner does not resend cached waves until actual playback", async () => {
  prepareGuitar([40]);
  jest.mocked(performanceAudio.prepareGuitar).mockClear();
  await warmGuitar([40], 440, new AbortController().signal);
  expect(jest.mocked(performanceAudio.prepareGuitar).mock.calls.length).toBe(0);
  playGuitar([40]);
  expect(performanceAudio.prepareGuitar).toHaveBeenCalledTimes(1);
});

test("open strings have a direct PCM prefix and a compressed sustain", () => {
  const refs = require("../assets/guitar-samples/references.json");
  for (const [i, ref] of refs.entries()) {
    const blocks: string[] = require(`../assets/guitar-samples/${i}.json`);
    const firstPacked = blocks.findIndex(block => block.startsWith("z:"));
    expect(firstPacked).toBeGreaterThan(0);
    const frames = blocks.slice(0, firstPacked).reduce(
      (sum, block) => sum + toByteArray(block).length / 2, 0
    );
    expect(frames).toBeGreaterThanOrEqual(22050 * (3 + 0.085));
    expect(frames).toBeLessThan(ref.frames);
  }
});

test("unaligned PCM blocks preserve the attack and sustain as the string cache grows", () => {
  const expected = [40, 59].map(midi => prepareGuitar([midi], 440, 0));
  jest.isolateModules(() => {
    const codec = require("../src/components/audio-asset-codec");
    const decode = codec.decodeAudioAsset;
    const spy = jest.spyOn(codec, "decodeAudioAsset").mockImplementation((block) => {
      const pcm: Uint8Array = decode(block);
      const packet = new Uint8Array(pcm.length + 2);
      packet.set(pcm, 1);
      return packet.subarray(1, 1 + pcm.length);
    });
    try {
      const guitar = require("../src/components/guitar-audio");
      expect(guitar.prepareGuitar([40], 440, 0) === expected[0]).toBe(true);
      const prefix = spy.mock.calls.length;
      expect(prefix).toBeGreaterThan(0);
      expect(guitar.prepareGuitar([59], 440, 0) === expected[1]).toBe(true);
      expect(spy.mock.calls.length).toBeGreaterThan(prefix);
    } finally {
      spy.mockRestore();
    }
  });
});

test("a cold pluck loads only its recorded string and the source frames it can play", () => {
  jest.isolateModules(() => {
    const bass = jest.fn(() => jest.requireActual("../assets/guitar-samples/0.json"));
    const treble = jest.fn(() => jest.requireActual("../assets/guitar-samples/5.json"));
    jest.doMock("../assets/guitar-samples/0.json", bass);
    jest.doMock("../assets/guitar-samples/5.json", treble);
    const decode = jest.spyOn(require("../src/components/audio-asset-codec"), "decodeAudioAsset");
    try {
      const guitar = require("../src/components/guitar-audio");
      expect(bass).not.toHaveBeenCalled();
      guitar.prepareGuitar([40]);
      expect(bass).toHaveBeenCalledTimes(1);
      expect(treble).not.toHaveBeenCalled();
      expect(decode.mock.calls.length).toBeGreaterThan(0);
      expect(decode.mock.calls.length).toBeLessThan(bass.mock.results[0].value.length);
      guitar.prepareGuitar([64], 440, 0);
      expect(decode.mock.calls).toHaveLength(bass.mock.results[0].value.length);
    } finally {
      decode.mockRestore();
      jest.dontMock("../assets/guitar-samples/0.json");
      jest.dontMock("../assets/guitar-samples/5.json");
    }
  });
});

test.each(["F", "Am", "Cmaj7", "D/F#"])(
  "%s fingerings produce distinct audio without clipped PCM",
  (chord) => {
    const waves = chordShapes(chord)
      .slice(0, 4)
      .map((frets) => {
        const notes = frets.flatMap((fret, string) =>
          fret === null ? [] : [guitarMidi[string] + fret]
        );
        const wave = prepareGuitar(notes);
        const bytes = toByteArray(wave);
        const view = new DataView(
          bytes.buffer,
          bytes.byteOffset,
          bytes.byteLength
        );
        let peak = 0,
          energy = 0;
        for (let i = 44; i < bytes.length; i += 2) {
          const value = view.getInt16(i, true) / 32768;
          peak = Math.max(peak, Math.abs(value));
          energy += value * value;
        }
        expect(peak).toBeLessThan(0.9);
        expect(Math.sqrt(energy / ((bytes.length - 44) / 2))).toBeGreaterThan(
          0.005
        );
        expect(prepareGuitar(notes)).toBe(wave);
        return wave;
      });
    expect(new Set(waves).size).toBe(waves.length);
  }
);

function pitchWindow(
  wave: string,
  frequency: number,
  start: number,
  end: number
) {
  const bytes = toByteArray(wave),
    view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength),
    rate = view.getUint32(24, true);
  const samples = Array.from(
    { length: Math.floor((end - start) * rate) },
    (_, i) =>
      view.getInt16(44 + 2 * (Math.floor(start * rate) + i), true) / 32768
  );
  const min = Math.floor(rate / frequency / 1.04),
    max = Math.ceil(rate / frequency / 0.96);
  const scores = Array.from({ length: max + 2 }, (_, lag) => {
    if (lag < min - 1) return 0;
    let sum = 0,
      a = 0,
      b = 0;
    for (let i = 0; i < samples.length - lag; i++) {
      sum += samples[i] * samples[i + lag];
      a += samples[i] ** 2;
      b += samples[i + lag] ** 2;
    }
    return sum / Math.sqrt(a * b);
  });
  let peak = min;
  for (let lag = min; lag <= max; lag++)
    if (scores[lag] > scores[peak]) peak = lag;
  const delta =
    (0.5 * (scores[peak - 1] - scores[peak + 1])) /
    (scores[peak - 1] - 2 * scores[peak] + scores[peak + 1]);
  return rate / (peak + delta);
}

test.each(
  [432, 440, 442].flatMap((reference) =>
    [40, 45, 50, 55, 59, 64].map((midi) => [reference, midi])
  )
)(
  "reference %s Hz MIDI %s holds its pitch through attack and sustain",
  (reference, midi) => {
    const wave = prepareGuitar([midi], reference);
    const target = reference * 2 ** ((midi - 69) / 12);
    const windows = [
      [0.1, 0.5],
      [0.7, 1.1],
      [1, 1.4],
      [1.3, 1.7]
    ];
    const cents = windows.map(
      ([start, end]) =>
        1200 * Math.log2(pitchWindow(wave, target, start, end) / target)
    );
    for (const value of cents) expect(Math.abs(value)).toBeLessThanOrEqual(5);
  }
);

test.each([[32000, 46], [44100, 47], [48000, 48], [96000, 49]])(
  "device rate %s preserves note pitch and duration",
  (rate, midi) => {
    const previous = performanceAudio.sampleRate;
    performanceAudio.sampleRate = rate;
    try {
      const wave = prepareGuitar([midi], 437, 1);
      const bytes = toByteArray(wave);
      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      expect(view.getUint32(24, true)).toBe(rate);
      expect((bytes.length - 44) / 2 / rate).toBe(3);
      const target = 437 * 2 ** ((midi - 69) / 12);
      for (const [start, end] of [[0.1, 0.5], [0.7, 1.1]]) {
        expect(Math.abs(1200 * Math.log2(pitchWindow(wave, target, start, end) / target))).toBeLessThanOrEqual(5);
      }
    } finally {
      performanceAudio.sampleRate = previous;
    }
  }
);

describe("responsive cold guitar preparation", () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.mocked(performanceAudio.prepareGuitar).mockClear();
    jest.mocked(performanceAudio.guitar).mockClear();
  });
  afterEach(() => {
    jest.restoreAllMocks();
    jest.useRealTimers();
  });

  test("a cold preview yields before decoding and cancellation prevents delayed audio", async () => {
    const controller = new AbortController();
    const pending = playGuitar([41], 439, controller.signal);
    expect(performanceAudio.prepareGuitar).not.toHaveBeenCalled();
    expect(performanceAudio.guitar).not.toHaveBeenCalled();
    controller.abort();
    await jest.runAllTimersAsync();
    await pending;
    expect(performanceAudio.prepareGuitar).not.toHaveBeenCalled();
    expect(performanceAudio.guitar).not.toHaveBeenCalled();

    const retry = playGuitar([41], 439);
    expect(performanceAudio.guitar).not.toHaveBeenCalled();
    await jest.runAllTimersAsync();
    await retry;
    expect(performanceAudio.prepareGuitar).toHaveBeenCalledTimes(1);
    expect(performanceAudio.guitar).toHaveBeenCalledWith(
      jest.mocked(performanceAudio.prepareGuitar).mock.calls[0][1],
      "439:41"
    );
  });

  test("concurrent warmers share synthesis while retaining independent cancellation", async () => {
    const first = new AbortController();
    const second = new AbortController();
    const a = warmGuitar([46], 433, first.signal, 1);
    const b = warmGuitar([46], 433, second.signal, 1);
    first.abort();
    await jest.runAllTimersAsync();
    expect(await a).toBeUndefined();
    await b;
    expect(performanceAudio.prepareGuitar).toHaveBeenCalledTimes(1);
    expect(performanceAudio.prepareGuitar).toHaveBeenCalledWith(
      "433:46:string1",
      expect.any(String)
    );
  });

  test("unfinished decoding yields again when the work budget is consumed", async () => {
    const turn = jest.spyOn(require("../src/components/cooperative-work"), "backgroundTurn")
      .mockResolvedValueOnce(undefined);
    let clock = 0;
    jest.spyOn(
      (globalThis as typeof globalThis & { performance: { now: () => number } }).performance,
      "now"
    ).mockImplementation(() => (clock += 5));
    const controller = new AbortController();
    const pending = warmGuitar([47], 436, controller.signal, 2);
    await Promise.resolve();
    expect(turn).toHaveBeenCalledTimes(2);
    expect(performanceAudio.prepareGuitar).not.toHaveBeenCalled();
    controller.abort();
    await jest.runAllTimersAsync();
    await pending;
    expect(performanceAudio.prepareGuitar).not.toHaveBeenCalled();
  });

  test("a touch promotes its queued reference without a second synthesis", async () => {
    const scheduler = require("scheduler");
    const cancel = jest.spyOn(scheduler, "unstable_cancelCallback");
    const background = new AbortController();
    const warm = warmGuitar([49], 432.5, background.signal);
    const play = playGuitar([49], 432.5);
    expect(cancel).toHaveBeenCalledTimes(1);
    background.abort();
    await jest.runAllTimersAsync();
    await Promise.all([warm, play]);
    expect(performanceAudio.prepareGuitar).toHaveBeenCalledTimes(1);
    expect(performanceAudio.guitar).toHaveBeenCalledTimes(1);
  });
});

describe("awaited native guitar preparation", () => {
  beforeEach(() => {
    performanceAudio.preparedFingeringSupported = true;
    jest.mocked(performanceAudio.prepareFingering).mockReset();
    jest.mocked(performanceAudio.prepareGuitar).mockClear();
    jest.mocked(performanceAudio.guitar).mockClear();
  });
  afterEach(() => {
    performanceAudio.preparedFingeringSupported = false;
    jest.mocked(performanceAudio.prepareFingering).mockResolvedValue(true);
    jest.useRealTimers();
  });

  test("cached taps probe the native key without re-sending PCM or decoding on the main queue", async () => {
    prepareGuitar([40]);
    jest.mocked(performanceAudio.prepareGuitar).mockClear();
    jest.mocked(performanceAudio.prepareFingering).mockResolvedValue(true);
    await playGuitar([40]);
    expect(performanceAudio.prepareFingering).toHaveBeenCalledTimes(1);
    expect(performanceAudio.prepareFingering).toHaveBeenCalledWith("440:40", "");
    expect(performanceAudio.prepareGuitar).not.toHaveBeenCalled();
    expect(performanceAudio.guitar).toHaveBeenCalledWith(
      expect.any(String),
      "440:40"
    );
  });

  test("a native-only touch reuses a resident string without producing an exported WAV", async () => {
    const key = "440:68:string5";
    jest.mocked(performanceAudio.prepareFingering).mockResolvedValue(true);
    const pending = warmGuitar([68], 440, new AbortController().signal, 5, undefined, true, true);
    expect(performanceAudio.prepareFingering).toHaveBeenCalledWith(key, "");
    await pending;
    expect(preparedGuitarWave(key)).toBeUndefined();
    expect(performanceAudio.prepareFingering).toHaveBeenCalledTimes(1);
    expect(performanceAudio.prepareGuitar).not.toHaveBeenCalled();
  });

  test("a recording joining a resident string probe still gets the lossless export", async () => {
    const key = "440:69:string5";
    let resolveProbe!: (ready: boolean) => void;
    jest.mocked(performanceAudio.prepareFingering)
      .mockImplementationOnce(() => new Promise((resolve) => { resolveProbe = resolve; }))
      .mockResolvedValue(true);
    const live = warmGuitar([69], 440, new AbortController().signal, 5, undefined, true, true);
    const take = warmGuitar([69], 440, new AbortController().signal, 5, undefined, true);
    resolveProbe(true);
    await Promise.all([live, take]);
    expect(preparedGuitarWave(key)).toMatch(/^UklGR/);
    expect(performanceAudio.prepareFingering).not.toHaveBeenCalledWith(key, expect.stringMatching(/^UklGR/));
  });

  test("a canceled tap never uploads a cached WAV after a late native miss", async () => {
    prepareGuitar([47]);
    const controller = new AbortController();
    jest.mocked(performanceAudio.prepareFingering).mockResolvedValue(false);
    const pending = playGuitar([47], 440, controller.signal);
    controller.abort();
    await pending;
    expect(performanceAudio.prepareFingering).toHaveBeenCalledTimes(1);
    expect(performanceAudio.guitar).not.toHaveBeenCalled();
  });

  test("an evicted native voice is restored before playback and cancelled restores stay silent", async () => {
    const wave = prepareGuitar([45]);
    jest.mocked(performanceAudio.prepareGuitar).mockClear();
    let finish!: (ready: boolean) => void;
    jest.mocked(performanceAudio.prepareFingering)
      .mockResolvedValueOnce(false)
      .mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    const controller = new AbortController();
    const pending = playGuitar([45], 440, controller.signal);
    await Promise.resolve();
    expect(performanceAudio.prepareFingering).toHaveBeenLastCalledWith("440:45", wave);
    expect(performanceAudio.guitar).not.toHaveBeenCalled();
    controller.abort();
    finish(true);
    await pending;
    expect(performanceAudio.guitar).not.toHaveBeenCalled();

    jest.mocked(performanceAudio.prepareFingering)
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(true);
    await playGuitar([45]);
    expect(performanceAudio.guitar).toHaveBeenCalledTimes(1);
    expect(performanceAudio.prepareGuitar).not.toHaveBeenCalled();
  });

  test("warmup waits for the native worker before reporting a string as ready", async () => {
    jest.useFakeTimers();
    let finish!: (ready: boolean) => void;
    jest.mocked(performanceAudio.prepareFingering)
      .mockResolvedValueOnce(false)
      .mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    let ready = false;
    const pending = warmGuitar([53], 444, new AbortController().signal, 3).then((wave) => {
      ready = true;
      return wave;
    });
    await jest.runAllTimersAsync();
    expect(ready).toBe(false);
    expect(performanceAudio.prepareGuitar).not.toHaveBeenCalled();
    finish(true);
    await pending;
    expect(ready).toBe(true);
  });

  test("cached strings prepare immediately without waiting for another frame", async () => {
    prepareGuitar([55], 440, 3);
    jest.useFakeTimers();
    jest.mocked(performanceAudio.prepareFingering).mockResolvedValue(true);
    const pending = warmGuitar([55], 440, new AbortController().signal, 3);
    expect(performanceAudio.prepareFingering).toHaveBeenCalledWith("440:55:string3", "");
    expect(jest.getTimerCount()).toBe(0);
    await pending;
  });

  test("a refused native preparation does not play a missing voice or reject a fire-and-forget preview", async () => {
    prepareGuitar([50]);
    jest.mocked(performanceAudio.prepareFingering).mockResolvedValue(false);
    await expect(playGuitar([50])).resolves.toBeUndefined();
    expect(performanceAudio.guitar).not.toHaveBeenCalled();
  });
});

test("a cold touch prepares before other strings and releases background work after abort", async () => {
  jest.useFakeTimers();
  const supported = performanceAudio.preparedFingeringSupported;
  performanceAudio.preparedFingeringSupported = true;
  let acknowledge!: (ready: boolean) => void;
  const prepared = jest.mocked(performanceAudio.prepareFingering);
  prepared.mockClear();
  prepared.mockImplementation(async (key, wave) => {
    if (!wave) return false;
    if (key === "441.5:66:string5") return new Promise((resolve) => { acknowledge = resolve });
    return true;
  });
  try {
    const background = new AbortController();
    const touch = new AbortController();
    // This test requires a cold cache, independent of prior auditions and LRU size.
    expect(preparedGuitarWave("441.5:48:string1")).toBeUndefined();
    expect(preparedGuitarWave("441.5:66:string5")).toBeUndefined();
    const queued = warmGuitar([48], 441.5, background.signal, 1);
    const urgent = warmGuitar([66], 441.5, touch.signal, 5, undefined, true);
    await jest.runAllTimersAsync();
    expect(prepared.mock.calls.map(([key]) => key)).toEqual(["441.5:66:string5", "441.5:66:string5"]);
    touch.abort();
    await jest.runAllTimersAsync();
    await queued;
    expect(prepared.mock.calls.at(-1)?.[0]).toBe("441.5:48:string1");
    acknowledge(true);
    await urgent;
  } finally {
    performanceAudio.preparedFingeringSupported = supported;
    prepared.mockReset().mockResolvedValue(true);
    jest.useRealTimers();
  }
});

test("mix levels scale actual PCM without changing sample duration or default cache", async () => {
  const peak = (wave: string) => {
    const bytes = toByteArray(wave);
    const pcm = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let max = 0;
    for (let offset = 44; offset < bytes.length; offset += 2)
      max = Math.max(max, Math.abs(pcm.getInt16(offset, true)));
    return max;
  };
  const original = prepareGuitar([48], 440, 1);
  await warmGuitar([48], 440, new AbortController().signal, 1, undefined, true, false, 50);
  for (const [full, half] of [
    [original, preparedGuitarWave("440:48:string1:v50")!],
    [yamahaHitWave("kick"), yamahaHitWave("kick", 50)]
  ]) {
    expect(half.length).toBe(full.length);
    expect(peak(full)).toBeGreaterThan(100);
    expect(Math.abs(peak(half) * 2 - peak(full))).toBeLessThanOrEqual(2);
  }
  expect(peak(yamahaHitWave("kick", 0))).toBe(0);
  expect(prepareGuitar([48], 440, 1)).toBe(original);
});
