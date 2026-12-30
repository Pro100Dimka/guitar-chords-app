import { Platform, Vibration } from "react-native";
import {
  audioAssetBase64,
  encodeAudioBase64,
  decodeAudioAsset,
  decodeAudioAssetInChunks
} from "./audio-asset-codec";
import {
  backgroundTurn,
  finishParser,
  finishParserAsync
} from "./cooperative-work";
import { performanceAudio } from "./performance-audio";
import {
  metronomeBeatMs,
  metronomeDivision,
  metronomeAccentBeats,
  type PlaybackMeter,
  type MetronomeSettings
} from "./metronome-settings";
import {
  preloadYamahaGrooveWave,
  grooveOffsetSeconds,
  prepareYamahaGrooveWave,
  releaseDrumSamples,
  releasePreviousGroove,
  yamahaGrooveWave,
  yamahaHitMask,
  yamahaPattern
} from "./yamaha-groove";

const woodKeys = [
  "metronome:wood:sub",
  "metronome:wood:beat",
  "metronome:wood:accent"
];
const sampleCache = new Map<string, string>();
export type MetronomeVoice = {
  standalone?: boolean;
  guitarMix?: boolean;
  prepared?: Set<string>;
  onDrumHit?: (beat: number, part: "beat" | "offbeat", hits?: number) => void;
};
let activeVoice: MetronomeVoice | undefined;
let freePlayRun: { voice: MetronomeVoice; cancel: () => void } | undefined;
let drumTimers: ReturnType<typeof setTimeout>[] = [];
let grooveStart:
  | {
      key: string;
      pulse: number;
      offset: number;
      beatMs: number;
      pattern: ReturnType<typeof yamahaPattern>;
      lights?: Map<number, number>[];
    }
  | undefined;
let clickLoopKey: string | undefined;
// Zero is a running, muted loop. Only undefined means stopped.
let nativeGrooveGain: number | undefined;
let guitarClickOwner: MetronomeVoice | undefined;
let legacyLoop:
  | {
      voice: number;
      cycle: number;
      volume: number;
      accent: boolean;
      beatsPerBar: number;
    }
  | undefined;

function scheduleDrumHit(
  controller: MetronomeVoice,
  delay: number,
  play: () => void
) {
  if (delay <= 0) return;
  drumTimers.push(
    setTimeout(() => {
      if (activeVoice === controller) play();
    }, delay)
  );
}

function clearDrumTimers() {
  drumTimers.forEach((timer) => clearTimeout(timer));
  drumTimers = [];
}

function updateNativeGroove(gain: number, haptics: number) {
  if (gain === nativeGrooveGain && !haptics) return;
  performanceAudio.updateDrumGroove(gain, haptics);
  nativeGrooveGain = gain;
}

function stopNativeDrums() {
  if (nativeGrooveGain === undefined) return;
  performanceAudio.stopDrumGroove();
  nativeGrooveGain = undefined;
  clickLoopKey = undefined;
}

function stopLegacyLoop() {
  if (!legacyLoop) return;
  performanceAudio.stopGuitarString(legacyLoop.voice);
  legacyLoop = undefined;
}

function prepareSample(key: string, wave: string, voice?: MetronomeVoice) {
  if (voice?.prepared?.has(key)) return;
  performanceAudio.prepareGuitar(key, wave);
  if (voice) (voice.prepared ??= new Set()).add(key);
}

function prepareWood(
  kind: number,
  voice?: MetronomeVoice,
  clearAttack = false
) {
  const { key, wave } = woodSample(kind, clearAttack);
  prepareSample(key, wave, voice);
  return key;
}

