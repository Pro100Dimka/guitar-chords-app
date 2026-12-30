import React from "react";
import Renderer, { act } from "react-test-renderer";
import {
  AppState,
  Alert,
  Linking,
  Platform,
  ImageBackground,
  StyleSheet,
  Text,
  TextInput,
  Dimensions,
  View
} from "react-native";
import { Gesture } from "react-native-gesture-handler";
import NoteIndicator from "../src/screens/tuner/note-indicator";
import { Action } from "../src/screens/song/tools";
import Tuner from "../src/screens/tuner/tuner";
import RequireMicAccess from "../src/screens/tuner";
import Buttons from "../src/screens/tuner/buttons";
import MicrophoneStream from "../src/screens/tuner/MicrophoneStream";
import checkMicPermission from "../src/components/permissions";
import { chromaticLayout } from "../src/screens/tuner/chromatic-layout";
import * as guitarAudio from "../src/components/guitar-audio";
import { performanceAudio } from "../src/components/performance-audio";
import {
  calibratedNote,
  signalLevels
} from "../src/screens/tuner/chromatic-signal";
import { usePreferences } from "../src/components/preferences";
import palette from "../src/theme/palette";

test.each([true, false])(
  "signal visualization handles short, large and invalid samples: %s",
  (spectrum) => {
    for (const samples of [
      [0.5],
      [NaN, Infinity, -Infinity, 0.2],
      Array(200000).fill(0.1)
    ]) {
      const levels = signalLevels(samples, 44100, spectrum);
      expect(levels).toHaveLength(spectrum ? 32 : 128);
      expect(
        levels.every((value) => Number.isFinite(value) && Math.abs(value) <= 1)
      ).toBe(true);
    }
  }
);
jest.mock("../src/components/database", () => ({
  db: { transaction: jest.fn() }
}));

jest.mock("../src/screens/tuner/MicrophoneStream", () => ({
  setKeepAwake: jest.fn(),
  setTargetNotes: jest.fn(),
  addListener: jest.fn(),
  removeListener: jest.fn(),
  startRecording: jest.fn(),
  restartRecording: jest.fn().mockResolvedValue(true),
  stopRecording: jest.fn()
}));
jest.mock("../src/components/permissions", () => jest.fn());
let mockFocused = true;
jest.mock("@react-navigation/native", () => ({
  useIsFocused: () => mockFocused
}));
jest.mock("react-native-safe-area-context", () => ({
  SafeAreaView: require("react-native").View,
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 })
}));
jest.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, values?: Record<string, string>) =>
      key === "TunerReading"
        ? `${values?.note} ${values?.frequency} ${values?.status}`
        : key
  })
}));
jest.mock("@shopify/react-native-skia", () => ({
  Canvas: "Canvas",
  Group: "Group",
  ColorType: { RGBA_8888: 4 },
  AlphaType: { Unpremul: 3 }
}));
jest.mock("react-native-reanimated", () => ({
  useSharedValue: (value: unknown) =>
    require("react").useRef({ value }).current,
  withTiming: (value: unknown) => value
}));
const mockUIQueue: (() => void)[] = [];
jest.mock("react-native-worklets", () => ({
  runOnJS: (fn: unknown) => fn,
  scheduleOnUI: (fn: (...args: unknown[]) => void, ...args: unknown[]) =>
    mockUIQueue.push(() => fn(...args))
}));
jest.mock("react-native-gesture-handler", () => ({
  GestureDetector: "GestureDetector",
  Gesture: {
    Manual: jest.fn(() =>
      jest.requireActual("react-native-gesture-handler").Gesture.Manual()
    )
  }
}));
jest.mock("../src/screens/tuner/strings", () => ({
  __esModule: true,
  NECK_EXTENSION_RATIO: 680 / 2216,
  BRIDGE_Y_RATIO: 0.92,
  default: () => null
}));
jest.mock("../src/screens/tuner/note-indicator", () => () => null);
jest.mock("../src/screens/tuner/chormatic-wheel", () => ({
  __esModule: true,
  default: () => null,
  chromaticLayout: jest.requireActual("../src/screens/tuner/chromatic-layout")
    .chromaticLayout
}));
jest.mock("../src/screens/tuner/buttons", () => () => null);
jest.mock("../src/screens/tuner/config", () => ({
  autoDetect: true,
  selectedInstrument: "guitar",
  instruments: {
    guitar: { ...jest.requireActual("../src/screens/tuner/config/guitar-classic").default },
    chromatic: { stringNotes: [] }
  }
}));

let screen: Renderer.ReactTestRenderer;

test.each([
  [240, 960],
  [320, 360],
  [390, 640],
  [430, 740],
  [568, 220],
  [844, 300],
  [900, 255],
  [768, 900]
])(
  "all chromatic notes fit in one row with 44-point height on %s × %s",
  (width, height) => {
    const layout = chromaticLayout(width, height);
    expect(layout.columns).toBe(12);
    expect(layout.cellWidth * layout.columns + 16).toBeCloseTo(
      layout.panelWidth
    );
    expect(layout.rowHeight).toBe(44);
    expect(layout.panelHeight).toBe(
      (12 / layout.columns) * layout.rowHeight + 16
    );
    expect(layout.octaveTop + 44).toBeLessThanOrEqual(height);
    if (width > height) {
      expect(layout.panelLeft).toBeGreaterThanOrEqual(
        layout.hole.x + layout.hole.width + 19.99
      );
      expect(layout.panelLeft + layout.panelWidth).toBeLessThanOrEqual(
        width - 67.99
      );
    }
  }
);

test("tuner readiness reuses the Skia scene until geometry or tuning changes", async () => {
  const previous = usePreferences.getState();
  usePreferences.setState({ instrument: "guitar", tuning: "standard" });
  try {
    await act(async () => {
      screen = Renderer.create(<Tuner active />);
    });
    const scene = () =>
      screen.root.find((node) => String(node.type) === "Canvas").props.children;
    const resize = (width: number) =>
      screen.root
        .findAll((node) => typeof node.props.onLayout === "function")[0]
        .props.onLayout({ nativeEvent: { layout: { width, height: 800 } } });
    await act(async () => resize(400));
    const scenes = new Set([scene()]);
    jest.mocked(Gesture.Manual).mockClear();
    for (const notify of [
      screen.root.findByType(ImageBackground).props.onLoad,
      screen.root.findByType(NoteIndicator).props.onReady,
      screen.root.findByType(require("../src/screens/tuner/strings").default).props.onReady,
      screen.root.findByType(Buttons).props.onReady
    ]) {
      await act(async () => notify());
      scenes.add(scene());
    }
    expect(scenes.size).toBe(1);
    expect(Gesture.Manual).not.toHaveBeenCalled();
    await act(async () => resize(412));
    expect(Gesture.Manual).toHaveBeenCalledTimes(1);
    expect(scenes.has(scene())).toBe(false);
    expect(screen.root.findByType(NoteIndicator).props.width).toBe(412);
    const resized = scene();
    await act(async () => usePreferences.setState({
      tuning: "custom", customTuning: [38, 45, 50, 55, 59, 64]
    }));
    expect(scene() === resized).toBe(false);
  } finally {
    await act(async () => usePreferences.setState(previous));
  }
});

test.each([
  { delay: 0, emptyFrames: 0 },
  { delay: 12000, emptyFrames: 0 },
  { delay: 90000, emptyFrames: 0 },
  { delay: 0, emptyFrames: 4 }
])(
  "first-frame validation waits for a real painted pixel: %j",
  async ({ delay, emptyFrames }) => {
    jest.useFakeTimers();
    const previous = usePreferences.getState().instrument;
    usePreferences.setState({ instrument: "guitar" });
    const readPixels = jest.fn(() => new Uint8Array([2, 3, 3, 255]));
    for (let i = 0; i < emptyFrames; i++) {
      readPixels.mockReturnValueOnce(new Uint8Array([0, 0, 0, 0]));
    }
    const dispose = jest.fn();
    const snapshot = jest.fn(async () => {
      if (delay)
        await new Promise<void>((resolve) => setTimeout(resolve, delay));
      return { readPixels, dispose };
    });
    try {
      await act(async () => {
        screen = Renderer.create(<Tuner active />, {
          createNodeMock: (element) =>
            element.type === "Canvas"
              ? { makeImageSnapshotAsync: snapshot }
              : null
        });
      });
      await act(async () => {
        screen.root
          .findAll((node) => typeof node.props.onLayout === "function")[0]
          .props.onLayout({
            nativeEvent: { layout: { width: 400, height: 800 } }
          });
        screen.root.findByType(ImageBackground).props.onLoad();
        screen.root.findByType(NoteIndicator).props.onReady();
        screen.root
          .findByType(require("../src/screens/tuner/strings").default)
          .props.onReady();
        screen.root.findByType(Buttons).props.onReady();
      });
      await act(async () =>
        jest.advanceTimersByTimeAsync(delay + emptyFrames * 250 + 100)
      );
      expect(readPixels).toHaveBeenCalledTimes(emptyFrames + 1);
      expect(snapshot).toHaveBeenCalledWith({
        x: expect.any(Number),
        y: expect.any(Number),
        width: 1,
        height: 1
      });
      expect(jest.mocked(readPixels).mock.calls[0]).toEqual([
        0,
        0,
        { width: 1, height: 1, colorType: 4, alphaType: 3 }
      ]);
      expect(dispose).toHaveBeenCalledTimes(emptyFrames + 1);
      expect(
        screen.root.findAll(
          (node) => node.props.children === "ErrorStartingApp"
        )
      ).toHaveLength(0);
      if (delay < 30000)
        expect(
          screen.root
            .findAllByType(Action)
            .find((node) => node.props.label === "Retry")
        ).toBeUndefined();
      else
        expect(
          screen.root.findAll(
            (node) => node.props.children === "TunerCaptureUnavailable"
          )
        ).not.toHaveLength(0);
      expect(
        screen.root.findAll(
          (node) =>
            node.props.accessibilityElementsHidden === false &&
            node.props.pointerEvents === "auto"
        ).length
      ).toBeGreaterThan(0);
    } finally {
      await act(async () => usePreferences.setState({ instrument: previous }));
    }
  }
);

