import { fromByteArray, toByteArray } from "base64-js";
import { pcmWave, writePcmHeader } from "./pcm-wave";
import {
  encodeAudioBase64,
  decodeAudioAssetInChunks
} from "./audio-asset-codec";
import { finishParser, finishParserAsync } from "./cooperative-work";
import { performanceAudio } from "./performance-audio";
import { drumScoreKey, TAB_DRUMS } from "./tablature-drums";
import type { MetronomeSettings, PlaybackMeter } from "./metronome-settings";

type Kit = typeof import("../../assets/metronome/yamaha-kit-hits.json");
type Instrument = keyof Kit;
// The Play screen also loads this module for a plain click. Metro caches
// the recordings after the first drum request.
function kitHit(instrument: Instrument) {
  const kit: Kit = require("../../assets/metronome/yamaha-kit-hits.json");
  return kit[instrument];
}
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
// Keep the original cymbal bandwidth. The other recordings use the compact kit rate.
const kitRate = (instrument: Instrument) =>
  isCymbal(instrument) ? 48000 : 22050;
const decoded = new Map<Instrument, Int16Array>();
let lastLoop:
  | {
      groove: Groove;
      beatMs: number;
      meterKey: string;
      frames: number;
      outputRate: number;
      guitarMix: boolean;
      playbackKey: string;
      wave: string;
    }
  | undefined;

// Keep just the previous native rhythm while comparing patterns. Bound
// the extra base64 string and drop it when playback stops.
let previousLoop: typeof lastLoop;
const previousLoopLimit = 3 * 1024 * 1024;
export function releasePreviousGroove() {
  previousLoop = undefined;
}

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
  instrument === "hat" ||
  instrument === "hatOpen" ||
  instrument === "cymbal" ||
  instrument === "ride";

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
  const patterns: typeof import("../../assets/metronome/yamaha-groove-events.json") = require("../../assets/metronome/yamaha-groove-events.json");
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

const littleEndian = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;

function* decodeHit(instrument: Instrument) {
  const bytes = yield* decodeAudioAssetInChunks(kitHit(instrument));
  // The mixer only reads the decoded recording. Share its storage when
  // native signed samples already match the packed PCM layout.
  if (littleEndian && bytes.byteOffset % 2 === 0) {
    const pcm = new Int16Array(
      bytes.buffer,
      bytes.byteOffset,
      bytes.length / 2
    );
    decoded.set(instrument, pcm);
    return pcm;
  }
  const source = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const result = new Int16Array(bytes.length / 2);
  for (let i = 0; i < result.length; i++) {
    result[i] = source.getInt16(i * 2, true);
    if ((i & 16383) === 16383) yield;
  }
  decoded.set(instrument, result);
  return result;
}

// Keep one mix level per instrument, even with the vocal track boosted.
// A slider sweep must not retain a copy of the kit for every volume.
const hitWaves = new Map<Instrument, { volume: number; wave: string }>();

export function releaseDrumSamples(dropLoop = false) {
  // A foreground transport may already rely on its prepared loop.
  if (dropLoop) lastLoop = undefined;
  decoded.clear();
  hitWaves.clear();
  releasePreviousGroove();
}

