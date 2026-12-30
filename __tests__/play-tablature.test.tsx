import { GestureDetector } from "react-native-gesture-handler";
import { toByteArray } from "base64-js";
import React from "react";
import Renderer, { act } from "react-test-renderer";
import {
  AccessibilityInfo,
  Alert,
  AppState,
  ImageBackground,
  NativeModules,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View
} from "react-native";
import PlayGuitar from "../src/screens/play";
import * as measures from "../src/screens/play/chord-measures";
import SongRecorder from "../src/screens/song/recorder";
import { GuitarTake, saveGuitarTake } from "../src/components/guitar-take";
import { readLiveStrokes } from "../src/components/live-guitar-strokes";
import { playRecordingsSong } from "../src/components/play-recordings";
jest.mock("../src/components/play-recordings", () => ({
  playRecordingsSong: jest.fn().mockResolvedValue(70)
}));
jest.mock("../src/screens/song/recorder", () => ({
  __esModule: true,
  default: () => null
}));
jest.mock("../src/components/guitar-take", () => ({
  GUITAR_TAKE_LIMIT_MS: 120_000,
  GuitarTake: jest.fn().mockImplementation(() => ({
    pluck: jest.fn(),
    release: jest.fn(),
    render: jest.fn().mockResolvedValue("wav")
  })),
  saveGuitarTake: jest.fn().mockResolvedValue(undefined)
}));
import ReorderableChord from "../src/screens/play/reorderable-chord";
jest.mock("../src/screens/play/reorderable-chord", () => ({
  __esModule: true,
  default: (props: any) =>
    require("react").createElement(require("react-native").View, props)
}));
import { GuitarZoom } from "../src/screens/play/guitar-zoom";
jest.mock("react-native-safe-area-context", () => ({
  ...jest.requireActual("react-native-safe-area-context"),
  useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 })
}));
import Strings from "../src/screens/tuner/strings";
import { TablaturePanel } from "../src/screens/play/tablature-panel";
import { TablatureLibrary } from "../src/screens/play/tablature-library";
import { TablaturePractice } from "../src/screens/play/tablature-practice";
import MicrophoneStream from "../src/screens/tuner/MicrophoneStream";
import { defaultTabPractice } from "../src/components/tablature-practice";
import {
  defaultSongPreferences,
  usePreferences
} from "../src/components/preferences";
import { Action, Diagram, Sheet } from "../src/screens/song/tools";
import {
  guitarLayout,
  guitarStringSpan
} from "../src/screens/tuner/guitar-layout";
import { performanceAudio } from "../src/components/performance-audio";
import * as metronomeAudio from "../src/components/metronome-audio";
import { warmGuitar } from "../src/components/guitar-audio";
import { selectedChordShape } from "../src/components/acoustic-player";
import { guitarMidi } from "../src/screens/song/chords";
import {
  emptyTablature,
  normalizeTablature,
  Tablature
} from "../src/components/tablature";
import {
  readTablatureDraft,
  writeTablatureDraft
} from "../src/components/tablature-draft";
import {
  getTablatureSong,
  listTablatureSongs,
  saveTablature
} from "../src/components/tablature-library";

let mockTransport: React.ComponentProps<typeof TablaturePanel>["transport"];
let mockShowNotes: (notes: Tablature["notes"]) => void;
jest.mock("../src/screens/play/use-tablature", () => {
  const actual = jest.requireActual<
    typeof import("../src/screens/play/use-tablature")
  >("../src/screens/play/use-tablature");
  return {
    ...actual,
    useTablature: (...args: Parameters<typeof actual.useTablature>) => {
      mockShowNotes = args[1];
      mockTransport = actual.useTablature(...args);
      return mockTransport;
    }
  };
});
let mockFocused = true;
let mockParams: { tablatureSongId?: number; tablatureRequest?: number } = {};
const mockNavigation = { setParams: jest.fn() };
let mockDown: (event: any, manager: any) => void;
let mockUp: (event: any, manager: any) => void;
let mockMove: (event: any, manager: any) => void;
let mockStringsEnabled: boolean;
let mockQueuedTouches: Array<() => void> | null = null;
jest.mock("@react-navigation/native", () => ({
  useIsFocused: () => mockFocused,
  useRoute: () => ({ params: mockParams }),
  useNavigation: () => mockNavigation
}));
jest.mock("react-i18next", () => ({ useTranslation: () => ({ t: String }) }));
jest.mock("@shopify/react-native-skia", () => ({
  Canvas: "Canvas",
  Image: "SkiaImage",
  useImage: jest.fn(() => null),
  Group: "Group"
}));
jest.mock("../src/screens/tuner/strings", () => ({
  __esModule: true,
  default: () => null
}));
let mockChordFrame: () => void;
const mockSetChordFrameActive = jest.fn();
let mockCheckDragEdge: () => void;
jest.mock("react-native-reanimated", () => ({
  __esModule: true,
  default: { Text: require("react-native").Text, createAnimatedComponent: (component: any) => component },
  useAnimatedStyle: (fn: any) => fn(),
  useAnimatedReaction: (read: () => number, react: (next: number, prev: number | null) => void) => {
    const previous = require("react").useRef(null);
    mockCheckDragEdge = () => {
      const next = read();
      react(next, previous.current);
      previous.current = next;
    };
  },
  useFrameCallback: (fn: () => void) => {
    mockChordFrame = fn;
    return require("react").useRef({ setActive: mockSetChordFrameActive }).current;
  },
  useSharedValue: (value: unknown) => require("react").useRef({ value }).current
}));
let mockQueuedUI: Array<() => void> | null = null;
jest.mock("react-native-worklets", () => ({
  scheduleOnUI: (fn: (...args: any[]) => void, ...args: any[]) => {
    if (mockQueuedUI) mockQueuedUI.push(() => fn(...args));
    else fn(...args);
  },
  runOnJS:
    (fn: (...args: any[]) => void) =>
    (...args: any[]) => {
      if (mockQueuedTouches) mockQueuedTouches.push(() => fn(...args));
      else fn(...args);
    }
}));
jest.mock("react-native-gesture-handler", () => ({
  ...jest.requireActual("react-native-gesture-handler"),
  GestureDetector: ({ children }: any) => children,
  Gesture: {
    Pan: () => jest.requireActual("react-native-gesture-handler").Gesture.Pan(),
    Manual: () => {
      const gesture = {
        enabled: (enabled: boolean) => {
          mockStringsEnabled = enabled;
          return gesture;
        },
        onTouchesDown: (fn: any) => {
          mockDown = fn;
          return gesture;
        },
        onTouchesUp: (fn: any) => {
          mockUp = fn;
          return gesture;
        },
        onTouchesMove: (fn: any) => {
          mockMove = fn;
          return gesture;
        },
        onTouchesCancelled: () => gesture,
        onFinalize: () => gesture
      };
      return gesture;
    }
  }
}));
jest.mock("../src/components/guitar-audio", () => ({
  ...jest.requireActual("../src/components/guitar-audio"),
  prepareGuitar: jest.fn(),
  warmGuitar: jest.fn().mockResolvedValue(undefined)
}));
jest.mock("../src/components/live-guitar-strokes", () => ({
  ...jest.requireActual("../src/components/live-guitar-strokes"),
  readLiveStrokes: jest.fn(
    jest.requireActual("../src/components/live-guitar-strokes").readLiveStrokes
  )
}));
jest.mock("../src/components/performance-audio", () => {
  const guitarString = jest.fn();
  return {
    performanceAudio: {
      get guitarCacheRevision() { return 0; },
      releaseDecodedBrushes: jest.fn(),
      guitarString,
      pluckGuitarString: jest.fn((key, index) => guitarString(key, index)),
      dynamicGuitarString: jest.fn((key, index) => guitarString(key, index)),
      sustainBrush: async (_key: string, source: string) =>
        jest.requireActual("../src/components/audio-asset-codec").audioAssetBase64(source),
      preparedFingeringSupported: false,
      prepareFingering: jest.fn().mockResolvedValue(true),
      prepareGuitarHaptics: jest.fn(),
      stopGuitarString: jest.fn(),
      prepareGuitar: jest.fn(),
      startGuitarClick: jest.fn().mockResolvedValue(true),
      stopGuitarClick: jest.fn(),
      metronome: jest.fn(),
      metronomeBeat: jest.fn(),
      drumGrooveLoopSupported: false,
      startDrumGroove: jest.fn(),
      updateDrumGroove: jest.fn(),
      stopDrumGroove: jest.fn(),
      stopMetronomeBeats: jest.fn(),
      stopPlayback: jest.fn(),
      listen: jest.fn(() => ({ remove: jest.fn() }))
    }
  };
});
jest.mock("../src/components/database", () => ({
  db: {
    transaction: jest.fn((body, _error, success) => {
      body({ executeSql: jest.fn() });
      success?.();
    })
  }
}));
jest.mock("../src/screens/tuner/MicrophoneStream", () => ({
  __esModule: true,
  default: { setKeepAwake: jest.fn() }
}));
jest.mock("../src/screens/play/tablature-practice", () => ({
  TablaturePractice: (props: any) =>
    require("react").createElement(require("react-native").View, props)
}));
jest.mock("../src/components/tablature-library", () => ({
  getTablatureSong: jest.fn(),
  listTablatureSongs: jest.fn(),
  saveTablature: jest.fn(),
  TAB_LIBRARY_PAGE_SIZE: 30
}));
jest.mock("../src/components/tablature-draft", () => ({
  readTablatureDraft: jest.fn().mockResolvedValue(null),
  writeTablatureDraft: jest.fn().mockResolvedValue(undefined)
}));
jest.mock("../src/screens/song/tools", () => ({
  Diagram: () => null,
  TempoControl: (props: any) =>
    require("react").createElement(require("react-native").View, props),
  Sheet: ({ children, ...props }: any) =>
    require("react").createElement(
      require("react-native").View,
      props,
      children
    ),
  Action: ({ label, ...props }: any) =>
    require("react").createElement(require("react-native").Pressable, {
      ...props,
      accessibilityLabel: label
    })
}));

let screen: Renderer.ReactTestRenderer | undefined;
const panel = async () => {
  if (!screen!.root.findAllByType(TablaturePanel).length) {
    await act(async () => {
      screen!.root
        .findAll(
          (node) =>
            node.props.accessibilityLabel === "TabTitle" &&
            typeof node.props.onPress === "function"
        )[0]
        .props.onPress();
    });
  }
  return screen!.root.findByType(TablaturePanel);
};
const transport = () => mockTransport;
test("Play quietly prepares the selected drums and cancels when the editor opens", async () => {
  const settings = usePreferences.getState().metronome;
  const prepare = jest
    .spyOn(metronomeAudio, "prepareDrumLoop")
    .mockImplementation(() => new Promise(() => {}));
  const start = jest.spyOn(metronomeAudio, "startFreePlayMetronome");
  try {
    const drums = { ...settings, bpm: 97, sound: "drums", groove: "2" } as const;
    usePreferences.setState({
      metronome: { ...drums, volume: 0, vibration: false }
    });
    await render();
    await act(async () => jest.advanceTimersByTimeAsync(120));
    expect(prepare).not.toHaveBeenCalled();
    await act(async () =>
      usePreferences.setState({ metronome: { ...drums, volume: 0.5 } })
    );
    await act(async () => jest.advanceTimersByTimeAsync(120));
    expect(prepare).toHaveBeenCalledTimes(1);
    expect(prepare).toHaveBeenCalledWith(
      expect.objectContaining({ groove: "2", meter: "4/4" }),
      60_000 / 97,
      4,
      expect.anything()
    );
    expect(start).not.toHaveBeenCalled();
    const signal = prepare.mock.lastCall![3];
    await panel();
    expect(signal.aborted).toBe(true);
  } finally {
    await act(async () => usePreferences.setState({ metronome: settings }));
    prepare.mockRestore();
    start.mockRestore();
  }
});

test.each([false, true])("free play adopts a pending drum loop and respects stop (%s)", async (stop) => {
  const settings = usePreferences.getState().metronome;
  let finish!: (wave: string) => void;
  const prepare = jest.spyOn(metronomeAudio, "prepareDrumLoop")
    .mockImplementation(() => new Promise<string>((resolve) => { finish = resolve; }));
  const start = jest.spyOn(metronomeAudio, "startFreePlayMetronome")
    .mockReturnValue(() => {});
  performanceAudio.hasMetronomeVoice = true;
  try {
    usePreferences.setState({
      metronome: { ...settings, sound: "drums", volume: 0.5 }
    });
    await render();
    await act(async () => jest.advanceTimersByTimeAsync(121));
    const signal = prepare.mock.lastCall![3];
    const toggle = () => screen!.root.findAll(
      (node) => node.props.accessibilityLabel === "Metronome" &&
        typeof node.props.accessibilityState?.selected === "boolean" &&
        typeof node.props.onPress === "function"
    )[0].props.onPress();
    await act(async () => toggle());
    expect(signal.aborted).toBe(false);
    expect(start).not.toHaveBeenCalled();
    if (stop) await act(async () => toggle());
    await act(async () => finish("prepared"));
    expect(prepare).toHaveBeenCalledTimes(1);
    expect(start).toHaveBeenCalledTimes(stop ? 0 : 1);
    expect(signal.aborted).toBe(stop);
  } finally {
    performanceAudio.hasMetronomeVoice = false;
    await act(async () => usePreferences.setState({ metronome: settings }));
    prepare.mockRestore();
    start.mockRestore();
  }
});

test.each([false, true])("the tab editor preserves requested drums across open and close (ready: %s)", async ready => {
  const settings = usePreferences.getState().metronome;
  let finish!: (wave: string) => void;
  const prepare = jest.spyOn(metronomeAudio, "prepareDrumLoop")
    .mockImplementation(() => new Promise<string>(resolve => { finish = resolve; }));
  const stop = jest.fn();
  const start = jest.spyOn(metronomeAudio, "startFreePlayMetronome").mockReturnValue(stop);
  performanceAudio.hasMetronomeVoice = true;
  try {
    usePreferences.setState({ metronome: { ...settings, sound: "drums", volume: 0.5 } });
    await render();
    await act(async () => screen!.root.findAll(node =>
      node.props.accessibilityLabel === "Metronome" &&
      node.props.accessibilityState?.selected === false && typeof node.props.onPress === "function"
    )[0].props.onPress());
    if (ready) await act(async () => finish("prepared"));
    const editor = await panel();
    expect(start).toHaveBeenCalledTimes(ready ? 1 : 0);
    if (!ready) await act(async () => finish("prepared"));
    await act(async () => editor.props.onClose());
    expect(stop).not.toHaveBeenCalled();
    expect(prepare).toHaveBeenCalledTimes(1);
    expect(start).toHaveBeenCalledTimes(1);
  } finally {
    performanceAudio.hasMetronomeVoice = false;
    await act(async () => usePreferences.setState({ metronome: settings }));
    prepare.mockRestore();
    start.mockRestore();
  }
});

test.each([0, 125])("a cold drum start follows the latest tempo and %i ms presentation latency", async (latency) => {
  const settings = usePreferences.getState().metronome;
  const drums = { ...settings, sound: "drums", bpm: 80, volume: 0.6 } as const;
  const pending: Array<(wave: string) => void> = [];
  const prepare = jest.spyOn(metronomeAudio, "prepareDrumLoop")
    .mockImplementation(() => new Promise<string>((resolve) => pending.push(resolve)));
  const start = jest.spyOn(metronomeAudio, "startFreePlayMetronome")
    .mockReturnValue(() => {});
  performanceAudio.hasMetronomeVoice = true;
  try {
    if (latency) {
      performanceAudio.drumGrooveLoopSupported = true;
      performanceAudio.startDrumGrooveAt = jest.fn();
      performanceAudio.drumPositionMs = jest.fn(async () => 400 - latency);
    }
    usePreferences.setState({ metronome: drums });
    await render();
    const button = (label: string, selected: boolean) => screen!.root.findAll(
      (node) => node.props.accessibilityLabel === label &&
        node.props.accessibilityState?.selected === selected &&
        typeof node.props.onPress === "function"
    )[0];
    await act(async () => button("Metronome", false).props.onPress());
    await act(async () => button("AutoChords", false).props.onPress());
    expect(prepare).toHaveBeenCalledTimes(1);
    await act(async () => usePreferences.setState({ metronome: { ...drums, bpm: 120 } }));
    expect(prepare).toHaveBeenCalledTimes(2);
    expect(prepare.mock.calls[0][3].aborted).toBe(true);
    await act(async () => pending[0]("old"));
    await act(async () => jest.advanceTimersByTimeAsync(2500));
    expect(start).not.toHaveBeenCalled();
    expect(button("Am", true)).toBeDefined();
    await act(async () => pending[1]("current"));
    expect(start).toHaveBeenCalledTimes(1);
    expect(start.mock.calls[0][2]).toBe(500);
    await act(async () => jest.advanceTimersByTimeAsync(1999 + latency));
    expect(button("Am", true)).toBeDefined();
    await pluck(3);
    expect(performanceAudio.dynamicGuitarString).toHaveBeenLastCalledWith(
      "440:57:string3", 3, expect.any(Number), expect.any(Number)
    );
    await act(async () => jest.advanceTimersByTimeAsync(1));
    expect(button("C", true)).toBeDefined();
    await pluck(3);
    expect(performanceAudio.dynamicGuitarString).toHaveBeenLastCalledWith(
      "440:55:string3", 3, expect.any(Number), expect.any(Number)
    );
  } finally {
    performanceAudio.drumPositionMs = undefined;
    performanceAudio.startDrumGrooveAt = undefined;
    performanceAudio.drumGrooveLoopSupported = false;
    performanceAudio.hasMetronomeVoice = false;
    await act(async () => usePreferences.setState({ metronome: settings }));
    prepare.mockRestore();
    start.mockRestore();
  }
});

test("a pending live tempo change preserves the old bar and cannot restart after Stop", async () => {
  const settings = usePreferences.getState().metronome;
  const drums = { ...settings, sound: "drums", bpm: 80, volume: 0.6 } as const;
  const pending: Array<(wave: string) => void> = [];
  const prepare = jest.spyOn(metronomeAudio, "prepareDrumLoop")
    .mockImplementation(() => new Promise<string>((resolve) => pending.push(resolve)));
  const stop = jest.spyOn(metronomeAudio, "stopMetronomeSounds");
  const start = jest.spyOn(metronomeAudio, "startFreePlayMetronome")
    .mockImplementation((...args) => () => metronomeAudio.stopMetronomeSounds(args[5]));
  performanceAudio.hasMetronomeVoice = true;
  performanceAudio.drumGrooveLoopSupported = true;
  performanceAudio.startDrumGrooveAt = jest.fn();
  performanceAudio.drumPositionMs = jest.fn(async () => -1);
  try {
    usePreferences.setState({ metronome: drums });
    await render();
    const button = (label: string, selected: boolean) => screen!.root.findAll(
      (node) => node.props.accessibilityLabel === label &&
        node.props.accessibilityState?.selected === selected &&
        typeof node.props.onPress === "function"
    )[0];
    await act(async () => button("Metronome", false).props.onPress());
    await act(async () => button("AutoChords", false).props.onPress());
    await act(async () => pending[0]("first"));
    stop.mockClear();
    await act(async () => jest.advanceTimersByTimeAsync(1000));
    await act(async () => usePreferences.setState({ metronome: { ...drums, bpm: 160 } }));
    await act(async () => jest.advanceTimersByTimeAsync(1999));
    expect(button("Am", true)).toBeDefined();
    await act(async () => jest.advanceTimersByTimeAsync(1));
    expect(button("C", true)).toBeDefined();
    expect(stop).not.toHaveBeenCalled();
    await act(async () => button("Metronome", true).props.onPress());
    expect(stop).toHaveBeenCalled();
    await act(async () => pending[1]("obsolete"));
    expect(start).toHaveBeenCalledTimes(1);
  } finally {
    performanceAudio.drumPositionMs = undefined;
    performanceAudio.startDrumGrooveAt = undefined;
    performanceAudio.drumGrooveLoopSupported = false;
    performanceAudio.hasMetronomeVoice = false;
    await act(async () => usePreferences.setState({ metronome: settings }));
    prepare.mockRestore();
    start.mockRestore();
    stop.mockRestore();
  }
});

test("the hidden chord strip sleeps while the editor is open and resumes in phase", async () => {
  await render();
  await act(async () => screen!.root.findAll(node =>
    node.props.accessibilityLabel === "AutoChords" && typeof node.props.onPress === "function"
  )[0].props.onPress());
  expect(mockSetChordFrameActive).toHaveBeenLastCalledWith(true);
  const editor = await panel();
  expect(mockSetChordFrameActive).toHaveBeenLastCalledWith(false);
  const positions = jest.spyOn(measures, "measurePosition");
  try {
    await act(async () => jest.advanceTimersByTime(9500));
    expect(positions).not.toHaveBeenCalled();
  } finally {
    positions.mockRestore();
  }
  await act(async () => editor.props.onClose());
  expect(mockSetChordFrameActive).toHaveBeenLastCalledWith(true);
  expect(screen!.root.findAllByType(ReorderableChord)[0].props.highlight.value.index).toBe(3);
});

test.each([320, 390, 430])("the editor keeps a short inactive chord rail without the guitar canvas at width %i", async width => {
  await render({ width, height: 780 });
  const rail = () => screen!.root.findAllByType(ReorderableChord)[0];
  const first = rail();
  expect(first).toBeDefined();
  const stage = screen!.root.findAllByType(View)
    .find(node => node.props.testID === "play-guitar-stage")!;
  expect(screen!.root.findAllByType(Strings)).toHaveLength(1);
  const editor = await panel();
  expect(screen!.root.findAllByType(Strings)).toHaveLength(0);
  expect(rail() === first).toBe(true);
  expect(stage.props.pointerEvents).toBe("none");
  expect(stage.props.accessibilityElementsHidden).toBe(true);
  expect(stage.props.importantForAccessibility).toBe("no-hide-descendants");
  await act(async () => editor.props.onClose());
  expect(rail() === first).toBe(true);
  expect(stage.props.pointerEvents).not.toBe("none");
  expect(stage.props.accessibilityElementsHidden).not.toBe(true);
  expect(screen!.root.findAllByType(Strings)).toHaveLength(1);
});

