import { performanceAudio } from "../src/components/performance-audio";
import { toByteArray } from "base64-js";
import {
  playMetronomePulse,
  preloadClick,
  prepareMetronomeSounds,
  startFreePlayMetronome,
  stopMetronomeSounds
} from "../src/components/metronome-audio";
import {
  defaultMetronome,
  drumGrooves,
  meters
} from "../src/components/metronome-settings";
import {
  prepareYamahaGrooveWave,
  prepareScoreDrum,
  releasePreviousGroove,
  yamahaGrooveWave,
  yamahaHitWave,
  yamahaPattern
} from "../src/components/yamaha-groove";
import { metronomeBeatMs } from "../src/components/metronome-settings";
import { TAB_DRUMS } from "../src/components/tablature-drums";
import recordedGrooves from "../assets/metronome/yamaha-groove-events.json";

jest.mock("../src/components/performance-audio", () => ({
  performanceAudio: {
    sampleRate: 48000,
    hasMetronomeVoice: true,
    guitarClickSupported: false,
    startGuitarClick: jest.fn(),
    stopGuitarClick: jest.fn(),
    drumGrooveLoopSupported: false,
    startDrumGroove: jest.fn(),
    updateDrumGroove: jest.fn(),
    stopDrumGroove: jest.fn(),
    prepareGuitar: jest.fn(),
    prepareGuitarHaptics: jest.fn(),
    metronomeBeat: jest.fn(),
    dynamicGuitarString: jest.fn(),
    stopMetronomeBeats: jest.fn(),
    stopGuitarString: jest.fn()
  }
}));

test("opening Play and preparing a plain click do not load the other sound banks", () => {
  const banks = [
    "../assets/metronome/recorded-electric.json",
    "../assets/metronome/yamaha-groove-events.json",
    "../assets/metronome/yamaha-kit-hits.json"
  ];
  const loaded: string[] = [];
  try {
    for (const path of banks) jest.doMock(path, () => {
      loaded.push(path);
      return jest.requireActual(path);
    });
    jest.isolateModules(() => {
      const audio = require("../src/components/metronome-audio");
      const kit = require("../src/components/yamaha-groove");
      audio.prepareMetronomeSounds({ standalone: true }, defaultMetronome);
      expect(loaded).toEqual([]);
      kit.yamahaPattern("original");
      expect(loaded).toEqual([banks[1]]);
      kit.yamahaHitWave("kick");
      expect(loaded).toEqual([banks[1], banks[2]]);
    });
  } finally {
    for (const path of banks) jest.dontMock(path);
  }
});

test("score drums retain mono PCM and the full cymbal sample rate", () => {
  const waves = TAB_DRUMS.map(({ sample }) => yamahaHitWave(sample));
  expect(new Set(waves).size).toBe(TAB_DRUMS.length);
  for (const [i, wave] of waves.entries()) {
    const data = toByteArray(wave);
    const pcm = new Int16Array(data.buffer, data.byteOffset + 44);
    expect(pcm.slice(0, 440).some(Boolean)).toBe(true);
    const header = new DataView(data.buffer, data.byteOffset);
    expect(header.getUint16(22, true)).toBe(1);
    expect(header.getUint32(24, true)).toBe(i < 3 ? 22050 : 48000);
  }
});

test("ride has a distinct recorded sample with a sustained tail", () => {
  const ride = yamahaHitWave("ride");
  expect(ride).not.toBe(yamahaHitWave("cymbal"));
  const data = toByteArray(ride);
  const wav = new DataView(data.buffer, data.byteOffset, data.byteLength);
  expect(wav.getUint16(22, true)).toBe(1);
  expect(wav.getUint32(40, true)).toBe(data.length - 44);
  expect(data.slice(44 + wav.getUint32(28, true) / 5).some(Boolean)).toBe(true);
});

test("Yamaha groove mixes one continuous loop and updates gain without restarting", () => {
  jest.useFakeTimers();
  performanceAudio.drumGrooveLoopSupported = true;
  const voice = { onDrumHit: jest.fn() };
  const settings = {
    ...defaultMetronome,
    sound: "drums",
    vibration: true
  } as const;
  try {
    jest.clearAllMocks();
    playMetronomePulse(settings, 0, 4, voice, 750);
    const [wave] = jest.mocked(performanceAudio.startDrumGroove).mock.calls[0];
    const bytes = toByteArray(wave);
    const header = new DataView(
      bytes.buffer,
      bytes.byteOffset,
      bytes.byteLength
    );
    expect(header.getUint32(24, true)).toBe(48000);
    expect(header.getUint32(40, true)).toBe(8 * 0.75 * 48000 * 2);
    expect(performanceAudio.updateDrumGroove).toHaveBeenLastCalledWith(
      settings.volume,
      0.82
    );
    jest.advanceTimersByTime(749);
    expect(voice.onDrumHit).toHaveBeenCalledWith(0, "beat", 1);
    playMetronomePulse({ ...settings, volume: 0.5 }, 1, 4, voice, 750);
    expect(performanceAudio.startDrumGroove).toHaveBeenCalledTimes(1);
    expect(performanceAudio.updateDrumGroove).toHaveBeenLastCalledWith(
      0.425,
      0.48
    );
    expect(performanceAudio.dynamicGuitarString).not.toHaveBeenCalled();
    stopMetronomeSounds(voice);
    expect(performanceAudio.stopDrumGroove).toHaveBeenCalledTimes(1);
  } finally {
    stopMetronomeSounds(voice);
    performanceAudio.drumGrooveLoopSupported = false;
    jest.useRealTimers();
    jest.clearAllMocks();
  }
});

test("drum arrangements follow each meter and changing meter restarts the loop", () => {
  for (const meter of meters.filter((meter) => meter !== "4/4")) {
    const beats = Number(meter.split("/")[0]);
    const arrangements = drumGrooves.map((groove) =>
      yamahaPattern(groove, meter)
    );
    expect(
      new Set(arrangements.map(({ hits }) => JSON.stringify(hits))).size
    ).toBe(drumGrooves.length);
    for (const [index, arrangement] of arrangements.entries()) {
      const bars = recordedGrooves[drumGrooves[index]].beats / 4;
      expect(arrangement.beats).toBe(beats * bars);
      expect(
        arrangement.hits.every(
          ([position]) => position >= 0 && position < arrangement.beats
        )
      ).toBe(true);
    }
  }
  performanceAudio.drumGrooveLoopSupported = true;
  const voice = {};
  const settings = { ...defaultMetronome, sound: "drums" } as const;
  try {
    playMetronomePulse(settings, 0, 4, voice, 500);
    playMetronomePulse({ ...settings, meter: "7/8" }, 0, 7, voice, 500);
    const calls = jest.mocked(performanceAudio.startDrumGroove).mock.calls;
    expect(calls).toHaveLength(2);
    expect(toByteArray(calls[1][0])).toHaveLength(44 + 14 * 0.5 * 48000 * 2);
  } finally {
    stopMetronomeSounds(voice);
    performanceAudio.drumGrooveLoopSupported = false;
    jest.clearAllMocks();
  }
});

test("6/8 rock plays six eighths with kick on one and backbeat on four", () => {
  const hits = yamahaPattern("original", "6/8").hits.filter(
    ([pulse]) => pulse < 6
  );
  const cymbals = hits.filter(([, instrument]) =>
    ["hat", "hatOpen", "cymbal"].includes(instrument)
  );
  expect(cymbals.map(([position]) => position)).toEqual([0, 1, 2, 3, 4, 5]);
  expect(cymbals.map(([, instrument]) => instrument)).toContain("hat");
  expect(
    hits
      .filter(([, instrument]) => instrument === "kick")
      .map(([position]) => Math.floor(position))
  ).toEqual([0]);
  expect(
    hits
      .filter(([, instrument]) => instrument === "snare")
      .map(([position]) => Math.floor(position))
  ).toEqual([3]);
});