test("guitar strings expose accessible selection and throttled pitch readings", async () => {
  jest.useFakeTimers();
  const previous = usePreferences.getState();
  const config = require("../src/screens/tuner/config");
  const originalStrings = config.instruments.guitar.stringNotes;
  config.instruments.guitar.stringNotes = [40, 45, 50, 55, 59, 64].map(() => ({
    name: "E",
    octave: 2
  }));
  usePreferences.setState({ instrument: "guitar", autoDetect: true });
  const play = jest
    .spyOn(guitarAudio, "playGuitar")
    .mockResolvedValue(undefined);
  try {
    await act(async () => {
      screen = Renderer.create(<Tuner active />);
    });
    const strings = screen.root.findAll(
      (node) => node.props.accessibilityRole === "radio",
      { deep: false }
    );
    expect(strings).toHaveLength(6);
    expect(strings[0].props.accessibilityLabel).toBe("TunerStringLabel");
    await act(async () => strings[1].props.onPress());
    expect(usePreferences.getState().stringIndex).toBe(1);
    expect(play).toHaveBeenCalledTimes(1);
    expect(
      screen.root.findAll((node) => node.props.accessibilityRole === "radio", {
        deep: false
      })[1].props.accessibilityState.selected
    ).toBe(true);
    await act(async () => {
      jest.advanceTimersByTime(4000);
    });
    const listener = jest
      .mocked(MicrophoneStream.addListener)
      .mock.calls.at(-1)![0];
    await act(async () =>
      listener({
        note: "A",
        octave: 2,
        pitch: 110,
        refFreq: 110,
        direction: "=",
        rms: 0.1,
        diff: 0
      })
    );
    const reading = () =>
      screen.root
        .findAllByType(View)
        .find((node) => node.props.accessibilityLabel === "TunerMeasurement")!
        .props.accessibilityValue;
    expect(reading()).toEqual({ text: "A2 110.0 TunerInTune" });
    await act(async () =>
      listener({
        note: "A",
        octave: 2,
        pitch: 112,
        refFreq: 110,
        direction: ">",
        rms: 0.1,
        diff: 2
      })
    );
    expect(reading()).toEqual({ text: "A2 110.0 TunerInTune" });
    await act(async () => {
      jest.advanceTimersByTime(1000);
    });
    await act(async () =>
      listener({
        note: "A",
        octave: 2,
        pitch: 112,
        refFreq: 110,
        direction: ">",
        rms: 0.1,
        diff: 2
      })
    );
    expect(reading()).toEqual({ text: "A2 112.0 TunerHigh" });
  } finally {
    await act(async () => screen.unmount());
    usePreferences.setState(previous);
    config.instruments.guitar.stringNotes = originalStrings;
    play.mockRestore();
    jest.useRealTimers();
  }
});

test.each(["calibration", "reference", "octave", "tuning", "input octave"])(
  "changing %s discards the previous pitch and confirmation before the next buffer",
  async change => {
    jest.useFakeTimers();
    const previous = usePreferences.getState();
    const guitar = change === "tuning";
    usePreferences.setState({
      instrument: guitar ? "guitar" : "chromatic",
      tunerReference: 440, chromaticOctave: change === "input octave" ? 4 : null,
      tuning: "standard", tunerSound: false
    });
    jest.spyOn(guitarAudio, "playGuitar").mockResolvedValue(undefined);
    try {
      await act(async () => { screen = Renderer.create(<Tuner active />); });
      const receive = jest.mocked(MicrophoneStream.addListener).mock.calls.at(-1)![0];
      const dial = screen.root.findByType(guitar ? NoteIndicator :
        require("../src/screens/tuner/chormatic-wheel").default);
      const reading = () => screen.root.findAllByType(View)
        .find(node => node.props.accessibilityLabel === "TunerMeasurement")!
        .props.accessibilityValue.text;
      const pitch = guitar ? 82.4069 : 440;
      const input = {
        note: guitar ? "E" : "A", octave: guitar ? 2 : 4, pitch, refFreq: pitch,
        rms: 0.1, direction: "=" as const, diff: 0
      };
      for (let i = 0; i < 12; i++) {
        await act(async () => { jest.advanceTimersByTime(100); receive(input); });
      }
      expect(dial.props.fill.value).toBe(1);
      expect(reading()).toContain("TunerInTune");
      if (change === "reference") {
        await act(async () => screen.root.findByType(Buttons).props.onReference());
      } else if (change === "calibration") {
        await act(async () => screen.root.findByType(Buttons).props.onCalibration());
        await act(async () => screen.root.findByType(TextInput).props.onChangeText("441"));
        await act(async () => screen.root.findAllByType(Action)
          .find(node => node.props.label === "ApplyCalibration")!.props.onPress());
      } else if (change === "octave") {
        await act(async () => usePreferences.setState({ chromaticOctave: 4 }));
      } else if (change === "input octave") {
        await act(async () => receive({ ...input, pitch: 880, octave: 5, refFreq: 880 }));
      } else {
        await act(async () => usePreferences.setState({ tuning: "dropD" }));
      }
      expect(reading()).toBe("TunerListening");
      expect(dial.props.note.value).toBeNull();
      expect(dial.props.fill.value).toBe(0);
      if (change === "tuning") {
        // The old native target can still be queued when Drop D takes effect.
        await act(async () => receive(input));
        expect(dial.props.note.value).toBeNull();
        expect(reading()).toBe("TunerListening");
        const next = { ...input, note: "D", pitch: 73.4162, refFreq: 73.4162 };
        await act(async () => receive(next));
        expect(reading()).toContain("73.4");
        await act(async () => receive(input));
        expect(dial.props.note.value.name).toBe("D");
        expect(dial.props.note.value.octave).toBe(2);
        const highE = { ...input, octave: 4, pitch: 329.628, refFreq: 329.628 };
        await act(async () => receive(highE));
        expect(dial.props.note.value.octave).toBe(4);
        await act(async () => usePreferences.setState({ autoDetect: false, stringIndex: 0 }));
        await act(async () => receive(highE));
        expect(dial.props.note.value).toBeNull();
        await act(async () => receive(next));
        expect(dial.props.note.value.name).toBe("D");
        await act(async () => receive({
          ...input, note: "Silence", octave: 0, pitch: 0, refFreq: 0, rms: 0
        }));
        expect(dial.props.note.value.pitch).toBe(0);
      }
      if (change === "calibration" || change === "input octave") {
        const nextPitch = change === "calibration" ? 441 : 440;
        await act(async () => receive({ ...input, pitch: nextPitch }));
        expect(reading()).toContain(nextPitch.toFixed(1));
        expect(dial.props.fill.value).toBe(0);
      }
      expect(MicrophoneStream.startRecording).toHaveBeenCalledTimes(1);
    } finally {
      await act(async () => usePreferences.setState(previous));
    }
  }
);