export function yamahaHitWave(instrument: Instrument, volume = 100) {
  const cached = hitWaves.get(instrument);
  if (cached?.volume === volume) return cached.wave;
  const pcm = decoded.get(instrument) ?? finishParser(decodeHit(instrument));
  const bytes = pcmWave(pcm.length, kitRate(instrument));
  if (volume === 100 && littleEndian) {
    new Int16Array(bytes.buffer, 44).set(pcm);
  } else {
    const wav = new DataView(bytes.buffer);
    for (let i = 0; i < pcm.length; i++) {
      const sample = Math.max(
        -32768,
        Math.min(32767, Math.round((pcm[i] * volume) / 100))
      );
      wav.setInt16(44 + i * 2, sample, true);
    }
  }
  const wave = encodeAudioBase64(bytes);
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
  const sample = TAB_DRUMS[lane].sample;
  if (
    performanceAudio.preparedFingeringSupported &&
    performanceAudio.hasInstrumentFLAC &&
    kitHit(sample).startsWith("f:")
  ) {
    const ready = await performanceAudio
      .prepareFingering(
        key,
        `drum-flac:${kitRate(sample)}:${volume}:${kitHit(sample).slice(2)}`,
        signal
      )
      .catch(() => false);
    if (ready || signal?.aborted) return;
  }
  const wave = yamahaHitWave(sample, volume);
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

// Joining an existing chord clock only moves the seam of a native loop.
// Copy aligned base64 runs directly. At other tempos rotate the exact PCM
// frames, never rounding the pickup to an encoding boundary.
function* rotateLoop(wave: string, frames: number, offset: number) {
  const cut = offset * 2;
  if (!cut) return wave;
  const total = 44 + frames * 2;
  const parts: string[] = [];
  // Only the two joins can split a base64 triple across source ranges.
  const seam = new Uint8Array(3);
  let pending = 0;
  const read = (start: number, length: number) => {
    const first = Math.floor(start / 3) * 4;
    const end = Math.ceil((start + length) / 3) * 4;
    return toByteArray(wave.slice(first, end)).subarray(
      start % 3,
      (start % 3) + length
    );
  };
  for (const [from, end] of [
    [0, 44],
    [44 + cut, total],
    [44, 44 + cut]
  ]) {
    let pos = from;
    if (pending) {
      const take = Math.min(3 - pending, end - pos);
      seam.set(read(pos, take), pending);
      pos += take;
      pending += take;
      if (pending < 3) continue;
      parts.push(fromByteArray(seam));
      pending = 0;
    }
    const fullEnd = end - ((end - pos) % 3);
    if (pos % 3 === 0) {
      parts.push(wave.slice((pos / 3) * 4, (fullEnd / 3) * 4));
    } else {
      for (; pos < fullEnd; pos += 12288) {
        const length = Math.min(12288, fullEnd - pos);
        parts.push(encodeAudioBase64(read(pos, length)));
        yield;
      }
    }
    pending = end - fullEnd;
    if (pending) seam.set(read(fullEnd, pending));
  }
  if (pending) parts.push(fromByteArray(seam.subarray(0, pending)));
  // Preserve the cheap concatenation path when both ranges were aligned.
  return cut % 3 === 0 && frames % 3 === 0
    ? parts.reduce((result, part) => result + part, "")
    : parts.join("");
}

// Keep per-sample counters local instead of in the suspended generator.
function mixBlock(
  mix: Float32Array,
  target: number,
  pcm: Int16Array | Float32Array,
  frame: number,
  end: number,
  gain: number
) {
  // Keep Float32 rounding and hit order intact while sharing loop control.
  const stop = end - 7;
  while (frame < stop) {
    mix[target] += pcm[frame] * gain;
    mix[target + 1] += pcm[frame + 1] * gain;
    mix[target + 2] += pcm[frame + 2] * gain;
    mix[target + 3] += pcm[frame + 3] * gain;
    mix[target + 4] += pcm[frame + 4] * gain;
    mix[target + 5] += pcm[frame + 5] * gain;
    mix[target + 6] += pcm[frame + 6] * gain;
    mix[target + 7] += pcm[frame + 7] * gain;
    frame += 8;
    target += 8;
  }
  while (frame < end) mix[target++] += pcm[frame++] * gain;
}

function blockPeak(
  mix: Float32Array,
  start: number,
  end: number,
  peak: number
) {
  for (let i = start; i < end; i++) {
    const value = mix[i];
    if (value > peak) peak = value;
    else if (value < -peak) peak = -value;
  }
  return peak;
}

function loopTiming(beats: number, beatMs: number) {
  const seconds = (beats * beatMs) / 1000;
  // A full slow phrase can exceed the native bridge's 8 MB base64 limit.
  const outputRate = Math.min(48000, Math.floor(2_990_000 / seconds));
  const frames = Math.round(seconds * outputRate);
  if (!Number.isFinite(frames) || frames < 1)
    throw new RangeError("Invalid drum loop duration");
  return { frames, outputRate };
}

export function grooveOffsetSeconds(
  beat: number,
  beats: number,
  beatMs: number
) {
  const { frames, outputRate } = loopTiming(beats, beatMs);
  return Math.round((beat * frames) / beats) / outputRate;
}

function groovePlan(
  groove: Groove,
  beatMs: number,
  guitarMix: boolean,
  legacy?: LegacyPlayback,
  meter: PlaybackMeter = "4/4",
  beats = Number(meter.split("/")[0]),
  loopOffset = 0
) {
  const meterKey = `${meter}:${beats}`;
  const pattern = yamahaPattern(groove, meter, beats);
  const { frames, outputRate } = loopTiming(pattern.beats, beatMs);
  const playbackKey = legacy
    ? `${legacy.offset}:${legacy.beatsPerBar}:${legacy.accent ? legacy.barPhase : "-"}`
    : String(loopOffset);
  return {
    groove,
    beatMs,
    guitarMix,
    legacy,
    meterKey,
    pattern,
    frames,
    outputRate,
    loopOffset,
    playbackKey
  };
}
type GroovePlan = ReturnType<typeof groovePlan>;

function* cachedGroove(plan: GroovePlan) {
  const {
    groove,
    guitarMix,
    legacy,
    meterKey,
    pattern,
    frames,
    outputRate,
    loopOffset,
    playbackKey
  } = plan;
  if (
    !legacy &&
    previousLoop?.groove === groove &&
    previousLoop.meterKey === meterKey &&
    previousLoop.frames === frames &&
    previousLoop.outputRate === outputRate &&
    previousLoop.guitarMix === guitarMix &&
    previousLoop.playbackKey === playbackKey
  ) {
    const hit = previousLoop;
    previousLoop =
      lastLoop && lastLoop.wave.length <= previousLoopLimit
        ? lastLoop
        : undefined;
    lastLoop = hit;
    return hit.wave;
  }
  if (
    lastLoop?.groove === groove &&
    lastLoop.meterKey === meterKey &&
    lastLoop.frames === frames &&
    lastLoop.outputRate === outputRate &&
    lastLoop.guitarMix === guitarMix
  ) {
    if (lastLoop.playbackKey === playbackKey) return lastLoop.wave;
    if (!legacy && !lastLoop.playbackKey.includes(":")) {
      const cached = lastLoop;
      const previous = Math.round(
        (Number(cached.playbackKey) * frames) / pattern.beats
      );
      const next = Math.round((loopOffset * frames) / pattern.beats);
      const wave = yield* rotateLoop(
        cached.wave,
        frames,
        (next - previous + frames) % frames
      );
      lastLoop = { ...cached, playbackKey, wave };
      return wave;
    }
  }
}

function* renderYamahaGroove(...args: Parameters<typeof groovePlan>) {
  const plan = groovePlan(...args);
  return (yield* cachedGroove(plan)) ?? (yield* mixGroove(plan));
}

function* drumEvents({
  pattern,
  frames
}: GroovePlan): Generator<[Instrument, number, number, number]> {
  const closures = pattern.hits
    .filter(([, name]) => name === "hat")
    .map(([beat]) => beat)
    .sort((a, b) => a - b);
  for (const [beat, instrument, gain] of pattern.hits) {
    const start = Math.round((beat * frames) / pattern.beats);
    let close = -1;
    if (instrument === "hatOpen" && closures.length) {
      const next =
        closures.find((position) => position > beat) ??
        closures[0] + pattern.beats;
      close = Math.round((next * frames) / pattern.beats) - start;
    }
    yield [instrument, start, close, gain];
  }
}

function* mixGroove(plan: GroovePlan) {
  const { guitarMix, legacy, pattern, frames, outputRate, loopOffset } = plan;
  const mix = new Float32Array(frames);
  const { floor, min, round } = Math;
  // Resample a recording once per loop, even when a groove repeats it hundreds of times.
  const converted = new Map<Instrument, Float32Array>();
  const fade = Math.round(outputRate * 0.025);
  for (const [instrument, start, closure, gain] of drumEvents(plan)) {
    const original = decoded.get(instrument) ?? (yield* decodeHit(instrument));
    const stride = kitRate(instrument) / outputRate;
    let pcm: Float32Array | Int16Array = original;
    if (stride !== 1) {
      let buffer = converted.get(instrument);
      if (!buffer) {
        buffer = new Float32Array(Math.ceil(original.length / stride));
        for (let frame = 0; frame < buffer.length; frame++) {
          const source = frame * stride;
          const left = floor(source);
          const right = min(original.length - 1, left + 1);
          buffer[frame] =
            original[left] +
            (original[right] - original[left]) * (source - left);
          if ((frame & 32767) === 32767) yield;
        }
        converted.set(instrument, buffer);
      }
      pcm = buffer;
    }
    const close = closure < 0 ? pcm.length : closure;
    const length = min(pcm.length, close + fade);
    let target = start % frames;
    // Stop each run at the loop seam or the start of the hi-hat fade.
    // The common mixing path needs no per-sample wrap or envelope checks.
    for (let frame = 0; frame < length; ) {
      if (target === frames) target = 0;
      const end = min(length, frame + frames - target, frame + 16384);
      const dryEnd = min(end, close);
      if (frame < dryEnd) {
        mixBlock(mix, target, pcm, frame, dryEnd, gain);
        target += dryEnd - frame;
        frame = dryEnd;
      }
      while (frame < end) {
        const level = Math.cos(((frame - close) * Math.PI) / (2 * fade)) ** 2;
        mix[target++] += pcm[frame++] * level * gain;
      }
      yield;
    }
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
        mix[(start + i) % frames] += level;
      }
      yield;
    }
  }
  // Wrap reverb and cymbal tails into the next cycle rather than cutting them at the seam.
  let peak = 32767;
  const samplesPerChunk = 16384;
  for (let start = 0; start < mix.length; start += samplesPerChunk) {
    const end = Math.min(mix.length, start + samplesPerChunk);
    peak = blockPeak(mix, start, end, peak);
    yield;
  }
  const scale = 32767 / peak;
  const firstFrame = Math.round(
    ((legacy?.offset ?? 0) * frames) / pattern.beats
  );
  // Reuse one block across beats. Full blocks end on base64 triples so
  // padding is added only to the final partial block.
  const encoded: string[] = [];
  const bytes = new Uint8Array(12288);
  writePcmHeader(bytes, (frames - firstFrame) * 2, outputRate, 1);
  const samples = littleEndian ? new Int16Array(bytes.buffer) : undefined;
  const wav = new DataView(bytes.buffer);
  let index = 44;
  const firstBeat = legacy?.offset ?? loopOffset;
  const lastBeat = legacy ? pattern.beats : firstBeat + pattern.beats;
  for (let step = firstBeat; step < lastBeat; step++) {
    const beat = step % pattern.beats;
    const start = Math.round((beat * frames) / pattern.beats);
    const end = Math.round(((beat + 1) * frames) / pattern.beats);
    const accentGain =
      legacy?.accent &&
      (beat - legacy.offset + legacy.barPhase) % legacy.beatsPerBar !== 0
        ? 0.85
        : 1;
    for (let chunk = start; chunk < end; ) {
      const limit = Math.min(end, chunk + (bytes.length - index) / 2);
      if (samples) {
        let out = index / 2;
        for (let i = chunk; i < limit; i++)
          samples[out++] = round(mix[i] * scale * accentGain);
      } else {
        for (let i = chunk; i < limit; i++)
          wav.setInt16(
            index + (i - chunk) * 2,
            round(mix[i] * scale * accentGain),
            true
          );
      }
      index += (limit - chunk) * 2;
      chunk = limit;
      if (index === bytes.length) {
        encoded.push(encodeAudioBase64(bytes));
        index = 0;
        yield;
      }
    }
  }
  if (index) encoded.push(encodeAudioBase64(bytes.subarray(0, index)));
  yield;
  return saveLoop(plan, encoded.join(""));
}

