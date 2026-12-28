import { usePreferences } from "../src/components/preferences";
import { defaultMetronome } from "../src/components/metronome-settings";
import React from "react";
import Renderer, { act } from "react-test-renderer";
import { FlatList, Modal, StyleSheet, useWindowDimensions } from "react-native";
import {
  TablaturePractice,
  practiceRows
} from "../src/screens/play/tablature-practice";
import { staffNotes, staffRests, staffScore } from "../src/screens/play/tablature-rows";
import { barStart } from "../src/components/score-grid";
import {
  TablatureBar,
  tablatureSystemHeight,
  widestMeasure,
  tablatureSystemLayout
} from "../src/screens/play/tablature-panel";
import { defaultTabPractice } from "../src/components/tablature-practice";
import { normalizeTablature } from "../src/components/tablature";

jest.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, values?: Record<string, unknown>) =>
      values ? `${key}:${JSON.stringify(values)}` : key
  })
}));
jest.mock("react-native-safe-area-context", () => ({
  SafeAreaView: require("react-native").View
}));
jest.mock("react-native/Libraries/Utilities/useWindowDimensions", () => ({
  __esModule: true,
  default: jest.fn(() => ({ width: 390, height: 844, scale: 1, fontScale: 1 }))
}));
jest.mock("../src/screens/song/tools", () => ({
  Action: require("react-native").Pressable,
  Sheet: require("react-native").View
}));

type Transport = React.ComponentProps<typeof TablaturePractice>["transport"];
function visibleSystems(tab: Transport["tab"], bars: number, columns: number) {
  const display = staffScore(tab);
  return practiceRows(tab, bars, columns).rows.map((row) => {
    const start = barStart(tab, row[0]);
    const end = barStart(tab, row[0] + row.length);
    return {
      ...tab,
      notes: staffNotes(display.notes, start, end),
      rests: staffRests(display.rests, start, end)
    };
  });
}
const example = normalizeTablature({
  version: 2,
  tempo: 80,
  beatsPerBar: 4,
  beatUnit: 4,
  barCount: 8,
  notes: [
    { string: 0, fret: 0, tick: 0, duration: 24 },
    { string: 5, fret: 7, tick: 24, duration: 96 },
    { string: 2, fret: 2, tick: 96, duration: 24 }
  ]
})!;
test("practice systems preserve the layout, fractional attacks, continuing notes and rests", () => {
  const score = normalizeTablature({
    ...example,
    version: 3,
    notes: [
      {
        string: 0,
        fret: 0,
        tick: 81.5,
        duration: 220,
        techniques: ["letRing"]
      },
      { string: 1, fret: 0, tick: 96, duration: 96 },
      { string: 2, fret: 24, tick: 138.25, duration: 6 }
    ],
    rests: [{ tick: 380, duration: 48 }]
  })!;
  for (const scale of [0.85, 1, 1.2, 2]) {
    expect(widestMeasure(score, 8, scale)).toBe(Math.max(
      ...Array.from({ length: 8 }, (_, i) => tablatureSystemLayout(score, i, 1, scale).minimumWidth)
    ));
  }
  for (const width of [1, 2, 3, 4]) {
    const systems = visibleSystems(score, 8, width);
    systems.forEach((system, index) => {
      const first = index * width,
        count = Math.min(width, 8 - first);
      expect(tablatureSystemLayout(system, first, count, 1.2)).toEqual(
        tablatureSystemLayout(score, first, count, 1.2)
      );
      expect(tablatureSystemHeight(score, first, count, 1.2)).toBe(
        tablatureSystemLayout(system, first, count, 1.2).height
      );
      expect(system.notes).toEqual(
        score.notes.filter(
          (n) =>
            n.tick < (first + count) * 96 && n.tick + n.duration! > first * 96
        )
      );
      expect(system.rests).toEqual(
        score.rests!.filter(
          (r) =>
            r.tick < (first + count) * 96 && r.tick + r.duration > first * 96
        )
      );
    });
  }
});

