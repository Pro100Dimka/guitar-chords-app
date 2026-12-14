import { fromByteArray } from "base64-js";
import { Platform, Vibration } from "react-native";
import { decodeAudioAsset } from "./audio-asset-codec";
import { performanceAudio } from "./performance-audio";
import {
  metronomeBeatMs,
  metronomeDivision,
  metronomeAccentBeats,
  type PlaybackMeter,
  type MetronomeSettings
} from "./metronome-settings";
import recordedElectric from "../../assets/metronome/recorded-electric.json";
import {
  prepareYamahaGrooveWave,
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
      lights: Map<number, number>[];
    }
  | undefined;
let nativeDrumsRunning = false;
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

function stopNativeDrums() {
  if (!nativeDrumsRunning) return;
  performanceAudio.stopDrumGroove();
  nativeDrumsRunning = false;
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
  const key = clearAttack ? `${woodKeys[kind]}:guitar-click` : woodKeys[kind];
  const cached = sampleCache.get(key);
  if (cached) {
    prepareSample(key, cached, voice);
    return key;
  }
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
  const wave = fromByteArray(bytes);
  sampleCache.set(key, wave);
  prepareSample(key, wave, voice);
  return key;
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
  return fromByteArray(output);
}

function prepareElectric(kind: number, voice?: MetronomeVoice) {
  const sample = kind === 2 ? "accent" : "beat";
  const key = `metronome:wood:${voice?.guitarMix ? "guitar" : "recorded"}-${sample}`;
  let wave = sampleCache.get(key);
  if (!wave) {
    wave = voice?.guitarMix
      ? electricClickForGuitar(recordedElectric[sample])
      : recordedElectric[sample];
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
    grooveStart = {
      key: grooveKey,
      pulse,
      offset: pulse % pattern.beats,
      beatMs,
      pattern,
      lights
    };
    controller.prepared?.clear();
  }
  const grooveBeat = grooveStart.offset + pulse - grooveStart.pulse;
  const gain = settings.volume * (settings.accent && kind !== 2 ? 0.85 : 1);
  const haptics = settings.vibration ? (kind === 2 ? 0.82 : 0.48) : 0;
  const pattern = grooveStart.pattern;
  const beat = grooveBeat % pattern.beats;
  if (performanceAudio.drumGrooveLoopSupported) {
    if (restart || !nativeDrumsRunning) {
      performanceAudio.startDrumGroove(
        yamahaGrooveWave(
          groove,
          beatMs,
          Boolean(controller.guitarMix),
          undefined,
          meter,
          beatsPerBar,
          beat
        ),
        gain
      );
      nativeDrumsRunning = true;
    }
    performanceAudio.updateDrumGroove(gain, haptics);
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

export function prepareMetronomeSounds(voice?: MetronomeVoice) {
  if (voice?.standalone || performanceAudio.hasMetronomeVoice) {
    voice?.prepared?.clear();
    woodKeys.forEach((_, kind) => prepareWood(kind, voice));
    prepareElectric(1, voice);
    prepareElectric(2, voice);
    performanceAudio.prepareGuitarHaptics();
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
  stopNativeDrums();
  stopLegacyLoop();
  grooveStart = undefined;
  const customAccents = settings.accentBeats !== undefined;
  const beat = Math.floor(pulse / division) % beats;
  const accentBeats = metronomeAccentBeats(settings);
  const accented =
    settings.accent && accentBeats.some((number) => number === beat + 1);
  playMetronomeSound(
    customAccents ? (accented ? 2 : 1) : kind,
    customAccents && settings.accent && accentBeats.length > 0 && !accented
      ? settings.volume * 0.72
      : settings.volume,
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
  if (freePlayRun) stopMetronomeSounds(freePlayRun.voice);
  if (activeVoice && activeVoice !== voice) stopMetronomeSounds(activeVoice);
  activeVoice = voice;
  const division = metronomeDivision(settings);
  const interval = beatMs / division;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  const run = {
    voice,
    cancel: () => {
      stopped = true;
      clearTimeout(timer);
    }
  };
  freePlayRun = run;
  const nextPulse = () =>
    Math.max(0, Math.floor((now() - origin) / interval) + 1);
  const delay = (pulse: number) =>
    Math.max(0, Math.min(interval, origin + pulse * interval - now()));
  const scheduleFallback = () => {
    const pulse = nextPulse();
    timer = setTimeout(
      () => {
        if (stopped || activeVoice !== voice) return;
        const elapsed = now() - origin;
        const due = Math.floor(elapsed / interval);
        const late = elapsed - due * interval;
        if (due >= pulse && late <= Math.min(100, interval / 2))
          playMetronomePulse(settings, due, beats, voice, beatMs, late, meter);
        scheduleFallback();
      },
      Math.max(1, Math.ceil(delay(pulse)))
    );
  };
  if (settings.vibration) performanceAudio.prepareGuitarHaptics();
  const audible = settings.volume > 0 || settings.vibration;
  if (downbeat && audible)
    playMetronomePulse(settings, 0, beats, voice, beatMs, 0, meter);
  if (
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
  } else if (audible) scheduleFallback();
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
