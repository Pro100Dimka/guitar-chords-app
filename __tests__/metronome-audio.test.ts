import { performanceAudio } from "../src/components/performance-audio";
import {
  playMetronomePulse,
  stopMetronomeSounds
} from "../src/components/metronome-audio";
import { defaultMetronome } from "../src/components/metronome-settings";

jest.mock("../src/components/performance-audio", () => ({
  performanceAudio: {
    sampleRate: 48000,
    hasMetronomeVoice: true,
    prepareGuitar: jest.fn(),
    metronomeBeat: jest.fn(),
    dynamicGuitarString: jest.fn(),
    stopMetronomeBeats: jest.fn(),
    stopGuitarString: jest.fn()
  }
}));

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
