import { fromByteArray } from "base64-js";
import { deflateSync } from "fflate";
import {
  audioAssetBase64,
  decodeAudioAsset
} from "../src/components/audio-asset-codec";

const pack = (packet: number[]) =>
  `z:${fromByteArray(deflateSync(Uint8Array.from(packet)))}`;

test("the exact original encoded audio reaches the player", () => {
  const original = Uint8Array.from([73, 68, 51, 4, 0, 0, 251, 24]);
  const encoded = fromByteArray(original);
  expect(audioAssetBase64(encoded)).toBe(encoded);
  expect(audioAssetBase64(pack([0, ...original]))).toBe(encoded);
});

test("stereo prediction preserves headers, negative samples and modular wrap", () => {
  const header = [82, 73, 70, 70];
  const original = Uint8Array.from([
    ...header,
    255,
    127,
    0,
    128, //  32767, -32768
    0,
    128,
    255,
    127, // -32768,  32767
    0,
    0,
    255,
    255 //      0,     -1
  ]);
  const encoded = pack([
    2,
    4,
    2,
    1,
    ...header,
    255,
    1,
    1,
    254,
    0,
    0, // low bytes of L and R-L deltas
    127,
    0,
    0,
    255,
    128,
    0 // high bytes
  ]);
  expect(decodeAudioAsset(encoded)).toEqual(original);
});