test("calibration updates live readings and reference playback without restarting capture", async () => {
  jest.useFakeTimers();
  const previous = usePreferences.getState();
  usePreferences.setState({
    instrument: "chromatic",
    tunerReference: 432,
    chromaticOctave: null
  });
  const play = jest
    .spyOn(guitarAudio, "playGuitar")
    .mockResolvedValue(undefined);
  try {
    await act(async () => {
      screen = Renderer.create(<Tuner active />);
    });
    const listener = jest.mocked(MicrophoneStream.addListener).mock.calls[0][0];
    const input = {
      note: "A",
      octave: 4,
      pitch: 432,
      refFreq: 440,
      direction: "<" as const,
      rms: 0.1,
      diff: 0
    };
    await act(async () => listener(input));
    const wheel = screen.root.findByType(
      require("../src/screens/tuner/chormatic-wheel").default
    );
    expect(wheel.props.note.value.refFreq).toBe(432);
    await act(async () =>
      screen.root.findByType(Buttons).props.onCalibration()
    );
    await act(async () =>
      screen.root.findByType(TextInput).props.onChangeText("442")
    );
    await act(async () =>
      screen.root
        .findAllByType(Action)
        .find((node) => node.props.label === "ApplyCalibration")!
        .props.onPress()
    );
    await act(async () => listener({ ...input, pitch: 442 }));
    expect(wheel.props.note.value).toMatchObject({
      name: "A",
      refFreq: 442,
      direction: "="
    });
    expect(MicrophoneStream.startRecording).toHaveBeenCalledTimes(1);
    expect(MicrophoneStream.stopRecording).not.toHaveBeenCalled();
    await act(async () => screen.root.findByType(Buttons).props.onReference());
    expect(play).toHaveBeenCalledWith([69], 442, expect.anything());
    expect(wheel.props.note.value).toBeNull();
    const previousTone = play.mock.lastCall![2]!;
    await act(async () =>
      usePreferences.getState().update({ tunerReference: 444 })
    );
    expect(previousTone.aborted).toBe(true);
    await act(async () => screen.root.findByType(Buttons).props.onReference());
    expect(play).toHaveBeenLastCalledWith([69], 444, expect.anything());
    expect(MicrophoneStream.startRecording).toHaveBeenCalledTimes(1);
    await act(async () => screen.update(<Tuner active={false} />));
    expect(screen.root.findByType(Buttons).props.referencePlaying).toBe(false);
  } finally {
    await act(async () =>
      usePreferences.setState({
        instrument: previous.instrument,
        tunerReference: previous.tunerReference,
        chromaticOctave: previous.chromaticOctave
      })
    );
  }
});

test.each([432, 440, 442])(
  "chromatic calibration uses A4 = %s Hz",
  (reference) => {
    expect(calibratedNote(reference, reference)).toMatchObject({
      name: "A",
      octave: 4,
      refFreq: reference,
      direction: "="
    });
    expect(calibratedNote(reference * 2, reference)).toMatchObject({
      name: "A",
      octave: 5
    });
    expect(
      calibratedNote(reference * 2 ** (-45 / 1200), reference)?.direction
    ).toBe("<");
    expect(
      calibratedNote(reference * 2 ** (45 / 1200), reference)?.direction
    ).toBe(">");
    expect(calibratedNote(0, reference)).toBeNull();
  }
);

test("spectrum follows microphone samples and visual mode does not restart capture", async () => {
  jest.useFakeTimers();
  const samples = Array.from(
    { length: 256 },
    (_, i) => 0.25 * Math.sin((2 * Math.PI * 440 * i) / 11025)
  );
  const spectrum = signalLevels(samples, 11025, true);
  const peak = spectrum.indexOf(Math.max(...spectrum));
  expect(55 * (4961.25 / 55) ** (peak / 31)).toBeGreaterThan(370);
  expect(55 * (4961.25 / 55) ** (peak / 31)).toBeLessThan(510);
  expect(signalLevels(samples, 11025, false)).toHaveLength(128);
  expect(
    signalLevels(Array(256).fill(0), 11025, true).every((value) => value === 0)
  ).toBe(true);
  const previous = usePreferences.getState().instrument;
  usePreferences.setState({ instrument: "chromatic" });
  const visualize = jest.spyOn(
    require("../src/screens/tuner/chromatic-signal"),
    "signalLevels"
  );
  try {
    await act(async () => {
      screen = Renderer.create(<Tuner active />);
    });
    const starts = jest.mocked(MicrophoneStream.startRecording).mock.calls
      .length;
    const receive = jest
      .mocked(MicrophoneStream.addListener)
      .mock.calls.at(-1)![0];
    const sample = {
      note: "A",
      octave: 4,
      pitch: 440,
      refFreq: 440,
      direction: "=" as const,
      rms: 0.1,
      diff: 0,
      samples,
      sampleRate: 11025
    };
    await act(async () => {
      for (let i = 0; i < 10; i++) receive(sample);
      receive({ ...sample, samples: [] });
    });
    expect(visualize).toHaveBeenCalledTimes(1);
    await act(async () => jest.advanceTimersByTimeAsync(16));
    expect(visualize).toHaveBeenCalledTimes(2);
    expect(visualize.mock.lastCall?.[0]).toEqual([]);
    await act(async () =>
      screen.root.findByType(Buttons).props.onVisualization()
    );
    await act(async () => receive(sample));
    expect(visualize).toHaveBeenCalledTimes(3);
    expect(MicrophoneStream.startRecording).toHaveBeenCalledTimes(starts);
    expect(MicrophoneStream.stopRecording).not.toHaveBeenCalled();
    const { signal } = screen.root.findByType(
      require("../src/screens/tuner/chormatic-wheel").default
    ).props;
    expect(signal.value.length).toBeGreaterThan(0);
    await act(async () => receive(sample));
    await act(async () => screen.update(<Tuner active={false} />));
    await act(async () => jest.advanceTimersByTimeAsync(16));
    expect(visualize).toHaveBeenCalledTimes(3);
    expect(signal.value).toEqual([]);
  } finally {
    visualize.mockRestore();
    await act(async () =>
      usePreferences.setState({ instrument: previous, tunerSpectrum: false })
    );
  }
});
beforeEach(() => {
  mockFocused = true;
  AppState.currentState = "active";
  jest
    .spyOn(AppState, "addEventListener")
    .mockReturnValue({ remove: jest.fn() });
});
afterEach(async () => {
  if (screen) await act(async () => screen.unmount());
  jest.restoreAllMocks();
  jest.clearAllMocks();
  jest.useRealTimers();
});

test("Android starts capture only after painting and cancels a quick refocus", async () => {
  jest.useFakeTimers();
  jest.replaceProperty(Platform, "OS", "android");
  const snapshot = jest.fn(async () => ({
    readPixels: () => new Uint8Array([2, 3, 3, 255]),
    dispose: jest.fn()
  }));
  await act(async () => {
    screen = Renderer.create(<Tuner active />, {
      createNodeMock: (element) =>
        element.type === "Canvas" ? { makeImageSnapshotAsync: snapshot } : null
    });
  });
  await act(async () => jest.advanceTimersByTimeAsync(3500));
  expect(MicrophoneStream.startRecording).not.toHaveBeenCalled();
  expect(MicrophoneStream.restartRecording).not.toHaveBeenCalled();
  await act(async () => {
    screen.root.findAll((n) => typeof n.props.onLayout === "function")[0]
      .props.onLayout({ nativeEvent: { layout: { width: 400, height: 800 } } });
    screen.root.findByType(ImageBackground).props.onLoad();
    screen.root.findByType(NoteIndicator).props.onReady();
    screen.root.findByType(require("../src/screens/tuner/strings").default).props.onReady();
    screen.root.findByType(Buttons).props.onReady();
  });
  await act(async () => jest.advanceTimersByTimeAsync(100));
  expect(snapshot).toHaveBeenCalledTimes(1);
  expect(MicrophoneStream.startRecording).not.toHaveBeenCalled();
  await act(async () => jest.advanceTimersByTimeAsync(50));
  expect(MicrophoneStream.startRecording).toHaveBeenCalledTimes(1);
  await act(async () => screen.update(<Tuner active={false} />));
  expect(MicrophoneStream.stopRecording).toHaveBeenCalledTimes(1);
  await act(async () => screen.update(<Tuner active />));
  await act(async () => screen.update(<Tuner active={false} />));
  await act(async () => jest.advanceTimersByTimeAsync(4000));
  expect(MicrophoneStream.startRecording).toHaveBeenCalledTimes(1);
  expect(MicrophoneStream.restartRecording).not.toHaveBeenCalled();
});

test("the tuner releases its Canvas while another tab is in front", async () => {
  await act(async () => {
    screen = Renderer.create(<Tuner active />);
  });
  const canvasCount = () =>
    screen.root.findAll((node) => String(node.type) === "Canvas").length;
  expect(canvasCount()).toBeGreaterThan(0);
  await act(async () =>
    screen.update(<Tuner active={false} visible={false} />)
  );
  expect(canvasCount()).toBe(0);
  await act(async () => screen.update(<Tuner active />));
  expect(canvasCount()).toBeGreaterThan(0);
});

