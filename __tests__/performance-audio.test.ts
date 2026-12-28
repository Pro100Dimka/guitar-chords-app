import { NativeModules, Platform } from "react-native";
import { fromByteArray } from "base64-js";
import { deflateSync } from "fflate";
import { prioritizeGuitarTouch } from "../src/components/guitar-preparation";
import { performanceAudio } from "../src/components/performance-audio";
import { audioAssetBase64, decodeAudioAsset } from "../src/components/audio-asset-codec";

const mockAddListener = jest.fn();
jest.unmock("../src/components/performance-audio");
jest.mock("react-native", () => ({
  Platform: { OS: "ios" },
  NativeModules: {
    InstrumentMixer: {mixDrums: jest.fn(), cancelDrums: jest.fn(), mixTake: jest.fn()},
    PerformanceAudio: {
      setScoreSampleCount: jest.fn(),
      playMetronomeBeat: jest.fn(),
      stopMetronomeBeats: jest.fn(),
      setMetronome: jest.fn(),
      stopPlayback: jest.fn()
    }
  },
  NativeEventEmitter: jest.fn(() => ({
    addListener: (...args: unknown[]) => mockAddListener(...args)
  }))
}));

const native = NativeModules.PerformanceAudio;

test("native mix cancellation applies only to the pending request", async () => {
  const mixer=NativeModules.InstrumentMixer;
  const first=new AbortController();
  const second=new AbortController();
  mixer.mixDrums.mockResolvedValueOnce(null).mockResolvedValueOnce("wave");
  const a=performanceAudio.mixDrums!({},first.signal);
  const b=performanceAudio.mixDrums!({},second.signal);
  first.abort();
  expect(mixer.cancelDrums).toHaveBeenCalledWith(mixer.mixDrums.mock.calls[0][0]);
  expect(mixer.mixDrums.mock.calls[0][0]).not.toBe(mixer.mixDrums.mock.calls[1][0]);
  await expect(a).resolves.toBeUndefined();
  await expect(b).resolves.toBe("wave");
  second.abort();
  expect(mixer.cancelDrums).toHaveBeenCalledTimes(1);
  mixer.mixTake.mockRejectedValueOnce(new Error("unsupported"));
  await expect(performanceAudio.mixTake!({})).resolves.toBeUndefined();
});

test("a new stroke stops an obsolete sustain decode before the next block", async () => {
  const key = "live-brush:G:up";
  const source = require("../assets/guitar-live-strokes/G.json").up;
  let ringing = true;
  const resumed = jest.fn();
  const decoder = jest.spyOn(require("../src/components/audio-asset-codec"), "unpackAudioBase64")
    .mockImplementationOnce(function* () {
      ringing = false;
      yield;
      resumed();
      return "obsolete";
    });
  performanceAudio.releaseDecodedBrushes();
  try {
    const result = await performanceAudio.sustainBrush(key, source, 500, () => ringing);
    expect(resumed).not.toHaveBeenCalled();
    expect(result).toBeUndefined();
    expect(performanceAudio.preparedBrush(key)).toBeUndefined();
  } finally {
    decoder.mockRestore();
  }
});

test("recorded sustain rejects expired FLAC and decodes a ringing brush only once", async () => {
  const ringing = () => true;
  const key = "live-brush:C:down";
  const source = require("../assets/guitar-live-strokes/C.json").down;
  const other = require("../assets/guitar-live-strokes/G.json").up;
  const decoder = jest.spyOn(require("../src/components/audio-asset-codec"), "unpackAudioBase64");
  performanceAudio.releaseDecodedBrushes();
  try {
    expect(await performanceAudio.sustainBrush(key, source, 2800, ringing)).toBeUndefined();
    expect(decoder).not.toHaveBeenCalled();
    const first = await performanceAudio.sustainBrush(key, source, 500, ringing);
    expect(first === audioAssetBase64(source)).toBe(true);
    expect((await performanceAudio.sustainBrush(key, source, 750, ringing)) === first).toBe(true);
    expect(decoder).toHaveBeenCalledTimes(1);
    expect((await performanceAudio.sustainBrush(key, other, 500, ringing)) === audioAssetBase64(other)).toBe(true);
    expect(decoder).toHaveBeenCalledTimes(2);
  } finally {
    decoder.mockRestore();
    performanceAudio.releaseDecodedBrushes();
  }
});