test.each([
  ["2/2", 2, 16],
  ["2/4", 2, 8],
  ["3/4", 3, 12],
  // The recorded 4/4 rock loop spans two bars.
  ["4/4", 4, 16],
  ["5/4", 5, 20],
  ["6/8", 6, 12],
  ["7/8", 7, 14],
  ["9/8", 9, 18],
  ["12/8", 12, 24]
] as const)(
  "at 120 BPM the %s drum audio has an eighth every 250 ms",
  (meter, beats, eighths) => {
    performanceAudio.drumGrooveLoopSupported = true;
    const voice = {};
    const settings = {
      ...defaultMetronome,
      bpm: 120,
      sound: "drums",
      meter: meter === "2/2" ? "4/4" : meter
    } as const;
    try {
      jest.clearAllMocks();
      playMetronomePulse(
        settings,
        0,
        beats,
        voice,
        metronomeBeatMs({ ...settings, meter }),
        0,
        meter
      );
      const [wave] = jest.mocked(performanceAudio.startDrumGroove).mock
        .calls[0];
      const bytes = toByteArray(wave);
      const wav = new DataView(
        bytes.buffer,
        bytes.byteOffset,
        bytes.byteLength
      );
      const seconds = wav.getUint32(40, true) / (wav.getUint32(24, true) * 2);
      expect(seconds / eighths).toBeCloseTo(0.25, 5);
    } finally {
      stopMetronomeSounds(voice);
      performanceAudio.drumGrooveLoopSupported = false;
      jest.clearAllMocks();
    }
  }
);

test.each(drumGrooves)(
  "4/4 keeps the original recording events for %s",
  (groove) => {
    expect(yamahaPattern(groove, "4/4")).toEqual(recordedGrooves[groove]);
  }
);

test.each(meters)(
  "all five %s audio loops retain every recorded bar at 121 BPM",
  (meter) => {
    const beats = Number(meter.split("/")[0]);
    const beatMs = metronomeBeatMs({ meter, sound: "drums", bpm: 121 });
    for (const groove of drumGrooves) {
      const bars = recordedGrooves[groove].beats / 4;
      const bytes = toByteArray(
        yamahaGrooveWave(groove, beatMs, false, undefined, meter)
      );
      const wav = new DataView(
        bytes.buffer,
        bytes.byteOffset,
        bytes.byteLength
      );
      const sampleRate = wav.getUint32(24, true);
      const frames = wav.getUint32(40, true) / 2;
      expect(frames).toBe(
        Math.round((bars * beats * beatMs * sampleRate) / 1000)
      );
      const fingerprints = new Set<number>();
      for (let bar = 0; bar < bars; bar++) {
        const start = Math.round((bar * frames) / bars);
        const end = Math.round(((bar + 1) * frames) / bars);
        let fingerprint = 0;
        let peak = 0;
        for (let frame = start; frame < end; frame += 97) {
          const sample = wav.getInt16(44 + frame * 2, true);
          peak = Math.max(peak, Math.abs(sample));
          fingerprint = Math.imul(fingerprint, 31) + sample;
        }
        expect(peak).toBeGreaterThan(1000);
        fingerprints.add(fingerprint);
      }
      expect(fingerprints.size).toBeGreaterThan(1);
    }
  }
);

test("the longest adapted phrase fits the native audio limit at minimum tempo", () => {
  const wave = yamahaGrooveWave("1", 1000, false, undefined, "12/8");
  expect(wave.length).toBeLessThanOrEqual(8_000_000);
  const bytes = toByteArray(wave);
  const wav = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  expect(wav.getUint32(40, true) / wav.getUint32(28, true)).toBeCloseTo(96);
});

test("starting drums at a score position preserves the phase of audio and drum lights", () => {
  performanceAudio.drumGrooveLoopSupported = true;
  const voice = { onDrumHit: jest.fn() };
  const settings = { ...defaultMetronome, sound: "drums", bpm: 120 } as const;
  try {
    jest.clearAllMocks();
    playMetronomePulse(settings, 3, 6, voice, 250, 0, "6/8");
    const [wave] = jest.mocked(performanceAudio.startDrumGroove).mock.lastCall!;
    const standard = toByteArray(
      yamahaGrooveWave("original", 250, false, undefined, "6/8")
    );
    const restarted = toByteArray(wave);
    const split = 44 + Math.round(3 * 0.25 * 48000) * 2;
    expect(restarted.length).toBe(standard.length);
    const expected = Buffer.concat([
      standard.subarray(split),
      standard.subarray(44, split)
    ]);
    expect(Buffer.from(restarted.subarray(44)).equals(expected)).toBe(true);
    expect(voice.onDrumHit.mock.calls).toEqual([[3, "beat", 2 | 4]]);
  } finally {
    stopMetronomeSounds(voice);
    performanceAudio.drumGrooveLoopSupported = false;
  }
});

test.each([750, 60000 / 137, 60000 / 91, 501.43])(
  "cached drum pickups match fresh PCM exactly at %f ms per beat",
  (ms) => {
    const render = (offset: number) => yamahaGrooveWave("original", ms, false, undefined, "4/4", 4, offset);
    const offsets = [0, 3, 7, 1, 0];
    const fresh = offsets.map(offset => {
      yamahaGrooveWave("original", 300, false);
      return render(offset);
    });
    offsets.forEach((offset, index) => expect(render(offset) === fresh[index]).toBe(true));
  }
);

test("switching back reuses the previous native groove until release", () => {
  const codec = require("../src/components/audio-asset-codec");
  const render = (groove: "2" | "4", ms = 421) => yamahaGrooveWave(groove, ms, false);
  const first = render("4");
  const second = render("2");
  const spy = jest.spyOn(codec, "encodeAudioBase64");
  try {
    expect(render("4") === first).toBe(true);
    expect(render("2") === second).toBe(true);
    expect(spy).not.toHaveBeenCalled();
    releasePreviousGroove();
    expect(render("4") === first).toBe(true);
    expect(spy).toHaveBeenCalled();
    expect(render("2", 440) === second).toBe(false);
  } finally {
    spy.mockRestore();
  }
});

test("an individual drum uses compressed PCM preparation with an exact fallback", async () => {
  const {hasInstrumentFLAC,preparedFingeringSupported,prepareFingering}=performanceAudio;
  const prepare=jest.fn().mockResolvedValueOnce(false).mockRejectedValueOnce(new Error("codec")).mockResolvedValueOnce(true);
  try {
    Object.assign(performanceAudio,{hasInstrumentFLAC:true,preparedFingeringSupported:true,prepareFingering:prepare});
    await prepareScoreDrum(0,undefined,65);
    expect(prepare.mock.calls[1][1]).toMatch(/^drum-flac:(22050|48000):65:ZkxhQw/);
    expect(prepare.mock.calls[2][1]===yamahaHitWave(TAB_DRUMS[0].sample,65)).toBe(true);
  } finally {
    Object.assign(performanceAudio,{hasInstrumentFLAC,preparedFingeringSupported,prepareFingering});
  }
});

test("a native drum request populates the shared cache only while current", async () => {
  const controller = new AbortController();
  const previous = performanceAudio.mixDrums;
  const render = () => yamahaGrooveWave("4", 403, false);
  const reference = render();
  yamahaGrooveWave("1", 452, false);
  const mix = jest.fn().mockImplementationOnce(async () => {
    controller.abort();
    return reference;
  }).mockResolvedValue(reference);
  performanceAudio.mixDrums = mix;
  try {
    await expect(prepareYamahaGrooveWave(controller.signal,"4",403,false))
      .rejects.toHaveProperty("name","AbortError");
    const current = new AbortController().signal;
    const result = await prepareYamahaGrooveWave(current,"4",403,false);
    expect(result === reference).toBe(true);
    expect(render() === result).toBe(true);
    await prepareYamahaGrooveWave(current,"4",403,false);
    expect(mix).toHaveBeenCalledTimes(2);
    const {samples,events,frames,rate} = mix.mock.calls[1][0];
    expect(rate).toBe(48000);
    expect(frames).toBe(619008);
    expect(samples.length).toBe(3);
    expect(events.length).toBe(yamahaPattern("4","4/4",4).hits.length);
  } finally {
    performanceAudio.mixDrums = previous;
  }
});