test.each([false, true])(
  "audio preparation does not delay the first complete tuner frame (active=%s)",
  async (active) => {
    jest.useFakeTimers();
    const prepare = jest.spyOn(guitarAudio, "prepareGuitar");
    const warm = jest.spyOn(guitarAudio, "warmGuitar");
    await act(async () => {
      screen = Renderer.create(<Tuner active={active} />);
    });
    await act(async () => jest.advanceTimersByTime(500));
    expect(prepare).not.toHaveBeenCalled();
    expect(warm).not.toHaveBeenCalled();
  }
);

test("a stalled microphone restarts after three seconds and stops recovery when unmounted", async () => {
  jest.useFakeTimers();
  await act(async () => {
    screen = Renderer.create(<Tuner active />);
  });
  expect(MicrophoneStream.startRecording).toHaveBeenCalledTimes(1);
  await act(async () => jest.advanceTimersByTime(3000));
  expect(MicrophoneStream.restartRecording).toHaveBeenCalledTimes(1);
  expect(MicrophoneStream.startRecording).toHaveBeenCalledTimes(1);
  await act(async () => screen.unmount());
  const starts = jest.mocked(MicrophoneStream.startRecording).mock.calls.length;
  await act(async () => jest.advanceTimersByTime(6000));
  expect(MicrophoneStream.startRecording).toHaveBeenCalledTimes(starts);
});

test("muting a pending tuning cue also releases the microphone measurement", async () => {
  jest.useFakeTimers();
  const previous = usePreferences.getState();
  usePreferences.setState({ instrument: "guitar", autoDetect: true, tuning: "standard", tunerSound: true });
  try {
    await act(async () => { screen = Renderer.create(<Tuner active />); });
    const receive = jest.mocked(MicrophoneStream.addListener).mock.calls.at(-1)![0];
    const sample = {
      note: "A", octave: 2, pitch: 110, refFreq: 110,
      direction: "=" as const, rms: 0.1, diff: 0
    };
    await act(async () => {
      for (let frame = 0; frame <= 11; frame++) {
        jest.advanceTimersByTime(100);
        receive(sample);
      }
      jest.advanceTimersByTime(50);
      usePreferences.setState({ tunerSound: false });
    });
    await act(async () => {
      jest.advanceTimersByTime(100);
      receive({ ...sample, note: "D", octave: 3, pitch: 146.83, refFreq: 146.83 });
    });
    expect(performanceAudio.success).not.toHaveBeenCalled();
    const { fillKey } = screen.root.findByType(
      require("../src/screens/tuner/strings").default
    ).props;
    expect(fillKey.value).toBe("D3");
  } finally {
    await act(async () => screen.unmount());
    usePreferences.setState(previous);
  }
});

test.each([50, 1500])(
  "a fresh tuner session can confirm the same string after a %i ms pause",
  async (pause) => {
    jest.useFakeTimers();
    const { instrument, tunerSound } = usePreferences.getState();
    usePreferences.setState({ instrument: "guitar", tunerSound: true });
    const sample = {
      note: "A",
      octave: 2,
      pitch: 110,
      refFreq: 110,
      direction: "=" as const,
      rms: 0.1,
      diff: 0
    };
    const receive = () =>
      jest.mocked(MicrophoneStream.addListener).mock.calls.at(-1)![0];
    const hold = () => {
      for (let frame = 0; frame <= 11; frame++) {
        if (frame) jest.advanceTimersByTime(100);
        receive()(sample);
      }
    };
    try {
      await act(async () => {
        screen = Renderer.create(<Tuner active />);
      });
      const oldListener = receive();
      await act(async () => hold());
      const { fill } = screen.root.findByType(
        require("../src/screens/tuner/strings").default
      ).props;
      expect(fill.value).toBe(1);
      await act(async () => screen.update(<Tuner active={false} />));
      expect(fill.value).toBe(0);
      await act(async () => jest.advanceTimersByTime(pause));
      expect(performanceAudio.success).not.toHaveBeenCalled();
      await act(async () => screen.update(<Tuner active />));
      await act(async () => oldListener(sample));
      await act(async () => receive()({ ...sample, pitch: 111 }));
      const reading = screen.root
        .findAllByType(View)
        .find((node) => node.props.accessibilityLabel === "TunerMeasurement")!;
      expect(reading.props.accessibilityValue.text).toContain("111.0");
      await act(async () => hold());
      expect(performanceAudio.success).not.toHaveBeenCalled();
      await act(async () => jest.advanceTimersByTime(110));
      expect(performanceAudio.success).toHaveBeenCalledTimes(1);
    } finally {
      await act(async () => usePreferences.setState({ instrument, tunerSound }));
    }
  }
);

test.each(["guitar", "chromatic"] as const)(
  "%s announces the first pitch after silence without flooding subsequent readings",
  async (instrument) => {
    jest.useFakeTimers();
    const previous = usePreferences.getState();
    usePreferences.setState({
      instrument, autoDetect: true, tuning: "standard", chromaticOctave: null,
      tunerReference: 440, tunerSound: false
    });
    try {
      await act(async () => { screen = Renderer.create(<Tuner active />); });
      const receive = jest.mocked(MicrophoneStream.addListener).mock.calls.at(-1)![0];
      const reading = () => screen.root.findAllByType(View)
        .find(node => node.props.accessibilityLabel === "TunerMeasurement")!
        .props.accessibilityValue.text;
      const sample = {
        note: "A", octave: 2, pitch: 110, refFreq: 110,
        direction: "=" as const, rms: 0.1, diff: 0
      };
      const silence = { ...sample, note: "Silence", octave: 0, pitch: 0, refFreq: 0, rms: 0 };
      const gauge = screen.root.findAll(node => node.props.rms !== undefined)[0].props.rms;
      for (let pass = 0; pass < 2; pass++) {
        await act(async () => {
          jest.advanceTimersByTime(1000);
          receive({ ...silence, rms: pass ? 0.003 : 0.0001 });
        });
        expect(gauge.value).toBe(0);
        expect(reading()).toBe("TunerListening");
        await act(async () => {
          jest.advanceTimersByTime(67);
          receive(sample);
        });
        expect(gauge.value).toBe(sample.rms);
        expect(reading()).toContain("110.0");
        await act(async () => {
          jest.advanceTimersByTime(67);
          receive({ ...sample, pitch: 111 });
        });
        expect(reading()).toContain("110.0");
        await act(async () => {
          jest.advanceTimersByTime(933);
          receive({ ...sample, pitch: 111 });
        });
        expect(reading()).toContain("111.0");
      }
    } finally {
      await act(async () => screen.unmount());
      usePreferences.setState(previous);
    }
  }
);

test("chromatic highlights follow short notes independently of spoken pitch updates", async () => {
  jest.useFakeTimers();
  const previous = usePreferences.getState();
  usePreferences.setState({ instrument: "chromatic", chromaticOctave: null, tunerSound: false });
  try {
    await act(async () => { screen = Renderer.create(<Tuner active />); });
    const receive = jest.mocked(MicrophoneStream.addListener).mock.calls.at(-1)![0];
    const highlighted = () => screen.root.findAllByType(Text)
      .filter(node => StyleSheet.flatten(node.props.style)?.color === palette.gold.ink)
      .map(node => node.props.children);
    const send = async (note: string, pitch: number) => act(async () => {
      jest.advanceTimersByTime(100);
      receive({ note, octave: 4, pitch, refFreq: pitch, direction: "=", rms: pitch ? 0.1 : 0, diff: 0 });
    });
    await send("A", 440);
    expect(highlighted()).toContain("A");
    await send("B", 493.88);
    expect(highlighted()).toContain("B");
    expect(highlighted()).not.toContain("A");
    expect(screen.root.findAllByType(View)
      .find(node => node.props.accessibilityLabel === "TunerMeasurement")!
      .props.accessibilityValue.text).toContain("440.0");
    await send("Silence", 0);
    expect(highlighted()).not.toContain("B");
  } finally {
    await act(async () => screen.unmount());
    usePreferences.setState(previous);
  }
});

test("microphone recovery clears a stale pitch and announces the first fresh sample", async () => {
  jest.useFakeTimers();
  await act(async () => {
    screen = Renderer.create(<Tuner active />);
  });
  const receive = jest
    .mocked(MicrophoneStream.addListener)
    .mock.calls.at(-1)![0];
  const reading = () =>
    screen.root
      .findAllByType(View)
      .find((node) => node.props.accessibilityLabel === "TunerMeasurement")!
      .props.accessibilityValue.text;
  const sample = {
    note: "A",
    octave: 2,
    pitch: 110,
    refFreq: 110,
    direction: "=" as const,
    rms: 0.1,
    diff: 0
  };
  await act(async () => receive(sample));
  expect(reading()).toEqual(expect.stringContaining("110.0"));
  await act(async () => jest.advanceTimersByTimeAsync(3000));
  expect(reading()).toBe("TunerListening");
  await act(async () => receive({ ...sample, pitch: 111 }));
  expect(reading()).toEqual(expect.stringContaining("111.0"));
});