const mockTransport = (patch: Partial<Transport> = {}): Transport => ({
  tab: example,
  tick: 0,
  status: "idle",
  error: null,
  speed: 1,
  loop: false,
  range: null,
  canUndo: false,
  canRedo: false,
  practice: defaultTabPractice(),
  practiceBpm: 80,
  completedLoops: 0,
  countIn: null,
  undo: jest.fn(),
  redo: jest.fn(),
  replaceTab: jest.fn(),
  setTab: jest.fn().mockReturnValue(true),
  play: jest.fn().mockResolvedValue(undefined),
  primePlay: jest.fn(),
  releasePlayPress: jest.fn(),
  pause: jest.fn(),
  rewind: jest.fn(),
  startRecording: jest.fn(),
  stopRecording: jest.fn(),
  capture: jest.fn(),
  setSpeed: jest.fn(),
  setLoop: jest.fn(),
  setRange: jest.fn(),
  setPractice: jest.fn(),
  seek: jest.fn(),
  ...patch
});
let screen: Renderer.ReactTestRenderer | undefined;
let followScroll: jest.SpyInstance;
const close = jest.fn();
const label = (key: string, values: Record<string, unknown>) =>
  `${key}:${JSON.stringify(values)}`;
const button = (key: string) =>
  screen!.root
    .findAll((node) => typeof node.props.onPress === "function")
    .find((node) => node.props.accessibilityLabel === key)!;
const press = async (key: string) => {
  const node = button(key);
  expect(node).toBeDefined();
  expect(node.props.disabled).not.toBe(true);
  await act(async () => node.props.onPress());
};
const mount = async (
  transport: Transport,
  props: Partial<React.ComponentProps<typeof TablaturePractice>> = {}
) => {
  await act(async () => {
    screen = Renderer.create(
      <TablaturePractice
        transport={transport}
        active
        onClose={close}
        {...props}
      />
    );
  });
};
const update = async (transport: Transport) => {
  await act(async () => {
    screen!.update(
      <TablaturePractice transport={transport} active onClose={close} />
    );
  });
};
jest.mock("../src/components/database", () => ({
  db: {
    transaction: jest.fn((body, _error, success) => {
      body({ executeSql: jest.fn() });
      success?.();
    })
  }
}));
beforeEach(() => {
  usePreferences.setState({ metronome: defaultMetronome });
  close.mockClear();
  jest
    .mocked(useWindowDimensions)
    .mockReturnValue({ width: 390, height: 844, scale: 1, fontScale: 1 });
  followScroll = jest
    .spyOn(FlatList.prototype, "scrollToIndex")
    .mockImplementation(() => {});
});
afterEach(async () => {
  if (screen) await act(async () => screen?.unmount());
  screen = undefined;
  followScroll.mockRestore();
});

test.each([
  [133.345, 133],
  [133.64, 134]
])(
  "practice rounds %f BPM to %i without changing playback",
  async (bpm, displayed) => {
    const transport = mockTransport({ practiceBpm: bpm });
    await mount(transport);
    expect(
      screen!.root.findAll(
        (node) =>
          node.props.accessibilityLabel ===
          label("TabPracticeTempo", { bpm: displayed })
      ).length
    ).toBeGreaterThan(0);
    expect(transport.practiceBpm).toBe(bpm);
    expect(transport.setTab).not.toHaveBeenCalled();
  }
);