function saveLoop(plan: GroovePlan, wave: string) {
  const {
    legacy,
    groove,
    beatMs,
    meterKey,
    frames,
    outputRate,
    guitarMix,
    playbackKey
  } = plan;
  previousLoop =
    !legacy &&
    lastLoop &&
    !lastLoop.playbackKey.includes(":") &&
    lastLoop.groove !== groove &&
    lastLoop.beatMs === beatMs &&
    lastLoop.meterKey === meterKey &&
    lastLoop.outputRate === outputRate &&
    lastLoop.guitarMix === guitarMix &&
    lastLoop.wave.length <= previousLoopLimit
      ? lastLoop
      : undefined;
  lastLoop = {
    groove,
    beatMs,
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

export async function prepareYamahaGrooveWave(
  signal: AbortSignal,
  ...args: Parameters<typeof groovePlan>
) {
  const plan = groovePlan(...args);
  const cached = await finishParserAsync(
    cachedGroove(plan),
    signal,
    false,
    undefined,
    10
  );
  if (cached) return cached;
  if (
    !plan.legacy &&
    !plan.guitarMix &&
    !plan.loopOffset &&
    performanceAudio.mixDrums &&
    !signal.aborted
  ) {
    const instruments: Instrument[] = [];
    const events = Array.from(
      drumEvents(plan),
      ([name, start, close, gain]) => {
        let index = instruments.indexOf(name);
        if (index < 0) index = instruments.push(name) - 1;
        return [index, start, close, gain];
      }
    );
    const samples = instruments.map((name) => ({
      rate: kitRate(name),
      data: kitHit(name).slice(2)
    }));
    const wave = await performanceAudio.mixDrums(
      { frames: plan.frames, rate: plan.outputRate, samples, events },
      signal
    );
    if (
      !signal.aborted &&
      wave &&
      wave.length === 4 * Math.ceil((44 + 2 * plan.frames) / 3)
    )
      return saveLoop(plan, wave);
  }
  // Older builds and unsupported formats retain interruptible rendering.
  return finishParserAsync(mixGroove(plan), signal, false, undefined, 10);
}

// A running chord clock cannot wait for an async render at its next beat.
// Warm the same iterator that the deadline can finish synchronously. Aborting
// the background waiter resumes its cleanup only after this JS turn.
export function preloadYamahaGrooveWave(
  ...args: Parameters<typeof renderYamahaGroove>
) {
  const work = renderYamahaGroove(...args);
  const controller = new AbortController();
  let ready = false;
  void finishParserAsync(work, controller.signal, true, undefined, 10).then(
    () => {
      ready = true;
    },
    (error) => {
      if (!controller.signal.aborted)
        console.warn("Could not preload drum pickup", error);
    }
  );
  return {
    get ready() {
      return ready;
    },
    cancel: () => controller.abort(),
    finish: () => {
      controller.abort();
      finishParser(work);
    }
  };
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
