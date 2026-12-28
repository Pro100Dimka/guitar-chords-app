import { fromByteArray, toByteArray } from "base64-js";
import { deflateSync } from "fflate";
import { audioAssetBase64 } from "../src/components/audio-asset-codec";
import { FileSystem } from "react-native-file-access";
import { GuitarTake, saveGuitarTake } from "../src/components/guitar-take";
import { pcmWave } from "../src/components/pcm-wave";

jest.mock("react-native-file-access", () => ({
  Dirs: { DocumentDir: "/docs" },
  FileSystem: { exists: jest.fn(), writeFile: jest.fn(), mv: jest.fn(), unlink: jest.fn() }
}));

test.each([false, true])("concurrent WAV saves keep separate files (first write fails: %s)", async (fail) => {
  const folder = "/docs/performances";
  const prefix = folder + "/song-70-";
  const files = new Map([
    [prefix + "100.wav", "original"],
    [prefix + "101.wav.partial", "unfinished"]
  ]);
  const clock = jest.spyOn(Date, "now").mockReturnValue(100);
  const fs = jest.mocked(FileSystem);
  fs.exists.mockImplementation(async path => path === folder || files.has(path));
  fs.writeFile.mockImplementation(async (path, data) => {
    files.set(path, data);
    if (fail && data === "first") throw new Error("disk full");
  });
  fs.mv.mockImplementation(async (source, target) => {
    // iOS removes the target before it tries to move the source.
    files.delete(target);
    const data = files.get(source);
    if (!data) throw new Error("missing source");
    files.set(target, data);
    files.delete(source);
  });
  fs.unlink.mockImplementation(async path => { files.delete(path); });
  try {
    const results = await Promise.allSettled([
      saveGuitarTake(70, "first"),
      saveGuitarTake(70, "second")
    ]);
    expect(results.map(result => result.status)).toEqual([
      fail ? "rejected" : "fulfilled", "fulfilled"
    ]);
    expect(files.get(prefix + "100.wav")).toBe("original");
    expect(files.get(prefix + "101.wav.partial")).toBe("unfinished");
    if (fail) {
      expect(files.size).toBe(3);
      await saveGuitarTake(70, "retry");
    }
    expect(files.size).toBe(4);
    expect([files.get(prefix + "102.wav"), files.get(prefix + "103.wav")].sort())
      .toEqual([fail ? "retry" : "first", "second"]);
  } finally {
    clock.mockRestore();
  }
});

test("a first attack at the recording limit cannot create a silent two-minute WAV", async () => {
  const bytes = new Uint8Array(44 + 200 * 2);
  const view = new DataView(bytes.buffer);
  view.setUint32(24, 1000, true);
  view.setInt16(44, 12000, true);
  const wave = fromByteArray(bytes);
  const late = new GuitarTake(1000);
  late.pluck(2, wave, 121000);
  late.pluck(2, wave, 121050);
  expect(await late.render(121100)).toBeUndefined();
  const onTime = new GuitarTake(1000);
  onTime.pluck(2, wave, 120950);
  const output = toByteArray((await onTime.render(121100))!);
  const pcm = new DataView(output.buffer, output.byteOffset, output.byteLength);
  expect(pcm.getUint32(40, true)).toBe(240000);
  expect(pcm.getInt16(44 + 119950 * 2, true)).toBeGreaterThan(0);
});

test("short strokes yield between expensive decodes and share repeated sources", async () => {
  jest.useFakeTimers();
  const codec = require("../src/components/audio-asset-codec");
  const decode = codec.decodeAudioAsset;
  const scheduler = require("scheduler");
  const onInput = jest.fn();
  const queueInput = () =>
    scheduler.unstable_scheduleCallback(scheduler.unstable_UserBlockingPriority, () => {
      onInput(spy.mock.calls.length);
    });
  const spy = jest.spyOn(codec, "decodeAudioAsset").mockImplementation((wave) => {
    if (spy.mock.calls.length === 1) queueInput();
    jest.setSystemTime(Date.now() + 5);
    return decode(wave);
  });
  try {
    const bytes = new Uint8Array(244);
    const view = new DataView(bytes.buffer);
    view.setUint32(24, 1000, true);
    const take = new GuitarTake(0);
    for (const [index, value] of [500, 600, 500, 700].entries()) {
      view.setInt16(44, value, true);
      take.pluck(0, fromByteArray(bytes), index * 20);
    }
    const pending = take.render(200);
    expect(spy).not.toHaveBeenCalled();
    queueInput();
    await jest.runAllTimersAsync();
    expect(await pending).toBeDefined();
    expect(onInput.mock.calls).toEqual([[0], [1]]);
    expect(spy).toHaveBeenCalledTimes(3);
  } finally {
    spy.mockRestore();
    jest.useRealTimers();
  }
});

