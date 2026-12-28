export function pcmWave(frames: number, rate: number, channels = 1) {
  const bytes = new Uint8Array(44 + frames * 2 * channels);
  writePcmHeader(bytes, bytes.length - 44, rate, channels);
  return bytes;
}

export function writePcmHeader(
  bytes: Uint8Array,
  dataLength: number,
  rate: number,
  channels: number
) {
  const wav = new DataView(bytes.buffer, bytes.byteOffset, 44);
  bytes.set([82, 73, 70, 70], 0); // RIFF
  bytes.set([87, 65, 86, 69, 102, 109, 116, 32], 8); // WAVEfmt
  bytes.set([100, 97, 116, 97], 36); // data
  wav.setUint32(4, dataLength + 36, true);
  wav.setUint32(16, 16, true);
  wav.setUint16(20, 1, true);
  wav.setUint16(22, channels, true);
  wav.setUint32(24, rate, true);
  wav.setUint32(28, rate * 2 * channels, true);
  wav.setUint16(32, 2 * channels, true);
  wav.setUint16(34, 16, true);
  wav.setUint32(40, dataLength, true);
}