test("fullscreen practice renders several readonly bars and tapping a bar only seeks", async () => {
  const transport = mockTransport();
  await mount(transport, { title: "My exercise" });
  const modal = screen!.root.findByType(Modal);
  expect(modal.props.presentationStyle).toBe("fullScreen");
  expect(modal.props.supportedOrientations).toEqual(["portrait", "landscape"]);
  const bars = screen!.root.findAllByType(TablatureBar);
  expect(bars.length).toBeGreaterThan(1);
  for (const bar of bars) {
    expect(bar.props.readOnly).toBe(true);
    expect(bar.props.onNote).toBeUndefined();
    expect(bar.props.onCell).toBeUndefined();
    expect(bar.props.onRest).toBeUndefined();
    expect(typeof bar.props.onSeek).toBe("function");
  }
  await press(label("TabPracticeSeekBar", { bar: 2 }));
  expect(transport.seek).toHaveBeenCalledWith(96);
  expect(transport.setTab).not.toHaveBeenCalled();
  expect(transport.replaceTab).not.toHaveBeenCalled();
  expect(transport.capture).not.toHaveBeenCalled();
  expect(transport.startRecording).not.toHaveBeenCalled();
  expect(button("TabAddNote")).toBeUndefined();
});

test("transport controls change playback preferences without editing the score", async () => {
  const transport = mockTransport();
  await mount(transport);
  button("TabPlay")!.props.onPressIn();
  button("TabPlay")!.props.onPressOut();
  expect(transport.primePlay).toHaveBeenCalledTimes(1);
  expect(transport.releasePlayPress).toHaveBeenCalledTimes(1);
  expect(transport.play).not.toHaveBeenCalled();
  await press("TabPlay");
  await press("TabRewind");
  await press("TabLoop");
  await press("TabMetronome");
  expect(transport.play).toHaveBeenCalledTimes(1);
  expect(transport.rewind).toHaveBeenCalledTimes(1);
  expect(transport.setLoop).toHaveBeenCalledWith(true);
  expect(transport.setPractice).toHaveBeenLastCalledWith({
    ...transport.practice,
    metronome: true
  });
  await update({ ...transport, status: "playing" });
  await press("Pause");
  expect(transport.pause).toHaveBeenCalledTimes(1);
  expect(transport.setTab).not.toHaveBeenCalled();
});

test("settings expose one close button without a duplicate backdrop target", async () => {
  await mount(mockTransport());
  await press("TabPracticeSettings");
  const targets = screen!.root.findAll(
    (node) => node.props.accessibilityLabel === "TabPracticeCloseSettings",
    { deep: false }
  );
  expect(targets).toHaveLength(1);
  expect(targets[0].props.accessibilityRole).toBe("button");
  await press("TabPracticeCloseSettings");
  expect(button("TabPracticeCloseSettings")).toBeUndefined();
  expect(close).not.toHaveBeenCalled();
});

test("settings expose count-in, click volume, progressive tempo, manual speeds and bar range", async () => {
  const transport = mockTransport({
    practice: { ...defaultTabPractice(), countInBars: 1 }
  });
  await mount(transport);
  await press("TabPracticeSettings");
  await press("TabCountInTwo");
  expect(transport.setPractice).toHaveBeenLastCalledWith({
    ...transport.practice,
    countInBars: 2
  });
  await act(async () =>
    button("TabMetronomeVolume").props.onAccessibilityAction({
      nativeEvent: { actionName: "increment" }
    })
  );
  expect(usePreferences.getState().metronome.volume).toBe(0.79);
  expect(transport.setPractice).toHaveBeenCalledTimes(1);
  await press("TabCountInBetweenLoops");
  expect(transport.setPractice).toHaveBeenLastCalledWith({
    ...transport.practice,
    countInBetweenLoops: true
  });
  await press("TabTrainerEnabled");
  expect(transport.setPractice).toHaveBeenLastCalledWith({
    ...transport.practice,
    trainer: { ...transport.practice.trainer, enabled: true }
  });
  await act(async () =>
    button("TabTrainerStart").props.onAccessibilityAction({
      nativeEvent: { actionName: "increment" }
    })
  );
  expect(transport.setPractice).toHaveBeenLastCalledWith({
    ...transport.practice,
    trainer: { ...transport.practice.trainer, startBpm: 65 }
  });
  await act(async () =>
    button("TabTrainerTarget").props.onAccessibilityAction({
      nativeEvent: { actionName: "increment" }
    })
  );
  expect(transport.setPractice).toHaveBeenLastCalledWith({
    ...transport.practice,
    trainer: { ...transport.practice.trainer, targetBpm: 105 }
  });
  await act(async () =>
    button("TabTrainerStep").props.onAccessibilityAction({
      nativeEvent: { actionName: "increment" }
    })
  );
  expect(transport.setPractice).toHaveBeenLastCalledWith({
    ...transport.practice,
    trainer: { ...transport.practice.trainer, stepBpm: 6 }
  });
  await act(async () =>
    button("TabTrainerRepeats").props.onAccessibilityAction({
      nativeEvent: { actionName: "increment" }
    })
  );
  expect(transport.setPractice).toHaveBeenLastCalledWith({
    ...transport.practice,
    trainer: { ...transport.practice.trainer, repeats: 4 }
  });
  await press(label("TabSpeedPercent", { percent: 75 }));
  expect(transport.setSpeed).toHaveBeenCalledWith(0.75);
  await act(async () =>
    button("TabRangeFrom").props.onAccessibilityAction({
      nativeEvent: { actionName: "increment" }
    })
  );
  expect(transport.setRange).toHaveBeenCalledWith({ start: 96, end: 768 }, true);
  expect(transport.setLoop).not.toHaveBeenCalled();
  await press("TabWholePiece");
  expect(transport.setRange).toHaveBeenLastCalledWith(null);
  expect(transport.setTab).not.toHaveBeenCalled();
});