async function panelAction(
  name: "onRecord" | "onSave" | "onOpen" | "onPractice"
) {
  const current = await panel();
  await act(async () => current.props[name]());
}
const dimensions = { width: 390, height: 640 };
const manager = {
  begin: jest.fn(),
  activate: jest.fn(),
  end: jest.fn(),
  fail: jest.fn()
};
const saved: Tablature = {
  ...emptyTablature(),
  notes: [{ string: 1, fret: 3, tick: 0, duration: 24 }]
};
async function render(viewport = dimensions) {
  await act(async () => {
    screen = Renderer.create(<PlayGuitar />);
  });
  screen!.root.findAll((node) => {
    const measure = node.instance?.measureInWindow;
    if (jest.isMockFunction(measure))
      measure.mockImplementation((callback: (...values: number[]) => void) =>
        callback(20, 60, viewport.width, viewport.height)
      );
    return false;
  });
  await act(async () => {
    screen!.root
      .findAllByType(View)
      .find((node) => node.props.testID === "play-guitar-stage")
      ?.props.onLayout({ nativeEvent: { layout: viewport } });
  });
}
test.each([
  [320, 520], [390, 640], [430, 780], [780, 360], [1024, 720]
])("the string canvas preserves touch coordinates and bend room at %i x %i", async (width, height) => {
  await render({ width, height });
  const { Canvas, Group } = require("@shopify/react-native-skia");
  const canvas = screen!.root.findByType(Canvas);
  const frame = guitarLayout(width, height, screen!.root.findByType(Strings).props.zoom);
  const bounds = canvas.props.style;
  expect(bounds.width).toBeLessThan(width);
  expect(bounds.left).toBeLessThanOrEqual(frame.stringLeft - 18);
  expect(bounds.left + bounds.width).toBeGreaterThanOrEqual(frame.stringLeft + frame.stringWidth + 18);
  expect(bounds.height).toBeGreaterThanOrEqual(frame.stringBottom + 2);
  expect(canvas.findByType(Group).props.transform[0].translateX + bounds.left).toBe(0);
  expect(canvas.parent!.props.collapsable).toBe(false);
});

test.each([[320, 520], [390, 800], [430, 780], [780, 360], [320, 1000]])(
  "Android uses an opaque surface only when the full guitar artwork covers %i x %i",
  async (width, height) => {
    jest.replaceProperty(Platform, "OS", "android");
    const { Canvas, Image, useImage } = require("@shopify/react-native-skia");
    useImage.mockImplementation((asset: unknown) => asset ? {} : null);
    try {
      await render({ width, height });
      const canvas = screen!.root.findByType(Canvas);
      const { artwork } = guitarLayout(width, height, screen!.root.findByType(Strings).props.zoom);
      const covered = artwork.width >= width && artwork.height >= height;
      expect(!!canvas.props.opaque).toBe(covered);
      expect(canvas.findAllByType(Image)).toHaveLength(covered ? 1 : 0);
      if (covered) {
        expect(canvas.findByType(Image).props).toMatchObject({
          x: artwork.left, y: artwork.top, width: artwork.width, height: artwork.height
        });
      }
      expect(canvas.parent!.props.collapsable).toBe(false);
    } finally {
      useImage.mockReturnValue(null);
    }
  }
);

async function pluck(string: number) {
  const frame = guitarLayout(
    dimensions.width,
    dimensions.height,
    screen!.root.findByType(Strings).props.zoom
  );
  const y = Math.max(220, frame.stringTop + 100);
  const span = guitarStringSpan(frame, y);
  const touch = {
    id: 1,
    x: span.left + (span.width / 5) * string,
    y
  };
  await act(async () => {
    mockDown({ changedTouches: [touch] }, manager);
    mockUp({ changedTouches: [touch] }, manager);
  });
}
beforeEach(() => {
  jest.useFakeTimers();
  jest.clearAllMocks();
  performanceAudio.preparedFingeringSupported = false;
  const nativeKeys = new Set<string>();
  jest
    .mocked(performanceAudio.prepareFingering)
    .mockImplementation(async (key, wave) => {
      if (wave) nativeKeys.add(key);
      return nativeKeys.has(key);
    });
  jest.spyOn(require("react-native"), "useWindowDimensions").mockReturnValue({
    width: 844,
    height: 390,
    scale: 1,
    fontScale: 1
  });
  usePreferences.setState({
    songs: {},
    saveError: false,
    playGuitarZoom: 1,
    guitarTension: 0.35,
    guitarSensitivity: 0.75
  });
  jest.mocked(readTablatureDraft).mockResolvedValue(null);
  jest.mocked(writeTablatureDraft).mockResolvedValue(undefined);
  mockFocused = true;
  mockQueuedTouches = null;
  mockParams = {};
  mockNavigation.setParams.mockImplementation((patch) => {
    Object.assign(mockParams, patch);
  });
  AppState.currentState = "active";
  jest.spyOn(Alert, "alert").mockImplementation(() => {});
  jest.mocked(warmGuitar).mockResolvedValue(undefined);
  jest
    .mocked(getTablatureSong)
    .mockResolvedValue({ id: 7, title: "Saved riff", tablature: saved });
  jest
    .mocked(listTablatureSongs)
    .mockResolvedValue([{ id: 7, title: "Saved riff" }]);
  jest.mocked(saveTablature).mockResolvedValue(7);
});
afterEach(async () => {
  if (screen) await act(async () => screen?.unmount());
  screen = undefined;
  jest.clearAllTimers();
  jest.useRealTimers();
  jest.restoreAllMocks();
});

test("memory pressure releases idle guitar previews without changing regenerated audio", async () => {
  const guitar = jest.requireActual("../src/components/guitar-audio");
  const listeners = new Set<() => void>();
  jest.spyOn(AppState, "addEventListener").mockImplementation((type, callback) => {
    const fn = callback as () => void;
    if (type === "memoryWarning") listeners.add(fn);
    return { remove: () => listeners.delete(fn) };
  });
  await render();
  const notes = [45, 52, 57, 60, 64];
  const key = "442:" + notes.join(",");
  const old = guitar.prepareGuitar([61], 440, 4);
  const current = guitar.prepareGuitar([60], 440, 4);
  const original = guitar.prepareGuitar(notes, 442);
  const kit = jest.requireActual("../src/components/yamaha-groove");
  const hit = kit.yamahaHitWave("kick");
  const encode = jest.spyOn(require("../src/components/audio-asset-codec"), "encodeAudioBase64");
  listeners.forEach(fn => fn());
  expect(performanceAudio.releaseDecodedBrushes).toHaveBeenLastCalledWith("Am");
  expect(kit.yamahaHitWave("kick") === hit).toBe(true);
  expect(encode).not.toHaveBeenCalled();
  expect(guitar.preparedGuitarWave(key) === original).toBe(true);
  expect(guitar.preparedGuitarWave("440:61:string4") === undefined).toBe(true);
  expect(guitar.preparedGuitarWave("440:60:string4") === current).toBe(true);
  expect(guitar.prepareGuitar([61], 440, 4) === old).toBe(true);
  mockFocused = false;
  await act(async () => screen!.update(<PlayGuitar />));
  expect(guitar.preparedGuitarWave(key) === original).toBe(true);
  listeners.forEach(fn => fn());
  expect(performanceAudio.releaseDecodedBrushes).toHaveBeenLastCalledWith();
  expect(guitar.preparedGuitarWave(key) === undefined).toBe(true);
  encode.mockClear();
  expect(kit.yamahaHitWave("kick") === hit).toBe(true);
  expect(encode).toHaveBeenCalledTimes(1);
  const loop = kit.yamahaGrooveWave("original", 451, false);
  encode.mockClear();
  listeners.forEach(fn => fn());
  expect(kit.yamahaGrooveWave("original", 451, false) === loop).toBe(true);
  expect(encode).not.toHaveBeenCalled();
  AppState.currentState = "background";
  listeners.forEach(fn => fn());
  AppState.currentState = "active";
  expect(kit.yamahaGrooveWave("original", 451, false) === loop).toBe(true);
  expect(encode).toHaveBeenCalled();
  encode.mockRestore();
  mockFocused = true;
  await act(async () => screen!.update(<PlayGuitar />));
  expect(listeners.size).toBe(1);
  expect(guitar.prepareGuitar(notes, 442) === original).toBe(true);
});

test("the picker suspends and restores the same string handlers", async () => {
  await render();
  const handlers = [mockDown, mockMove, mockUp];
  expect(mockStringsEnabled).toBe(true);
  for (const label of ["AddChord", "Close"]) {
    const button = screen!.root.findAll(node =>
      node.props.accessibilityLabel === label && typeof node.props.onPress === "function"
    )[0];
    await act(async () => button.props.onPress());
    expect(mockStringsEnabled).toBe(label === "Close");
    expect([mockDown, mockMove, mockUp]).toEqual(handlers);
  }
});

test("screen reader users can navigate to every chord without dragging", async () => {
  await render();
  const add = screen!.root.findAll(node =>
    node.props.accessibilityLabel === "AddChord" && typeof node.props.onPress === "function"
  )[0];
  jest.mocked(AccessibilityInfo.isScreenReaderEnabled).mockResolvedValueOnce(true);
  await act(async () => add.props.onPress());
  const list = screen!.root.findByProps({ testID: "chord-dropdown-list" });
  expect(list.findAll(node => node.props.accessibilityRole === "button" &&
    typeof node.props.onPress === "function" && typeof node.props.style === "function")
  ).toHaveLength(96);
});

test.each([[377, 3], [378, 4], [379, 4]])(
  "the chord picker mounts only the first viewport and one spare row at width %i",
  async (width, columns) => {
    jest.mocked(require("react-native").useWindowDimensions)
      .mockReturnValue({ width, height: 640, scale: 1, fontScale: 1 });
    await render({ width, height: 640 });
    const button = screen!.root.findAll(node =>
      node.props.accessibilityLabel === "AddChord" && typeof node.props.onPress === "function"
    )[0];
    await act(async () => button.props.onPress());
    const list = screen!.root.findByProps({ testID: "chord-dropdown-list" });
    const [visible, remaining] = list.props.children;
    expect(visible).toHaveLength(columns * 17);
    expect(StyleSheet.flatten(remaining.props.style).height).toBe((96 / columns - 17) * 34);
    const mounted = () => list.findAll(node => node.props.accessibilityRole === "button" &&
      typeof node.props.onPress === "function" && typeof node.props.style === "function");
    expect(mounted()).toHaveLength(columns * 17);
    await act(async () => jest.advanceTimersByTimeAsync(17));
    expect(mounted()).toHaveLength(columns * 17);
    await act(async () => list.props.onScrollBeginDrag());
    expect(mounted()).toHaveLength(96);
  }
);

test.each([
  ["7", [0, 4, 7, 10], "E"],
  ["m7", [0, 3, 7, 10], "E"],
  ["maj7", [0, 4, 7, 11], "C"],
  ["sus2", [0, 2, 7], "A"],
  ["sus4", [0, 5, 7], "E"],
  ["5", [0, 7], "E"]
] as const)(
  "adding a tonal %s chord selects a playable fingering with the right intervals",
  async (family, intervals, root) => {
    await render();
    const press = async (label: string) => {
      await act(async () => {
        screen!.root
          .findAll(
            (node) =>
              node.props.accessibilityLabel === label &&
              typeof node.props.onPress === "function"
          )[0]
          .props.onPress();
      });
    };
    await press("AddChord");
    const list = screen!.root.findByProps({ testID: "chord-dropdown-list" });
    await act(async () => list.props.onScroll());
    await press(`${root}${family}`);
    expect(
      screen!.root.findAll(
        (node) =>
          node.props.accessibilityLabel === `${root}${family}` &&
          node.props.accessibilityState?.selected
      )
    ).not.toHaveLength(0);
    const pitches = selectedChordShape(`${root}${family}`).frets.flatMap(
      (fret, string) =>
        fret === null
          ? []
          : [
              (guitarMidi[string] +
                fret -
                (root === "C" ? 0 : root === "A" ? 9 : 4)) %
                12
            ]
    );
    expect([...new Set(pitches)].sort((a, b) => a - b)).toEqual([...intervals]);
  }
);

test("removing a chord directly preserves the selected chord when an earlier chip is deleted", async () => {
  await render();
  const button = (label: string) =>
    screen!.root.findAll(
      (node) =>
        node.props.accessibilityLabel === label &&
        typeof node.props.onPress === "function"
    )[0];
  await act(async () => button("G").props.onPress());
  await act(async () => button("Delete Am").props.onPress());
  expect(button("G").props.accessibilityState.selected).toBe(true);
  expect(
    screen!.root.findAllByProps({ accessibilityLabel: "Am" })
  ).toHaveLength(0);
  await act(async () => button("Delete G").props.onPress());
  expect(button("Em").props.accessibilityState.selected).toBe(true);
  await act(async () => button("Delete C").props.onPress());
  expect(button("Em").props.accessibilityState.selected).toBe(true);
  expect(button("Delete Em")).toBeDefined();
  const lastChip = screen!.root.findAllByType(ReorderableChord)[0];
  expect(StyleSheet.flatten(lastChip.props.style)).toMatchObject({
    flexGrow: 0,
    flexShrink: 0
  });
  await act(async () => button("Delete Em").props.onPress());
  expect(screen!.root.findAllByType(ReorderableChord)).toHaveLength(0);
  await act(async () => button("AddChord").props.onPress());
  const firstChoices = screen!.root.findByProps({
    testID: "chord-dropdown-list"
  });
  expect(firstChoices.props.scrollEnabled).toBe(true);
  expect(firstChoices.props.persistentScrollbar).toBe(true);
  const bMinor = firstChoices.findAll(
    (node) =>
      node.props.accessibilityLabel === "Bm" &&
      typeof node.props.onPress === "function"
  )[0];
  await act(async () => bMinor.props.onPress());
  expect(button("Bm").props.accessibilityState.selected).toBe(true);
});

test("repeating warm chords skips background probes until native samples change", async () => {
  performanceAudio.preparedFingeringSupported = true;
  const revision = jest.spyOn(performanceAudio, "guitarCacheRevision", "get").mockReturnValue(1);
  const prepare = jest.mocked(performanceAudio.prepareFingering).mockResolvedValue(true);
  const warm = jest.mocked(warmGuitar);
  await render();
  const select = async (chord: string) => {
    await act(async () => screen!.root.findAll(node =>
      node.props.accessibilityLabel === chord && typeof node.props.onPress === "function"
    )[0].props.onPress());
    await act(async () => jest.advanceTimersByTimeAsync(100));
  };
  await act(async () => jest.advanceTimersByTimeAsync(100));
  await select("C");
  await select("Am");
  prepare.mockClear();
  warm.mockClear();
  await select("C");
  await select("Am");
  expect(prepare).not.toHaveBeenCalled();
  expect(warm).not.toHaveBeenCalled();
  revision.mockReturnValue(2);
  await select("C");
  expect(prepare).toHaveBeenCalledWith("live-brush:C:down", "");
  expect(warm).toHaveBeenCalled();
});

test("one unsplit chord needs no frame callbacks", async () => {
  await render();
  for (const label of ["Delete Em", "Delete G", "Delete C", "AutoChords"]) {
    await act(async () => screen!.root.findAll(node =>
      node.props.accessibilityLabel === label && typeof node.props.onPress === "function"
    )[0].props.onPress());
  }
  expect(mockSetChordFrameActive).toHaveBeenLastCalledWith(false);
});

test("Android commits manual card colors without a clock and restores them after playback", async () => {
  jest.replaceProperty(Platform, "OS", "android");
  await render();
  const cards = () => screen!.root.findAllByType(ReorderableChord);
  const colors = () => cards().map(card => StyleSheet.flatten(card.props.style).backgroundColor);
  const press = (label: string) => act(async () => {
    screen!.root.findAll(node =>
      node.props.accessibilityLabel === label && typeof node.props.onPress === "function"
    )[0].props.onPress();
  });
  const [selected, resting] = colors();
  expect(selected).not.toBe(resting);
  await press("C");
  expect(colors()).toEqual([resting, selected, resting, resting]);
  expect(cards().every(card => !card.props.highlight)).toBe(true);
  await press("AutoChords");
  expect(cards()[0].props.highlight.value.index).toBe(1);
  await press("G");
  expect(cards().every(card => !card.props.highlight)).toBe(true);
  expect(colors()).toEqual([resting, resting, selected, resting]);
});

test("highlight frames only resolve a new position at chord boundaries", async () => {
  await render();
  await act(async () => screen!.root.findAll(node =>
    node.props.accessibilityLabel === "AutoChords" && typeof node.props.onPress === "function"
  )[0].props.onPress());
  const highlight = screen!.root.findAllByType(ReorderableChord)[0].props.highlight;
  let value = highlight.value;
  const read = jest.fn(() => value);
  Object.defineProperty(highlight, "value", { get: read, set: next => { value = next; } });
  const start = performance.now();
  const now = jest.spyOn(performance, "now");
  for (let frame = 0; frame < 360; frame++) {
    now.mockReturnValue(start + frame * 1000 / 60);
    mockChordFrame();
  }
  expect(value.index).toBe(1);
  expect(read).toHaveBeenCalledTimes(2);
});

test("a late JS timer does not repaint the chord already highlighted by the UI", async () => {
  await render();
  await act(async () => screen!.root.findAll(node =>
    node.props.accessibilityLabel === "AutoChords" && typeof node.props.onPress === "function"
  )[0].props.onPress());
  const highlight = screen!.root.findAllByType(ReorderableChord)[0].props.highlight;
  let current = highlight.value;
  const write = jest.fn(next => { current = next; });
  Object.defineProperty(highlight, "value", { get: () => current, set: write });
  const start = performance.now();
  const now = jest.spyOn(performance, "now").mockReturnValue(start + 3010);
  mockChordFrame();
  now.mockRestore();
  expect(current).toEqual({ index: 1, part: 0 });
  await act(async () => jest.advanceTimersByTime(3010));
  expect(write).toHaveBeenCalledTimes(1);
});

test("a queued highlight never moves the strip back across a newer boundary", async () => {
  await render();
  await act(async () => screen!.root.findAll(node =>
    node.props.accessibilityLabel === "AutoChords" && typeof node.props.onPress === "function"
  )[0].props.onPress());
  const highlight = screen!.root.findAllByType(ReorderableChord)[0].props.highlight;
  const start = performance.now();
  const queued: Array<() => void> = [];
  mockQueuedUI = queued;
  try {
    await act(async () => jest.advanceTimersByTime(3010));
  } finally {
    mockQueuedUI = null;
  }
  const now = jest.spyOn(performance, "now").mockReturnValue(start + 6010);
  mockChordFrame();
  expect(highlight.value.index).toBe(2);
  queued.forEach(apply => apply());
  now.mockRestore();
  expect(highlight.value.index).toBe(2);
});

test("auto chords wake once per change and keep phase after a delayed timer", async () => {
  await render();
  const button = (label: string) =>
    screen!.root.findAll(
      (node) =>
        node.props.accessibilityLabel === label &&
        typeof node.props.onPress === "function"
    )[0];
  const positions = jest.spyOn(measures, "measurePosition");
  const shapes = jest.spyOn(
    require("../src/components/acoustic-player"),
    "selectedChordShape"
  );
  try {
    await act(async () => button("AutoChords").props.onPress());
    await act(async () => jest.advanceTimersByTime(60_000));
    expect(positions).toHaveBeenCalledTimes(21);
    expect(button("Am").props.accessibilityState.selected).toBe(true);
    expect(shapes.mock.calls.filter(([name]) => name === "Am")).toHaveLength(0);
    const elapsedNow = performance.now.bind(performance);
    jest
      .spyOn(performance, "now")
      .mockImplementation(() => elapsedNow() + 7700);
    await act(async () => jest.advanceTimersByTime(3_000));
    expect(button("Em").props.accessibilityState.selected).toBe(true);
    await act(async () => jest.advanceTimersByTime(1_300));
    expect(button("Am").props.accessibilityState.selected).toBe(true);
    await act(async () => button("Pause").props.onPress());
    positions.mockClear();
    await act(async () => jest.advanceTimersByTime(6_000));
    expect(positions).not.toHaveBeenCalled();
  } finally {
    positions.mockRestore();
    shapes.mockRestore();
  }
});

test("auto chords leave Em even with missed frames and a backward wall clock correction", async () => {
  await render();
  const press = (label: string) => act(async () => {
    screen!.root.findAll((node) =>
      node.props.accessibilityLabel === label && typeof node.props.onPress === "function"
    )[0].props.onPress();
  });
  await press("Em");
  await press("AutoChords");
  const highlight = screen!.root.findAllByType(ReorderableChord)[0].props.highlight;
  jest.setSystemTime(Date.now() - 60_000);
  await act(async () => jest.advanceTimersByTime(3100));
  expect(highlight.value.index).toBe(0);
  mockChordFrame();
  expect(highlight.value.index).toBe(0);
  await press("Pause");
  expect(highlight.value.index).toBe(0);
});

test.each([73, 123, 157, 201])("the strip and strings follow the same clock with JS timers stalled at %i BPM", async (bpm) => {
  performanceAudio.preparedFingeringSupported = true;
  await render();
  const wheel = screen!.root.findAllByProps({ testID: "play-tempo-wheel" })
    .find((node) => typeof node.props.onChange === "function")!;
  const initialSettings = usePreferences.getState().metronome;
  await act(async () => wheel.props.onChange(bpm));
  const auto = screen!.root.findAll((node) =>
    node.props.accessibilityLabel === "AutoChords" && typeof node.props.onPress === "function"
  )[0];
  await act(async () => auto.props.onPress());
  const start = performance.now();
  const now = jest.spyOn(performance, "now");
  const attacks = jest.mocked(performanceAudio.dynamicGuitarString);
  try {
    for (const [bar, pitch] of [[2, 50], [3, 52], [8, 52], [9, 52]] as const) {
      now.mockReturnValue(start + Math.ceil((bar + 0.1) * 240000 / bpm));
      mockChordFrame();
      expect(screen!.root.findAllByType(ReorderableChord)[0].props.highlight.value)
        .toEqual({ index: bar % 4, part: 0 });
      attacks.mockClear();
      await act(async () => {
        mockDown(stringEvent(0.5), manager);
        mockMove(stringEvent(2.35), manager);
        mockUp(stringEvent(2.35), manager);
      });
      expect(attacks.mock.calls.map(([key]) => key)).toContain(`440:${pitch}:string2`);
    }
    const pause = screen!.root.findAll((node) =>
      node.props.accessibilityLabel === "Pause" && typeof node.props.onPress === "function"
    )[0];
    await act(async () => pause.props.onPress());
    const chord = screen!.root.findAll((node) =>
      node.props.accessibilityLabel === "C" && typeof node.props.onPress === "function"
    )[0];
    expect(chord.props.accessibilityState.selected).toBe(true);
  } finally {
    now.mockRestore();
    await act(async () => { usePreferences.setState({ metronome: initialSettings }); });
  }
});

test("automatic chord changes let the previous strings ring", async () => {
  await render();
  const selectButton = (label: string) =>
    screen!.root.findAll(
      (node) =>
        node.props.accessibilityLabel === label &&
        typeof node.props.onPress === "function"
    )[0];
  const stop = jest.mocked(performanceAudio.stopGuitarString);
  await act(async () => selectButton("AutoChords").props.onPress());
  stop.mockClear();
  await act(async () => jest.advanceTimersByTime(3_000));
  expect(selectButton("C").props.accessibilityState.selected).toBe(true);
  expect(stop).not.toHaveBeenCalled();
  await act(async () => selectButton("Am").props.onPress());
  expect(stop).toHaveBeenCalled();
});