test("a note crosses the WAV block boundary after a silent recording gap", async () => {
  const bytes = new Uint8Array(44 + 200 * 2);
  const view = new DataView(bytes.buffer);
  view.setUint32(24, 1000, true);
  for (let i = 0; i < 200; i++) view.setInt16(44 + i * 2, 16384, true);
  const take = new GuitarTake(0);
  const boundary = 2 * 49152 - 22;
  take.pluck(1, fromByteArray(bytes), boundary - 2, 1);
  const output = toByteArray((await take.render(boundary + 300))!);
  const pcm = new DataView(output.buffer, output.byteOffset, output.byteLength);
  expect(pcm.getUint32(40, true)).toBe(2 * (boundary + 300));
  const sample = (i: number) => pcm.getInt16(44 + i * 2, true);
  expect(sample(boundary - 3)).toBe(0);
  expect(sample(boundary - 1)).toBe(16383);
  expect(sample(boundary)).toBe(16383);
  expect(sample(boundary + 198)).toBe(0);
});

test("virtual guitar recording mixes simultaneous strings and preserves their attack timing", async () => {
  const bytes = new Uint8Array(44 + 200 * 2);
  const view = new DataView(bytes.buffer);
  bytes.set([82, 73, 70, 70]);
  view.setUint32(24, 1000, true);
  for (let frame = 0; frame < 200; frame++)
    view.setInt16(44 + frame * 2, 10_000, true);
  const wave = fromByteArray(bytes);
  const take = new GuitarTake(1000);
  take.pluck(0, wave, 1020);
  take.pluck(1, wave, 1040);
  take.release(0, 1070);
  const result = toByteArray((await take.render(1200))!);
  const pcm = new DataView(result.buffer);
  const sample = (frame: number) => pcm.getInt16(44 + frame * 2, true);
  expect(pcm.getUint32(40, true)).toBe(400);
  expect(sample(19)).toBe(0);
  expect(sample(25)).toBeCloseTo(2199, 0);
  expect(sample(50)).toBeCloseTo(4399, 0);
  expect(sample(86)).toBe(sample(25));
  expect(sample(199)).toBe(0);
});

test("overlapping loud strokes preserve their relative peaks across the whole take", async () => {
  const bytes = new Uint8Array(44 + 200 * 2);
  const source = new DataView(bytes.buffer);
  source.setUint32(24, 1000, true);
  source.setInt16(44, 12000, true);
  source.setInt16(46, -16000, true);
  source.setInt16(44 + 100 * 2, 24000, true);
  source.setInt16(44 + 101 * 2, -32000, true);
  const wave = fromByteArray(bytes);
  const take = new GuitarTake(0);
  take.pluck(7, wave, 0, 0.9);
  take.pluck(8, wave, 100, 0.9);
  const result = toByteArray((await take.render(300))!);
  const pcm = new DataView(result.buffer, result.byteOffset, result.byteLength);
  const sample = (frame: number) => pcm.getInt16(44 + frame * 2, true);
  expect(sample(101)).toBeLessThan(-32000);
  expect(sample(100) / -sample(101)).toBeCloseTo(0.75, 4);
  expect(sample(0) / sample(100)).toBeCloseTo(1 / 3, 4);
  expect(sample(1) / sample(101)).toBeCloseTo(1 / 3, 4);
});

test("short repeated strokes share the longest audible prefix at mixed rates", async () => {
  const codec = require("../src/components/audio-asset-codec");
  const stroke = require("../assets/guitar-live-strokes/Am.json").down;
  const raw = audioAssetBase64(stroke);
  const bytes = new Uint8Array(244);
  new DataView(bytes.buffer).setUint32(24, 48000, true);
  const take = new GuitarTake(0);
  take.pluck(0, fromByteArray(bytes), 0);
  take.pluck(1, stroke, 3);
  take.pluck(1, stroke, 27);
  take.release(1, 147);
  const full = await take.render(300);
  const spy = jest.spyOn(codec, "decodeAudioAsset");
  try {
    const cached = await take.render(300, wave => wave === stroke ? raw : undefined);
    expect(cached === full).toBe(true);
    expect(spy).toHaveBeenCalledTimes(2);
    const prefix = spy.mock.calls[1][0] as string;
    expect(raw.startsWith(prefix)).toBe(true);
    expect(prefix.length).toBeLessThan(raw.length / 4);
  } finally {
    spy.mockRestore();
  }
});

