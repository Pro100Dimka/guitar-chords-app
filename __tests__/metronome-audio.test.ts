import { performanceAudio } from "../src/components/performance-audio";
import { toByteArray } from "base64-js";
import {
  playMetronomePulse,
  prepareMetronomeSounds,
  stopMetronomeSounds
} from "../src/components/metronome-audio";
import {
  defaultMetronome,
  drumGrooves
} from "../src/components/metronome-settings";

jest.mock("../src/components/performance-audio", () => ({
  performanceAudio: {
    sampleRate: 48000,
    hasMetronomeVoice: true,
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
    expect(header.getUint32(24, true)).toBe(22050);
    expect(header.getUint32(40, true)).toBe(8 * 0.75 * 22050 * 4);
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
      expect(header.getUint16(22, true)).toBe(2);
      expect(header.getUint32(24, true)).toBe(22050);
      expect(bytes.length).toBeGreaterThan(44 + 22050 * 4);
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

test("older audio bridges play a full Yamaha phrase without restarting on subdivisions", () => {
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
      "metronome:wood:yamaha-loop:3:500:false:0:4:0",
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
    expect(header.getUint32(40, true)).toBe(16 * 0.5 * 22050 * 4);
    playMetronomePulse(settings, 19, 4, voice, 500);
    expect(
      jest.mocked(performanceAudio.dynamicGuitarString).mock.lastCall?.[0]
    ).toBe("metronome:wood:yamaha-loop:3:500:false:0:4:0");
    expect(performanceAudio.dynamicGuitarString).toHaveBeenCalledTimes(1);
    playMetronomePulse(settings, 20, 4, voice, 500);
    expect(
      jest.mocked(performanceAudio.dynamicGuitarString).mock.lastCall?.[0]
    ).toBe("metronome:wood:yamaha-loop:3:500:false:0:4:0");
    expect(performanceAudio.dynamicGuitarString).toHaveBeenCalledTimes(2);
    playMetronomePulse({ ...settings, volume: 0.5 }, 21, 4, voice, 500);
    const [, suffix] = jest.mocked(performanceAudio.prepareGuitar).mock
      .lastCall!;
    const remaining = toByteArray(suffix);
    expect(remaining.byteLength - 44).toBe(15 * 0.5 * 22050 * 4);
  } finally {
    stopMetronomeSounds(voice);
    jest.useRealTimers();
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
  expect(performanceAudio.metronomeBeat).toHaveBeenCalledWith(1, 0);
  expect(performanceAudio.dynamicGuitarString).toHaveBeenLastCalledWith(
    "metronome:wood:beat",
    6,
    0,
    0.48
  );
  stopMetronomeSounds(voice);
  expect(performanceAudio.stopGuitarString).toHaveBeenCalledTimes(1);
  expect(performanceAudio.stopGuitarString).toHaveBeenCalledWith(6);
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
  prepareMetronomeSounds(voice);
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