test("a selected measure splits in place, plays each part and merges after deleting a part", async () => {
  await render();
  const button = (label: string) =>
    screen!.root.findAll(
      (node) =>
        node.props.accessibilityLabel === label &&
        typeof node.props.onPress === "function"
    )[0];
  const press = async (label: string) =>
    act(async () => button(label).props.onPress());
  const choose = press;
  await press("AddChord");
  await press("PlayChooseScale");
  await press("PlayScaleNaturalMinor");
  await press("Close");
  await press("Am");
  await press("SplitChordMeasure");
  expect(screen!.root.findByProps({ testID: "chord-dropdown" })).toBeDefined();
  expect(screen!.root.findAllByType(Sheet)).toHaveLength(0);
  expect(button("PlayChooseScale")).toBeUndefined();
  const dropdown = screen!.root.findByProps({ testID: "chord-dropdown" });
  expect(StyleSheet.flatten(dropdown.props.style).width).toBe(362);
  expect(dropdown.findAllByType(Action)).toHaveLength(0);
  const list = dropdown.findByProps({ testID: "chord-dropdown-list" });
  expect(list.props.scrollEnabled).toBe(false);
  dropdown
    .findAll((node) => typeof node.props.style === "function")
    .forEach((row) => {
      expect(
        StyleSheet.flatten(row.props.style({ pressed: false }))
      ).toMatchObject({ height: 34, flexDirection: "row" });
    });
  const choices = dropdown
    .findAll((node) => typeof node.props.onPress === "function")
    .map((node) => node.props.accessibilityLabel);
  expect(choices).toContain("F");
  expect(choices).not.toContain("F#");
  await press("Close");
  expect(
    screen!.root.findAllByProps({ testID: "chord-dropdown" })
  ).toHaveLength(0);
  await press("Am");
  await press("SplitChordMeasure");
  await choose("F");
  expect(screen!.root.findAllByType(ReorderableChord)).toHaveLength(4);
  expect(button("F").props.accessibilityState.selected).toBe(true);
  await press("AutoChords");
  expect(button("Am").props.accessibilityState.selected).toBe(true);
  await act(async () => jest.advanceTimersByTime(1530));
  expect(button("F").props.accessibilityState.selected).toBe(true);
  await act(async () => jest.advanceTimersByTime(1500));
  expect(button("C").props.accessibilityState.selected).toBe(true);
  await press("Pause");
  await press("F");
  await press("F");
  await press("SplitChordMeasure");
  await choose("Dm");
  expect(screen!.root.findAllByType(ReorderableChord)).toHaveLength(4);
  await press("Dm");
  expect(button("SplitChordMeasure")).toBeUndefined();
  await press("Close");
  await press("Delete F");
  expect(button("Dm").props.accessibilityState.selected).toBe(true);
  await press("Dm");
  expect(button("SplitChordMeasure")).toBeDefined();
  await press("Close");
  await press("Delete Dm");
  expect(button("Am").props.accessibilityState.selected).toBe(true);
  expect(screen!.root.findAllByType(ReorderableChord)).toHaveLength(4);
});

test("Play has a separate time signature button and tempo controls", async () => {
  await render();
  await act(async () =>
    screen!.root
      .findAll(
        (node) =>
          node.props.accessibilityLabel === "80 BPM, TabTempoShort" &&
          typeof node.props.onPress === "function"
      )[0]
      .props.onPress()
  );
  const settings = screen!.root
    .findAllByType(Sheet)
    .find((node) => node.props.title === "TabTempoShort")!;
  expect(settings.props.compact).toBe(true);
  expect(
    settings.findAll((node) => node.props.accessibilityLabel === "Metronome")
  ).toHaveLength(0);
  expect(settings.findAllByType(Action)).toHaveLength(0);
  await act(async () => settings.props.onClose());
  const meter = screen!.root.findAll(
    (node) =>
      node.props.accessibilityLabel === "TabMeterValue" &&
      typeof node.props.onPress === "function"
  )[0];
  await act(async () => meter.props.onPress());
  expect(screen!.root.findAllByType(Sheet)).toHaveLength(0);
  const meterDropdown = screen!.root.findByProps({
    testID: "meter-dropdown-list"
  });
  await act(async () =>
    meterDropdown
      .findAllByProps({ testID: "meter-option-12/8" })[0]
      .props.onPress()
  );
  const label = meter
    .findAllByType(Text)
    .find((node) => node.props.children === "12/8");
  expect(label?.props).toMatchObject({
    numberOfLines: 1,
    adjustsFontSizeToFit: true
  });
  expect(
    screen!.root.findAllByProps({ testID: "meter-dropdown-list" })
  ).toHaveLength(0);
});

test("zoom changes artwork, strings and touch coordinates together and persists only a settled edit", async () => {
  await render();
  await act(async () =>
    screen!.root
      .findAll(
        (node) =>
          node.props.accessibilityLabel === "GuitarZoom" &&
          typeof node.props.onPress === "function"
      )[0]
      .props.onPress()
  );
  const zoom = () => screen!.root.findByType(GuitarZoom);
  await act(async () => zoom().props.onInteractionChange(true));
  await act(async () => zoom().props.onChange(1.4));
  const frame = guitarLayout(dimensions.width, dimensions.height, 1.4);
  expect(screen!.root.findByType(Strings).props.zoom).toBe(1.4);
  expect(
    StyleSheet.flatten(screen!.root.findByType(ImageBackground).props.style)
  ).toMatchObject(frame.artwork);
  expect(usePreferences.getState().playGuitarZoom).toBe(1);
  jest.mocked(performanceAudio.guitarString).mockClear();
  await pluck(5);
  expect(performanceAudio.guitarString).not.toHaveBeenCalled();
  await act(async () => {
    zoom().props.onCommit(1.4);
    zoom().props.onInteractionChange(false);
  });
  expect(usePreferences.getState().playGuitarZoom).toBe(1.4);
  for (let string = 1; string < 6; string++) await pluck(string);
  expect(
    jest.mocked(performanceAudio.guitarString).mock.calls.map((call) => call[1])
  ).toEqual([1, 2, 3, 4, 5]);
  await act(async () => screen!.unmount());
  screen = undefined;
  await render();
  await act(async () =>
    screen!.root
      .findAll(
        (node) =>
          node.props.accessibilityLabel === "GuitarZoom" &&
          typeof node.props.onPress === "function"
      )[0]
      .props.onPress()
  );
  expect(zoom().props.value).toBe(1.4);
  expect(screen!.root.findByType(Strings).props.zoom).toBe(1.4);
});

test("a dragged string bends silently until it releases, then sounds once", async () => {
  await render();
  const frame = guitarLayout(dimensions.width, dimensions.height, 1);
  const y = Math.max(220, frame.stringTop + 100);
  const span = guitarStringSpan(frame, y);
  const spacing = span.width / 5;
  const event = (position: number) => ({
    changedTouches: [{ id: 1, x: span.left + spacing * position, y }]
  });
  await act(async () => {
    mockDown(event(2), manager);
    mockMove(event(2.08), manager);
  });
  expect(performanceAudio.dynamicGuitarString).not.toHaveBeenCalled();
  expect(screen!.root.findByType(Strings).props.bends.value[2]).toBeGreaterThan(
    0
  );
  await act(async () => {
    mockMove(event(2.24), manager);
    mockUp(event(2.24), manager);
  });
  expect(performanceAudio.dynamicGuitarString).toHaveBeenCalledTimes(1);
  expect(performanceAudio.dynamicGuitarString).toHaveBeenCalledWith(
    "440:52:string2",
    2,
    expect.any(Number),
    expect.any(Number)
  );
});

test("stationary touches leave the strings alone and releasing the stronger finger reveals the other bend", async () => {
  await render();
  const frame = guitarLayout(dimensions.width, dimensions.height, 1);
  const y = Math.max(220, frame.stringTop + 100);
  const span = guitarStringSpan(frame, y);
  const event = (id: number, position: number) => ({
    changedTouches: [{ id, x: span.left + (span.width / 5) * position, y }]
  });
  const bends = screen!.root.findByType(Strings).props.bends;
  const initial = bends.value;
  await act(async () => {
    mockDown(event(1, 2), manager);
    for (let i = 0; i < 120; i++) mockMove(event(1, 2), manager);
  });
  expect(bends.value).toBe(initial);
  await act(async () => {
    mockMove(event(1, 2.04), manager);
    mockDown(event(2, 2), manager);
    mockMove(event(2, 2.09), manager);
  });
  const stronger = bends.value;
  await act(async () => mockMove(event(1, 2.06), manager));
  expect(bends.value).toBe(stronger);
  await act(async () => mockUp(event(2, 2.09), manager));
  expect(bends.value[2]).toBeCloseTo((span.width / 5) * 0.06);
  await act(async () => mockUp(event(1, 2.06), manager));
  expect(bends.value[2]).toBe(0);
  expect(performanceAudio.dynamicGuitarString).toHaveBeenCalledTimes(2);
});

test("live tension settings change when the same drag releases the string", async () => {
  await render();
  const frame = guitarLayout(dimensions.width, dimensions.height, 1);
  const y = Math.max(220, frame.stringTop + 100);
  const span = guitarStringSpan(frame, y);
  const event = (position: number) => ({
    changedTouches: [{ id: 1, x: span.left + (span.width / 5) * position, y }]
  });
  const attacks = jest.mocked(performanceAudio.dynamicGuitarString);

  await act(async () => usePreferences.setState({ guitarTension: 1 }));
  await act(async () => {
    mockDown(event(2), manager);
    mockMove(event(2.25), manager);
  });
  expect(attacks).not.toHaveBeenCalled();
  expect(screen!.root.findByType(Strings).props.bends.value[2]).toBeGreaterThan(
    0
  );
  await act(async () => mockUp(event(2.25), manager));
  expect(attacks).toHaveBeenCalledTimes(1);
  expect(attacks.mock.lastCall?.[1]).toBe(2);

  await act(async () => usePreferences.setState({ guitarTension: 0 }));
  attacks.mockClear();
  await act(async () => {
    mockDown(event(2), manager);
    mockMove(event(2.25), manager);
  });
  expect(attacks).toHaveBeenCalledTimes(1);
  await act(async () => mockUp(event(2.25), manager));
});

test("sensitivity changes a swipe and the equivalent strength of a tap", async () => {
  await render();
  const frame = guitarLayout(dimensions.width, dimensions.height, 1);
  const y = Math.max(220, frame.stringTop + 100);
  const span = guitarStringSpan(frame, y);
  const event = (position: number) => ({
    changedTouches: [{ id: 1, x: span.left + (span.width / 5) * position, y }]
  });
  const attacks = jest.mocked(performanceAudio.dynamicGuitarString);
  const drag = async () => {
    await act(async () => {
      mockDown(event(2), manager);
      jest.advanceTimersByTime(100);
      mockMove(event(2.25), manager);
      mockUp(event(2.25), manager);
    });
    return attacks.mock.lastCall!;
  };

  await act(async () => usePreferences.setState({ guitarSensitivity: 0 }));
  await pluck(2);
  const lowTapVolume = attacks.mock.lastCall![2];
  const lowSwipe = await drag();
  const lowAnimation =
    screen!.root.findByType(Strings).props.pluckLevels.value[2];

  await act(async () => usePreferences.setState({ guitarSensitivity: 1 }));
  await pluck(2);
  expect(attacks.mock.lastCall![2]).toBeGreaterThan(lowTapVolume);
  const highSwipe = await drag();
  expect(highSwipe[2]).toBeGreaterThan(lowSwipe[2]);
  expect(highSwipe[3]).toBeGreaterThan(lowSwipe[3]);
  expect(
    screen!.root.findByType(Strings).props.pluckLevels.value[2]
  ).toBeGreaterThan(lowAnimation);
});

test("a complete fast sweep plays the real stroke and a partial sweep plays only the crossed strings", async () => {
  performanceAudio.preparedFingeringSupported = true;
  await render();
  await act(async () => jest.advanceTimersByTime(2));
  expect(performanceAudio.prepareFingering).toHaveBeenCalledWith(
    "live-brush:Am:down",
    require("../assets/guitar-live-strokes/Am.json").down,
    expect.any(AbortSignal)
  );
  const frame = guitarLayout(dimensions.width, dimensions.height, 1);
  const y = Math.max(220, frame.stringTop + 100);
  const span = guitarStringSpan(frame, y);
  const event = (position: number) => ({
    changedTouches: [{ id: 1, x: span.left + (span.width / 5) * position, y }]
  });
  const attacks = jest.mocked(performanceAudio.dynamicGuitarString);
  await act(async () => {
    mockDown(event(0.5), manager);
    mockMove(event(2.35), manager);
    expect(attacks).not.toHaveBeenCalled();
    mockUp(event(5.35), manager);
  });
  expect(attacks).toHaveBeenCalledTimes(1);
  expect(attacks.mock.lastCall?.[0]).toBe("live-brush:Am:down");

  attacks.mockClear();
  await act(async () => {
    mockDown(event(1.35), manager);
    mockMove(event(4.66), manager);
    mockUp(event(4.66), manager);
  });
  expect(attacks).toHaveBeenCalledTimes(1);
  expect(attacks.mock.lastCall?.[0]).toBe("live-brush:Am:down");

  attacks.mockClear();
  await act(async () => {
    mockDown(event(5.4), manager);
    mockMove(event(2.65), manager);
    mockUp(event(2.65), manager);
  });
  await act(async () => jest.advanceTimersByTimeAsync(116));
  expect(attacks.mock.calls.map(([key, index]) => [key, index])).toEqual([
    ["440:64:string5", 5],
    ["440:60:string4", 4],
    ["440:57:string3", 3]
  ]);

  await performanceAudio.prepareFingering("live-mixed-brush:,,,57,60,64:up", "cached");
  attacks.mockClear();
  await act(async () => {
    mockDown(event(5.4), manager);
    mockUp(event(2.65), manager);
  });
  expect(attacks.mock.calls.map(([key]) => key)).toEqual([
    "live-mixed-brush:,,,57,60,64:up"
  ]);
});

function stringEvent(position: number) {
  const frame = guitarLayout(dimensions.width, dimensions.height, 1);
  const y = Math.max(220, frame.stringTop + 100);
  const span = guitarStringSpan(frame, y);
  return {
    changedTouches: [{ id: 1, x: span.left + (span.width / 5) * position, y }]
  };
}

test.each([60, 80, 157])(
  "a split brush follows AutoChords without a click at %i BPM",
  async (bpm) => {
    performanceAudio.preparedFingeringSupported = true;
    const initialSettings = usePreferences.getState().metronome;
    usePreferences.setState({ metronome: { ...initialSettings, bpm } });
    try {
      await render();
      await act(async () =>
        screen!.root
          .findAll(
            (node) =>
              node.props.accessibilityLabel === "AutoChords" &&
              typeof node.props.onPress === "function"
          )[0]
          .props.onPress()
      );
      await act(async () =>
        jest.advanceTimersByTimeAsync(Math.ceil(240000 / bpm) - 20)
      );
      const attacks = jest.mocked(performanceAudio.dynamicGuitarString);
      await act(async () => {
        mockDown(stringEvent(0.5), manager);
        mockMove(stringEvent(2.35), manager);
      });
      await act(async () => jest.advanceTimersByTimeAsync(40));
      await act(async () => mockUp(stringEvent(5.35), manager));
      expect(attacks.mock.calls.map(([key]) => key)).toEqual([
        "live-brush:C:down"
      ]);
    } finally {
      await act(async () =>
        usePreferences.setState({ metronome: initialSettings })
      );
    }
  }
);

test.each([
  [false, "off", 80],
  [true, "off", 80],
  [false, "click", 80],
  [true, "click", 80],
  [false, "drums", 80],
  [true, "drums", 80],
  [true, "click", 157],
  [true, "drums", 157]
] as const)(
  "continuous brushes keep one attack per direction with AutoChords %s and %s at %i BPM",
  async (auto, sound, bpm) => {
    performanceAudio.preparedFingeringSupported = true;
    const initial = usePreferences.getState().metronome;
    if (sound !== "off")
      usePreferences.setState({ metronome: { ...initial, sound, bpm } });
    try {
      await render();
      if (sound !== "off")
        await act(async () =>
          screen!.root
            .findAll(
              (node) =>
                node.props.accessibilityLabel === "Metronome" &&
                node.props.accessibilityState?.selected === false &&
                typeof node.props.onPress === "function"
            )[0]
            .props.onPress()
        );
      if (auto)
        await act(async () =>
          screen!.root
            .findAll(
              (node) =>
                node.props.accessibilityLabel === "AutoChords" &&
                typeof node.props.onPress === "function"
            )[0]
            .props.onPress()
        );
      await act(async () => jest.advanceTimersByTimeAsync(10));
      const attacks = jest.mocked(performanceAudio.dynamicGuitarString);
      await act(async () => mockDown(stringEvent(0.5), manager));
      const expected: string[] = [];
      const bar = 240000 / bpm;
      let elapsed = 10;
      for (let i = 0; i < (bpm === 157 ? 10 : 16); i++) {
        const positions =
          i % 4 < 2 ? [1.4, 2.45, 3.6, 4.6, 5.4] : [2.35, 4.4, 5.4];
        for (const position of positions) {
          elapsed += 21;
          await act(async () => {
            jest.advanceTimersByTime(21);
            mockMove(stringEvent(i % 2 ? 6 - position : position), manager);
          });
        }
        const chord = auto && elapsed + 35 >= bar ? "C" : "Am";
        expected.push(`live-brush:${chord}:${i % 2 ? "up" : "down"}`);
        elapsed += 118;
        await act(async () => jest.advanceTimersByTimeAsync(118));
      }
      await act(async () => mockUp(stringEvent(0.55), manager));
      expect(
        attacks.mock.calls
          .filter(([key, index]) => index !== 6 && !key.startsWith("ring:"))
          .map(([key]) => key)
      ).toEqual(expected);
    } finally {
      await act(async () => usePreferences.setState({ metronome: initial }));
    }
  }
);

test.each([
  ["down", "move"], ["up", "move"], ["down", "lift"], ["up", "lift"]
])("auto play keeps a fast %s brush when the finger slows on the last string (%s)", async (direction, end) => {
  performanceAudio.preparedFingeringSupported = true;
  await render();
  const auto = screen!.root.findAll((node) =>
    node.props.accessibilityLabel === "AutoChords" && typeof node.props.onPress === "function"
  )[0];
  await act(async () => auto.props.onPress());
  await act(async () => jest.advanceTimersByTimeAsync(5));
  const event = (x: number) => stringEvent(direction === "down" ? x : 6 - x);
  await act(async () => {
    mockDown(event(0.5), manager);
    jest.advanceTimersByTime(50);
    mockMove(event(4.65), manager);
    jest.advanceTimersByTime(38);
    if (end === "move") mockMove(event(5.35), manager);
    mockUp(event(5.35), manager);
  });
  const keys = jest.mocked(performanceAudio.dynamicGuitarString).mock.calls.map(([key]) => key);
  expect(keys.filter((key) => key.startsWith("live-brush:"))).toEqual([`live-brush:Am:${direction}`]);
});

test.each(["click", "drums"] as const)(
  "a timed stroke plays once without extra leading plucks with %s",
  async (sound) => {
    performanceAudio.preparedFingeringSupported = true;
    await act(async () =>
      usePreferences.setState((state) => ({
        metronome: { ...state.metronome, sound }
      }))
    );
    await render();
    await act(async () => jest.advanceTimersByTimeAsync(2));
    const metronomeToggle = screen!.root.findAll(
      (node) =>
        node.props.accessibilityLabel === "Metronome" &&
        node.props.accessibilityState?.selected === false &&
        typeof node.props.onPress === "function"
    )[0];
    await act(async () => metronomeToggle.props.onPress());
    const attacks = jest.mocked(performanceAudio.dynamicGuitarString);
    const strokes = () =>
      attacks.mock.calls.filter(([, index]) => index !== 6).map(([key]) => key);
    const down = ["live-brush:Am:down"];
    await act(async () => {
      mockDown(stringEvent(0.5), manager);
      mockMove(stringEvent(2.35), manager);
    });
    expect(strokes()).toEqual([]);
    await act(async () => mockMove(stringEvent(5.03), manager));
    expect(strokes()).toEqual(down);
    await act(async () => {
      mockMove(stringEvent(5.42), manager);
      mockUp(stringEvent(5.48), manager);
      mockDown(stringEvent(5.4), manager);
      mockMove(stringEvent(3.65), manager);
    });
    expect(strokes()).toEqual(down);
    await act(async () => mockMove(stringEvent(0.97), manager));
    expect(strokes()).toEqual([...down, "live-brush:Am:up"]);
    await act(async () => mockUp(stringEvent(0.55), manager));
    expect(strokes()).toHaveLength(2);
  }
);

test("the first strings of the next downstroke cannot steal a ringing chord with drums", async () => {
  performanceAudio.preparedFingeringSupported = true;
  await act(async () => usePreferences.setState((state) => ({
    metronome: { ...state.metronome, sound: "drums" }
  })));
  await render();
  for (const label of ["Metronome", "AutoChords"]) {
    await act(async () => screen!.root.findAll(
      node => node.props.accessibilityLabel === label &&
        typeof node.props.onPress === "function" &&
        node.props.accessibilityState?.selected === false
    )[0].props.onPress());
  }
  await act(async () => jest.advanceTimersByTimeAsync(2250));
  const play = jest.mocked(performanceAudio.dynamicGuitarString);
  const stop = jest.mocked(performanceAudio.stopGuitarString);
  await act(async () => {
    mockDown(stringEvent(0.5), manager);
    mockUp(stringEvent(5.35), manager);
  });
  await act(async () => jest.advanceTimersByTimeAsync(750));
  const ringing = play.mock.lastCall![1];
  expect(play.mock.lastCall![0]).toContain("ring:live-brush:C:");
  play.mockClear();
  stop.mockClear();
  await act(async () => {
    mockDown(stringEvent(0.5), manager);
    mockMove(stringEvent(2.35), manager);
  });
  expect(play.mock.calls.map(([, index]) => index)).not.toContain(ringing);
  expect(stop).not.toHaveBeenCalledWith(ringing);
  await act(async () => mockUp(stringEvent(5.35), manager));
  expect(play.mock.lastCall![0]).toBe("live-brush:C:down");
  expect(play.mock.lastCall![1]).not.toBe(ringing);
  expect(stop).not.toHaveBeenCalledWith(ringing);
  await act(async () => jest.advanceTimersByTimeAsync(60));
  expect(stop).toHaveBeenCalledWith(ringing);
});

test("a ringing Am changes to the sustain of C on the downbeat without a second swipe", async () => {
  performanceAudio.preparedFingeringSupported = true;
  await render();
  const auto = screen!.root.findAll(
    (node) => node.props.accessibilityLabel === "AutoChords" &&
      typeof node.props.onPress === "function"
  )[0];
  await act(async () => auto.props.onPress());
  await act(async () => jest.advanceTimersByTimeAsync(2500));
  const sound = jest.mocked(performanceAudio.dynamicGuitarString);
  await act(async () => {
    mockDown(stringEvent(0.5), manager);
    mockUp(stringEvent(5.35), manager);
  });
  const attack = sound.mock.lastCall!;
  expect(attack[0]).toBe("live-brush:Am:down");
  await act(async () => jest.advanceTimersByTimeAsync(500));
  expect(sound.mock.lastCall).toEqual(["ring:live-brush:C:down:500", expect.any(Number), attack[2], 0]);
  expect(sound.mock.lastCall![1]).not.toBe(attack[1]);
  const count = sound.mock.calls.length;
  await act(async () => jest.advanceTimersByTimeAsync(3000));
  expect(sound).toHaveBeenCalledTimes(count);
});

