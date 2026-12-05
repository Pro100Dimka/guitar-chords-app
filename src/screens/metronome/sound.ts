import { fromByteArray } from "base64-js";
import { performanceAudio } from "../../components/performance-audio";

const woodKeys = [
  "metronome:wood:sub",
  "metronome:wood:beat",
  "metronome:wood:accent"
];
const voice = 0;

export function prepareMetronomeSounds() {
  const rate = performanceAudio.sampleRate || 44100;
  const frames = Math.round(rate * 0.032);
  woodKeys.forEach((key, kind) => {
    const bytes = new Uint8Array(44 + frames * 2);
    const wav = new DataView(bytes.buffer);
    bytes.set([82, 73, 70, 70], 0); // RIFF
    bytes.set([87, 65, 86, 69, 102, 109, 116, 32], 8); // WAVEfmt
    bytes.set([100, 97, 116, 97], 36); // data
    wav.setUint32(4, bytes.length - 8, true);
    wav.setUint32(16, 16, true);
    wav.setUint16(20, 1, true);
    wav.setUint16(22, 1, true);
    wav.setUint32(24, rate, true);
    wav.setUint32(28, rate * 2, true);
    wav.setUint16(32, 2, true);
    wav.setUint16(34, 16, true);
    wav.setUint32(40, frames * 2, true);
    const frequency = [640, 770, 1050][kind];
    for (let i = 0; i < frames; i++) {
      const time = i / rate;
      const phase = 2 * Math.PI * frequency * time;
      const tone = Math.sin(phase) * 0.7 + Math.sin(phase * 1.78) * 0.24;
      const envelope = Math.exp(-time * 135) * (1 - i / frames);
      wav.setInt16(44 + i * 2, Math.round(tone * envelope * 13000), true);
    }
    performanceAudio.prepareGuitar(key, fromByteArray(bytes));
  });
  performanceAudio.prepareGuitarHaptics();
}

export function playMetronomeSound(
  kind: number,
  volume: number,
  wood: boolean,
  vibration: boolean
) {
  if (!wood) performanceAudio.metronomeBeat(kind, volume);
  if (wood || vibration) {
    performanceAudio.dynamicGuitarString(
      woodKeys[kind],
      voice,
      wood ? volume * [0.54, 0.76, 1][kind] : 0,
      vibration ? (kind === 2 ? 0.82 : 0.48) : 0
    );
  }
}

export function stopMetronomeSounds() {
  performanceAudio.stopMetronomeBeats();
  performanceAudio.stopGuitarString(voice);
}