function woodSample(kind: number, clearAttack: boolean) {
  const key = clearAttack ? `${woodKeys[kind]}:guitar-click` : woodKeys[kind];
  const cached = sampleCache.get(key);
  if (cached) return { key, wave: cached };
  const rate = performanceAudio.sampleRate || 44100;
  const frames = Math.round(rate * 0.032);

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
  const frequency = clearAttack
    ? [900, 1350, 1800][kind]
    : [640, 770, 1050][kind];
  const peak = clearAttack ? [0.3, 0.43, 0.5][kind] * 32767 : 13000;
  for (let i = 0; i < frames; i++) {
    const time = i / rate;
    const phase = 2 * Math.PI * frequency * time;
    const tone = clearAttack
      ? Math.sin(phase)
      : Math.sin(phase) * 0.7 + Math.sin(phase * 1.78) * 0.24;
    const onset = clearAttack ? 1 - Math.exp(-3000 * time) : 1;
    const envelope =
      onset * Math.exp(-time * (clearAttack ? 180 : 135)) * (1 - i / frames);
    wav.setInt16(44 + i * 2, Math.round(tone * envelope * peak), true);
  }
  const wave = encodeAudioBase64(bytes);
  sampleCache.set(key, wave);
  return { key, wave };
}

function electricClickForGuitar(wave: string) {
  const source = decodeAudioAsset(wave);
  const input = new DataView(
    source.buffer,
    source.byteOffset,
    source.byteLength
  );
  const channels = input.getUint16(22, true);
  const rate = input.getUint32(24, true);
  const frameBytes = channels * 2;
  const frames = Math.floor((source.length - 44) / frameBytes);
  let start = 0;
  while (start < Math.min(frames, rate * 0.08)) {
    if (Math.abs(input.getInt16(44 + start * frameBytes, true)) >= 768) break;
    start++;
  }
  start = Math.max(0, start - Math.round(rate * 0.002));
  const length = Math.min(frames - start, Math.round(rate * 0.06));
  const output = new Uint8Array(44 + length * frameBytes);
  output.set(source.subarray(0, 44));
  const wav = new DataView(output.buffer);
  wav.setUint32(4, output.length - 8, true);
  wav.setUint32(40, length * frameBytes, true);
  const fadeIn = rate * 0.002;
  const fadeOut = rate * 0.023;
  for (let i = 0; i < length; i++) {
    const envelope = Math.min(1, i / fadeIn, (length - i - 1) / fadeOut);
    for (let channel = 0; channel < channels; channel++) {
      const value = input.getInt16(
        44 + (start + i) * frameBytes + channel * 2,
        true
      );
      wav.setInt16(
        44 + i * frameBytes + channel * 2,
        Math.round(value * envelope),
        true
      );
    }
  }
  return encodeAudioBase64(output);
}

function electricSample(sample: "accent" | "beat") {
  const recordings: typeof import("../../assets/metronome/recorded-electric.json") = require("../../assets/metronome/recorded-electric.json");
  return recordings[sample];
}

function prepareElectric(kind: number, voice?: MetronomeVoice) {
  const sample = kind === 2 ? "accent" : "beat";
  const key = `metronome:wood:${voice?.guitarMix ? "guitar" : "recorded"}-${sample}`;
  let wave = sampleCache.get(key);
  if (!wave) {
    wave = voice?.guitarMix
      ? electricClickForGuitar(electricSample(sample))
      : audioAssetBase64(electricSample(sample));
    sampleCache.set(key, wave);
  }
  prepareSample(key, wave, voice);
  return key;
}