test("fast alternating gestures keep the recorded chord sounding between attacks", async () => {
  const actual = jest.requireActual<typeof import("../src/components/guitar-take")>(
    "../src/components/guitar-take"
  );
  const strokes = jest.requireActual<typeof import("../src/components/live-guitar-strokes")>(
    "../src/components/live-guitar-strokes"
  );
  const attacks = 8;
  const intervalMs = 120;
  performanceAudio.preparedFingeringSupported = true;
  const captured = jest.spyOn(actual.GuitarTake.prototype, "pluck");
  jest.mocked(GuitarTake).mockImplementationOnce((began) => new actual.GuitarTake(began));
  await jest.mocked(readLiveStrokes).withImplementation(strokes.readLiveStrokes, async () => {
    await render();
    const press = (label: string) => act(async () => {
      screen!.root.findAll((node) =>
        node.props.accessibilityLabel === label && typeof node.props.onPress === "function"
      )[0].props.onPress();
    });
    await press("PlayRecord");
    await press("PlayRecordAudio");
    for (let i = 0; i < attacks; i++) {
      await act(async () => {
        mockDown(stringEvent(i % 2 ? 5.4 : 0.5), manager);
        mockUp(stringEvent(i % 2 ? 0.5 : 5.4), manager);
      });
      await act(async () => jest.advanceTimersByTimeAsync(intervalMs));
    }
    expect(performanceAudio.dynamicGuitarString).toHaveBeenCalledTimes(attacks);
    expect(captured).toHaveBeenCalledTimes(attacks);
    await press("StopRecording");
    await act(async () => jest.advanceTimersByTimeAsync(100));
    expect(saveGuitarTake).toHaveBeenCalledTimes(1);
    const bytes = toByteArray(jest.mocked(saveGuitarTake).mock.calls[0][1]);
    const wav = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const rate = wav.getUint32(24, true);
    let quiet = 0;
    // Two consecutive 10 ms windows below -60 dBFS reproduce the reported gap.
    for (let window = 2; window * 10 < (attacks - 1) * intervalMs; window++) {
      const start = Math.round(window * rate / 100);
      const end = Math.round((window + 1) * rate / 100);
      let sum = 0;
      for (let i = start; i < end; i++)
        sum += (wav.getInt16(44 + i * 2, true) / 32768) ** 2;
      quiet = Math.sqrt(sum / (end - start)) < 0.001 ? quiet + 1 : 0;
      expect(quiet).toBeLessThan(2);
    }
  });
});

test("fast brushes on one chord keep both voices until reuse or unmount", async () => {
  performanceAudio.preparedFingeringSupported = true;
  await render();
  await act(async () => jest.advanceTimersByTimeAsync(2));
  const attacks = jest.mocked(performanceAudio.dynamicGuitarString);
  const stop = jest.mocked(performanceAudio.stopGuitarString);
  stop.mockClear();
  for (const down of [true, false, true, false]) {
    await act(async () => {
      mockDown(stringEvent(down ? 0.5 : 5.4), manager);
      mockUp(stringEvent(down ? 5.4 : 0.5), manager);
    });
    expect(attacks.mock.lastCall?.slice(0, 2)).toEqual(
      down ? ["live-brush:Am:down", 7] : ["live-brush:Am:up", 8]
    );
    await act(async () => jest.advanceTimersByTimeAsync(140));
    expect(stop).not.toHaveBeenCalledWith(7);
    expect(stop).not.toHaveBeenCalledWith(8);
  }
  await act(async () => screen!.unmount());
  screen = undefined;
  expect(stop).toHaveBeenCalledWith(7);
  expect(stop).toHaveBeenCalledWith(8);
});

test.each([false, true])(
  "failed sustain releases both old brushes unless a new stroke took over (replaced: %s)",
  async (replaced) => {
    performanceAudio.preparedFingeringSupported = true;
    await render();
    await act(async () => jest.advanceTimersByTimeAsync(2));
    const down = () => act(async () => {
      mockDown(stringEvent(0.5), manager);
      mockUp(stringEvent(5.35), manager);
    });
    await down();
    await act(async () => jest.advanceTimersByTimeAsync(140));
    await down();
    const stop = jest.mocked(performanceAudio.stopGuitarString);
    const prepare = jest.mocked(performanceAudio.prepareFingering);
    const original = prepare.getMockImplementation()!;
    let fail!: () => void;
    const pending = new Promise<boolean>((resolve) => { fail = () => resolve(false); });
    prepare.mockImplementation((...args) =>
      args[0].startsWith("ring:") ? pending : original(...args)
    );
    try {
      stop.mockClear();
      await act(async () => screen!.root.findAll(
        (node) => node.props.accessibilityLabel === "C" &&
          typeof node.props.onPress === "function"
      )[0].props.onPress());
      expect(prepare.mock.calls.some(([key]) => key.startsWith("ring:live-brush:C:"))).toBe(true);
      expect(stop).not.toHaveBeenCalledWith(7);
      expect(stop).not.toHaveBeenCalledWith(8);
      if (replaced) {
        await down();
        expect(jest.mocked(performanceAudio.dynamicGuitarString).mock.lastCall?.slice(0, 2))
          .toEqual(["live-brush:C:down", 7]);
      }
      await act(async () => fail());
      await act(async () => jest.advanceTimersByTimeAsync(140));
      const stopped = stop.mock.calls.map(([index]) => index).filter(index => index >= 7);
      expect(stopped.sort()).toEqual(replaced ? [8] : [7, 8]);
    } finally {
      prepare.mockImplementation(original);
    }
  }
);

test("repeated and changed chords ring underneath the next pick attack", async () => {
  performanceAudio.preparedFingeringSupported = true;
  await render();
  await act(async () => jest.advanceTimersByTimeAsync(2));
  const attacks = jest.mocked(performanceAudio.dynamicGuitarString);
  const stop = jest.mocked(performanceAudio.stopGuitarString);
  const down = () => act(async () => {
    mockDown(stringEvent(0.5), manager);
    mockUp(stringEvent(5.35), manager);
  });
  await down();
  const first = attacks.mock.lastCall![1];
  stop.mockClear();
  await down();
  const second = attacks.mock.lastCall![1];
  expect(second).not.toBe(first);
  expect(stop).not.toHaveBeenCalledWith(first);

  await act(async () => screen!.root.findAll(
    (node) => node.props.accessibilityLabel === "C" &&
      typeof node.props.onPress === "function"
  )[0].props.onPress());
  expect(stop).not.toHaveBeenCalledWith(second);
  expect(attacks.mock.lastCall?.[1]).toBe(first);
  await down();
  expect(attacks.mock.lastCall?.[0]).toBe("live-brush:C:down");
  expect(attacks.mock.lastCall?.[1]).toBe(second);
  expect(stop).not.toHaveBeenCalledWith(second);

  stop.mockClear();
  await act(async () => jest.advanceTimersByTimeAsync(60));
  expect(stop.mock.calls).toEqual([[first]]);
});

test("repeated brushes reuse only confirmed samples from the same cache revision", async () => {
  performanceAudio.preparedFingeringSupported = true;
  const revision = jest.spyOn(performanceAudio, "guitarCacheRevision", "get").mockReturnValue(1);
  await render();
  await act(async () => jest.advanceTimersByTimeAsync(2));
  const prepare = jest.mocked(performanceAudio.prepareFingering);
  prepare.mockClear();
  const down = () => act(async () => {
    mockDown(stringEvent(0.5), manager);
    mockMove(stringEvent(2.35), manager);
    mockUp(stringEvent(5.35), manager);
  });
  const probes = () => prepare.mock.calls.filter(([key, wave]) =>
    key === "live-brush:Am:down" && wave === "");
  await down();
  await down();
  expect(probes()).toHaveLength(1);
  revision.mockReturnValue(2);
  await down();
  expect(probes()).toHaveLength(2);
  revision.mockReturnValue(undefined);
  await down();
  await down();
  expect(probes()).toHaveLength(4);
});

test.each([false, true])("a sweep bounds a delayed brush without repeating the attack (click: %s)", async click => {
  performanceAudio.preparedFingeringSupported = true;
  await render();
  await act(async () => jest.advanceTimersByTimeAsync(2));
  const toggle = screen!.root.findAll(
    (node) =>
      node.props.accessibilityLabel === "Metronome" &&
      node.props.accessibilityState?.selected === false &&
      typeof node.props.onPress === "function"
  )[0];
  if (click) await act(async () => toggle.props.onPress());
  const prepare = jest.mocked(performanceAudio.prepareFingering);
  const previous = prepare.getMockImplementation();
  let finish!: (ready: boolean) => void;
  const delayed = new Promise<boolean>((resolve) => { finish = resolve; });
  prepare.mockImplementation((key, wave, signal, urgent) =>
    key === "live-brush:Am:down" && wave === ""
      ? delayed
      : (previous?.(key, wave, signal, urgent) ?? Promise.resolve(true))
  );
  const attacks = jest.mocked(performanceAudio.dynamicGuitarString);
  const strings = () => attacks.mock.calls.map(([, i]) => i).filter(i => i !== 6);
  try {
    await act(async () => {
      mockDown(stringEvent(0.5), manager);
      mockMove(stringEvent(2.35), manager);
      mockUp(stringEvent(5.35), manager);
    });
    await act(async () => jest.advanceTimersByTimeAsync(20));
    expect(strings()).toEqual([1, 2, 3, 4, 5]);
    await act(async () => finish(true));
    expect(strings()).toEqual([1, 2, 3, 4, 5]);
  } finally {
    prepare.mockReset();
    if (previous) prepare.mockImplementation(previous);
  }
});

test("a delayed recorded stroke cannot overtake the next audible stroke", async () => {
  performanceAudio.preparedFingeringSupported = true;
  await render();
  await act(async () => jest.advanceTimersByTimeAsync(2));
  const prepare = jest.mocked(performanceAudio.prepareFingering);
  const previous = prepare.getMockImplementation();
  let finishDown!: (ready: boolean) => void;
  const downProbe = new Promise<boolean>((resolve) => {
    finishDown = resolve;
  });
  prepare.mockImplementation((key, wave, signal, urgent) =>
    key === "live-brush:Am:down" && wave === ""
      ? downProbe
      : (previous?.(key, wave, signal, urgent) ?? Promise.resolve(true))
  );
  const attacks = jest.mocked(performanceAudio.dynamicGuitarString);
  try {
    await act(async () => {
      mockDown(stringEvent(0.5), manager);
      mockMove(stringEvent(2.35), manager);
      mockUp(stringEvent(5.35), manager);
    });
    expect(attacks).not.toHaveBeenCalled();
    await act(async () => {
      mockDown(stringEvent(5.4), manager);
      mockMove(stringEvent(3.65), manager);
      mockUp(stringEvent(0.65), manager);
    });
    expect(attacks.mock.calls.map(([key]) => key)).toEqual([
      "live-brush:Am:up"
    ]);
    await act(async () => finishDown(true));
    expect(attacks.mock.calls.map(([key]) => key)).toEqual([
      "live-brush:Am:up"
    ]);
  } finally {
    prepare.mockReset();
    if (previous) prepare.mockImplementation(previous);
  }
});

test("a cold string uses finger contact to prepare silently before its actual release", async () => {
  jest.mocked(warmGuitar).mockImplementation(
    (_notes, _a, _signal, index) =>
      new Promise<void>((resolve) => {
        if (index === 2) setTimeout(resolve, 40);
      })
  );
  await render();
  const attacks = jest.mocked(performanceAudio.dynamicGuitarString);
  await act(async () => mockDown(stringEvent(2), manager));
  await act(async () => jest.advanceTimersByTimeAsync(70));
  expect(attacks).not.toHaveBeenCalled();
  const lifted = Date.now();
  let issued = -1;
  attacks.mockImplementationOnce(() => {
    issued = Date.now();
  });
  await act(async () => mockUp(stringEvent(2), manager));
  await act(async () => jest.advanceTimersByTimeAsync(40));
  expect(issued - lifted).toBe(0);
  expect(attacks).toHaveBeenCalledTimes(1);
});

test("a cold chord finishes native cache checks before the first pluck", async () => {
  performanceAudio.preparedFingeringSupported = true;
  let revision = 0;
  jest.spyOn(performanceAudio, "guitarCacheRevision", "get").mockImplementation(() => revision);
  const warm = jest.mocked(warmGuitar);
  warm.mockImplementation(async () => { revision++; });
  jest.mocked(performanceAudio.prepareFingering).mockResolvedValue(true);
  await render();
  await act(async () => jest.advanceTimersByTimeAsync(120));
  expect(revision).toBeGreaterThan(1);
  warm.mockClear();
  await pluck(4);
  expect(performanceAudio.dynamicGuitarString).toHaveBeenCalledTimes(1);
  expect(warm).not.toHaveBeenCalled();
});

test("two warm plucks do not merge while the native queue is busy", async () => {
  performanceAudio.preparedFingeringSupported = true;
  jest.spyOn(performanceAudio, "guitarCacheRevision", "get").mockReturnValue(1);
  await render();
  await act(async () => jest.advanceTimersByTimeAsync(120));
  await pluck(4);
  const attacks = jest.mocked(performanceAudio.dynamicGuitarString);
  expect(attacks).toHaveBeenCalledTimes(1);
  attacks.mockClear();
  const warm = jest.mocked(warmGuitar);
  warm.mockImplementation(() => new Promise(resolve => setTimeout(resolve, 80)));
  await pluck(4);
  await act(async () => jest.advanceTimersByTimeAsync(50));
  await pluck(4);
  await act(async () => jest.advanceTimersByTimeAsync(100));
  expect(attacks.mock.calls.map(([key]) => key)).toEqual(["440:60:string4", "440:60:string4"]);
  expect(warm).not.toHaveBeenCalledWith([60], 440, expect.any(AbortSignal), 4, undefined, true, true);
});

test.each(["pluck", "partial sweep"])("a %s restores evicted strings on the same chord", async gesture => {
  performanceAudio.preparedFingeringSupported = true;
  const revision = jest.spyOn(performanceAudio, "guitarCacheRevision", "get").mockReturnValue(1);
  const nativeKeys = new Set<string>();
  jest.mocked(performanceAudio.prepareFingering).mockImplementation(async (key, wave) => {
    if (wave) nativeKeys.add(key);
    return nativeKeys.has(key);
  });
  const audio = jest.requireActual<typeof import("../src/components/guitar-audio")>("../src/components/guitar-audio");
  jest.mocked(warmGuitar).mockImplementation(audio.warmGuitar);
  await render();
  await act(async () => jest.advanceTimersByTimeAsync(120));
  const key = "440:60:string4";
  expect(nativeKeys.delete(key)).toBe(true);
  revision.mockReturnValue(2);
  const prepare = jest.mocked(performanceAudio.prepareFingering);
  prepare.mockClear();
  const attacks = jest.mocked(performanceAudio.dynamicGuitarString);
  const original = attacks.getMockImplementation()!;
  const heard: string[] = [];
  attacks.mockImplementation(sample => {
    if (nativeKeys.has(sample)) heard.push(sample);
  });
  try {
    if (gesture === "pluck") await pluck(4);
    else await act(async () => {
      mockDown(stringEvent(5.4), manager);
      mockUp(stringEvent(2.65), manager);
    });
    await act(async () => jest.advanceTimersByTimeAsync(120));
    expect(heard.filter(sample => sample === key)).toEqual([key]);
    if (gesture === "partial sweep")
      expect([...heard].sort()).toEqual(["440:57:string3", key, "440:64:string5"]);
    await pluck(4);
    await pluck(4);
    expect(heard.slice(-2)).toEqual([key, key]);
    expect(prepare.mock.calls.filter(([sample, wave]) => sample === key && wave)).toHaveLength(1);
  } finally {
    attacks.mockImplementation(original);
  }
});

test("an uncached upstroke sounds its strings without waiting for a new mix", async () => {
  performanceAudio.preparedFingeringSupported = true;
  await render();
  await act(async () => jest.advanceTimersByTimeAsync(120));
  const prepare = jest.mocked(performanceAudio.prepareFingering);
  const attacks = jest.mocked(performanceAudio.dynamicGuitarString);
  prepare.mockResolvedValueOnce(false);
  await act(async () => {
    mockDown(stringEvent(5.4), manager);
    mockUp(stringEvent(2.65), manager);
  });
  expect(attacks.mock.calls.map(([key]) => key)).toEqual([
    "440:64:string5",
    "440:60:string4",
    "440:57:string3"
  ]);
});

test("a partial sweep sounds when the finger reverses between strings without lifting", async () => {
  performanceAudio.preparedFingeringSupported = true;
  await render();
  await act(async () => jest.advanceTimersByTime(2));
  const attacks = jest.mocked(performanceAudio.dynamicGuitarString);
  await act(async () => {
    mockDown(stringEvent(0.5), manager);
    mockMove(stringEvent(3.35), manager);
  });
  expect(attacks).not.toHaveBeenCalled();
  await act(async () => {
    mockMove(stringEvent(3.28), manager);
    mockMove(stringEvent(3.2), manager);
    mockMove(stringEvent(3.14), manager);
  });
  await act(async () => jest.advanceTimersByTimeAsync(116));
  expect(attacks.mock.calls.map(([key, index]) => [key, index])).toEqual([
    ["440:45:string1", 1],
    ["440:52:string2", 2],
    ["440:57:string3", 3]
  ]);
});

test("full sweeps use one mixed stroke in both directions if there is no recording", async () => {
  performanceAudio.preparedFingeringSupported = true;
  const { readLiveStrokes } = require("../src/components/live-guitar-strokes");
  const read = jest.mocked(readLiveStrokes);
  const original = read.getMockImplementation();
  read.mockReturnValue(undefined);
  try {
    await render();
    await act(async () => jest.advanceTimersByTimeAsync(120));
    const attacks = jest.mocked(performanceAudio.dynamicGuitarString);
    for (const [start, middle, end] of [[0.5, 2.35, 5.35], [5.4, 2.65, 0.45]]) {
      await act(async () => {
        mockDown(stringEvent(start), manager);
        mockMove(stringEvent(middle), manager);
        mockUp(stringEvent(end), manager);
        await jest.advanceTimersByTimeAsync(120);
      });
    }
    expect(attacks.mock.calls.map(([key]) => key)).toEqual([
      "live-mixed-brush:,45,52,57,60,64:down",
      "live-mixed-brush:,45,52,57,60,64:up"
    ]);
    await pluck(5);
    expect(attacks.mock.lastCall?.[0]).toBe("440:64:string5");
  } finally {
    read.mockImplementation(original!);
  }
});

test.each([true, false])(
  "an older stroke cannot overwrite a newer sounding upstroke after preparation resolves to %s",
  async (ready) => {
    performanceAudio.preparedFingeringSupported = true;
    await render();
    await act(async () => jest.advanceTimersByTime(2));
    let finish!: (ready: boolean) => void;
    jest
      .mocked(performanceAudio.prepareFingering)
      .mockImplementation(async (key, wave) =>
        key.endsWith(":down")
          ? wave
            ? false
            : new Promise<boolean>((resolve) => {
                finish = resolve;
              })
          : true
      );
    const attacks = jest.mocked(performanceAudio.dynamicGuitarString);
    await act(async () => {
      mockDown(stringEvent(0.5), manager);
      mockUp(stringEvent(5.35), manager);
      mockDown(stringEvent(5.4), manager);
      mockUp(stringEvent(0.45), manager);
    });
    expect(attacks.mock.calls.map(([key]) => key)).toEqual([
      "live-brush:Am:up"
    ]);
    await act(async () => finish(ready));
    expect(attacks.mock.calls.map(([key]) => key)).toEqual([
      "live-brush:Am:up"
    ]);
  }
);

test("only the old and new selection update chord cards, and tempo leaves them alone", async () => {
  await render();
  const controls = () => [
    "TabTitle", "GuitarZoom", "PlayRecord", "AutoChords", "TabMeterValue"
  ].map(label => screen!.root.findAll(node =>
    node.props.accessibilityLabel === label && typeof node.props.onPress === "function"
  )[0].props.onPress);
  const tempoWheel = () => screen!.root.findAllByProps({ testID: "play-tempo-wheel" })
    .find(node => typeof node.props.onChange === "function")!;
  const previousControls = controls();
  const previousWheel = tempoWheel().props;
  const cards = () => screen!.root.findAllByType(ReorderableChord)
    .map(node => node.props.onLayout);
  const before = cards();
  const rail = screen!.root.findAllByType(View)
    .find(node => node.props.testID === "play-chord-rail")!;
  for (const width of [359, 358, 320, 390]) {
    await act(async () => rail.props.onLayout({ nativeEvent: { layout: { width } } }));
    expect(cards()).toEqual(before);
  }
  const select = screen!.root.findAll(node =>
    node.props.accessibilityLabel === "C" && typeof node.props.onPress === "function"
  )[0];
  await act(async () => select.props.onPress());
  const selected = cards();
  expect(selected.map((fn, i) => fn !== before[i])).toEqual([true, true, false, false]);
  expect(controls()).toEqual(previousControls);
  expect(tempoWheel().props).toBe(previousWheel);
  const wheel = tempoWheel();
  const originalTempo = wheel.props.value;
  try {
    await act(async () => wheel.props.onChange(originalTempo + 1));
    expect(wheel.props.value).toBe(originalTempo + 1);
    expect(cards()).toEqual(selected);
  } finally {
    await act(async () => wheel.props.onChange(originalTempo));
  }
});

test("hidden Play ignores tempo scrolling and haptics until focus returns", async () => {
  const { metronome, guitarHaptics } = usePreferences.getState();
  const commits = jest.fn();
  const tree = () => <React.Profiler id="play" onRender={commits}><PlayGuitar /></React.Profiler>;
  try {
    usePreferences.setState({ guitarHaptics: false });
    await act(async () => { screen = Renderer.create(tree()); });
    mockFocused = false;
    await act(async () => screen!.update(tree()));
    commits.mockClear();
    jest.mocked(performanceAudio.prepareGuitarHaptics).mockClear();
    for (let bpm = 101; bpm <= 120; bpm++) {
      await act(async () => usePreferences.setState({ metronome: { ...metronome, bpm } }));
    }
    await act(async () => usePreferences.setState({ guitarHaptics: true }));
    expect(commits).toHaveBeenCalledTimes(0);
    expect(performanceAudio.prepareGuitarHaptics).not.toHaveBeenCalled();
    mockFocused = true;
    await act(async () => screen!.update(tree()));
    expect(performanceAudio.prepareGuitarHaptics).toHaveBeenCalledTimes(1);
    const wheel = screen!.root.findAllByProps({ testID: "play-tempo-wheel" })
      .find(node => typeof node.props.onChange === "function")!;
    expect(wheel.props.value).toBe(120);
  } finally {
    mockFocused = true;
    await act(async () => usePreferences.setState({ metronome, guitarHaptics }));
  }
});