test("interruptible drum rendering matches the synchronous waveform and honors cancellation", async () => {
  const original = yamahaGrooveWave("2", 400, false, undefined, "6/8");
  yamahaGrooveWave("original", 300, false);
  const controller = new AbortController();
  const rendering = prepareYamahaGrooveWave(
    controller.signal,
    "2",
    400,
    false,
    undefined,
    "6/8"
  );
  await expect(rendering).resolves.toBe(original);
  const aborted = new AbortController();
  const stale = prepareYamahaGrooveWave(
    aborted.signal,
    "1",
    1000,
    false,
    undefined,
    "12/8"
  );
  aborted.abort();
  await expect(stale).rejects.toHaveProperty("name", "AbortError");
});

test("a tempo change can cancel drum encoding before the next block", async () => {
  const controller = new AbortController();
  const codec = require("../src/components/audio-asset-codec");
  const encode = codec.encodeAudioBase64;
  const spy = jest.spyOn(codec, "encodeAudioBase64").mockImplementation((bytes) => {
    const encoded = encode(bytes);
    controller.abort();
    return encoded;
  });
  try {
    await expect(
      prepareYamahaGrooveWave(controller.signal, "3", 433, true, undefined, "7/8")
    ).rejects.toHaveProperty("name", "AbortError");
    expect(spy).toHaveBeenCalledTimes(1);
  } finally {
    spy.mockRestore();
  }
});

test("every adapted groove keeps its eighth-note cymbal pulse", () => {
  for (const meter of meters.filter((meter) => meter !== "4/4")) {
    const spacing = meter.endsWith("/8") ? 1 : 0.5;
    for (const groove of drumGrooves) {
      const pattern = yamahaPattern(groove, meter);
      const cymbals = pattern.hits.filter(([, instrument]) =>
        ["hat", "hatOpen", "cymbal"].includes(instrument)
      );
      const count = pattern.beats / spacing;
      expect(
        cymbals
          .map(([position]) => position)
          .filter((position) => Number.isInteger(position / spacing))
      ).toEqual(Array.from({ length: count }, (_, index) => index * spacing));
    }
  }
});

test.each([
  ["1", 0.5, 0.6],
  ["2", 0.125, 0.4],
  ["3", 0.125, 0.4],
  ["4", 0.125, 0.4]
] as const)(
  "%s keeps its recorded opening figure when adapting a quarter to two eighths",
  (groove, start, end) => {
    const original = yamahaPattern(groove, "4/4");
    const adapted = yamahaPattern(groove, "6/8");
    const openingFigure = original.hits.filter(
      ([position, instrument]) =>
        position >= start &&
        position < end &&
        (instrument === "kick" ||
          instrument === "snare" ||
          instrument === "snareSoft")
    );
    expect(openingFigure.length).toBeGreaterThan(0);
    for (const [position, instrument, gain] of openingFigure) {
      expect(adapted.hits).toContainEqual([position * 2, instrument, gain]);
    }
  }
);

test.each([
  ["2/2", [0], [1]],
  ["2/4", [0], [1]],
  ["3/4", [0], [1]],
  ["5/4", [0, 3], [2, 4]],
  ["7/8", [0, 4], [2, 6]],
  ["9/8", [0, 6], [3]],
  ["12/8", [0, 6], [3, 9]]
] as const)(
  "rock uses the expected kick and backbeat in %s",
  (meter, kick, snare) => {
    const { hits } = yamahaPattern("original", meter);
    const strikes = (drum: "kick" | "snare") =>
      hits
        .filter(
          ([position, instrument]) =>
            instrument === drum &&
            Math.abs(position - Math.round(position)) < 0.125
        )
        .map(([position]) => Math.round(position));
    const beats = Number(meter.split("/")[0]);
    expect(strikes("kick")).toEqual([
      ...kick,
      ...kick.map((beat) => beats + beat)
    ]);
    expect(strikes("snare")).toEqual([
      ...snare,
      ...snare.map((beat) => beats + beat)
    ]);
  }
);

test.each(drumGrooves)(
  "groove %s uses the supplied kit on an older bridge and stops pending lights",
  (groove) => {
    jest.useFakeTimers();
    const voice = { onDrumHit: jest.fn() };
    const settings = { ...defaultMetronome, sound: "drums", groove } as const;
    try {
      jest.clearAllMocks();
      playMetronomePulse(settings, 0, 4, voice, 500);
      expect(performanceAudio.dynamicGuitarString).toHaveBeenLastCalledWith(
        `metronome:wood:yamaha-loop:${groove}:500:false:0:4:0`,
        6,
        settings.volume,
        0
      );
      const [, wave] = jest.mocked(performanceAudio.prepareGuitar).mock
        .calls[0];
      const bytes = toByteArray(wave);
      const header = new DataView(
        bytes.buffer,
        bytes.byteOffset,
        bytes.byteLength
      );
      expect(header.getUint16(22, true)).toBe(1);
      expect(header.getUint32(24, true)).toBe(48000);
      expect(bytes.length).toBeGreaterThan(44 + 48000 * 2);
      expect(performanceAudio.startDrumGroove).not.toHaveBeenCalled();
      expect(performanceAudio.metronomeBeat).not.toHaveBeenCalled();
      playMetronomePulse(settings, 1, 4, voice, 500);
      expect(performanceAudio.dynamicGuitarString).toHaveBeenCalledTimes(1);
      stopMetronomeSounds(voice);
      voice.onDrumHit.mockClear();
      jest.advanceTimersByTime(1000);
      expect(voice.onDrumHit).not.toHaveBeenCalled();
    } finally {
      stopMetronomeSounds(voice);
      jest.useRealTimers();
      jest.clearAllMocks();
    }
  }
);

test("older audio bridges play the remaining phrase and restart at its real loop boundary", () => {
  jest.useFakeTimers();
  const voice = {};
  const settings = {
    ...defaultMetronome,
    sound: "drums",
    groove: "3"
  } as const;
  try {
    jest.clearAllMocks();
    playMetronomePulse(settings, 4, 4, voice, 500);
    expect(performanceAudio.dynamicGuitarString).toHaveBeenLastCalledWith(
      "metronome:wood:yamaha-loop:3:500:false:4:4:0",
      6,
      settings.volume,
      0
    );
    jest.advanceTimersByTime(375);
    expect(performanceAudio.dynamicGuitarString).toHaveBeenCalledTimes(1);
    const [, wave] = jest.mocked(performanceAudio.prepareGuitar).mock.calls[0];
    const bytes = toByteArray(wave);
    const header = new DataView(
      bytes.buffer,
      bytes.byteOffset,
      bytes.byteLength
    );
    expect(header.getUint32(40, true)).toBe(12 * 0.5 * 48000 * 2);
    playMetronomePulse(settings, 15, 4, voice, 500);
    expect(
      jest.mocked(performanceAudio.dynamicGuitarString).mock.lastCall?.[0]
    ).toBe("metronome:wood:yamaha-loop:3:500:false:4:4:0");
    expect(performanceAudio.dynamicGuitarString).toHaveBeenCalledTimes(1);
    playMetronomePulse(settings, 16, 4, voice, 500);
    expect(
      jest.mocked(performanceAudio.dynamicGuitarString).mock.lastCall?.[0]
    ).toBe("metronome:wood:yamaha-loop:3:500:false:0:4:0");
    expect(performanceAudio.dynamicGuitarString).toHaveBeenCalledTimes(2);
    playMetronomePulse({ ...settings, volume: 0.5 }, 17, 4, voice, 500);
    const [, suffix] = jest.mocked(performanceAudio.prepareGuitar).mock
      .lastCall!;
    const remaining = toByteArray(suffix);
    expect(remaining.byteLength - 44).toBe(15 * 0.5 * 48000 * 2);
  } finally {
    stopMetronomeSounds(voice);
    jest.useRealTimers();
    jest.clearAllMocks();
  }
});

