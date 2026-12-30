import {
  acousticBank,
  acousticEngine,
  recordedChordFrets
} from "../src/components/acoustic-player";
import { normalizeSongPreferences } from "../src/components/preferences";
import { rhythms } from "../src/screens/song/rhythms";

const tuning = [40, 45, 50, 55, 59, 64];
test("bundled audio and artwork remain within the mobile resource budgets", () => {
  const { readdirSync, statSync } = require("node:fs");
  const { join } = require("node:path");
  const size = (path: string): number =>
    statSync(path).isDirectory()
      ? readdirSync(path).reduce(
          (total: number, name: string) => total + size(join(path, name)),
          0
        )
      : statSync(path).size;
  expect(
    size("assets/guitar-recordings") +
      size("assets/guitar-bank.json") +
      size("assets/guitar-samples")
  ).toBeLessThan(28_000_000);
  expect(size("assets/images") + size("android/app/src/main/res")).toBeLessThan(
    8_000_000
  );
});
const notesFor = (chord: string) =>
  recordedChordFrets[chord].flatMap((fret, string) =>
    fret === null
      ? []
      : [{ string, frequency: 440 * 2 ** ((tuning[string] + fret - 69) / 12) }]
  );

test("fingering preparation decodes only the first downstroke for matching voicings", async () => {
  const notes = notesFor("Am");
  const bank = await acousticBank(notes, [notes], true);
  expect(bank.recordings[0].down).toHaveLength(1);
  expect(bank.recordings[0].up).toHaveLength(0);
});

test.each(Object.keys(recordedChordFrets))(
  "%s has three distinct genuine strokes in both directions",
  async (chord) => {
    const notes = notesFor(chord),
      bank = await acousticBank(notes);
    expect(bank.recordings).toHaveLength(1);
    for (const direction of ["down", "up"] as const) {
      const samples = bank.recordings[0][direction];
      expect(samples).toHaveLength(3);
      expect(new Set(samples.map((sample) => sample.audio)).size).toBe(3);
      expect(samples.every((sample) => sample.level > 0)).toBe(true);
    }
    const other = notes.map((note) => ({
      ...note,
      frequency: note.frequency * 2
    }));
    expect((await acousticBank(other)).recordings).toHaveLength(0);
  }
);

test("recorded strokes rotate, keep original speed and schedule without new decodes", async () => {
  const sources: any[] = [];
  let decoded = 0;
  const parameter = () => ({
    value: 0,
    setValueAtTime: jest.fn(),
    linearRampToValueAtTime: jest.fn(),
    exponentialRampToValueAtTime: jest.fn(),
    cancelAndHoldAtTime: jest.fn()
  });
  const connection = () => ({ connect() {}, disconnect() {} });
  const audio = {
    currentTime: 0,
    destination: {},
    decodeAudioData: async (bytes: ArrayBuffer) => {
      if (bytes.byteLength === 46) throw new Error("Unsupported short impulse");
      return { duration: 8.4, id: decoded++ };
    },
    createGain: () => ({ ...connection(), gain: parameter() }),
    createConvolver: () => ({ ...connection(), buffer: null }),
    createDynamicsCompressor: () => ({
      ...connection(),
      ...Object.fromEntries(
        ["threshold", "knee", "ratio", "attack", "release"].map((key) => [
          key,
          parameter()
        ])
      )
    }),
    createBufferSource: () => {
      const source = {
        ...connection(),
        playbackRate: { value: 1 },
        buffer: null,
        start: jest.fn(),
        stop: jest.fn()
      };
      sources.push(source);
      return source;
    }
  };
  const create = new Function("atob", `return (${acousticEngine})`)(
    (value: string) =>
      require("node:buffer").Buffer.from(value, "base64").toString("binary")
  );
  const engine = create(audio),
    notes = notesFor("Am"),
    bank = await acousticBank(notes);
  await engine.loadBank({ ...bank, samples: [] });
  expect(decoded).toBe(6);
  for (let i = 0; i < 4; i++)
    engine.stroke(notes, "D", i, 0, false, "D-------");
  engine.stroke(notes, "U", 4, 0, false, "U-------");
  expect(sources[0].buffer).not.toBe(sources[1].buffer);
  expect(sources[3].buffer).toBe(sources[0].buffer);
  expect(sources[4].buffer).not.toBe(sources[0].buffer);
  expect(sources.every((source) => source.playbackRate.value === 1)).toBe(true);
  expect(sources.map((source) => source.start.mock.calls[0][0])).toEqual([
    0, 1, 2, 3, 4
  ]);
  expect(decoded).toBe(6);
  expect(sources.every((source) => !source.stop.mock.calls.length)).toBe(true);
  engine.stroke(notes, "X", 5, 0, false, "X-------");
  expect(sources.at(-1).start).toHaveBeenCalledWith(5);
  expect(sources.at(-1).stop).toHaveBeenCalledWith(5.14);
  expect(sources[0].stop).toHaveBeenCalledWith(5.22);
});