test("manual vertical or horizontal scrolling stops following until Follow is pressed", async () => {
  const transport = mockTransport({ status: "playing" });
  await mount(transport);
  await act(async () => screen!.root.findByType(FlatList).props.onLayout());
  followScroll.mockClear();
  await update({ ...transport, tick: 192 });
  expect(followScroll).toHaveBeenLastCalledWith({
    index: 1,
    animated: true,
    viewPosition: 0
  });
  await act(async () =>
    screen!.root.findByType(FlatList).props.onScrollBeginDrag()
  );
  followScroll.mockClear();
  await update({ ...transport, tick: 288 });
  expect(followScroll).not.toHaveBeenCalled();
  expect(
    screen!.root
      .findAllByType(TablatureBar)
      .every((bar) => !bar.props.followPlayback)
  ).toBe(true);
  await press("TabPracticeFollow");
  expect(followScroll).toHaveBeenLastCalledWith({
    index: 1,
    animated: true,
    viewPosition: 0
  });
  await act(async () =>
    screen!.root.findAllByType(TablatureBar)[0].props.onManualScroll()
  );
  expect(button("TabPracticeFollow")).toBeDefined();
  followScroll.mockClear();
  await update({ ...transport, tick: 384 });
  expect(followScroll).not.toHaveBeenCalled();
});

test("a meter change starts a new staff and preserves sustained notes and rests", () => {
  const note = { string: 1, fret: 2, tick: 60, duration: 24 };
  const rest = { tick: 120, duration: 36 };
  const systems = visibleSystems(
    {
      ...example,
      version: 3,
      beatsPerBar: 3,
      barCount: 3,
      grid: [
        { tick: 0, numerator: 3, denominator: 4, beats: [0, 0.5, 1, 1.5] },
        {
          tick: 72,
          numerator: 6,
          denominator: 8,
          beats: [1.5, 1.75, 2, 2.25, 2.5, 2.75, 3]
        },
        {
          tick: 144,
          numerator: 6,
          denominator: 8,
          beats: [3, 3.25, 3.5, 3.75, 4, 4.25, 4.5]
        }
      ],
      notes: [note],
      rests: [rest]
    },
    3,
    4
  );
  expect(systems.map((system) => system.notes)).toEqual([[note], [note]]);
  expect(systems.map((system) => system.rests)).toEqual([[], [rest]]);
});