test.each(["click", "wood", "electric"] as const)(
  "%s uses the same sample and gain in the guitar and metronome",
  (sound) => {
    const settings = { ...defaultMetronome, sound };
    const standalone = { standalone: true };
    const guitar = {};
    const play = jest.mocked(performanceAudio.dynamicGuitarString);
    performanceAudio.hasMetronomeVoice = true;
    try {
      playMetronomePulse(settings, 0, 4, standalone);
      const first = play.mock.lastCall;
      expect(first).toBeDefined();
      playMetronomePulse(settings, 0, 4, guitar);
      expect(play.mock.lastCall).toEqual(first);
    } finally {
      stopMetronomeSounds(guitar);
      jest.clearAllMocks();
    }
  }
);

test("beats one and three each play one distinct accent click", () => {
  const settings = { ...defaultMetronome, accentBeats: [1, 3] as (1 | 3)[] };
  const voice = { standalone: true };
  const play = jest.mocked(performanceAudio.dynamicGuitarString);
  play.mockClear();
  try {
    for (let pulse = 0; pulse < 5; pulse++)
      playMetronomePulse(settings, pulse, 4, voice);
    expect(play.mock.calls).toEqual(
      [true, false, true, false, true].map((accent) => [
        `metronome:wood:${accent ? "accent" : "beat"}:guitar-click`,
        6,
        settings.volume * (accent ? 1 : 0.72),
        0
      ])
    );
  } finally {
    stopMetronomeSounds(voice);
    jest.clearAllMocks();
  }
});

test("wood and vibration use the dedicated voice alongside all six guitar strings", () => {
  const settings = {
    ...defaultMetronome,
    sound: "wood",
    vibration: true,
    division: 2,
    volume: 0.5
  } as const;
  const voice = {};
  playMetronomePulse(settings, 0, 4, voice);
  expect(performanceAudio.dynamicGuitarString).toHaveBeenLastCalledWith(
    "metronome:wood:accent",
    6,
    0.5,
    0.82
  );
  playMetronomePulse(settings, 1, 4, voice);
  expect(performanceAudio.dynamicGuitarString).toHaveBeenLastCalledWith(
    "metronome:wood:sub",
    6,
    0.27,
    0
  );
  playMetronomePulse(
    { ...settings, sound: "click", accent: false, volume: 0 },
    8,
    4,
    voice
  );
  expect(performanceAudio.metronomeBeat).not.toHaveBeenCalled();
  expect(performanceAudio.dynamicGuitarString).toHaveBeenLastCalledWith(
    "metronome:wood:beat:guitar-click",
    6,
    0,
    0.48
  );
  stopMetronomeSounds(voice);
  expect(performanceAudio.stopGuitarString).toHaveBeenCalledTimes(1);
  expect(performanceAudio.stopGuitarString).toHaveBeenCalledWith(6);
});

test("switching the native drum loop to a click cancels pending kit lights", () => {
  jest.useFakeTimers();
  performanceAudio.drumGrooveLoopSupported = true;
  const voice = { standalone: true, onDrumHit: jest.fn() };
  const drums = { ...defaultMetronome, sound: "drums" } as const;
  try {
    jest.clearAllMocks();
    playMetronomePulse(drums, 0, 4, voice, 750);
    jest.advanceTimersByTime(375);
    expect(voice.onDrumHit).toHaveBeenCalledWith(
      0,
      "offbeat",
      expect.any(Number)
    );

    playMetronomePulse(drums, 1, 4, voice, 750);
    expect(jest.getTimerCount()).toBeGreaterThan(0);
    voice.onDrumHit.mockClear();
    playMetronomePulse({ ...drums, sound: "click" }, 1, 4, voice, 750);
    jest.advanceTimersByTime(750);
    expect(voice.onDrumHit).not.toHaveBeenCalled();
    expect(performanceAudio.stopDrumGroove).toHaveBeenCalledTimes(1);
    expect(performanceAudio.dynamicGuitarString).not.toHaveBeenCalled();
    expect(performanceAudio.startDrumGroove).toHaveBeenCalledTimes(2);
  } finally {
    stopMetronomeSounds(voice);
    performanceAudio.drumGrooveLoopSupported = false;
    jest.useRealTimers();
    jest.clearAllMocks();
  }
});

test("leaving an old transport does not stop the new transport's pulse", () => {
  const from = {};
  const to = {};
  jest.clearAllMocks();
  playMetronomePulse(defaultMetronome, 0, 4, from);
  playMetronomePulse(defaultMetronome, 0, 4, to);
  expect(performanceAudio.stopMetronomeBeats).toHaveBeenCalledTimes(1);
  stopMetronomeSounds(from);
  expect(performanceAudio.stopMetronomeBeats).toHaveBeenCalledTimes(1);
  stopMetronomeSounds(to);
  expect(performanceAudio.stopMetronomeBeats).toHaveBeenCalledTimes(2);
});
test("recorded electric sound uses the captured downbeat and regular hit on the shared voice", () => {
  const voice = {};
  const settings = {
    ...defaultMetronome,
    sound: "electric",
    division: 2
  } as const;
  jest.clearAllMocks();
  playMetronomePulse(settings, 0, 4, voice);
  expect(performanceAudio.dynamicGuitarString).toHaveBeenLastCalledWith(
    "metronome:wood:recorded-accent",
    6,
    settings.volume,
    0
  );
  playMetronomePulse(settings, 1, 4, voice);
  expect(performanceAudio.dynamicGuitarString).toHaveBeenLastCalledWith(
    "metronome:wood:recorded-beat",
    6,
    settings.volume,
    0
  );
  expect(performanceAudio.metronomeBeat).not.toHaveBeenCalled();
  stopMetronomeSounds(voice);
});

test("guitar uses a short electric click at the selected volume and prepares it once", () => {
  const voice = { guitarMix: true };
  const settings = { ...defaultMetronome, sound: "electric" } as const;
  jest.clearAllMocks();
  prepareMetronomeSounds(voice, settings);
  playMetronomePulse(settings, 0, 4, voice);
  playMetronomePulse(settings, 1, 4, voice);
  playMetronomePulse(settings, 2, 4, voice);
  const key = "metronome:wood:guitar-beat";
  const calls = jest
    .mocked(performanceAudio.prepareGuitar)
    .mock.calls.filter(([id]) => id === key);
  expect(calls).toHaveLength(1);
  const data = toByteArray(calls[0][1]);
  const wav = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const count = (data.length - 44) / 2;
  const frames = count / wav.getUint16(22, true);
  const samples = Array.from({ length: count }, (_, i) =>
    wav.getInt16(44 + i * 2, true)
  );
  expect(frames / wav.getUint32(24, true)).toBeCloseTo(0.06);
  expect(Math.max(...samples.map(Math.abs))).toBeGreaterThan(32767 * 0.65);
  expect(samples.at(-1)).toBe(0);
  expect(performanceAudio.dynamicGuitarString).toHaveBeenLastCalledWith(
    key,
    6,
    settings.volume,
    0
  );
  stopMetronomeSounds(voice);
});

test("the regular click in Play uses a clear short pulse at the user's volume", () => {
  const voice = { guitarMix: true };
  const settings = {
    ...defaultMetronome,
    sound: "click",
    volume: 0.47
  } as const;
  jest.clearAllMocks();
  playMetronomePulse(settings, 1, 4, voice);
  const key = "metronome:wood:beat:guitar-click";
  const [, wave] = jest.mocked(performanceAudio.prepareGuitar).mock.lastCall!;
  const bytes = toByteArray(wave);
  const wav = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const frames = wav.getUint32(40, true) / 2;
  expect(frames / wav.getUint32(24, true)).toBeCloseTo(0.032);
  expect(
    Math.max(
      ...Array.from({ length: frames }, (_, frame) =>
        Math.abs(wav.getInt16(44 + frame * 2, true))
      )
    )
  ).toBeGreaterThan(8000);
  expect(performanceAudio.dynamicGuitarString).toHaveBeenLastCalledWith(
    key,
    6,
    settings.volume,
    0
  );
  expect(performanceAudio.metronomeBeat).not.toHaveBeenCalled();
  stopMetronomeSounds(voice);
});

