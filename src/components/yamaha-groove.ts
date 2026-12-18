import { fromByteArray } from "base64-js";
import { decodeAudioAsset } from "./audio-asset-codec";
import { finishParser, finishParserAsync } from "./cooperative-work";
import { performanceAudio } from "./performance-audio";
import { drumScoreKey, TAB_DRUMS } from "./tablature-drums";
import hits from "../../assets/metronome/yamaha-kit-hits.json";
import patterns from "../../assets/metronome/yamaha-groove-events.json";
import type { MetronomeSettings, PlaybackMeter } from "./metronome-settings";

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
      meterKey: string;
      frames: number;
      outputRate: number;
      guitarMix: boolean;
      playbackKey: string;
      wave: string;
    }
  | undefined;

const meterAccents: Partial<
  Record<PlaybackMeter, { kick: readonly number[]; snare: readonly number[] }>
> = {
  "2/2": { kick: [0], snare: [1] },
  "2/4": { kick: [0], snare: [1] },
  "3/4": { kick: [0], snare: [1] },
  "4/4": { kick: [0, 2], snare: [1, 3] },
  "5/4": { kick: [0, 3], snare: [2, 4] },
  "6/8": { kick: [0], snare: [3] },
  "7/8": { kick: [0, 4], snare: [2, 6] },
  "9/8": { kick: [0, 6], snare: [3] },
  "12/8": { kick: [0, 6], snare: [3, 9] }
};

const isCymbal = (instrument: Instrument) =>
  instrument === "hat" || instrument === "hatOpen" || instrument === "cymbal";

function fillEighthCymbals(
  pattern: Pattern,
  spacing: number,
  fallback: Hit | undefined
): Pattern {
  if (!fallback) return pattern;
  const count = pattern.beats / spacing;
  const cymbalPulses = new Map<number, Hit>();
  const hits = pattern.hits.filter((hit) => {
    const [position, instrument, gain] = hit;
    if (!isCymbal(instrument)) return true;
    const eighth = Math.round(position / spacing);
    if (Math.abs(position - eighth * spacing) >= 0.125) return true;
    // Leave a recorded pickup audible instead of letting it replace beat one.
    if (eighth === count) return true;
    const previous = cymbalPulses.get(eighth);
    if (!previous || gain > previous[2]) cymbalPulses.set(eighth, hit);
    return false;
  });
  for (let eighth = 0; eighth < count; eighth++) {
    const [, instrument, gain] = cymbalPulses.get(eighth) ?? fallback;
    hits.push([eighth * spacing, instrument, gain]);
  }
  return {
    beats: pattern.beats,
    hits: hits.sort((left, right) => left[0] - right[0])
  };
}

