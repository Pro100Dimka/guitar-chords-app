import { fromByteArray, toByteArray } from "base64-js";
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