describe("free-play guitar metronome", () => {
  let voice: { guitarMix: true };

  beforeEach(() => {
    jest.useFakeTimers({ now: 0 });
    jest.clearAllMocks();
    performanceAudio.guitarClickSupported = true;
    jest
      .mocked(performanceAudio.startGuitarClick)
      .mockReset()
      .mockResolvedValue(true);
    voice = { guitarMix: true };
  });

  afterEach(() => {
    stopMetronomeSounds(voice);
    performanceAudio.guitarClickSupported = false;
    jest.useRealTimers();
  });

  test("live drum replacements seek immediately and only the current run can stop them", async () => {
    const previous = performanceAudio.startDrumGrooveAt;
    const read = performanceAudio.drumPositionMs;
    const seek = jest.fn();
    performanceAudio.startDrumGrooveAt = seek;
    performanceAudio.drumPositionMs = jest.fn();
    performanceAudio.drumGrooveLoopSupported = true;
    const settings = { ...defaultMetronome, sound: "drums", groove: "original", volume: 0.6 } as const;
    try {
      const stopOld = startFreePlayMetronome(settings, 4, 750, 0, true, voice, Date.now);
      await jest.advanceTimersByTimeAsync(975);
      const stopNew = startFreePlayMetronome(settings, 4, 500, 325, false, voice, Date.now);
      expect(seek).toHaveBeenCalledTimes(1);
      expect(seek.mock.calls[0][2]).toBeCloseTo(0.65, 6);
      stopOld();
      await jest.advanceTimersByTimeAsync(3200);
      expect(performanceAudio.stopDrumGroove).not.toHaveBeenCalled();
      expect(seek).toHaveBeenCalledTimes(1);
      stopNew();
      expect(performanceAudio.stopDrumGroove).toHaveBeenCalledTimes(1);
    } finally {
      performanceAudio.startDrumGrooveAt = previous;
      performanceAudio.drumPositionMs = read;
      performanceAudio.drumGrooveLoopSupported = false;
    }
  });

  test.each([750, 60000 / 137, 60000 / 91])("native seek joins without re-encoding at %f ms per beat", async ms => {
    const previous = performanceAudio.startDrumGrooveAt;
    const seek = jest.fn();
    performanceAudio.startDrumGrooveAt = seek;
    performanceAudio.drumGrooveLoopSupported = true;
    const settings = { ...defaultMetronome, sound: "drums", groove: "4" } as const;
    const wave = yamahaGrooveWave("4", ms, true);
    const encoder = jest.spyOn(require("../src/components/audio-asset-codec"), "encodeAudioBase64");
    try {
      startFreePlayMetronome(settings, 4, ms, -0.2 * ms, false, voice, Date.now);
      await jest.advanceTimersByTimeAsync(Math.ceil(ms * 0.8));
      expect(encoder).not.toHaveBeenCalled();
      expect(seek).toHaveBeenCalledTimes(1);
      expect(seek.mock.calls[0][0] === wave).toBe(true);
      const frames = Math.round(32 * ms / 1000 * 48000);
      expect(seek.mock.calls[0][2]).toBe(Math.round(frames / 32) / 48000);
    } finally {
      encoder.mockRestore();
      performanceAudio.startDrumGrooveAt = previous;
      performanceAudio.drumGrooveLoopSupported = false;
    }
  });

  test.each([[12, 0.5], [75, 0.575]])("native pickup accounts for %i ms of timer lateness", (late, expected) => {
    const previous = performanceAudio.startDrumGrooveAt;
    const seek = jest.fn();
    performanceAudio.startDrumGrooveAt = seek;
    performanceAudio.drumGrooveLoopSupported = true;
    try {
      playMetronomePulse({...defaultMetronome, sound:"drums", groove:"original"},1,4,voice,500,late);
      expect(seek.mock.calls[0][2]).toBeCloseTo(expected, 8);
    } finally {
      performanceAudio.startDrumGrooveAt = previous;
      performanceAudio.drumGrooveLoopSupported = false;
    }
  });

  test.each([false, true])("a partial drum pickup resumes once or is discarded on stop (%s)", async (stop) => {
    performanceAudio.drumGrooveLoopSupported = true;
    const codec = require("../src/components/audio-asset-codec");
    const encode = jest.spyOn(codec, "encodeAudioBase64");
    const settings = { ...defaultMetronome, sound: "drums", groove: "original" } as const;
    try {
      const expected = yamahaGrooveWave("original", 510, true, undefined, "4/4", 4, 1);
      yamahaGrooveWave("original", 300, false);
      encode.mockClear();
      const encodeBlock = encode.getMockImplementation()!;
      encode.mockImplementationOnce((bytes) => {
        jest.setSystemTime(Date.now() + 11);
        return encodeBlock(bytes);
      });
      const cancel = startFreePlayMetronome(settings, 4, 510, 0, false, voice, Date.now);
      await jest.advanceTimersByTimeAsync(0);
      expect(encode).toHaveBeenCalledTimes(1);
      if (stop) cancel();
      await jest.advanceTimersByTimeAsync(510);
      if (stop) {
        expect(encode).toHaveBeenCalledTimes(1);
        expect(performanceAudio.startDrumGroove).not.toHaveBeenCalled();
      } else {
        expect(encode).toHaveBeenCalledTimes(Math.ceil(expected.length / 16384));
        expect(jest.mocked(performanceAudio.startDrumGroove).mock.lastCall?.[0] === expected).toBe(true);
      }
    } finally {
      encode.mockRestore();
      performanceAudio.drumGrooveLoopSupported = false;
    }
  });

  test.each([true, false])("an unfinished pickup can defer only one beat and respects stop (%s)", async (stop) => {
    performanceAudio.drumGrooveLoopSupported = true;
    const kit = require("../src/components/yamaha-groove");
    const preload = jest.spyOn(kit, "preloadYamahaGrooveWave");
    const first = { ready: false, cancel: jest.fn(), finish: jest.fn() };
    const retry = { ready: false, cancel: jest.fn(), finish: jest.fn() };
    preload.mockReturnValueOnce(first).mockReturnValueOnce(retry);
    const settings = { ...defaultMetronome, sound: "drums" } as const;
    try {
      const expected = yamahaGrooveWave("original", 501, true, undefined, "4/4", 4, 4);
      yamahaGrooveWave("original", 501, true);
      const cancel = startFreePlayMetronome(settings, 4, 501, -1502, false, voice, Date.now);
      await jest.advanceTimersByTimeAsync(1);
      expect(first.cancel).toHaveBeenCalledTimes(1);
      expect(first.finish).not.toHaveBeenCalled();
      expect(preload.mock.calls.map(call => call[6])).toEqual([3, 4]);
      if (stop) cancel();
      await jest.advanceTimersByTimeAsync(500);
      expect(performanceAudio.startDrumGroove).not.toHaveBeenCalled();
      await jest.advanceTimersByTimeAsync(1);
      expect(preload).toHaveBeenCalledTimes(2);
      if (stop) {
        expect(retry.cancel).toHaveBeenCalledTimes(1);
        expect(performanceAudio.startDrumGroove).not.toHaveBeenCalled();
      } else {
        expect(retry.finish).toHaveBeenCalledTimes(1);
        const calls = jest.mocked(performanceAudio.startDrumGroove).mock.calls;
        expect(calls).toHaveLength(1);
        expect(calls[0][0] === expected).toBe(true);
        expect(calls[0][1]).toBe(settings.volume);
      }
    } finally {
      preload.mockRestore();
      performanceAudio.drumGrooveLoopSupported = false;
    }
  });

  test.each([true, false])("drums enter mid-bar using the prepared offset (native %s)", async (native) => {
    performanceAudio.drumGrooveLoopSupported = native;
    const codec = require("../src/components/audio-asset-codec");
    const encode = jest.spyOn(codec, "encodeAudioBase64");
    const settings = { ...defaultMetronome, sound: "drums", groove: "original" } as const;
    try {
      const expected = yamahaGrooveWave("original", 500, true,
        native ? undefined : { offset: 2, beatsPerBar: 4, barPhase: 2, accent: true },
        "4/4", 4, 2);
      yamahaGrooveWave("original", 300, false);
      encode.mockClear();
      startFreePlayMetronome(settings, 4, 500, -625, false, voice, Date.now);
      await jest.advanceTimersByTimeAsync(374);
      expect(encode).toHaveBeenCalled();
      expect(performanceAudio.startDrumGroove).not.toHaveBeenCalled();
      expect(performanceAudio.prepareGuitar).not.toHaveBeenCalled();
      encode.mockClear();
      await jest.advanceTimersByTimeAsync(1);
      expect(encode).not.toHaveBeenCalled();
      const wave = native
        ? jest.mocked(performanceAudio.startDrumGroove).mock.lastCall?.[0]
        : jest.mocked(performanceAudio.prepareGuitar).mock.lastCall?.[1];
      expect(wave === expected).toBe(true);
    } finally {
      encode.mockRestore();
      performanceAudio.drumGrooveLoopSupported = false;
    }
  });

  test.each([
    [true, false, 3],
    [false, false, 0],
    [false, true, 8]
  ] as const)("native drums update only for gain or haptics (accent %s, vibrate %s)", (accent, vibration, count) => {
    performanceAudio.drumGrooveLoopSupported = true;
    try {
      const settings = { ...defaultMetronome, sound: "drums", accent, vibration } as const;
      startFreePlayMetronome(settings, 4, 500, 0, true, voice, Date.now);
      const initialGain = jest.mocked(performanceAudio.startDrumGroove).mock.lastCall![1];
      expect(initialGain).toBe(settings.volume);
      const updates = jest.mocked(performanceAudio.updateDrumGroove);
      for (let beat = 0; beat < 8; beat++) {
        if (beat) jest.advanceTimersByTime(500);
        const strong = accent && beat % 4 === 0;
        expect(updates.mock.lastCall ?? [initialGain, 0]).toEqual([
          settings.volume * (accent && !strong ? 0.85 : 1),
          vibration ? (strong ? 0.82 : 0.48) : 0
        ]);
      }
      expect(updates).toHaveBeenCalledTimes(count);
    } finally {
      performanceAudio.drumGrooveLoopSupported = false;
    }
  });

  test.each([
    {
      sound: "click",
      samples: ["sub:guitar-click", "beat:guitar-click", "accent:guitar-click"],
      gains: [0.5, 0.5, 0.5]
    },
    {
      sound: "wood",
      samples: ["sub", "beat", "accent"],
      gains: [0.27, 0.38, 0.5]
    },
    {
      sound: "electric",
      samples: ["guitar-beat", "guitar-beat", "guitar-accent"],
      gains: [0.5, 0.5, 0.5]
    }
  ] as const)(
    "starts $sound immediately and hands its sounds and dynamics to the native clock",
    async ({ sound, samples, gains }) => {
      const settings = {
        ...defaultMetronome,
        sound,
        volume: 0.5,
        vibration: true,
        division: 4
      } as const;
      const stop = startFreePlayMetronome(
        settings,
        3,
        480,
        0,
        true,
        voice,
        Date.now
      );
      const keys = samples.map((sample) => `metronome:wood:${sample}`);
      expect(performanceAudio.dynamicGuitarString).toHaveBeenCalledTimes(1);
      expect(performanceAudio.dynamicGuitarString).toHaveBeenCalledWith(
        keys[2],
        6,
        0.5,
        0.82
      );
      const prepared = jest
        .mocked(performanceAudio.prepareGuitar)
        .mock.calls.map(([key]) => key);
      expect(prepared).toEqual(expect.arrayContaining(keys));
      expect(performanceAudio.startGuitarClick).toHaveBeenCalledWith(
        keys,
        gains,
        480,
        4,
        3,
        true,
        1,
        120,
        true
      );
      await jest.advanceTimersByTimeAsync(5000);
      expect(performanceAudio.dynamicGuitarString).toHaveBeenCalledTimes(1);
      expect(performanceAudio.startGuitarClick).toHaveBeenCalledTimes(1);
      stop();
      expect(performanceAudio.stopGuitarClick).toHaveBeenCalledTimes(1);
      expect(performanceAudio.stopGuitarString).toHaveBeenCalledWith(6);
    }
  );

  test.each([2, 3, 4] as const)("native click with division %i wakes JS only on haptic beats", division => {
    const old = performanceAudio.drumGrooveLoopSupported;
    performanceAudio.drumGrooveLoopSupported = true;
    const ticks = jest.spyOn(global, "setTimeout");
    try {
      const settings = { ...defaultMetronome, division, vibration: true };
      const stop = startFreePlayMetronome(settings, 4, 480, 0, true, voice, Date.now);
      ticks.mockClear();
      jest.advanceTimersByTime(1920);
      expect(performanceAudio.startDrumGroove).toHaveBeenCalledTimes(1);
      expect(jest.mocked(performanceAudio.updateDrumGroove).mock.calls.map(c => c[1]))
        .toEqual([0.82, 0.48, 0.48, 0.48, 0.82]);
      expect(ticks).toHaveBeenCalledTimes(4);
      stop();
      expect(jest.getTimerCount()).toBe(0);
    } finally {
      ticks.mockRestore();
      performanceAudio.drumGrooveLoopSupported = old;
    }
  });

  test("a native bar starts on a subdivision and vibrates at the next whole beat", () => {
    const old = performanceAudio.drumGrooveLoopSupported;
    performanceAudio.drumGrooveLoopSupported = true;
    try {
      const settings = { ...defaultMetronome, division: 4, vibration: true } as const;
      const stop = startFreePlayMetronome(settings, 4, 480, -30, false, voice, Date.now);
      jest.advanceTimersByTime(89);
      expect(performanceAudio.startDrumGroove).not.toHaveBeenCalled();
      jest.advanceTimersByTime(1);
      expect(performanceAudio.startDrumGroove).toHaveBeenCalledTimes(1);
      jest.advanceTimersByTime(359);
      expect(performanceAudio.updateDrumGroove).not.toHaveBeenCalled();
      jest.advanceTimersByTime(1);
      expect(performanceAudio.updateDrumGroove).toHaveBeenCalledWith(settings.volume, 0.48);
      stop();
    } finally {
      performanceAudio.drumGrooveLoopSupported = old;
    }
  });

  test("enabling vibration silently mid-bar preserves the next native subdivision", () => {
    jest.setSystemTime(1090);
    const settings = {
      ...defaultMetronome,
      division: 2,
      accent: false,
      volume: 0,
      vibration: true
    } as const;
    const stop = startFreePlayMetronome(
      settings,
      3,
      500,
      200,
      false,
      voice,
      Date.now
    );
    expect(performanceAudio.dynamicGuitarString).not.toHaveBeenCalled();
    expect(performanceAudio.prepareGuitarHaptics).toHaveBeenCalledTimes(1);
    expect(performanceAudio.startGuitarClick).toHaveBeenCalledWith(
      expect.any(Array),
      [0, 0, 0],
      500,
      2,
      3,
      false,
      4,
      110,
      true
    );
    stop();
  });

  test("a fractional 85 BPM beat fits the native start-delay range in 6/8", () => {
    const beatMs = 60000 / 85;
    // Adding this process uptime to the interval rounds the JS deadline up by one ULP.
    const origin = 319;
    jest.setSystemTime(origin);
    startFreePlayMetronome(
      defaultMetronome,
      6,
      beatMs,
      origin,
      true,
      voice,
      Date.now
    );
    const [, , , , beats, , pulse, delay] = jest.mocked(
      performanceAudio.startGuitarClick
    ).mock.calls[0];
    expect(beats).toBe(6);
    expect(pulse).toBe(1);
    expect(delay).toBe(beatMs);
  });

  test.each([
    ["click", true],
    ["click", false],
    ["drums", true],
    ["drums", false]
  ] as const)(
    "muted %s leaves both clocks idle (native available: %s)",
    (sound, native) => {
      const previousVoice = performanceAudio.hasMetronomeVoice;
      const previousDrums = performanceAudio.drumGrooveLoopSupported;
      performanceAudio.guitarClickSupported = native;
      performanceAudio.drumGrooveLoopSupported = native;
      performanceAudio.hasMetronomeVoice = true;
      try {
        const settings = {
          ...defaultMetronome,
          sound,
          volume: 0,
          vibration: false
        };
        startFreePlayMetronome(settings, 4, 500, 0, true, voice, Date.now);
        expect(jest.getTimerCount()).toBe(0);
        expect(performanceAudio.prepareGuitar).not.toHaveBeenCalled();
        expect(performanceAudio.startGuitarClick).not.toHaveBeenCalled();
        expect(performanceAudio.dynamicGuitarString).not.toHaveBeenCalled();
        expect(performanceAudio.startDrumGroove).not.toHaveBeenCalled();
      } finally {
        stopMetronomeSounds(voice);
        performanceAudio.hasMetronomeVoice = previousVoice;
        performanceAudio.drumGrooveLoopSupported = previousDrums;
      }
    }
  );

  test.each(["unavailable", "rejected", "declined"] as const)(
    "an %s native clock keeps the fallback phase and discards overdue subdivisions",
    async (bridge) => {
      performanceAudio.guitarClickSupported = bridge !== "unavailable";
      if (bridge === "rejected")
        jest
          .mocked(performanceAudio.startGuitarClick)
          .mockRejectedValueOnce(new Error("unavailable"));
      if (bridge === "declined")
        jest
          .mocked(performanceAudio.startGuitarClick)
          .mockResolvedValueOnce(false);
      const settings = {
        ...defaultMetronome,
        sound: "wood",
        division: 2,
        vibration: true,
        volume: 0.5
      } as const;
      let stallMs = 0;
      const stop = startFreePlayMetronome(
        settings,
        4,
        500,
        0,
        true,
        voice,
        () => Date.now() + stallMs
      );
      await jest.advanceTimersByTimeAsync(0);
      const play = jest.mocked(performanceAudio.dynamicGuitarString);
      expect(play).toHaveBeenCalledTimes(1);
      expect(performanceAudio.startGuitarClick).toHaveBeenCalledTimes(
        bridge === "unavailable" ? 0 : 1
      );
      jest.mocked(performanceAudio.prepareGuitar).mockClear();
      // The first timer can only run at 860 ms, well after the 750 ms subdivision.
      stallMs = 610;
      jest.advanceTimersByTime(389);
      expect(play).toHaveBeenCalledTimes(1);
      jest.advanceTimersByTime(1);
      expect(play).toHaveBeenCalledTimes(2);
      expect(play).toHaveBeenLastCalledWith(
        "metronome:wood:beat",
        6,
        0.38,
        0.48
      );
      // If native startup failed because a sample was evicted, replenish it on the fallback attack.
      expect(performanceAudio.prepareGuitar).toHaveBeenCalledWith(
        "metronome:wood:beat",
        expect.any(String)
      );
      // The next callback wakes 9 ms into the following bar. Only its downbeat is due.
      stallMs += 759;
      jest.advanceTimersByTime(250);
      expect(play).toHaveBeenCalledTimes(3);
      expect(play).toHaveBeenLastCalledWith(
        "metronome:wood:accent",
        6,
        0.5,
        0.82
      );
      jest.advanceTimersByTime(240);
      expect(play).toHaveBeenCalledTimes(3);
      jest.advanceTimersByTime(1);
      expect(play).toHaveBeenCalledTimes(4);
      expect(play).toHaveBeenLastCalledWith("metronome:wood:sub", 6, 0.27, 0);
      stop();
      jest.advanceTimersByTime(2000);
      expect(play).toHaveBeenCalledTimes(4);
    }
  );

  test("replacing a fallback clock on the same guitar invalidates the old stop callback", () => {
    performanceAudio.guitarClickSupported = false;
    const stopOld = startFreePlayMetronome(
      defaultMetronome,
      4,
      500,
      0,
      true,
      voice,
      Date.now
    );
    const stopNew = startFreePlayMetronome(
      defaultMetronome,
      4,
      500,
      0,
      false,
      voice,
      Date.now
    );
    stopOld();
    jest.advanceTimersByTime(500);
    expect(performanceAudio.dynamicGuitarString).toHaveBeenCalledTimes(2);
    stopNew();
    jest.advanceTimersByTime(500);
    expect(performanceAudio.dynamicGuitarString).toHaveBeenCalledTimes(2);
  });

  test("a late native startup failure cannot revive a stopped clock after restarting on the same guitar", async () => {
    let finishStart!: (ready: boolean) => void;
    jest.mocked(performanceAudio.startGuitarClick).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishStart = resolve;
        })
    );
    const stopOld = startFreePlayMetronome(
      defaultMetronome,
      4,
      500,
      0,
      true,
      voice,
      Date.now
    );
    jest.advanceTimersByTime(90);
    stopOld();
    const stopNew = startFreePlayMetronome(
      defaultMetronome,
      4,
      500,
      0,
      false,
      voice,
      Date.now
    );
    stopOld();
    finishStart(false);
    await jest.advanceTimersByTimeAsync(3000);
    expect(performanceAudio.dynamicGuitarString).toHaveBeenCalledTimes(1);
    expect(performanceAudio.startGuitarClick).toHaveBeenCalledTimes(2);
    expect(performanceAudio.stopGuitarClick).toHaveBeenCalledTimes(1);
    stopNew();
    expect(performanceAudio.stopGuitarClick).toHaveBeenCalledTimes(2);
  });
});

