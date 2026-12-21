import { fromByteArray, toByteArray } from "base64-js";
import { audioAssetBase64 } from "../src/components/audio-asset-codec";
import { FileSystem } from "react-native-file-access";
import { GuitarTake, saveGuitarTake } from "../src/components/guitar-take";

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

test("recording a bundled strum exports the same complete WAV as its unpacked PCM", async () => {
  const stroke = require("../assets/guitar-live-strokes/Am.json").down;
  const record = async (wave: string) => {
    const take = new GuitarTake(0);
    take.pluck(1, wave, 0);
    take.pluck(1, wave, 3300, 0.75);
    return (await take.render(5250))!;
  };
  const actual = await record(stroke);
  const raw = audioAssetBase64(stroke);
  expect(actual === (await record(raw))).toBe(true);
  const pcm = toByteArray(actual);
  const wav = new DataView(pcm.buffer, pcm.byteOffset, pcm.byteLength);
  expect(wav.getUint32(4, true)).toBe(pcm.byteLength - 8);
  expect(wav.getUint32(40, true)).toBe(pcm.byteLength - 44);
  expect(wav.getUint32(24, true)).toBe(22_050);
});