// Keep exercising the packed path independently of the shipping asset format.
function packedStrokes({ down, up }: { down: string; up: string }) {
  const pack = (wave: string) => {
    const bytes = decodeAudioAsset(wave);
    const packet = new Uint8Array(bytes.length + 1);
    packet.set(bytes, 1);
    return "z:" + fromByteArray(deflateSync(packet, { level: 0 }));
  };
  return { down: pack(down), up: pack(up) };
}

test("uncompressed live strokes reach native without a second JS copy", async () => {
  const down = audioAssetBase64(require("../assets/guitar-live-strokes/Am.json").down);
  native.prepareFingering = jest.fn().mockResolvedValue(true);
  expect(down.startsWith("UklGR")).toBe(true);
  const result = performanceAudio.prepareFingering("live-brush:Am:down", down);
  expect(native.prepareFingering).toHaveBeenCalledWith("live-brush:Am:down", down);
  await expect(result).resolves.toBe(true);
});

// Sixteen 22.05 kHz mono samples with PCM bytes 0..31.
const flac = "fw:ZkxhQwAAACIQABAAAAARAAARBWIg8AAAABC0/8sjc3zsMVpKTRqipiDOhAAADgYAAABmZm1wZWcAAAAA//hmCAAP4hWAgAMCAH/+LxU=";
const pcm = "UklGRkQAAABXQVZFZm10IBAAAAABAAEAIlYAAESsAAACABAAZGF0YSAAAAAAAQIDBAUGBwgJCgsMDQ4PEBESExQVFhcYGRobHB0eHw==";

test.each(["sustain", "preload"])(
  "the eight-stroke limit protects a recent %s and pressure keeps only the current chord",
  async mode => {
    const source = require("../assets/guitar-live-strokes/Am.json").down;
    const decoder = jest.spyOn(require("../src/components/audio-asset-codec"), "unpackAudioBase64")
      .mockImplementation(function* () { return pcm; });
    native.prepareFingering = jest.fn().mockResolvedValue(true);
    performanceAudio.releaseDecodedBrushes();
    const sustain = (key: string) => performanceAudio.sustainBrush(key, source, 120, () => true);
    const current = "live-brush:A:down";
    const oldest = "live-brush:Am:down";
    try {
      for (const chord of ["A", "Am", "C", "D", "E", "F", "G", "B"])
        await sustain(`live-brush:${chord}:down`);
      if (mode === "sustain") await sustain(current);
      else await performanceAudio.prepareFingering(current, source);
      await sustain("live-brush:A:up");
      expect(await sustain(current)).toBe(pcm);
      expect(decoder).toHaveBeenCalledTimes(9);
      expect(performanceAudio.preparedBrush(oldest)).toBeUndefined();
      await sustain(oldest);
      performanceAudio.releaseDecodedBrushes("A");
      expect(performanceAudio.preparedBrush(current)).toBe(pcm);
      expect(performanceAudio.preparedBrush("live-brush:A:up")).toBe(pcm);
      expect(performanceAudio.preparedBrush(oldest)).toBeUndefined();
      expect(performanceAudio.preparedBrush("live-brush:G:down")).toBeUndefined();
    } finally {
      performanceAudio.releaseDecodedBrushes();
      decoder.mockRestore();
    }
  }
);

test("iOS shares a single native FLAC upload and skips PCM decoding", async () => {
  const key = "live-brush:direct:down";
  const decode = jest.spyOn(require("../src/components/audio-asset-codec"), "unpackAudioBase64");
  native.prepareFingering = jest.fn().mockResolvedValue(true);
  const preload = performanceAudio.prepareFingering(key, flac);
  const touch = performanceAudio.prepareFingering(key, flac, undefined, true);
  expect(native.prepareFingering).toHaveBeenCalledWith(key, flac.slice(3));
  expect(await Promise.all([preload, touch])).toEqual([true, true]);
  expect(native.prepareFingering).toHaveBeenCalledTimes(1);
  expect(decode).not.toHaveBeenCalled();
});

test.each([true, false])("Android passes tagged FLAC to a capable sampler and handles acceptance=%s", async accepted => {
  jest.replaceProperty(Platform, "OS", "android");
  native.hasInstrumentFLAC = true;
  const key = `live-brush:android:${accepted}`;
  native.prepareFingering = jest.fn().mockResolvedValueOnce(accepted).mockResolvedValue(true);
  try {
    await expect(performanceAudio.prepareFingering(key, flac)).resolves.toBe(true);
    expect(native.prepareFingering.mock.calls).toEqual(
      accepted ? [[key, flac]] : [[key, flac], [key, pcm]]
    );
  } finally {
    delete native.hasInstrumentFLAC;
    performanceAudio.releaseDecodedBrushes();
  }
});