test("transcribed practice rows share one score including auto rests and a silent bar", async () => {
  const tab = {
    ...example,
    version: 3 as const,
    grid: Array.from({ length: 8 }, (_, i) => ({
      tick: i * 96,
      numerator: 4,
      denominator: 4 as const,
      beats: [0, 0.5, 1, 1.5, 2].map((beat) => beat + i * 2)
    })),
    notes: [{ string: 0, fret: 3, tick: 0, duration: 12, attackSeconds: 0 }]
  };
  await mount(mockTransport({ tab }));
  const visible = screen!.root.findAllByType(TablatureBar);
  expect(visible.length).toBeGreaterThan(1);
  for (const bar of visible) expect(bar.props.tab).toBe(tab);
  const list = screen!.root.findByType(FlatList);
  const rows = list.props.data as number[][];
  rows.forEach((row, index) => {
    const expected = tablatureSystemLayout(tab, row[0], row.length, 1);
    expect(list.props.getItemLayout(null, index).length).toBe(expected.height + 12);
  });
});

test("count-in shows the meter at the playback position in a mixed score", async () => {
  await mount(
    mockTransport({
      tab: {
        ...example,
        version: 3,
        barCount: 2,
        grid: [
          { tick: 0, numerator: 4, denominator: 4, beats: [0, 0.5, 1, 1.5, 2] },
          {
            tick: 96,
            numerator: 6,
            denominator: 8,
            beats: [2, 2.25, 2.5, 2.75, 3, 3.25, 3.5]
          }
        ],
        notes: [{ string: 1, fret: 2, tick: 96, duration: 12 }]
      },
      tick: 96,
      status: "countingIn",
      countIn: { bar: 1, beat: 6, bars: 1, target: "play" }
    })
  );
  expect(
    screen!.root.findAllByProps({ testID: "practice-count-beat-6" }).length
  ).toBeGreaterThan(0);
  expect(screen!.root.findByType(FlatList).props.data).toEqual([[0], [1]]);
});

test("6/8 count-in shows six beats, locks settings and can be cancelled before recording", async () => {
  const transport = mockTransport({
    tab: { ...example, beatsPerBar: 6, beatUnit: 8 },
    status: "countingIn",
    countIn: { bar: 1, beat: 4, bars: 2, target: "record" }
  });
  await mount(transport);
  const beats = screen!.root.findAll(
    (node) =>
      typeof node.props.testID === "string" &&
      node.props.testID.startsWith("practice-count-beat-") &&
      typeof node.type === "string"
  );
  expect(beats).toHaveLength(6);
  await press("TabCancelCountIn");
  expect(transport.pause).toHaveBeenCalledTimes(1);
  expect(transport.play).not.toHaveBeenCalled();
  expect(transport.startRecording).not.toHaveBeenCalled();
  await press("TabPracticeSettings");
  expect(button("TabCountInTwo").props.disabled).toBe(true);
  expect(button("TabTrainerEnabled").props.disabled).toBe(true);
  expect(button("TabMetronomeVolume").props.disabled).toBe(false);
});

test("preparing audio keeps Cancel accessible and native back closes settings before practice", async () => {
  const transport = mockTransport({ status: "preparing" });
  await mount(transport);
  await press("TabCancelPreparing");
  expect(transport.pause).toHaveBeenCalledTimes(1);
  await press("TabPracticeSettings");
  await act(async () => screen!.root.findByType(Modal).props.onRequestClose());
  expect(button("TabCountInTwo")).toBeUndefined();
  expect(close).not.toHaveBeenCalled();
  await act(async () => screen!.root.findByType(Modal).props.onRequestClose());
  expect(close).toHaveBeenCalledTimes(1);
});