function playDrumPulse(
  settings: MetronomeSettings,
  pulse: number,
  kind: number,
  beatsPerBar: number,
  controller: MetronomeVoice,
  beatMs: number,
  latenessMs: number,
  meter: PlaybackMeter
) {
  const voice = performanceAudio.hasMetronomeVoice
    ? 6
    : controller.standalone
      ? 0
      : null;
  if (voice === null) {
    performanceAudio.metronomeBeat(kind, settings.volume);
    return;
  }
  const groove = settings.groove;
  const grooveKey = `${groove}:${meter}:${beatsPerBar}`;
  const restart =
    grooveStart?.key !== grooveKey ||
    grooveStart.beatMs !== beatMs ||
    pulse < grooveStart.pulse;
  if (restart || !grooveStart) {
    const pattern = yamahaPattern(groove, meter, beatsPerBar);
    grooveStart = {
      key: grooveKey,
      pulse,
      offset: pulse % pattern.beats,
      beatMs,
      pattern
    };
    controller.prepared?.clear();
  }
  const grooveBeat = grooveStart.offset + pulse - grooveStart.pulse;
  const gain = settings.volume * (settings.accent && kind !== 2 ? 0.85 : 1);
  const haptics = settings.vibration ? (kind === 2 ? 0.82 : 0.48) : 0;
  const pattern = grooveStart.pattern;
  const beat = grooveBeat % pattern.beats;
  if (performanceAudio.drumGrooveLoopSupported) {
    if (restart || nativeGrooveGain === undefined) {
      const seek = performanceAudio.startDrumGrooveAt;
      const wave = yamahaGrooveWave(
        groove,
        beatMs,
        Boolean(controller.guitarMix),
        undefined,
        meter,
        beatsPerBar,
        seek ? 0 : beat
      );
      // As in the iOS player, retain the attack for small scheduling jitter.
      // Longer stalls must not shift every following beat away from the chords.
      const late = latenessMs > 25 ? latenessMs / 1000 : 0;
      if (seek && (beat || late))
        seek(
          wave,
          gain,
          grooveOffsetSeconds(beat, pattern.beats, beatMs) + late
        );
      else performanceAudio.startDrumGroove(wave, gain);
      nativeGrooveGain = gain;
    }
    updateNativeGroove(gain, haptics);
  } else {
    const cycle = Math.floor(grooveBeat / pattern.beats);
    if (
      restart ||
      legacyLoop?.cycle !== cycle ||
      legacyLoop.volume !== settings.volume ||
      legacyLoop.accent !== settings.accent ||
      legacyLoop.beatsPerBar !== beatsPerBar
    ) {
      if (settings.volume > 0) {
        const barPhase = pulse % beatsPerBar;
        const guitarMix = Boolean(controller.guitarMix);
        const wave = yamahaGrooveWave(
          groove,
          beatMs,
          guitarMix,
          {
            offset: beat,
            beatsPerBar,
            barPhase,
            accent: settings.accent
          },
          meter,
          beatsPerBar
        );
        const key = `metronome:wood:yamaha-loop:${groove}:${beatMs}:${guitarMix}:${beat}:${beatsPerBar}:${settings.accent ? barPhase : "-"}${meter === "4/4" ? "" : `:${meter}`}`;
        performanceAudio.prepareGuitar(key, wave);
        performanceAudio.dynamicGuitarString(
          key,
          voice,
          settings.volume,
          haptics
        );
      } else {
        stopLegacyLoop();
        if (haptics && Platform.OS === "android")
          Vibration.vibrate(kind === 2 ? 25 : 14);
      }
      legacyLoop = {
        voice,
        cycle,
        volume: settings.volume,
        accent: settings.accent,
        beatsPerBar
      };
    } else if (haptics && Platform.OS === "android") {
      Vibration.vibrate(kind === 2 ? 25 : 14);
    }
  }
  if (!controller.onDrumHit) return;
  if (!grooveStart.lights) {
    const lights = Array.from(
      { length: pattern.beats },
      () => new Map<number, number>()
    );
    for (const [position, instrument] of pattern.hits) {
      const beatLights = lights[Math.floor(position)];
      beatLights.set(
        position,
        (beatLights.get(position) ?? 0) | yamahaHitMask(instrument)
      );
    }
    grooveStart.lights = lights;
  }
  for (const [position, hits] of grooveStart.lights[beat]) {
    const delay = (position - beat) * beatMs - latenessMs;
    const light = () =>
      controller.onDrumHit?.(
        beat,
        position === beat ? "beat" : "offbeat",
        hits
      );
    if (delay <= 0) light();
    else scheduleDrumHit(controller, delay, light);
  }
}