test("a stall is detected three seconds after the last buffer between checks", async () => {
  jest.useFakeTimers();
  await act(async () => { screen = Renderer.create(<Tuner active />); });
  const receive = jest.mocked(MicrophoneStream.addListener).mock.calls.at(-1)![0];
  await act(async () => {
    jest.advanceTimersByTime(750);
    receive({note: "Silence", rms: 0, pitch: 0, refFreq: 0, octave: 0, direction: "=", diff: 0});
  });
  await act(async () => jest.advanceTimersByTimeAsync(2999));
  expect(MicrophoneStream.restartRecording).not.toHaveBeenCalled();
  await act(async () => jest.advanceTimersByTimeAsync(1));
  expect(MicrophoneStream.restartRecording).toHaveBeenCalledTimes(1);
});

test("a synchronous microphone bridge error does not permanently lock recovery", async () => {
  jest.useFakeTimers();
  jest.spyOn(console, "warn").mockImplementation(() => {});
  jest.mocked(MicrophoneStream.restartRecording).mockImplementationOnce(() => {
    throw new Error("Native bridge unavailable");
  });
  await act(async () => {
    screen = Renderer.create(<Tuner active />);
  });
  for (let i = 0; i < 4; i++)
    await act(async () => jest.advanceTimersByTimeAsync(1500));
  expect(MicrophoneStream.restartRecording).toHaveBeenCalledTimes(2);
});

test("a final microphone stall discards the briefly recovered tuning confirmation", async () => {
  jest.useFakeTimers();
  const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
  const { instrument, tunerSound } = usePreferences.getState();
  usePreferences.setState({ instrument: "guitar", tunerSound: false });
  try {
    await act(async () => {
      screen = Renderer.create(<Tuner active />);
    });
    await act(async () => jest.advanceTimersByTimeAsync(9000));
    expect(MicrophoneStream.restartRecording).toHaveBeenCalledTimes(3);
    const receive = jest.mocked(MicrophoneStream.addListener).mock.calls.at(-1)![0];
    const sample = {
      note: "A", octave: 2, pitch: 110, refFreq: 110,
      direction: "=" as const, rms: 0.1, diff: 0
    };
    const { note, fill } = screen.root.findByType(NoteIndicator).props;
    await act(async () => {
      for (let frame = 0; frame < 12; frame++) {
        jest.advanceTimersByTime(100);
        receive(sample);
      }
    });
    expect(fill.value).toBe(1);
    await act(async () => jest.advanceTimersByTimeAsync(4800));
    expect(warn).toHaveBeenCalledWith("Microphone recovery exhausted");
    expect(MicrophoneStream.restartRecording).toHaveBeenCalledTimes(3);
    expect(note.value).toBeNull();
    expect(fill.value).toBe(0);
    await act(async () => receive(sample));
    expect(note.value.pitch).toBe(110);
    expect(fill.value).toBe(0);
  } finally {
    await act(async () => usePreferences.setState({ instrument, tunerSound }));
  }
});

test("late microphone buffers revive bounded recovery after an exhausted attempt", async () => {
  jest.useFakeTimers();
  jest.spyOn(console, "warn").mockImplementation(() => {});
  await act(async () => {
    screen = Renderer.create(<Tuner active />);
  });
  for (let i = 0; i < 30; i++)
    await act(async () => jest.advanceTimersByTimeAsync(1500));
  expect(MicrophoneStream.restartRecording).toHaveBeenCalledTimes(3);
  const receive = jest
    .mocked(MicrophoneStream.addListener)
    .mock.calls.at(-1)![0];
  await act(async () =>
    receive({
      note: "Silence",
      rms: 0,
      pitch: 0,
      refFreq: 0,
      octave: 0,
      direction: "=",
      diff: 0
    })
  );
  await act(async () => jest.advanceTimersByTimeAsync(3000));
  expect(MicrophoneStream.restartRecording).toHaveBeenCalledTimes(4);
});

test("missing graphics readiness presents a retry instead of an invisible tuner", async () => {
  jest.useFakeTimers();
  await act(async () => {
    screen = Renderer.create(<Tuner active />);
  });
  await act(async () => jest.advanceTimersByTimeAsync(29999));
  const retry = () =>
    screen.root
      .findAllByType(Action)
      .find((node) => node.props.label === "Retry");
  expect(retry()).toBeUndefined();
  await act(async () => jest.advanceTimersByTimeAsync(1));
  expect(retry()).toBeDefined();
  await act(async () => retry()!.props.onPress());
  expect(retry()).toBeUndefined();
  await act(async () => jest.advanceTimersByTimeAsync(30000));
  expect(retry()).toBeDefined();
});

test.each(["android", "ios"] as const)(
  "denied microphone access reports settings navigation failures on %s",
  async (os) => {
    jest.replaceProperty(Platform, "OS", os);
    jest.mocked(checkMicPermission).mockResolvedValue(false);
    const open =
      os === "ios"
        ? jest.spyOn(Linking, "openURL")
        : jest.spyOn(Linking, "openSettings");
    open.mockRejectedValue(new Error("Settings unavailable"));
    const alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
    await act(async () => {
      screen = Renderer.create(<RequireMicAccess />);
    });
    await act(async () => screen.root.findByType(Action).props.onPress());
    expect(alert).toHaveBeenCalledWith("LinkOpenError");
  }
);

test("microphone recovery is bounded when no buffers ever arrive", async () => {
  jest.useFakeTimers();
  jest.spyOn(console, "warn").mockImplementation(() => {});
  await act(async () => {
    screen = Renderer.create(<Tuner active />);
  });
  for (let i = 0; i < 30; i++)
    await act(async () => jest.advanceTimersByTime(1500));
  expect(MicrophoneStream.restartRecording).toHaveBeenCalledTimes(3);
});

test("backgrounding cancels microphone recovery queued before the next JS turn", async () => {
  jest.useFakeTimers();
  const appState = jest.spyOn(AppState, "addEventListener");
  await act(async () => {
    screen = Renderer.create(<Tuner active />);
  });
  const change = appState.mock.calls.at(-1)![1];
  await act(async () => {
    jest.advanceTimersByTime(3000);
    change("background");
  });
  expect(MicrophoneStream.restartRecording).not.toHaveBeenCalled();
  // Let the independent 30 s first-frame timeout expire in the renderer.
  await act(async () => jest.advanceTimersByTimeAsync(31000));
  expect(jest.getTimerCount()).toBe(0);
  await act(async () => {
    change("active");
    await jest.advanceTimersByTimeAsync(1500);
  });
  expect(MicrophoneStream.restartRecording).toHaveBeenCalledTimes(1);
});

test("pending native recovery cannot overlap or restart after unmount", async () => {
  jest.useFakeTimers();
  let finish!: (started: boolean) => void;
  jest.mocked(MicrophoneStream.restartRecording).mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve;
    })
  );
  await act(async () => {
    screen = Renderer.create(<Tuner active />);
  });
  await act(async () => jest.advanceTimersByTime(12000));
  expect(MicrophoneStream.restartRecording).toHaveBeenCalledTimes(1);
  await act(async () => screen.unmount());
  await act(async () => {
    finish(true);
  });
  await act(async () => jest.advanceTimersByTime(12000));
  expect(MicrophoneStream.restartRecording).toHaveBeenCalledTimes(1);
  expect(MicrophoneStream.startRecording).toHaveBeenCalledTimes(1);
});

test("switching tuner modes updates targets without restarting recording", async () => {
  await act(async () => {
    screen = Renderer.create(<Tuner active />);
  });
  const setConfig = screen.root.findByType(Buttons).props.setConfig;
  const config = screen.root.findByType(Buttons).props.config;
  await act(async () => setConfig({ ...config, autoDetect: false }));
  await act(async () =>
    setConfig({ ...config, autoDetect: false, selectedInstrument: "chromatic" })
  );
  expect(MicrophoneStream.setTargetNotes).toHaveBeenLastCalledWith([]);
  await act(async () => setConfig({ ...config, autoDetect: false }));
  expect(MicrophoneStream.setTargetNotes).toHaveBeenLastCalledWith([
    config.instruments.guitar.stringNotes[0]
  ]);
  await act(async () => setConfig(config));
  expect(MicrophoneStream.startRecording).toHaveBeenCalledTimes(1);
  expect(MicrophoneStream.addListener).toHaveBeenCalledTimes(1);
  expect(MicrophoneStream.stopRecording).not.toHaveBeenCalled();
});