test.each(["replace", "cancel"])("large banks bound pending decodes and stop dispatching stale strokes on %s", async action => {
  const node = () => ({
    connect() {}, gain: {}, threshold: {}, knee: {}, ratio: {}, attack: {}, release: {}
  });
  const pending: (() => void)[] = [];
  const decodeAudioData = jest.fn(() => new Promise<void>(resolve => pending.push(resolve)));
  const engine = new Function("atob", `return (${acousticEngine})`)(() => "a")({
    createGain: node, createDynamicsCompressor: node, decodeAudioData
  });
  const recordings = Array.from({length: 24}, (_, i) => ({
    key: String(i), down: [{audio: "YQ==", level: .1}], up: []
  }));
  const previous = engine.loadBank({samples: [], recordings});
  const started = pending.length;
  expect(started).toBeGreaterThan(0);
  expect(started).toBeLessThanOrEqual(4);
  if (action === "replace") await engine.loadBank({samples: [], recordings: []});
  else engine.cancelLoad();
  pending.splice(0).forEach(finish => finish());
  await previous;
  expect(decodeAudioData).toHaveBeenCalledTimes(started);
});

test("large bank reloads reuse all active recordings and release retired ones", async () => {
  const node = () => ({
    connect() {}, gain: {}, threshold: {}, knee: {}, ratio: {}, attack: {}, release: {}
  });
  const decodeAudioData = jest.fn(async () => ({ duration: 1 }));
  const engine = new Function("atob", `return (${acousticEngine})`)(() => "a")({
    createGain: node, createDynamicsCompressor: node, decodeAudioData
  });
  const recordings = Array.from({length: 24}, (_, i) => ({
    key: String(i), down: Array(3).fill({audio: "YQ==", level: .1}), up: []
  }));
  await engine.loadBank({samples: [], recordings});
  expect(decodeAudioData).toHaveBeenCalledTimes(72);
  await engine.loadBank({samples: [], recordings: [...recordings].reverse()});
  expect(decodeAudioData).toHaveBeenCalledTimes(72);
  await engine.loadBank({samples: [], recordings: recordings.slice(1)});
  await engine.loadBank({samples: [], recordings});
  expect(decodeAudioData).toHaveBeenCalledTimes(75);
});

test("switching picking and strums only decodes missing string layers", async () => {
  const node = () => ({
    connect() {}, gain: {}, threshold: {}, knee: {}, ratio: {}, attack: {}, release: {}
  });
  const decodeAudioData = jest.fn(async () => ({ duration: 1 }));
  const engine = new Function("atob", `return (${acousticEngine})`)(atob)({
    createGain: node, createDynamicsCompressor: node, decodeAudioData
  });
  const sample = { string: 3, midi: 55, soft: "YQ==", medium: "Yg==" };
  await engine.loadBank({ samples: [{ ...sample, medium: undefined }] });
  await engine.loadBank({ samples: [sample] });
  await engine.loadBank({ samples: [{ ...sample, soft: undefined }] });
  expect(decodeAudioData).toHaveBeenCalledTimes(2);
});