export function prepareMetronomeSounds(
  voice: MetronomeVoice,
  { sound, vibration }: Pick<MetronomeSettings, "sound" | "vibration">
) {
  if (voice.standalone || performanceAudio.hasMetronomeVoice) {
    voice.prepared?.clear();
    // A standalone native loop plays a complete bar. Oversized bars still
    // prepare each required sample on demand in playMetronomeSound.
    if (!voice.standalone || !performanceAudio.drumGrooveLoopSupported) {
      // Clear clicks refresh their own short sample at the attack. Drums
      // use the groove bank, independent of both individual click banks.
      if (sound === "wood") {
        woodKeys.forEach((_, kind) => prepareWood(kind, voice));
      } else if (sound === "electric") {
        prepareElectric(1, voice);
        prepareElectric(2, voice);
      }
    }
    if (vibration) performanceAudio.prepareGuitarHaptics();
  }
}

export function prepareDrumLoop(
  settings: Pick<MetronomeSettings, "groove" | "accent"> & {
    meter: PlaybackMeter;
  },
  beatMs: number,
  beats: number,
  signal: AbortSignal
) {
  return prepareYamahaGrooveWave(
    signal,
    settings.groove,
    beatMs,
    false,
    performanceAudio.drumGrooveLoopSupported
      ? undefined
      : { offset: 0, beatsPerBar: beats, barPhase: 0, accent: settings.accent },
    settings.meter,
    beats
  );
}

function playMetronomeSound(
  kind: number,
  volume: number,
  sound: MetronomeSettings["sound"],
  vibration: boolean,
  controller: MetronomeVoice
) {
  const voice = performanceAudio.hasMetronomeVoice
    ? 6
    : controller.standalone
      ? 0
      : null;
  if (sound === "click" && voice === 6) {
    if (volume > 0 || vibration) {
      // Refresh this short PCM click so chord cache eviction never skips a beat.
      const key = prepareWood(kind, undefined, true);
      performanceAudio.dynamicGuitarString(
        key,
        voice,
        volume,
        vibration ? (kind === 2 ? 0.82 : 0.48) : 0
      );
    }
    return;
  }
  if (sound === "click" || voice === null)
    performanceAudio.metronomeBeat(kind, volume);
  if (voice !== null && ((sound !== "click" && volume > 0) || vibration)) {
    let key = woodKeys[kind];
    if (sound === "electric") {
      key = prepareElectric(kind, controller);
    } else {
      prepareWood(kind, controller);
    }
    performanceAudio.dynamicGuitarString(
      key,
      voice,
      sound === "click"
        ? 0
        : sound === "electric"
          ? volume
          : volume * [0.54, 0.76, 1][kind],
      vibration ? (kind === 2 ? 0.82 : 0.48) : 0
    );
  }
}

const electricSamples = new Map<string, Uint8Array>();
function* electricPcm(sample: "accent" | "beat") {
  let bytes = electricSamples.get(sample);
  if (!bytes) {
    // Tempo changes can interrupt a cold preload during the first sample.
    bytes = yield* decodeAudioAssetInChunks(electricSample(sample), 8192);
    electricSamples.set(sample, bytes);
  }
  return bytes;
}

// Render one bar once. Native playback then owns every onset, including
// subdivisions and custom accents, even while JS is processing a strum.
function clickPulse(settings: MetronomeSettings, pulse: number, beats: number) {
  const division = metronomeDivision(settings);
  const beat = Math.floor(pulse / division) % beats;
  const accents = metronomeAccentBeats(settings);
  const accented = settings.accent && accents.some((n) => n === beat + 1);
  const kind = pulse % division !== 0 ? 0 : accented ? 2 : 1;
  const gain =
    settings.accentBeats && settings.accent && accents.length && !accented
      ? 0.72
      : 1;
  return { kind, gain };
}

let cachedClick: { key: string; wave: string } | undefined;
let pendingClick:
  | {
      key: string;
      controller: AbortController;
      work: ReturnType<typeof renderClickLoop>;
    }
  | undefined;

export function releaseMetronomePreviews(background: boolean) {
  const idle = background && !activeVoice && !freePlayRun;
  releaseDrumSamples(idle);
  if (!idle) return;
  pendingClick?.controller.abort();
  pendingClick = undefined;
  cachedClick = undefined;
  electricSamples.clear();
  sampleCache.clear();
}