test("bounds prevent impossible ranges, out-of-range seeking and excessive practice values", async () => {
  const transport = mockTransport({
    range: { start: 96, end: 192 },
    practice: {
      ...defaultTabPractice(),
      volume: 1,
      trainer: {
        enabled: true,
        startBpm: 300,
        targetBpm: 300,
        stepBpm: 20,
        repeats: 16
      }
    }
  });
  await mount(transport);
  await act(async () =>
    button(label("TabPracticeSeekBar", { bar: 1 })).props.onPress()
  );
  expect(transport.seek).not.toHaveBeenCalled();
  await press("TabPracticeSettings");
  for (const name of [
    "TabTrainerStart: +",
    "TabTrainerTarget: +",
    "TabTrainerTarget: −",
    "TabTrainerStep: +",
    "TabTrainerRepeats: +",
    "TabRangeFrom: +",
    "TabRangeTo: −"
  ]) {
    const [label, direction] = name.split(": ");
    expect(button(label).props.accessibilityActions).not.toContainEqual({
      name: direction === "+" ? "increment" : "decrement"
    });
  }
  expect(button("TabCountInBetweenLoops").props.disabled).toBe(true);
});

test("live bar changes scroll the reader without rendering the list again", async () => {
  let tick = 0;
  const listeners = new Set<() => void>();
  const transport = mockTransport({
    status: "playing",
    positionSource: {
      subscribe: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      getSnapshot: () => tick,
      getPlaybackPosition: () => tick,
      getPlaybackMotion: () => undefined
    }
  });
  await mount(transport);
  const reader = () => screen!.root.findByType(FlatList);
  await act(async () => reader().props.onLayout());
  followScroll.mockClear();
  const render = jest.spyOn(reader().instance, "render");
  const enlarge = button("TabPracticeLarger").props.onPress;
  try {
    for (let i = 1; i <= 24; i++) {
      await act(async () => {
        tick = (i % 8) * 96;
        for (const notify of [...listeners]) notify();
      });
      if (i === 5) {
        const counter = label("TabBarOf", { current: 6, total: 8 });
        expect(screen!.root.findAll((node) => node.props.children === counter).length)
          .toBeGreaterThan(0);
      }
    }
    expect(followScroll).toHaveBeenCalledTimes(12);
    expect(followScroll).toHaveBeenLastCalledWith(expect.objectContaining({ index: 0 }));
    expect(render).not.toHaveBeenCalled();
    expect(button("TabPracticeLarger").props.onPress).toBe(enlarge);
    await update({ ...transport, completedLoops: 3 });
    expect(render).not.toHaveBeenCalled();
    await act(async () => reader().props.onScrollBeginDrag());
    expect(screen!.root.findAllByType(TablatureBar)[0].props.followPlayback).toBe(false);
  } finally {
    render.mockRestore();
  }
});

test("Play and repeat keep the practice cursor subscribed and seek with the current status", async () => {
  const detach = jest.fn();
  const transport = mockTransport({
    positionSource: {
      subscribe: jest.fn(() => detach),
      getSnapshot: () => 0,
      getPlaybackPosition: () => 0,
      getPlaybackMotion: () => undefined
    }
  });
  await mount(transport);
  const first = () => screen!.root.findAllByType(TablatureBar)[0];
  const seek = first().props.onSeek;
  detach.mockClear();
  await update({ ...transport, status: "playing" });
  await update({ ...transport, status: "playing", completedLoops: 1, tick: 95 });
  expect(detach).not.toHaveBeenCalled();
  expect(first().props.onSeek).toBe(seek);
  await act(async () => seek(24));
  expect(transport.seek).toHaveBeenLastCalledWith(24, true);
  await update(transport);
  await act(async () => seek(48));
  expect(transport.seek).toHaveBeenLastCalledWith(48);
});

test("practice follows a new row without restarting scroll at each bar inside it", async () => {
  jest.mocked(useWindowDimensions).mockReturnValue({
    width: 844,
    height: 390,
    scale: 1,
    fontScale: 1
  });
  const transport = mockTransport({ status: "playing", tick: 0 });
  await mount(transport);
  await act(async () => screen!.root.findByType(FlatList).props.onLayout());
  followScroll.mockClear();
  await update({ ...transport, tick: 96 });
  expect(followScroll).not.toHaveBeenCalled();
  expect(screen!.root.findAllByType(TablatureBar)[0].props.smoothPlayback).toBe(
    true
  );
  await update({ ...transport, tick: 384 });
  expect(followScroll).toHaveBeenCalledTimes(1);
  expect(followScroll.mock.lastCall?.[0]).toMatchObject({ index: 1 });
});

