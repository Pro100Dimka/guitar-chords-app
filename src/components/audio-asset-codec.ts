import { fromByteArray, toByteArray } from "base64-js";
import { Inflate, inflateSync } from "fflate";
import { finishParser } from "./cooperative-work";

const prefix = "z:";

export function decodeAudioAsset(encoded: string): Uint8Array {
  if (!encoded.startsWith(prefix)) return toByteArray(encoded);
  return finishParser(
    unpack(inflateSync(toByteArray(encoded.slice(prefix.length))))
  );
}

// Complete base64 quartets let input run between pieces of a recorded stroke.
export function* decodeAudioAssetInChunks(
  encoded: string
): Generator<void, Uint8Array> {
  if (!encoded.startsWith(prefix)) return toByteArray(encoded);
  const parts: Uint8Array[] = [];
  let length = 0;
  const inflater = new Inflate((part) => {
    parts.push(part);
    length += part.length;
  });
  for (let start = prefix.length; start < encoded.length; start += 32768) {
    const end = Math.min(encoded.length, start + 32768);
    inflater.push(
      toByteArray(encoded.slice(start, end)),
      end === encoded.length
    );
    yield;
  }
  const packet = new Uint8Array(length);
  let offset = 0;
  for (const part of parts) {
    packet.set(part, offset);
    offset += part.length;
  }
  return yield* unpack(packet);
}

function* unpack(packet: Uint8Array): Generator<void, Uint8Array> {
  if (packet[0] === 0) return packet.subarray(1);

  const [mode, headerLength, channels, order] = packet;
  const body = 4 + headerLength;
  if (
    (mode !== 1 && mode !== 2) ||
    (channels !== 1 && channels !== 2) ||
    (mode === 2 && channels !== 2) ||
    order > 4 ||
    body > packet.length ||
    (packet.length - body) % (channels * 2) !== 0
  ) {
    throw new Error("Invalid bundled audio asset");
  }
  const length = (packet.length - body) / 2;
  const result = new Uint8Array(headerLength + length * 2);
  result.set(packet.subarray(4, body));
  const samples = new DataView(result.buffer, headerLength);
  for (let block = 0; block < length; block += 8192) {
    yield;
    const end = Math.min(length, block + 8192);
    for (let i = block; i < end; i++)
      samples.setUint16(
        i * 2,
        packet[body + i] | (packet[body + length + i] << 8),
        true
      );
  }
  for (let pass = 0; pass < order; pass++) {
    for (let block = channels; block < length; block += 8192) {
      yield;
      const end = Math.min(length, block + 8192);
      for (let i = block; i < end; i++) {
        const at = i * 2;
        samples.setUint16(
          at,
          samples.getUint16(at, true) +
            samples.getUint16(at - channels * 2, true),
          true
        );
      }
    }
  }
  if (mode === 2) {
    for (let block = 2; block < samples.byteLength; block += 16384) {
      yield;
      const end = Math.min(samples.byteLength, block + 16384);
      for (let at = block; at < end; at += 4)
        samples.setUint16(
          at,
          samples.getUint16(at, true) + samples.getUint16(at - 2, true),
          true
        );
    }
  }
  return result;
}

export function audioAssetBase64(encoded: string) {
  return encoded.startsWith(prefix)
    ? fromByteArray(decodeAudioAsset(encoded))
    : encoded;
}

export function* unpackAudioBase64(encoded: string): Generator<void, string> {
  const bytes = yield* decodeAudioAssetInChunks(encoded);
  const chunks: string[] = [];
  for (let start = 0; start < bytes.length; start += 12288) {
    chunks.push(fromByteArray(bytes.subarray(start, start + 12288)));
    yield;
  }
  return chunks.join("");
}
