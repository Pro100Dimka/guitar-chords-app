import { fromByteArray, toByteArray } from "base64-js";
import { audioAssetBase64 } from "../src/components/audio-asset-codec";
import { GuitarTake } from "../src/components/guitar-take";

jest.mock("react-native-file-access", () => ({}));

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