test("a muted click loop keeps its phase and forwards only gain changes and haptics", () => {
  jest.clearAllMocks();
  const voice = { standalone: true };
  performanceAudio.drumGrooveLoopSupported = true;
  try {
    for (let pulse = 0; pulse < 32; pulse++) {
      playMetronomePulse({
        ...defaultMetronome,
        division: 4,
        volume: pulse < 10 || pulse >= 19 ? 0 : 0.25,
        vibration: pulse >= 16
      }, pulse, 4, voice, 500);
    }
    expect(performanceAudio.startDrumGroove).toHaveBeenCalledTimes(1);
    expect(performanceAudio.startDrumGroove).toHaveBeenCalledWith(expect.any(String), 0);
    expect(jest.mocked(performanceAudio.updateDrumGroove).mock.calls).toEqual([
      [0.25, 0], [0.25, 0.82], [0, 0], [0, 0.48], [0, 0.48], [0, 0.48]
    ]);
    stopMetronomeSounds(voice);
    expect(performanceAudio.stopDrumGroove).toHaveBeenCalledTimes(1);
  } finally {
    stopMetronomeSounds(voice);
    performanceAudio.drumGrooveLoopSupported = false;
    jest.clearAllMocks();
  }
});

test("standalone native loops prepare individual sounds only for fallback playback", () => {
  const voice = { standalone: true };
  const settings = { ...defaultMetronome, sound: "electric" as const };
  jest.clearAllMocks();
  performanceAudio.drumGrooveLoopSupported = true;
  try {
    prepareMetronomeSounds(voice, settings);
    expect(performanceAudio.prepareGuitarHaptics).not.toHaveBeenCalled();
    prepareMetronomeSounds(voice, { ...settings, vibration: true });
    expect(performanceAudio.prepareGuitarHaptics).toHaveBeenCalledTimes(1);
    playMetronomePulse(settings, 0, 4, voice, 500);
    expect(performanceAudio.prepareGuitar).not.toHaveBeenCalled();
    expect(performanceAudio.startDrumGroove).toHaveBeenCalledTimes(1);
    playMetronomePulse(settings, 0, 32, voice, 2000);
    expect(performanceAudio.prepareGuitar).toHaveBeenCalledTimes(1);
    expect(performanceAudio.prepareGuitar).toHaveBeenCalledWith(
      "metronome:wood:recorded-accent", expect.any(String)
    );
    expect(performanceAudio.dynamicGuitarString).toHaveBeenCalledTimes(1);
  } finally {
    stopMetronomeSounds(voice);
    performanceAudio.drumGrooveLoopSupported = false;
    jest.clearAllMocks();
  }
});