function clickKey(settings: MetronomeSettings, beats: number, beatMs: number) {
  return [
    settings.sound,
    beatMs,
    beats,
    metronomeDivision(settings),
    settings.accent,
    settings.accentBeats?.join(",") ?? "-"
  ].join(":");
}

// Keep at most one bar. Wait for tempo scrolling to settle before encoding it.
export function preloadClick(
  settings: MetronomeSettings,
  beats: number,
  beatMs: number
) {
  if (!performanceAudio.drumGrooveLoopSupported || settings.sound === "drums")
    return;
  const key = clickKey(settings, beats, beatMs);
  if (cachedClick?.key === key) return;
  let controller: AbortController | undefined;
  const timer = setTimeout(() => {
    if (cachedClick?.key === key) return;
    pendingClick?.controller.abort();
    controller = new AbortController();
    const work = renderClickLoop(settings, 0, beats, beatMs, key);
    pendingClick = { key, controller, work };
    const { signal } = controller;
    void finishParserAsync(work, signal, false, backgroundTurn)
      .catch((error) => {
        if (!signal.aborted) console.warn("Could not preload click", error);
      })
      .finally(() => {
        if (pendingClick?.work === work) pendingClick = undefined;
      });
  }, 120);
  return () => {
    clearTimeout(timer);
    controller?.abort();
  };
}

function* renderClickLoop(
  settings: MetronomeSettings,
  pulse: number,
  beats: number,
  beatMs: number,
  cacheKey?: string
) {
  const division = metronomeDivision(settings);
  const count = beats * division;
  const samples: Uint8Array[] = [];
  for (let kind = 0; kind < woodKeys.length; kind++) {
    const sample =
      settings.sound === "electric"
        ? yield* electricPcm(kind === 2 ? "accent" : "beat")
        : decodeAudioAsset(woodSample(kind, settings.sound === "click").wave);
    samples.push(sample);
    yield;
  }
  const header = samples[0].slice(0, 44);
  const format = new DataView(header.buffer);
  const rate = format.getUint32(24, true);
  const stride = format.getUint16(32, true);
  const frame = (i: number) =>
    Math.round((i * rate * beatMs) / (1000 * division));
  const size = frame(count) * stride;
  if (size + 44 > 6000000) return;
  format.setUint32(4, size + 36, true);
  format.setUint32(40, size, true);
  // Keep only one click plus the WAV header and at most two carry bytes.
  // Silent gaps can be emitted as complete base64 quartets.
  const bytes = new Uint8Array(Math.max(...samples.map((s) => s.length)) + 2);
  bytes.set(header);
  const output = new DataView(bytes.buffer);
  const chunks: string[] = [];
  let used = header.length;
  const fade = Math.round(rate * 0.004);
  // Identical pulses can share the encoded audio and gap within this bar.
  // Fractional tempos can change the frame count by one. Base64 also
  // depends on the zero, one or two pending bytes from the previous pulse.
  const pulses = new Map<string, { chunks: string[]; tail: Uint8Array }>();
  for (let i = 0; i < count; i++) {
    const { kind, gain } = clickPulse(settings, pulse + i, beats);
    const level =
      gain * (settings.sound === "wood" ? [0.54, 0.76, 1][kind] : 1);
    const source = samples[kind];
    const start = frame(i);
    const available = frame(i + 1) - start;
    const sample = source === samples[0] ? 0 : kind;
    const key = i
      ? `${sample}:${level}:${available}:${used}:${used ? bytes[0] : 0}:${used === 2 ? bytes[1] : 0}`
      : "";
    const previous = pulses.get(key);
    if (previous) {
      chunks.push(...previous.chunks);
      bytes.set(previous.tail);
      used = previous.tail.length;
      continue;
    }
    const firstChunk = chunks.length;
    const input = new DataView(source.buffer, source.byteOffset, source.length);
    const length = Math.min((source.length - 44) / stride, available);
    // At unity gain only the fade can change the source PCM.
    const unchanged =
      level === 1 ? Math.max(0, Math.min(length, available - fade)) : 0;
    if (unchanged)
      bytes.set(source.subarray(44, 44 + unchanged * stride), used);
    for (let j = unchanged; j < length; j++) {
      if ((j & 2047) === 0) yield;
      const scale = level * Math.min(1, (available - j - 1) / fade);
      for (let ch = 0; ch < stride; ch += 2) {
        const value = input.getInt16(44 + j * stride + ch, true);
        output.setInt16(
          used + j * stride + ch,
          Math.round(value * scale),
          true
        );
      }
    }
    used += length * stride;
    let silence = (available - length) * stride;
    const pad = Math.min(silence, (3 - (used % 3)) % 3);
    bytes.fill(0, used, used + pad);
    used += pad;
    silence -= pad;
    const complete = used - (used % 3);
    // Every complete block ends on a base64 triple, including across yields.
    for (let offset = 0; offset < complete; offset += 12288) {
      chunks.push(
        encodeAudioBase64(
          bytes.subarray(offset, Math.min(offset + 12288, complete))
        )
      );
      yield;
    }
    bytes.copyWithin(0, complete, used);
    used -= complete;
    if (silence) {
      chunks.push("AAAA".repeat(Math.floor(silence / 3)));
      used = silence % 3;
      bytes.fill(0, 0, used);
    }
    if (key)
      pulses.set(key, {
        chunks: chunks.slice(firstChunk),
        tail: bytes.slice(0, used)
      });
  }
  if (used) chunks.push(encodeAudioBase64(bytes.subarray(0, used)));
  const wave = chunks.join("");
  if (cacheKey) cachedClick = { key: cacheKey, wave };
  return wave;
}