test("a short chord rail survives tab switches while the canvas is released", async () => {
  await render();
  const rail = () => screen!.root.findAllByType(ReorderableChord)[0];
  const first = rail();
  expect(first).toBeDefined();
  const layoutBeforeBlur = first.props.onLayout;
  mockFocused = false;
  await act(async () => screen!.update(<PlayGuitar />));
  expect(screen!.root.findAllByType(Strings)).toHaveLength(0);
  expect(rail() === first).toBe(true);
  expect(rail().props.onLayout).toBe(layoutBeforeBlur);
  const stage = screen!.root.findAllByType(View)
    .find(node => node.props.testID === "play-guitar-stage")!;
  expect(stage.props.pointerEvents).toBe("none");
  expect(stage.props.accessibilityElementsHidden).toBe(true);
  mockFocused = true;
  await act(async () => screen!.update(<PlayGuitar />));
  expect(rail() === first).toBe(true);
  expect(rail().props.onLayout).toBe(layoutBeforeBlur);
  expect(stage.props.pointerEvents).not.toBe("none");
  expect(screen!.root.findAllByType(Strings)).toHaveLength(1);
});

test("Play stops shared audio once on blur and never while already inactive", async () => {
  const stop = jest.mocked(performanceAudio.stopPlayback);
  stop.mockClear();
  mockFocused = false;
  await render();
  expect(stop).not.toHaveBeenCalled();

  mockFocused = true;
  await act(async () => screen!.update(<PlayGuitar />));
  expect(stop).not.toHaveBeenCalled();

  mockFocused = false;
  await act(async () => screen!.update(<PlayGuitar />));
  expect(stop).toHaveBeenCalledTimes(1);

  await act(async () => screen!.unmount());
  screen = undefined;
  expect(stop).toHaveBeenCalledTimes(1);
});

test.each(["unchanged", "write", "pending", "memory", "background"] as const)(
  "returning to Play reuses confirmed strings only while native audio is unchanged (%s)",
  async (scenario) => {
    const events = new Map<string, Set<(state: string) => void>>();
    jest.spyOn(AppState, "addEventListener").mockImplementation((type, callback) => {
      const listeners = events.get(type) ?? new Set<(state: string) => void>();
      events.set(type, listeners);
      const fn = callback as (state: string) => void;
      listeners.add(fn);
      return { remove: () => listeners.delete(fn) };
    });
    performanceAudio.preparedFingeringSupported = true;
    const revision = jest.spyOn(performanceAudio, "guitarCacheRevision", "get").mockReturnValue(1);
    const warm = jest.mocked(warmGuitar);
    await render();
    await act(async () => jest.advanceTimersByTimeAsync(100));
    expect(warm).toHaveBeenCalled();
    mockFocused = false;
    await act(async () => screen!.update(<PlayGuitar />));
    if (scenario === "write") revision.mockReturnValue(2);
    if (scenario === "pending") revision.mockReturnValue(undefined);
    if (scenario === "memory")
      events.get("memoryWarning")!.forEach(fn => fn("memoryWarning"));
    if (scenario === "background") {
      for (const state of ["background", "active"])
        await act(async () => { events.get("change")!.forEach(fn => fn(state)); });
    }
    warm.mockClear();
    mockFocused = true;
    await act(async () => screen!.update(<PlayGuitar />));
    await act(async () => jest.advanceTimersByTimeAsync(100));
    if (scenario === "unchanged") expect(warm).not.toHaveBeenCalled();
    else expect(warm).toHaveBeenCalled();
  }
);

test("returning to Play checks native stroke residency and restores an evicted direction", async () => {
  performanceAudio.preparedFingeringSupported = true;
  const nativeKeys = new Set<string>();
  const prepare = jest.mocked(performanceAudio.prepareFingering);
  prepare.mockImplementation(async (key, wave) => {
    if (wave) nativeKeys.add(key);
    return nativeKeys.has(key);
  });
  await render();
  await act(async () => jest.advanceTimersByTime(2));
  // A manual chord change can use the next chord in either direction immediately.
  expect(nativeKeys).toEqual(
    new Set(["live-brush:Am:down", "live-brush:Am:up", "live-brush:C:down", "live-brush:C:up"])
  );
  mockFocused = false;
  await act(async () => screen!.update(<PlayGuitar />));
  nativeKeys.delete("live-brush:Am:down");
  prepare.mockClear();
  mockFocused = true;
  await act(async () => screen!.update(<PlayGuitar />));
  await act(async () => jest.advanceTimersByTime(2));
  expect(prepare.mock.calls.map(([key, wave]) => [key, wave])).toEqual([
    ["live-brush:Am:down", ""],
    ["live-brush:Am:down", require("../assets/guitar-live-strokes/Am.json").down],
    ["live-brush:Am:up", ""],
    ["live-brush:C:down", ""],
    ["live-brush:C:up", ""]
  ]);
});

test.each([
  [100, 20, "Am", "Am"],
  [56, 20, "Am", "Am"],
  [55, 20, "Am", "C"],
  [25, 20, "Am", "C"],
  [25, 53, "C", "C"]
] as const)("Auto Chords resolves a single brush across the beat (%i ms before beat, %i ms sweep)", async (before, duration, displayed, sounding) => {
  performanceAudio.preparedFingeringSupported = true;
  await render();
  await act(async () => jest.advanceTimersByTime(2));
  const button = (label: string) =>
    screen!.root.findAll(
      (node) =>
        node.props.accessibilityLabel === label &&
        typeof node.props.onPress === "function" &&
        (label !== "Metronome" ||
          node.props.accessibilityState?.selected === false)
    )[0];
  await act(async () => button("Metronome").props.onPress());
  await act(async () => button("AutoChords").props.onPress());
  await act(async () => jest.advanceTimersByTime(2));
  await act(async () => jest.advanceTimersByTime(2998 - before));
  expect(warmGuitar).toHaveBeenCalledWith([55], 440, expect.any(AbortSignal), 3, undefined, false, true);
  const frame = guitarLayout(dimensions.width, dimensions.height, 1);
  const y = Math.max(220, frame.stringTop + 100);
  const span = guitarStringSpan(frame, y);
  const event = (position: number) => ({
    changedTouches: [{ id: 1, x: span.left + (span.width / 5) * position, y }]
  });
  const attacks = jest.mocked(performanceAudio.dynamicGuitarString);
  const releaseOnSameGesture = mockUp;
  await act(async () => {
    mockDown(event(0.5), manager);
    mockMove(event(2.35), manager);
  });
  expect(attacks).not.toHaveBeenCalled();
  await act(async () => jest.advanceTimersByTime(duration));
  expect(button(displayed).props.accessibilityState.selected).toBe(true);
  expect(mockUp).toBe(releaseOnSameGesture);
  await act(async () => mockUp(event(5.35), manager));
  expect(attacks.mock.calls.map(([key]) => key)).toEqual([
    `live-brush:${sounding}:down`
  ]);
});

test("a fast swipe includes strings crossed in the final touch event", async () => {
  await render();
  const frame = guitarLayout(dimensions.width, dimensions.height, 1);
  const y = Math.max(220, frame.stringTop + 100);
  const span = guitarStringSpan(frame, y);
  const event = (position: number) => ({
    changedTouches: [{ id: 1, x: span.left + (span.width / 5) * position, y }]
  });
  await act(async () => {
    mockDown(event(2), manager);
    mockMove(event(3.25), manager);
    mockUp(event(5.25), manager);
  });
  expect(
    jest
      .mocked(performanceAudio.dynamicGuitarString)
      .mock.calls.map((call) => call[1])
  ).toEqual([2, 3, 4, 5]);
});

test("a manual pluck uses the configured haptic intensity only when enabled", async () => {
  await act(async () =>
    usePreferences.setState({ guitarHaptics: true, guitarHapticStrength: 0.85 })
  );
  await render();
  await pluck(2);
  expect(performanceAudio.dynamicGuitarString).toHaveBeenLastCalledWith(
    "440:52:string2",
    2,
    0.065 + 0.205 * Math.pow(0.65, 0.7),
    0.85 * (0.38 + 0.8 * 0.65)
  );

  await act(async () => usePreferences.setState({ guitarHaptics: false }));
  await pluck(2);
  expect(performanceAudio.dynamicGuitarString).toHaveBeenLastCalledWith(
    "440:52:string2",
    2,
    0.065 + 0.205 * Math.pow(0.65, 0.7),
    0
  );
  await act(async () => usePreferences.setState({ guitarHaptics: true }));
});

test("a queued touch from the previous zoom cannot sound after resizing the guitar", async () => {
  await render();
  await act(async () =>
    screen!.root
      .findAll(
        (node) =>
          node.props.accessibilityLabel === "GuitarZoom" &&
          typeof node.props.onPress === "function"
      )[0]
      .props.onPress()
  );
  const queued: Array<() => void> = [];
  mockQueuedTouches = queued;
  await pluck(2);
  expect(queued).toHaveLength(1);
  await act(async () =>
    screen!.root.findByType(GuitarZoom).props.onChange(1.25)
  );
  mockQueuedTouches = null;
  jest.mocked(performanceAudio.guitarString).mockClear();
  await act(async () => queued.forEach((touch) => touch()));
  expect(performanceAudio.guitarString).not.toHaveBeenCalled();
  await pluck(2);
  expect(performanceAudio.guitarString).toHaveBeenCalledWith(
    "440:52:string2",
    2
  );
});

test("score attacks merge with pending touch plucks without reading the UI thread", async () => {
  await render();
  const plucks = screen!.root.findByType(Strings).props.plucks;
  let counts: number[] = [];
  const read = jest.fn(() => counts);
  const queued: Array<() => void> = [];
  Object.defineProperty(plucks, "value", {
    get: read,
    set: (next: number[]) => { counts = next; }
  });
  const note = saved.notes[0];
  mockQueuedUI = queued;
  try {
    await act(async () => {
      mockShowNotes([note, { ...note, string: 3 }, note]);
      mockShowNotes([note]);
    });
  } finally {
    mockQueuedUI = null;
  }
  expect(read).not.toHaveBeenCalled();
  // A touch reaches the UI before the queued playback updates.
  counts[1] = 1;
  const previous = counts;
  queued.forEach((apply) => apply());
  expect(previous[1]).toBe(1);
  expect(counts[1]).toBe(4);
  expect(counts[3]).toBe(1);
});

test("score attacks update frets without rebuilding the Play controls or string canvas", async () => {
  await render();
  const controls = () =>
    screen!.root.findAllByType(ReorderableChord)[0].props.onLayout;
  const before = controls();
  const plucks = screen!.root.findByType(Strings).props.plucks;
  const initial = plucks.value[1] ?? 0;
  const scenes = new Set([screen!.root.findByType(Strings).props]);
  for (const fret of [3, 5, 5, 0]) {
    await act(async () => mockShowNotes([{ ...saved.notes[0], fret }]));
    scenes.add(screen!.root.findByType(Strings).props);
    const overlay = screen!.root.findAllByProps({ testID: "play-tab-fret-1" });
    expect(overlay[0].props.children.props.children).toBe(fret);
    expect(controls()).toBe(before);
  }
  expect(plucks.value[1]).toBe(initial + 4);
  await act(async () => mockShowNotes([]));
  scenes.add(screen!.root.findByType(Strings).props);
  expect(scenes.size).toBe(1);
  expect(
    screen!.root.findAllByProps({ testID: "play-tab-fret-1" })
  ).toHaveLength(0);
});

test("fret overlays follow the zoomed string columns", async () => {
  usePreferences.setState({ playGuitarZoom: 1.35 });
  await render();
  await act(async () => {
    await transport().setTab(saved);
  });
  await act(async () => {
    await transport().play();
  });
  await act(async () => {
    await jest.advanceTimersByTimeAsync(30);
  });
  const frame = guitarLayout(dimensions.width, dimensions.height, 1.35);
  const overlay = screen!.root
    .findAllByType(View)
    .find((node) => node.props.testID === "play-tab-fret-1");
  expect(overlay).toBeDefined();
  expect(StyleSheet.flatten(overlay!.props.style).left).toBeCloseTo(
    guitarStringSpan(frame, 204).left +
      guitarStringSpan(frame, 204).width / 5 -
      16
  );
});

test("screen-string touches record timing, save, and reopen the same tab", async () => {
  await render();
  await panelAction("onRecord");
  await pluck(1);
  await act(async () => {
    await jest.advanceTimersByTimeAsync(750);
  });
  await pluck(4);
  await act(async () => transport().stopRecording());
  const recorded = transport().tab;
  expect(recorded.notes).toEqual([
    { string: 1, fret: 0, tick: 0, duration: 24 },
    { string: 4, fret: 1, tick: 24, duration: 24 }
  ]);
  expect(performanceAudio.guitarString).toHaveBeenCalledWith(
    "440:45:string1",
    1
  );
  expect(performanceAudio.guitarString).toHaveBeenCalledWith(
    "440:60:string4",
    4
  );
  expect((await panel()).props.dirty).toBe(true);
  await panelAction("onSave");
  const library = () => screen!.root.findByType(TablatureLibrary);
  await act(async () =>
    library().findByType(TextInput).props.onChangeText("My riff")
  );
  await act(async () =>
    library()
      .findAllByType(Action)
      .find((node) => node.props.label === "TabSave")!
      .props.onPress()
  );
  expect(saveTablature).toHaveBeenCalledWith({
    id: undefined,
    source: "editor",
    title: "My riff",
    tablature: recorded,
    practice: defaultTabPractice()
  });
  expect((await panel()).props.dirty).toBe(false);
  jest
    .mocked(getTablatureSong)
    .mockResolvedValue({ id: 7, title: "My riff", tablature: recorded });
  jest
    .mocked(listTablatureSongs)
    .mockResolvedValue([{ id: 7, title: "My riff" }]);
  await panelAction("onOpen");
  await act(async () => {
    await jest.advanceTimersByTimeAsync(150);
  });
  await act(async () =>
    library()
      .findAll(
        (node) =>
          node.props.accessibilityLabel === "My riff" &&
          typeof node.props.onPress === "function"
      )[0]
      .props.onPress()
  );
  expect(transport().tab).toEqual(recorded);
  expect((await panel()).props.title).toBe("My riff");
  expect(screen!.root.findAllByType(TablatureLibrary)).toHaveLength(0);
});

test("a pending song route shows loading and cancelling leaves the current score intact", async () => {
  let finish!: (value: Awaited<ReturnType<typeof getTablatureSong>>) => void;
  jest.mocked(getTablatureSong).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      })
  );
  mockParams = { tablatureSongId: 7, tablatureRequest: 1 };
  await render();
  expect(screen!.root.findAllByType(Strings)).toHaveLength(0);
  expect(screen!.root.findAllByType(TablaturePanel)).toHaveLength(0);
  expect(
    screen!.root.findAll((node) => node.props.children === "TabLoading").length
  ).toBeGreaterThan(0);
  await act(async () => {
    screen!.root.findByType(Action).props.onPress();
    screen!.update(<PlayGuitar />);
  });
  await act(async () =>
    finish({ id: 7, title: "Late riff", tablature: saved })
  );
  expect(transport().tab).toEqual(emptyTablature());
  expect(screen!.root.findAllByType(TablaturePanel)).toHaveLength(0);
  expect(mockParams.tablatureSongId).toBeUndefined();
});

test("opening tablature from a song lands directly in its editable score", async () => {
  jest.mocked(getTablatureSong).mockResolvedValueOnce({
    id: 7,
    title: "Saved riff",
    tablature: saved
  });
  mockParams = { tablatureSongId: 7, tablatureRequest: 1 };
  await render();
  const editor = screen!.root.findByType(TablaturePanel);
  expect(editor.props).toMatchObject({
    title: "Saved riff",
    visible: true,
    disabled: false,
    dirty: false,
    transport: { tab: saved }
  });
  expect(screen!.root.findAllByType(Strings)).toHaveLength(0);
  expect(mockParams.tablatureSongId).toBeUndefined();
});

test.each(["Cancel", "TabDiscard"])(
  "edits made during a song navigation read require confirmation (%s)",
  async (decision) => {
    let finish!: (value: Awaited<ReturnType<typeof getTablatureSong>>) => void;
    jest.mocked(getTablatureSong).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        })
    );
    await render();
    await panel();
    mockParams = { tablatureSongId: 7, tablatureRequest: 1 };
    await act(async () => screen!.update(<PlayGuitar />));
    const draft = normalizeTablature({
      ...emptyTablature(),
      notes: [{ string: 5, fret: 12, tick: 0 }]
    })!;
    await act(async () => {
      transport().setTab(draft);
    });
    await act(async () =>
      finish({ id: 7, title: "Saved riff", tablature: saved })
    );
    expect(transport().tab).toEqual(draft);
    expect((await panel()).props.dirty).toBe(true);
    expect(Alert.alert).toHaveBeenCalledWith(
      "TabUnsavedTitle",
      "TabDiscardMessage",
      expect.any(Array)
    );
    await act(async () =>
      jest
        .mocked(Alert.alert)
        .mock.calls.at(-1)![2]!
        .find((button) => button.text === decision)!.onPress!()
    );
    expect(transport().tab).toEqual(decision === "Cancel" ? draft : saved);
    expect((await panel()).props.dirty).toBe(decision === "Cancel");
  }
);

test("leaving Play cancels pending audio preparation and keeps the tab", async () => {
  await render();
  await act(async () => {
    transport().setTab(saved);
  });
  let release!: () => void;
  jest.mocked(warmGuitar).mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        release = resolve;
      })
  );
  let playing!: Promise<void>;
  await act(async () => {
    playing = transport().play();
  });
  expect(transport().status).toBe("preparing");
  mockFocused = false;
  await act(async () => screen!.update(<PlayGuitar />));
  await act(async () => {
    release();
    await playing;
  });
  expect(transport().status).toBe("idle");
  expect(transport().tab).toEqual(saved);
  expect(performanceAudio.guitarString).not.toHaveBeenCalled();
});

test("manual strings pause tab playback and retain their chosen chord frets", async () => {
  await render();
  await act(async () => {
    transport().setTab({
      ...emptyTablature(),
      notes: [{ string: 2, fret: 5, tick: 0 }]
    });
  });
  await act(async () => {
    await transport().play();
  });
  expect(performanceAudio.guitarString).toHaveBeenCalledWith(
    "440:55:string2",
    2
  );
  await pluck(2);
  expect(transport().status).toBe("idle");
  expect(performanceAudio.guitarString).toHaveBeenLastCalledWith(
    "440:52:string2",
    2
  );
  expect(transport().tab.notes).toEqual([
    { string: 2, fret: 5, tick: 0, duration: 24 }
  ]);
});

test.each([
  "blur",
  "return",
  "unmount",
  "record",
  "editor",
  "practice",
  "interruption"
])(
  "a queued string touch cannot sound after a newer %s transition",
  async (transition) => {
    await render();
    const queued: Array<() => void> = [];
    mockQueuedTouches = queued;
    await pluck(2);
    expect(queued).toHaveLength(1);
    if (transition === "blur" || transition === "return") {
      mockFocused = false;
      await act(async () => screen!.update(<PlayGuitar />));
      if (transition === "return") {
        mockFocused = true;
        await act(async () => screen!.update(<PlayGuitar />));
      }
    } else if (transition === "editor") {
      await panel();
    } else if (transition === "unmount") {
      await act(async () => screen!.unmount());
      screen = undefined;
    } else if (transition === "interruption") {
      const listener = jest
        .mocked(performanceAudio.listen)
        .mock.calls.at(-1)![0];
      await act(async () => listener({ state: "playbackInterrupted" }));
    } else if (transition === "record") {
      await panelAction("onRecord");
      expect(transport().status).toBe("recording");
    } else {
      await panelAction("onPractice");
      expect(screen!.root.findAllByType(TablaturePractice)).toHaveLength(1);
    }
    jest.mocked(performanceAudio.guitarString).mockClear();
    mockQueuedTouches = null;
    await act(async () => queued.forEach((touch) => touch()));
    expect(performanceAudio.guitarString).not.toHaveBeenCalled();
    if (transition === "record") expect(transport().tab.notes).toEqual([]);
    if (transition === "interruption") {
      await pluck(2);
      expect(performanceAudio.guitarString).toHaveBeenCalledTimes(1);
    }
  }
);

test("a pluck queued before a chord change sounds the fret actually touched", async () => {
  await render();
  const queued: Array<() => void> = [];
  mockQueuedTouches = queued;
  await pluck(3);
  expect(queued).toHaveLength(1);
  await act(async () =>
    screen!.root
      .findAll(
        (node) =>
          node.props.accessibilityLabel === "C" &&
          typeof node.props.onPress === "function"
      )[0]
      .props.onPress()
  );
  mockQueuedTouches = null;
  await act(async () => queued.forEach((touch) => touch()));
  expect(performanceAudio.dynamicGuitarString).toHaveBeenLastCalledWith(
    "440:57:string3",
    3,
    expect.any(Number),
    expect.any(Number)
  );
  await pluck(3);
  expect(performanceAudio.dynamicGuitarString).toHaveBeenLastCalledWith(
    "440:55:string3",
    3,
    expect.any(Number),
    expect.any(Number)
  );
});

test("a queued string touch survives ordinary recording clock renders", async () => {
  await render();
  await panelAction("onRecord");
  await pluck(1);
  const queued: Array<() => void> = [];
  mockQueuedTouches = queued;
  await pluck(2);
  await act(async () => jest.advanceTimersByTimeAsync(50));
  jest.mocked(performanceAudio.guitarString).mockClear();
  mockQueuedTouches = null;
  await act(async () => queued.forEach((touch) => touch()));
  expect(performanceAudio.guitarString).toHaveBeenCalledWith(
    "440:52:string2",
    2
  );
  expect(transport().tab.notes).toHaveLength(2);
});

test.each([false, true])(
  "queued strumming completes its own pause without interrupting a later Play (%s)",
  async (restart) => {
    await render();
    await act(async () => {
      transport().setTab(saved);
    });
    await act(async () => transport().play());
    const queued: Array<() => void> = [];
    mockQueuedTouches = queued;
    await pluck(1);
    await pluck(2);
    mockQueuedTouches = null;
    await act(async () => queued[0]());
    expect(transport().status).toBe("idle");
    if (restart) await act(async () => transport().play());
    jest.mocked(performanceAudio.guitarString).mockClear();
    await act(async () => queued[1]());
    if (restart) {
      expect(transport().status).toBe("playing");
      expect(performanceAudio.guitarString).not.toHaveBeenCalled();
    } else {
      expect(performanceAudio.guitarString).toHaveBeenCalledWith(
        "440:52:string2",
        2
      );
    }
  }
);