test("landscape packs compact bars into systems and follows the final system", async () => {
  jest
    .mocked(useWindowDimensions)
    .mockReturnValue({ width: 844, height: 390, scale: 1, fontScale: 1 });
  const transport = mockTransport({
    tab: { ...example, barCount: 5 },
    tick: 100000
  });
  await mount(transport);
  const reader = screen!.root.findByType(FlatList);
  expect(reader.props.data).toEqual([[0, 1, 2, 3], [4]]);
  await act(async () => reader.props.onLayout());
  expect(followScroll).toHaveBeenLastCalledWith({
    index: 1,
    animated: true,
    viewPosition: 0
  });
  const before = reader.props.getItemLayout(null, 0);
  while (!button("TabPracticeLarger").props.disabled)
    await press("TabPracticeLarger");
  const enlarged = screen!.root.findByType(FlatList);
  const after = enlarged.props.getItemLayout(null, 0);
  expect(after.length).toBeGreaterThan(before.length);
  expect(enlarged.props.getItemLayout(null, 1).offset).toBe(after.length);
  expect(button("TabPracticeLarger").props.disabled).toBe(true);
});

test("larger system text also enlarges score cells and row spacing instead of overlapping strings", async () => {
  const transport = mockTransport();
  await mount(transport);
  const normalHeight = screen!.root
    .findByType(FlatList)
    .props.getItemLayout(null, 0).length;
  const normalScale =
    screen!.root.findAllByType(TablatureBar)[0].props.readingScale;
  jest
    .mocked(useWindowDimensions)
    .mockReturnValue({ width: 390, height: 844, scale: 1, fontScale: 2 });
  await update(transport);
  const enlargedHeight = screen!.root
    .findByType(FlatList)
    .props.getItemLayout(null, 0).length;
  const bar = screen!.root.findAllByType(TablatureBar)[0];
  expect(enlargedHeight).toBeGreaterThan(normalHeight * 1.8);
  expect(bar.props.readingScale).toBe(normalScale * 2);
  // The score's geometry includes system scaling, so its text must not scale twice.
  expect(
    bar.findAll(
      (node) =>
        typeof node.type === "string" && node.props.allowFontScaling === false
    ).length
  ).toBeGreaterThan(0);
});

test("count-in beat boxes leave room for enlarged system text", async () => {
  jest
    .mocked(useWindowDimensions)
    .mockReturnValue({ width: 390, height: 844, scale: 1, fontScale: 2 });
  await mount(
    mockTransport({
      status: "countingIn",
      countIn: { bar: 1, bars: 1, beat: 1, target: "play" }
    })
  );
  const beat = screen!.root.findAll(
    (node) =>
      typeof node.type === "string" &&
      node.props.testID === "practice-count-beat-1"
  )[0];
  expect(StyleSheet.flatten(beat.props.style).height).toBeGreaterThanOrEqual(
    56
  );
});

test("dense passages retain every note as readonly text without insertion cells", async () => {
  const notes = Array.from({ length: 32 }, (_, index) => ({
    string: index % 6,
    fret: index % 25,
    tick: index * 3,
    duration: 3
  }));
  const transport = mockTransport({ tab: { ...example, barCount: 1, notes } });
  await mount(transport);
  const bar = screen!.root.findAllByType(TablatureBar)[0];
  const noteLabels = bar.findAll(
    (node) =>
      typeof node.type === "string" &&
      typeof node.props.accessibilityLabel === "string" &&
      node.props.accessibilityLabel.startsWith("TabNoteDescription")
  );
  expect(noteLabels).toHaveLength(32);
  expect(
    noteLabels.every((note) => note.props.accessibilityRole === "button")
  ).toBe(true);
  await act(async () => bar.props.onSeek(0));
  expect(transport.seek).toHaveBeenCalled();
  expect(transport.setTab).not.toHaveBeenCalled();
});