test.each([false, true])("partially encoded click bars cancel or resume on Play (cancel %s)", async cancel => {
  jest.useFakeTimers();
  const voice = { standalone: true };
  const settings = { ...defaultMetronome, sound: "electric" as const };
  const codec = require("../src/components/audio-asset-codec");
  const encode = jest.spyOn(codec, "encodeAudioBase64");
  const turn = jest.spyOn(require("../src/components/cooperative-work"), "backgroundTurn");
  const ms = cancel ? 513 : 517;
  const start = jest.mocked(performanceAudio.startDrumGroove);
  performanceAudio.drumGrooveLoopSupported = true;
  try {
    // Build a reference, then evict it from the single-bar cache.
    playMetronomePulse(settings, 0, 3, voice, ms);
    const expected = start.mock.calls.at(-1)![0];
    const blocks = encode.mock.calls.length;
    playMetronomePulse(settings, 0, 3, voice, 509);
    stopMetronomeSounds(voice);
    encode.mockClear();
    start.mockClear();
    const encodeBlock = encode.getMockImplementation()!;
    encode.mockImplementationOnce(bytes => {
      jest.setSystemTime(Date.now() + 5);
      return encodeBlock(bytes);
    });
    turn.mockImplementationOnce((signal: unknown) => new Promise<void>(resolve =>
      (signal as AbortSignal).addEventListener("abort", () => resolve())
    ));
    const cleanup = preloadClick(settings, 3, ms);
    jest.advanceTimersByTime(120);
    expect(encode).toHaveBeenCalledTimes(1);
    expect(start).not.toHaveBeenCalled();
    if (cancel) cleanup?.();
    playMetronomePulse(settings, 0, 3, voice, ms);
    cleanup?.();
    await jest.advanceTimersByTimeAsync(1);
    expect(start.mock.calls.at(-1)![0] === expected).toBe(true);
    expect(encode).toHaveBeenCalledTimes(blocks + Number(cancel));
  } finally {
    turn.mockRestore();
    encode.mockRestore();
    stopMetronomeSounds(voice);
    performanceAudio.drumGrooveLoopSupported = false;
    jest.clearAllMocks();
    jest.useRealTimers();
  }
});