function clickLoopWave(
  settings: MetronomeSettings,
  pulse: number,
  beats: number,
  beatMs: number,
  key?: string
) {
  if (key && cachedClick?.key === key) return cachedClick.wave;
  if (
    key &&
    pendingClick?.key === key &&
    !pendingClick.controller.signal.aborted
  ) {
    // Play takes over the same iterator before the queued turn can resume.
    const { controller, work } = pendingClick;
    pendingClick = undefined;
    controller.abort();
    return finishParser(work);
  }
  return finishParser(renderClickLoop(settings, pulse, beats, beatMs, key));
}

export function playMetronomePulse(
  settings: MetronomeSettings,
  pulse: number,
  beats: number,
  voice: MetronomeVoice,
  beatMs = metronomeBeatMs(settings),
  latenessMs = 0,
  meter: PlaybackMeter = settings.meter
) {
  const division = metronomeDivision(settings);
  const main = pulse % division === 0;
  if (activeVoice && activeVoice !== voice) stopMetronomeSounds(activeVoice);
  clearDrumTimers();
  activeVoice = voice;
  const first = pulse % (beats * division) === 0;
  const kind = main ? (settings.accent && first ? 2 : 1) : 0;
  if (settings.sound === "drums") {
    if (clickLoopKey) stopNativeDrums();
    playDrumPulse(
      settings,
      pulse,
      kind,
      beats,
      voice,
      beatMs,
      latenessMs,
      meter
    );
    return;
  }
  stopLegacyLoop();
  grooveStart = undefined;
  const { kind: clickKind, gain } = clickPulse(settings, pulse, beats);
  if (
    performanceAudio.drumGrooveLoopSupported &&
    (voice.standalone || freePlayRun?.voice === voice)
  ) {
    const key = clickKey(settings, beats, beatMs);
    if (key !== clickLoopKey) {
      stopNativeDrums();
      const wave = clickLoopWave(
        settings,
        pulse,
        beats,
        beatMs,
        first ? key : undefined
      );
      if (wave) {
        performanceAudio.startDrumGroove(wave, settings.volume);
        nativeGrooveGain = settings.volume;
        clickLoopKey = key;
      }
    }
    if (clickLoopKey) {
      updateNativeGroove(
        settings.volume,
        settings.vibration && main ? (clickKind === 2 ? 0.82 : 0.48) : 0
      );
      return;
    }
  }
  stopNativeDrums();
  playMetronomeSound(
    clickKind,
    gain * settings.volume,
    settings.sound,
    settings.vibration && main,
    voice
  );
}

