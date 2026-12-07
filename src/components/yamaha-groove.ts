import { fromByteArray } from "base64-js";
import { decodeAudioAsset } from "./audio-asset-codec";
import hits from "../../assets/metronome/yamaha-kit-hits.json";
import patterns from "../../assets/metronome/yamaha-groove-events.json";
import type { MetronomeSettings } from "./metronome-settings";

type Instrument = keyof typeof hits;
type Groove = MetronomeSettings["groove"];
type Hit = [position: number, instrument: Instrument, gain: number];
type Pattern = { beats: number; hits: Hit[] };
type LegacyPlayback = {
  offset: number;
  beatsPerBar: number;
  barPhase: number;
  accent: boolean;
};

// The kit uses acoustic drum recordings made by the FreeTune author.
// The event lists use the saved MIDI where available and transcribe the remaining mixes.
const rate = 22050;
const decoded = new Map<Instrument, Int16Array>();
let lastLoop:
  | {
      groove: Groove;
      frames: number;
      guitarMix: boolean;
      playbackKey: string;
      wave: string;
    }
  | undefined;

export function yamahaPattern(groove: Groove): Pattern {
  return patterns[groove] as Pattern;
}

function stereoHit(instrument: Instrument) {
  const cached = decoded.get(instrument);
  if (cached) return cached;
  const bytes = decodeAudioAsset(hits[instrument]);
  const source = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const result = new Int16Array(bytes.length / 2);
  for (let i = 0; i < result.length; i++) {
    result[i] = source.getInt16(i * 2, true);
  }
  decoded.set(instrument, result);
  return result;
}

export function yamahaGrooveWave(
  groove: Groove,
  beatMs: number,
  guitarMix: boolean,
  legacy?: LegacyPlayback
) {
  const pattern = yamahaPattern(groove);
  const frames = Math.round((pattern.beats * beatMs * rate) / 1000);
  const playbackKey = legacy
    ? `${legacy.offset}:${legacy.beatsPerBar}:${legacy.accent ? legacy.barPhase : "-"}`
    : "";
  if (
    lastLoop?.groove === groove &&
    lastLoop.frames === frames &&
    lastLoop.guitarMix === guitarMix &&
    lastLoop.playbackKey === playbackKey
  ) {
    return lastLoop.wave;
  }
  const mix = new Float32Array(frames * 2);
  for (const [beat, instrument, gain] of pattern.hits) {
    const start = Math.round((beat * frames) / pattern.beats) * 2;
    const pcm = stereoHit(instrument);
    let target = start;
    for (let i = 0; i < pcm.length; i++) {
      if (target === mix.length) target = 0;
      mix[target++] += pcm[i] * gain;
    }
  }
  if (guitarMix) {
    const markerFrames = Math.round(rate * 0.018);
    for (let beat = 0; beat < pattern.beats; beat++) {
      const start = Math.round((beat * frames) / pattern.beats);
      for (let i = 0; i < markerFrames; i++) {
        const time = i / rate;
        const level =
          Math.min(time / 0.0015, 1) *
          Math.exp(-time * 220) *
          (1 - i / markerFrames) *
          6400 *
          Math.sin(2 * Math.PI * 1800 * time);
        const offset = ((start + i) % frames) * 2;
        mix[offset] += level;
        mix[offset + 1] += level;
      }
    }
  }
  // Wrap reverb and cymbal tails into the next cycle rather than cutting them at the seam.
  let peak = 32767;
  for (let i = 0; i < mix.length; i++) peak = Math.max(peak, Math.abs(mix[i]));
  const scale = 32767 / peak;
  const firstFrame = Math.round(
    ((legacy?.offset ?? 0) * frames) / pattern.beats
  );
  const bytes = new Uint8Array(44 + (frames - firstFrame) * 4);
  const wav = new DataView(bytes.buffer);
  bytes.set([82, 73, 70, 70], 0);
  bytes.set([87, 65, 86, 69, 102, 109, 116, 32], 8);
  bytes.set([100, 97, 116, 97], 36);
  wav.setUint32(4, bytes.length - 8, true);
  wav.setUint32(16, 16, true);
  wav.setUint16(20, 1, true);
  wav.setUint16(22, 2, true);
  wav.setUint32(24, rate, true);
  wav.setUint32(28, rate * 4, true);
  wav.setUint16(32, 4, true);
  wav.setUint16(34, 16, true);
  wav.setUint32(40, bytes.length - 44, true);
  let index = 44;
  for (let beat = legacy?.offset ?? 0; beat < pattern.beats; beat++) {
    const start = Math.round((beat * frames) / pattern.beats) * 2;
    const end = Math.round(((beat + 1) * frames) / pattern.beats) * 2;
    const accentGain =
      legacy?.accent &&
      (beat - legacy.offset + legacy.barPhase) % legacy.beatsPerBar !== 0
        ? 0.85
        : 1;
    for (let i = start; i < end; i++) {
      wav.setInt16(index, Math.round(mix[i] * scale * accentGain), true);
      index += 2;
    }
  }
  const wave = fromByteArray(bytes);
  lastLoop = { groove, frames, guitarMix, playbackKey, wave };
  return wave;
}

export function yamahaHitMask(instrument: Instrument) {
  switch (instrument) {
    case "kick":
      return 1;
    case "snare":
    case "snareSoft":
      return 2;
    case "cymbal":
      return 8;
    default:
      return 4;
  }
}