test.each(["refused", "rejected", "android"])("FLAC can use the original PCM WAV (%s)", async mode => {
  const key = `live-brush:${mode}:down`;
  native.prepareFingering = jest.fn().mockResolvedValue(true);
  if (mode === "android") jest.replaceProperty(Platform, "OS", "android");
  if (mode === "refused") native.prepareFingering.mockResolvedValueOnce(false);
  if (mode === "rejected") native.prepareFingering.mockRejectedValueOnce(new Error("Unsupported format"));
  await expect(performanceAudio.prepareFingering(key, flac)).resolves.toBe(true);
  expect(native.prepareFingering.mock.calls).toEqual(
    mode === "android" ? [[key, pcm]] : [[key, flac.slice(3)], [key, pcm]]
  );
  expect(performanceAudio.preparedBrush(key)).toBe(pcm);
  performanceAudio.releaseDecodedBrushes();
  expect(performanceAudio.preparedBrush(key)).toBeUndefined();
  expect(performanceAudio.unpackedBrush(flac)).toBeUndefined();
});

afterEach(() => {
  jest.restoreAllMocks();
  jest.clearAllMocks();
  jest.useRealTimers();
});

test.each([false, true])("the score bridge detects native pause support (%s) without changing handoffs", supported => {
  jest.isolateModules(() => {
    const { NativeModules } = jest.requireMock<typeof import("react-native")>("react-native");
    const cancel = jest.fn();
    const pause = jest.fn();
    jest.replaceProperty(NativeModules, "PerformanceAudio", {
      ...NativeModules.PerformanceAudio,
      cancelScoreNotes: cancel,
      pauseScoreNotes: supported ? pause : undefined
    });
    const { performanceAudio: audio } = jest.requireActual<typeof import("../src/components/performance-audio")>(
      "../src/components/performance-audio"
    );
    if (supported) {
      audio.pauseScoreNotes?.(17);
      expect(pause.mock.calls).toEqual([[17]]);
      expect(cancel).not.toHaveBeenCalled();
    } else {
      expect(audio.pauseScoreNotes).toBeUndefined();
      audio.cancelScoreNotes(17);
      expect(cancel).toHaveBeenCalledWith(17, []);
    }
    audio.cancelScoreNotes(18, [-1, 250]);
    expect(cancel).toHaveBeenLastCalledWith(18, [-1, 250]);
  });
});

test("resizing the score reservation invalidates live guitar residency", () => {
  const before = performanceAudio.guitarCacheRevision;
  performanceAudio.setScoreSampleCount?.(60);
  const expanded = performanceAudio.guitarCacheRevision;
  performanceAudio.setScoreSampleCount?.(28);
  expect(native.setScoreSampleCount.mock.calls).toEqual([[60], [28]]);
  expect(expanded).not.toBe(before);
  expect(performanceAudio.guitarCacheRevision).not.toBe(expanded);
});

test("overlapping live strokes send one WAV and keep native probes independent", async () => {
  let finish!: (ready: boolean) => void;
  native.prepareFingering = jest.fn().mockResolvedValue(false)
    .mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  const wave = "UklG" + "A".repeat(200000);
  const prefetch = performanceAudio.prepareFingering("live-brush:C:down", wave);
  const touch = performanceAudio.prepareFingering("live-brush:C:down", wave);
  const probe = performanceAudio.prepareFingering("live-brush:C:down", "");
  finish(true);
  expect(await Promise.all([prefetch, touch, probe])).toEqual([true, true, false]);
  expect(native.prepareFingering).toHaveBeenCalledTimes(2);
  expect(await performanceAudio.prepareFingering("live-brush:C:down", wave)).toBe(false);
  expect(native.prepareFingering).toHaveBeenCalledTimes(3);
});

test("native cache hits stay valid only between completed sample writes", async () => {
  const before = performanceAudio.guitarCacheRevision;
  expect(before).toBeDefined();
  let finish!: (ready: boolean) => void;
  native.prepareFingering = jest.fn().mockResolvedValue(true);
  await performanceAudio.prepareFingering("pluck", "");
  expect(performanceAudio.guitarCacheRevision).toBe(before);
  native.prepareFingering.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  const slow = performanceAudio.prepareFingering("other", "AAAA");
  await performanceAudio.prepareFingering("next", "AAAA");
  expect(performanceAudio.guitarCacheRevision).toBeUndefined();
  finish(true);
  await slow;
  const after = performanceAudio.guitarCacheRevision;
  expect(after).toBeDefined();
  expect(after).not.toBe(before);
  native.prepareFingering.mockRejectedValueOnce(new Error("decode failed"));
  await expect(performanceAudio.prepareFingering("invalid", "AAAA")).rejects.toThrow("decode failed");
  expect(performanceAudio.guitarCacheRevision).toBeDefined();
  native.prepareGuitar = jest.fn();
  const prior = performanceAudio.guitarCacheRevision;
  performanceAudio.prepareGuitar("legacy", "AAAA");
  expect(performanceAudio.guitarCacheRevision).not.toBe(prior);
  delete native.prepareGuitar;
});