test("initial capture receives the selected tuning without an empty intermediate target update", async () => {
  const previous = usePreferences.getState();
  usePreferences.setState({
    instrument: "guitar",
    autoDetect: true,
    tuning: "standard"
  });
  try {
    await act(async () => {
      screen = Renderer.create(<Tuner active />);
    });
    expect(MicrophoneStream.setTargetNotes).toHaveBeenCalledTimes(1);
    const standard = screen.root.findByType(Buttons).props.config.instruments.guitar.stringNotes;
    expect(MicrophoneStream.setTargetNotes).toHaveBeenCalledWith(standard);
    await act(async () =>
      usePreferences.getState().update({ tuning: "dropD" })
    );
    expect(MicrophoneStream.setTargetNotes).toHaveBeenCalledTimes(2);
    expect(MicrophoneStream.setTargetNotes).toHaveBeenLastCalledWith([
      { ...standard[0], name: "D", octave: 2 }, ...standard.slice(1)
    ]);
  } finally {
    await act(async () => usePreferences.setState(previous));
  }
});

test.each([false, true])(
  "the first active event requests access when launch state was unavailable (previous grant: %s)",
  async (previousGrant) => {
    Object.defineProperty(AppState, "currentState", {
      configurable: true,
      writable: true,
      value: null
    });
    jest
      .mocked(checkMicPermission)
      .mockResolvedValueOnce(previousGrant)
      .mockResolvedValue(true);
    const listener = jest.spyOn(AppState, "addEventListener");
    await act(async () => {
      screen = Renderer.create(<RequireMicAccess />);
    });
    expect(checkMicPermission).toHaveBeenLastCalledWith(false);
    expect(MicrophoneStream.startRecording).not.toHaveBeenCalled();
    const onChange = listener.mock.calls.find(
      ([event]) => event === "change"
    )?.[1];
    await act(async () => onChange?.("active"));
    expect(checkMicPermission).toHaveBeenLastCalledWith(true);
    expect(MicrophoneStream.startRecording).toHaveBeenCalledTimes(1);
    await act(async () => onChange?.("active"));
    expect(checkMicPermission).toHaveBeenLastCalledWith(false);
  }
);

test.each([true, false])(
  "returning to the tuner waits for the current permission result (granted: %s)",
  async (granted) => {
    jest.mocked(checkMicPermission).mockResolvedValue(true);
    await act(async () => {
      screen = Renderer.create(<RequireMicAccess />);
    });
    expect(MicrophoneStream.startRecording).toHaveBeenCalledTimes(1);
    mockFocused = false;
    await act(async () => screen.update(<RequireMicAccess />));
    expect(checkMicPermission).toHaveBeenLastCalledWith(false);
    expect(MicrophoneStream.stopRecording).toHaveBeenCalledTimes(1);

    let finish!: (value: boolean) => void;
    jest.mocked(checkMicPermission).mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      })
    );
    mockFocused = true;
    await act(async () => screen.update(<RequireMicAccess />));
    expect(checkMicPermission).toHaveBeenLastCalledWith(true);
    expect(MicrophoneStream.startRecording).toHaveBeenCalledTimes(1);
    await act(async () => finish(granted));
    expect(MicrophoneStream.startRecording).toHaveBeenCalledTimes(
      granted ? 2 : 1
    );
    expect(MicrophoneStream.stopRecording).toHaveBeenCalledTimes(1);
  }
);

test("returning from settings refreshes microphone access without requesting it again", async () => {
  jest
    .mocked(checkMicPermission)
    .mockResolvedValueOnce(false)
    .mockResolvedValue(true);
  const listener = jest.spyOn(AppState, "addEventListener");
  await act(async () => {
    screen = Renderer.create(<RequireMicAccess />);
  });
  expect(MicrophoneStream.startRecording).not.toHaveBeenCalled();
  const onChange = listener.mock.calls.find(
    ([event]) => event === "change"
  )?.[1];
  expect(onChange).toBeDefined();
  await act(async () => onChange?.("active"));
  expect(checkMicPermission).toHaveBeenLastCalledWith(false);
  expect(MicrophoneStream.startRecording).toHaveBeenCalled();
  jest.mocked(checkMicPermission).mockResolvedValue(false);
  await act(async () => onChange?.("active"));
  expect(screen.root.findAllByType(Tuner)).toHaveLength(0);
  expect(MicrophoneStream.stopRecording).toHaveBeenCalled();
});

test("foreground permission refresh cannot be lost behind a pending request", async () => {
  let finish!: (granted: boolean) => void;
  jest
    .mocked(checkMicPermission)
    .mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      })
    )
    .mockResolvedValue(false);
  const listener = jest.spyOn(AppState, "addEventListener");
  await act(async () => {
    screen = Renderer.create(<RequireMicAccess />);
  });
  const onChange = listener.mock.calls.find(
    ([event]) => event === "change"
  )?.[1];
  await act(async () => {
    onChange?.("background");
    onChange?.("active");
    finish(true);
  });
  expect(checkMicPermission).toHaveBeenCalledTimes(2);
  expect(checkMicPermission).toHaveBeenLastCalledWith(false);
  expect(screen.root.findAllByType(Tuner)).toHaveLength(0);
  expect(MicrophoneStream.startRecording).not.toHaveBeenCalled();
});

test.each(["guitar", "chromatic"] as const)(
  "steady silence and confirmed pitch send no duplicate %s values to the UI thread",
  async (instrument) => {
    jest.useFakeTimers();
    const previous = usePreferences.getState();
    usePreferences.setState({
      instrument, chromaticOctave: null, tuning: "standard",
      autoDetect: true, tunerReference: 440, tunerSound: false
    });
    try {
      await act(async () => {
        screen = Renderer.create(<Tuner active />);
      });
      const receive = jest.mocked(MicrophoneStream.addListener).mock.calls.at(-1)![0];
      const dial = screen.root.findByType(
        instrument === "guitar"
          ? NoteIndicator
          : require("../src/screens/tuner/chormatic-wheel").default
      );
      const silence = {
        note: "Silence", rms: 0, pitch: 0, refFreq: 0, octave: 0,
        direction: "=" as const, diff: 0
      };
      await act(async () => receive(silence));
      const writes = jest.fn();
      for (const key of ["note", "fill", "rms", "signal"]) {
        const shared = dial.props[key];
        if (!shared) continue;
        let current = shared.value;
        Object.defineProperty(shared, "value", {
          get: () => current,
          set: (value) => {
            current = value;
            writes(key);
          }
        });
      }
      await act(async () => {
        for (let count = 0; count < 100; count++) {
          jest.advanceTimersByTime(20);
          receive(silence);
        }
      });
      expect(writes).not.toHaveBeenCalled();
      await act(async () => receive({ ...silence, rms: 0.01 }));
      expect(writes).toHaveBeenCalledWith("rms");
      const tone = {
        ...silence, note: "E", octave: 2, rms: 0.1,
        pitch: 82.4069, refFreq: 82.4069
      };
      await act(async () => {
        for (let i = 0; i < 12; i++) {
          jest.advanceTimersByTime(100);
          receive(tone);
        }
      });
      expect(dial.props.fill.value).toBe(1);
      writes.mockClear();
      await act(async () => {
        jest.advanceTimersByTime(100);
        receive(tone);
      });
      expect(writes).not.toHaveBeenCalled();
      await act(async () => receive({ ...tone, pitch: 82.407 }));
      expect(writes.mock.calls).toEqual([["note"]]);
      expect(dial.props.note.value.pitch).toBe(82.407);
    } finally {
      await act(async () => screen.unmount());
      usePreferences.setState(previous);
    }
  }
);

test("silence does not repeatedly restart the recorder", async () => {
  await act(async () => {
    screen = Renderer.create(<Tuner active />);
  });
  const listener = jest.mocked(MicrophoneStream.addListener).mock.calls[0][0];
  await act(async () => {
    for (let count = 0; count < 100; count++) {
      listener({
        note: "Silence",
        rms: 0,
        pitch: 0,
        refFreq: 0,
        octave: 0,
        direction: "=",
        diff: 0
      });
    }
  });
  expect(MicrophoneStream.startRecording).toHaveBeenCalledTimes(1);
  expect(MicrophoneStream.stopRecording).not.toHaveBeenCalled();
});

test("inactive tuner changes and cleanup cannot stop audio from another screen", async () => {
  const previous = usePreferences.getState();
  usePreferences.setState({ instrument: "chromatic", chromaticOctave: 4 });
  try {
    await act(async () => {
      screen = Renderer.create(<Tuner active={false} />);
    });
    expect(performanceAudio.stopPlayback).not.toHaveBeenCalled();
    await act(async () =>
      usePreferences.setState({ chromaticOctave: 5, instrument: "guitar" })
    );
    expect(performanceAudio.stopPlayback).not.toHaveBeenCalled();
    await act(async () => screen.unmount());
    expect(performanceAudio.stopPlayback).not.toHaveBeenCalled();
  } finally {
    usePreferences.setState(previous);
  }
});