test("practice opens from Play, keeps the display awake and pauses when closed", async () => {
  await render();
  const plucks = screen!.root.findByType(Strings).props.plucks;
  await act(async () => {
    transport().setTab(saved);
  });
  await panelAction("onPractice");
  const practice = () => screen!.root.findByType(TablaturePractice);
  expect(practice().props.active).toBe(true);
  expect(MicrophoneStream.setKeepAwake).toHaveBeenLastCalledWith(
    true,
    "tablature-practice"
  );
  await act(async () => transport().play());
  expect(transport().status).toBe("playing");
  expect(performanceAudio.guitarString).toHaveBeenCalled();
  expect(plucks.value).toEqual([]);
  await act(async () => practice().props.onClose());
  expect(screen!.root.findAllByType(TablaturePractice)).toHaveLength(0);
  expect(transport().status).toBe("idle");
  expect(MicrophoneStream.setKeepAwake).toHaveBeenLastCalledWith(
    false,
    "tablature-practice"
  );
});

test("creating a new part supersedes a pending incoming song even when both drafts are empty", async () => {
  let finish!: (value: Awaited<ReturnType<typeof getTablatureSong>>) => void;
  jest.mocked(getTablatureSong).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      })
  );
  await render();
  await panel();
  mockParams = { tablatureSongId: 7, tablatureRequest: 1 };
  await act(async () => screen!.update(<PlayGuitar />));
  expect(getTablatureSong).toHaveBeenCalledTimes(1);
  await panelAction("onOpen");
  await act(async () =>
    screen!.root.findByType(TablatureLibrary).props.onNew()
  );
  await act(async () =>
    finish({ id: 7, title: "Late riff", tablature: saved })
  );
  expect(transport().tab).toEqual(emptyTablature());
  expect((await panel()).props.title).toBeUndefined();
  expect(mockParams.tablatureSongId).toBeUndefined();
});

test("an obsolete incoming read failure cannot replace the new session with an error", async () => {
  let fail!: (error: Error) => void;
  jest.mocked(getTablatureSong).mockImplementationOnce(
    () =>
      new Promise((_, reject) => {
        fail = reject;
      })
  );
  await render();
  await panel();
  mockParams = { tablatureSongId: 7, tablatureRequest: 1 };
  await act(async () => screen!.update(<PlayGuitar />));
  await panelAction("onOpen");
  await act(async () =>
    screen!.root.findByType(TablatureLibrary).props.onNew()
  );
  await act(async () => fail(new Error("SongMissing")));
  expect(Alert.alert).not.toHaveBeenCalled();
  expect(transport().tab).toEqual(emptyTablature());
  expect(mockParams.tablatureSongId).toBeUndefined();
});

test.each(["onOpen", "onSave"] as const)(
  "%s protects the active library dialog and typed text from an older incoming song",
  async (action) => {
    let finish!: (value: Awaited<ReturnType<typeof getTablatureSong>>) => void;
    jest.mocked(getTablatureSong).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        })
    );
    jest.mocked(readTablatureDraft).mockResolvedValue({
      version: 1,
      tab: saved,
      savedTab: saved,
      song: null,
      practice: defaultTabPractice()
    });
    await render();
    await panel();
    mockParams = { tablatureSongId: 7, tablatureRequest: 1 };
    await act(async () => screen!.update(<PlayGuitar />));
    await panelAction(action);
    await act(async () =>
      screen!.root
        .findByType(TablatureLibrary)
        .findByType(TextInput)
        .props.onChangeText("My current work")
    );
    await act(async () =>
      finish({ id: 7, title: "Late riff", tablature: saved })
    );
    expect(screen!.root.findAllByType(TablatureLibrary)).toHaveLength(1);
    expect(
      screen!.root.findByType(TablatureLibrary).findByType(TextInput).props
        .value
    ).toBe("My current work");
    expect((await panel()).props.title).toBeUndefined();
  }
);

test.each(["playing", "countingIn", "recording"])(
  "native audio interruption stops %s without an AppState transition or automatic restart",
  async (mode) => {
    await render();
    await act(async () => {
      transport().replaceTab(saved);
      if (mode === "countingIn")
        transport().setPractice({ ...defaultTabPractice(), countInBars: 1 });
    });
    await act(async () => {
      if (mode === "recording") transport().startRecording();
      else await transport().play();
    });
    if (mode === "recording") await pluck(0);
    expect(transport().status).toBe(mode);
    const current = transport().tab;
    const listener = jest.mocked(performanceAudio.listen).mock.calls.at(-1)![0];
    await act(async () => listener({ state: "processing" }));
    expect(transport().status).toBe(mode);
    await act(async () => listener({ state: "playbackInterrupted" }));
    expect(transport().status).toBe("idle");
    expect(transport().tab).toEqual(current);
    jest.mocked(performanceAudio.guitarString).mockClear();
    jest.mocked(performanceAudio.metronomeBeat).mockClear();
    await act(async () => {
      await jest.advanceTimersByTimeAsync(4000);
    });
    expect(transport().status).toBe("idle");
    expect(performanceAudio.guitarString).not.toHaveBeenCalled();
    expect(performanceAudio.metronomeBeat).not.toHaveBeenCalled();
  }
);

test("backgrounding cancels the shared count-in, releases the display and does not restart", async () => {
  const listeners: Array<(state: "active" | "background") => void> = [];
  jest
    .spyOn(AppState, "addEventListener")
    .mockImplementation((_event, listener) => {
      listeners.push(listener);
      return { remove: jest.fn() };
    });
  await render();
  await act(async () => {
    transport().setTab(saved);
    transport().setPractice({ ...defaultTabPractice(), countInBars: 1 });
  });
  await panelAction("onPractice");
  await act(async () => transport().play());
  expect(transport().status).toBe("countingIn");
  expect(performanceAudio.metronomeBeat).toHaveBeenCalled();
  jest.mocked(performanceAudio.stopGuitarString).mockClear();
  await act(async () => {
    listeners.forEach((listener) => listener("background"));
    expect(performanceAudio.stopGuitarString).toHaveBeenCalled();
  });
  expect(transport().status).toBe("idle");
  expect(screen!.root.findByType(TablaturePractice).props.active).toBe(false);
  expect(MicrophoneStream.setKeepAwake).toHaveBeenLastCalledWith(
    false,
    "tablature-practice"
  );
  jest.mocked(performanceAudio.metronomeBeat).mockClear();
  await act(async () => {
    await jest.advanceTimersByTimeAsync(10000);
    listeners.forEach((listener) => listener("active"));
  });
  expect(transport().status).toBe("idle");
  expect(performanceAudio.metronomeBeat).not.toHaveBeenCalled();
  expect(performanceAudio.guitarString).not.toHaveBeenCalled();
});

test("recording count-in permits fingering changes but preserves the old tab when cancelled", async () => {
  await render();
  await act(async () => {
    transport().replaceTab(saved);
    transport().setPractice({ ...defaultTabPractice(), countInBars: 1 });
  });
  await panelAction("onRecord");
  await act(async () =>
    jest
      .mocked(Alert.alert)
      .mock.calls.at(-1)![2]!
      .find((button) => button.text === "TabRecord")!.onPress!()
  );
  expect(transport().status).toBe("countingIn");
  await pluck(0);
  expect(transport().status).toBe("countingIn");
  expect(transport().tab).toEqual(saved);
  await act(async () =>
    screen!.root
      .findAll(
        (node) =>
          node.props.accessibilityLabel === "80 BPM, TabTempoShort" &&
          typeof node.props.onPress === "function"
      )[0]
      .props.onPress()
  );
  expect(
    screen!.root.findAll(
      (node) =>
        node.props.accessibilityLabel === "Metronome" &&
        typeof node.props.onPress === "function"
    )[0].props.disabled
  ).toBe(true);
  await act(async () => transport().stopRecording());
  expect(transport().status).toBe("idle");
  expect(transport().tab).toEqual(saved);
  expect(transport().canUndo).toBe(false);
});

test("practice settings save per song and changing songs never overwrites the previous settings", async () => {
  const first = {
    ...defaultTabPractice(),
    metronome: true,
    countInBars: 1 as const,
    trainer: {
      enabled: true,
      startBpm: 60,
      targetBpm: 90,
      stepBpm: 5,
      repeats: 2
    }
  };
  const second = {
    ...defaultTabPractice(),
    volume: 0.3,
    countInBars: 2 as const
  };
  usePreferences.setState({
    songs: {
      7: { ...defaultSongPreferences, tablature: saved, tabPractice: first },
      8: { ...defaultSongPreferences, tablature: saved, tabPractice: second }
    }
  });
  const libraryTab = normalizeTablature(saved)!;
  jest.mocked(getTablatureSong).mockResolvedValue({
    id: 7,
    title: "First riff",
    tablature: libraryTab,
    practice: first
  });
  mockParams = { tablatureSongId: 7, tablatureRequest: 1 };
  await render();
  expect(transport().tab).toBe(libraryTab);
  expect(transport().practice).toEqual(first);
  expect(transport().loop).toBe(true);
  const changed = { ...first, volume: 0.5 };
  await act(async () => transport().setPractice(changed));
  expect(usePreferences.getState().songs[7].tabPractice).toEqual(changed);
  expect((await panel()).props.dirty).toBe(false);
  await act(async () => {
    await jest.advanceTimersByTimeAsync(500);
  });
  expect(writeTablatureDraft).toHaveBeenLastCalledWith(
    expect.objectContaining({
      practice: changed,
      song: { id: 7, title: "First riff" }
    }),
    expect.any(Object)
  );
  await panelAction("onOpen");
  await act(async () =>
    screen!.root
      .findByType(TablatureLibrary)
      .props.onLoad({ id: 8, title: "Second riff" }, saved, second)
  );
  expect(transport().practice).toEqual(second);
  expect(transport().loop).toBe(false);
  expect(usePreferences.getState().songs[7].tabPractice).toEqual(changed);
  expect(usePreferences.getState().songs[8].tabPractice).toEqual(second);
  usePreferences.getState().removeSong(8);
  await act(async () => transport().setPractice({ ...second, volume: 0.2 }));
  expect(usePreferences.getState().songs[8]).toBeUndefined();
});

test("restoring a draft restores practice without creating a score edit", async () => {
  const snapshot = normalizeTablature(saved)!;
  const practice = {
    ...defaultTabPractice(),
    countInBars: 2 as const,
    metronome: true
  };
  jest.mocked(readTablatureDraft).mockResolvedValue({
    version: 1,
    tab: snapshot,
    savedTab: snapshot,
    song: null,
    practice
  });
  await render();
  expect(transport().practice).toEqual(practice);
  expect(transport().tab).toBe(snapshot);
  expect(transport().canUndo).toBe(false);
  expect((await panel()).props.dirty).toBe(false);
  await act(async () => {
    await jest.advanceTimersByTimeAsync(1000);
  });
  expect(writeTablatureDraft).not.toHaveBeenCalled();
});

test("draft hydration locks tab actions and restores unsaved rhythm with its library link", async () => {
  let finish!: (value: Awaited<ReturnType<typeof readTablatureDraft>>) => void;
  jest.mocked(readTablatureDraft).mockReturnValue(
    new Promise((resolve) => {
      finish = resolve;
    })
  );
  await render();
  const opener = screen!.root.findAll(
    (node) =>
      node.props.accessibilityLabel === "TabTitle" &&
      typeof node.props.onPress === "function"
  )[0];
  expect(opener.props.disabled).toBe(true);
  expect(screen!.root.findAllByType(TablaturePanel)).toHaveLength(0);
  expect(transport().status).toBe("idle");
  const tab = {
    ...emptyTablature(112, 6, 8),
    barCount: 2,
    notes: [{ string: 0, fret: 3, tick: 0, duration: 18 }],
    rests: [{ tick: 18, duration: 6 }]
  };
  await act(async () =>
    finish({
      version: 1,
      tab,
      savedTab: saved,
      song: { id: 7, title: "Recovered riff" },
      practice: defaultTabPractice()
    })
  );
  expect((await panel()).props.disabled).toBe(false);
  expect((await panel()).props.title).toBe("Recovered riff");
  expect((await panel()).props.dirty).toBe(true);
  expect(transport().tab).toEqual(tab);
  expect(transport().canUndo).toBe(false);
  await act(async () => {
    await jest.advanceTimersByTimeAsync(1000);
  });
  expect(writeTablatureDraft).not.toHaveBeenCalled();
});

test("an incoming library tab waits for the restored unsaved draft to be confirmed", async () => {
  const draft = {
    ...saved,
    tempo: 120
  };
  jest.mocked(readTablatureDraft).mockResolvedValue({
    version: 1,
    tab: draft,
    savedTab: saved,
    song: { id: 7, title: "Local edit" }
  });
  mockParams = { tablatureSongId: 7, tablatureRequest: 1 };
  await render();
  expect(getTablatureSong).not.toHaveBeenCalled();
  expect(transport().tab).toEqual(draft);
  expect(Alert.alert).toHaveBeenCalledWith(
    "TabUnsavedTitle",
    "TabDiscardMessage",
    expect.any(Array)
  );
  await act(async () =>
    jest
      .mocked(Alert.alert)
      .mock.calls.at(-1)![2]!
      .find((button) => button.text === "Cancel")!.onPress!()
  );
  expect(transport().tab).toEqual(draft);
  expect(mockParams.tablatureSongId).toBeUndefined();
});

test("replacing a recording keeps its chosen meter and can be undone in one action", async () => {
  await render();
  const previous = {
    ...emptyTablature(120, 6, 8),
    notes: [{ string: 1, fret: 8, tick: 0, duration: 24 }],
    rests: [{ tick: 24, duration: 12 }]
  };
  await act(async () => {
    transport().replaceTab(previous);
  });
  await panelAction("onRecord");
  await act(async () =>
    jest
      .mocked(Alert.alert)
      .mock.calls.at(-1)![2]!
      .find((button) => button.text === "TabRecord")!.onPress!()
  );
  await pluck(2);
  await act(async () => transport().stopRecording());
  expect(transport().tab).toMatchObject({
    tempo: 120,
    beatsPerBar: 6,
    beatUnit: 8,
    notes: [{ string: 2, fret: 2, tick: 0, duration: 24 }],
    rests: []
  });
  expect(transport().canUndo).toBe(true);
  await act(async () => transport().undo());
  expect(transport().tab).toEqual(previous);
  expect(transport().canUndo).toBe(false);
  expect(transport().canRedo).toBe(true);
});

test.each(["new", "record"])(
  "a stale %s confirmation cannot replace a subsequently loaded song",
  async (action) => {
    await render();
    await act(async () => {
      transport().setTab(saved);
    });
    if (action === "new") {
      await panelAction("onOpen");
      await act(async () =>
        screen!.root.findByType(TablatureLibrary).props.onNew()
      );
    } else await panelAction("onRecord");
    const stale = jest
      .mocked(Alert.alert)
      .mock.calls.at(-1)![2]!
      .find(
        (button) =>
          button.text === (action === "new" ? "TabDiscard" : "TabRecord")
      )!.onPress!;
    const replacement = {
      ...saved,
      notes: [{ string: 5, fret: 9, tick: 0, duration: 24 }]
    };
    await panelAction("onOpen");
    await act(async () =>
      screen!.root
        .findByType(TablatureLibrary)
        .props.onLoad({ id: 8, title: "Newer song" }, replacement)
    );
    await act(async () =>
      jest
        .mocked(Alert.alert)
        .mock.calls.at(-1)![2]!
        .find((button) => button.text === "TabDiscard")!.onPress!()
    );
    expect((await panel()).props.title).toBe("Newer song");
    await act(async () => stale());
    expect(transport().tab).toEqual(replacement);
    expect((await panel()).props.title).toBe("Newer song");
    expect(transport().status).toBe("idle");
  }
);

test("a navigation confirmation shown before New cannot revive its superseded request", async () => {
  await render();
  await panel();
  await act(async () => {
    transport().setTab(saved);
  });
  mockParams = { tablatureSongId: 7, tablatureRequest: 10 };
  await act(async () => screen!.update(<PlayGuitar />));
  const incoming = jest
    .mocked(Alert.alert)
    .mock.calls.at(-1)![2]!
    .find((button) => button.text === "TabDiscard")!.onPress!;
  expect(getTablatureSong).not.toHaveBeenCalled();
  await panelAction("onOpen");
  await act(async () =>
    screen!.root.findByType(TablatureLibrary).props.onNew()
  );
  await act(async () =>
    jest
      .mocked(Alert.alert)
      .mock.calls.at(-1)![2]!
      .find((button) => button.text === "TabDiscard")!.onPress!()
  );
  expect(transport().tab).toEqual(emptyTablature());
  await act(async () => incoming());
  expect(transport().tab).toEqual(emptyTablature());
  expect((await panel()).props.title).toBeUndefined();
  expect(getTablatureSong).not.toHaveBeenCalled();
});

test("a recording confirmation from before leaving Play cannot restart when returning", async () => {
  await render();
  await act(async () => {
    transport().setTab(saved);
  });
  await panelAction("onRecord");
  const start = jest
    .mocked(Alert.alert)
    .mock.calls.at(-1)![2]!
    .find((button) => button.text === "TabRecord")!.onPress!;
  mockFocused = false;
  await act(async () => screen!.update(<PlayGuitar />));
  mockFocused = true;
  await act(async () => screen!.update(<PlayGuitar />));
  await act(async () => start());
  expect(transport().status).toBe("idle");
  expect(transport().tab).toEqual(saved);
});

test("restoring a clean draft does not overwrite newer library practice until the user changes it", async () => {
  const restored = {
    ...defaultTabPractice(),
    volume: 0.3,
    countInBars: 1 as const
  };
  const libraryPractice = {
    ...defaultTabPractice(),
    volume: 0.8,
    countInBars: 2 as const
  };
  usePreferences.setState({
    songs: {
      7: {
        ...defaultSongPreferences,
        tablature: saved,
        tabPractice: libraryPractice
      }
    }
  });
  jest.mocked(readTablatureDraft).mockResolvedValue({
    version: 1,
    tab: saved,
    savedTab: saved,
    song: { id: 7, title: "Recovered song" },
    practice: restored
  });
  await render();
  expect(transport().practice).toEqual(restored);
  expect((await panel()).props.dirty).toBe(false);
  expect(usePreferences.getState().songs[7].tabPractice).toEqual(
    libraryPractice
  );
  const edited = { ...restored, volume: 0.4 };
  await act(async () => transport().setPractice(edited));
  expect(usePreferences.getState().songs[7].tabPractice).toEqual(edited);
});

test.each(["active", "return", "unmount", "retry"])(
  "a draft reset confirmation belongs to the original editor visit (%s)",
  async (transition) => {
    jest.mocked(readTablatureDraft).mockRejectedValueOnce(new Error("busy"));
    await render();
    const button = screen!.root
      .findAllByType(Action)
      .find((node) => node.props.label === "TabDraftStartNew")!;
    await act(async () => button.props.onPress());
    const reset = jest
      .mocked(Alert.alert)
      .mock.calls.at(-1)![2]!
      .find((entry) => entry.text === "TabDraftStartNew")!.onPress!;
    if (transition === "retry") {
      let resolve!: (value: null) => void;
      const reading = new Promise<null>((done) => {
        resolve = done;
      });
      jest.mocked(readTablatureDraft).mockReturnValueOnce(reading);
      const retry = screen!.root
        .findAllByType(Action)
        .find((node) => node.props.label === "TabDraftRetry")!;
      await act(async () => retry.props.onPress());
      await act(async () => reset());
      await act(async () => resolve(null));
      expect(writeTablatureDraft).not.toHaveBeenCalledWith(null);
      return;
    } else if (transition === "unmount") {
      await act(async () => screen!.unmount());
      screen = undefined;
    } else if (transition === "return") {
      mockFocused = false;
      await act(async () => screen!.update(<PlayGuitar />));
      mockFocused = true;
      await act(async () => screen!.update(<PlayGuitar />));
    }
    await act(async () => reset());
    if (transition === "active")
      expect(writeTablatureDraft).toHaveBeenCalledWith(null);
    else expect(writeTablatureDraft).not.toHaveBeenCalledWith(null);
  }
);

test("a draft reset confirmation cannot erase a working copy restored by a later retry", async () => {
  jest
    .mocked(readTablatureDraft)
    .mockRejectedValueOnce(new Error("read failure"));
  await render();
  const button = (label: string) =>
    screen!.root
      .findAllByType(Action)
      .find((node) => node.props.label === label)!;
  await act(async () => button("TabDraftStartNew").props.onPress());
  const reset = jest
    .mocked(Alert.alert)
    .mock.calls.at(-1)![2]!
    .find((entry) => entry.text === "TabDraftStartNew")!.onPress!;
  jest.mocked(readTablatureDraft).mockResolvedValueOnce({
    version: 1,
    tab: saved,
    savedTab: emptyTablature(),
    song: { id: 7, title: "Recovered after retry" },
    practice: defaultTabPractice()
  });
  await act(async () => button("TabDraftRetry").props.onPress());
  expect(transport().tab).toEqual(saved);
  jest.mocked(writeTablatureDraft).mockClear();
  await act(async () => reset());
  expect(writeTablatureDraft).not.toHaveBeenCalledWith(null);
  expect(transport().tab).toEqual(saved);
  expect((await panel()).props.title).toBe("Recovered after retry");
  expect((await panel()).props.dirty).toBe(true);
});

test("saving a snapshot while newer edits arrive preserves them and completes even after backgrounding", async () => {
  let finish!: (id: number) => void;
  jest.mocked(saveTablature).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      })
  );
  await render();
  await act(async () => {
    transport().setTab(saved);
  });
  await panelAction("onSave");
  const library = () => screen!.root.findByType(TablatureLibrary);
  await act(async () =>
    library().findByType(TextInput).props.onChangeText("Saved snapshot")
  );
  await act(async () =>
    library()
      .findAllByType(Action)
      .find((node) => node.props.label === "TabSave")!
      .props.onPress()
  );
  const newer = {
    ...saved,
    notes: [{ string: 5, fret: 12, tick: 0, duration: 12 }]
  };
  await act(async () => {
    transport().setTab(newer);
  });
  mockFocused = false;
  await act(async () => screen!.update(<PlayGuitar />));
  await act(async () => finish(7));
  expect(saveTablature).toHaveBeenCalledWith(
    expect.objectContaining({ tablature: saved, title: "Saved snapshot" })
  );
  expect(transport().tab).toEqual(newer);
  expect((await panel()).props.dirty).toBe(true);
  expect((await panel()).props.title).toBe("Saved snapshot");
  expect(screen!.root.findAllByType(TablatureLibrary)).toHaveLength(0);
});

test("an audio interruption restores the chord before the next pluck without playing it", async () => {
  await render();
  const warm = jest.mocked(warmGuitar);
  const attacks = jest.mocked(performanceAudio.dynamicGuitarString);
  const listener = jest.mocked(performanceAudio.listen).mock.calls.at(-1)![0];
  const strings = () => warm.mock.calls.map(([notes, , , index]) => [index, notes]);
  const initial = strings();
  expect(initial).toContainEqual([2, [52]]);
  warm.mockClear();
  await act(async () => listener({ state: "playbackInterrupted" }));
  expect(attacks).not.toHaveBeenCalled();
  const restored = strings();
  warm.mockClear();
  await pluck(2);
  expect(warm).not.toHaveBeenCalled();
  expect(restored).toEqual(initial);
  expect(attacks).toHaveBeenCalledTimes(1);
});