test("Metro subscribes to score timing only when the installed app supports it", () => {
  const listener = jest.fn();
  expect(performanceAudio.listenScoreDelay(listener)).toBeUndefined();
  expect(mockAddListener).not.toHaveBeenCalled();
  const subscription = { remove: jest.fn() };
  mockAddListener.mockReturnValueOnce(subscription);
  native.hasScorePresentationTime = true;
  try {
    expect(performanceAudio.listenScoreDelay(listener)).toBe(subscription);
    expect(mockAddListener).toHaveBeenCalledWith("onScorePresentation", listener);
  } finally {
    delete native.hasScorePresentationTime;
  }
});

test.each([
  [0, 0.7, 0, 0.7],
  [1, 0.5, 1, 0.5],
  [2, 1, 2, 1],
  [9, 2, 2, 1],
  [-1, -0.3, 0, 0],
  [0.6, 0.4, 1, 0.4]
])("clamps one-shot click inputs %s / %s", (accent, volume, kind, level) => {
  performanceAudio.metronomeBeat(accent, volume);
  expect(native.playMetronomeBeat).toHaveBeenCalledTimes(1);
  expect(native.playMetronomeBeat).toHaveBeenCalledWith(kind, level);
});

test.each([NaN, Infinity, -Infinity])(
  "does not send nonfinite click parameters to the native bridge (%s)",
  (invalid) => {
    performanceAudio.metronomeBeat(invalid, 0.7);
    performanceAudio.metronomeBeat(2, invalid);
    expect(native.playMetronomeBeat).not.toHaveBeenCalled();
  }
);

test("dispatches one click without creating an independent beat clock", () => {
  jest.useFakeTimers();
  performanceAudio.metronomeBeat(2, 0.7);
  jest.advanceTimersByTime(10000);
  expect(native.playMetronomeBeat).toHaveBeenCalledTimes(1);
  expect(native.setMetronome).not.toHaveBeenCalled();
  expect(jest.getTimerCount()).toBe(0);
});

test("stops only the one-shot click bus, retaining the free-play metronome API", () => {
  performanceAudio.metronome(100, true, 0.25);
  performanceAudio.stopMetronomeBeats();
  expect(native.setMetronome).toHaveBeenCalledTimes(1);
  expect(native.setMetronome).toHaveBeenCalledWith(100, true, 0.25);
  expect(native.stopMetronomeBeats).toHaveBeenCalledTimes(1);
  expect(native.stopPlayback).not.toHaveBeenCalled();
});

test("older native builds without one-shot clicks remain usable", () => {
  const play = native.playMetronomeBeat;
  const stop = native.stopMetronomeBeats;
  delete native.playMetronomeBeat;
  delete native.stopMetronomeBeats;
  try {
    expect(() => performanceAudio.metronomeBeat(2, 0.7)).not.toThrow();
    expect(() => performanceAudio.stopMetronomeBeats()).not.toThrow();
    performanceAudio.metronome(80, true);
    expect(native.setMetronome).toHaveBeenCalledWith(80, true, 0);
  } finally {
    native.playMetronomeBeat = play;
    native.stopMetronomeBeats = stop;
  }
});

test("bar-aware native metronome receives the meter and phase instead of looping one identical beat", () => {
  native.setMetronomePattern = jest.fn();
  try {
    performanceAudio.metronome(100, true, 2.25, 3);
    expect(native.setMetronomePattern).toHaveBeenCalledWith(100, true, 2.25, 3);
    expect(native.setMetronome).not.toHaveBeenCalled();
  } finally {
    delete native.setMetronomePattern;
  }
});

test("a prepared brush can be reused only for its original compressed source", async () => {
  const { down, up } = packedStrokes(require("../assets/guitar-live-strokes/Am.json"));
  const key = "live-brush:test:down";
  native.prepareFingering = jest.fn().mockResolvedValue(true);
  await performanceAudio.prepareFingering(key, down);
  expect(performanceAudio.unpackedBrush(down) === audioAssetBase64(down)).toBe(true);
  expect(performanceAudio.unpackedBrush(up)).toBeUndefined();
  await performanceAudio.prepareFingering(key, up);
  expect(performanceAudio.unpackedBrush(down)).toBeUndefined();
  expect(performanceAudio.preparedBrush(key) === audioAssetBase64(up)).toBe(true);
});