test("an inactive tuner keeps its view without capturing or restarting the microphone", async () => {
  jest.useFakeTimers();
  await act(async () => {
    screen = Renderer.create(<Tuner active />);
  });
  const controls = screen.root.findByType(Buttons);
  await act(async () => screen.update(<Tuner active={false} />));
  expect(screen.root.findByType(Buttons)).toBe(controls);
  expect(MicrophoneStream.stopRecording).toHaveBeenCalledTimes(1);
  expect(performanceAudio.stopPlayback).not.toHaveBeenCalled();
  expect(performanceAudio.stopGuitarString).not.toHaveBeenCalled();
  await act(async () => jest.advanceTimersByTime(6000));
  expect(MicrophoneStream.startRecording).toHaveBeenCalledTimes(1);
  await act(async () => screen.update(<Tuner active />));
  expect(screen.root.findByType(Buttons)).toBe(controls);
  expect(MicrophoneStream.startRecording).toHaveBeenCalledTimes(2);
});

test("backgrounding stops capture and returning checks permission before restarting", async () => {
  jest.mocked(checkMicPermission).mockResolvedValue(true);
  const listener = jest.spyOn(AppState, "addEventListener");
  await act(async () => {
    screen = Renderer.create(<RequireMicAccess />);
  });
  const canvas = () =>
    screen.root.findAll((node) => String(node.type) === "Canvas")[0];
  const firstCanvas = canvas();
  expect(firstCanvas).toBeDefined();
  expect(MicrophoneStream.startRecording).toHaveBeenCalledTimes(1);
  const dispatch = (state: "background" | "active") =>
    listener.mock.calls
      .filter(([event]) => event === "change")
      .forEach(([, onChange]) => onChange(state));
  await act(async () => dispatch("background"));
  expect(screen.root.findByType(Tuner).props.active).toBe(false);
  expect(canvas()).toBe(firstCanvas);
  expect(MicrophoneStream.stopRecording).toHaveBeenCalledTimes(1);
  await act(async () => dispatch("active"));
  expect(canvas()).toBe(firstCanvas);
  expect(checkMicPermission).toHaveBeenLastCalledWith(false);
  expect(MicrophoneStream.startRecording).toHaveBeenCalledTimes(2);
});

test("reference playback stops on a second tap or at its natural timeout", async () => {
  jest.useFakeTimers();
  const previous = usePreferences.getState();
  usePreferences.setState({ instrument: "chromatic", chromaticOctave: 4 });
  const play = jest
    .spyOn(guitarAudio, "playGuitar")
    .mockResolvedValue(undefined);
  try {
    await act(async () => {
      screen = Renderer.create(<Tuner active />);
    });
    const buttons = () => screen.root.findByType(Buttons).props;
    await act(async () => {
      const press = buttons().onReference;
      press();
      press();
    });
    expect(play).toHaveBeenCalledTimes(1);
    expect(buttons().referencePlaying).toBe(false);
    await act(async () => jest.advanceTimersByTimeAsync(100));
    await act(async () => buttons().onReference());
    expect(buttons().referencePlaying).toBe(true);
    const signal = play.mock.calls.at(-1)![2]!;
    expect(signal.aborted).toBe(false);
    await act(async () => buttons().onReference());
    expect(buttons().referencePlaying).toBe(false);
    expect(signal.aborted).toBe(true);
    await act(async () => buttons().onReference());
    expect(buttons().referencePlaying).toBe(true);
    const nextSignal = play.mock.calls.at(-1)![2]!;
    await act(async () => jest.advanceTimersByTimeAsync(3099));
    expect(buttons().referencePlaying).toBe(true);
    await act(async () => jest.advanceTimersByTimeAsync(1));
    expect(buttons().referencePlaying).toBe(false);
    expect(nextSignal.aborted).toBe(true);
  } finally {
    await act(async () => usePreferences.setState(previous));
  }
});

test("changing chromatic octave updates the filter without restarting the microphone", async () => {
  const previous = usePreferences.getState();
  usePreferences.setState({ instrument: "chromatic", chromaticOctave: 4 });
  try {
    await act(async () => {
      screen = Renderer.create(<Tuner active />);
    });
    const receive = jest
      .mocked(MicrophoneStream.addListener)
      .mock.calls.at(-1)![0];
    const reading = () =>
      screen.root
        .findAllByType(View)
        .find((node) => node.props.accessibilityLabel === "TunerMeasurement")!
        .props.accessibilityValue.text;
    const sample = {
      note: "A",
      octave: 4,
      pitch: 440,
      refFreq: 440,
      direction: "=" as const,
      rms: 0.1,
      diff: 0
    };
    await act(async () => receive(sample));
    expect(reading()).toContain("A4");
    await act(async () => usePreferences.setState({ chromaticOctave: 5 }));
    expect(reading()).toBe("TunerListening");
    await act(async () => receive(sample));
    expect(reading()).toBe("TunerListening");
    await act(async () => receive({ ...sample, octave: 5, pitch: 880 }));
    expect(reading()).toContain("A5");
    expect(MicrophoneStream.startRecording).toHaveBeenCalledTimes(1);
    expect(MicrophoneStream.stopRecording).not.toHaveBeenCalled();
  } finally {
    await act(async () => usePreferences.setState(previous));
  }
});

test("changing octave stops the reference and the next tap plays again", async () => {
  const previous = usePreferences.getState();
  usePreferences.setState({ instrument: "chromatic", chromaticOctave: 4 });
  const play = jest
    .spyOn(guitarAudio, "playGuitar")
    .mockResolvedValue(undefined);
  try {
    await act(async () => {
      screen = Renderer.create(<Tuner active />);
    });
    await act(async () => screen.root.findByType(Buttons).props.onReference());
    expect(screen.root.findByType(Buttons).props.referencePlaying).toBe(true);
    await act(async () =>
      usePreferences.getState().update({ chromaticOctave: 5 })
    );
    expect(screen.root.findByType(Buttons).props.referencePlaying).toBe(false);
    await act(async () => screen.root.findByType(Buttons).props.onReference());
    expect(play).toHaveBeenLastCalledWith(
      [81],
      previous.tunerReference,
      expect.anything()
    );
    expect(play).toHaveBeenCalledTimes(2);
  } finally {
    await act(async () => screen.unmount());
    usePreferences.setState(previous);
    play.mockRestore();
  }
});