test("a cold string prepares asynchronously and coalesces repeated touches", async () => {
  let finish!: () => void;
  jest.mocked(warmGuitar).mockImplementation(
    (_notes, _a, _signal, string) =>
      new Promise<void>((resolve) => {
        if (string === 2) finish = resolve;
      })
  );
  await render();
  await act(async () =>
    usePreferences.setState({ guitarSensitivity: 0, guitarHaptics: false })
  );
  await pluck(2);
  await act(async () =>
    usePreferences.setState({ guitarSensitivity: 1, guitarHaptics: true })
  );
  await pluck(2);
  expect(performanceAudio.guitarString).not.toHaveBeenCalled();
  expect(
    jest.mocked(warmGuitar).mock.calls.filter((call) => call[3] === 2)
  ).toHaveLength(1);
  await act(async () => finish());
  expect(performanceAudio.guitarString).toHaveBeenCalledTimes(1);
  const attacks = jest.mocked(performanceAudio.dynamicGuitarString);
  const delayed = attacks.mock.lastCall;
  await pluck(2);
  expect(delayed?.[3]).toBeGreaterThan(0);
  expect(delayed).toEqual(attacks.mock.lastCall);
});

test("an old cold preparation cannot play or remove the new chord's pending pluck", async () => {
  const waiting: { signal: AbortSignal; finish: () => void }[] = [];
  jest.mocked(warmGuitar).mockImplementation(
    (_notes, _a, signal, string) =>
      new Promise<void>((finish) => {
        if (string === 3) waiting.push({ signal, finish });
      })
  );
  await render();
  await pluck(3);
  await act(async () =>
    screen!.root
      .findAll(
        (node) =>
          node.props.accessibilityLabel === "C" &&
          typeof node.props.onPress === "function"
      )[0]
      .props.onPress()
  );
  await pluck(3);
  expect(waiting).toHaveLength(2);
  expect(waiting[0].signal.aborted).toBe(true);
  expect(waiting[1].signal.aborted).toBe(false);
  await act(async () => waiting[0].finish());
  expect(performanceAudio.guitarString).not.toHaveBeenCalled();
  await act(async () => waiting[1].finish());
  expect(performanceAudio.guitarString).toHaveBeenLastCalledWith(
    "440:55:string3",
    3
  );
});

test("one failed string preparation does not leave the other strings cold", async () => {
  jest
    .mocked(warmGuitar)
    .mockRejectedValueOnce(new Error("Sampler refused a voice"));
  await render();
  expect(jest.mocked(warmGuitar).mock.calls.map((call) => call[3])).toContain(
    5
  );
  jest.mocked(warmGuitar).mockClear();
  await pluck(5);
  expect(warmGuitar).not.toHaveBeenCalled();
  expect(performanceAudio.dynamicGuitarString).toHaveBeenCalledWith(
    expect.stringContaining(":string5"),
    5,
    expect.any(Number),
    expect.any(Number)
  );
});

test("changing chords keeps unchanged strings ready while new notes prepare", async () => {
  await render();
  jest.mocked(warmGuitar).mockClear();
  jest.mocked(warmGuitar).mockImplementation(() => new Promise(() => {}));
  await act(async () =>
    screen!.root
      .findAll(
        (node) =>
          node.props.accessibilityLabel === "C" &&
          typeof node.props.onPress === "function"
      )[0]
      .props.onPress()
  );
  await pluck(2);
  expect(performanceAudio.guitarString).toHaveBeenCalledTimes(1);
  expect(performanceAudio.guitarString).toHaveBeenCalledWith(
    "440:52:string2",
    2
  );
  expect(jest.mocked(warmGuitar).mock.calls.some((call) => call[3] === 2)).toBe(
    false
  );
});

test.each(["blur", "background", "record", "editor", "unmount"] as const)(
  "a cold string cannot sound after %s supersedes its touch",
  async (transition) => {
    const listeners: ((state: "background") => void)[] = [];
    if (transition === "background")
      jest
        .spyOn(AppState, "addEventListener")
        .mockImplementation((_event, listener) => {
          listeners.push(listener);
          return { remove: jest.fn() };
        });
    let finish!: () => void;
    jest.mocked(warmGuitar).mockImplementation(
      (_notes, _a, _signal, string) =>
        new Promise<void>((resolve) => {
          if (string === 2) finish = resolve;
        })
    );
    await render();
    await pluck(2);
    await act(async () => {
      if (transition === "blur") {
        mockFocused = false;
        screen!.update(<PlayGuitar />);
      } else if (transition === "background") {
        listeners.forEach((listener) => listener("background"));
        finish();
        await Promise.resolve();
      } else if (transition === "record") {
        transport().startRecording();
      } else if (transition === "editor") {
        screen!.root
          .findAll(
            (node) =>
              node.props.accessibilityLabel === "TabTitle" &&
              typeof node.props.onPress === "function"
          )[0]
          .props.onPress();
      } else {
        screen!.unmount();
        screen = undefined;
      }
    });
    if (transition !== "background") await act(async () => finish());
    expect(performanceAudio.guitarString).not.toHaveBeenCalled();
  }
);

test("portrait guitar unlocks rotation for tabs and relocks after closing", async () => {
  const setPortrait = jest.fn();
  const previous = NativeModules.ScreenOrientation;
  NativeModules.ScreenOrientation = { setPortrait };
  jest
    .mocked(require("react-native").useWindowDimensions)
    .mockReturnValue({ width: 390, height: 844, scale: 1, fontScale: 1 });
  try {
    await render();
    expect(setPortrait).toHaveBeenLastCalledWith(true);
    const editor = await panel();
    expect(editor.props.standalone).toBe(true);
    expect(setPortrait).toHaveBeenLastCalledWith(false);
    await act(async () => editor.props.onClose());
    expect(setPortrait).toHaveBeenLastCalledWith(true);
    mockFocused = false;
    await act(async () => screen!.update(<PlayGuitar />));
    expect(setPortrait).toHaveBeenLastCalledWith(false);
  } finally {
    NativeModules.ScreenOrientation = previous;
  }
});

test("the string gesture yields touches over the chord dock", async () => {
  await render();
  await act(async () =>
    mockDown({ changedTouches: [{ id: 1, x: 85, y: 35 }] }, manager)
  );
  expect(manager.fail).toHaveBeenCalledTimes(1);
  expect(manager.activate).not.toHaveBeenCalled();
});

test("dragging a chord changes the visible order while preserving the selected chord", async () => {
  await render();
  const button = (label: string) =>
    screen!.root.findAll(
      (node) =>
        node.props.accessibilityLabel === label &&
        typeof node.props.onPress === "function"
    )[0];
  await act(async () => button("G").props.onPress());
  const chips = screen!.root.findAllByType(ReorderableChord);
  await act(async () =>
    chips.forEach((chip, index) =>
      chip.props.onLayout({
        nativeEvent: { layout: { x: index * 70, width: 64, height: 44, y: 0 } }
      })
    )
  );
  await act(async () => chips[0].props.onStart(0));
  await act(async () => chips[0].props.onDrop(210));
  await act(async () => chips[0].props.onFinish());
  const ordered = screen!.root
    .findAllByType(ReorderableChord)
    .map(
      (chip) =>
        chip.findAll(
          (node) => typeof node.props.accessibilityHint === "string"
        )[0].props.accessibilityLabel
    );
  expect(ordered).toEqual(["C", "G", "Em", "Am"]);
  expect(button("G").props.accessibilityState.selected).toBe(true);
  await act(async () => button("Delete Am").props.onPress());
  expect(button("G").props.accessibilityState.selected).toBe(true);
  const remaining = screen!.root.findAllByType(ReorderableChord);
  await act(async () => remaining[0].props.onStart(0));
  await act(async () => remaining[0].props.onDrop(1000));
  await act(async () => remaining[0].props.onFinish());
  const afterDeletion = screen!.root
    .findAllByType(ReorderableChord)
    .map(
      (chip) =>
        chip.findAll(
          (node) => typeof node.props.accessibilityHint === "string"
        )[0].props.accessibilityLabel
    );
  expect(afterDeletion).toEqual(["G", "Em", "C"]);
  expect(button("G").props.accessibilityState.selected).toBe(true);
});

test("overflowing chords keep the add button and account for edge scrolling on drop", async () => {
  jest.useFakeTimers();
  await render();
  const button = (label: string) =>
    screen!.root.findAll(
      (node) =>
        node.props.accessibilityLabel === label &&
        typeof node.props.onPress === "function"
    )[0];
  const layoutRail = (width: number) =>
    screen!.root
      .findAllByType(View)
      .find((view) => view.props.testID === "play-chord-rail")!
      .props.onLayout({ nativeEvent: { layout: { width } } });
  await act(async () => {
    layoutRail(324);
    screen!.root.findAllByType(ReorderableChord).forEach((card, index) =>
      card.props.onLayout({
        nativeEvent: {
          layout: {
            x: index ? 85 + (index - 1) * 61 : 0,
            y: 0,
            width: index ? 56 : 80,
            height: 44
          }
        }
      })
    );
  });
  expect(button("PlayCollapseChords")).toBeUndefined();
  await act(async () => layoutRail(310));
  const actionsDirection = () =>
    StyleSheet.flatten(
      screen!.root
        .findAllByType(View)
        .find((view) => view.props.testID === "play-chord-actions")!.props.style
    ).flexDirection;
  expect(actionsDirection()).toBeUndefined();
  await act(async () => button("PlayCollapseChords").props.onPress());
  expect(actionsDirection()).toBe("row-reverse");
  expect(
    screen!.root.findAllByProps({ testID: "play-chord-strip" })
  ).not.toHaveLength(0);
  expect(button("AddChord")).toBeDefined();
  const strip = screen!.root.findAllByProps({ testID: "play-chord-strip" })[0];
  const [first] = screen!.root.findAllByType(ReorderableChord);
  const interval = jest.spyOn(global, "setInterval");
  await act(async () => {
    strip.props.onLayout({ nativeEvent: { layout: { width: 100 } } });
    strip.props.onContentSizeChange(300);
    first.props.onStart(0);
  });
  mockCheckDragEdge();
  await act(async () => jest.advanceTimersByTime(256));
  expect(interval).not.toHaveBeenCalled();
  first.props.dragX.value = 60;
  mockCheckDragEdge();
  mockCheckDragEdge();
  expect(interval).toHaveBeenCalledTimes(1);
  interval.mockRestore();
  await act(async () => jest.advanceTimersByTime(256));
  expect(first.props.scrollDelta.value).toBe(64);
  first.props.dragX.value = 0;
  mockCheckDragEdge();
  await act(async () => jest.advanceTimersByTime(64));
  expect(first.props.scrollDelta.value).toBe(64);
  first.props.dragX.value = -40;
  mockCheckDragEdge();
  await act(async () => jest.advanceTimersByTime(32));
  expect(first.props.scrollDelta.value).toBe(56);
  first.props.dragX.value = 60;
  mockCheckDragEdge();
  await act(async () => jest.advanceTimersByTime(32));
  expect(first.props.scrollDelta.value).toBe(64);
  await act(async () => {
    first.props.onDrop(60);
    first.props.onFinish();
  });
  const order = screen!.root
    .findAllByType(ReorderableChord)
    .map(
      (chip) =>
        chip.findAll(
          (node) => typeof node.props.accessibilityHint === "string"
        )[0].props.accessibilityLabel
    );
  expect(order).toEqual(["C", "G", "Am", "Em"]);
  await act(async () => jest.advanceTimersByTime(256));
  expect(first.props.scrollDelta.value).toBe(0);
  await act(async () => button("PlayExpandChords").props.onPress());
  expect(
    screen!.root.findAllByProps({ testID: "play-chord-strip" })
  ).toHaveLength(0);
  expect(button("AddChord")).toBeDefined();

  await act(async () => button("Em").props.onPress());
  const last = () => screen!.root.findAllByType(ReorderableChord)[3];
  const layoutLast = (x: number, y: number) =>
    last().props.onLayout({
      nativeEvent: { layout: { x, y, width: 56, height: 44 } }
    });
  await act(async () => layoutLast(0, 49));
  await act(async () => button("PlayCollapseChords").props.onPress());
  const collapsedStrip = screen!.root
    .findAllByType(ScrollView)
    .find((node) => node.props.testID === "play-chord-strip")!;
  const scrollTo = jest.mocked(
    collapsedStrip.instance.scrollTo as ScrollView["scrollTo"]
  );
  scrollTo.mockClear();
  await act(async () => {
    collapsedStrip.props.onContentSizeChange(300);
    collapsedStrip.props.onLayout({ nativeEvent: { layout: { width: 100 } } });
  });
  expect(scrollTo).not.toHaveBeenCalled();
  await act(async () => layoutLast(244, 0));
  expect(scrollTo).toHaveBeenCalledWith({
    x: 200,
    animated: false
  });
  await act(async () => collapsedStrip.props.onContentSizeChange(310));
  expect(scrollTo).toHaveBeenCalledTimes(1);
});

test("five measured chords fit when there is space and selection never adds width", async () => {
  await render();
  const button = (label: string) =>
    screen!.root.findAll(
      (node) =>
        node.props.accessibilityLabel === label &&
        typeof node.props.onPress === "function"
    )[0];
  const press = (label: string) =>
    act(async () => button(label).props.onPress());
  await press("AddChord");
  const dropdown = screen!.root.findByProps({ testID: "chord-dropdown-list" });
  await act(async () =>
    dropdown
      .findAll(
        (node) =>
          node.props.accessibilityLabel === "Cm" &&
          typeof node.props.onPress === "function"
      )[0]
      .props.onPress()
  );
  const rail = screen!.root
    .findAllByType(View)
    .find((view) => view.props.testID === "play-chord-rail")!;
  const widths = [56, 56, 56, 60, 62];
  const layoutRail = (width: number) =>
    act(async () =>
      rail.props.onLayout({ nativeEvent: { layout: { width } } })
    );
  await layoutRail(359);
  await act(async () => {
    screen!.root.findAllByType(ReorderableChord).forEach((card, index) =>
      card.props.onLayout({
        nativeEvent: {
          layout: {
            x: widths.slice(0, index).reduce((x, item) => x + item + 5, 0),
            y: 0,
            width: widths[index],
            height: 44
          }
        }
      })
    );
  });
  for (const chord of ["Am", "C", "G", "Em", "Cm"]) {
    await press(chord);
    expect(button("PlayCollapseChords")).toBeUndefined();
    expect(button("SplitChordMeasure")).toBeUndefined();
  }
  await layoutRail(358);
  expect(button("PlayCollapseChords")).toBeDefined();
});

test("the outer plus sets or clears the scale and fits existing chords", async () => {
  await render();
  const button = (label: string) =>
    screen!.root.findAll(
      (node) =>
        node.props.accessibilityLabel === label &&
        typeof node.props.onPress === "function"
    )[0];
  const press = async (label: string) =>
    act(async () => button(label).props.onPress());
  await press("AddChord");
  expect(button("F")).toBeDefined();
  expect(button("PlayClearScale")).toBeUndefined();
  await press("PlayChooseScale");
  expect(button("PlayNoScale")).toBeUndefined();
  await press("PlayScaleMajor");
  expect(
    screen!.root.findAllByProps({ testID: "scale-dropdown-list" })
  ).toHaveLength(0);
  expect(button("F")).toBeUndefined();
  expect(button("Delete A")).toBeDefined();
  expect(button("Delete Am")).toBeUndefined();
  await press("PlayClearScale");
  expect(button("F")).toBeDefined();
  expect(button("PlayClearScale")).toBeUndefined();
  expect(button("Delete A")).toBeDefined();
});

test("opening fingerings reuses the active chord options and keeps the chosen shape", async () => {
  await render();
  const button = (label: string) => screen!.root.findAll(
    node => node.props.accessibilityLabel === label && typeof node.props.onPress === "function"
  )[0];
  await act(async () => button("PlayNextShape").props.onPress());
  const selected = screen!.root.findByType(Diagram).props.frets;
  const options = jest.spyOn(require("../src/screens/song/chords"), "chordShapeOptions");
  await act(async () => button("Fingering").props.onPress());
  expect(options).not.toHaveBeenCalled();
  const choice = screen!.root.findAll(node =>
    node.props.accessibilityLabel?.startsWith("Fingering ") &&
    node.props.accessibilityState?.selected && typeof node.props.onPress === "function"
  )[0];
  expect(choice.props.accessibilityLabel).toContain(selected.map((fret: number | null) => fret ?? "×").join(", "));
  await act(async () => choice.props.onPress());
  expect(screen!.root.findByType(Diagram).props.frets).toEqual(selected);
});

test.each([319, 320, 321, 390, 844])("mute marks clear the side controls at width %i", async width => {
  const height = width > 800 ? 390 : 844;
  usePreferences.setState({ playGuitarZoom: 1.5 });
  await render({ width, height });
  const mark = screen!.root.findByProps({ testID: "play-muted-string-0" });
  const style = StyleSheet.flatten(mark.props.style);
  const frame = guitarLayout(width, height, screen!.root.findByType(Strings).props.zoom);
  const span = guitarStringSpan(frame, style.top + style.height / 2);
  expect(style.left + style.width / 2).toBeCloseTo(span.left);
  const sideTop = 8 + 168 + 12;
  expect(style.left >= 54 || style.top + style.height <= sideTop).toBe(true);
});

test("only strings omitted by the selected fingering show a mute mark", async () => {
  await render();
  for (const label of ["Am", "G", "C", "PlayNextShape", "Em"]) {
    if (label !== "Am") await act(async () => screen!.root.findAll(node =>
      node.props.accessibilityLabel === label && typeof node.props.onPress === "function"
    )[0].props.onPress());
    const frets = screen!.root.findByType(Diagram).props.frets;
    frets.forEach((fret: number | null, index: number) => {
      const marks = screen!.root.findAllByProps({ testID: `play-muted-string-${index}` });
      expect(marks.length > 0).toBe(fret === null);
    });
  }
});

test("the arrows change the fingering of the selected chord", async () => {
  await render();
  const button = (label: string) =>
    screen!.root.findAll(
      (node) =>
        node.props.accessibilityLabel === label &&
        typeof node.props.onPress === "function"
    )[0];
  const frets = () => screen!.root.findByType(Diagram).props.frets;
  const artwork = () => screen!.root.findByType(ImageBackground).props;
  const originalArtwork = artwork();
  const original = frets();
  await act(async () => button("PlayNextShape").props.onPress());
  expect(frets()).not.toEqual(original);
  expect(artwork()).toBe(originalArtwork);
  expect(button("Am").props.accessibilityState.selected).toBe(true);
  await act(async () => button("PlayPreviousShape").props.onPress());
  expect(frets()).toEqual(original);
});

const swipeTempo = async (translationX: number, success = true) => {
  const wheel = screen!.root
    .findAllByType(GestureDetector)
    .find((node) => node.props.children.props.testID === "play-tempo-wheel")!;
  const { onStart, onUpdate, onEnd, onFinalize } = wheel.props.gesture.handlers;
  await act(async () => {
    onStart();
    onUpdate({ translationX });
    onEnd({ translationX }, success);
    onFinalize();
  });
};

test("a value-wheel gesture uses the latest bounds and callback after a parent update", async () => {
  const { ValueWheel } = require("../src/components/value-wheel");
  const original = jest.fn();
  const updated = jest.fn();
  const wheel = (
    max: number,
    onChange: (value: number) => void,
    disabled = false
  ) => (
    <ValueWheel
      value={80}
      label="Tempo"
      min={40}
      max={max}
      onChange={onChange}
      disabled={disabled}
    />
  );
  await act(async () => {
    screen = Renderer.create(wheel(200, original));
  });
  const gesture = () => screen!.root.findByType(GestureDetector).props.gesture;
  const active = gesture();
  await act(async () => active.handlers.onStart());
  await act(async () => screen!.update(wheel(83, updated)));
  expect(gesture()).toBe(active);
  await act(async () => active.handlers.onEnd({ translationX: -25 }, true));
  expect(original).not.toHaveBeenCalled();
  expect(updated).toHaveBeenCalledWith(83);
  await act(async () => screen!.update(wheel(82, updated, true)));
  await act(async () => active.handlers.onEnd({ translationX: -25 }, true));
  expect(updated).toHaveBeenCalledTimes(1);
  await act(async () => screen!.update(wheel(82, updated)));
  await act(async () => {
    active.handlers.onUpdate({ translationX: -25 });
    active.handlers.onEnd({ translationX: -25 }, true);
  });
  expect(updated).toHaveBeenCalledTimes(1);
  const replacement = gesture();
  await act(async () => {
    replacement.handlers.onStart();
    replacement.handlers.onEnd({ translationX: -25 }, true);
  });
  expect(updated).toHaveBeenLastCalledWith(82);
});

test("an external tempo change cancels an in-progress wheel preview", async () => {
  const { ValueWheel } = require("../src/components/value-wheel");
  const change = jest.fn();
  const wheel = (value: number) => (
    <ValueWheel
      value={value}
      label="Tempo"
      min={40}
      max={200}
      onChange={change}
    />
  );
  await act(async () => {
    screen = Renderer.create(wheel(80));
  });
  const active = screen!.root.findByType(GestureDetector).props.gesture;
  const value = () =>
    screen!.root.findAllByProps({ accessibilityRole: "adjustable" })[0].props
      .accessibilityValue.now;
  await act(async () => {
    active.handlers.onStart();
    active.handlers.onUpdate({ translationX: -25 });
  });
  expect(value()).toBe(85);
  await act(async () => screen!.update(wheel(110)));
  expect(value()).toBe(110);
  await act(async () => {
    active.handlers.onUpdate({ translationX: -30 });
    active.handlers.onEnd({ translationX: -30 }, true);
    active.handlers.onFinalize();
  });
  expect(change).not.toHaveBeenCalled();
  expect(value()).toBe(110);
});

test("a vertical swipe on the tempo wheel neither opens the picker nor changes tempo", async () => {
  const { ValueWheel } = require("../src/components/value-wheel");
  const open = jest.fn();
  const change = jest.fn();
  await act(async () => {
    screen = Renderer.create(
      <ValueWheel
        value={80}
        label="Tempo"
        min={40}
        max={200}
        onPress={open}
        onChange={change}
      />
    );
  });
  const wheel = screen!.root.findAllByProps({
    accessibilityRole: "adjustable"
  })[0];
  await act(async () => {
    wheel.props.onPressIn({ nativeEvent: { pageX: 50, pageY: 50 } });
    wheel.props.onTouchMove?.({ nativeEvent: { pageX: 50, pageY: 75 } });
    wheel.props.onPress();
  });
  expect(open).not.toHaveBeenCalled();
  const gesture = screen!.root.findByType(GestureDetector).props.gesture;
  const diagonal = { translationX: -7, translationY: 10 };
  await act(async () => {
    gesture.handlers.onStart();
    gesture.handlers.onUpdate(diagonal);
  });
  expect(wheel.props.accessibilityValue.now).toBe(80);
  await act(async () => {
    gesture.handlers.onEnd(diagonal, true);
    gesture.handlers.onFinalize();
  });
  expect(change).not.toHaveBeenCalled();
  await act(async () => {
    wheel.props.onPressIn({ nativeEvent: { pageX: 50, pageY: 50 } });
    wheel.props.onPress();
  });
  expect(open).toHaveBeenCalledTimes(1);
});

