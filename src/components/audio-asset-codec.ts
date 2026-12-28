import { fromByteArray, toByteArray } from "base64-js";
import { Inflate, inflateSync } from "fflate";
import { finishParser } from "./cooperative-work";
import { decodeBundledFlac } from "./bundled-flac";

const prefix = "z:";
export const isPackedAudio = (encoded: string) =>
  encoded.startsWith(prefix) ||
  encoded.startsWith("fw:") ||
  encoded.startsWith("f:");

const alphabet =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
let pairs: string[] | undefined;
let fullBlock: string[] | undefined;

// Each three bytes produce two 12-bit indices. Reuse the two-character
// strings across audio buffers instead of allocating one string per triple.
export function encodeAudioBase64(bytes: Uint8Array): string {
  if (bytes.length < 192) return fromByteArray(bytes);
  const table = (pairs ??= Array.from(
    { length: 4096 },
    (_, i) => alphabet[i >> 6] + alphabet[i & 63]
  ));
  const end = bytes.length - (bytes.length % 3);
  const chunks: string[] = [];
  for (let i = 0; i < end; ) {
    const limit = Math.min(i + 12288, end);
    // Sparse metronome loops contain long stretches of zero PCM.
    let first = i;
    while (first < limit && bytes[first] === 0) first++;
    if (first === limit) {
      const silence = "A".repeat(((limit - i) / 3) * 4);
      if (!i && limit === bytes.length) return silence;
      chunks.push(silence);
      i = limit;
      continue;
    }
    // A synchronous join consumes all entries before the next audio slice.
    // Full blocks only hold references to the existing alphabet pairs.
    const block =
      limit - i === 12288
        ? (fullBlock ??= new Array<string>(8192))
        : new Array<string>(((limit - i) / 3) * 2);
    let j = 0;
    while (i < limit) {
      const a = bytes[i++],
        b = bytes[i++],
        c = bytes[i++];
      block[j++] = table[(a << 4) | (b >> 4)];
      block[j++] = table[((b & 15) << 8) | c];
    }
    const encoded = block.join("");
    if (!chunks.length && i === bytes.length) return encoded;
    chunks.push(encoded);
  }
  if (end < bytes.length) chunks.push(fromByteArray(bytes.subarray(end)));
  return chunks.join("");
}

export function decodeAudioAsset(
  encoded: string,
  flacFrameLimit?: number
): Uint8Array {
  if (encoded.startsWith("f:") || encoded.startsWith("fw:"))
    return finishParser(decodeBundledFlac(encoded, 32768, flacFrameLimit));
  if (!encoded.startsWith(prefix)) return toByteArray(encoded);
  return finishParser(
    unpack(inflateSync(toByteArray(encoded.slice(prefix.length))))
  );
}

// Complete base64 quartets let input run between pieces of a recorded stroke.
export function* decodeAudioAssetInChunks(
  encoded: string,
  blockChars: 8192 | 32768 = 32768
): Generator<void, Uint8Array> {
  if (encoded.startsWith("f:") || encoded.startsWith("fw:"))
    return yield* decodeBundledFlac(encoded, blockChars);
  if (!encoded.startsWith(prefix)) return toByteArray(encoded);
  if (encoded.length - prefix.length <= blockChars) {
    const packet = inflateSync(toByteArray(encoded.slice(prefix.length)));
    yield;
    return yield* unpack(packet);
  }
  const parts: Uint8Array[] = [];
  let length = 0;
  const inflater = new Inflate((part) => {
    parts.push(part);
    length += part.length;
  });
  for (let start = prefix.length; start < encoded.length; start += blockChars) {
    const end = Math.min(encoded.length, start + blockChars);
    inflater.push(
      toByteArray(encoded.slice(start, end)),
      end === encoded.length
    );
    yield;
  }
  // Only raw data or a split header needs a contiguous packet.
  const head = parts[0];
  if (head.length >= 4 && head[0] && head.length >= 4 + head[1])
    return yield* unpack(head, parts, length);
  const packet = new Uint8Array(length);
  let offset = 0;
  for (const part of parts) {
    packet.set(part, offset);
    offset += part.length;
  }
  parts.length = 0;
  return yield* unpack(packet);
}

