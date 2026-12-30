import { NativeEventEmitter, NativeModules, Platform } from "react-native";
import {
  audioAssetBase64,
  isPackedAudio,
  unpackAudioBase64
} from "./audio-asset-codec";
import { backgroundTurn, cooperativeWork, inputTurn } from "./cooperative-work";
import { expiredBrush } from "./guitar-sustain";
import {
  prioritizeGuitarTouch,
  waitForGuitarTouch
} from "./guitar-preparation";

const decodedBrushes = new Map<string, { source: string; decoded: string }>();
function reuseBrush(key: string, source: string) {
  const cached = decodedBrushes.get(key);
  if (cached?.source !== source) return;
  // Keep recently played strokes ahead of older entries without growing
  // the cache. Recording exports should not affect playback priority.
  decodedBrushes.delete(key);
  decodedBrushes.set(key, cached);
  return cached.decoded;
}

function rememberBrush(key: string, source: string, decoded: string) {
  decodedBrushes.delete(key);
  decodedBrushes.set(key, { source, decoded });
  if (decodedBrushes.size > 8)
    decodedBrushes.delete(decodedBrushes.keys().next().value!);
}

const preparingStrokes = new Map<
  string,
  {
    consumers: Set<AbortSignal | undefined>;
    urgent: Set<AbortSignal | undefined>;
    promote?: AbortController;
    active: () => boolean;
    promise: Promise<boolean>;
  }
>();

async function unpackStroke(
  wave: string,
  active: () => boolean,
  urgent: () => boolean,
  promotion?: AbortSignal
) {
  // Promotion cancels only the low-priority wait. The touch continues
  // the same decoder, including when it was paused between chunks.
  if (promotion) await backgroundTurn(promotion);
  const work = unpackAudioBase64(wave);
  const checkpoint = cooperativeWork(
    () =>
      urgent()
        ? inputTurn()
        : backgroundTurn(promotion?.aborted ? undefined : promotion),
    64
  );
  while (active()) {
    const userInput = !urgent() && waitForGuitarTouch();
    if (userInput) {
      await userInput;
      continue;
    }
    const step = work.next();
    if (step.done) return step.value;
    const pause = checkpoint();
    if (pause) await pause;
  }
}

export interface ScheduledScoreNote {
  key: string;
  string: number;
  atMs: number;
  endMs: number;
}

export interface Take {
  path: string;
  date: number;
  bytes: number;
  processing?: boolean;
  interrupted?: boolean;
}
export interface PerformanceEvent {
  state:
    | "saved"
    | "error"
    | "stopped"
    | "processing"
    | "processingFailed"
    | "playbackInterrupted"
    | "interrupted";
  uri?: string;
}
const native = NativeModules.PerformanceAudio;
const mixer = NativeModules.InstrumentMixer;
let drumJob = 0;

// Older Dev installations and other platforms retain the same JS renderers.
async function mixDrums(
  plan: Record<string, unknown>,
  signal: AbortSignal
): Promise<string | undefined> {
  if (signal.aborted) return;
  const key = String(++drumJob);
  const cancel = () => mixer.cancelDrums(key);
  signal.addEventListener("abort", cancel);
  try {
    return (await mixer.mixDrums(key, plan)) ?? undefined;
  } catch {
    return undefined;
  } finally {
    signal.removeEventListener("abort", cancel);
  }
}

function nativeRender(name: "mixTake" | "mixBrush") {
  if (typeof mixer?.[name] !== "function") return undefined;
  return async (plan: Record<string, unknown>): Promise<string | undefined> => {
    try {
      return (await mixer[name](plan)) ?? undefined;
    } catch {
      return undefined;
    }
  };
}
const emitter = new NativeEventEmitter(native);
// Only a sample write can evict another key. A worker may commit the write
// at any point before its promise resolves, so don't certify hits meanwhile.
let guitarCacheRevision = 0;
let pendingGuitarWrites = 0;
const uploads = new Map<string, { wave: string; task: Promise<boolean> }>();

function storeFingering(key: string, wave: string): Promise<boolean> {
  // Native workers already share decoding by key. Join before the bridge
  // so a touch during preload doesn't copy the same WAV a second time.
  const pending = uploads.get(key);
  if (pending?.wave === wave) return pending.task;
  const task = writeFingering(key, wave).finally(() => {
    if (uploads.get(key)?.task === task) uploads.delete(key);
  });
  uploads.set(key, { wave, task });
  return task;
}