test("repeated strokes reuse gain curves without mixing bass and treble or changing a fade", async () => {
  const events: number[][] = [];
  const stamp = (value: number, time: number) => events.push([value, time]);
  const node = () => ({
    connect() {}, start() {}, stop() {}, playbackRate: {},
    gain: { setValueAtTime: stamp, linearRampToValueAtTime: stamp, cancelAndHoldAtTime() {} },
    threshold: {}, knee: {}, ratio: {}, attack: {}, release: {}
  });
  const math = Object.create(Math);
  math.exp = jest.fn(Math.exp);
  const engine = new Function("Math", "atob", `return (${acousticEngine})`)(math, () => "a")({
    currentTime: 0, createGain: node, createConvolver: node, createBufferSource: node,
    createDynamicsCompressor: node, decodeAudioData: async () => ({ duration: 4 })
  });
  const notes = notesFor("Am").slice(0, 2);
  await engine.loadBank({
    samples: notes.map(({ string }) => ({
      string, midi: 69, soft: "YQ==", medium: "YQ=="
    }))
  });
  const unison = notes.map(({ string }) => ({ string, frequency: 440 }));
  const play = () => {
    events.length = 0;
    engine.stroke(unison, "D", 0, 0, false, "DD");
    engine.stroke(unison, "D", 0.4, 1, false, "DD");
    engine.stop();
    return events.slice();
  };
  const first = play();
  expect(first[64][0] / first[0][0]).toBeLessThan(first[193][0] / first[129][0]);
  const cold = math.exp.mock.calls.length;
  math.exp.mockClear();
  expect(play()).toEqual(first);
  expect(math.exp.mock.calls.length).toBeLessThan(cold / 2);
});

test("WebView codecs preserve sample bytes and stereo previews across base64 boundaries", async () => {
  const { Buffer } = require("node:buffer");
  const channel = Float32Array.from({ length: 12345 }, (_, i) => (i % 7) / 7);
  const gain = { setValueAtTime() {}, linearRampToValueAtTime() {} };
  const node = () => ({
    connect() {}, start() {}, gain, playbackRate: {},
    threshold: {}, knee: {}, ratio: {}, attack: {}, release: {}
  });
  const input = Uint8Array.from({ length: 257 }, (_, i) => i);
  const encoded = Buffer.from(input).toString("base64");
  const frames: number[] = [];
  const convolver = jest.fn(node);
  const audio = {
    sampleRate: 48000,
    createGain: node, createConvolver: convolver, createBufferSource: node,
    createDynamicsCompressor: node,
    decodeAudioData: async (data: ArrayBuffer) => {
      expect(new Uint8Array(data)).toEqual(input);
      return { duration: 1 };
    },
    startRendering: async () => ({
      length: channel.length, getChannelData: () => channel
    })
  };
  class LegacyBytes extends Uint8Array {}
  Object.defineProperty(LegacyBytes, "fromBase64", { value: undefined });
  Object.defineProperty(LegacyBytes.prototype, "toBase64", { value: undefined });
  class ModernBytes extends Uint8Array {
    static fromBase64(text: string) {
      return new ModernBytes(Buffer.from(text, "base64"));
    }
    toBase64() { return Buffer.from(this).toString("base64"); }
  }
  const preview = async (modern: boolean, previewOnly = false, wetGain = 0, recorded = false) => {
    const create = new Function(
      "Uint8Array", "OfflineAudioContext", "atob", "btoa",
      `return (${acousticEngine})`
    )(
      modern ? ModernBytes : LegacyBytes,
      function (_channels: number, length: number) { frames.push(length); return audio; },
      modern ? undefined : (s: string) => Buffer.from(s, "base64").toString("binary"),
      modern ? undefined : (s: string) => Buffer.from(s, "binary").toString("base64")
    );
    const engine = create(audio);
    await engine.loadBank({
      wetGain, impulse: encoded,
      recordings: recorded ? [{key: "0:40", down: [{audio: encoded, level: .1}], up: []}] : [],
      samples: recorded ? [] : [{ midi: 40, string: 0, soft: previewOnly ? undefined : encoded, medium: encoded }]
    });
    return engine.renderPreview([{ string: 0, frequency: 82.4 }]);
  };
  const wav = await preview(false);
  expect(wav === (await preview(true))).toBe(true);
  expect(wav === (await preview(true, true))).toBe(true);
  expect(frames[0] / audio.sampleRate).toBeCloseTo(1.1, 2);
  expect(convolver).not.toHaveBeenCalled();
  await preview(true, true, 0.25);
  expect(convolver).toHaveBeenCalledTimes(2);
  expect(frames[3] - frames[0]).toBe(1.7 * audio.sampleRate);
  expect(wav === (await preview(true, true, 0, true))).toBe(true);
  expect(frames[4] / audio.sampleRate).toBeCloseTo(1.1, 4);
  expect(Buffer.from(wav, "base64").length).toBe(44 + (channel.length - 288) * 4);
});