// Read one byte plane sequentially. Only a block spanning inflater chunks
// needs a scratch copy. Both readers advance independently.
function planeReader(parts: Uint8Array[], offset: number) {
  let index = 0;
  let scratch: Uint8Array | undefined;
  return (count: number) => {
    let copied = 0;
    while (copied < count) {
      const part = parts[index];
      if (offset >= part.length) {
        offset -= part.length;
        index++;
        continue;
      }
      const size = Math.min(count - copied, part.length - offset);
      const bytes = part.subarray(offset, offset + size);
      offset += size;
      if (size === count) return bytes;
      (scratch ??= new Uint8Array(8192)).set(bytes, copied);
      copied += size;
    }
    return scratch!;
  };
}

function* unpack(
  packet: Uint8Array,
  parts?: Uint8Array[],
  size = packet.length
): Generator<void, Uint8Array> {
  if (packet[0] === 0) return packet.subarray(1);

  const [mode, headerLength, channels, order] = packet;
  const body = 4 + headerLength;
  if (
    (mode !== 1 && mode !== 2) ||
    (channels !== 1 && channels !== 2) ||
    (mode === 2 && channels !== 2) ||
    order > 4 ||
    body > size ||
    (size - body) % (channels * 2) !== 0
  ) {
    throw new Error("Invalid bundled audio asset");
  }
  const length = (size - body) / 2;
  // A single packet can be expanded in place by saving just the low
  // bytes. For streamed input, reconstruct directly into the final PCM.
  const result = parts ? new Uint8Array(size - 4) : packet.subarray(4);
  if (parts) result.set(packet.subarray(4, body));
  const readLow = parts
    ? planeReader(parts, body)
    : planeReader([packet.slice(body, body + length)], 0);
  const readHigh = planeReader(parts ?? [packet], body + length);
  const samples = new DataView(result.buffer, result.byteOffset + headerLength);
  // Delta predictors persist across blocks. Mono uses the left channel.
  let l1 = 0,
    l2 = 0,
    l3 = 0,
    l4 = 0;
  let r1 = 0,
    r2 = 0,
    r3 = 0,
    r4 = 0;
  for (let block = 0; block < length; block += 8192) {
    yield;
    const end = Math.min(length - block, 8192);
    const low = readLow(end);
    const high = readHigh(end);
    if (channels === 1 && order === 0) {
      for (let i = 0; i < end; i++)
        samples.setUint16((block + i) * 2, low[i] | (high[i] << 8), true);
    } else if (channels === 1) {
      for (let i = 0; i < end; i++) {
        const delta = low[i] | (high[i] << 8);
        let value = (l1 + delta) & 0xffff;
        l1 = value;
        if (order > 1) value = l2 = (l2 + value) & 0xffff;
        if (order > 2) value = l3 = (l3 + value) & 0xffff;
        if (order > 3) value = l4 = (l4 + value) & 0xffff;
        samples.setUint16((block + i) * 2, value, true);
      }
    } else {
      // Mode 2 stores R-L. Restore R after updating its predictor.
      for (let i = 0; i < end; i += 2) {
        let left = low[i] | (high[i] << 8);
        let right = low[i + 1] | (high[i + 1] << 8);
        if (order >= 1) {
          left = l1 = (l1 + left) & 0xffff;
          right = r1 = (r1 + right) & 0xffff;
        }
        if (order >= 2) {
          left = l2 = (l2 + left) & 0xffff;
          right = r2 = (r2 + right) & 0xffff;
        }
        if (order >= 3) {
          left = l3 = (l3 + left) & 0xffff;
          right = r3 = (r3 + right) & 0xffff;
        }
        if (order >= 4) {
          left = l4 = (l4 + left) & 0xffff;
          right = r4 = (r4 + right) & 0xffff;
        }
        samples.setUint32(
          (block + i) * 2,
          left | ((mode === 2 ? left + right : right) << 16),
          true
        );
      }
    }
  }
  return result;
}

export function audioAssetBase64(encoded: string) {
  return isPackedAudio(encoded)
    ? encodeAudioBase64(decodeAudioAsset(encoded))
    : encoded;
}

export function* unpackAudioBase64(encoded: string): Generator<void, string> {
  if (!isPackedAudio(encoded)) return encoded;
  const bytes = yield* decodeAudioAssetInChunks(encoded);
  const chunks: string[] = [];
  for (let start = 0; start < bytes.length; start += 12288) {
    chunks.push(encodeAudioBase64(bytes.subarray(start, start + 12288)));
    yield;
  }
  return chunks.join("");
}