test("a cached native stroke responds to a probe while a cold decode is queued", async () => {
  jest.useFakeTimers();
  const { down } = packedStrokes(require("../assets/guitar-live-strokes/Am.json"));
  native.prepareFingering = jest.fn().mockResolvedValue(true);
  const first = performanceAudio.prepareFingering("Am-down", down);
  const second = performanceAudio.prepareFingering("Am-down", down);
  expect(first).toBe(second);
  await expect(performanceAudio.prepareFingering("Am-down", "")).resolves.toBe(true);
  expect(native.prepareFingering).toHaveBeenCalledTimes(1);
  expect(native.prepareFingering).toHaveBeenCalledWith("Am-down", "");
  await jest.runAllTimersAsync();
  await expect(first).resolves.toBe(true);
  expect(native.prepareFingering).toHaveBeenCalledTimes(2);
  expect(native.prepareFingering).toHaveBeenCalledWith("Am-down", audioAssetBase64(down));
});

test("a cancelled chord discards its packed stroke while a shared active consumer retains it", async () => {
  jest.useFakeTimers();
  const { down } = packedStrokes(require("../assets/guitar-live-strokes/C.json"));
  native.prepareFingering = jest.fn().mockResolvedValue(true);
  const first = new AbortController();
  const abandoned = performanceAudio.prepareFingering("cancel", down, first.signal);
  first.abort();
  await jest.runAllTimersAsync();
  await expect(abandoned).resolves.toBe(false);
  expect(native.prepareFingering).not.toHaveBeenCalled();

  const background = new AbortController();
  const pending = performanceAudio.prepareFingering("shared", down, background.signal);
  const joined = performanceAudio.prepareFingering("shared", down, new AbortController().signal);
  background.abort();
  await jest.runAllTimersAsync();
  await expect(pending).resolves.toBe(true);
  await expect(joined).resolves.toBe(true);
  expect(native.prepareFingering).toHaveBeenCalledTimes(1);
});

test("a touch releases its own queued prefetch without waiting for the background turn", async () => {
  jest.useFakeTimers();
  const work = require("../src/components/cooperative-work");
  const { down } = packedStrokes(require("../assets/guitar-live-strokes/Am.json"));
  native.prepareFingering = jest.fn().mockResolvedValue(true);
  let resume!: () => void;
  jest.spyOn(work, "backgroundTurn").mockImplementationOnce((signal: unknown) =>
    new Promise<void>((resolve) => {
      resume = resolve;
      (signal as AbortSignal | undefined)?.addEventListener("abort", resolve.bind(null, undefined));
    })
  );
  const queued = performanceAudio.prepareFingering("promote", down);
  const touch = performanceAudio.prepareFingering("promote", down, new AbortController().signal, true);
  try {
    await jest.runAllTimersAsync();
    expect(native.prepareFingering).toHaveBeenCalledTimes(1);
  } finally {
    resume();
    await jest.runAllTimersAsync();
    await Promise.all([queued, touch]);
  }
});

test("an actual brush promotes its parked prefetch and plays before unrelated background work", async () => {
  jest.useFakeTimers();
  const { down } = packedStrokes(require("../assets/guitar-live-strokes/Am.json"));
  native.prepareFingering = jest.fn().mockResolvedValue(true);
  const releaseOtherTouch = prioritizeGuitarTouch(new AbortController().signal);
  try {
    const other = performanceAudio.prepareFingering("other", down);
    const prefetched = performanceAudio.prepareFingering("brush", down);
    await jest.advanceTimersByTimeAsync(5);
    expect(native.prepareFingering).not.toHaveBeenCalled();
    const brush = performanceAudio.prepareFingering("brush", down, new AbortController().signal, true);
    await jest.runAllTimersAsync();
    await expect(brush).resolves.toBe(true);
    await expect(prefetched).resolves.toBe(true);
    expect(native.prepareFingering).toHaveBeenCalledTimes(1);
    expect(native.prepareFingering).toHaveBeenCalledWith("brush", audioAssetBase64(down));
    releaseOtherTouch();
    await jest.runAllTimersAsync();
    await expect(other).resolves.toBe(true);
    expect(native.prepareFingering.mock.calls.map(([key]: [string]) => key)).toEqual(["brush", "other"]);
  } finally {
    releaseOtherTouch();
  }
});
