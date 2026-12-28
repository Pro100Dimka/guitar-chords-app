import { fromByteArray } from "base64-js";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { deflateSync } from "fflate";
import {
  audioAssetBase64,
  decodeAudioAssetInChunks,
  encodeAudioBase64,
  unpackAudioBase64,
  decodeAudioAsset
} from "../src/components/audio-asset-codec";

test.each(["bass", "metronome", "guitar-live-strokes"])(
  "every bundled %s sample matches its FLAC STREAMINFO checksum",
  (dir) => {
    const root = join(__dirname, "../assets", dir);
    const files =
      dir === "metronome"
        ? ["yamaha-kit-hits.json"]
        : readdirSync(root).filter((name) => name.endsWith(".json"));
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) {
      const samples: Record<string, string> = JSON.parse(
        readFileSync(join(root, file), "utf8")
      );
      for (const asset of Object.values(samples)) {
        const wav = dir === "guitar-live-strokes";
        const prefix = wav ? "fw:" : "f:";
        expect(asset.startsWith(prefix)).toBe(true);
        const stream = Buffer.from(asset.slice(prefix.length), "base64");
        const pcm = decodeAudioAsset(asset).subarray(wav ? 44 : 0);
        expect(createHash("md5").update(pcm).digest("hex")).toBe(
          stream.toString("hex", 26, 42)
        );
      }
    }
  }
);

test("pick attack preserves the start of the stroke and rejects truncated frames", () => {
  const { down } = require("../assets/guitar-live-strokes/E.json");
  const partial = decodeAudioAsset(down, 1720);
  expect(partial.length).toBe(44 + 3440);
  expect(partial.subarray(44)).toEqual(
    decodeAudioAsset(down).subarray(44, partial.length)
  );
  expect(() => decodeAudioAsset(down.slice(0, 203))).toThrow();
});

test("audio encoding matches base64 across subarrays, silent blocks and padding", () => {
  const data = new Uint8Array(50000);
  for (let i = 0; i < data.length; i++)
    if (i < 12288 || i > 36864) data[i] = (i * 73 + (i >> 5)) & 255;
  for (const size of [
    0, 1, 2, 191, 192, 193, 12287, 12288, 12289, 49152, 49153, 49154
  ]) {
    const bytes = data.subarray(7, 7 + size);
    expect(encodeAudioBase64(bytes)).toBe(fromByteArray(bytes));
  }
});

test("alternating full, silent and partial blocks preserve every encoded byte", () => {
  const data = new Uint8Array(12288 * 3 + 2);
  data.fill(255, 0, 12288);
  data.fill(42, 12288 * 2);
  const first = encodeAudioBase64(data.subarray(0, 12288));
  for (const bytes of [
    data.subarray(12288, 24576),
    data.subarray(12288),
    data.subarray(24576, 24576 + 195),
    data
  ]) {
    expect(encodeAudioBase64(bytes)).toBe(fromByteArray(bytes));
  }
  expect(first).toBe(fromByteArray(data.subarray(0, 12288)));
});

test("ready-to-play assets pass through without rebuilding the payload", () => {
  const audio = fromByteArray(new Uint8Array(25000));
  expect(unpackAudioBase64(audio).next()).toEqual({ done: true, value: audio });
});

const pack = (packet: number[]) =>
  `z:${fromByteArray(deflateSync(Uint8Array.from(packet)))}`;

test.each([8192, 32768] as const)(
  "streaming across %i-character chunks preserves split samples",
  (chunk) => {
    let seed = 31;
    const bytes = Array.from({ length: 65548 }, () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed >>> 24;
    });
    for (const header of [
      [0],
      [1, 3, 1, 0],
      [1, 3, 1, 4],
      [1, 3, 2, 3],
      [2, 3, 2, 1]
    ]) {
      const encoded = pack([...header, 9, 8, 7, ...bytes]);
      expect(encoded.length).toBeGreaterThan(chunk * 2);
      const expected = decodeAudioAsset(encoded);
      const iterator = decodeAudioAssetInChunks(encoded, chunk);
      let step = iterator.next();
      while (!step.done) step = iterator.next();
      expect(Buffer.compare(expected, step.value)).toBe(0);
    }
  }
);

test.each([1, 2])(
  "in-place decoding keeps the last high bytes for %i channels",
  (channels) => {
    for (const frames of [0, 1, 2, 3, 4097, 16385]) {
      const count = frames * channels;
      const low = Array.from({ length: count }, (_, i) => (i * 73 + 7) & 255);
      const high = low.map((b) => b ^ 255);
      const asset = pack([1, 3, channels, 0, 9, 8, 7, ...low, ...high]);
      const work = decodeAudioAssetInChunks(asset);
      let step = work.next();
      while (!step.done) step = work.next();
      const bytes = step.value;
      expect(Array.from(bytes.subarray(0, 3))).toEqual([9, 8, 7]);
      expect(bytes.length).toBe(3 + 2 * count);
      expect(
        low.every(
          (b, i) => bytes[3 + i * 2] === b && bytes[4 + i * 2] === high[i]
        )
      ).toBe(true);
    }
  }
);

test.each([1, 2, 3, 4])(
  "mono order %i carries wrapping deltas across blocks",
  (order) => {
    const samples = Uint16Array.from(
      { length: 16411 },
      (_, i) => (i * 3571) ^ (i * i) ^ (i >> 3)
    );
    const deltas = samples.slice();
    for (let pass = 0; pass < order; pass++)
      for (let i = deltas.length - 1; i > 0; i--) deltas[i] -= deltas[i - 1];
    const asset = pack([
      1,
      1,
      1,
      order,
      71,
      ...deltas.map((value) => value & 255),
      ...deltas.map((value) => value >> 8)
    ]);
    const decoded = decodeAudioAsset(asset);
    expect(decoded[0]).toBe(71);
    const view = new DataView(decoded.buffer, decoded.byteOffset + 1);
    expect(
      samples.every((value, i) => view.getUint16(i * 2, true) === value)
    ).toBe(true);
  }
);

test.each([0, 1, 2, 3, 4])(
  "stereo order %i preserves both channels across blocks",
  (order) => {
    const samples = Uint16Array.from(
      { length: 16410 },
      (_, i) => (i * 7919) ^ (i * i) ^ (i >> 5)
    );
    for (const mode of [1, 2]) {
      const deltas = samples.slice();
      if (mode === 2)
        for (let i = 1; i < deltas.length; i += 2) deltas[i] -= deltas[i - 1];
      for (let pass = 0; pass < order; pass++)
        for (let i = deltas.length - 1; i >= 2; i--) deltas[i] -= deltas[i - 2];
      const decoded = decodeAudioAsset(
        pack([
          mode,
          1,
          2,
          order,
          71,
          ...deltas.map((value) => value & 255),
          ...deltas.map((value) => value >> 8)
        ])
      );
      expect(decoded[0]).toBe(71);
      const view = new DataView(decoded.buffer, decoded.byteOffset + 1);
      expect(
        samples.every((value, i) => view.getUint16(i * 2, true) === value)
      ).toBe(true);
    }
  }
);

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