test("selecting a new string clears the previous measurement during reference playback", async () => {
  jest.useFakeTimers();
  const previous = usePreferences.getState();
  const config = require("../src/screens/tuner/config");
  const strings = config.instruments.guitar.stringNotes;
  config.instruments.guitar.stringNotes = [
    { name: "E", octave: 2 },
    { name: "A", octave: 2 }
  ];
  usePreferences.setState({
    instrument: "guitar",
    autoDetect: true,
    stringIndex: 0,
    tuning: "standard",
    guitarTension: 1,
    guitarSensitivity: 1,
    guitarHaptics: true,
    guitarHapticStrength: 0.85
  });
  const play = jest
    .spyOn(guitarAudio, "playGuitar")
    .mockResolvedValue(undefined);
  try {
    await act(async () => {
      screen = Renderer.create(<Tuner active />);
    });
    const listener = jest
      .mocked(MicrophoneStream.addListener)
      .mock.calls.at(-1)![0];
    const measured = {
      note: "E",
      octave: 2,
      pitch: 82.4069,
      refFreq: 82.4069,
      direction: "=" as const,
      rms: 0.1,
      diff: 0
    };
    await act(async () => listener(measured));
    expect(screen.root.findByType(NoteIndicator).props.note.value.name).toBe(
      "E"
    );
    const { width, height } = Dimensions.get("window");
    const guitar = require("../src/screens/tuner/guitar-layout").guitarLayout(
      width,
      height
    );
    const { onTouchesDown, onTouchesMove, onTouchesUp } = jest
      .mocked(Gesture.Manual)
      .mock.results.at(-1)!.value.handlers;
    const manager = {
      begin: jest.fn(),
      activate: jest.fn(),
      end: jest.fn(),
      fail: jest.fn()
    };
    const touch = (x: number) => ({
      changedTouches: [{ x, y: 10, id: 1 }]
    });
    const x = guitar.stringLeft + guitar.stringWidth;
    await act(async () => {
      onTouchesDown(touch(x), manager);
      onTouchesUp(touch(x), manager);
    });
    expect(play).toHaveBeenCalledWith(
      [45],
      440,
      expect.anything(),
      expect.objectContaining({ string: 1 })
    );
    const { plucks, pluckLevels } = screen.root.findByType(
      require("../src/screens/tuner/strings").default
    ).props;
    mockUIQueue.length = 0;
    play.mock.lastCall![3]!.onAttack!();
    expect(plucks.value).toEqual([]);
    expect(pluckLevels.value).toEqual([]);
    // Merge with the latest UI state when the worklet actually runs.
    plucks.value = [2, 1];
    pluckLevels.value = [0.8, 0.4];
    mockUIQueue.shift()!();
    expect(plucks.value).toEqual([2, 2]);
    expect(pluckLevels.value[0]).toBe(0.8);
    expect(pluckLevels.value[1]).toBeGreaterThan(0.4);
    expect(screen.root.findByType(NoteIndicator).props.currString.name).toBe(
      "A"
    );
    expect(screen.root.findByType(NoteIndicator).props.note.value).toBeNull();
    for (let i = 0; i < 3; i++) {
      await act(async () => {
        await jest.advanceTimersByTimeAsync(1000);
        listener(measured);
      });
      expect(screen.root.findByType(NoteIndicator).props.note.value).toBeNull();
    }
    await act(async () => {
      await jest.advanceTimersByTimeAsync(101);
      listener({ ...measured, note: "A", pitch: 110, refFreq: 110 });
    });
    expect(
      screen.root.findByType(NoteIndicator).props.note.value
    ).toMatchObject({ name: "A", pitch: 110 });
    play.mockClear();
    await act(async () => {
      onTouchesDown(touch(x), manager);
      onTouchesMove(touch(x - guitar.stringWidth * 0.2));
    });
    expect(play).not.toHaveBeenCalled();
    await act(async () => {
      onTouchesMove(touch(x - guitar.stringWidth * 0.45));
      onTouchesUp(touch(x - guitar.stringWidth * 0.45), manager);
    });
    expect(play).toHaveBeenCalledTimes(1);
    expect(play.mock.lastCall?.[3]?.haptics).toBeGreaterThan(0);
    const strongGain = play.mock.lastCall?.[3]?.gain ?? 0;
    play.mockClear();
    await act(async () =>
      usePreferences.setState({
        guitarTension: 0,
        guitarSensitivity: 0,
        guitarHaptics: false
      })
    );
    const lighter = jest.mocked(Gesture.Manual).mock.results.at(-1)!.value
      .handlers;
    await act(async () => {
      lighter.onTouchesDown(touch(x), manager);
      lighter.onTouchesMove(touch(x - guitar.stringWidth * 0.2));
    });
    expect(play).toHaveBeenCalledTimes(1);
    expect(play.mock.lastCall?.[3]?.gain).toBeLessThan(strongGain);
    expect(play.mock.lastCall?.[3]?.haptics).toBe(0);
    await act(async () =>
      lighter.onTouchesUp(touch(x - guitar.stringWidth * 0.2), manager)
    );
    expect(play).toHaveBeenCalledTimes(1);
  } finally {
    await act(async () => screen.unmount());
    config.instruments.guitar.stringNotes = strings;
    usePreferences.setState(previous);
  }
});

test("leaving the foreground immediately aborts the pending tuner preview", async () => {
  const previous = usePreferences.getState();
  usePreferences.setState({ instrument: "chromatic" });
  let background!: () => void;
  const subscription = jest
    .spyOn(AppState, "addEventListener")
    .mockImplementation((_event, listener) => {
      background = () => listener("background");
      return { remove: jest.fn() };
    });
  const play = jest
    .spyOn(guitarAudio, "playGuitar")
    .mockResolvedValue(undefined);
  try {
    await act(async () => {
      screen = Renderer.create(<Tuner active />);
    });
    const press = screen.root.findByType(Buttons).props.onReference;
    await act(async () => press());
    const signal = play.mock.calls[0][2]!;
    await act(async () => {
      background();
      expect(signal.aborted).toBe(true);
      press();
    });
    expect(play).toHaveBeenCalledTimes(1);
    await act(async () => screen.update(<Tuner active={false} />));
    await act(async () => screen.update(<Tuner active />));
    await act(async () => screen.root.findByType(Buttons).props.onReference());
    expect(play).toHaveBeenCalledTimes(2);
  } finally {
    await act(async () => screen.unmount());
    usePreferences.setState(previous);
    subscription.mockRestore();
    play.mockRestore();
  }
});

test.each(["guitar", "chromatic"] as const)(
  "changing %s readings update the measurement without rebuilding the tuner gesture",
  async (instrument) => {
    jest.useFakeTimers();
    const previous = usePreferences.getState();
    usePreferences.setState({
      instrument,
      chromaticOctave: null,
      tunerReference: 440
    });
    try {
      await act(async () => {
        screen = Renderer.create(<Tuner active />);
      });
      const listener = jest
        .mocked(MicrophoneStream.addListener)
        .mock.calls.at(-1)![0];
      const buildGesture = jest.mocked(Gesture.Manual);
      buildGesture.mockClear();
      for (const pitch of [110, 111, 112, 146.83, 148, 149]) {
        jest.setSystemTime(Date.now() + 1001);
        await act(async () =>
          listener({
            note: pitch < 120 ? "A" : "D",
            octave: pitch < 120 ? 2 : 3,
            refFreq: pitch < 120 ? 110 : 146.83,
            pitch,
            direction: ">",
            rms: 0.1,
            diff: 0
          })
        );
        const measurement = screen.root
          .findAllByType(View)
          .find(
            (node) => node.props.accessibilityLabel === "TunerMeasurement"
          )!;
        expect(measurement.props.accessibilityValue.text).toContain(
          pitch.toFixed(1)
        );
      }
      expect(buildGesture).not.toHaveBeenCalled();
    } finally {
      await act(async () => screen.unmount());
      usePreferences.setState(previous);
    }
  }
);

test("unchanged accessible pitch readings do not commit another tuner render", async () => {
  jest.useFakeTimers();
  const previous = usePreferences.getState();
  usePreferences.setState({ instrument: "guitar", autoDetect: true });
  const rendered = jest.fn();
  try {
    await act(async () => {
      screen = Renderer.create(
        <React.Profiler id="tuner" onRender={rendered}>
          <Tuner active />
        </React.Profiler>
      );
    });
    const listener = jest
      .mocked(MicrophoneStream.addListener)
      .mock.calls.at(-1)![0];
    const input = {
      note: "E",
      octave: 2,
      pitch: 82.4069,
      refFreq: 82.4069,
      direction: "=" as const,
      rms: 0.1,
      diff: 0
    };
    await act(async () => listener(input));
    rendered.mockClear();
    await act(async () => {
      jest.advanceTimersByTime(1000);
      listener({ ...input, pitch: 82.407 });
    });
    expect(rendered).not.toHaveBeenCalled();
  } finally {
    await act(async () => screen.unmount());
    usePreferences.setState(previous);
  }
});

test.each(["guitar", "chromatic"] as const)(
  "pending %s reference preparation is canceled on the next tap and screen exit",
  async (instrument) => {
    const previous = usePreferences.getState();
    usePreferences.setState({ instrument, autoDetect: true });
    const play = jest
      .spyOn(guitarAudio, "playGuitar")
      .mockResolvedValue(undefined);
    try {
      await act(async () => {
        screen = Renderer.create(<Tuner active />);
      });
      const getPress = () =>
        instrument === "chromatic"
          ? screen.root.findByType(Buttons).props.onReference
          : screen.root.findAll(
              (node) => node.props.accessibilityRole === "radio",
              {
                deep: false
              }
            )[0].props.onPress;
      const press = () => getPress()();
      await act(async () => press());
      const first = play.mock.calls[0][2]!;
      expect(first.aborted).toBe(false);
      await act(async () => press());
      expect(first.aborted).toBe(true);
      const queuedPress = getPress();
      if (instrument === "chromatic") await act(async () => press());
      const second = play.mock.calls.at(-1)![2]!;
      expect(second.aborted).toBe(false);
      const playsBeforeExit = play.mock.calls.length;
      await act(async () => screen.update(<Tuner active={false} />));
      expect(second.aborted).toBe(true);
      if (instrument === "guitar") {
        expect(performanceAudio.stopGuitarString).toHaveBeenCalledTimes(1);
        expect(performanceAudio.stopGuitarString).toHaveBeenCalledWith(
          play.mock.calls.at(-1)![3]!.string
        );
        expect(performanceAudio.stopPlayback).not.toHaveBeenCalled();
      } else {
        expect(performanceAudio.stopPlayback).toHaveBeenCalledTimes(2);
      }
      await act(async () => queuedPress());
      await act(async () => screen.update(<Tuner active />));
      await act(async () => queuedPress());
      expect(play).toHaveBeenCalledTimes(playsBeforeExit);
      await act(async () => press());
      expect(play).toHaveBeenCalledTimes(playsBeforeExit + 1);
    } finally {
      await act(async () => screen.unmount());
      usePreferences.setState(previous);
      play.mockRestore();
    }
  }
);
