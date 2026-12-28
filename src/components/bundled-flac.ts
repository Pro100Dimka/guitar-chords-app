import { toByteArray } from "base64-js";
import { writePcmHeader } from "./pcm-wave";

export function strokeRate(asset: string) {
  const info = toByteArray(asset.slice(3, 35));
  return (
    new DataView(info.buffer, info.byteOffset, info.byteLength).getUint32(
      18
    ) >>> 12
  );
}

// STREAMINFO bounds the encoded size of every fixed block. Keep the full
// stream if a future encoder omits this bound or adds longer metadata.
function prefixEnd(asset: string, start: number, limit: number) {
  const data = toByteArray(asset.slice(start, start + 128));
  if (data.length < 42) return asset.length;
  const info = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const block = info.getUint16(8);
  const maxBytes = info.getUint32(14) & 0xffffff;
  if (!block || !maxBytes) return asset.length;
  let pos = 4;
  while (pos + 4 <= data.length) {
    const header = info.getUint32(pos);
    pos += 4 + (header & 0xffffff);
    if (header >>> 31) {
      const length = pos + Math.ceil(limit / block) * maxBytes;
      return Math.min(asset.length, start + Math.ceil(length / 3) * 4);
    }
  }
  return asset.length;
}

// Only the fixed-predictor, independent 16-bit channels produced and
// verified by scripts/audio_asset_codec.py. Never used for imported files.
export function* decodeBundledFlac(
  asset: string,
  blockChars = 32768,
  limit = Infinity
): Generator<void, Uint8Array> {
  const wav = asset.startsWith("fw:");
  const start = wav ? 3 : 2;
  const end = Number.isFinite(limit)
    ? prefixEnd(asset, start, limit)
    : asset.length;
  const bytes = new Uint8Array(((end - start) / 4) * 3 + 4);
  let length = 0;
  for (let i = start; i < end; i += blockChars) {
    const chunk = toByteArray(asset.slice(i, Math.min(end, i + blockChars)));
    bytes.set(chunk, length);
    length += chunk.length;
    yield;
  }
  const view = new DataView(bytes.buffer);
  const invalid = () => new Error("Invalid bundled FLAC");
  if (
    length < 42 ||
    view.getUint32(0) !== 0x664c6143 ||
    (view.getUint32(4) & 0x7fffffff) !== 34
  )
    throw invalid();
  const info = view.getUint32(18);
  const rate = info >>> 12;
  const channels = ((info >>> 9) & 7) + 1;
  const frames = view.getUint32(22);
  if (
    !rate ||
    channels > 2 ||
    (info & 511) !== 240 ||
    !frames ||
    frames * channels > 8000000
  )
    throw invalid();
  let pos = 4;
  while (true) {
    const header = view.getUint32(pos);
    pos += 4 + (header & 0xffffff);
    if (pos > length) throw invalid();
    if (header >>> 31) break;
  }
  const outputFrames = Math.min(frames, limit);
  const header = wav ? 44 : 0;
  const output = new Uint8Array(header + outputFrames * channels * 2);
  if (wav) writePcmHeader(output, output.length - header, rate, channels);
  const pcm = new DataView(output.buffer, header);
  const samples = new Int32Array(view.getUint16(10));
  let bit = 0;
  function read(n: number) {
    if (!n) return 0;
    const value = (view.getUint32(bit >>> 3) << (bit & 7)) >>> (32 - n);
    bit += n;
    return value;
  }
  function signed(n: number) {
    return (read(n) << (32 - n)) >> (32 - n);
  }
  for (let base = 0; base < outputFrames; ) {
    if (view.getUint16(pos) !== 0xfff8 || bytes[pos + 3] >>> 4 !== channels - 1)
      throw invalid();
    const code = bytes[pos + 2] >>> 4;
    const hz = bytes[pos + 2] & 15;
    pos += 4;
    const lead = bytes[pos];
    pos += lead < 128 ? 1 : Math.clz32((~lead & 255) << 24);
    let count = 0;
    if (code === 6) count = bytes[pos++] + 1;
    else if (code === 7) {
      count = view.getUint16(pos) + 1;
      pos += 2;
    } else if (code >= 8) count = 256 << (code - 8);
    else if (code) count = code === 1 ? 192 : 576 << (code - 2);
    if (!count || count > samples.length || base + count > frames)
      throw invalid();
    pos += 1 + (hz === 12 ? 1 : hz > 12 ? 2 : 0);
    bit = pos * 8;
    for (let ch = 0; ch < channels; ch++) {
      const type = read(7);
      let shift = 0;
      if (read(1)) {
        do {
          if (++shift >= 16) throw invalid();
        } while (!read(1));
      }
      const width = 16 - shift;
      if (type === 0) samples.fill(signed(width), 0, count);
      else if (type === 1) {
        for (let i = 0; i < count; i++) samples[i] = signed(width);
      } else {
        const order = type - 8;
        if (order < 0 || order > 4 || order > count) throw invalid();
        for (let i = 0; i < order; i++) samples[i] = signed(width);
        const coding = read(2);
        const partitions = 1 << read(4);
        const size = count / partitions;
        if (coding > 1 || !Number.isInteger(size) || size < order)
          throw invalid();
        let i = order;
        for (let end = size; end <= count; end += size) {
          const k = read(4 + coding);
          if (k === 15 + (coding << 4)) {
            const n = read(5);
            if (n > 24) throw invalid();
            for (; i < end; i++) samples[i] = signed(n);
          } else {
            for (; i < end; i++) {
              let q = 0;
              let word = view.getUint32(bit >>> 3) << (bit & 7);
              while (!word) {
                const step = 32 - (bit & 7);
                bit += step;
                q += step;
                word = view.getUint32(bit >>> 3);
              }
              const zeros = Math.clz32(word);
              bit += zeros + 1;
              const value = ((q + zeros) << k) | read(k);
              samples[i] = (value >>> 1) ^ -(value & 1);
            }
          }
        }
        // Reconstruct fixed prediction by integrating successive differences.
        for (let level = order - 1; level > 0; level--)
          for (let j = order - 1; j >= order - level; j--)
            samples[j] -= samples[j - 1];
        for (let level = order; level > 0; level--)
          for (let j = level; j < count; j++) samples[j] += samples[j - 1];
      }
      const available = Math.min(count, outputFrames - base);
      for (let i = 0; i < available; i++)
        pcm.setInt16(
          ((base + i) * channels + ch) * 2,
          samples[i] << shift,
          true
        );
    }
    pos = Math.ceil(bit / 8) + 2;
    if (pos > length) throw invalid();
    base += count;
    yield;
  }
  return output;
}