test("rhythm timing survives preference normalization and legacy songs use eighth notes", () => {
  expect(normalizeSongPreferences({}).strumDivision).toBe(2);
  expect(rhythms[0].id).toBe("six");
  for (const rhythm of rhythms) {
    const saved = normalizeSongPreferences({
      strum: rhythm.pattern,
      strumMeter: rhythm.meter,
      strumDivision: rhythm.division,
      strumPreset: rhythm.id
    });
    expect(saved.strum).toBe(rhythm.pattern);
    expect(saved.strumDivision).toBe(rhythm.division);
    expect(rhythm.pattern.length % (rhythm.meter * rhythm.division)).toBe(0);
  }
  expect(
    rhythms.find((rhythm) => rhythm.id === "nine")!.pattern.replace(/-/g, "")
  ).toBe("DUDUUUDUD");
  expect(
    [...rhythms.find((rhythm) => rhythm.id === "nine")!.pattern].flatMap(
      (hit, slot) => (hit === "-" ? [] : [slot])
    )
  ).toEqual([0, 3, 4, 7, 9, 11, 12, 13, 14]);
  for (const strum of ["D-DU-UD-D-DU--D-", "D-U-D--U-U-U-DUD"])
    expect(normalizeSongPreferences({ strumPreset: "nine", strum }).strum).toBe(
      "D--UD--U-U-UDUD-"
    );
  expect(
    normalizeSongPreferences({ strumPreset: "", strum: "D-DU-UD-D-DU--D-" })
      .strum
  ).toBe("D-DU-UD-D-DU--D-");
});

test.each([
  { chord: "D/A", frets: [10, 0, 0, 7, 7, 10], bass: 45 },
  { chord: "C/G", frets: [null, null, 10, 0, 8, 0], bass: 55 },
  { chord: "A", frets: [9, 0, 7, 9, 10, 0], bass: 45 }
])(
  "bass stroke uses lowest pitch for available $chord voicing",
  ({ chord, frets, bass }) => {
    expect(
      require("../src/screens/song/chords").chordShapes(chord)
    ).toContainEqual(frets);
    const sources: {
      buffer: { midi: number } | null;
      playbackRate: { value: number };
      start: () => void;
      stop: () => void;
      connect: () => void;
      disconnect: () => void;
    }[] = [];
    const parameter = () => ({
      value: 0,
      setValueAtTime() {},
      linearRampToValueAtTime() {},
      exponentialRampToValueAtTime() {},
      cancelAndHoldAtTime() {}
    });
    const connect = () => ({ connect() {}, disconnect() {} });
    const audio = {
      currentTime: 0,
      destination: {},
      createGain: () => ({ ...connect(), gain: parameter() }),
      createConvolver: () => ({ ...connect(), buffer: null }),
      createDynamicsCompressor: () => ({
        ...connect(),
        ...Object.fromEntries(
          ["threshold", "knee", "ratio", "attack", "release"].map((key) => [
            key,
            parameter()
          ])
        )
      }),
      createBufferSource: () => {
        const source = {
          ...connect(),
          buffer: null,
          playbackRate: { value: 1 },
          start() {},
          stop() {}
        };
        sources.push(source);
        return source;
      }
    };
    const buffers = tuning.map((midi, string) => ({
      midi,
      string,
      soft: { midi, duration: 2 },
      medium: { midi, duration: 2 }
    }));
    const engine = new Function(`return (${acousticEngine})`)()(audio, {
      buffers
    });
    const notes = frets.flatMap((fret, string) =>
      fret === null
        ? []
        : [
            {
              string,
              frequency: 440 * 2 ** ((tuning[string] + fret - 69) / 12)
            }
          ]
    );
    const order = notes.map((note) => note.string);
    engine.stroke(notes, "B", 0, 0, false, "B-D-B-D-");
    expect(sources).toHaveLength(1);
    expect(
      sources[0].buffer!.midi + 12 * Math.log2(sources[0].playbackRate.value)
    ).toBeCloseTo(bass, 6);
    engine.stroke(notes, "D", 1, 0, false, "D-------");
    expect(sources.slice(1).map((source) => source.buffer!.midi)).toEqual(
      order.map((string) => tuning[string])
    );
    const upStart = sources.length;
    engine.stroke(notes, "U", 2, 0, false, "U-------");
    expect(sources.slice(upStart).map((source) => source.buffer!.midi)).toEqual(
      [...order]
        .reverse()
        .slice(0, 3)
        .map((string) => tuning[string])
    );
    expect(notes.map((note) => note.string)).toEqual(order);
  }
);