export function yamahaPattern(
  groove: Groove,
  meter: PlaybackMeter = "4/4",
  beats = Number(meter.split("/")[0])
): Pattern {
  const original = patterns[groove] as Pattern;
  if (meter === "4/4" && beats === 4) return original;
  const timekeepingHit =
    original.hits.find((hit) => hit[1] === "hat" || hit[1] === "hatOpen") ??
    original.hits.find((hit) => hit[1] === "cymbal");
  const spacing = Number(meter.split("/")[1]) / 8;
  const accents = (Number(meter.split("/")[0]) === beats
    ? meterAccents[meter]
    : undefined) ?? { kick: [0], snare: beats > 1 ? [beats - 1] : [] };
  const quarterPerBar = 4;
  const bars = original.beats / quarterPerBar;
  const hits: Hit[] = [];
  const recordedBars: Hit[][] = Array.from({ length: bars }, () => []);
  for (const [position, instrument, gain] of original.hits) {
    const bar = Math.floor(position / quarterPerBar);
    recordedBars[bar].push([position - bar * quarterPerBar, instrument, gain]);
  }
  for (const [bar, recorded] of recordedBars.entries()) {
    const start = bar * beats;
    const mainDrums = { kick: [] as Hit[], snare: [] as Hit[] };
    const barHits = new Map<string, Hit>();
    for (const [position, instrument, gain] of recorded) {
      const nearQuarter = Math.abs(position - Math.round(position)) < 0.125;
      if (nearQuarter && (instrument === "kick" || instrument === "snare")) {
        mainDrums[instrument].push([position, instrument, gain]);
        continue;
      }
      const sourceStep = Math.round(position * 4);
      const cymbalEighth = isCymbal(instrument) && sourceStep % 2 === 0;
      const grid = cymbalEighth ? spacing : spacing / 2;
      const targetStep = Math.min(
        beats / grid - 1,
        Math.round((sourceStep * beats) / (quarterPerBar * grid * 4))
      );
      const pulse = targetStep * grid;
      const offset = cymbalEighth
        ? 0
        : (position - sourceStep / 4) * spacing * 2;
      const target = Math.max(0, Math.min(beats - 0.001, pulse + offset));
      const key = `${pulse}:${instrument}`;
      if ((barHits.get(key)?.[2] ?? 0) < gain)
        barHits.set(key, [start + target, instrument, gain]);
    }
    for (const instrument of ["kick", "snare"] as const) {
      const recordedAccents = mainDrums[instrument];
      const fallback = original.hits.find((hit) => hit[1] === instrument);
      for (const [index, beat] of accents[instrument].entries()) {
        const recordedIndex = Math.floor(
          (index * recordedAccents.length) / accents[instrument].length
        );
        const hit = recordedAccents[recordedIndex] ?? fallback;
        if (hit)
          barHits.set(`${beat}:${instrument}`, [
            start + beat,
            instrument,
            hit[2]
          ]);
      }
    }
    hits.push(...barHits.values());
  }
  return fillEighthCymbals(
    { beats: beats * bars, hits },
    spacing,
    timekeepingHit
  );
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

// Build a score-only ride from the recorded cymbal wash and a short stick
// strike. Keep the Yamaha metronome kit and its loop mixer unchanged.
function ridePcm() {
  const wash = stereoHit("cymbal");
  const stick = stereoHit("hat");
  const pcm = new Uint8Array(wash.length * 2);
  const view = new DataView(pcm.buffer);
  for (let i = 0; i < wash.length; i += 2) {
    const t = i / (2 * rate);
    const phase = 2 * Math.PI * t;
    const ping =
      380 *
      Math.exp(-17 * t) *
      (Math.sin(phase * 2263) +
        0.68 * Math.sin(phase * 3491) +
        0.4 * Math.sin(phase * 5147));
    const decay = 0.82 * Math.exp(-1.1 * t);
    const attack = 0.75 * Math.exp(-38 * t);
    for (let c = i; c < i + 2; c++) {
      const sample = wash[c] * decay + (stick[c] ?? 0) * attack + ping;
      view.setInt16(
        c * 2,
        Math.max(-32768, Math.min(32767, Math.round(sample))),
        true
      );
    }
  }
  return pcm;
}

type ScoreInstrument = Instrument | "ride";
// Keep one mix level per instrument, even with the vocal track boosted.
// A slider sweep must not retain a copy of the kit for every volume.
const hitWaves = new Map<ScoreInstrument, { volume: number; wave: string }>();

export function yamahaHitWave(instrument: ScoreInstrument, volume = 100) {
  const cached = hitWaves.get(instrument);
  if (cached?.volume === volume) return cached.wave;
  const pcm =
    instrument === "ride" ? ridePcm() : decodeAudioAsset(hits[instrument]);
  const bytes = new Uint8Array(44 + pcm.length);
  const wav = new DataView(bytes.buffer);
  bytes.set([82, 73, 70, 70], 0); // RIFF
  bytes.set([87, 65, 86, 69, 102, 109, 116, 32], 8); // WAVEfmt
  bytes.set([100, 97, 116, 97], 36); // data
  wav.setUint32(4, bytes.length - 8, true);
  wav.setUint32(16, 16, true);
  wav.setUint16(20, 1, true);
  wav.setUint16(22, 2, true);
  wav.setUint32(24, rate, true);
  wav.setUint32(28, rate * 4, true);
  wav.setUint16(32, 4, true);
  wav.setUint16(34, 16, true);
  wav.setUint32(40, pcm.length, true);
  bytes.set(pcm, 44);
  if (volume !== 100)
    for (let i = 44; i < bytes.length; i += 2)
      wav.setInt16(i, Math.round((wav.getInt16(i, true) * volume) / 100), true);
  const wave = fromByteArray(bytes);
  hitWaves.set(instrument, { volume, wave });
  return wave;
}

export async function prepareScoreDrum(
  lane: number,
  signal?: AbortSignal,
  volume = 100
) {
  if (signal?.aborted) return;
  const key = drumScoreKey(lane, volume);
  if (
    performanceAudio.preparedFingeringSupported &&
    (await performanceAudio.prepareFingering(key, "", signal))
  )
    return;
  if (signal?.aborted) return;
  const wave = yamahaHitWave(TAB_DRUMS[lane].sample, volume);
  if (!performanceAudio.preparedFingeringSupported) {
    performanceAudio.prepareGuitar(key, wave);
    return;
  }
  if (
    !(await performanceAudio.prepareFingering(key, wave, signal)) &&
    !signal?.aborted
  )
    throw new Error("Drum preparation failed");
}

function* renderYamahaGroove(
  groove: Groove,
  beatMs: number,
  guitarMix: boolean,
  legacy?: LegacyPlayback,
  meter: PlaybackMeter = "4/4",
  beats = Number(meter.split("/")[0]),
  loopOffset = 0
): Generator<void, string> {
  const meterKey = `${meter}:${beats}`;
  const pattern = yamahaPattern(groove, meter, beats);
  const seconds = (pattern.beats * beatMs) / 1000;
  // A full slow phrase can exceed the native bridge's 8 MB base64 limit.
  const outputRate = Math.min(rate, Math.floor(1_480_000 / seconds));
  const frames = Math.round(seconds * outputRate);
  const playbackKey = legacy
    ? `${legacy.offset}:${legacy.beatsPerBar}:${legacy.accent ? legacy.barPhase : "-"}`
    : String(loopOffset);
  if (
    lastLoop?.groove === groove &&
    lastLoop.meterKey === meterKey &&
    lastLoop.frames === frames &&
    lastLoop.outputRate === outputRate &&
    lastLoop.guitarMix === guitarMix &&
    lastLoop.playbackKey === playbackKey
  ) {
    return lastLoop.wave;
  }
  const mix = new Float32Array(frames * 2);
  for (const [beat, instrument, gain] of pattern.hits) {
    const start = Math.round((beat * frames) / pattern.beats);
    const pcm = stereoHit(instrument);
    if (outputRate === rate) {
      let target = (start % frames) * 2;
      for (let i = 0; i < pcm.length; i++) {
        if (target === mix.length) target = 0;
        mix[target++] += pcm[i] * gain;
      }
    } else {
      const stride = rate / outputRate;
      const sourceFrames = pcm.length / 2;
      for (let frame = 0; frame * stride < sourceFrames; frame++) {
        const source = frame * stride;
        const left = Math.floor(source);
        const right = Math.min(sourceFrames - 1, left + 1);
        const part = source - left;
        const target = ((start + frame) % frames) * 2;
        mix[target] +=
          (pcm[left * 2] * (1 - part) + pcm[right * 2] * part) * gain;
        mix[target + 1] +=
          (pcm[left * 2 + 1] * (1 - part) + pcm[right * 2 + 1] * part) * gain;
      }
    }
    yield;
  }
  if (guitarMix) {
    const markerFrames = Math.round(outputRate * 0.018);
    for (let beat = 0; beat < pattern.beats; beat++) {
      const start = Math.round((beat * frames) / pattern.beats);
      for (let i = 0; i < markerFrames; i++) {
        const time = i / outputRate;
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
      yield;
    }
  }
  // Wrap reverb and cymbal tails into the next cycle rather than cutting them at the seam.
  let peak = 32767;
  const samplesPerChunk = 16384;
  for (let start = 0; start < mix.length; start += samplesPerChunk) {
    const end = Math.min(mix.length, start + samplesPerChunk);
    for (let i = start; i < end; i++) peak = Math.max(peak, Math.abs(mix[i]));
    yield;
  }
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
  wav.setUint32(24, outputRate, true);
  wav.setUint32(28, outputRate * 4, true);
  wav.setUint16(32, 4, true);
  wav.setUint16(34, 16, true);
  wav.setUint32(40, bytes.length - 44, true);
  let index = 44;
  const firstBeat = legacy?.offset ?? loopOffset;
  const lastBeat = legacy ? pattern.beats : firstBeat + pattern.beats;
  for (let step = firstBeat; step < lastBeat; step++) {
    const beat = step % pattern.beats;
    const start = Math.round((beat * frames) / pattern.beats) * 2;
    const end = Math.round(((beat + 1) * frames) / pattern.beats) * 2;
    const accentGain =
      legacy?.accent &&
      (beat - legacy.offset + legacy.barPhase) % legacy.beatsPerBar !== 0
        ? 0.85
        : 1;
    for (let chunk = start; chunk < end; chunk += samplesPerChunk) {
      const limit = Math.min(end, chunk + samplesPerChunk);
      for (let i = chunk; i < limit; i++) {
        wav.setInt16(index, Math.round(mix[i] * scale * accentGain), true);
        index += 2;
      }
      yield;
    }
  }
  // Non-final chunks must end on complete base64 groups.
  const encoded: string[] = [];
  const bytesPerChunk = 49152;
  for (let start = 0; start < bytes.length; start += bytesPerChunk) {
    encoded.push(fromByteArray(bytes.subarray(start, start + bytesPerChunk)));
    yield;
  }
  const wave = encoded.join("");
  lastLoop = {
    groove,
    meterKey,
    frames,
    outputRate,
    guitarMix,
    playbackKey,
    wave
  };
  return wave;
}

export function yamahaGrooveWave(
  ...args: Parameters<typeof renderYamahaGroove>
) {
  return finishParser(renderYamahaGroove(...args));
}

export function prepareYamahaGrooveWave(
  signal: AbortSignal,
  ...args: Parameters<typeof renderYamahaGroove>
) {
  return finishParserAsync(renderYamahaGroove(...args), signal);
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