test("dense click bars reuse matching pulses and a cold start satisfies queued preload", () => {
  jest.useFakeTimers();
  const voice = { standalone: true };
  const settings = {
    ...defaultMetronome,
    sound: "electric" as const,
    division: 4 as const
  };
  const codec = require("../src/components/audio-asset-codec");
  const encode = jest.spyOn(codec, "encodeAudioBase64");
  performanceAudio.drumGrooveLoopSupported = true;
  try {
    preloadClick(settings, 12, 500);
    playMetronomePulse(settings, 0, 12, voice, 500);
    const start = jest.mocked(performanceAudio.startDrumGroove);
    const wave = start.mock.calls.at(-1)![0];
    expect(encode.mock.calls.length).toBeGreaterThan(0);
    expect(encode.mock.calls.length).toBeLessThan(48);
    encode.mockClear();
    jest.advanceTimersByTime(150);
    stopMetronomeSounds(voice);
    playMetronomePulse(settings, 0, 12, voice, 500);
    expect(encode).not.toHaveBeenCalled();
    expect(start.mock.calls.at(-1)![0] === wave).toBe(true);
    stopMetronomeSounds(voice);
    playMetronomePulse(settings, 1, 12, voice, 500);
    expect(start.mock.calls.at(-1)![0] === wave).toBe(false);
  } finally {
    stopMetronomeSounds(voice);
    performanceAudio.drumGrooveLoopSupported = false;
    encode.mockRestore();
    jest.clearAllMocks();
    jest.useRealTimers();
  }
});

test.each([50.01, 743.17])(
  "fractional intervals keep electric attacks aligned across base64 blocks at %s ms",
  (ms) => {
    const voice = { standalone: true };
    performanceAudio.drumGrooveLoopSupported = true;
    try {
      const settings = {
        ...defaultMetronome,
        sound: "electric" as const,
        accent: false
      };
      playMetronomePulse(settings, 0, 7, voice, ms);
      const wave = jest
        .mocked(performanceAudio.startDrumGroove)
        .mock.calls.at(-1)![0];
      const bytes = toByteArray(wave);
      const header = new DataView(bytes.buffer);
      const stride = header.getUint16(32, true);
      const rate = header.getUint32(24, true);
      const offset = (i: number) =>
        44 + Math.round((i * rate * ms) / 1000) * stride;
      expect(bytes.length).toBe(offset(7));
      const attack = bytes.slice(44, 44 + Math.round(rate * 0.03) * stride);
      expect(attack.some(Boolean)).toBe(true);
      for (let i = 1; i < 7; i++)
        expect(attack.every((v, j) => bytes[offset(i) + j] === v)).toBe(true);
    } finally {
      stopMetronomeSounds(voice);
      performanceAudio.drumGrooveLoopSupported = false;
      jest.clearAllMocks();
    }
  }
);

test.each(["click", "wood", "electric"] as const)(
  "%s stays on the audio clock through late UI ticks and strumming",
  (sound) => {
    jest.useFakeTimers();
    jest.clearAllMocks();
    performanceAudio.drumGrooveLoopSupported = true;
    const solo = { standalone: true };
    const play = {};
    const settings = {
      ...defaultMetronome,
      sound,
      accentBeats: [1, 3] as (1 | 3)[]
    };
    try {
      preloadClick(settings, 4, 500);
      jest.advanceTimersByTime(150);
      playMetronomePulse(settings, 0, 4, solo, 500);
      playMetronomePulse(settings, 5, 4, solo, 500, 160);
      expect(performanceAudio.startDrumGroove).toHaveBeenCalledTimes(1);
      const stop = startFreePlayMetronome(
        settings,
        4,
        500,
        Date.now(),
        true,
        play,
        Date.now
      );
      jest.advanceTimersByTime(8900);
      const calls = jest.mocked(performanceAudio.startDrumGroove).mock.calls;
      expect(calls).toHaveLength(2);
      expect(calls[1][0] === calls[0][0]).toBe(true);
      const bytes = toByteArray(calls[1][0]);
      const wav = new DataView(bytes.buffer);
      const step = wav.getUint32(28, true) / 2;
      expect(bytes.length).toBe(44 + 4 * step);
      const beat = (i: number) =>
        bytes.slice(44 + i * step, 44 + (i + 1) * step);
      for (let i = 0; i < 4; i++) {
        expect(
          beat(i)
            .slice(0, step / 10)
            .some(Boolean)
        ).toBe(true);
        expect(beat(i).slice(-wav.getUint16(32, true)).some(Boolean)).toBe(
          false
        );
      }
      expect(beat(0).every((v, i) => v === bytes[44 + 2 * step + i])).toBe(
        true
      );
      expect(beat(0).some((v, i) => v !== bytes[44 + step + i])).toBe(true);
      expect(performanceAudio.dynamicGuitarString).not.toHaveBeenCalled();
      expect(performanceAudio.startGuitarClick).not.toHaveBeenCalled();
      stop();
      expect(performanceAudio.stopDrumGroove).toHaveBeenCalledTimes(2);
    } finally {
      stopMetronomeSounds(solo);
      stopMetronomeSounds(play);
      performanceAudio.drumGrooveLoopSupported = false;
      jest.useRealTimers();
      jest.clearAllMocks();
    }
  }
);
