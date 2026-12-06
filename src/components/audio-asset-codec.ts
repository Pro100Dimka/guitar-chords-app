import { fromByteArray, toByteArray } from "base64-js";
import { inflateSync } from "fflate";

const prefix = "z:";

export function decodeAudioAsset(encoded: string): Uint8Array {
  if (!encoded.startsWith(prefix)) return toByteArray(encoded);
  const packet = inflateSync(toByteArray(encoded.slice(prefix.length)));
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
  for (let i = 0; i < length; i++) {
    samples.setUint16(
      i * 2,
      packet[body + i] | (packet[body + length + i] << 8),
      true
    );
  }
  for (let pass = 0; pass < order; pass++) {
    for (let i = channels; i < length; i++) {
      const at = i * 2;
      samples.setUint16(
        at,
        samples.getUint16(at, true) +
          samples.getUint16(at - channels * 2, true),
        true
      );
    }
  }
  if (mode === 2) {
    for (let at = 2; at < samples.byteLength; at += 4) {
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