test("short FLAC takes limit even the first stroke to the audible frames", async () => {
  const codec = require("../src/components/audio-asset-codec");
  const {down, up} = require("../assets/guitar-live-strokes/E.json");
  const render = (a: string, b: string) => {
    const take = new GuitarTake(0);
    take.pluck(0, a, 0);
    take.pluck(0, b, 90);
    return take.render(180);
  };
  const expected = await render(audioAssetBase64(down), audioAssetBase64(up));
  const spy = jest.spyOn(codec, "decodeAudioAsset");
  try {
    expect(await render(down, up) === expected).toBe(true);
    expect(spy.mock.calls.map(call => call[1])).toEqual([2339,1985]);
  } finally {
    spy.mockRestore();
  }
});

test.each([11025, 22050, 44100, 48000])(
  "native clips retain the longest use, interpolation and release at %i Hz",
  async sourceRate => {
    const makeWave = (frames: number, rate: number) => {
      const bytes = pcmWave(frames, rate);
      for (let i = 44; i < bytes.length; i++) bytes[i] = (i * 37) % 256;
      return fromByteArray(bytes);
    };
    const original = [makeWave(92, 22050), makeWave(sourceRate, sourceRate)];
    const record = (waves: string[]) => {
      const take = new GuitarTake(0);
      take.pluck(0, waves[0], 0);
      take.pluck(1, waves[1], 22);
      take.pluck(1, waves[1], 53);
      take.release(1, 247);
      take.pluck(1, waves[1], 290);
      return take;
    };
    const full = await record(original).render(391);
    const mix = jest.fn(async (plan: Record<string, unknown>) => {
      const waves = plan.waves as string[];
      expect(waves).toHaveLength(2);
      expect(waves[0]).toBe(original[0]);
      expect(waves[1].length).toBeLessThan(original[1].length / 4);
      const bytes = toByteArray(waves[1]);
      const header = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
      expect(header.getUint32(4, true)).toBe(bytes.length - 8);
      expect(header.getUint32(40, true)).toBe(bytes.length - 44);
      expect(header.getUint32(24, true)).toBe(sourceRate);
      expect(bytes.slice(44)).toEqual(toByteArray(original[1]).slice(44, bytes.length));
      return record(waves).render(391);
    });
    const result = await record(original).render(391, undefined, mix);
    expect(mix).toHaveBeenCalledTimes(1);
    expect(result === full).toBe(true);
  }
);

test("native export shares strokes, preserves release frames and falls back on invalid output", async () => {
  const {down,up}=require("../assets/guitar-live-strokes/Am.json");
  const take=new GuitarTake(0);
  take.pluck(1,down,0,1);
  take.pluck(1,up,100,0.5);
  take.pluck(2,down,200,0.3);
  const expected=await take.render(400);
  const mix=jest.fn().mockResolvedValueOnce("bad").mockResolvedValueOnce(expected);
  expect(await take.render(400,undefined,mix)===expected).toBe(true);
  expect(mix).toHaveBeenCalledWith({frames:8820, rate:22050,waves:[down,up],events:[[0,0,2558,1],[1,2205,8820,0.5],[0,4410,8820,0.3]]});
  expect(await take.render(400,undefined,mix)===expected).toBe(true);
});

test("a bundled strum exports the same complete WAV with or without compression", async () => {
  const bundled = require("../assets/guitar-live-strokes/Am.json").down;
  const raw = audioAssetBase64(bundled);
  const bytes = toByteArray(raw);
  const packet = new Uint8Array(bytes.length + 1);
  packet.set(bytes, 1);
  const stroke = "z:" + fromByteArray(deflateSync(packet));
  const record = async (wave: string) => {
    const take = new GuitarTake(0);
    take.pluck(1, wave, 0);
    take.pluck(1, wave, 3300, 0.75);
    return (await take.render(5250))!;
  };
  const actual = await record(stroke);
  expect(actual === (await record(raw))).toBe(true);
  expect(actual === (await record(bundled))).toBe(true);
  const pcm = toByteArray(actual);
  const wav = new DataView(pcm.buffer, pcm.byteOffset, pcm.byteLength);
  expect(wav.getUint32(4, true)).toBe(pcm.byteLength - 8);
  expect(wav.getUint32(40, true)).toBe(pcm.byteLength - 44);
  expect(wav.getUint32(24, true)).toBe(22_050);
});