/** A free-play click shares the guitar's meter while the touch handler is busy.
 * The first downbeat is dispatched immediately. Subsequent deadlines are relative
 * to the same monotonic origin as automatic chord changes. */
export function startFreePlayMetronome(
  settings: MetronomeSettings,
  beats: number,
  beatMs: number,
  origin: number,
  downbeat: boolean,
  voice: MetronomeVoice,
  now: () => number,
  meter: PlaybackMeter = settings.meter
) {
  const replacingDrums =
    freePlayRun?.voice === voice &&
    activeVoice === voice &&
    nativeGrooveGain !== undefined &&
    !!grooveStart &&
    settings.sound === "drums" &&
    (settings.volume > 0 || settings.vibration) &&
    !!performanceAudio.startDrumGrooveAt &&
    !!performanceAudio.drumPositionMs;
  if (replacingDrums) {
    // Cancel only the old JS deadlines. Android swaps the PCM tracks once
    // the replacement is playing, with no stop between the two loops.
    freePlayRun?.cancel();
    clearDrumTimers();
    if (downbeat) grooveStart = undefined;
  } else if (freePlayRun) stopMetronomeSounds(freePlayRun.voice);
  if (activeVoice && activeVoice !== voice) stopMetronomeSounds(activeVoice);
  activeVoice = voice;
  const division = metronomeDivision(settings);
  const interval = beatMs / division;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let pickup: ReturnType<typeof preloadYamahaGrooveWave> | undefined;
  let deferredPickup = false;
  let needsPickup =
    !downbeat &&
    !performanceAudio.startDrumGrooveAt &&
    settings.sound === "drums" &&
    performanceAudio.hasMetronomeVoice &&
    (settings.volume > 0 || performanceAudio.drumGrooveLoopSupported);
  let stopped = false;
  const run = {
    voice,
    cancel: () => {
      stopped = true;
      clearTimeout(timer);
      pickup?.cancel();
    }
  };
  freePlayRun = run;
  const nextPulse = () =>
    Math.max(0, Math.floor((now() - origin) / interval) + 1);
  const delay = (pulse: number) =>
    Math.max(0, Math.min(interval, origin + pulse * interval - now()));
  const scheduleFallback = (played?: number) => {
    let pulse = nextPulse();
    let wait = delay(pulse);
    // Once the native bar is running, subdivisions need no JS callback.
    // The first mid-bar start still has to land on the next subdivision.
    if (clickLoopKey && settings.vibration && division > 1) {
      pulse = Math.ceil(pulse / division) * division;
      wait = origin + pulse * interval - now();
    }
    // Native loops already own every onset. Without haptics or beat lights
    // only the downbeat and the return to normal gain need JS updates.
    if (
      played !== undefined &&
      nativeGrooveGain !== undefined &&
      settings.sound === "drums" &&
      !settings.vibration &&
      !voice.onDrumHit
    ) {
      if (!settings.accent || beats === 1) return;
      if (played % beats !== 0) {
        const nextBar = played + beats - (played % beats);
        if (nextBar > pulse) {
          pulse = nextBar;
          wait = origin + pulse * interval - now();
        }
      }
    }
    timer = setTimeout(
      () => {
        if (stopped || activeVoice !== voice) return;
        const elapsed = now() - origin;
        const due = Math.floor(elapsed / interval);
        const late = elapsed - due * interval;
        let onTime = due >= pulse && late <= Math.min(100, interval / 2);
        if (pickup) {
          // Joining just before a beat can leave the rotation unfinished.
          // Give it one full beat at the next offset instead of blocking the
          // chord clock on this beat. Never postpone repeatedly on slow CPUs.
          if (onTime && !deferredPickup && (!pickup.ready || due !== pulse)) {
            deferredPickup = true;
            onTime = false;
          }
          if (onTime && due === pulse) pickup.finish();
          else pickup.cancel();
          pickup = undefined;
        }
        if (onTime) {
          needsPickup = false;
          playMetronomePulse(settings, due, beats, voice, beatMs, late, meter);
        }
        if (!clickLoopKey || settings.vibration)
          scheduleFallback(onTime ? due : undefined);
      },
      Math.max(1, Math.ceil(wait))
    );
    if (needsPickup) {
      const offset = pulse % yamahaPattern(settings.groove, meter, beats).beats;
      pickup = preloadYamahaGrooveWave(
        settings.groove,
        beatMs,
        Boolean(voice.guitarMix),
        performanceAudio.drumGrooveLoopSupported
          ? undefined
          : {
              offset,
              beatsPerBar: beats,
              barPhase: pulse % beats,
              accent: settings.accent
            },
        meter,
        beats,
        offset
      );
    }
  };
  if (settings.vibration) performanceAudio.prepareGuitarHaptics();
  const audible = settings.volume > 0 || settings.vibration;
  if (downbeat && audible)
    playMetronomePulse(settings, 0, beats, voice, beatMs, 0, meter);
  else if (replacingDrums) {
    // Enter at the current fractional beat. No extra vibration between beats.
    const elapsed = Math.max(0, now() - origin);
    const pulse = Math.floor(elapsed / beatMs);
    playMetronomePulse(
      { ...settings, vibration: false },
      pulse,
      beats,
      voice,
      beatMs,
      elapsed - pulse * beatMs,
      meter
    );
  }
  if (
    !performanceAudio.drumGrooveLoopSupported &&
    performanceAudio.guitarClickSupported &&
    performanceAudio.hasMetronomeVoice &&
    settings.sound !== "drums" &&
    // The native clock can accent only the first beat.
    settings.accentBeats === undefined
  ) {
    if (settings.volume > 0 || settings.vibration) {
      const keys = woodKeys.map((_, kind) =>
        settings.sound === "electric"
          ? prepareElectric(kind, voice)
          : prepareWood(kind, voice, settings.sound === "click")
      );
      const gains = woodKeys.map(
        (_, kind) =>
          settings.volume *
          (settings.sound === "wood" ? [0.54, 0.76, 1][kind] : 1)
      );
      const pulse = nextPulse();
      guitarClickOwner = voice;
      void performanceAudio
        .startGuitarClick(
          keys,
          gains,
          beatMs,
          division,
          beats,
          settings.accent,
          pulse,
          delay(pulse),
          settings.vibration
        )
        .catch(() => false)
        .then((ready) => {
          if (
            !ready &&
            !stopped &&
            guitarClickOwner === voice &&
            activeVoice === voice
          ) {
            guitarClickOwner = undefined;
            voice.prepared?.clear();
            scheduleFallback();
          }
        });
    }
  } else if (audible && (!clickLoopKey || settings.vibration))
    scheduleFallback(downbeat ? 0 : undefined);
  return () => {
    if (freePlayRun === run) stopMetronomeSounds(voice);
  };
}

export function stopMetronomeSounds(voice: MetronomeVoice) {
  if (freePlayRun?.voice === voice) {
    freePlayRun.cancel();
    freePlayRun = undefined;
  }
  if (activeVoice !== voice) return;
  activeVoice = undefined;
  releasePreviousGroove();
  if (guitarClickOwner === voice) {
    performanceAudio.stopGuitarClick();
    guitarClickOwner = undefined;
  }
  clearDrumTimers();
  stopNativeDrums();
  legacyLoop = undefined;
  grooveStart = undefined;
  voice.prepared?.clear();
  performanceAudio.stopMetronomeBeats();
  if (performanceAudio.hasMetronomeVoice) performanceAudio.stopGuitarString(6);
  else if (voice.standalone) performanceAudio.stopGuitarString(0);
}