test("value-wheel drags reuse the static artwork while the displayed value changes", async () => {
  const { ValueWheel } = require("../src/components/value-wheel");
  const { SvgXml } = require("react-native-svg");
  const change = jest.fn();
  jest.mocked(require("react-native").useWindowDimensions).mockReturnValue({
    width: 320,
    height: 650,
    scale: 2.25,
    fontScale: 2
  });
  await act(async () => {
    screen = Renderer.create(
      <ValueWheel
        value={80}
        label="Tempo"
        min={40}
        max={200}
        onChange={change}
      />
    );
  });
  const artwork = () => screen!.root.findByType(SvgXml).props;
  const previous = artwork();
  const wheel = screen!.root.findAllByProps({ accessibilityRole: "adjustable" })[0];
  const sizeLabels = () =>
    screen!.root
      .findAllByType(Text)
      .map(({ props }) => StyleSheet.flatten(props.style).fontSize);
  await act(async () =>
    wheel.props.onLayout({ nativeEvent: { layout: { width: 135 } } })
  );
  const roomySizes = sizeLabels();
  await act(async () =>
    wheel.props.onLayout({ nativeEvent: { layout: { width: 79 } } })
  );
  expect(sizeLabels().every((size, index) => size < roomySizes[index])).toBe(true);
  expect(artwork()).toBe(previous);
  const gesture = screen!.root.findByType(GestureDetector).props.gesture;
  await act(async () => {
    gesture.handlers.onStart();
    gesture.handlers.onUpdate({ translationX: -25 });
  });
  expect(
    screen!.root.findAllByProps({ accessibilityRole: "adjustable" })[0].props
      .accessibilityValue.now
  ).toBe(85);
  expect(artwork() === previous).toBe(true);
  await act(async () => {
    for (let offset = 300; offset <= 350; offset++)
      gesture.handlers.onUpdate({ translationX: -offset });
  });
  const labels = screen!.root.findAllByType(Text);
  expect(labels.map(({ props }) => props.children)).toEqual([
    "199",
    "200",
    "MAX"
  ]);
  for (const { props } of labels) {
    expect(props).toMatchObject({
      numberOfLines: 1,
      adjustsFontSizeToFit: true,
      allowFontScaling: false
    });
  }
  expect(change).not.toHaveBeenCalled();
  await act(async () => {
    gesture.handlers.onEnd({ translationX: -350 }, true);
    gesture.handlers.onFinalize();
  });
  expect(change.mock.calls).toEqual([[200]]);
});

test("the Play transport adjusts tempo and always loops after the last measure", async () => {
  await render();
  const button = (label: string) =>
    screen!.root.findAll(
      (node) =>
        node.props.accessibilityLabel === label &&
        typeof node.props.onPress === "function"
    )[0];
  await swipeTempo(-25);
  expect(button("85 BPM, TabTempoShort")).toBeDefined();
  await swipeTempo(-25, false);
  expect(button("85 BPM, TabTempoShort")).toBeDefined();
  await swipeTempo(25);
  expect(button("80 BPM, TabTempoShort")).toBeDefined();
  expect(button("TabLoop")).toBeUndefined();
  await act(async () => button("AutoChords").props.onPress());
  await act(async () => jest.advanceTimersByTime(12030));
  expect(button("Am").props.accessibilityState.selected).toBe(true);
  expect(button("Pause")).toBeDefined();
});

test.each(["delayed commit", "translation update"])(
  "the guitar recording deadline stays anchored to the first tap after a %s",
  async (scenario) => {
    await render();
    const button = (label: string) => screen!.root.findAll(node =>
      node.props.accessibilityLabel === label && typeof node.props.onPress === "function"
    )[0];
    await act(async () => button("PlayRecord").props.onPress());
    await act(async () => {
      button("PlayRecordAudio").props.onPress();
      if (scenario === "delayed commit") jest.advanceTimersByTime(250);
    });
    await pluck(2);
    if (scenario === "translation update") {
      await act(async () => jest.advanceTimersByTimeAsync(250));
      jest.spyOn(require("react-i18next"), "useTranslation")
        .mockReturnValue({ t: (key: string) => key });
      await act(async () => screen!.update(<PlayGuitar />));
    }
    await act(async () => jest.advanceTimersByTimeAsync(119749));
    expect(saveGuitarTake).not.toHaveBeenCalled();
    await act(async () => jest.advanceTimersByTimeAsync(1));
    expect(saveGuitarTake).toHaveBeenCalledTimes(1);
    await act(async () => jest.advanceTimersByTimeAsync(250));
    expect(saveGuitarTake).toHaveBeenCalledTimes(1);
  }
);

test.each(["unmount", "blur", "interruption", "stop", "timeout"])(
  "a guitar take saves exactly once when leaving Play (%s)",
  async (exit) => {
    performanceAudio.preparedFingeringSupported = true;
    await render();
    const press = (label: string) => act(async () => {
      screen!.root.findAll((node) =>
        node.props.accessibilityLabel === label && typeof node.props.onPress === "function"
      )[0].props.onPress();
    });
    await press("PlayRecord");
    await press("PlayRecordAudio");
    await act(async () => {
      mockDown(stringEvent(0.5), manager);
      mockUp(stringEvent(5.35), manager);
    });
    const recorded: jest.Mocked<GuitarTake> = jest.mocked(GuitarTake).mock.results[0].value;
    expect(recorded.pluck).toHaveBeenCalledTimes(1);
    expect(recorded.render).not.toHaveBeenCalled();
    let finish!: () => void;
    const pending = new Promise<string>((resolve) => { finish = () => resolve("wav"); });
    recorded.render.mockReturnValueOnce(pending);
    if (exit === "blur") {
      mockFocused = false;
      await act(async () => screen!.update(<PlayGuitar />));
    } else if (exit === "interruption") {
      const listener = jest.mocked(performanceAudio.listen).mock.calls.at(-1)![0];
      await act(async () => listener({ state: "playbackInterrupted" }));
    } else if (exit === "stop") {
      await press("StopRecording");
    } else if (exit === "timeout") {
      await act(async () => jest.advanceTimersByTimeAsync(120_000));
    }
    if (exit !== "unmount") expect(recorded.render).toHaveBeenCalledTimes(1);
    await act(async () => screen!.unmount());
    screen = undefined;
    expect(recorded.render).toHaveBeenCalledTimes(1);
    expect(saveGuitarTake).not.toHaveBeenCalled();
    await act(async () => finish());
    expect(saveGuitarTake).toHaveBeenCalledTimes(1);
    expect(saveGuitarTake).toHaveBeenCalledWith(70, "wav");
  }
);

test.each(["stop", "save failure", "browse", "browse failure"])(
  "a delayed %s cannot reopen recordings and only a lost take warrants an alert on return",
  async (action) => {
    await render();
    const press = (label: string) => act(async () => {
      screen!.root.findAll((node) =>
        (node.props.accessibilityLabel === label || node.props.label === label) &&
        typeof node.props.onPress === "function"
      )[0].props.onPress();
    });
    let finish!: () => void;
    jest.mocked(playRecordingsSong).mockReturnValueOnce(
      new Promise<number>((resolve, reject) => {
        finish = () => action === "browse failure" ? reject(new Error("read failed")) : resolve(70);
      })
    );
    await press("PlayRecord");
    const recording = action === "stop" || action === "save failure";
    if (action === "save failure")
      jest.mocked(saveGuitarTake).mockRejectedValueOnce(new Error("disk full"));
    if (recording) {
      await press("PlayRecordAudio");
      await pluck(2);
      await press("StopRecording");
    } else {
      await press("MyRecordings");
    }
    expect(playRecordingsSong).toHaveBeenCalledTimes(1);
    mockFocused = false;
    await act(async () => screen!.update(<PlayGuitar />));
    mockFocused = true;
    await act(async () => screen!.update(<PlayGuitar />));
    await act(async () => finish());
    expect(saveGuitarTake).toHaveBeenCalledTimes(recording ? 1 : 0);
    expect(screen!.root.findAllByType(SongRecorder).some(node => node.props.open)).toBe(false);
    if (action === "save failure")
      expect(Alert.alert).toHaveBeenCalledWith("RecordingError");
    else expect(Alert.alert).not.toHaveBeenCalledWith("RecordingError");
    await press("PlayRecord");
    await press("MyRecordings");
    expect(screen!.root.findByType(SongRecorder).props.open).toBe(true);
  }
);

test("the Play recording control offers audio and note recording", async () => {
  await render();
  for (const label of ["AutoChords", "PlayRecord"]) {
    const control = screen!.root.findAll(
      (node) =>
        node.props.accessibilityLabel === label &&
        typeof node.props.onPress === "function"
    )[0];
    expect(StyleSheet.flatten(control.props.style)).toEqual(
      expect.objectContaining({ width: 44, height: 44, borderRadius: 22 })
    );
  }
  const button = screen!.root.findAll(
    (node) =>
      node.props.accessibilityLabel === "PlayRecord" &&
      typeof node.props.onPress === "function"
  )[0];
  expect(button).toBeDefined();
  await act(async () => button.props.onPress());
  const actions = screen!.root.findAllByType(Action);
  expect(
    actions.find((node) => node.props.accessibilityLabel === "PlayRecordAudio")
      ?.props
  ).toMatchObject({
    label: "guitar",
    showLabel: true
  });
  expect(
    actions.find((node) => node.props.accessibilityLabel === "PlayRecordTabs")
      ?.props
  ).toMatchObject({
    label: "PlayTabs",
    showLabel: true
  });
  await act(async () =>
    actions
      .find((node) => node.props.accessibilityLabel === "PlayRecordAudio")!
      .props.onPress()
  );
  // This note already lives in native's free-play cache. A new recording
  // also needs its exported samples when the player plucks it.
  const exported = jest.spyOn(
    require("../src/components/guitar-audio"),
    "preparedGuitarWave"
  );
  exported.mockReturnValue(undefined);
  const warming = jest.mocked(warmGuitar);
  warming.mockClear();
  warming.mockImplementation(
    async (
      _notes,
      _a,
      _signal,
      _string,
      _expression,
      _immediate,
      nativeOnly
    ) => {
      if (!nativeOnly) exported.mockReturnValue("take-wave");
    }
  );
  await pluck(1);
  expect(performanceAudio.guitarString).toHaveBeenCalled();
  expect(warming).toHaveBeenCalledWith(
    [45],
    440,
    expect.any(AbortSignal),
    1,
    undefined,
    true,
    false
  );
  expect(
    jest.mocked(GuitarTake).mock.results[0].value.pluck
  ).toHaveBeenCalledWith(1, "take-wave", undefined, expect.any(Number));
  expect(playRecordingsSong).not.toHaveBeenCalled();
  const stop = screen!.root.findAll(
    (node) =>
      node.props.accessibilityLabel === "StopRecording" &&
      typeof node.props.onPress === "function"
  )[0];
  await act(async () => stop.props.onPress());
  expect(playRecordingsSong).toHaveBeenCalledWith("PlayRecordingsTitle");
  expect(screen!.root.findByType(SongRecorder).props).toMatchObject({
    songId: 70,
    browseOnly: true,
    open: true
  });
});

test.each([2999, 3000])("a string released at %i ms follows the click before React commits the chord", async (ms) => {
  await render();
  const press = (label: string) =>
    screen!.root.findAll((node) => node.props.accessibilityLabel === label &&
      (label !== "Metronome" || node.props.accessibilityState?.selected === false) &&
      typeof node.props.onPress === "function")[0].props.onPress();
  await act(async () => press("Metronome"));
  await act(async () => press("AutoChords"));
  const frame = guitarLayout(dimensions.width, dimensions.height, screen!.root.findByType(Strings).props.zoom);
  const y = Math.max(220, frame.stringTop + 100);
  const span = guitarStringSpan(frame, y);
  const input = { changedTouches: [{ id: 1, x: span.left + span.width * 3 / 5, y }] };
  await act(async () => jest.advanceTimersByTime(2980));
  await act(async () => {
    mockDown(input, manager);
    jest.advanceTimersByTime(ms - 2980);
    mockUp(input, manager);
  });
  expect(performanceAudio.dynamicGuitarString).toHaveBeenLastCalledWith(
    ms === 3000 ? "440:55:string3" : "440:57:string3", 3, expect.any(Number), expect.any(Number)
  );
});

test("starting auto chords resets the running metronome to an accented first beat", async () => {
  await render();
  const button = (label: string) =>
    screen!.root.findAll(
      (node) =>
        node.props.accessibilityLabel === label &&
        typeof node.props.onPress === "function"
    )[0];
  const click = jest.mocked(performanceAudio.metronomeBeat);
  const metronomeToggle = screen!.root.findAll(
    (node) =>
      node.props.accessibilityLabel === "Metronome" &&
      node.props.accessibilityState?.selected === false &&
      typeof node.props.onPress === "function"
  )[0];
  await act(async () => metronomeToggle.props.onPress());
  await act(async () => jest.advanceTimersByTime(1100));
  expect(click).toHaveBeenCalledTimes(2);
  await act(async () => button("AutoChords").props.onPress());
  expect(click).toHaveBeenCalledTimes(3);
  expect(click.mock.lastCall?.[0]).toBe(2);
  await act(async () => jest.advanceTimersByTime(749));
  expect(click).toHaveBeenCalledTimes(3);
  await act(async () => jest.advanceTimersByTime(1));
  expect(click).toHaveBeenCalledTimes(4);
  expect(click.mock.lastCall?.[0]).toBe(1);
});

test("manual down/up strokes and a fingerpicked Am pattern leave the free-play metronome running", async () => {
  performanceAudio.guitarClickSupported = true;
  performanceAudio.hasMetronomeVoice = true;
  performanceAudio.preparedFingeringSupported = true;
  const initialSettings = usePreferences.getState().metronome;
  try {
    usePreferences.setState({
      metronome: {
        ...initialSettings,
        sound: "click",
        division: 2,
        volume: 0.69
      }
    });
    await render();
    await act(async () => jest.advanceTimersByTime(2));
    const toggle = (selected: boolean) =>
      screen!.root.findAll(
        (n) =>
          n.props.accessibilityLabel === "Metronome" &&
          n.props.accessibilityState?.selected === selected &&
          typeof n.props.onPress === "function"
      )[0];
    await act(async () => toggle(false).props.onPress());
    const start = jest.mocked(performanceAudio.startGuitarClick);
    expect(start).toHaveBeenCalledTimes(1);
    expect(start.mock.lastCall?.slice(2, 8)).toEqual([750, 2, 4, true, 1, 375]);
    const attacks = jest.mocked(performanceAudio.dynamicGuitarString);
    expect(attacks.mock.lastCall?.slice(0, 2)).toEqual([
      "metronome:wood:accent:guitar-click",
      6
    ]);
    attacks.mockClear();
    const { width, height } = dimensions;
    const frame = guitarLayout(width, height, 1);
    const y = Math.max(220, frame.stringTop + 100);
    const span = guitarStringSpan(frame, y);
    const at = (i: number) => ({
      changedTouches: [{ id: 1, x: span.left + (span.width * i) / 5, y }]
    });
    for (const [begin, middle, end] of [
      [0.5, 2.35, 5.35],
      [5.35, 2.65, 0.5]
    ]) {
      await act(async () => {
        mockDown(at(begin), manager);
        mockMove(at(middle), manager);
        mockUp(at(end), manager);
      });
      await act(async () => jest.advanceTimersByTime(375));
    }
    expect(attacks.mock.calls.map(([key]) => key)).toEqual([
      "live-brush:Am:down", "live-brush:Am:up"
    ]);
    attacks.mockClear();
    for (const index of [1, 3, 4, 5, 4, 3, 2, 3]) {
      await pluck(index);
      await act(async () => jest.advanceTimersByTime(375));
    }
    expect(attacks.mock.calls.map(([, i]) => i)).toEqual([
      1, 3, 4, 5, 4, 3, 2, 3
    ]);
    expect(start).toHaveBeenCalledTimes(1);
    expect(performanceAudio.stopGuitarClick).not.toHaveBeenCalled();
    await act(async () => toggle(true).props.onPress());
    expect(performanceAudio.stopGuitarClick).toHaveBeenCalledTimes(1);
  } finally {
    performanceAudio.guitarClickSupported = false;
    performanceAudio.hasMetronomeVoice = false;
    usePreferences.setState({ metronome: initialSettings });
  }
});

test("a tempo changed in metronome preferences is reflected in Play", async () => {
  const settings = usePreferences.getState().metronome;
  try {
    await render();
    await act(async () =>
      usePreferences.getState().update({ metronome: { ...settings, bpm: 225 } })
    );
    expect(
      screen!.root.findAllByProps({
        accessibilityLabel: "225 BPM, TabTempoShort"
      }).length
    ).toBeGreaterThan(0);
  } finally {
    await act(async () => usePreferences.setState({ metronome: settings }));
  }
});

test("joining running drums keeps their current bar and never restarts the loop", async () => {
  const state = usePreferences.getState().metronome;
  performanceAudio.drumGrooveLoopSupported = true;
  performanceAudio.hasMetronomeVoice = true;
  try {
    usePreferences.setState({ metronome: { ...state, sound: "drums", bpm: 120, groove: "original" } });
    await render();
    const button = (label: string) => screen!.root.findAll(node =>
      node.props.accessibilityLabel === label && typeof node.props.onPress === "function" &&
      (label !== "Metronome" || node.props.accessibilityState?.selected === false)
    )[0];
    await act(async () => button("Metronome").props.onPress());
    await act(async () => jest.advanceTimersByTimeAsync(2750));
    expect(performanceAudio.startDrumGroove).toHaveBeenCalledTimes(1);
    await act(async () => button("AutoChords").props.onPress());
    expect(performanceAudio.startDrumGroove).toHaveBeenCalledTimes(1);
    await act(async () => jest.advanceTimersByTimeAsync(1249));
    expect(button("Am").props.accessibilityState.selected).toBe(true);
    await act(async () => jest.advanceTimersByTimeAsync(1));
    expect(button("C").props.accessibilityState.selected).toBe(true);
  } finally {
    performanceAudio.drumGrooveLoopSupported = false;
    performanceAudio.hasMetronomeVoice = false;
    usePreferences.setState({ metronome: state });
  }
});

test("free play uses its own 6/8 drum arrangement and keeps its eighths at the shared tempo", async () => {
  const state = usePreferences.getState().metronome;
  performanceAudio.drumGrooveLoopSupported = true;
  performanceAudio.hasMetronomeVoice = true;
  try {
    usePreferences.setState({
      metronome: {
        ...state,
        sound: "drums",
        bpm: 120,
        meter: "4/4",
        groove: "original"
      }
    });
    await render();
    const button = (label: string, selected?: boolean) =>
      screen!.root.findAll(
        (node) =>
          node.props.accessibilityLabel === label &&
          (selected === undefined ||
            node.props.accessibilityState?.selected === selected) &&
          typeof node.props.onPress === "function"
      )[0];
    await act(async () => button("TabMeterValue").props.onPress());
    await act(async () =>
      screen!.root
        .findAllByProps({ testID: "meter-option-6/8" })[0]
        .props.onPress()
    );
    await act(async () => button("Metronome", false).props.onPress());
    await act(async () => button("AutoChords").props.onPress());
    const [wave] = jest.mocked(performanceAudio.startDrumGroove).mock.lastCall!;
    const bytes = toByteArray(wave);
    const header = new DataView(
      bytes.buffer,
      bytes.byteOffset,
      bytes.byteLength
    );
    expect(header.getUint32(40, true) / header.getUint32(28, true)).toBeCloseTo(
      3
    );
    await act(async () => jest.advanceTimersByTime(1499));
    expect(button("Am", true)).toBeDefined();
    await act(async () => jest.advanceTimersByTime(1));
    expect(button("C", true)).toBeDefined();
    expect(usePreferences.getState().metronome.meter).toBe("4/4");
  } finally {
    performanceAudio.drumGrooveLoopSupported = false;
    performanceAudio.hasMetronomeVoice = false;
    usePreferences.setState({ metronome: state });
  }
});

test("enabling the click mid-measure and changing tempo preserve the phase of the auto chords", async () => {
  performanceAudio.guitarClickSupported = true;
  performanceAudio.hasMetronomeVoice = true;
  const initialSettings = usePreferences.getState().metronome;
  try {
    usePreferences.setState({
      metronome: { ...initialSettings, sound: "click", division: 1 }
    });
    await render();
    const button = (label: string, selected?: boolean) =>
      screen!.root.findAll(
        (node) =>
          node.props.accessibilityLabel === label &&
          (selected === undefined ||
            node.props.accessibilityState?.selected === selected) &&
          typeof node.props.onPress === "function"
      )[0];
    await act(async () => button("AutoChords").props.onPress());
    await act(async () => jest.advanceTimersByTime(1125));
    jest.setSystemTime(Date.now() + 60 * 60 * 1000);
    await act(async () => button("Metronome", false).props.onPress());
    const start = jest.mocked(performanceAudio.startGuitarClick);
    expect(start.mock.lastCall?.slice(2, 8)).toEqual([750, 1, 4, true, 2, 375]);
    const sound = jest.mocked(performanceAudio.dynamicGuitarString);
    expect(sound).not.toHaveBeenCalled();
    await swipeTempo(-25);
    expect(usePreferences.getState().metronome.bpm).toBe(85);
    const newBeat = 60000 / 85;
    const call = start.mock.lastCall!;
    expect(call.slice(2, 7)).toEqual([newBeat, 1, 4, true, 2]);
    expect(call[7]).toBeCloseTo(newBeat / 2, 6);
    const nextBar = Math.ceil(2.5 * newBeat);
    await act(async () => jest.advanceTimersByTime(nextBar - 1));
    expect(button("Am", true)).toBeDefined();
    await act(async () => jest.advanceTimersByTime(1));
    expect(button("C", true)).toBeDefined();
    await act(async () => button("TabMeterValue").props.onPress());
    await act(async () =>
      screen!.root
        .findAllByProps({ testID: "meter-option-6/8" })[0]
        .props.onPress()
    );
    expect(start.mock.lastCall?.slice(2, 8)).toEqual([
      newBeat,
      1,
      6,
      true,
      1,
      newBeat
    ]);
    expect(sound.mock.lastCall?.[0]).toBe("metronome:wood:accent:guitar-click");
  } finally {
    performanceAudio.guitarClickSupported = false;
    performanceAudio.hasMetronomeVoice = false;
    usePreferences.setState({ metronome: initialSettings });
  }
});
