import { fromByteArray, toByteArray } from "base64-js";

// Skip whole base64 triplets and whole frames, including the transient.
function sustainSkip(rate: number, frames: number, ageMs: number) {
  const skip = 3 * Math.floor((rate * Math.max(80, ageMs)) / 3000);
  return frames - skip < rate * 0.04 ? undefined : skip;
}

// The bundled mono PCM16 FLACs carry the exact frame count in STREAMINFO.
// Leave other encodings and unknown lengths to the normal decoder.
export function expiredBrush(source: string, ageMs: number) {
  if (!source.startsWith("fw:") || source.length < 39) return false;
  const bytes = toByteArray(source.slice(3, 39));
  const info = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const format = info.getUint32(18);
  const frames = info.getUint32(22);
  return (
    (format & 4095) === 240 &&
    frames > 0 &&
    sustainSkip(format >>> 12, frames, ageMs) === undefined
  );
}

// The guitar renderer and the bundled brushes use a 44-byte PCM16 WAV header.
// Copy only the splice into JS. The rest stays encoded, including on slow devices.
export function sustainWave(wave: string, ageMs: number) {
  if (!wave.startsWith("UklGR") || wave.length < 64 || !Number.isFinite(ageMs))
    return;
  const header = toByteArray(wave.slice(0, 60));
  const view = new DataView(
    header.buffer,
    header.byteOffset,
    header.byteLength
  );
  const rate = view.getUint32(24, true);
  if (
    view.getUint16(20, true) !== 1 ||
    view.getUint16(22, true) !== 1 ||
    view.getUint16(34, true) !== 16 ||
    view.getUint32(36, false) !== 0x64617461 ||
    !rate
  )
    return;
  const size = view.getUint32(40, true);
  const skip = sustainSkip(rate, size / 2, ageMs);
  if (skip === undefined) return;
  const remaining = size - skip * 2;
  const offset = (skip / 3) * 8;
  const length = Math.ceil((44 + 2 * Math.ceil(rate * 0.008)) / 6) * 6;
  const splice = toByteArray(wave.slice(offset, offset + (length / 3) * 4));
  if (splice.length < length) return;
  view.setUint32(4, remaining + 36, true);
  view.setUint32(40, remaining, true);
  splice.set(header.subarray(0, 44));
  const pcm = new DataView(splice.buffer, splice.byteOffset, length);
  for (let pos = 44; pos < length; pos += 2) {
    const gain = (pos - 44) / (length - 44);
    pcm.setInt16(pos, pcm.getInt16(pos, true) * gain, true);
  }
  return fromByteArray(splice) + wave.slice(offset + (length / 3) * 4);
}