async function writeFingering(key: string, wave: string): Promise<boolean> {
  guitarCacheRevision++;
  pendingGuitarWrites++;
  try {
    return await native.prepareFingering(key, wave);
  } finally {
    pendingGuitarWrites--;
  }
}
export const performanceAudio = {
  hasInstrumentFLAC: native.hasInstrumentFLAC === true,
  mixDrums:
    typeof mixer?.mixDrums === "function" &&
    typeof mixer.cancelDrums === "function"
      ? mixDrums
      : undefined,
  mixTake: nativeRender("mixTake"),
  mixBrush: nativeRender("mixBrush"),
  get guitarCacheRevision() {
    return pendingGuitarWrites ? undefined : guitarCacheRevision;
  },
  preparedBrush: (key: string) => decodedBrushes.get(key)?.decoded,
  async sustainBrush(
    key: string,
    source: string,
    ageMs: number,
    ringing: () => boolean
  ) {
    if (!ringing()) return;
    if (!isPackedAudio(source)) return source;
    const cached = reuseBrush(key, source);
    if (cached !== undefined) return cached;
    if (expiredBrush(source, ageMs)) return;
    // A new stroke may replace this voice without changing the chord.
    const wave = await unpackStroke(source, ringing, () => true);
    if (!wave || !ringing()) return;
    rememberBrush(key, source, wave);
    return wave;
  },
  releaseDecodedBrushes: (keepChord?: string) => {
    if (!keepChord) return decodedBrushes.clear();
    const prefix = `live-brush:${keepChord}:`;
    for (const key of decodedBrushes.keys())
      if (!key.startsWith(prefix)) decodedBrushes.delete(key);
  },
  // Resolve only at mix time so a recording never pins evicted samples.
  unpackedBrush: (wave: string) => {
    for (const brush of decodedBrushes.values())
      if (brush.source === wave) return brush.decoded;
  },
  sampleRate: native.sampleRate,
  hasMetronomeVoice: native.hasMetronomeVoice === true,
  listenScoreDelay: (
    listener: (event: { session: number; delayMs: number }) => void
  ): { remove(): void } | undefined =>
    native.hasScorePresentationTime === true
      ? emitter.addListener("onScorePresentation", listener)
      : undefined,
  start: (songId: number): Promise<string> => native.startTake(String(songId)),
  stop: (): Promise<string | null> => native.stopTake(),
  list: async (songId: number): Promise<Take[]> => {
    const takes: Take[] = await native.listTakes(String(songId));
    return takes.filter((take) => take.bytes > 0 || take.processing);
  },
  play: (path: string): Promise<number> => native.playTake(path),
  stopPlayback: () => native.stopPlayback(),
  remove: (path: string): Promise<boolean> => native.deleteTake(path),
  success: () => native.playSuccess(),
  prepareGuitar: (key: string, wave: string) => {
    guitarCacheRevision++;
    return native.prepareGuitar?.(key, audioAssetBase64(wave));
  },
  preparedFingeringSupported: !!(
    native.prepareFingering && native.playPreparedGuitar
  ),
  prepareFingering: (
    key: string,
    wave: string,
    signal?: AbortSignal,
    immediate = false
  ): Promise<boolean> => {
    if (signal?.aborted) return Promise.resolve(false);
    // A residency probe always reaches native immediately, even if the same
    // key has a background decode pending.
    if (!wave) return native.prepareFingering(key, wave);
    if (!isPackedAudio(wave)) return storeFingering(key, wave);
    const cached = reuseBrush(key, wave);
    if (cached !== undefined) return storeFingering(key, cached);
    const release =
      immediate && signal ? prioritizeGuitarTouch(signal) : undefined;
    const pending = preparingStrokes.get(key);
    if (pending?.active()) {
      pending.consumers.add(signal);
      if (immediate) {
        pending.urgent.add(signal);
        pending.promote?.abort();
      }
      return release ? pending.promise.finally(release) : pending.promise;
    }
    const consumers = new Set([signal]);
    const urgent = new Set(immediate ? [signal] : []);
    const active = () => [...consumers].some((consumer) => !consumer?.aborted);
    const promote = immediate ? undefined : new AbortController();
    const prepare = async () => {
      // iOS accepts raw FLAC. Android's sampler uses the tagged recording.
      if (
        wave.startsWith("fw:") &&
        (Platform.OS === "ios" || native.hasInstrumentFLAC === true)
      ) {
        const ready = await storeFingering(
          key,
          Platform.OS === "ios" ? wave.slice(3) : wave
        ).catch(() => false);
        if (ready || !active()) return ready;
      }
      const decoded = await unpackStroke(
        wave,
        active,
        () => [...urgent].some((consumer) => !consumer?.aborted),
        promote?.signal
      );
      if (!decoded || !active()) return false;
      if (key.startsWith("live-brush:")) rememberBrush(key, wave, decoded);
      return storeFingering(key, decoded);
    };
    const promise = prepare().finally(() => {
      if (preparingStrokes.get(key)?.consumers === consumers)
        preparingStrokes.delete(key);
    });
    preparingStrokes.set(key, { consumers, urgent, promote, active, promise });
    return release ? promise.finally(release) : promise;
  },
  playPreparedGuitar: (key: string) => native.playPreparedGuitar?.(key),
  guitarString: (key: string, index: number) =>
    native.playGuitarString(key, index),
  multiTrackScoreSupported: native.hasMultiTrackScore === true,
  extendedScoreQueue: native.hasExtendedScoreQueue === true,
  setScoreSampleCount:
    typeof native.setScoreSampleCount === "function"
      ? (count: number) => {
          guitarCacheRevision++;
          native.setScoreSampleCount(count);
        }
      : undefined,
  scoreSchedulingSupported:
    typeof native.scheduleScoreNotes === "function" &&
    typeof native.cancelScoreNotes === "function" &&
    typeof native.releaseScoreString === "function",
  scheduleScoreNotes: (
    session: number,
    elapsedMs: number,
    notes: ScheduledScoreNote[]
  ): void => native.scheduleScoreNotes(session, elapsedMs, notes),
  pauseScoreNotes:
    typeof native.pauseScoreNotes === "function"
      ? (session: number): void => native.pauseScoreNotes(session)
      : undefined,
  cancelScoreNotes: (session: number, keepAtMs: number[] = []): void =>
    native.cancelScoreNotes(session, keepAtMs),
  releaseScoreString: (session: number, string: number, atMs: number): void =>
    native.releaseScoreString(session, string, atMs),
  prepareGuitarHaptics: () => native.prepareGuitarHaptics?.(),
  pluckGuitarString: (key: string, index: number) => {
    if (native.pluckGuitarString) native.pluckGuitarString(key, index);
    else native.playGuitarString(key, index);
  },
  dynamicGuitarString: (
    key: string,
    index: number,
    volume: number,
    haptics: number
  ) => {
    if (native.playDynamicGuitarString) {
      native.playDynamicGuitarString(key, index, volume, haptics);
    } else if (haptics > 0 && native.pluckGuitarString) {
      native.pluckGuitarString(key, index);
    } else {
      native.playGuitarString(key, index);
    }
  },
  guitarClickSupported:
    typeof native.startGuitarClick === "function" &&
    typeof native.stopGuitarClick === "function",
  startGuitarClick: (
    keys: string[],
    gains: number[],
    beatMs: number,
    division: number,
    beats: number,
    accent: boolean,
    pulse: number,
    delayMs: number,
    vibration: boolean
  ): Promise<boolean> =>
    native.startGuitarClick(
      keys,
      gains,
      beatMs,
      division,
      beats,
      accent,
      pulse,
      delayMs,
      vibration
    ),
  stopGuitarClick: (): void => native.stopGuitarClick(),
  drumGrooveLoopSupported: typeof native.startDrumGroove === "function",
  drumPositionMs:
    typeof native.drumPositionMs === "function"
      ? (): Promise<number> => native.drumPositionMs()
      : undefined,
  startDrumGrooveAt:
    typeof native.startDrumGrooveAt === "function"
      ? (wave: string, volume: number, seconds: number) =>
          native.startDrumGrooveAt(wave, volume, seconds)
      : undefined,
  startDrumGroove: (wave: string, volume: number) =>
    native.startDrumGroove?.(wave, volume),
  updateDrumGroove: (volume: number, haptics: number) =>
    native.updateDrumGroove?.(volume, haptics),
  stopDrumGroove: () => native.stopDrumGroove?.(),
  stopGuitarString: (index: number) => native.stopGuitarString(index),
  metronome: (tempo: number, enabled: boolean, phase = 0, beats = 4) => {
    if (native.setMetronomePattern)
      return native.setMetronomePattern(tempo, enabled, phase, beats);
    return native.setMetronome(
      tempo,
      enabled,
      Number.isFinite(phase) ? phase % 1 : 0
    );
  },
  metronomeBeat: (accent: number, volume: number) => {
    if (!Number.isFinite(accent) || !Number.isFinite(volume)) return;
    native.playMetronomeBeat?.(
      Math.round(Math.max(0, Math.min(2, accent))),
      Math.max(0, Math.min(1, volume))
    );
  },
  stopMetronomeBeats: () => native.stopMetronomeBeats?.(),
  guitar: (wave: string, key?: string) => {
    if (key && native.prepareGuitar && native.playPreparedGuitar)
      return native.playPreparedGuitar(key);
    guitarCacheRevision++;
    return native.playGuitar(wave);
  },
  listen: (listener: (event: PerformanceEvent) => void) =>
    emitter.addListener("onPerformanceAudio", listener)
};
