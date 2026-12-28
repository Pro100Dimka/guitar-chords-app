import React, { useState } from "react";
import Renderer, { act } from "react-test-renderer";
import {
  Animated,
  ScrollView,
  VirtualizedList,
  Modal,
  StyleSheet,
  useWindowDimensions,
  View
} from "react-native";
import { GestureDetector } from "react-native-gesture-handler";
import { Ellipse, G, Path, Text as SvgText } from "react-native-svg";
import notationSymbols from "../assets/notation-symbols.json";
import {
  TablatureBar,
  tablatureRows,
  TablaturePanel
} from "../src/screens/play/tablature-panel";
import {
  TAB_MAX_NOTES,
  TAB_TUNING,
  Tablature,
  emptyTablature,
  normalizeTablature
} from "../src/components/tablature";
import { defaultTabPractice } from "../src/components/tablature-practice";
import Text from "../src/components/styled-text";
import palette from "../src/theme/palette";
import {
  scoreRoot,
  tabKeyName,
  tabKeys
} from "../src/components/tablature-score";
import { scoreChordFrets } from "../src/screens/play/tablature-editor";
import { useTablature } from "../src/screens/play/use-tablature";
import * as score from "../src/components/tablature";
import * as audition from "../src/screens/play/use-tablature-preview";
import * as staffRows from "../src/screens/play/tablature-rows";
import * as editor from "../src/screens/play/tablature-editor";
import * as scoreFiles from "../src/components/tablature-score-file";
import { performanceAudio } from "../src/components/performance-audio";

jest.mock(
  "react-native-safe-area-context",
  () => require("react-native-safe-area-context/jest/mock").default
);

const mockPreview = jest.fn();
const mockCancelPreview = jest.fn();
jest.mock("../src/screens/play/use-tablature-preview", () => ({
  __esModule: true,
  useTablaturePreview: () => ({
    preview: mockPreview,
    cancelPreview: mockCancelPreview
  })
}));

jest.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, values?: Record<string, number>) =>
      values ? `${key}:${JSON.stringify(values)}` : key
  })
}));
jest.mock("react-native/Libraries/Utilities/useWindowDimensions", () => ({
  __esModule: true,
  default: jest.fn(() => ({ width: 390, height: 844, scale: 1, fontScale: 1 }))
}));
jest.mock("../src/screens/song/tools", () => {
  const React = require("react");
  const Native = require("react-native");
  return {
    Action: ({
      label,
      accessibilityLabel,
      onPress,
      onPressIn,
      onPressOut,
      disabled,
      selected
    }: any) =>
      React.createElement(Native.Pressable, {
        accessibilityLabel: accessibilityLabel ?? label,
        accessibilityState: { disabled, selected },
        onPress,
        onPressIn,
        onPressOut,
        disabled
      }),
    Sheet: ({ children, toolbar, footer, headerAccessory }: any) =>
      React.createElement(
        Native.View,
        {},
        headerAccessory,
        toolbar,
        children,
        footer
      ),
    TempoControl: ({
      value,
      onChange,
      label,
      accessibilityLabel,
      disabled
    }: any) =>
      React.createElement(
        Native.View,
        {},
        ...[-1, 1].map((direction) =>
          React.createElement(Native.Pressable, {
            key: direction,
            accessibilityLabel: `${accessibilityLabel ?? label}: ${direction < 0 ? "−" : "+"}`,
            disabled: disabled || (direction < 0 ? value <= 40 : value >= 200),
            onPress: () =>
              onChange(Math.max(40, Math.min(200, value + direction * 5)))
          })
        )
      )
  };
});

type Transport = React.ComponentProps<typeof TablaturePanel>["transport"];
const example: Tablature = normalizeTablature({
  version: 1,
  tempo: 80,
  beatsPerBar: 4,
  notes: [
    { string: 0, fret: 0, tick: 0 },
    { string: 5, fret: 7, tick: 24 },
    { string: 2, fret: 2, tick: 96 }
  ]
})!;
const mockTransport = (tab = example): Transport => ({
  tab,
  tick: 0,
  status: "idle",
  error: null,
  speed: 1,
  loop: false,
  range: null,
  canUndo: false,
  canRedo: false,
  practice: defaultTabPractice(),
  practiceBpm: tab.tempo,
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
  setPlaybackTempo: jest.fn(),
  setLoop: jest.fn(),
  setRange: jest.fn(),
  setPractice: jest.fn(),
  seek: jest.fn()
});
const props = (transport = mockTransport()) => ({
  transport,
  dirty: false,
  expanded: true,
  onToggle: jest.fn(),
  onOpen: jest.fn(),
  onSave: jest.fn(),
  onRecord: jest.fn()
});
const button = (screen: Renderer.ReactTestRenderer, label: string) =>
  screen.root
    .findAll((node) => typeof node.props.onPress === "function")
    .find((node) => node.props.accessibilityLabel === label)!;

test("the editor reflows at the measured list width and keeps the chosen limit on resize", async () => {
  const transport = mockTransport({ ...example, barCount: 7 });
  await act(async () => {
    screen = Renderer.create(<TablaturePanel {...props(transport)} standalone />);
  });
  await press(screen!, "TabActionsMenu");
  await press(screen!, "TabBarsPerRow 3");
  const list = () => screen!.root.findByType(VirtualizedList);
  for (const [width, bars] of [[720, 3], [300, 2], [220, 1], [390, 3]]) {
    await act(async () => list().props.onLayout?.({ nativeEvent: { layout: { width, height: 600 } } }));
    const {data, getItem} = list().props;
    expect(getItem(data, 0).end).toBe(bars * 96);
  }
  expect(transport.setTab).not.toHaveBeenCalled();
});

test.each([
  [359, 3, 96], [360, 3, 96], [393, 3, 96], [393, 5, 96], [720, 5, 96],
  [393, 3, 12], [720, 3, 12], [720, 5, 6]
])(
  "cursor speed stays constant at width %i across %i bars ending with a %i-tick attack", async (width, barCount, opening) => {
  const tab = { ...example, barCount,
    notes: Array.from({ length: barCount }, (_, fret) => ({ tick: fret * 96, fret, string: 0, duration: 96 })) };
  if (opening < 96) {
    const last = tab.notes[barCount - 1];
    last.duration = opening;
    tab.notes.push({ ...last, tick: last.tick + opening, fret: 8, duration: 96 - opening });
  }
  await act(async () => {
    screen = Renderer.create(<TablaturePanel {...props(mockTransport(tab))} standalone />);
  });
  const list = screen!.root.findByType(VirtualizedList);
  await act(async () => list.props.onLayout({ nativeEvent: { layout: { width, height: 600 } } }));
  const rows = screen!.root.findAllByType(TablatureBar)
    .map(row => row.props as React.ComponentProps<typeof TablatureBar>);
  expect(rows.map(row => row.barCount)).toEqual(barCount === 3 ? [2, 1] : [2, 2, 1]);
  const moved = jest.fn();
  const at = async (row: number, offset: number) => {
    const item = rows[row];
    await act(async () => screen!.update(<TablatureBar {...item}
      tick={item.fromTick! + offset} onPlayheadPosition={moved} />));
    return moved.mock.lastCall![0] as number;
  };
  const first = (await at(0, 48)) - (await at(0, 0));
  expect(first).toBeGreaterThan(0);
  for (let i = 1; i < rows.length; i++)
    expect((await at(i, 48)) - (await at(i, 0))).toBeCloseTo(first, 4);
});

test("closing the keypad restores the score layout without losing the eighth-note selection", async () => {
  const tab = { ...example, barCount: 3, notes: [0, 96, 192, 204].map((tick, fret) => ({
    tick, fret, string: 0, duration: tick < 192 ? 96 : 12
  })) };
  const transport = mockTransport(tab);
  await act(async () => {
    screen = Renderer.create(<TablaturePanel {...props(transport)} standalone />);
  });
  const list = screen!.root.findByType(VirtualizedList);
  await act(async () => list.props.onLayout({ nativeEvent: { layout: { width: 393, height: 600 } } }));
  const rows = () => screen!.root.findAllByType(TablatureBar);
  const counts = () => rows().map(row => row.props.barCount);
  expect(counts()).toEqual([2, 1]);
  await act(async () => rows()[1].props.onNote(tab.notes[3]));
  expect(rows().at(-1)!.props.grid).toBe(12);
  await press(screen!, "TabHideKeypad");
  expect(counts()).toEqual([2, 1]);
  expect(rows()[1].props.selected).toMatchObject({ tick: 204, string: 0 });
  expect(transport.setTab).not.toHaveBeenCalled();
});

test("the score menu limits bars per row without editing the score", async () => {
  const transport = mockTransport({ ...example, barCount: 7 });
  await act(async () => {
    screen = Renderer.create(<TablaturePanel {...props(transport)} standalone />);
  });
  const firstRow = () => {
    const list = screen!.root.findByType(VirtualizedList);
    return list.props.getItem(list.props.data, 0);
  };
  expect(firstRow().end).toBe(192);
  let selected = 2;
  for (const count of [1, 3, 2]) {
    await press(screen!, "TabActionsMenu");
    expect(button(screen!, `TabBarsPerRow ${selected}`).props.accessibilityState.selected).toBe(true);
    await press(screen!, `TabBarsPerRow ${count}`);
    expect(firstRow().end).toBe(count * 96);
    expect(button(screen!, "TabOpen")).toBeUndefined();
    selected = count;
  }
  expect(transport.setTab).not.toHaveBeenCalled();
});

test("notation views use the same document and leave its notes untouched", async () => {
  const transport = mockTransport();
  let screen!: Renderer.ReactTestRenderer;
  await act(async () => {
    screen = Renderer.create(
      <TablaturePanel {...props(transport)} standalone />
    );
  });
  const rows = () => screen.root.findAllByType(TablatureBar);
  expect(rows().length).toBeGreaterThan(0);
  expect(
    rows().every((row) => row.props.notation && !row.props.notesOnly)
  ).toBe(true);
  await act(async () => button(screen, "TabViewNotes").props.onPress());
  expect(rows().every((row) => row.props.notation && row.props.notesOnly)).toBe(
    true
  );
  expect(
    screen.root.findAllByProps({ testID: "tablature-string-5" })
  ).toHaveLength(0);
  await act(async () => button(screen, "TabViewTabs").props.onPress());
  expect(
    rows().every((row) => !row.props.notation && !row.props.notesOnly)
  ).toBe(true);
  expect(rows().every((row) => row.props.tab === transport.tab)).toBe(true);
  expect(transport.setTab).not.toHaveBeenCalled();
  await act(async () => screen.unmount());
});
const press = async (screen: Renderer.ReactTestRenderer, label: string) => {
  if (label === "TabAddNote") label = "TabFret: 0";
  if (!button(screen, label)) {
    if (button(screen, "TabFullView"))
      await act(async () => button(screen, "TabFullView").props.onPress());
    const rare =
      /^(Tab(?:Technique_|VelocityValue:|Triplet$|Duplet$|DeadNote$)|[\d.]+ TabTone$)/.test(
        label
      );
    const marks =
      /^Tab(?:NextPosition|PreviousPosition|String [↑↓])$/.test(label) ||
      rare ||
      /^Tab(?:KeypadMarks|Accidental_|Dotted|Tie|KeypadMore)/.test(label);
    if (
      (marks ||
        /^Tab(?:Keypad(?:Frets|Marks)|NextPosition|PreviousPosition|String [↑↓]|DurationChoice:.*|AddRest)$/.test(
          label
        )) &&
      !button(screen, "TabKeypadMarks")
    ) {
      const cell = screen.root.findAll(
        (node) =>
          typeof node.props.onPress === "function" &&
          /^Tab(?:EmptyCell|NoteDescription):/.test(
            node.props.accessibilityLabel ?? ""
          ) &&
          node.props.accessibilityState?.selected
      )[0];
      if (cell) await act(async () => cell.props.onPress());
    }
    if (marks && !button(screen, label)) {
      await act(async () => button(screen, "TabKeypadMarks").props.onPress());
    }
    if (/^TabFret: \d+$/.test(label) && button(screen, "TabKeypadFrets")) {
      await act(async () => button(screen, "TabKeypadFrets").props.onPress());
    }
    if (/^TabFret: \d+$/.test(label) && !button(screen, label)) {
      const cell = screen.root.findAll(
        (node) =>
          typeof node.props.onPress === "function" &&
          node.props.accessibilityLabel?.startsWith("TabEmptyCell:") &&
          node.props.accessibilityState?.selected
      )[0];
      if (cell) await act(async () => cell.props.onPress());
    }
    if (
      /^Tab(CopyNotes|CutNotes|PasteNotes|DuplicateNotes|DeleteNote)$/.test(
        label
      ) &&
      !button(screen, label)
    ) {
      const note = screen.root.findAll(
        (node) =>
          typeof node.props.onLongPress === "function" &&
          node.props.accessibilityLabel?.startsWith("TabNoteDescription") &&
          node.props.accessibilityState?.selected
      )[0];
      if (note) await act(async () => note.props.onLongPress());
    }
    if (!button(screen, label)) {
      if (label === "TabBars") {
        await act(async () => button(screen, "TabActionsMenu").props.onPress());
      }
      if (/^Tab(MeterValue|Meter)$/.test(label.split(":")[0])) {
        if (!button(screen, "TabMeter")) await press(screen, "TabBars");
        await act(async () => button(screen, "TabMeter").props.onPress());
      } else {
        if (/^Tab(InsertBar|AppendBar)$/.test(label))
          await press(screen, "TabBars");
      }
    }
  }
  const target = button(screen, label);
  expect(target).toBeDefined();
  expect(target.props.disabled).not.toBe(true);
  await act(async () => target.props.onPress());
};
async function editable(initial = emptyTablature()) {
  const updates: Tablature[] = [];
  const base = mockTransport(initial);
  function Editor() {
    const [tab, setTab] = useState(initial);
    return (
      <TablaturePanel
        {...props({
          ...base,
          tab,
          setTab: (next) => {
            const normalized = normalizeTablature(next);
            if (!normalized) return false;
            updates.push(normalized);
            setTab(normalized);
            return true;
          }
        })}
      />
    );
  }
  await act(async () => {
    screen = Renderer.create(<Editor />);
  });
  await press(screen!, "TabFullView");
  return { updates, base };
}

const pressNote = async (string: number, fret: number) => {
  const target = screen!.root
    .findAll((node) => typeof node.props.onPress === "function")
    .find((node) =>
      node.props.accessibilityLabel?.includes(
        `"string":${string},"fret":${fret}`
      )
    )!;
  await act(async () => target.props.onPress());
};

let screen: Renderer.ReactTestRenderer | undefined;

test("song preview keeps the same measured durations as the editor", async () => {
  await act(async () => {
    screen = Renderer.create(
      <TablatureBar
        tab={{
          ...emptyTablature(),
          notes: [
            { tick: 0, string: 0, fret: 0, duration: 23.75 },
            { tick: 12, string: 1, fret: 2, duration: 14.125 }
          ]
        }}
        bar={0}
        tick={-1}
        initialWidth={320}
        plainPreview
        readOnly
      />
    );
  });
  const labels = screen!.root
    .findAllByType(SvgText)
    .map((node) => node.props.children);
  expect(labels).toEqual(expect.arrayContaining(["0.99 ♩", "0.59 ♩"]));
});

test("song preview draws a dead note with a crossed notehead", async () => {
  await act(async () => {
    screen = Renderer.create(
      <TablatureBar
        tab={{
          ...emptyTablature(),
          notes: [
            { tick: 12, string: 3, fret: 0, duration: 12, accent: "dead" }
          ]
        }}
        bar={0}
        tick={-1}
        initialWidth={320}
        plainPreview
        readOnly
      />
    );
  });
  expect(
    screen!.root
      .findAllByType(Path)
      .some(({ props }) => props.testID === "tab-dead-head-12-3")
  ).toBe(true);
});
beforeEach(() => {
  mockPreview.mockClear();
  mockCancelPreview.mockClear();
  jest
    .mocked(useWindowDimensions)
    .mockReturnValue({ width: 390, height: 844, scale: 1, fontScale: 1 });
});
afterEach(async () => {
  if (screen) await act(async () => screen?.unmount());
  screen = undefined;
});

test("compact panel dispatches open, recording, save and playback independently", async () => {
  const value = props();
  await act(async () => {
    screen = Renderer.create(<TablaturePanel {...value} />);
  });
  await press(screen!, "TabOpen");
  await press(screen!, "TabRecord");
  await press(screen!, "TabSave");
  await press(screen!, "TabPlay");
  expect(value.onOpen).toHaveBeenCalledTimes(1);
  expect(value.onRecord).toHaveBeenCalledTimes(1);
  expect(value.onSave).toHaveBeenCalledTimes(1);
  expect(value.transport.play).toHaveBeenCalledTimes(1);
});

test("an empty tablature cannot be saved or played but can be recorded", async () => {
  const value = props(mockTransport(emptyTablature()));
  await act(async () => {
    screen = Renderer.create(<TablaturePanel {...value} />);
  });
  expect(button(screen!, "TabSave").props.disabled).toBe(true);
  expect(button(screen!, "TabPlay").props.disabled).toBe(true);
  await press(screen!, "TabRecord");
  expect(value.onRecord).toHaveBeenCalledTimes(1);
});

test("recording exposes stop and prevents opening or saving an unfinished take", async () => {
  const transport = { ...mockTransport(), status: "recording" as const };
  const value = props(transport);
  await act(async () => {
    screen = Renderer.create(<TablaturePanel {...value} />);
  });
  expect(button(screen!, "TabOpen").props.disabled).toBe(true);
  expect(button(screen!, "TabSave").props.disabled).toBe(true);
  await press(screen!, "TabStopRecording");
  expect(transport.stopRecording).toHaveBeenCalledTimes(1);
  expect(value.onRecord).not.toHaveBeenCalled();
});

test("practice opens from the main panel and cannot overlap the editor modal", async () => {
  const value = { ...props(), onPractice: jest.fn() };
  await act(async () => {
    screen = Renderer.create(<TablaturePanel {...value} />);
  });
  await press(screen!, "TabPractice");
  expect(value.onPractice).toHaveBeenCalledTimes(1);
  await press(screen!, "TabFullView");
  expect(button(screen!, "TabPractice").props.disabled).toBe(true);
  await act(async () => button(screen!, "TabPractice").props.onPress());
  expect(value.onPractice).toHaveBeenCalledTimes(1);
});

test.each(["hydrating", "recording", "countingIn"] as const)(
  "%s prevents entering practice while keeping cancellation available",
  async (state) => {
    const transport = mockTransport();
    if (state === "recording") transport.status = "recording";
    if (state === "countingIn") {
      transport.status = "countingIn";
      transport.countIn = { bar: 1, beat: 2, bars: 1, target: "record" };
    }
    const value = {
      ...props(transport),
      onPractice: jest.fn(),
      disabled: state === "hydrating"
    };
    await act(async () => {
      screen = Renderer.create(<TablaturePanel {...value} />);
    });
    expect(button(screen!, "TabPractice").props.disabled).toBe(true);
    await act(async () => button(screen!, "TabPractice").props.onPress());
    expect(value.onPractice).not.toHaveBeenCalled();
    if (state === "recording") {
      await press(screen!, "TabStopRecording");
      expect(transport.stopRecording).toHaveBeenCalledTimes(1);
    } else if (state === "countingIn") {
      await press(screen!, "TabCancelCountIn");
      expect(transport.pause).toHaveBeenCalledTimes(1);
      expect(transport.startRecording).not.toHaveBeenCalled();
    }
  }
);

test("the count-in caption reports the playback measure's beat count", async () => {
  const transport = mockTransport({
    ...example,
    version: 3,
    barCount: 2,
    grid: [
      { tick: 0, numerator: 4, denominator: 4, beats: [0, 0.5, 1, 1.5, 2] },
      { tick: 96, numerator: 3, denominator: 4, beats: [2, 2.5, 3, 3.5] }
    ]
  });
  transport.status = "countingIn";
  transport.tick = 96;
  transport.countIn = { bar: 1, beat: 2, bars: 1, target: "play" };
  await act(async () => {
    screen = Renderer.create(<TablaturePanel {...props(transport)} />);
  });
  expect(
    screen!.root.findAllByProps({
      children: 'TabCountInStatus:{"bar":1,"bars":1,"beat":2,"beats":3}'
    }).length
  ).toBeGreaterThan(0);
});

test("play count-in locks editing and keeps Cancel accessible", async () => {
  const transport = {
    ...mockTransport(),
    status: "countingIn" as const,
    countIn: { bar: 1, beat: 3, bars: 2, target: "play" as const }
  };
  await act(async () => {
    screen = Renderer.create(<TablaturePanel {...props(transport)} />);
  });
  expect(button(screen!, "TabOpen").props.disabled).toBe(true);
  expect(button(screen!, "TabSave").props.disabled).toBe(true);
  expect(button(screen!, "TabFullView").props.disabled).toBe(true);
  await press(screen!, "TabCancelCountIn");
  expect(transport.pause).toHaveBeenCalledTimes(1);
  expect(transport.play).not.toHaveBeenCalled();
});

test("readonly bars ignore supplied edit callbacks and expose notes as text", async () => {
  const onNote = jest.fn();
  const onCell = jest.fn();
  const onRest = jest.fn();
  await act(async () => {
    screen = Renderer.create(
      <TablatureBar
        tab={example}
        bar={0}
        tick={0}
        readOnly
        onNote={onNote}
        onCell={onCell}
        onRest={onRest}
      />
    );
  });
  const targets = screen!.root.findAll(
    (node) => typeof node.props.onPress === "function"
  );
  expect(targets).toHaveLength(0);
  const notes = screen!.root.findAll(
    (node) => node.props.accessibilityRole === "text"
  );
  expect(notes.length).toBeGreaterThan(0);
  expect(onNote).not.toHaveBeenCalled();
  expect(onCell).not.toHaveBeenCalled();
  expect(onRest).not.toHaveBeenCalled();
});

test("tablature rows run from high e to low E and preserve string/fret identity", async () => {
  const onNote = jest.fn();
  await act(async () => {
    screen = Renderer.create(
      <TablatureBar tab={example} bar={0} tick={0} onNote={onNote} />
    );
  });
  const rows = screen!.root
    .findAllByType(View)
    .filter(
      (node) =>
        typeof node.props.testID === "string" &&
        node.props.testID.startsWith("tablature-string-")
    );
  expect(rows.map((node) => node.props.testID)).toEqual([
    "tablature-string-5",
    "tablature-string-4",
    "tablature-string-3",
    "tablature-string-2",
    "tablature-string-1",
    "tablature-string-0"
  ]);
  const high = rows[0].find((node) => typeof node.props.onPress === "function");
  expect(high.props.accessibilityLabel).toContain('"string":1,"fret":7');
  await act(async () => high.props.onPress());
  expect(onNote).toHaveBeenCalledWith(example.notes[1]);
  expect(
    rows[5].find((node) => typeof node.props.onPress === "function").props
      .accessibilityLabel
  ).toContain('"string":6,"fret":0');
});

test("the cursor line lets taps reach the staff, including in the adjacent column", async () => {
  const onNote = jest.fn();
  const onCell = jest.fn();
  const onCursorMove = jest.fn();
  await act(async () => {
    screen = Renderer.create(
      <TablatureBar
        tab={example}
        bar={0}
        tick={0}
        compact
        grid={24}
        onNote={onNote}
        onCell={onCell}
        onCursorMove={onCursorMove}
      />
    );
  });
  const staff = screen!.root
    .findAllByType(View)
    .find((node) => node.props.onLayout)!;
  await act(async () =>
    staff.props.onLayout({ nativeEvent: { layout: { width: 80 } } })
  );
  const playhead = screen!.root.findAllByProps({ testID: "tab-playhead-0" })[0];
  expect(playhead.props.pointerEvents).toBe("none");
  const line = StyleSheet.flatten(playhead.props.style);
  const target = screen!.root
    .findAllByProps({ testID: "tab-column-target-0" })
    .find((node) => typeof node.props.onPress === "function")!;
  const area = StyleSheet.flatten(target.props.style);
  for (const [x, y, note] of [
    [1, 99, 0],
    [9, 9, 1]
  ]) {
    await act(async () =>
      target.props.onPress({
        nativeEvent: {
          locationX: line.left + x,
          locationY: line.top - area.top + y
        }
      })
    );
    expect(onNote).toHaveBeenLastCalledWith(example.notes[note]);
  }
  await act(async () =>
    target.props.onPress({
      nativeEvent: {
        locationX: line.left + 1,
        locationY: line.top - area.top + 27
      }
    })
  );
  expect(onNote).toHaveBeenCalledTimes(2);
  expect(onCell).toHaveBeenCalledWith(expect.objectContaining({ tick: 0 }));
  expect(onCursorMove).not.toHaveBeenCalled();
});

test("tab digits highlight every note in the selected chord, even from an empty string", async () => {
  const tab = normalizeTablature({
    ...emptyTablature(),
    notes: [
      { string: 0, fret: 1, tick: 0, duration: 24 },
      { string: 1, fret: 2, tick: 0, duration: 24 },
      { string: 1, fret: 3, tick: 24, duration: 24 }
    ]
  })!;
  await act(async () => {
    screen = Renderer.create(
      <TablatureBar
        tab={tab}
        bar={0}
        tick={0}
        notation
        selected={{ string: 5, tick: 0 }}
      />
    );
  });
  const color = (string: number, fret: number) =>
    StyleSheet.flatten(
      screen!.root
        .findAllByProps({ testID: `tablature-string-${string}` })[0]
        .findAllByType(Text)
        .find((node) => node.props.children === fret)!.props.style
    ).color;
  expect(color(0, 1)).toBe(palette.glass.ink);
  expect(color(1, 2)).toBe(palette.glass.ink);
  expect(color(1, 3)).toBe(palette.glass.accent);
});

test("a note can be tapped throughout its duration while its highlight stays at the onset", async () => {
  const tab = normalizeTablature({
    ...emptyTablature(),
    notes: [
      { string: 5, fret: 7, tick: 0, duration: 48 },
      { string: 5, fret: 9, tick: 48, duration: 24 }
    ]
  })!;
  const onNote = jest.fn();
  const onCell = jest.fn();
  const onNoteLongPress = jest.fn();
  await act(async () => {
    screen = Renderer.create(
      <TablatureBar
        tab={tab}
        bar={0}
        tick={0}
        compact
        notation
        grid={24}
        selected={tab.notes[0]}
        onNote={onNote}
        onCell={onCell}
        onNoteLongPress={onNoteLongPress}
      />
    );
  });
  const staff = screen!.root
    .findAllByType(View)
    .find((node) => node.props.onLayout)!;
  await act(async () =>
    staff.props.onLayout({ nativeEvent: { layout: { width: 432 } } })
  );
  const target = screen!.root
    .findAllByProps({ testID: "tab-column-target-0" })
    .find((node) => typeof node.props.onPress === "function")!;
  const area = StyleSheet.flatten(target.props.style);
  await act(async () =>
    target.props.onPress({ nativeEvent: { locationX: 150, locationY: 1 } })
  );
  expect(onNote).toHaveBeenLastCalledWith(tab.notes[0]);
  await act(async () =>
    target.props.onPress({
      nativeEvent: { locationX: 150, locationY: area.height - 1 }
    })
  );
  expect(onCell).toHaveBeenCalledWith({ string: 0, tick: 24 });
  await act(async () =>
    target.props.onLongPress({
      nativeEvent: { locationX: 150, locationY: 1, pageX: 180, pageY: 50 }
    })
  );
  expect(onNoteLongPress).toHaveBeenCalledWith(tab.notes[0], { x: 180, y: 50 });
  await act(async () =>
    target.props.onPress({ nativeEvent: { locationX: 200, locationY: 1 } })
  );
  expect(onNote).toHaveBeenLastCalledWith(tab.notes[1]);
  const span = StyleSheet.flatten(
    screen!.root.findAllByProps({ testID: "tab-note-span-0" })[0].props.style
  );
  expect(span.width).toBeLessThan(193 / 2);
  expect(span.left + span.width / 2).toBeCloseTo(193 / 4);
  expect(span.top + span.height).toBeCloseTo(area.top + area.height);
  expect(onCell).toHaveBeenCalledTimes(1);
});

test("column selection respects short note endings between grid positions", async () => {
  const tab = normalizeTablature({
    ...emptyTablature(),
    notes: [
      { string: 5, fret: 7, tick: 0, duration: 6 },
      { string: 5, fret: 9, tick: 24, duration: 24 }
    ]
  })!;
  const onNote = jest.fn(),
    onCell = jest.fn();
  await act(async () => {
    screen = Renderer.create(
      <TablatureBar
        tab={tab}
        bar={0}
        tick={0}
        compact
        grid={24}
        onNote={onNote}
        onCell={onCell}
      />
    );
  });
  const staff = screen!.root
    .findAllByType(View)
    .find((node) => node.props.onLayout)!;
  await act(async () =>
    staff.props.onLayout({ nativeEvent: { layout: { width: 432 } } })
  );
  const target = screen!.root
    .findAllByProps({ testID: "tab-column-target-0" })
    .find((node) => typeof node.props.onPress === "function")!;
  await act(async () =>
    target.props.onPress({ nativeEvent: { locationX: 50, locationY: 9 } })
  );
  expect(onNote).not.toHaveBeenCalled();
  expect(onCell).toHaveBeenCalledWith({ string: 5, tick: 0 });
});

test("string arrows navigate without moving or replaying the previously selected note", async () => {
  const { updates } = await editable(example);
  await pressNote(1, 7);
  await press(screen!, "TabFret: 8");
  const count = updates.length,
    previews = mockPreview.mock.calls.length;
  await press(screen!, "TabString ↓");
  expect(updates).toHaveLength(count);
  expect(mockPreview).toHaveBeenCalledTimes(previews);
  await press(screen!, "TabFret: 6");
  expect(updates.at(-1)?.notes).toEqual(
    expect.arrayContaining([
      { string: 5, fret: 8, tick: 24, duration: 24 },
      { string: 4, fret: 6, tick: 24, duration: 24 }
    ])
  );
  await press(screen!, "TabDeleteNote");
  expect(updates.at(-1)?.notes).toContainEqual({
    string: 5,
    fret: 8,
    tick: 24,
    duration: 24
  });
  expect(updates.at(-1)?.rests).toEqual([]);
});

test("navigating to an occupied string selects it without overwriting either pitch", async () => {
  const initial = normalizeTablature({
    ...emptyTablature(),
    notes: [
      { string: 5, fret: 7, tick: 0, duration: 24 },
      { string: 4, fret: 5, tick: 0, duration: 24 }
    ]
  })!;
  const { updates } = await editable(initial);
  await pressNote(1, 7);
  await press(screen!, "TabString ↓");
  expect(updates).toHaveLength(0);
  await press(screen!, "TabFret: 6");
  expect(updates.at(-1)?.notes).toEqual([
    { string: 4, fret: 6, tick: 0, duration: 24 },
    initial.notes[1]
  ]);
});

test("long pressing a note defines an exact loop range and the loop button only toggles playback", async () => {
  const { base } = await editable(example);
  const staff = screen!.root
    .findAllByType(TablatureBar)
    .find((n) => typeof n.props.onRange === "function")!;
  await act(async () => staff.props.onRange({ start: 24, end: 48 }));
  expect(base.setRange).toHaveBeenCalledWith({ start: 24, end: 48 });
  await press(screen!, "TabLoopShort");
  expect(base.setLoop).toHaveBeenCalledWith(true);
  expect(button(screen!, "TabWholePiece")).toBeUndefined();
});

test("the single palette preserves expression settings without changing chord peers", async () => {
  const initial = normalizeTablature({
    ...emptyTablature(),
    notes: [
      { string: 5, fret: 7, tick: 0, duration: 24 },
      { string: 3, fret: 5, tick: 0, duration: 24 }
    ]
  })!;
  const { updates } = await editable(initial);
  await pressNote(1, 7);
  await press(screen!, "TabKeypadMarks");
  expect(button(screen!, "TabTechniqueTab")).toBeUndefined();
  expect(button(screen!, "TabDynamics")).toBeUndefined();
  await press(screen!, "TabTechnique_bend");
  await press(screen!, "1.5 TabTone");
  await press(screen!, 'TabVelocityValue:{"value":"f"}');
  expect(updates.at(-1)?.notes.find((n) => n.fret === 7)).toMatchObject({
    bend: 1.5,
    techniques: ["bend"],
    velocity: 96
  });
  expect(updates.at(-1)?.notes.find((n) => n.fret === 5)?.velocity).toBe(96);
});

test("an expressive note keeps its settings while entering a new two-digit fret", async () => {
  const initial = normalizeTablature({
    ...emptyTablature(),
    version: 3,
    notes: [
      {
        string: 5,
        fret: 7,
        tick: 0,
        duration: 12,
        velocity: 40,
        techniques: ["vibrato"]
      }
    ]
  })!;
  const { updates } = await editable(initial);
  await pressNote(1, 7);
  await press(screen!, "TabFret: 1");
  await press(screen!, "TabFret: 2");
  expect(updates.at(-1)?.notes[0]).toMatchObject({
    fret: 12,
    velocity: 40,
    techniques: ["vibrato"],
    duration: 12
  });
});

test("tapping a position exposes durations alongside the fret keypad", async () => {
  await editable();
  await press(screen!, 'TabEmptyCell:{"string":1,"bar":1,"beat":1}');
  expect(button(screen!, "TabFret: 1")).toBeDefined();
  expect(button(screen!, "TabKeypadMarks")).toBeDefined();
  expect(button(screen!, 'TabDurationChoice:{"denominator":1}')).toBeDefined();
  expect(button(screen!, 'TabDurationChoice:{"denominator":32}')).toBeDefined();
  expect(button(screen!, "TabScore")).toBeUndefined();
  for (const label of [
    "TabChooseStringMenu",
    "TabFret: +",
    "TabFret: −",
    "TabNoteEarlier",
    "TabNoteLater",
    "TabScopeNote",
    "TabScopeChord",
    "TabScopeSelection",
    'TabVoiceChoice:{"voice":1}',
    "TabSoundOn",
    "TabPreviewNote",
    "Done"
  ])
    expect(button(screen!, label)).toBeUndefined();
  expect(button(screen!, 'TabDurationChoice:{"denominator":4}')).toBeDefined();
});

test("velocity presets apply a single edit and no attack slider is present", async () => {
  const { updates } = await editable(example);
  await pressNote(1, 7);
  await press(screen!, "TabKeypadMarks");
  expect(
    screen!.root.findAll(
      (n) =>
        n.props.accessibilityRole === "adjustable" &&
        n.props.accessibilityLabel !== "TabQuarterTempo"
    )
  ).toHaveLength(0);
  await press(screen!, 'TabVelocityValue:{"value":"p"}');
  expect(updates).toHaveLength(1);
  expect(updates[0].notes.find((n) => n.fret === 7)?.velocity).toBe(48);
});

test.each([320, 375, 393, 430])("recent frets do not push the bottom keypad row down at %i", async width => {
  jest.mocked(useWindowDimensions).mockReturnValue({ width, height: 852, scale: 1, fontScale: 1 });
  const { updates } = await editable();
  await press(screen!, 'TabEmptyCell:{"string":1,"bar":1,"beat":1}');
  const header = () => button(screen!, "TabHideKeypad")!.parent!;
  const keyRows = () => button(screen!, "TabFret: 0")!.parent!;
  const bottom = keyRows();
  await press(screen!, "TabFret: 5");
  const history = () => header().findAllByType(ScrollView).find(node => node.props.horizontal);
  expect(history()).toBeDefined();
  expect(keyRows()).toBe(bottom);
  for (const digit of [6, 7, 8, 9, 4]) await press(screen!, `TabFret: ${digit}`);
  expect(history()!.findAll(node => node.props.accessibilityLabel?.startsWith("TabRecentFrets:") && typeof node.props.onPress === "function").length).toBeGreaterThanOrEqual(6);
  await press(screen!, "TabRecentFrets: 5");
  expect(updates.at(-1)!.notes[0].fret).toBe(5);
});

test("staff taps and the keypad compose chords and two-digit frets with the last duration", async () => {
  const { updates } = await editable();
  await press(screen!, 'TabDurationChoice:{"denominator":8}');
  await press(screen!, "TabFret: 7");
  await press(screen!, 'TabEmptyCell:{"string":2,"bar":1,"beat":1}');
  await press(screen!, "TabFret: 5");
  expect(updates.at(-1)!.notes).toEqual([
    { string: 4, fret: 5, tick: 0, duration: 12 },
    { string: 5, fret: 7, tick: 0, duration: 12 }
  ]);
  await press(screen!, "TabNextPosition");
  await press(screen!, "TabFret: 1");
  await press(screen!, "TabFret: 2");
  expect(updates.at(-1)!.notes).toContainEqual({
    string: 4,
    fret: 12,
    tick: 12,
    duration: 12
  });
  await pressNote(2, 5);
  await press(screen!, "TabFret: 3");
  expect(updates.at(-1)!.notes).toContainEqual({
    string: 4,
    fret: 3,
    tick: 0,
    duration: 12
  });
  expect(updates.at(-1)!.notes).toHaveLength(3);
  [7, 5, 1, 12, 5, 3].forEach((fret, index) =>
    expect(mockPreview.mock.calls[index][0]).toEqual(
      expect.arrayContaining([expect.objectContaining({ fret })])
    )
  );
});

test("rejected note writes stay silent and leave the document unchanged", async () => {
  const transport = mockTransport(emptyTablature());
  transport.setTab = jest.fn().mockReturnValue(false);
  await act(async () => {
    screen = Renderer.create(<TablaturePanel {...props(transport)} />);
  });
  await press(screen!, "TabFret: 9");
  expect(transport.setTab).toHaveBeenCalledTimes(1);
  expect(mockPreview).not.toHaveBeenCalled();
  expect(
    screen!.root
      .findAllByType(Text)
      .some((text) => text.props.children === "TabInvalidData")
  ).toBe(true);
});

test("playback, recording and collapse cancel note previews before handing off", async () => {
  const transport = mockTransport();
  const value = props(transport);
  await act(async () => {
    screen = Renderer.create(<TablaturePanel {...value} />);
  });
  button(screen!, "TabPlay").props.onPressIn();
  button(screen!, "TabPlay").props.onPressOut();
  expect(transport.primePlay).toHaveBeenCalledTimes(1);
  expect(transport.releasePlayPress).toHaveBeenCalledTimes(1);
  expect(transport.play).not.toHaveBeenCalled();
  for (const [label, action] of [
    ["TabPlay", transport.play],
    ["TabRecord", value.onRecord],
    ["TabCollapse", value.onToggle]
  ] as const) {
    await pressNote(1, 7);
    mockCancelPreview.mockClear();
    await press(screen!, label);
    expect(mockCancelPreview).toHaveBeenCalledTimes(1);
    expect(mockCancelPreview.mock.invocationCallOrder[0]).toBeLessThan(
      (action as jest.Mock).mock.invocationCallOrder[0]
    );
  }
});

test("inline tempo control updates the score without opening a settings sheet", async () => {
  const { updates } = await editable(example);
  const { Sheet } = require("../src/screens/song/tools");
  const sheets = screen!.root.findAllByType(Sheet).length;
  await act(async () =>
    button(screen!, "TabQuarterTempo").props.onAccessibilityAction({
      nativeEvent: { actionName: "increment" }
    })
  );
  expect(updates.at(-1)).toMatchObject({ tempo: 81, notes: example.notes });
  expect(screen!.root.findAllByType(Sheet)).toHaveLength(sheets);
  await act(async () =>
    button(screen!, "TabQuarterTempo").props.onAccessibilityAction({
      nativeEvent: { actionName: "decrement" }
    })
  );
  expect(updates.at(-1)?.tempo).toBe(80);
});

test("editing tempo keeps the live playhead position", async () => {
  const transport = {
    ...mockTransport(),
    positionSource: { getSnapshot: () => 96, subscribe: () => () => {} }
  };
  await act(async () => {
    screen = Renderer.create(
      <TablaturePanel {...props(transport)} standalone />
    );
  });
  await act(async () =>
    button(screen!, "TabQuarterTempo").props.onAccessibilityAction({
      nativeEvent: { actionName: "increment" }
    })
  );
  expect(transport.setTab).toHaveBeenCalledWith(
    expect.objectContaining({ tempo: 81, notes: example.notes })
  );
  expect(transport.seek).toHaveBeenCalledWith(96);
});

test("pausing after playback changes bar keeps insertion on the displayed bar", async () => {
  const transport = mockTransport({ ...example, barCount: 3 });
  await act(async () => {
    screen = Renderer.create(
      <TablaturePanel
        {...props({ ...transport, status: "playing", tick: 192 })}
      />
    );
  });
  await act(async () => {
    screen!.update(<TablaturePanel {...props({ ...transport, tick: 192 })} />);
  });
  await press(screen!, "TabFullView");
  const bar = screen!.root
    .findAllByType(TablatureBar)
    .find(
      (entry) =>
        typeof entry.props.onRange === "function" &&
        entry.props.fromTick <= 192 &&
        entry.props.toTick > 192
    )!;
  expect(bar.props.selected).toMatchObject({ tick: 192 });
  await press(screen!, "TabAddNote");
  expect(transport.setTab).toHaveBeenCalledWith(
    expect.objectContaining({
      notes: expect.arrayContaining([
        expect.objectContaining({ string: 5, tick: 192 })
      ])
    })
  );
});

test("rewinding the editor moves its insertion cursor back with the displayed bar", async () => {
  const { updates } = await editable(example);
  await press(screen!, 'TabEmptyCell:{"string":1,"bar":2,"beat":2}');
  await press(screen!, "TabRewind");
  const bar = screen!.root
    .findAllByType(TablatureBar)
    .find((entry) => typeof entry.props.onRange === "function")!;
  expect(bar.props.bar).toBe(0);
  expect(bar.props.selected).toMatchObject({ tick: 0 });
  await press(screen!, "TabAddNote");
  expect(updates.at(-1)!.notes).toContainEqual({
    string: 5,
    fret: 0,
    tick: 0,
    duration: 24
  });
});

test("pausing just after a bar boundary follows the final transport position", async () => {
  const transport = mockTransport({ ...example, barCount: 3 });
  await act(async () => {
    screen = Renderer.create(
      <TablaturePanel
        {...props({ ...transport, status: "playing", tick: 95 })}
      />
    );
  });
  await act(async () => {
    screen!.update(<TablaturePanel {...props({ ...transport, tick: 97 })} />);
  });
  await press(screen!, "TabFullView");
  const bar = screen!.root
    .findAllByType(TablatureBar)
    .find(
      (entry) =>
        typeof entry.props.onRange === "function" &&
        entry.props.fromTick <= 96 &&
        entry.props.toTick > 96
    )!;
  expect(
    screen!.root
      .findAllByType(TablatureBar)
      .some(
        (node) =>
          typeof node.props.onRange === "function" &&
          node.props.bar <= 1 &&
          node.props.bar + node.props.barCount > 1
      )
  ).toBe(true);
  expect(bar.props.selected).toMatchObject({ tick: 96 });
});

test("a triplet insertion cursor remains visible between the selected grid positions", async () => {
  await editable();
  await press(screen!, 'TabDurationChoice:{"denominator":8}');
  await press(screen!, "TabTriplet");
  await press(screen!, "TabAddNote");
  await press(screen!, "TabNextPosition");
  const cursor = button(
    screen!,
    'TabEmptyCell:{"string":1,"bar":1,"beat":1.33}'
  );
  expect(cursor).toBeDefined();
  expect(cursor.props.accessibilityState.selected).toBe(true);
});

test("the fret keypad provides a direct advance button alongside the separate marks layout", async () => {
  await editable();
  expect(button(screen!, "TabKeypadFrets")).toBeUndefined();
  expect(button(screen!, "TabKeypadMarks")).toBeUndefined();
  await press(screen!, 'TabEmptyCell:{"string":1,"bar":1,"beat":1}');
  expect(button(screen!, "TabFret: 8")).toBeDefined();
  expect(button(screen!, "TabNextPosition")).toBeDefined();
  await press(screen!, "TabKeypadMarks");
  expect(button(screen!, "TabFret: 8")).toBeUndefined();
  expect(button(screen!, "TabNextPosition")).toBeDefined();
  await press(screen!, "TabString ↓");
  await press(screen!, "TabKeypadFrets");
  expect(
    button(screen!, 'TabEmptyCell:{"string":2,"bar":1,"beat":1}').props
      .accessibilityState.selected
  ).toBe(true);
  await press(screen!, "TabHideKeypad");
  expect(button(screen!, "TabKeypadFrets")).toBeUndefined();
  expect(button(screen!, "TabKeypadMarks")).toBeUndefined();
});

test("playing locks note editing but preserves pause, rewind and the loop switch", async () => {
  const transport = { ...mockTransport(), canUndo: true };
  const value = props(transport);
  await act(async () => {
    screen = Renderer.create(<TablaturePanel {...value} />);
  });
  await pressNote(1, 7);
  await press(screen!, "TabKeypadMarks");
  await act(async () =>
    screen!.update(
      <TablaturePanel
        {...value}
        transport={{ ...transport, status: "playing", tick: 96 }}
      />
    )
  );
  for (const label of ["TabUndo", "TabQuarterTempo", "TabNextPosition"])
    expect(button(screen!, label).props.disabled).toBe(true);
  expect(button(screen!, "Pause").props.disabled).not.toBe(true);
  expect(button(screen!, "TabRewind").props.disabled).not.toBe(true);
  await press(screen!, "TabLoopShort");
  expect(transport.setLoop).toHaveBeenCalledWith(true);
  expect(transport.setTab).not.toHaveBeenCalled();
});

test.each([
  [40, 40],
  [133.345, 133],
  [133.64, 134]
])("compact playback metadata rounds %f BPM to %i", async (bpm, displayed) => {
  const transport = {
    ...mockTransport({ ...example, tempo: bpm }),
    practiceBpm: bpm,
    speed: 0.5
  };
  await act(async () => {
    screen = Renderer.create(<TablaturePanel {...props(transport)} />);
  });
  expect(
    screen!.root.findAll(
      (node) => node.props.children === `${displayed} ♩ BPM · 4/4`
    ).length
  ).toBeGreaterThan(0);
  await press(screen!, "TabFullView");
  const { ValueWheel } = require("../src/components/value-wheel");
  expect(screen!.root.findByType(ValueWheel).props.value).toBe(displayed);
  expect(transport.tab.tempo).toBe(bpm);
  expect(transport.setTab).not.toHaveBeenCalled();
});

test("loop toggle keeps practice trainer settings and tempo unchanged", async () => {
  const transport = mockTransport();
  transport.practice.trainer.enabled = true;
  await act(async () => {
    screen = Renderer.create(<TablaturePanel {...props(transport)} />);
  });
  await press(screen!, "TabFullView");
  await press(screen!, "TabLoopShort");
  expect(transport.setLoop).toHaveBeenCalledWith(true);
  expect(transport.setTab).not.toHaveBeenCalled();
  expect(transport.setPractice).not.toHaveBeenCalled();
});

test("deleting a retrigger cannot revive an earlier hidden sustain across a rest", async () => {
  const initial = normalizeTablature({
    ...emptyTablature(),
    notes: [
      { string: 5, fret: 3, tick: 0, duration: 96 },
      { string: 5, fret: 7, tick: 24, duration: 12 }
    ],
    rests: [{ tick: 36, duration: 12 }]
  })!;
  const { updates } = await editable(initial);
  await pressNote(1, 7);
  await press(screen!, "TabDeleteNote");
  expect(updates).toHaveLength(1);
  expect(updates[0].notes).toEqual([
    { string: 5, fret: 3, tick: 0, duration: 24 }
  ]);
  expect(updates[0].rests).toEqual(initial.rests);
  expect(updates[0].emptyPositions).toEqual([
    { string: 5, tick: 24, duration: 12 }
  ]);
});

test("adding a pitch on another string does not revive the earlier sustain", async () => {
  const initial = normalizeTablature({
    ...emptyTablature(),
    notes: [
      { string: 5, fret: 3, tick: 0, duration: 96 },
      { string: 5, fret: 7, tick: 24, duration: 12 }
    ],
    rests: [{ tick: 36, duration: 12 }]
  })!;
  const { updates } = await editable(initial);
  await pressNote(1, 7);
  await press(screen!, "TabString ↓");
  await press(screen!, "TabFret: 7");
  expect(updates.at(-1)?.notes.find((n) => n.tick === 0)?.duration).toBe(24);
  expect(updates.at(-1)?.rests).toEqual(initial.rests);
});

test("an empty editor composes a note and a silent rest without virtual guitar touches", async () => {
  const { updates } = await editable();
  await press(screen!, 'TabDurationChoice:{"denominator":8}');
  await press(screen!, "TabFret: 2");
  expect(updates.at(-1)!.notes).toEqual([
    { string: 5, fret: 2, tick: 0, duration: 12 }
  ]);
  await press(screen!, "TabNextPosition");
  await press(screen!, "TabAddRest");
  expect(updates.at(-1)!.rests).toEqual([{ tick: 12, duration: 12 }]);
  expect(mockPreview).toHaveBeenCalledTimes(1);
  expect(mockPreview).toHaveBeenCalledWith([
    {
      string: 5,
      fret: 2,
      tick: 0,
      duration: 12
    }
  ]);
  expect(button(screen!, "TabSave").props.disabled).toBe(false);
  expect(button(screen!, "TabPlay").props.disabled).toBe(false);
});

test("chord entry stays at one onset when advance is off and another string is chosen", async () => {
  const { updates } = await editable();
  await press(screen!, "TabAddNote");
  await press(screen!, 'TabEmptyCell:{"string":2,"bar":1,"beat":1}');
  await press(screen!, "TabAddNote");
  expect(updates.at(-1)!.notes).toEqual([
    { string: 4, fret: 0, tick: 0, duration: 24 },
    { string: 5, fret: 0, tick: 0, duration: 24 }
  ]);
});

test("selected notes support dotted values and triplets", async () => {
  const { updates } = await editable(example);
  await pressNote(1, 7);
  await press(screen!, 'TabDurationChoice:{"denominator":8}');
  await press(screen!, "TabDotted");
  expect(updates.at(-1)!.notes.find((note) => note.fret === 7)?.duration).toBe(
    18
  );
  await press(screen!, "TabTriplet");
  expect(updates.at(-1)!.notes.find((note) => note.fret === 7)?.duration).toBe(
    8
  );
});

test("a conflicting rest does not erase or truncate a sounding note", async () => {
  const initial = normalizeTablature({
    ...emptyTablature(),
    notes: [{ string: 5, fret: 3, tick: 0, duration: 24 }]
  })!;
  const { updates } = await editable(initial);
  await press(screen!, 'TabEmptyCell:{"string":2,"bar":1,"beat":1}');
  await press(screen!, "TabAddRest");
  expect(updates).toHaveLength(0);
  expect(mockPreview).not.toHaveBeenCalled();
  expect(
    screen!.root
      .findAllByType(Text)
      .some((text) => text.props.children === "TabRestCollision")
  ).toBe(true);
});

test("four quarters fill a bar and advancing past the final position appends exactly one bar", async () => {
  const { updates } = await editable();
  for (let i = 0; i < 4; i++) {
    await press(screen!, "TabFret: 0");
    if (i < 3) await press(screen!, "TabNextPosition");
  }
  expect(updates.at(-1)?.notes.map((n) => n.tick)).toEqual([0, 24, 48, 72]);
  expect(updates.at(-1)?.barCount).toBe(1);
  await press(screen!, "TabNextPosition");
  expect(updates.at(-1)?.barCount).toBe(2);
  await press(screen!, "TabFret: 0");
  expect(updates.at(-1)?.notes.at(-1)?.tick).toBe(96);
});

test("context duplication preserves pitches and inserts after the selected note", async () => {
  const initial = normalizeTablature({
    ...emptyTablature(),
    notes: [{ string: 5, fret: 3, tick: 0, duration: 24 }]
  })!;
  const { updates } = await editable(initial);
  await pressNote(1, 3);
  await press(screen!, "TabDuplicateNotes");
  expect(updates.at(-1)?.notes).toEqual([
    initial.notes[0],
    { string: 5, fret: 3, tick: 24, duration: 24 }
  ]);
  await press(screen!, "TabDeleteNote");
  expect(updates.at(-1)?.notes).toEqual(initial.notes);
  expect(updates.at(-1)?.rests).toEqual([]);
  expect(updates.at(-1)?.emptyPositions).toEqual([
    { string: 5, tick: 24, duration: 24 }
  ]);
});

test("context actions use the whole chord and only the tapped fret gets the focus outline", async () => {
  const bass = { string: 1, fret: 5, tick: 0, duration: 24 };
  const treble = { string: 5, fret: 7, tick: 0, duration: 12 };
  const { updates } = await editable({
    ...emptyTablature(),
    notes: [bass, treble]
  });
  const openChordMenu = () =>
    act(async () =>
      screen!.root
        .findAllByType(TablatureBar)
        .find((row) => row.props.onNoteLongPress)!
        .props.onNoteLongPress(treble)
    );
  await openChordMenu();
  expect(
    screen!.root.findAllByProps({ testID: "tab-fret-focus-0-5" }).length
  ).toBeGreaterThan(0);
  expect(
    screen!.root.findAllByProps({ testID: "tab-fret-focus-0-1" })
  ).toHaveLength(0);
  await press(screen!, "TabDuplicateNotes");
  expect(updates.at(-1)?.notes).toEqual([
    bass,
    treble,
    { ...bass, tick: 24 },
    { ...treble, tick: 24 }
  ]);
  await openChordMenu();
  await press(screen!, "TabCutNotes");
  expect(updates.at(-1)?.notes).toEqual([
    { ...bass, tick: 24 },
    { ...treble, tick: 24 }
  ]);
  await press(screen!, 'TabEmptyCell:{"string":3,"bar":1,"beat":1}');
  await press(screen!, "TabPasteNotes");
  expect(updates.at(-1)?.notes).toEqual([
    bass,
    treble,
    { ...bass, tick: 24 },
    { ...treble, tick: 24 }
  ]);
});

test("changing to half-note beats keeps the cursor on the retimed note", async () => {
  const { base, updates } = await editable(normalizeTablature({
    version: 3, tempo: 120, beatsPerBar: 4,
    grid: [{ numerator: 4, denominator: 4, beats: [0, 0.4, 1.2, 1.8, 2.4] }],
    notes: [{ string: 5, fret: 4, tick: 24, duration: 24 }]
  })!);
  await pressNote(1, 4);
  await press(screen!, 'TabMeterValue:{"beats":2,"unit":2}');
  await press(screen!, "Apply");
  expect(updates.at(-1)?.notes[0].tick).toBe(16);
  expect(base.seek).toHaveBeenLastCalledWith(16);
});

test("changing a shared meter keeps all parts and the current musical position", async () => {
  const first = { string: 5, fret: 4, tick: 90, duration: 12 };
  const second = { ...first, fret: 7 };
  const part = { ...emptyTablature(80, 3), barCount: 4 };
  const { base, updates } = await editable({
    ...part,
    notes: [first],
    tracks: [{ ...part, notes: [second] }]
  });
  await pressNote(1, 4);
  await press(screen!, 'TabMeterValue:{"beats":4,"unit":4}');
  await press(screen!, "Apply");
  expect(updates.at(-1)).toMatchObject({
    barCount: 3,
    notes: [first],
    tracks: [{ barCount: 3, notes: [second] }]
  });
  expect(base.seek).toHaveBeenLastCalledWith(90);
});

test("an incompatible meter explains overlapping repeats inside its picker and allows retry", async () => {
  const { Sheet } = require("../src/screens/song/tools");
  const { updates } = await editable({
    ...example,
    repeats: [
      { startBar: 0, endBar: 0 },
      { startBar: 1, endBar: 1 }
    ]
  });
  await press(screen!, 'TabMeterValue:{"beats":6,"unit":8}');
  await press(screen!, "Apply");
  expect(updates).toHaveLength(0);
  expect(
    screen!.root
      .findAllByType(Sheet)
      .some((sheet) =>
        sheet
          .findAllByType(Text)
          .some((text) => text.props.children === "TabRepeatOverlap")
      )
  ).toBe(true);
  await press(screen!, 'TabMeterValue:{"beats":2,"unit":4}');
  await press(screen!, "Apply");
  expect(updates.at(-1)?.repeats).toEqual([
    { startBar: 0, endBar: 1 },
    { startBar: 2, endBar: 3 }
  ]);
});

test("time signature changes are applied explicitly from the note palette", async () => {
  const { updates } = await editable(example);
  await press(screen!, 'TabMeterValue:{"beats":6,"unit":8}');
  expect(updates).toHaveLength(0);
  await press(screen!, "Apply");
  expect(updates.at(-1)).toMatchObject({
    beatUnit: 8,
    beatsPerBar: 6,
    barCount: 3,
    notes: example.notes
  });
  expect(button(screen!, "TabQuarterTempo")).toBeDefined();
});

test("history controls are in the header and editing is locked while recording", async () => {
  const transport = { ...mockTransport(), canUndo: true, canRedo: true };
  const value = props(transport);
  await act(async () => {
    screen = Renderer.create(<TablaturePanel {...value} />);
  });
  await press(screen!, "TabFullView");
  await press(screen!, "TabUndo");
  await press(screen!, "TabRedo");
  expect(transport.undo).toHaveBeenCalledTimes(1);
  expect(transport.redo).toHaveBeenCalledTimes(1);
  await press(screen!, "TabKeypadMarks");
  await act(async () =>
    screen!.update(
      <TablaturePanel
        {...value}
        transport={{ ...transport, status: "recording" }}
      />
    )
  );
  for (const label of [
    "TabUndo",
    "TabRedo",
    "TabNextPosition",
    "TabQuarterTempo"
  ])
    expect(button(screen!, label).props.disabled).toBe(true);
  await press(screen!, "TabActionsMenu");
  expect(button(screen!, "TabStopRecording").props.disabled).not.toBe(true);
});

test("draft hydration disables opening, editing, recording, saving and playback", async () => {
  const value = props();
  await act(async () => {
    screen = Renderer.create(<TablaturePanel {...value} disabled />);
  });
  for (const label of [
    "TabOpen",
    "TabFullView",
    "TabRecord",
    "TabSave",
    "TabPlay"
  ])
    expect(button(screen!, label).props.disabled).toBe(true);
});

test.each([320, 390, 430])(
  "recognized sixteenth gaps appear on the staff at width %i without editing the song",
  async (width) => {
    const tab = normalizeTablature({
      ...emptyTablature(),
      version: 3,
      grid: [0, 1].map((i) => ({
        tick: i * 96,
        numerator: 4,
        denominator: 4,
        beats: [0, 1, 2, 3, 4].map((beat) => i * 4 + beat)
      })),
      notes: Array.from({ length: 32 }, (_, i) => ({
        string: i % 6,
        fret: 3,
        tick: i * 6,
        duration: 6,
        attackSeconds: i / 4,
        techniques: ["letRing"]
      })).filter((n) => ![90, 102, 138].includes(n.tick))
    })!;
    const before = JSON.stringify(tab);
    await act(async () => {
      screen = Renderer.create(
        <TablatureBar
          tab={tab}
          bar={0}
          barCount={2}
          scoreBars={2}
          initialWidth={width}
          notation
          compact
          tick={0}
          onCell={jest.fn()}
        />
      );
    });
    expect(
      screen!.root
        .findAllByType(Path)
        .filter((node) => node.props.d === notationSymbols.glyphs.rest16)
    ).toHaveLength(3);
    expect(
      screen!.root.findAll((node) =>
        node.props.testID?.startsWith("tab-invalid-duration-")
      )
    ).toHaveLength(0);
    expect(JSON.stringify(tab)).toBe(before);
  }
);

test("sustained notes and rests remain visible and selectable in subsequent bars", async () => {
  const tab = normalizeTablature({
    ...emptyTablature(80, 6, 8),
    notes: [{ string: 5, fret: 7, tick: 60, duration: 24 }],
    rests: [{ tick: 96, duration: 72 }]
  })!;
  const onNote = jest.fn();
  const onRest = jest.fn();
  await act(async () => {
    screen = Renderer.create(
      <TablatureBar
        tab={tab}
        bar={1}
        tick={72}
        onNote={onNote}
        onRest={onRest}
      />
    );
  });
  const continuedNote = screen!.root
    .findAll((node) => typeof node.props.onPress === "function")
    .find((node) =>
      node.props.accessibilityLabel?.startsWith(
        "TabContinuation, TabNoteDescription"
      )
    )!;
  expect(continuedNote).toBeDefined();
  await act(async () => continuedNote.props.onPress());
  expect(onNote).toHaveBeenCalledWith(tab.notes[0]);
  await act(async () => {
    screen!.update(
      <TablatureBar
        tab={tab}
        bar={2}
        tick={144}
        onNote={onNote}
        onRest={onRest}
      />
    );
  });
  const continuedRest = screen!.root
    .findAll((node) => typeof node.props.onPress === "function")
    .find((node) =>
      node.props.accessibilityLabel?.startsWith(
        "TabContinuation, TabRestDescription"
      )
    )!;
  expect(continuedRest).toBeDefined();
  await act(async () => continuedRest.props.onPress());
  expect(onRest).toHaveBeenCalledWith(tab.rests![0]);
});

test.each([undefined, 2])(
  "a reattacked string stops the old note on later staves (scoreBars %s)",
  async (scoreBars) => {
    const tab = normalizeTablature({
      ...emptyTablature(80, 6, 8),
      notes: [
        { string: 5, fret: 7, tick: 0, duration: 144 },
        { string: 5, fret: 9, tick: 60, duration: 6 }
      ]
    })!;
    await act(async () => {
      screen = Renderer.create(
        <TablatureBar
          tab={tab}
          bar={1}
          scoreBars={scoreBars}
          tick={72}
          onNote={jest.fn()}
        />
      );
    });
    expect(
      screen!.root.findAll((node) => typeof node.props.onPress === "function")
    ).toHaveLength(0);
  }
);

test("a fret entered in an imported tuning sounds after the edited score is published", async () => {
  const realHook = jest
    .spyOn(audition, "useTablaturePreview")
    .mockImplementation(
      jest.requireActual<typeof audition>(
        "../src/screens/play/use-tablature-preview"
      ).useTablaturePreview
    );
  const support = performanceAudio.preparedFingeringSupported;
  const probe = jest.mocked(performanceAudio.prepareFingering);
  let transport!: ReturnType<typeof useTablature>;
  function Editor() {
    transport = useTablature(true, () => {}, false);
    return <TablaturePanel {...props(transport)} standalone />;
  }
  try {
    performanceAudio.preparedFingeringSupported = true;
    await act(async () => {
      screen = Renderer.create(<Editor />);
    });
    const tuning = [38, 45, 50, 55, 59, 64];
    await act(async () => {
      transport.replaceTab({ ...emptyTablature(), tuning });
    });
    await press(screen!, 'TabEmptyCell:{"string":6,"bar":1,"beat":1}');
    let answer!: (ready: boolean) => void;
    probe.mockReturnValueOnce(
      new Promise((resolve) => {
        answer = resolve;
      })
    );
    jest.mocked(performanceAudio.guitarString).mockClear();
    await press(screen!, "TabFret: 7");
    expect(transport.tab.notes[0]).toMatchObject({ string: 0, fret: 7 });
    expect(transport.tab.tuning).toEqual(tuning);
    expect(performanceAudio.guitarString).not.toHaveBeenCalled();
    expect(probe).toHaveBeenCalledWith("440:45:string0", "");
    await act(async () => answer(true));
    expect(performanceAudio.guitarString).toHaveBeenLastCalledWith(
      "440:45:string0",
      0
    );

    const key = button(screen!, "TabFret: 3");
    jest.mocked(performanceAudio.guitarString).mockClear();
    probe.mockClear();
    await act(async () => key.props.onPressIn());
    expect(probe).toHaveBeenCalledWith("440:41:string0", "");
    expect(performanceAudio.guitarString).not.toHaveBeenCalled();
    await act(async () => {
      key.props.onPressOut();
      key.props.onPress();
      expect(performanceAudio.guitarString).toHaveBeenCalledWith(
        "440:41:string0",
        0
      );
    });
    expect(probe).toHaveBeenCalledTimes(1);
    expect(transport.tab.notes[0].fret).toBe(3);
  } finally {
    realHook.mockRestore();
    performanceAudio.preparedFingeringSupported = support;
  }
});

test("a keypad edit validates the entire score once and participates in undo and redo", async () => {
  let transport!: ReturnType<typeof useTablature>;
  function Editor() {
    transport = useTablature(true, () => {}, false);
    return <TablaturePanel {...props(transport)} standalone />;
  }
  await act(async () => {
    screen = Renderer.create(<Editor />);
  });
  await press(screen!, 'TabEmptyCell:{"string":1,"bar":1,"beat":1}');
  const validation = jest.spyOn(score, "normalizeTablature");
  try {
    await press(screen!, "TabFret: 7");
    expect(validation).toHaveBeenCalledTimes(1);
    const saved = transport.tab;
    expect(saved.notes[0]).toMatchObject({ string: 5, tick: 0, fret: 7 });
    await act(async () => transport.undo());
    expect(transport.tab.notes).toHaveLength(0);
    await act(async () => transport.redo());
    expect(transport.tab).toBe(saved);
    expect(validation).toHaveBeenCalledTimes(1);
    await act(async () => {
      expect(
        transport.commitEditorTab({ ...saved, beatsPerBar: 0 })
      ).toBeUndefined();
    });
    expect(transport.tab).toBe(saved);
    expect(transport.error).toBeNull();
    await act(async () => {
      expect(transport.setTab({ ...saved, beatsPerBar: 0 })).toBe(false);
    });
    expect(transport.tab).toBe(saved);
    expect(transport.error).toBe("TabInvalidData");
  } finally {
    validation.mockRestore();
  }
});

test("typing a fret preserves the neighboring staff and the current scroll position", async () => {
  const scroll = jest
    .spyOn(VirtualizedList.prototype, "scrollToIndex")
    .mockImplementation(() => {});
  try {
    const tab = normalizeTablature({
      ...emptyTablature(),
      notes: Array.from({ length: 64 }, (_, i) => ({
        tick: i * 6,
        string: i % 6,
        fret: i % 13,
        duration: 24
      }))
    })!;
    const { updates } = await editable(tab);
    const row = (start: number) =>
      screen!.root
        .findAllByType(TablatureBar)
        .find((node) => node.props.fromTick === start)!;
    const stringStyle = () =>
      row(96)
        .findAllByType(View)
        .find((node) => node.props.testID === "tablature-string-0")!.props
        .style;
    const previous = stringStyle();
    const note = row(0).findAll(
      (node) =>
        typeof node.props.onPress === "function" &&
        node.props.accessibilityLabel?.startsWith("TabNoteDescription:")
    )[0];
    await act(async () => note.props.onPress());
    scroll.mockClear();
    await press(screen!, "TabFret: 8");
    expect(
      updates
        .at(-1)
        ?.notes.some(
          (note) => note.tick === 30 && note.string === 5 && note.fret === 8
        )
    ).toBe(true);
    expect(stringStyle()).toBe(previous);
    expect(scroll).not.toHaveBeenCalled();
  } finally {
    scroll.mockRestore();
  }
});

test.each([true, false])(
  "all six string rules retain their centers and exact fret clearances (notation %s)",
  async (notation) => {
    const scale = 1.25;
    const tab = normalizeTablature({
      ...emptyTablature(),
      version: 3,
      notes: [
        { string: 5, tick: 0, fret: 7, duration: 24, voice: 1 },
        { string: 4, tick: 0, fret: 12, duration: 24, voice: 2 },
        {
          string: 3,
          tick: 48,
          fret: 5,
          duration: 24,
          accent: "ghost",
          voice: 1
        }
      ]
    })!;
    const onNote = jest.fn();
    await act(async () => {
      screen = Renderer.create(
        <TablatureBar
          tab={tab}
          bar={0}
          tick={0}
          readingScale={scale}
          readOnly
          notation={notation}
          onSeek={onNote}
          initialWidth={391}
        />
      );
    });
    for (let string = 0; string < 6; string++) {
      const row = screen!.root
        .findAllByType(View)
        .find((node) => node.props.testID === `tablature-string-${string}`)!;
      const height = StyleSheet.flatten(row.props.style).height;
      const cells = row
        .findAllByType(View)
        .map((node) => StyleSheet.flatten(node.props.style))
        .filter((style) => style?.height === "100%" && style.width);
      const labelWidth = (28 + (notation ? 18 : 0)) * scale;
      const cell = (391 - labelWidth) / 4;
      expect(cells.map((item) => [item.start, item.width])).toEqual(
        string < 3 ? [] : [[string === 3 ? 2 * cell : 0, cell]]
      );
      const wires = row
        .findAllByType(View)
        .filter((node) => node.props.pointerEvents === "none")
        .map((node) => StyleSheet.flatten(node.props.style))
        .filter((style) => style?.backgroundColor === palette.paper.line);
      const onset = string === 3 ? 2 : 0,
        gap = notation && string >= 3 ? (string === 5 ? 12 : 21) * scale : 0;
      const center = (onset + 0.5) * cell;
      const expected = gap
        ? [
            [0, center - gap / 2],
            [center + gap / 2, 4 * cell]
          ]
        : [[0, 4 * cell]];
      expect(
        wires.map((style) => [style.start, style.start + style.width])
      ).toEqual(expected);
      expect(
        wires.every(
          (style) => style.height === 1 && style.top === (height - 1) / 2
        )
      ).toBe(true);
    }
    for (const [string, fret, tick] of [
      [1, 7, 0],
      [2, 12, 0],
      [3, 5, 48]
    ]) {
      const target = screen!.root.findAll(
        (node) =>
          typeof node.props.onPress === "function" &&
          node.props.accessibilityLabel?.includes(
            `"string":${string},"fret":${fret}`
          )
      )[0];
      expect(target).toBeDefined();
      await act(async () => target.props.onPress());
      expect(onNote).toHaveBeenLastCalledWith(tick);
    }
  }
);

test("the first editor frame has spaced hit targets and adjusts to the measured safe area", async () => {
  await act(async () => {
    screen = Renderer.create(<TablaturePanel {...props()} standalone />);
  });
  expect(screen!.root.findByType(Modal).props.animationType).toBe("none");
  const row = screen!.root.findAllByType(TablatureBar)[0];
  const cellWidth = () =>
    StyleSheet.flatten(
      row.findAll(
        (node) =>
          typeof node.props.onPress === "function" &&
          node.props.accessibilityLabel?.startsWith("TabEmptyCell")
      )[0].props.style
    ).width;
  const initial = cellWidth();
  expect(initial).toBeGreaterThan(10);
  const staff = row.findAllByType(View).find((node) => node.props.onLayout)!;
  await act(async () =>
    staff.props.onLayout({ nativeEvent: { layout: { width: 300 } } })
  );
  expect(cellWidth()).toBeLessThan(initial);
  expect(cellWidth()).toBeGreaterThan(1);
});

test("full-view playback follows its cursor instead of retaining the selected edit position", async () => {
  const transport = mockTransport();
  const value = props(transport);
  await act(async () => {
    screen = Renderer.create(<TablaturePanel {...value} />);
  });
  await press(screen!, "TabFullView");
  const staff = () =>
    screen!.root
      .findAllByType(TablatureBar)
      .find((node) => typeof node.props.onRange === "function")!;
  expect(staff().props.selected).not.toBeNull();
  await act(async () => {
    screen!.update(
      <TablaturePanel
        {...value}
        transport={{ ...transport, status: "playing", tick: 96 }}
      />
    );
  });
  expect(staff().props.selected).toBeNull();
  expect(staff().props.selectedRest).toBeNull();
  expect(
    screen!.root
      .findAllByType(TablatureBar)
      .some(
        (node) =>
          typeof node.props.onRange === "function" &&
          node.props.bar <= 1 &&
          node.props.bar + node.props.barCount > 1
      )
  ).toBe(true);
});

test.each([false, true])(
  "system text enlargement scales the %s compact staff geometry",
  async (compact) => {
    await act(async () => {
      screen = Renderer.create(
        <TablatureBar
          tab={example}
          bar={0}
          tick={0}
          compact={compact}
          onNote={jest.fn()}
        />
      );
    });
    const rowHeight = () =>
      StyleSheet.flatten(
        screen!.root
          .findAllByType(View)
          .find((node) => node.props.testID === "tablature-string-5")!.props
          .style
      ).height;
    const normal = rowHeight();
    jest
      .mocked(useWindowDimensions)
      .mockReturnValue({ width: 390, height: 844, scale: 1, fontScale: 2 });
    await act(async () => {
      screen!.update(
        <TablatureBar
          tab={example}
          bar={0}
          tick={0}
          compact={compact}
          onNote={jest.fn()}
        />
      );
    });
    expect(rowHeight()).toBe(normal * 2);
  }
);

test("moving the insertion cursor and grid does not reread offscreen score notes", async () => {
  const tab = normalizeTablature({
    ...emptyTablature(),
    notes: Array.from({ length: TAB_MAX_NOTES }, (_, index) => ({
      string: index % 2,
      fret: 0,
      tick: Math.floor(index / 2) * 6,
      duration: 6
    }))
  })!;
  let reads = 0;
  for (const note of tab.notes.slice(100)) {
    const tick = note.tick;
    Object.defineProperty(note, "tick", {
      get: () => {
        reads++;
        return tick;
      }
    });
  }
  const onCell = jest.fn();
  await act(async () => {
    screen = Renderer.create(
      <TablatureBar tab={tab} bar={0} tick={0} onCell={onCell} grid={6} />
    );
  });
  reads = 0;
  await act(async () => {
    screen!.update(
      <TablatureBar
        tab={tab}
        bar={0}
        tick={0}
        onCell={onCell}
        grid={12}
        selected={{ string: 5, tick: 3 }}
      />
    );
  });
  expect(
    button(screen!, 'TabEmptyCell:{"string":1,"bar":1,"beat":1.13}').props
      .accessibilityState.selected
  ).toBe(true);
  expect(reads).toBe(0);
});

test("the rhythm staff groups chord tones and beams contiguous eighths within a beat", async () => {
  const tab = normalizeTablature({
    ...emptyTablature(),
    notes: [
      { string: 5, fret: 0, tick: 0, duration: 24 },
      { string: 4, fret: 2, tick: 0, duration: 24 },
      { string: 5, fret: 3, tick: 24, duration: 12 },
      { string: 5, fret: 5, tick: 36, duration: 12 }
    ],
    rests: [{ tick: 48, duration: 24 }]
  })!;
  await act(async () => {
    screen = Renderer.create(<TablatureBar tab={tab} bar={0} tick={0} />);
  });
  const events = screen!.root
    .findAllByType(G)
    .filter((node) => node.props.testID?.startsWith("tab-rhythm-event"));
  expect(events.map((node) => node.props.testID)).toEqual([
    "tab-rhythm-event-0-1-24",
    "tab-rhythm-event-24-1-12",
    "tab-rhythm-event-36-1-12"
  ]);
  expect(
    screen!.root
      .findAllByType(Path)
      .filter((node) => node.props.testID === "tab-rhythm-beam-24-36-0")
  ).toHaveLength(1);
  expect(
    screen!.root
      .findAllByType(Path)
      .filter((node) => node.props.testID === "tab-rhythm-beam-0-24-0")
  ).toHaveLength(0);
  expect(
    button(screen!, 'TabRestDescription:{"bar":1,"beat":3,"duration":"1/4"}')
  ).toBeDefined();
});

test("adjacent pitches at the same onset have distinct heads and share a stem", async () => {
  const tab = normalizeTablature({
    ...emptyTablature(),
    notes: [
      { string: 5, fret: 0, tick: 0, duration: 12 },
      { string: 4, fret: 3, tick: 0, duration: 12 }
    ]
  })!;
  await act(async () => {
    screen = Renderer.create(
      <TablatureBar tab={tab} bar={0} tick={0} notation />
    );
  });
  const event = screen!.root
    .findAllByType(G)
    .find((node) => node.props.testID === "tab-rhythm-event-0-1-12")!;
  const heads = event
    .findAllByType(Ellipse)
    .filter((node) => node.props.transform?.startsWith("rotate"));
  expect(heads).toHaveLength(2);
  expect(heads[0].props.cx).not.toEqual(heads[1].props.cx);
  expect(
    event
      .findAllByType(Path)
      .filter((node) => node.props.testID === "tab-rhythm-stem-0-1")
  ).toHaveLength(1);
});

test.each([[18, 1], [2.625, 2]])("adjacent pitches of duration %f have distinct rows of dots", async (duration, count) => {
  const tab = normalizeTablature({
    ...emptyTablature(),
    version: 3,
    notes: [
      { string: 5, fret: 0, tick: 0, duration },
      { string: 4, fret: 3, tick: 0, duration }
    ]
  })!;
  await act(async () => {
    screen = Renderer.create(<TablatureBar tab={tab} bar={0} tick={0} notation />);
  });
  const ellipses = screen!.root.findAllByType(Ellipse);
  const heads = ellipses.filter(node => node.props.transform);
  const dots = ellipses.filter(node => node.props.testID?.startsWith("tab-augmentation-dot-"));
  expect(dots).toHaveLength(count * 2);
  expect(new Set(dots.map(dot => dot.props.cy)).size).toBe(2);
  expect(new Set(dots.map(dot => dot.props.cx)).size).toBe(count);
  expect(Math.min(...dots.map(dot => dot.props.cx))).toBeGreaterThan(Math.max(...heads.map(head => head.props.cx)));
});

test.each([[375,true], [393,true], [430,true], [375,false], [393,false], [430,false]] as const)("chord labels can span blank columns but stop before the next label at %i, notation %s", async (width, notation) => {
  const tab = normalizeTablature({
    ...emptyTablature(), barCount: 3,
    chords: [{ tick: 96, name: "F#sus4" }, { tick: 144, name: "G7" }],
    notes: [96, 144].flatMap(tick => [0, 4, 5].map(string => ({ string, fret: 3, tick, duration: 24 })))
  })!;
  await act(async () => {
    screen = Renderer.create(<TablatureBar tab={tab} bar={0} barCount={3} tick={0} grid={24}
      initialWidth={width - 16} notation={notation} compact onCell={jest.fn()} />);
  });
  const cell = (name: string) => {
    let node = screen!.root.findAllByType(Text).find(n => n.props.children === name)!;
    while (node.type !== View) node = node.parent!;
    return StyleSheet.flatten(node.props.style);
  };
  expect(cell("F#sus4").width).toBeGreaterThan(38);
  expect(cell("F#sus4").left + cell("F#sus4").width).toBeLessThanOrEqual(cell("G7").left);
});

test("staff groups harmony directions over a bass but keeps a second chord attack", async () => {
  const tab = normalizeTablature({
    ...emptyTablature(),
    chords: [{ tick: 0, name: "C" }, { tick: 24, name: "C7" }, { tick: 48, name: "G" }],
    notes: [
      ...[0, 48].flatMap(tick => [0, 4, 5].map(string => ({ string, fret: 3, tick, duration: 24 }))),
      { string: 0, fret: 0, tick: 24, duration: 24 }
    ]
  })!;
  const before = JSON.stringify(tab);
  await act(async () => {
    screen = Renderer.create(<TablatureBar tab={tab} bar={0} tick={0} notation />);
  });
  const labels = screen!.root.findAllByType(Text).map(n => n.props.children);
  expect(labels).toEqual(expect.arrayContaining(["C7", "G"]));
  expect(labels).not.toContain("C");
  const stem = (tick: number) => {
    const path = screen!.root.findByProps({ testID: `tab-rhythm-stem-${tick}-1` });
    const [, start, end] = path.props.d.match(/[-\d.]+/g).map(Number);
    return end - start;
  };
  expect(stem(0)).toBeGreaterThan(0);
  expect(stem(24)).toBeLessThan(0);
  expect(stem(48)).toBeGreaterThan(0);
  expect(JSON.stringify(tab)).toBe(before);
});

test("compatibility engraving splits a 21-tick chord into tied 12 and dotted 9", async () => {
  const tab = normalizeTablature({
    ...emptyTablature(),
    notes: [0, 1].map(string => ({ string, fret: 0, tick: 0, duration: 21 }))
  })!;
  await act(async () => {
    screen = Renderer.create(<TablatureBar tab={tab} bar={0} tick={0} notation />);
  });
  const events = screen!.root.findAllByType(G).filter(node => node.props.testID?.startsWith("tab-rhythm-event-"));
  expect(events.map(node => node.props.testID)).toEqual(["tab-rhythm-event-0-1-12", "tab-rhythm-event-12-1-9"]);
  expect(events[1].findAllByType(Ellipse).filter(node => node.props.testID?.startsWith("tab-augmentation-dot-"))).toHaveLength(2);
  expect(screen!.root.findAllByType(Path).filter(node => node.props.testID?.startsWith("tab-notation-tie-0-12-"))).toHaveLength(2);
});

test("a transcribed empty measure centers its implicit rest away from the cursor", async () => {
  const tab = normalizeTablature({
    ...emptyTablature(),
    version: 3,
    grid: [0, 1].map(i => ({
      tick: i * 96, numerator: 4, denominator: 4,
      beats: [0, 1, 2, 3, 4].map(beat => i * 4 + beat)
    })),
    notes: [{ string: 1, fret: 2, tick: 96, duration: 24, attackSeconds: 4 }]
  })!;
  await act(async () => {
    screen = Renderer.create(<TablatureBar tab={tab} bar={0} barCount={2} scoreBars={2} tick={0}
      initialWidth={390} compact notation onCell={jest.fn()} />);
  });
  const rest = screen!.root.findByProps({ testID: "tab-rest-0" }).findByType(Path);
  const [x, , size] = rest.props.transform.match(/[-\d.]+/g).map(Number);
  expect(x + 12 * size).toBeCloseTo(internalBarLines()[0].left / 2);
});

test.each([false, true])("one voice prints sustained chord tones as tied subdivisions, notes only %s", async notesOnly => {
  const tab = normalizeTablature({
    ...emptyTablature(), barCount: 2,
    notes: [24, 42, 48].map((duration, string) => ({ tick: 96, string, fret: 0, duration }))
  })!;
  const before = JSON.stringify(tab);
  await act(async () => {
    screen = Renderer.create(<TablatureBar tab={tab} bar={0} barCount={2} tick={0}
      initialWidth={390} compact notation notesOnly={notesOnly} onCell={jest.fn()} />);
  });
  const events = screen!.root.findAllByType(G).filter(node => node.props.testID?.startsWith("tab-rhythm-event-"));
  expect(events.map(node => node.props.testID)).toEqual([
    "tab-rhythm-event-96-1-24", "tab-rhythm-event-120-1-18", "tab-rhythm-event-138-1-6"
  ]);
  expect(events.map(event => event.findAllByType(Ellipse).filter(n => n.props.transform).length)).toEqual([3, 2, 1]);
  const ids = screen!.root.findAllByType(Path).map(node => node.props.testID);
  expect(ids).toEqual(expect.arrayContaining([
    "tab-notation-tie-96-120-1", "tab-notation-tie-96-120-2", "tab-notation-tie-120-138-2",
    "tab-rhythm-beam-120-138-0", "tab-rhythm-beamlet-138-1-1"
  ]));
  const dots = events[1].findAllByType(Ellipse).filter(node => node.props.testID?.startsWith("tab-augmentation-dot-"));
  expect(dots).toHaveLength(2);
  const rest = screen!.root.findByProps({ testID: "tab-rest-0" }).findByType(Path);
  expect(rest.props.d).toBe(notationSymbols.glyphs.rest1);
  const [x, , size] = rest.props.transform.match(/[-\d.]+/g).map(Number);
  expect(x + 12 * size).toBeCloseTo(internalBarLines()[0].left / 2);
  expect(JSON.stringify(tab)).toBe(before);
});

test.each([1, 2])("the separate tab rhythm rail keeps an eighth flag beside beamed sixteenths in voice %i", async voice => {
  const tab = normalizeTablature({
    ...emptyTablature(),
    notes: [
      { string: 5, fret: 0, tick: 0, duration: 12, voice },
      { string: 0, fret: 0, tick: 0, duration: 6, voice },
      { string: 0, fret: 2, tick: 6, duration: 6, voice }
    ]
  })!;
  await act(async () => {
    screen = Renderer.create(<TablatureBar tab={tab} bar={0} tick={0} readOnly />);
  });
  const flags = (duration: number) => screen!.root.findAllByType(G)
    .find(node => node.props.testID === `tab-rhythm-event-0-${voice}-${duration}`)!
    .findAllByType(Path).filter(node => node.props.d.includes("q") && node.props.fill === "none");
  const beams = screen!.root.findAllByType(Path)
    .filter(node => node.props.testID?.startsWith("tab-rhythm-beam-0-6-"));
  expect(beams).toHaveLength(2);
  expect(flags(6)).toHaveLength(0);
  expect(flags(12)).toHaveLength(1);
});

test.each([false, true])("rhythm engraving preserves different voices and respects beam groups, notation %s", async notation => {
  const tab = normalizeTablature({
    ...emptyTablature(),
    notes: [
      { string: 5, fret: 0, tick: 0, duration: 48, voice: 2 },
      { string: 4, fret: 2, tick: 0, duration: 12 },
      { string: 4, fret: 3, tick: 12, duration: 12 },
      { string: 4, fret: 5, tick: 24, duration: 12 },
      { string: 4, fret: 7, tick: 36, duration: 12 }
    ]
  })!;
  await act(async () => {
    screen = Renderer.create(<TablatureBar tab={tab} bar={0} tick={0} notation={notation} />);
  });
  const events = screen!.root
    .findAllByType(G)
    .filter((node) => node.props.testID?.startsWith("tab-rhythm-event"));
  expect(events).toHaveLength(5);
  expect(events.map(node => node.props.testID)).toContain("tab-rhythm-event-0-2-48");
  const beams = screen!.root
    .findAllByType(Path)
    .filter((node) => node.props.testID?.startsWith("tab-rhythm-beam"));
  expect(beams.map((node) => node.props.testID)).toEqual([
    "tab-rhythm-beam-0-12-0",
    ...(notation ? ["tab-rhythm-beam-12-24-0"] : []),
    "tab-rhythm-beam-24-36-0"
  ]);
});

test.each([false, true])(
  "a held open string ties across a line break and within one row (explicit %s)",
  async (explicit) => {
    const tab = normalizeTablature({
      ...emptyTablature(),
      version: 3,
      grid: [0, 1].map((i) => ({
        tick: i * 96,
        numerator: 4,
        denominator: 4,
        beats: [0, 1, 2, 3, 4].map((beat) => i * 4 + beat)
      })),
      notes: [
        {
          string: 2,
          fret: 0,
          tick: 90,
          duration: explicit ? 6 : 12,
          tie: explicit,
          attackSeconds: 3.75
        },
        { string: 1, fret: 5, tick: 90, duration: 6 },
        ...(explicit ? [{ string: 2, fret: 0, tick: 96, duration: 6 }] : []),
        { string: 3, fret: 1, tick: 96, duration: 6 }
      ]
    })!;
    const row = (bar: number, count = 1) => (
      <TablatureBar
        tab={tab}
        scoreBars={2}
        bar={bar}
        barCount={count}
        tick={-1}
        initialWidth={360}
        compact
        notation
        onCell={jest.fn()}
      />
    );
    const ties = () =>
      screen!.root
        .findAllByType(Path)
        .map((n) => n.props.testID)
        .filter((id) => id?.startsWith("tab-notation-tie-"));
    await act(async () => {
      screen = Renderer.create(row(0));
    });
    expect(ties()).toEqual(["tab-notation-tie-90-96-2"]);
    expect(
      screen!.root.findAllByProps({ testID: "tab-invalid-duration-0" })
    ).toHaveLength(0);
    await act(async () => {
      screen!.update(row(1));
    });
    expect(ties()).toEqual(["tab-notation-tie-in-96-2"]);
    expect(
      screen!.root.findAllByProps({ children: "(0)" }).length
    ).toBeGreaterThan(0);
    await act(async () => {
      screen!.update(row(0, 2));
    });
    expect(ties()).toEqual(["tab-notation-tie-90-96-2"]);
  }
);

test.each([319, 320, 321, 390, 430])(
  "keeps open strings at the same size across rounded staff rows at %i",
  async (initialWidth) => {
    const tab = normalizeTablature({
      ...emptyTablature(),
      notes: Array.from({ length: 16 }, (_, i) => ({
        tick: i * 6,
        string: i % 6,
        duration: 6,
        fret: i === 15 ? 12 : 0,
        ...(i === 15 ? { accent: "ghost" } : {})
      }))
    })!;
    await act(async () => {
      screen = Renderer.create(
        <TablatureBar
          tab={tab}
          bar={0}
          tick={0}
          compact
          notation
          readingScale={0.97}
          initialWidth={initialWidth}
          onCell={jest.fn()}
        />
      );
    });
    const digits = screen!.root.findAll(
      (node) => node.props.numberOfLines === 1 &&
        node.props.allowFontScaling === false && node.props.children === 0
    );
    expect(digits.length).toBeGreaterThanOrEqual(15);
    for (const digit of digits) {
      expect(digit.props.adjustsFontSizeToFit).toBe(false);
      expect(StyleSheet.flatten(digit.props.style).fontSize).toBeCloseTo(12 * 0.97);
    }
    const ghost = screen!.root.findAllByProps({ children: "(12)" })[0];
    expect(StyleSheet.flatten(ghost.props.style).transform[0].scaleX).toBeLessThan(1);
  }
);

test("engraves the ties, accidentals, beams and muted hits of the reference bar", async () => {
  const tab = normalizeTablature({
    ...emptyTablature(),
    notes: [
      { string: 0, fret: 0, tick: 0, duration: 12, tie: true },
      { string: 3, fret: 1, tick: 0, duration: 12, tie: true },
      { string: 0, fret: 0, tick: 12, duration: 12 },
      { string: 2, fret: 2, tick: 12, duration: 12 },
      { string: 3, fret: 1, tick: 12, duration: 12 },
      { string: 0, fret: 0, tick: 24, duration: 12, accent: "dead" },
      { string: 2, fret: 2, tick: 24, duration: 12, accent: "dead" },
      { string: 3, fret: 1, tick: 24, duration: 12, accent: "dead" },
      { string: 0, fret: 3, tick: 36, duration: 24, tie: true },
      { string: 4, fret: 0, tick: 36, duration: 24, tie: true },
      { string: 0, fret: 3, tick: 60, duration: 12 },
      { string: 3, fret: 0, tick: 60, duration: 12 },
      { string: 4, fret: 0, tick: 60, duration: 12 },
      { string: 0, fret: 3, tick: 72, duration: 12, accent: "dead" },
      { string: 3, fret: 0, tick: 72, duration: 12, accent: "dead" },
      { string: 4, fret: 0, tick: 72, duration: 12, accent: "dead" },
      { string: 3, fret: 2, tick: 84, duration: 12, tie: true },
      { string: 3, fret: 2, tick: 96, duration: 12 }
    ]
  })!;
  await act(async () => {
    screen = Renderer.create(
      <TablatureBar tab={tab} bar={0} tick={-1} notation />
    );
  });
  const paths = screen!.root
    .findAllByType(Path)
    .map(({ props }) => props.testID);
  expect(paths).toEqual(
    expect.arrayContaining([
      "tab-notation-tie-0-12-0",
      "tab-notation-tie-0-12-3",
      "tab-notation-tie-36-60-0",
      "tab-notation-tie-36-60-4",
      "tab-notation-tie-84-96-3",
      "tab-rhythm-beam-0-12-0",
      "tab-rhythm-beam-72-84-0",
      "tab-dead-head-24-0",
      "tab-dead-head-24-2",
      "tab-dead-head-24-3",
      "tab-dead-head-72-0",
      "tab-dead-head-72-3",
      "tab-dead-head-72-4"
    ])
  );
  expect(paths).not.toContain("tab-notation-tie-12-24-0");
  expect(paths).not.toContain("tab-rhythm-beam-12-24-0");
  expect(paths).not.toContain("tab-rhythm-beam-60-72-0");
  const accidentals = screen!.root
    .findAllByType(SvgText)
    .filter(({ props }) => props.testID?.startsWith("tab-notation-accidental"));
  expect(accidentals.map(({ props }) => props.testID)).toEqual([
    "tab-notation-accidental-0-3",
    "tab-notation-accidental-60-3"
  ]);
});

test.each([
  [[12, 6], ["tab-rhythm-beam-0-12-0"], ["tab-rhythm-beamlet-12-1-1"]],
  [
    [12, 6, 6],
    [
      "tab-rhythm-beam-0-12-0",
      "tab-rhythm-beam-12-18-0",
      "tab-rhythm-beam-12-18-1"
    ],
    []
  ],
  [[6, 12], ["tab-rhythm-beam-0-6-0"], ["tab-rhythm-beamlet-0-1-1"]]
] as const)(
  "mixed durations %j use beams and short secondary beams",
  async (durations, beams, beamlets) => {
    let tick = 0;
    const tab = normalizeTablature({
      ...emptyTablature(),
      notes: durations.map((duration) => {
        const note = { string: 5, fret: 5, tick, duration };
        tick += duration;
        return note;
      })
    })!;
    await act(async () => {
      screen = Renderer.create(
        <TablatureBar tab={tab} bar={0} tick={0} notation />
      );
    });
    const ids = screen!.root
      .findAllByType(Path)
      .map((node) => node.props.testID);
    expect(ids.filter((id) => id?.startsWith("tab-rhythm-beam-"))).toEqual(
      beams
    );
    expect(ids.filter((id) => id?.startsWith("tab-rhythm-beamlet-"))).toEqual(
      beamlets
    );
  }
);

test.each([
  [96, 1, 0, 1.252],
  [48, 2, 0, 1.72],
  [24, 4, 0, 2.004],
  [12, 8, 0, 2.154],
  [6, 16, 0, 2.642],
  [3, 32, 0, 2.148],
  [1.5, 64, 0, 2.646],
  [0.75, 128, 0, 2.122],
  [36, 4, 1, 2.004],
  [21, 8, 2, 2.154]
] as const)("staff rest of %f ticks uses the correct glyph, position and dots", async (duration, denominator, dots, center) => {
  const tab = { ...emptyTablature(), rests: [{ tick: 0, duration }] };
  await act(async () => {
    screen = Renderer.create(<TablatureBar tab={tab} bar={0} tick={0} notation />);
  });
  const rest = screen!.root.findByProps({ testID: "tab-rest-0" });
  const glyph = rest.findByType(Path);
  expect(glyph.props.d).toBe(notationSymbols.glyphs[`rest${denominator}` as keyof typeof notationSymbols.glyphs]);
  expect(rest.findAllByType(Ellipse)).toHaveLength(dots);
  const lines = screen!.root.findAllByType(Path)
    .map(p => /^M0 ([\d.]+)H/.exec(p.props.d))
    .filter(Boolean).map(match => Number(match![1]));
  const [, y, size] = glyph.props.transform.match(/[-\d.]+/g).map(Number);
  expect(y + 12 * size).toBeCloseTo(lines[0] + center * (lines[1] - lines[0]));
});

test.each([
  [6, 6, 12, true],
  [6, 3, 12, false],
  [18, 6, 24, false]
] as const)("a rest at %i of length %i bridges only a complete gap inside the pulse", async (tick, duration, next, bridge) => {
  const tab = {
    ...emptyTablature(),
    rests: [{ tick, duration }],
    notes: [
      { string: 3, fret: 0, tick: tick - 6, duration: 6 },
      { string: 5, fret: 3, tick: next, duration: 6 },
      { string: 3, fret: 0, tick: next + 6, duration: 6 }
    ]
  };
  await act(async () => {
    screen = Renderer.create(<TablatureBar tab={tab} bar={0} tick={0} notation />);
  });
  const paths = screen!.root.findAllByType(Path);
  const ids = paths.map((p) => p.props.testID);
  expect(ids.includes(`tab-rhythm-beam-${tick - 6}-${next}-0`)).toBe(bridge);
  expect(ids).not.toContain(`tab-rhythm-beam-${tick - 6}-${next}-1`);
  expect(ids).toContain(`tab-rhythm-beam-${next}-${next + 6}-1`);
  if (bridge) {
    expect(ids).toContain("tab-rhythm-beamlet-0-1-1");
    expect(paths.filter((p) => p.props.d === notationSymbols.glyphs.rest16)).toHaveLength(1);
  }
});

test("six-eight rhythm beams stay within each dotted-quarter pulse", async () => {
  const tab = normalizeTablature({
    ...emptyTablature(),
    beatsPerBar: 6,
    beatUnit: 8,
    notes: [0, 12, 24, 36, 48, 60].map((tick) => ({
      string: 5,
      fret: 3,
      tick,
      duration: 12
    }))
  })!;
  await act(async () => {
    screen = Renderer.create(<TablatureBar tab={tab} bar={0} tick={0} />);
  });
  const beams = screen!.root
    .findAllByType(Path)
    .filter((node) => node.props.testID?.startsWith("tab-rhythm-beam"));
  expect(beams.map((node) => node.props.testID)).toEqual([
    "tab-rhythm-beam-0-12-0",
    "tab-rhythm-beam-12-24-0",
    "tab-rhythm-beam-36-48-0",
    "tab-rhythm-beam-48-60-0"
  ]);
});

test("the six strings and rhythm fit the available landscape score height", async () => {
  jest
    .mocked(useWindowDimensions)
    .mockReturnValue({ width: 844, height: 390, scale: 1, fontScale: 1 });
  await act(async () => {
    screen = Renderer.create(
      <TablatureBar tab={example} bar={0} tick={0} availableHeight={150} />
    );
  });
  const rows = screen!.root
    .findAllByType(View)
    .filter((node) => node.props.testID?.startsWith("tablature-string-"));
  expect(rows).toHaveLength(6);
  const stringHeight = rows.reduce(
    (sum, row) => sum + StyleSheet.flatten(row.props.style).height,
    0
  );
  expect(stringHeight + 18 + 32).toBeLessThanOrEqual(150.001);
});

test("rhythm stems start at fret values and use the existing gold accent", async () => {
  await act(async () => {
    screen = Renderer.create(<TablatureBar tab={example} bar={0} tick={0} />);
  });
  const stems = screen!.root
    .findAllByType(Path)
    .filter((node) => node.props.testID?.startsWith("tab-rhythm-stem"));
  expect(stems.length).toBeGreaterThan(0);
  for (const stem of stems) {
    const coordinates = stem.props.d.match(/-?\d+(?:\.\d+)?/g).map(Number);
    expect(coordinates[1]).toBeLessThan(6 * 44);
    expect(coordinates[2]).toBeGreaterThan(6 * 44);
    expect(stem.props.stroke).toBe("#FFD04A");
  }
});

test("the header overflow menu exposes editor actions and closes after saving", async () => {
  const value = props();
  await act(async () => {
    screen = Renderer.create(
      <TablaturePanel {...value} standalone onPractice={jest.fn()} />
    );
  });
  expect(button(screen!, "TabOpen")).toBeUndefined();
  await press(screen!, "TabActionsMenu");
  const labels = [
    ...new Set(
      screen!.root
        .findAll((node) => node.props.accessibilityRole === "menuitem")
        .map((node) => node.props.accessibilityLabel)
    )
  ];
  expect(labels).toEqual([
    "TabBars",
    "TabExportScore",
    "MusicXML",
    "TabOpen",
    "TabRecord",
    "TabSave",
    "TabPractice"
  ]);
  await press(screen!, "TabSave");
  expect(value.onSave).toHaveBeenCalledTimes(1);
  expect(button(screen!, "TabOpen")).toBeUndefined();
});

test.each([
  ["idle", true, false],
  ["idle", false, true],
  ["recording", true, true],
  ["countingIn", true, true],
  ["preparing", true, true]
] as const)(
  "standalone practice through the actions menu during %s with notes %s",
  async (status, notes, locked) => {
    const transport = mockTransport(notes ? example : emptyTablature());
    const practice = jest.fn();
    await act(async () => {
      screen = Renderer.create(
        <TablaturePanel
          {...props({ ...transport, status })}
          standalone
          onPractice={practice}
        />
      );
    });
    await press(screen!, "TabActionsMenu");
    const action = button(screen!, "TabPractice");
    expect(action).toBeDefined();
    expect(action.props.disabled).toBe(locked);
    if (!locked) {
      await press(screen!, "TabPractice");
      expect(practice).toHaveBeenCalledTimes(1);
      expect(button(screen!, "TabPractice")).toBeUndefined();
    }
  }
);

test("an export failure is visible near the toolbar and clears on retry", async () => {
  const save = jest
    .spyOn(scoreFiles, "saveTablatureScore")
    .mockRejectedValueOnce(new Error("disk full"))
    .mockResolvedValueOnce(undefined);
  try {
    await editable({ ...example, barCount: 128 });
    const exportScore = async () => {
      await press(screen!, "TabActionsMenu");
      await press(screen!, "MusicXML");
    };
    await exportScore();
    const notice = () =>
      screen!.root.findAllByProps({ testID: "tab-export-error" });
    expect(notice().length).toBeGreaterThan(0);
    await exportScore();
    expect(save).toHaveBeenCalledTimes(2);
    expect(notice()).toHaveLength(0);
  } finally {
    save.mockRestore();
  }
});

test.each(["closing the score", "pressing Cancel"])(
  "%s cancels a pending export",
  async (action) => {
    const save = jest
      .spyOn(scoreFiles, "saveTablatureScore")
      .mockImplementation(
        (_, _title, _format, signal) =>
          new Promise<void>((resolve) =>
            signal?.addEventListener("abort", () => resolve(), { once: true })
          )
      );
    try {
      await editable(example);
      await press(screen!, "TabActionsMenu");
      await act(async () => {
        void button(screen!, "TabExportScore")!.props.onPress();
      });
      const signal = save.mock.lastCall?.[3];
      const status = () =>
        screen!.root.findAllByProps({ testID: "tab-export-status" });
      expect(signal?.aborted).toBe(false);
      expect(status().length).toBeGreaterThan(0);
      if (action === "closing the score") {
        await act(async () => screen?.unmount());
        screen = undefined;
      } else {
        await press(screen!, "Cancel");
        expect(status()).toHaveLength(0);
        expect(
          screen!.root.findAllByProps({ testID: "tab-export-error" })
        ).toHaveLength(0);
      }
      expect(signal?.aborted).toBe(true);
    } finally {
      save.mockRestore();
    }
  }
);

test("musical elements open from the keypad and replace a rest at the current cell", async () => {
  const { updates } = await editable({
    ...emptyTablature(),
    rests: [{ tick: 24, duration: 48 }]
  });
  await press(screen!, "TabViewTabs");
  await press(
    screen!,
    'TabRestDescription:{"bar":1,"beat":2,"duration":"1/2"}'
  );
  await press(screen!, "TabScoreLibrary");
  expect(button(screen!, "C")).toBeDefined();
  expect(button(screen!, "Cm")).toBeDefined();
  await press(screen!, "TabScoreChords");
  await press(screen!, "C7");
  expect(updates.at(-1)?.chords).toContainEqual({ tick: 24, name: "C7" });
  expect(updates.at(-1)?.rests ?? []).toEqual([]);
  expect(updates.at(-1)?.notes.every((note) => note.duration === 48)).toBe(
    true
  );
  expect(button(screen!, "TabFret: 1")).toBeDefined();
});

test("each key can be selected and cleared through the keypad library", async () => {
  const { updates } = await editable();
  await press(screen!, 'TabEmptyCell:{"string":1,"bar":1,"beat":1}');
  await press(screen!, "TabScoreLibrary");
  for (const key of tabKeys) {
    await press(screen!, tabKeyName(key) + (key.mode === "minor" ? "m" : ""));
    expect(updates.at(-1)?.keySignature).toEqual(key);
  }
  await press(screen!, "TabNoKeySignature");
  expect(updates.at(-1)?.keySignature).toBeUndefined();
});

test.each([
  ["C", "TabInsertScale", [0, 2, 4, 5, 7, 9, 11, 12]],
  ["Am", "TabInsertScale_natural", [0, 2, 3, 5, 7, 8, 10, 12]],
  ["Am", "TabInsertScale_harmonic", [0, 2, 3, 5, 7, 8, 11, 12]],
  ["Am", "TabInsertScale_melodic", [0, 2, 3, 5, 7, 9, 11, 12]]
] as const)(
  "inserting %s via %s uses the expected pitches",
  async (key, action, intervals) => {
    const { updates } = await editable();
    await press(screen!, 'TabEmptyCell:{"string":1,"bar":1,"beat":1}');
    await press(screen!, "TabScoreLibrary");
    await press(screen!, key);
    await press(screen!, action);
    const pitches = updates
      .at(-1)!
      .notes.map(({ string, fret }) => TAB_TUNING[string] + fret);
    expect(pitches.map((pitch) => pitch - pitches[0])).toEqual(intervals);
  }
);

test.each([
  ["7", [0, 4, 7, 10]],
  ["maj7", [0, 4, 7, 11]],
  ["m7", [0, 3, 7, 10]],
  ["m7b5", [0, 3, 6, 10]],
  ["dim7", [0, 3, 6, 9]],
  ["4", [0, 5]],
  ["5", [0, 7]],
  ["sus4", [0, 5, 7]]
] as const)(
  "library %s chord fingerings work for all roots in standard tuning",
  (suffix, intervals) => {
    for (const root of [
      "C",
      "C#",
      "D",
      "Eb",
      "E",
      "F",
      "F#",
      "G",
      "Ab",
      "A",
      "Bb",
      "B"
    ]) {
      const frets = scoreChordFrets(root + suffix);
      expect(frets).toBeDefined();
      const pitches = frets!.flatMap((fret, string) =>
        fret === null
          ? []
          : [(TAB_TUNING[string] + fret - scoreRoot(root) + 12) % 12]
      );
      const actual = [...new Set(pitches)].sort((a, b) => a - b);
      if (suffix === "7" && !actual.includes(7)) {
        expect(actual).toEqual([0, 4, 10]);
      } else {
        expect(actual).toEqual(intervals);
      }
    }
  }
);
test("deleting the last note at an onset leaves an editable empty position", async () => {
  const { updates } = await editable(example);
  await pressNote(1, 7);
  await press(screen!, "TabDeleteNote");
  expect(updates.at(-1)?.rests).toEqual([]);
  expect(updates.at(-1)?.emptyPositions).toContainEqual({
    string: 5,
    tick: 24,
    duration: 24
  });
  await press(screen!, "TabViewNotes");
  await press(screen!, "TabViewTabs");
  await press(screen!, 'TabEmptyCell:{"string":1,"bar":1,"beat":2}');
  await press(screen!, "TabFret: 7");
  expect(updates.at(-1)?.notes).toEqual(example.notes);
  expect(updates.at(-1)?.emptyPositions).toBeUndefined();
});

test("the marks tab shows techniques immediately and leaves meter outside note controls", async () => {
  await editable(example);
  await pressNote(1, 7);
  await press(screen!, "TabKeypadMarks");
  for (const label of [
    "TabNoteTab",
    "TabTechniqueTab",
    "TabDynamics",
    "TabClearEffects",
    "TabAttack",
    "TabCopyNotes"
  ])
    expect(button(screen!, label)).toBeUndefined();
  expect(button(screen!, 'TabDurationChoice:{"denominator":64}')).toBeDefined();
  expect(button(screen!, "TabAccidental_sharp")).toBeDefined();
  expect(button(screen!, "TabKeypadMore")).toBeUndefined();
  expect(button(screen!, "TabDuplet")).toBeDefined();
  expect(button(screen!, "TabMeter")).toBeDefined();
});

test("advanced notation can be entered manually without changing another string's fingering", async () => {
  const { updates } = await editable({
    ...emptyTablature(),
    notes: [
      { string: 3, fret: 5, tick: 0, duration: 24 },
      { string: 5, fret: 7, tick: 0, duration: 24 }
    ]
  });
  await pressNote(1, 7);
  await press(screen!, "TabKeypadMarks");
  await press(screen!, 'TabDurationChoice:{"denominator":64}');
  await press(screen!, "TabDoubleDotted");
  expect(
    updates.at(-1)?.notes.find((note) => note.string === 5)?.duration
  ).toBe(2.625);
  await press(screen!, "TabCustomTuplet");
  await press(screen!, "Apply");
  await press(screen!, "TabFermata");
  await press(screen!, "TabTechnique_trill");
  await press(screen!, "TabLeftShort 2");
  const notes = updates.at(-1)?.notes;
  expect(notes?.find((note) => note.string === 5)).toMatchObject({
    tuplet: { actual: 7, normal: 4, denominator: 64 },
    fermata: true,
    techniques: ["trill"],
    leftFinger: 2
  });
  expect(notes?.find((note) => note.string === 3)?.leftFinger).toBeUndefined();
});

test("add at end from the first bar leaves both tracks and repeat boundaries in place", async () => {
  const tab = normalizeTablature({
    ...emptyTablature(),
    barCount: 3,
    notes: [{ string: 0, fret: 2, tick: 96, duration: 24 }],
    tracks: [
      {
        ...emptyTablature(),
        notes: [{ string: 1, fret: 4, tick: 192, duration: 24 }]
      }
    ],
    repeats: [{ startBar: 1, endBar: 2, passes: 2 }]
  })!;
  const { updates, base } = await editable(tab);
  await press(screen!, "TabActionsMenu");
  await press(screen!, "TabBars");
  await press(screen!, "TabAppendBar");
  const saved = updates.at(-1)!;
  expect(saved.barCount).toBe(4);
  expect(saved.notes).toEqual(tab.notes);
  expect(saved.tracks?.[0].notes).toEqual(tab.tracks?.[0].notes);
  expect(saved.repeats).toEqual(tab.repeats);
  expect(base.seek).toHaveBeenLastCalledWith(288);
});

test.each([2, 3])(
  "show the return to the base meter only on the first unmeasured bar (%i)",
  async (bar) => {
    const tab = normalizeTablature({
      ...emptyTablature(),
      version: 3,
      beatsPerBar: 3,
      barCount: 4,
      grid: [
        { numerator: 3, denominator: 4, beats: [0, 0.5, 1, 1.5] },
        {
          numerator: 7,
          denominator: 8,
          beats: [1.5, 1.75, 2, 2.25, 2.5, 2.75, 3, 3.5]
        }
      ]
    })!;
    await act(async () => {
      screen = Renderer.create(
        <TablatureBar
          tab={tab}
          bar={bar}
          tick={-1}
          notation
          onMeter={jest.fn()}
        />
      );
    });
    expect(!!button(screen!, "TabMeter")).toBe(bar === 2);
  }
);

test("bar actions expose meter and insertion without clipboard shortcuts", async () => {
  await editable(example);
  expect(button(screen!, "TabBars")).toBeUndefined();
  await press(screen!, "TabActionsMenu");
  await press(screen!, "TabBars");
  expect(button(screen!, "TabInsertBar")).toBeDefined();
  expect(button(screen!, "TabAppendBar")).toBeDefined();
  for (const label of [
    "TabCopyBar",
    "TabPasteBar",
    "TabDeleteBar",
    "TabDuplicateBar"
  ])
    expect(button(screen!, label)).toBeUndefined();
});

test("range context actions copy, cut and paste all selected pitches with pauses and preserved timing", async () => {
  const { updates, base } = await editable(example);
  const staff = screen!.root
    .findAllByType(TablatureBar)
    .find((node) => typeof node.props.onRange === "function")!;
  await act(async () => staff.props.onRange({ start: 0, end: 48 }));
  await press(screen!, "TabCutNotes");
  expect(updates.at(-1)?.notes).toEqual([example.notes[2]]);
  expect(updates.at(-1)?.rests).toEqual([]);
  await press(screen!, 'TabEmptyCell:{"string":1,"bar":1,"beat":3}');
  await press(screen!, "TabPasteNotes");
  expect(updates.at(-1)?.notes).toEqual(
    expect.arrayContaining([
      { string: 0, fret: 0, tick: 48, duration: 24 },
      { string: 5, fret: 7, tick: 72, duration: 24 },
      example.notes[2]
    ])
  );
  expect(base.setRange).toHaveBeenCalledWith({ start: 0, end: 48 });
});

test.each([false, true])(
  "preparing playback keeps the mounted staff intact and locked (additional track: %s)",
  async (multi) => {
    const score = { ...example, barCount: 12 };
    const transport = mockTransport(multi ? { ...score, tracks: [score] } : score);
    const panel = (status: Transport["status"]) => (
      <TablaturePanel {...props({ ...transport, status })} standalone />
    );
    await act(async () => { screen = Renderer.create(panel("idle")); });
    const styles = () => screen!.root.findAllByType(TablatureBar)
      .map(row => row.findAllByProps({ testID: "tablature-string-5" })[0].props.style);
    const before = styles();
    expect(before.length).toBeGreaterThan(0);
    const batchSize = () => screen!.root.findByType(VirtualizedList).props.maxToRenderPerBatch;
    const editBatch = batchSize();
    const checkRowWrapper = (pointerEvents: string) => {
      for (const row of screen!.root.findAllByType(TablatureBar)) {
        expect(row.parent!.props.pointerEvents).toBe(pointerEvents);
        expect(row.parent!.props.collapsable).toBe(false);
      }
    };
    checkRowWrapper("auto");
    await act(async () => screen!.update(panel("preparing")));
    checkRowWrapper("none");
    const rows = screen!.root.findAllByType(TablatureBar);
    const unselected = rows.flatMap((row, index) => row.props.selected ? [] : [index]);
    expect(unselected.length).toBeGreaterThan(0);
    await act(async () => {
      rows[0].props.onSeek?.(24);
      rows[0].props.onCell?.({ tick: 24, string: 2 });
    });
    expect(transport.seek).not.toHaveBeenCalled();
    expect(styles().filter((style, i) => style !== before[i])).toHaveLength(0);
    await act(async () => screen!.update(panel("playing")));
    checkRowWrapper("auto");
    expect(batchSize()).toBe(1);
    for (const detector of screen!.root.findAllByType(TablatureBar)
      .map(row => row.findByType(GestureDetector))) {
      expect(detector.props.gesture.config.enabled).toBe(false);
      expect(detector.props.gesture.config.runOnJS).toBe(true);
    }
    expect(styles()).toHaveLength(before.length);
    for (const i of unselected) expect(styles()[i]).toBe(before[i]);
    await act(async () => screen!.root.findAllByType(TablatureBar)[0].props.onSeek(24));
    expect(transport.seek).toHaveBeenCalledWith(24, true);
    await act(async () => screen!.update(panel("idle")));
    expect(batchSize()).toBe(editBatch);
    for (const i of unselected) expect(styles()[i]).toBe(before[i]);
  }
);

test("smooth playback only restyles labels entering and leaving the current column", async () => {
  let tick = 0;
  const listeners = new Set<() => void>();
  const tab = {
    ...example,
    notes: Array.from({ length: 16 }, (_, i) => ({
      tick: i * 6, duration: 6, string: 0, fret: i
    })),
    chords: Array.from({ length: 16 }, (_, i) => ({ tick: i * 6, name: "Am" }))
  };
  const positionSource = {
    getSnapshot: () => tick,
    getPlaybackPosition: () => tick,
    getPlaybackMotion: () => undefined,
    subscribe: (fn: () => void) => {
      listeners.add(fn);
      return () => { listeners.delete(fn); };
    }
  };
  await act(async () => {
    screen = Renderer.create(
      <TablatureBar tab={tab} bar={0} tick={0} smoothPlayback grid={6}
        positionSource={positionSource} />
    );
  });
  const labels = () => screen!.root.findAllByType(Text)
    .filter(node => node.props.children === "Am").map(node => node.props.style);
  const cursor = () => screen!.root.findAllByProps({ testID: "tab-playhead-0" })[0].props.style;
  const initial = cursor();
  let previous = labels();
  expect(previous).toHaveLength(16);
  let changes = 0;
  for (let i = 1; i < 16; i++) {
    await act(async () => {
      tick = i * 6;
      for (const notify of [...listeners]) notify();
    });
    const next = labels();
    changes += next.filter((style, j) => style !== previous[j]).length;
    expect(StyleSheet.flatten(next[i]).color).toBe(palette.glass.accent);
    expect(StyleSheet.flatten(next[i - 1]).color).not.toBe(palette.glass.accent);
    previous = next;
  }
  expect(changes).toBe(30);
  expect(cursor()).toBe(initial);
});

test("clock updates within and between columns move the playhead without rebuilding the string targets", async () => {
  let position = 0;
  const listeners = new Set<() => void>();
  const positionSource = {
    getSnapshot: () => position,
    subscribe: (fn: () => void) => {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    }
  };
  await act(async () => {
    screen = Renderer.create(
      <TablatureBar
        tab={example}
        bar={0}
        tick={0}
        positionSource={positionSource}
      />
    );
  });
  const rowStyle = () =>
    screen!.root.findAllByProps({ testID: "tablature-string-5" })[0].props
      .style;
  const row = rowStyle();
  const advance = (tick: number) =>
    act(async () => {
      position = tick;
      listeners.forEach((listener) => listener());
    });
  const left = () =>
    StyleSheet.flatten(
      screen!.root.findAllByProps({ testID: "tab-playhead-0" })[0].props.style
    ).left;
  const start = left();
  await advance(1);
  expect(left()).toBeGreaterThan(start);
  expect(rowStyle()).toBe(row);
  await advance(23.75);
  const approaching = left();
  await advance(24);
  expect(left()).toBeGreaterThan(approaching);
  expect(left() - approaching).toBeLessThan(2);
  expect(rowStyle()).toBe(row);
});

test.each([0, 24])("hiding an existing column selection at tick %i keeps the live cursor subscription", async tick => {
  const listeners = new Set<() => void>();
  const subscribe = jest.fn((listener: () => void) => {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  });
  const positionSource = {
    getSnapshot: () => tick,
    getPlaybackPosition: () => tick,
    getPlaybackMotion: () => undefined,
    subscribe
  };
  const onCell = jest.fn();
  const row = (selected: boolean) =>
    <TablatureBar tab={example} bar={0} tick={tick} initialWidth={320} grid={24}
      selected={selected ? { tick, string: 5 } : null} onCell={onCell}
      positionSource={positionSource} />;
  await act(async () => { screen = Renderer.create(row(true)); });
  const current = [...listeners];
  expect(current.length).toBeGreaterThan(0);
  await act(async () => screen!.update(row(false)));
  expect([...listeners]).toEqual(current);
});

test("the mounted editor cursor follows the audio clock before the playing controls render", async () => {
  const listeners = new Set<() => void>();
  let live = 0;
  const positionSource = {
    getSnapshot: () => 0,
    getPlaybackPosition: () => live,
    getPlaybackMotion: () => undefined,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    }
  };
  const moved = jest.fn();
  await act(async () => {
    screen = Renderer.create(
      <TablatureBar tab={example} bar={0} tick={0} initialWidth={320}
        onCell={jest.fn()} positionSource={positionSource} onPlayheadPosition={moved} />
    );
  });
  const start = moved.mock.lastCall![0];
  await act(async () => {
    live = 6;
    listeners.forEach(listener => listener());
  });
  expect(moved.mock.lastCall![0]).toBeGreaterThan(start);
});

test.each([false, true])("editor cursor and frets share one constant-speed time axis (beat grid: %s)", async grid => {
  const beats = grid ? [0, 1, 1.5, 2.5, 3] : [0, 0.75, 1.5, 2.25, 3];
  const tab: Tablature = {
    ...example,
    grid: grid ? [{ tick: 0, numerator: 4, denominator: 4, beats }] : undefined,
    notes: [0, 6, 24, 48, 72].map((tick, fret) => ({ tick, string: 0, fret, duration: 6 }))
  };
  const moved = jest.fn();
  const select = jest.fn();
  const row = (tick: number) => <TablatureBar tab={tab} bar={0} initialWidth={360} grid={24}
    tick={tick} onCell={select} onNote={select} onPlayheadPosition={moved} />;
  await act(async () => { screen = Renderer.create(row(0)); });
  const start = moved.mock.lastCall![0];
  const at = async (tick: number) => {
    await act(async () => screen!.update(row(tick)));
    return moved.mock.lastCall![0] as number;
  };
  const speed = ((await at(48)) - start) / beats[2];
  const positions = [0, 6, 24, 48, 72];
  const frets = screen!.root.findAllByType(View)
    .find(node => node.props.testID === "tablature-string-0")!
    .findAllByType(View)
    .map(node => StyleSheet.flatten(node.props.style))
    .filter(style => style?.height === "100%" && style.width && typeof style.start === "number");
  expect(frets).toHaveLength(positions.length);
  for (const [index, seconds] of [0, beats[1] / 4, ...beats.slice(1, 4)].entries()) {
    const x = await at(positions[index]);
    expect(x).toBeCloseTo(start + seconds * speed, 4);
    expect(frets[index].start + frets[index].width / 2).toBeCloseTo(x, 4);
  }
  expect(await at(3)).toBeCloseTo(start + beats[1] * speed / 8, 4);
});

const internalBarLines = () => screen!.root.findAllByType(View)
  .map(node => StyleSheet.flatten(node.props.style))
  .filter(style => style?.height === "100%" && style.width === 2 &&
    style.backgroundColor === palette.paper.line && style.left > 0);

test.each([320, 393, 430])("bar lines separate downbeats from the previous notes at width %i", async width => {
  const tab: Tablature = {
    ...emptyTablature(120), barCount: 3,
    notes: [0, 84, 96, 180, 192].map(tick => ({ tick, string: 0, fret: 5, duration: 12 }))
  };
  for (const playing of [false, true]) {
    await act(async () => {
      screen = Renderer.create(
        <TablatureBar tab={tab} bar={0} barCount={3} tick={96}
          compact notation initialWidth={width} grid={12} onCell={jest.fn()}
          smoothPlayback={playing} />
      );
    });
    const lines = internalBarLines();
    const centers = screen!.root.findAllByType(View)
      .find(node => node.props.testID === "tablature-string-0")!
      .findAllByType(View).map(node => StyleSheet.flatten(node.props.style))
      .filter(style => style?.height === "100%" && typeof style.start === "number" && style.width)
      .map(style => style.start + style.width / 2);
    expect(lines).toHaveLength(2);
    expect(centers).toHaveLength(5);
    lines.forEach(({ left, width }, index) => {
      expect(left).toBeGreaterThan(centers[index * 2 + 1]);
      expect(left + width).toBeLessThan(centers[index * 2 + 2]);
    });
    await act(async () => screen!.unmount());
  }
});

test("simultaneous durations share an onset and a dotted release does not shift the bar line", async () => {
  const row = (duration: number) => <TablatureBar tab={{
    ...emptyTablature(), barCount: 2,
    notes: [
      { tick: 48, string: 0, fret: 3, duration },
      { tick: 48, string: 2, fret: 3, duration: 24 }
    ]
  }} bar={0} barCount={2} initialWidth={390} compact notation tick={0}
    onCell={jest.fn()} grid={24} />;
  await act(async () => { screen = Renderer.create(row(48)); });
  const before = internalBarLines()[0].left;
  await act(async () => screen!.update(row(42)));
  expect(internalBarLines()[0].left).toBeCloseTo(before);
  const heads = screen!.root.findAllByType(G)
    .find(node => node.props.testID === "tab-rhythm-event-48-1-24")!
    .findAllByType(Ellipse).filter(n => n.props.transform);
  expect(heads).toHaveLength(2);
  expect(heads[0].props.cx).toBeCloseTo(heads[1].props.cx);
  expect(screen!.root.findByProps({ testID: "tab-notation-tie-48-72-0" })).toBeDefined();
  expect(screen!.root.findByProps({ testID: "tab-rhythm-event-72-1-18" })).toBeDefined();
});

test("selecting an empty subdivision cannot move the neighboring bar line", async () => {
  const tab = {
    ...emptyTablature(), barCount: 2,
    notes: [0, 72, 96].map(tick => ({ tick, string: 0, fret: 5, duration: 24 }))
  };
  const row = (tick: number) => <TablatureBar tab={tab} bar={0} barCount={2}
    initialWidth={390} compact notation tick={0} onCell={jest.fn()} grid={24}
    selected={{ string: 0, tick }} />;
  await act(async () => { screen = Renderer.create(row(72)); });
  const before = internalBarLines()[0].left;
  await act(async () => screen!.update(row(93)));
  expect(internalBarLines()[0].left).toBeCloseTo(before);
});

test.each([1, 1.2])("notes-only dividers span exactly five staff lines at scale %s", async readingScale => {
  await act(async () => {
    screen = Renderer.create(
      <TablatureBar tab={example} bar={0} tick={0} initialWidth={393}
        compact notation notesOnly readingScale={readingScale} onCell={jest.fn()} />
    );
  });
  const startLine = screen!.root.findAllByType(View).find(node => {
    const style = StyleSheet.flatten(node.props.style);
    return style?.height === "100%" && style.width === 2 &&
      style.backgroundColor === palette.paper.line && style.left === 0;
  })!;
  expect(StyleSheet.flatten(startLine.parent!.props.style).height).toBeCloseTo(24 * readingScale);
});

test("a dense single-beat bar does not spend half its width on the opening inset", async () => {
  const tab = {
    ...emptyTablature(), beatsPerBar: 1, barCount: 1,
    notes: Array.from({ length: 8 }, (_, i) => ({ tick: 3 * i, string: 0, fret: i, duration: 3 }))
  };
  const moved = jest.fn();
  const at = (tick: number) => <TablatureBar tab={tab} bar={0} tick={tick} grid={24}
    initialWidth={320} compact notation onCell={jest.fn()} onPlayheadPosition={moved} />;
  await act(async () => { screen = Renderer.create(at(0)); });
  const inset = moved.mock.lastCall![0];
  await act(async () => screen!.update(at(3)));
  expect(inset).toBeLessThan(moved.mock.lastCall![0] - inset);
});

test("off-grid notes cannot pull the first fret onto the left bar line", async () => {
  const tab = {
    ...emptyTablature(), barCount: 3,
    notes: [0, 40, 42, 96].map(tick => ({ tick, string: 0, fret: 5, duration: 2 }))
  };
  const moved = jest.fn();
  await act(async () => {
    screen = Renderer.create(
      <TablatureBar tab={tab} bar={0} barCount={3} tick={0} initialWidth={393}
        compact notation grid={24} onCell={jest.fn()} onPlayheadPosition={moved} />
    );
  });
  expect(moved.mock.lastCall![0]).toBeGreaterThanOrEqual(8);
});

test("playback glides between exact attack centers across uneven durations and empty beats", async () => {
  jest.useFakeTimers();
  let tick = 0;
  const moved = jest.fn();
  const positionSource = {
    getSnapshot: () => tick,
    getPlaybackPosition: jest.fn(() => tick),
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    }
  };
  const listeners = new Set<() => void>();
  try {
    await act(async () => {
      screen = Renderer.create(
        <TablatureBar
          tab={{
            ...example,
            notes: [
              { tick: 0, string: 0, fret: 2, duration: 6 },
              { tick: 6, string: 0, fret: 3, duration: 48 },
              { tick: 54, string: 0, fret: 5, duration: 24 }
            ]
          }}
          bar={0}
          initialWidth={320}
          tick={0}
          positionSource={positionSource}
          smoothPlayback
          onPlayheadPosition={moved}
        />
      );
    });
    const start = moved.mock.lastCall![0];
    positionSource.getPlaybackPosition.mockClear();
    await act(async () => jest.advanceTimersByTime(1000));
    expect(positionSource.getPlaybackPosition).not.toHaveBeenCalled();
    const at = async (position: number) => {
      await act(async () => {
        tick = position;
        listeners.forEach((listener) => listener());
      });
      return moved.mock.lastCall![0];
    };
    expect(start).toBeGreaterThan(0);
    expect(await at(3)).toBeCloseTo(2 * start);
    expect(await at(5.9)).toBeCloseTo(start * (1 + 2 * 5.9 / 6));
    const second = await at(6);
    expect(second).toBeCloseTo(3 * start);
    const between = await at(24);
    const almost = await at(53.99);
    const third = await at(54);
    expect(third).toBeCloseTo(start + 9 * (second - start));
    expect(between).toBeCloseTo(second + (third - second) * 18 / 48);
    expect(almost).toBeCloseTo(third, 1);
    expect(await at(80)).toBeGreaterThan(third);
    expect(await at(0)).toBeCloseTo(start);
  } finally {
    await act(async () => screen?.unmount());
    screen = undefined;
    jest.useRealTimers();
  }
});

test("opening another row of a long score does not rescan all the previous notes", async () => {
  const notes = Array.from({ length: 4096 }, (_, index) => ({
    tick: index * 3,
    string: index % 6,
    fret: index % 20,
    duration: 3
  }));
  let reads = 0;
  const tab = {
    ...emptyTablature(),
    barCount: 256,
    notes: new Proxy(notes, {
      get(target, property, receiver) {
        if (typeof property === "string" && /^\d+$/.test(property)) reads++;
        return Reflect.get(target, property, receiver);
      }
    })
  };
  const row = (bar: number) => (
    <TablatureBar
      tab={tab}
      bar={bar}
      scoreBars={256}
      tick={-1}
      notation
      readOnly
      initialWidth={320}
    />
  );
  await act(async () => {
    screen = Renderer.create(row(110));
  });
  reads = 0;
  await act(async () => screen!.update(row(111)));
  expect(reads).toBeLessThan(180);
});

test("late staff previews only read nearby events in a sparse score", async () => {
  let reads = 0;
  const counted = <T,>(events: T[]) =>
    new Proxy(events, {
      get(target, property, receiver) {
        if (typeof property === "string" && /^\d+$/.test(property)) reads++;
        return Reflect.get(target, property, receiver);
      }
    });
  const tab = {
    ...emptyTablature(),
    barCount: 256,
    notes: counted(
      Array.from({ length: 4096 }, (_, index) => ({
        tick: index * 6,
        string: 5,
        fret: index % 20,
        duration: 3
      }))
    ),
    rests: counted(
      Array.from({ length: 4096 }, (_, index) => ({
        tick: index * 6 + 3,
        duration: 3
      }))
    ),
    chords: counted(
      Array.from({ length: 256 }, (_, bar) => ({ tick: bar * 96, name: "Am" }))
    )
  };
  const row = (bar: number) => (
    <TablatureBar tab={tab} bar={bar} tick={-1} notation readOnly />
  );
  await act(async () => {
    screen = Renderer.create(row(238));
  });
  reads = 0;
  await act(async () => screen!.update(row(239)));
  expect(reads).toBeLessThan(240);
});

test("editable coverage checks only the displayed bar and its carried notes", async () => {
  const notes = Array.from({ length: 4096 }, (_, index) => ({
    tick: index * 4,
    string: index % 6,
    fret: 3,
    duration: 24
  }));
  const tab = { ...emptyTablature(), barCount: 172, notes };
  const coverage = jest.spyOn(editor, "tabBarCoverage");
  try {
    await act(async () => {
      screen = Renderer.create(
        <TablatureBar tab={tab} bar={120} tick={-1} onCell={() => {}} />
      );
    });
    const calls = coverage.mock.calls.filter(([, bar]) => bar === 120);
    expect(calls.length).toBeGreaterThan(0);
    expect(calls.every(([row]) => row.notes.length <= 30)).toBe(true);
    expect(coverage.mock.results.at(-1)?.value).toEqual({
      covered: 96,
      expected: 96,
      overflow: true
    });
  } finally {
    coverage.mockRestore();
  }
});

test("selecting and navigating from a late note does not search the entire score", async () => {
  const notes = Array.from({ length: 4096 }, (_, index) => ({
    tick: index * 4,
    string: index % 6,
    fret: index % 20,
    duration: 24
  }));
  let reads = 0;
  let emptyReads = 0;
  const tab = {
    ...emptyTablature(),
    barCount: 172,
    emptyPositions: new Proxy(
      [
        { tick: 16378, string: 3, duration: 1 },
        ...Array.from({ length: 4096 }, (_, index) => ({
          tick: index * 4 + 1,
          string: 0,
          duration: 1
        }))
      ],
      {
        get(target, property, receiver) {
          if (typeof property === "string" && /^\d+$/.test(property))
            emptyReads++;
          return Reflect.get(target, property, receiver);
        }
      }
    ),
    notes: new Proxy(notes, {
      get(target, property, receiver) {
        if (typeof property === "string" && /^\d+$/.test(property)) reads++;
        return Reflect.get(target, property, receiver);
      }
    })
  };
  const { base } = await editable(tab);
  const staff = screen!.root
    .findAllByType(TablatureBar)
    .find((node) => node.props.onNote)!;
  await act(async () => staff.props.onNote(notes.at(-1)));
  reads = 0;
  await act(async () => staff.props.onNote(notes.at(-2)));
  expect(reads).toBeLessThan(1000);
  await act(async () => staff.props.onNote(notes.at(-1)));
  reads = 0;
  emptyReads = 0;
  await act(async () => button(screen!, "TabFret: 4").props.onLongPress());
  expect(base.seek).toHaveBeenLastCalledWith(16378);
  expect(reads).toBeLessThan(1000);
  expect(emptyReads).toBeLessThan(1000);
  const range = screen!.root.findAllByType(TablatureBar)
    .find(node => typeof node.props.onRange === "function")!;
  for (const [start, end] of [[16370, 16380], [0, 16380], [8, 16]]) {
    reads = 0;
    await act(async () => range.props.onRange({ start, end }, true));
    expect(base.setRange).toHaveBeenLastCalledWith({ start, end });
    expect(reads).toBe(0);
  }
});

test.each([false, true])("reopening a paused score follows the retained playhead (position source %s)", async live => {
  const scroll = jest.spyOn(VirtualizedList.prototype, "scrollToIndex")
    .mockImplementation(() => {});
  try {
    const tick = 978.5;
    const transport = {
      ...mockTransport({ ...example, barCount: 16 }),
      tick: live ? 0 : tick,
      positionSource: live ? { getSnapshot: () => tick, subscribe: () => () => {} } : undefined
    };
    const panel = (status: Transport["status"]) =>
      <TablaturePanel {...props({ ...transport, status })} standalone />;
    await act(async () => { screen = Renderer.create(panel("playing")); });
    const row = scroll.mock.lastCall![0].index;
    expect(row).toBeGreaterThan(0);
    await act(async () => screen!.update(panel("idle")));
    await act(async () => screen!.unmount());
    scroll.mockClear();
    await act(async () => { screen = Renderer.create(panel("idle")); });
    expect(scroll.mock.lastCall![0].index).toBe(row);
    expect(transport.seek).not.toHaveBeenCalled();
    expect(transport.setTab).not.toHaveBeenCalled();
  } finally {
    scroll.mockRestore();
  }
});

test("pausing far from the editing selection never scrolls back to the old row", async () => {
  const scroll = jest.spyOn(VirtualizedList.prototype, "scrollToIndex")
    .mockImplementation(() => {});
  try {
    const transport = mockTransport({ ...example, barCount: 16 });
    const panel = (status: Transport["status"]) =>
      <TablaturePanel {...props({ ...transport, status, tick: 960 })} standalone />;
    await act(async () => { screen = Renderer.create(panel("playing")); });
    const row = scroll.mock.lastCall![0].index;
    expect(row).toBeGreaterThan(0);
    scroll.mockClear();
    await act(async () => screen!.update(panel("idle")));
    expect(scroll.mock.calls.map(([request]) => request.index)).not.toContain(0);
  } finally {
    scroll.mockRestore();
  }
});

test("live playback follows staff changes without rebuilding the editor list", async () => {
  const scroll = jest.spyOn(VirtualizedList.prototype, "scrollToIndex")
    .mockImplementation(() => {});
  const listeners = new Set<() => void>();
  let tick = 0;
  const transport = {
    ...mockTransport({ ...example, barCount: 32 }),
    status: "playing" as const,
    positionSource: {
      getSnapshot: () => tick,
      subscribe: (listener: () => void) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      }
    }
  };
  try {
    await act(async () => {
      screen = Renderer.create(<TablaturePanel {...props(transport)} standalone />);
    });
    const list = screen!.root.findByType(VirtualizedList);
    const renderers = new Set([list.props.renderItem]);
    scroll.mockClear();
    for (const row of [1, 2, 3, 2, 1]) {
      for (const offset of [0, 1]) {
        tick = list.props.data.get(row).start + offset;
        await act(async () => { listeners.forEach(listener => listener()); });
        renderers.add(list.props.renderItem);
      }
    }
    expect(scroll.mock.calls.map(([request]) => request.index)).toEqual([1, 2, 3, 2, 1]);
    expect(renderers.size).toBe(1);
  } finally {
    scroll.mockRestore();
  }
});

test("playback makes space for the next staff while the current one is still visible", async () => {
  const scroll = jest.spyOn(VirtualizedList.prototype, "scrollToIndex")
    .mockImplementation(() => {});
  try {
    const transport = mockTransport({ ...example, barCount: 16 });
    const panel = (tick: number, status: Transport["status"] = "playing") =>
      <TablaturePanel {...props({ ...transport, status, tick })} standalone />;
    await act(async () => { screen = Renderer.create(panel(0)); });
    const list = screen!.root.findByType(VirtualizedList);
    const second = list.props.getItem(list.props.data, 1).start;
    list.props.onViewableItemsChanged({
      viewableItems: [0, 1].map(index => ({ index, isViewable: true }))
    });
    scroll.mockClear();
    await act(async () => screen!.update(panel(second)));
    expect(scroll).toHaveBeenCalledWith(expect.objectContaining({
      index: 1, animated: true, viewPosition: 0
    }));
    scroll.mockClear();
    await act(async () => screen!.update(panel(second, "idle")));
    await act(async () => screen!.update(panel(second)));
    expect(scroll).not.toHaveBeenCalled();
  } finally {
    scroll.mockRestore();
  }
});

test("pausing and resuming keep the visible playback row in place", async () => {
  const scroll = jest.spyOn(VirtualizedList.prototype, "scrollToIndex")
    .mockImplementation(() => {});
  try {
    const transport = mockTransport({ ...example, barCount: 16 });
    const panel = (status: Transport["status"]) =>
      <TablaturePanel {...props({ ...transport, status, tick: 960 })} standalone />;
    await act(async () => { screen = Renderer.create(panel("playing")); });
    const index = scroll.mock.lastCall![0].index;
    expect(index).toBeGreaterThan(0);
    const list = screen!.root.findByType(VirtualizedList);
    list.props.onViewableItemsChanged({
      viewableItems: [{ index, isViewable: true }], changed: []
    });
    scroll.mockClear();
    for (const status of ["idle", "preparing", "playing"] as const) {
      await act(async () => screen!.update(panel(status)));
      expect(scroll).not.toHaveBeenCalled();
    }
  } finally {
    scroll.mockRestore();
  }
});

test("switching score mode realigns the same staff after its height changes", async () => {
  const scroll = jest
    .spyOn(VirtualizedList.prototype, "scrollToIndex")
    .mockImplementation(() => {});
  try {
    let tick = 0;
    let notify!: () => void;
    const transport = {
      ...mockTransport({ ...example, barCount: 8 }),
      status: "playing" as const,
      positionSource: {
        getSnapshot: () => tick,
        subscribe: (listener: () => void) => {
          notify = listener;
          return () => {};
        }
      }
    };
    await act(async () => {
      screen = Renderer.create(
        <TablaturePanel {...props(transport)} standalone />
      );
    });
    await act(async () => {
      tick = 480;
      notify();
    });
    const initialRow = scroll.mock.lastCall![0].index;
    expect(initialRow).toBeGreaterThan(0);
    scroll.mockClear();
    await press(screen!, "TabViewNotes");
    expect(scroll).toHaveBeenCalledTimes(1);
    expect(scroll).toHaveBeenLastCalledWith(
      expect.objectContaining({ index: initialRow })
    );
    scroll.mockClear();
    jest.mocked(useWindowDimensions).mockReturnValue({
      width: 390,
      height: 660,
      scale: 1,
      fontScale: 1
    });
    await act(async () =>
      screen!.update(<TablaturePanel {...props(transport)} standalone />)
    );
    expect(scroll).toHaveBeenCalledTimes(1);
    expect(scroll).toHaveBeenLastCalledWith(
      expect.objectContaining({ index: initialRow })
    );
  } finally {
    scroll.mockRestore();
  }
});

test.each(["a visible target", "a user drag"])(
  "a distant jump stops realigning after %s",
  async (completion) => {
    await editable({ ...emptyTablature(), barCount: 240 });
    const list = () => screen!.root.findByType(VirtualizedList);
    const target = list().props.getItemCount(list().props.data) - 1;
    const previous = list().instance;
    await press(screen!, "TabLastPosition");
    expect(list().instance).not.toBe(previous);
    expect(list().props.initialScrollIndex).toBe(target);
    expect(list().props.data.get(target).end).toBe(240 * 96);
    const align = jest
      .spyOn(list().instance, "scrollToIndex")
      .mockImplementation(() => {});
    jest.useFakeTimers();
    try {
      await act(async () => {
        list().props.onContentSizeChange(390, 50000);
        expect(align).not.toHaveBeenCalled();
        jest.advanceTimersByTime(16);
      });
      expect(align).toHaveBeenCalledWith({
        index: target,
        animated: false,
        viewPosition: 0.25
      });
      align.mockClear();
      await act(async () => {
        list().props.onContentSizeChange(390, 50100);
        if (completion === "a user drag") {
          list().props.onScrollBeginDrag();
        } else {
          list().props.onViewableItemsChanged?.({
            viewableItems: [
              {
                index: target,
                item: list().props.data.get(target),
                key: "end",
                isViewable: true
              }
            ],
            changed: []
          });
        }
        jest.advanceTimersByTime(16);
        if (completion === "a user drag") list().props.onScrollEndDrag();
      });
      expect(align).not.toHaveBeenCalled();
    } finally {
      align.mockRestore();
      jest.useRealTimers();
    }
    await press(screen!, "TabRewind");
    expect(list().props.initialScrollIndex).toBe(0);
  }
);

test("a queued same-row loop keeps moving across the downbeat without another JS callback", async () => {
  jest.useFakeTimers();
  const timing = jest.spyOn(Animated, "timing");
  const now = performance.now();
  const motion = {
    clock: {},
    until: now + 80,
    tickAt: (time: number) => Math.min(24, 20.8 + (time - now) * 0.04),
    continuation: {
      start: 0,
      until: now + 580,
      tickAt: (time: number) => (time - now - 80) * 0.048
    }
  };
  const listeners = new Set<() => void>();
  let position = 20.8;
  const transport = {
    ...mockTransport(),
    loop: true,
    range: { start: 0, end: 24 },
    status: "playing" as const,
    positionSource: {
      getSnapshot: () => position,
      getPlaybackPosition: () => position,
      getPlaybackMotion: () => motion,
      subscribe: (listener: () => void) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      }
    }
  };
  try {
    await act(async () => {
      screen = Renderer.create(<TablaturePanel {...props(transport)} standalone />);
    });
    const call = timing.mock.calls.find(([, c]) => c.useNativeDriver && c.duration === 580);
    expect(call).toBeDefined();
    const [value, config] = call!;
    const offset = value as Animated.Value & { __getValue(): number };
    const start = offset.__getValue();
    const line = screen!.root.findAllByProps({ testID: "tab-playhead-0" })[0];
    const display = StyleSheet.flatten(line.props.style).transform[0].translateX;
    const sample = (fraction: number) =>
      start + (Number(config.toValue) - start) * config.easing!(fraction);
    const show = (raw: number) => {
      offset.setValue(raw);
      return display.__getValue() as number;
    };
    const at = (ms: number) => show(sample(ms / 580));
    expect(at(79)).toBeGreaterThan(at(0));
    expect(at(80)).toBeLessThan(at(0));
    expect(at(180)).toBeCloseTo(at(80) + (at(580) - at(80)) / 5);
    // RCTFrameAnimation interpolates samples 4 and 5 at 75 ms on a 120 Hz display.
    const frames = Math.round(580 * 60 / 1000);
    expect(show((sample(4 / frames) + sample(5 / frames)) / 2)).toBeGreaterThan(at(0));
    // The native queue can render between updates to separate animated values.
    const current = at(180);
    const positions: number[] = [];
    const set = Animated.Value.prototype.setValue;
    const writes = jest.spyOn(Animated.Value.prototype, "setValue").mockImplementation(
      function (this: Animated.Value, x: number) {
        set.call(this, x);
        positions.push(display.__getValue());
      }
    );
    position = motion.continuation.tickAt(now + 180);
    motion.clock = {};
    try {
      await act(async () => listeners.forEach(listener => listener()));
    } finally {
      writes.mockRestore();
    }
    expect(positions.length).toBeGreaterThan(0);
    for (const x of positions) expect(x).toBeCloseTo(current);
  } finally {
    timing.mockRestore();
    jest.useRealTimers();
  }
});

test.each([
  [50, 10],
  [54, 10],
  [60, 10],
  [100, 10],
  [101, 10],
  [240, 10],
  [250, 12.5]
])("native row handoff with %i ms left at %p ms/tick", async (remaining, msPerTick) => {
  jest.useFakeTimers();
  const timing = jest.spyOn(Animated, "timing");
  const now = performance.now();
  const start = 192 - remaining / msPerTick;
  const positionSource = {
    getSnapshot: () => start,
    getPlaybackPosition: () => start,
    getPlaybackMotion: (end: number) => ({
      clock: {},
      until: now + (end - start) * msPerTick,
      tickAt: (time: number) => Math.min(end, start + (time - now) / msPerTick)
    }),
    subscribe: () => () => {}
  };
  try {
    const transport = {
      ...mockTransport({ ...example, barCount: 4 }),
      status: "playing" as const,
      positionSource
    };
    await act(async () => {
      screen = Renderer.create(<TablaturePanel {...props(transport)} standalone />);
    });
    const animations = timing.mock.calls.filter(([, c]) => c.useNativeDriver)
      .sort((a, b) => a[1].duration! - b[1].duration!);
    expect(animations).toHaveLength(2);
    const frameMs = 1000 / 60;
    const rows = animations.map(([value, config], i) => {
      const raw = value as Animated.Value & { __getValue(): number };
      const initial = raw.__getValue();
      const line = screen!.root.findAllByProps({ testID: `tab-playhead-${2 * i}` })[0];
      const opacity = StyleSheet.flatten(line.props.style).opacity;
      const frames = Math.round(config.duration! / frameMs);
      const setFrame = (frame: number) => {
        const sample = (index: number) => config.easing!(Math.min(1, index / frames));
        const fraction = (sample(Math.floor(frame)) + sample(Math.ceil(frame))) / 2;
        raw.setValue(initial + fraction * (Number(config.toValue) - initial));
      };
      return { setFrame, opacity };
    });
    const visible = (outgoing: number, incoming: number) => {
      rows[0].setFrame(outgoing);
      rows[1].setFrame(incoming);
      return rows.map(row => row.opacity.__getValue());
    };
    for (let frame = 0; frame <= Math.ceil(remaining / frameMs); frame++) {
      expect(visible(frame, frame)).toEqual(frame * frameMs < remaining ? [1, 0] : [0, 1]);
      if (frame > 0) {
        // RCTFrameAnimation blends adjacent samples on a 120 Hz display.
        const [oldRow, newRow] = visible(frame - 0.5, frame - 0.5);
        expect(oldRow + newRow).toBeGreaterThan(0);
        expect(oldRow * newRow).toBe(0);
      }
    }
    const edge = Math.ceil(remaining / frameMs);
    expect(visible(edge, edge - 1)).toEqual([1, 0]);
    expect(visible(edge - 1, edge)).toEqual([0, 1]);
  } finally {
    timing.mockRestore();
    jest.useRealTimers();
  }
});

test.each([false, true])("activating a prepared row keeps its native animation (loop: %p)", async loop => {
  jest.useFakeTimers();
  const timing = jest.spyOn(Animated, "timing");
  const listeners = new Set<() => void>();
  const now = performance.now();
  const range = { start: 0, end: 288 };
  const before = loop ? 284 : 188;
  const after = loop ? 0 : 192;
  let tick = before;
  let clock = {};
  const positionSource = {
    getSnapshot: () => tick,
    getPlaybackPosition: () => tick,
    getQueuedLoop: () => loop && tick === before ? range : undefined,
    getPlaybackMotion: (end: number) => ({
      clock,
      until: now + 80 + (end - (tick === before ? before + 4 : after)) * 20,
      tickAt: (ms: number) => Math.min(end, (tick === before ? before + 4 : after) + (ms - now - 80) / 20),
      continuation: loop && tick === before ? {
        start: 0,
        until: now + 80 + range.end * 20,
        tickAt: (ms: number) => (ms - now - 80) / 20
      } : undefined
    }),
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    }
  };
  try {
    const transport = {
      ...mockTransport({ ...example, barCount: 3 }),
      status: "playing" as const, loop, positionSource
    };
    await act(async () => {
      screen = Renderer.create(<TablaturePanel {...props(transport)} standalone />);
    });
    const incoming = timing.mock.calls.filter(([, c]) => c.useNativeDriver)
      .sort((a, b) => b[1].duration! - a[1].duration!)[0][0];
    const starts = () => timing.mock.calls.filter(([v]) => v === incoming).length;
    const notify = () => listeners.forEach(listener => listener());
    if (loop) {
      clock = {};
      await act(async () => notify());
    }
    await act(async () => {
      jest.advanceTimersByTime(120);
      tick = after + 2;
      notify();
    });
    await act(async () => notify());
    expect(screen!.root.findAllByProps({ testID: `tab-playhead-${loop ? 0 : 2}` }).length).toBeGreaterThan(0);
    expect(starts()).toBe(1);
    clock = {};
    await act(async () => notify());
    expect(starts()).toBe(2);
  } finally {
    timing.mockRestore();
    jest.useRealTimers();
  }
});

test.each([0, 48])("a queued loop shows tick %i on the previous row even before the JS update", async start => {
  jest.useFakeTimers();
  const timing = jest.spyOn(Animated, "timing");
  const now = performance.now();
  const loop = { start, end: 288 };
  const updates = new Set<() => void>();
  const positionSource = {
    getSnapshot: () => 284,
    getPlaybackPosition: () => 284,
    getQueuedLoop: () => loop,
    getPlaybackMotion: (end: number) => ({
      clock: {},
      until: now + 80,
      tickAt: (ms: number) => Math.min(end, 284 + (ms - now) / 20),
      continuation: end < loop.end ? undefined : {
        start,
        until: now + 80 + (loop.end - start) * 20,
        tickAt: (ms: number) => start + (ms - now - 80) / 20
      }
    }),
    subscribe: (listener: () => void) => {
      updates.add(listener);
      return () => { updates.delete(listener); };
    }
  };
  try {
    const transport = {
      ...mockTransport({ ...example, barCount: 3 }),
      status: "playing" as const,
      loop: true,
      range: loop,
      positionSource
    };
    await act(async () => {
      screen = Renderer.create(<TablaturePanel {...props(transport)} standalone />);
    });
    const lines = [0, 2].map(bar =>
      screen!.root.findAllByProps({ testID: `tab-playhead-${bar}` })[0]
    );
    expect(lines[0]).toBeDefined();
    const styles = lines.map(line => StyleSheet.flatten(line.props.style));
    const [value, config] = timing.mock.calls.find(([, c]) => c.useNativeDriver && c.duration! > 80)!;
    // The mixer adopts the pass without changing the already scheduled times.
    await act(async () => updates.forEach(listener => listener()));
    expect(timing.mock.calls.filter(([v]) => v === value)).toHaveLength(1);
    const raw = value as Animated.Value & { __getValue(): number };
    const initial = raw.__getValue();
    const at = (ms: number) => {
      raw.setValue(initial + config.easing!(ms / config.duration!) * (Number(config.toValue) - initial));
      return styles.map(style => style.opacity.__getValue());
    };
    expect(at(79)).toEqual([0, 1]);
    expect(at(80)).toEqual([1, 0]);
    const x = styles[0].transform[0].translateX;
    const entry = x.__getValue();
    expect(at(180)).toEqual([1, 0]);
    expect(x.__getValue()).toBeGreaterThan(entry);
  } finally {
    timing.mockRestore();
    jest.useRealTimers();
  }
});

test("a cross-row loop cannot rewind the retiring cursor before React unmounts it", async () => {
  jest.useFakeTimers();
  const timing = jest.spyOn(Animated, "timing");
  const listeners = new Set<() => void>();
  let tick = 287;
  const transport = {
    ...mockTransport({ ...example, barCount: 3 }),
    status: "playing" as const,
    loop: true,
    positionSource: {
      getSnapshot: () => tick,
      getPlaybackPosition: () => tick,
      getPlaybackMotion: (end: number) => ({
        clock: {},
        until: performance.now() + (end - tick) * 20,
        tickAt: (ms: number) => Math.min(end, tick + ms / 20)
      }),
      subscribe: (listener: () => void) => {
        listeners.add(listener);
        return () => { listeners.delete(listener); };
      }
    }
  };
  try {
    await act(async () => {
      screen = Renderer.create(<TablaturePanel {...props(transport)} standalone />);
    });
    const [raw, config] = timing.mock.calls.find(([, c]) => c.useNativeDriver)!;
    const line = screen!.root.findAllByProps({ testID: "tab-playhead-2" })[0];
    const style = StyleSheet.flatten(line.props.style);
    const x = style.transform[0].translateX;
    const last = x.__getValue();
    (raw as Animated.Value).setValue(Number(config.toValue));
    const edgeOpacity = typeof style.opacity === "number" ? style.opacity : style.opacity.__getValue();
    let beforeCommit = 0;
    await act(async () => {
      tick = 0;
      listeners.forEach(listener => listener());
      beforeCommit = x.__getValue();
    });
    expect(beforeCommit).toBeGreaterThanOrEqual(last);
    expect(edgeOpacity).toBe(1);
    expect(screen!.root.findAllByProps({ testID: "tab-playhead-2" })).toHaveLength(0);
    expect(screen!.root.findAllByProps({ testID: "tab-playhead-0" }).length).toBeGreaterThan(0);
  } finally {
    timing.mockRestore();
    jest.useRealTimers();
  }
});

test("seeking, pausing and looping clear the prepared row on both sides of a handoff", async () => {
  jest.useFakeTimers();
  const listeners = new Set<() => void>();
  let position = 186;
  let clock = {};
  const transport: Transport = {
    ...mockTransport({ ...example, barCount: 4 }),
    status: "playing",
    loop: true,
    range: { start: 24, end: 210 },
    positionSource: {
      getSnapshot: () => position,
      getPlaybackPosition: () => position,
      getPlaybackMotion: end => {
        if (transport.status !== "playing") return;
        const stop = Math.min(end, 210);
        const now = performance.now();
        const start = position;
        return {
          clock,
          until: now + (stop - start) * 10,
          tickAt: time => Math.min(stop, start + (time - now) / 10)
        };
      },
      subscribe: listener => {
        listeners.add(listener);
        return () => { listeners.delete(listener); };
      }
    }
  };
  const move = (tick: number, status: Transport["status"] = "playing") =>
    act(async () => {
      position = tick;
      clock = {};
      transport.status = status;
      screen!.update(<TablaturePanel {...props({ ...transport, tick })} standalone />);
      listeners.forEach(listener => listener());
    });
  const cursor = (bar: number) =>
    screen!.root.findAllByProps({ testID: `tab-playhead-${bar}` })[0];
  const opacity = (bar: number) => {
    const value = StyleSheet.flatten(cursor(bar).props.style).opacity;
    return typeof value === "number" ? value : value.__getValue();
  };
  try {
    await act(async () => {
      screen = Renderer.create(<TablaturePanel {...props(transport)} standalone />);
    });
    expect([opacity(0), opacity(2)]).toEqual([1, 0]);
    await move(24);
    expect(cursor(2)).toBeUndefined();
    expect(opacity(0)).toBe(1);
    await move(191);
    expect([opacity(0), opacity(2)]).toEqual([1, 0]);
    await move(191, "idle");
    expect(cursor(2)).toBeUndefined();
    await move(191);
    expect([opacity(0), opacity(2)]).toEqual([1, 0]);
    await move(192);
    expect(cursor(0)).toBeUndefined();
    expect(opacity(2)).toBe(1);
    await move(209);
    await move(24);
    expect(cursor(2)).toBeUndefined();
    expect(opacity(0)).toBe(1);
  } finally {
    jest.useRealTimers();
  }
});

test.each([192, 384])("the native cursor respects the playback boundary at %i before JS publishes the row change", async boundary => {
  jest.useFakeTimers();
  const timing = jest.spyOn(Animated, "timing");
  const clock = {};
  const now = performance.now();
  const positionSource = {
    getSnapshot: () => 186,
    getPlaybackPosition: () => 186,
    getPlaybackMotion: jest.fn((rowEnd: number) => {
      const end = Math.min(rowEnd, boundary);
      return {
        clock,
        until: now + (end - 186) * 10,
        tickAt: (time: number) => Math.min(end, 186 + (time - now) / 10)
      };
    }),
    subscribe: () => () => {}
  };
  try {
    const transport = {
      ...mockTransport({ ...example, barCount: 4 }),
      status: "playing" as const,
      positionSource
    };
    await act(async () => {
      screen = Renderer.create(<TablaturePanel {...props(transport)} standalone />);
    });
    expect(positionSource.getPlaybackMotion).toHaveBeenCalledWith(384);
    const animations = timing.mock.calls.filter(([, config]) => config.useNativeDriver);
    const frameMs = 1000 / 60;
    const current = animations.filter(([, config]) => config.duration === 4 * frameMs);
    expect(current).toHaveLength(1);
    const outgoing = current[0][1];
    expect(outgoing.easing!(59 / outgoing.duration!)).toBeLessThan(1);
    expect(outgoing.easing!(60 / outgoing.duration!)).toBeCloseTo(1);
    if (boundary === 192) return;
    const next = animations.find(([, config]) => config.duration === 119 * frameMs);
    expect(next).toBeDefined();
    const [, config] = next!;
    const at = (ms: number) => config.easing!(ms / config.duration!);
    expect(at(1979)).toBeLessThan(1);
    expect(at(1980)).toBeCloseTo(1);
    expect(at(55)).toBe(0);
    expect(at(60)).toBeGreaterThan(0);
    expect(at(90)).toBeGreaterThan(at(60));
    const pending = screen!.root.findAllByProps({ testID: "tab-playhead-2" })[0];
    const opacity = StyleSheet.flatten(pending.props.style).opacity;
    const raw = next![0] as Animated.Value & { __getValue(): number };
    const initial = raw.__getValue();
    const first = initial + at(60) * (Number(config.toValue) - initial);
    raw.setValue((initial + first) / 2);
    expect(opacity.__getValue()).toBe(0);
    raw.setValue(first);
    expect(opacity.__getValue()).toBeCloseTo(1);
  } finally {
    timing.mockRestore();
    jest.useRealTimers();
  }
});

test("playback autoscrolls when the staff changes, not on each cursor tick", async () => {
  jest.useFakeTimers();
  const scroll = jest
    .spyOn(VirtualizedList.prototype, "scrollToIndex")
    .mockImplementation(() => {});
  try {
    let position = 0;
    const listeners = new Set<() => void>();
    const transport = {
      ...mockTransport({ ...example, barCount: 5 }),
      status: "playing" as const,
      positionSource: {
        getSnapshot: () => position,
        subscribe: (listener: () => void) => {
          listeners.add(listener);
          return () => {
            listeners.delete(listener);
          };
        }
      }
    };
    const seek = (tick: number) =>
      act(async () => {
        position = tick;
        listeners.forEach((listener) => listener());
      });
    await act(async () => {
      screen = Renderer.create(
        <TablaturePanel {...props(transport)} standalone />
      );
    });
    await press(screen!, "TabActionsMenu");
    await press(screen!, "TabBarsPerRow 3");
    expect(scroll).toHaveBeenCalledTimes(1);
    for (const tick of [1, 12, 49, 96, 192]) await seek(tick);
    expect(scroll).toHaveBeenCalledTimes(1);
    const list = screen!.root.findByType(VirtualizedList);
    await act(async () => list.props.onScrollBeginDrag());
    await seek(288);
    expect(scroll).toHaveBeenCalledTimes(1);
    await act(async () => list.props.onScrollEndDrag());
    await act(async () => jest.advanceTimersByTime(1000));
    await act(async () => list.props.onMomentumScrollBegin());
    await act(async () => jest.advanceTimersByTime(1500));
    expect(scroll).toHaveBeenCalledTimes(1);
    await act(async () => list.props.onMomentumScrollEnd());
    await act(async () => jest.advanceTimersByTime(1499));
    expect(scroll).toHaveBeenCalledTimes(1);
    await act(async () => jest.advanceTimersByTime(1));
    expect(scroll).toHaveBeenCalledTimes(2);
    expect(scroll).toHaveBeenLastCalledWith(
      expect.objectContaining({ index: 1 })
    );
    expect(
      screen!.root.findAllByProps({ testID: "tab-playhead-0" })
    ).toHaveLength(0);
    expect(
      screen!.root.findAllByProps({ testID: "tab-playhead-3" }).length
    ).toBeGreaterThan(0);
    await act(async () => {
      list.props.onScrollBeginDrag();
      list.props.onScrollEndDrag();
    });
    await act(async () => jest.advanceTimersByTime(1500));
    expect(scroll).toHaveBeenCalledTimes(3);
    expect(scroll).toHaveBeenLastCalledWith(
      expect.objectContaining({ index: 1 })
    );
    await act(async () => list.props.onScrollBeginDrag());
    scroll.mockClear();
    await act(async () =>
      screen!.update(
        <TablaturePanel
          {...props({ ...transport, status: "idle" })}
          standalone
        />
      )
    );
    expect(scroll).not.toHaveBeenCalled();
  } finally {
    scroll.mockRestore();
    jest.useRealTimers();
  }
});

test("drag selects from the initial touch and can reverse after extending", async () => {
  const onRange = jest.fn();
  await act(async () => {
    screen = Renderer.create(
      <TablatureBar
        tab={example}
        bar={0}
        tick={0}
        compact
        grid={24}
        onCell={jest.fn()}
        onRange={onRange}
      />
    );
  });
  const detector = screen!.root.findByType(GestureDetector);
  const staff = detector
    .findAllByType(View)
    .find((node) => node.props.onLayout)!;
  await act(async () =>
    staff.props.onLayout({ nativeEvent: { layout: { width: 432 } } })
  );
  await act(async () => {
    const { handlers } = detector.props.gesture;
    handlers.onBegin({ x: 145 });
    handlers.onStart({ x: 240, translationX: 0 });
    expect(onRange).toHaveBeenLastCalledWith({ start: 24, end: 72 }, true);
    handlers.onUpdate({ x: 60 });
    expect(onRange).toHaveBeenLastCalledWith({ start: 0, end: 48 }, true);
    handlers.onFinalize();
    expect(onRange).toHaveBeenLastCalledWith({ start: 0, end: 48 });
  });
});

test("a long press opens note actions next to the finger without changing loop range", async () => {
  const { base } = await editable(example);
  const target = screen!.root
    .findAll(
      (node) =>
        node.props.accessibilityRole === "button" &&
        typeof node.props.onLongPress === "function"
    )
    .filter((node) =>
      node.props.accessibilityLabel?.includes('"string":1,"fret":7')
    )
    .at(-1)!;
  await act(async () => target.props.onLongPress());
  expect(base.setRange).toHaveBeenLastCalledWith(null);
  expect(button(screen!, "TabCopyNotes")).toBeDefined();
  expect(button(screen!, "TabDuplicateNotes")).toBeDefined();
  await press(screen!, "TabCancelSelection");
  expect(base.setRange).toHaveBeenLastCalledWith(null);
  expect(button(screen!, "TabCopyNotes")).toBeUndefined();
});

test("right arrow visits an empty position inside the bar before adding another bar", async () => {
  const initial = normalizeTablature({
    ...emptyTablature(),
    notes: [{ string: 5, fret: 3, tick: 0, duration: 24 }]
  })!;
  const { updates } = await editable(initial);
  await pressNote(1, 3);
  await press(screen!, "TabNextPosition");
  expect(updates).toHaveLength(0);
  expect(
    button(screen!, 'TabEmptyCell:{"string":1,"bar":1,"beat":2}').props
      .accessibilityState.selected
  ).toBe(true);
  await press(screen!, "TabFret: 5");
  expect(updates.at(-1)?.notes.at(-1)).toMatchObject({
    tick: 24,
    fret: 5,
    duration: 24
  });
});

test("entering a fret into a rest keeps its silent remainder and never overlaps the new note", async () => {
  const initial = normalizeTablature({
    ...emptyTablature(),
    rests: [{ tick: 0, duration: 48 }]
  })!;
  const { updates } = await editable(initial);
  await press(screen!, 'TabEmptyCell:{"string":1,"bar":1,"beat":1}');
  await press(screen!, "TabFret: 3");
  expect(updates.at(-1)?.notes[0]).toMatchObject({
    tick: 0,
    fret: 3,
    duration: 24
  });
  expect(updates.at(-1)?.rests).toEqual([{ tick: 24, duration: 24 }]);
});

test("the fretboard shows simultaneous strings and can be collapsed", async () => {
  const bass = { string: 0, fret: 0, tick: 0, duration: 24 };
  const { updates } = await editable({ ...emptyTablature(), notes: [bass] });
  await press(screen!, 'TabEmptyCell:{"string":3,"bar":1,"beat":1}');
  await press(screen!, "TabFret: 2");
  const markers = () =>
    screen!.root.findAllByProps({
      accessibilityLabel: "TabString 6, TabFret 0; TabString 3, TabFret 2"
    });
  expect(markers().length).toBeGreaterThan(0);
  await press(screen!, "Fingering");
  expect(markers()).toHaveLength(0);
  await press(screen!, "TabViewNotes");
  expect(button(screen!, "Fingering").props.accessibilityState.expanded).toBe(
    false
  );
  await press(screen!, "Fingering");
  expect(markers().length).toBeGreaterThan(0);
  expect(updates).toHaveLength(1);
});

test("the fretboard follows the played chord independently of the editor selection", async () => {
  let tick = 0;
  const end = jest.spyOn(score, "tabNoteEnd");
  const listeners = new Set<() => void>();
  const transport = {
    ...mockTransport({
      ...emptyTablature(),
      notes: [
        { string: 0, fret: 3, tick: 12, duration: 24 },
        { string: 3, fret: 2, tick: 24, duration: 24 },
        { string: 5, fret: 1, tick: 24, duration: 24 }
      ]
    }),
    status: "playing" as const,
    positionSource: {
      getSnapshot: () => tick,
      subscribe(listener: () => void) {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      }
    }
  };
  await act(async () => {
    screen = Renderer.create(
      <TablaturePanel {...props(transport)} standalone />
    );
  });
  const markers = (label: string) =>
    screen!.root.findAllByProps({ accessibilityLabel: label });
  expect(button(screen!, "Fingering")).toBeDefined();
  expect(end).not.toHaveBeenCalled();
  expect(markers("TabString 6, TabFret 3")).toHaveLength(0);
  const movePlayback = (at: number) =>
    act(async () => {
      tick = at;
      listeners.forEach((listener) => listener());
    });
  const expandedSubscriptions = listeners.size;
  await press(screen!, "Fingering");
  await movePlayback(12);
  expect(end).not.toHaveBeenCalled();
  expect(listeners.size).toBe(expandedSubscriptions - 1);
  await press(screen!, "Fingering");
  expect(end).toHaveBeenCalledTimes(1);
  await movePlayback(13);
  expect(end).toHaveBeenCalledTimes(1);
  expect(markers("TabString 6, TabFret 3").length).toBeGreaterThan(0);
  await movePlayback(27);
  expect(markers("TabString 6, TabFret 3")).toHaveLength(0);
  expect(
    markers(
      "TabString 6, TabFret 3; TabString 3, TabFret 2; TabString 1, TabFret 1"
    ).length
  ).toBeGreaterThan(0);
  await movePlayback(36);
  expect(
    markers("TabString 3, TabFret 2; TabString 1, TabFret 1").length
  ).toBeGreaterThan(0);
  await movePlayback(48);
  expect(
    markers("TabString 3, TabFret 2; TabString 1, TabFret 1")
  ).toHaveLength(0);
  expect(button(screen!, "Fingering")).toBeDefined();
  end.mockRestore();
});

test("the fretboard keeps a tied ringing note visible until its rest, including on seek", async () => {
  const { TablatureFretboard } = require("../src/screens/play/tablature-fretboard");
  const tab = score.normalizeTablature({
    ...emptyTablature(120),
    version: 3,
    notes: [
      { string: 0, fret: 3, tick: 0, duration: 24, tie: true, techniques: ["letRing"] },
      { string: 0, fret: 3, tick: 24, duration: 24 }
    ],
    rests: [{ tick: 72, duration: 24 }]
  })!;
  const board = (tick: number) => (
    <TablatureFretboard notes={[]} tick={tick} playingTab={tab} />
  );
  await act(async () => {
    screen = Renderer.create(board(54));
  });
  for (const tick of [54, 72, 12, 24, 48, 71.5, 72]) {
    await act(async () => screen!.update(board(tick)));
    const markers = screen!.root.findAllByProps({
      accessibilityLabel: "TabString 6, TabFret 3"
    });
    expect(markers.length > 0).toBe(tick < 72);
  }
});

test("replaying a long score reuses the fretboard's shared string index", async () => {
  const {
    TablatureFretboard
  } = require("../src/screens/play/tablature-fretboard");
  let reads = 0;
  const notes = new Proxy(
    Array.from({ length: 4096 }, (_, index) => ({
      tick: index * 6,
      duration: 6,
      string: index % 6,
      fret: index % 12
    })),
    {
      get(target, key, receiver) {
        if (typeof key === "string" && /^\d+$/.test(key)) reads++;
        return Reflect.get(target, key, receiver);
      }
    }
  );
  const tab = { ...emptyTablature(), notes };
  score.tabNotesByString(notes);
  reads = 0;
  const board = (playing: boolean) => (
    <TablatureFretboard
      notes={[]}
      tick={4095 * 6}
      playingTab={playing ? tab : undefined}
    />
  );
  await act(async () => {
    screen = Renderer.create(board(true));
  });
  await act(async () => screen!.update(board(false)));
  await act(async () => screen!.update(board(true)));
  expect(reads).toBe(0);
  expect(
    screen!.root.findAllByProps({
      accessibilityLabel: "TabString 3, TabFret 3"
    }).length
  ).toBeGreaterThan(0);
});

test("notes mode spells a pitch, offers other fingerings, and retains the simultaneous bass", async () => {
  const bass = { string: 0, fret: 0, tick: 0, duration: 24 };
  const { updates } = await editable({ ...emptyTablature(), notes: [bass] });
  await press(screen!, 'TabEmptyCell:{"string":3,"bar":1,"beat":1}');
  await press(screen!, "TabViewNotes");
  expect(button(screen!, "TabFret: 1")).toBeUndefined();
  await press(screen!, "♭");
  await press(screen!, "B");
  expect(updates.at(-1)?.notes).toEqual([
    bass,
    { string: 3, fret: 3, tick: 0, duration: 24, accidental: "flat" }
  ]);
  await press(screen!, "TabString 4, TabFret 8");
  expect(updates.at(-1)?.notes).toEqual([
    bass,
    { string: 2, fret: 8, tick: 0, duration: 24, accidental: "flat" }
  ]);
  await press(screen!, "TabViewTabs");
  await press(screen!, "TabViewCombined");
  expect(updates).toHaveLength(2);
});

test("the cursor handle forwards a tap to the note underneath it", async () => {
  const note = { string: 5, fret: 5, tick: 0, duration: 24 };
  const onNote = jest.fn();
  await act(async () => {
    screen = Renderer.create(
      <TablatureBar
        tab={{ ...emptyTablature(), notes: [note] }}
        bar={0}
        tick={0}
        notation
        notesOnly
        onNote={onNote}
        onCell={jest.fn()}
        onCursorMove={jest.fn()}
      />
    );
  });
  const head = screen!.root
    .findAllByType(G)
    .find((node) => node.props.testID === "tab-rhythm-event-0-1-24")!
    .findAllByType(Ellipse)[0];
  const staffTarget = screen!.root.findAll(
    (node) =>
      node.props.testID === "tab-column-target-0" &&
      typeof node.props.onPress === "function"
  )[0];
  const handle = button(screen!, "TabMoveCursor");
  const { left, top, width, height } = StyleSheet.flatten(
    handle.parent!.props.style
  );
  const staffTop = StyleSheet.flatten(staffTarget.props.style).top;
  const locationX = head.props.cx - left;
  const locationY = staffTop + head.props.cy - top;
  expect(locationX).toBeGreaterThanOrEqual(0);
  expect(locationX).toBeLessThan(width);
  expect(locationY).toBeGreaterThanOrEqual(0);
  expect(locationY).toBeLessThan(height);
  await act(async () =>
    handle.props.onPress({ nativeEvent: { locationX, locationY } })
  );
  expect(onNote).toHaveBeenCalledWith(note);
});

test("tapping a displaced notehead in notes mode deletes only that pitch", async () => {
  const lower = { string: 4, fret: 5, tick: 24, duration: 24 };
  const higher = { string: 5, fret: 1, tick: 24, duration: 24 };
  const later = { string: 5, fret: 3, tick: 48, duration: 24 };
  const { updates } = await editable({
    ...emptyTablature(),
    notes: [lower, higher, later]
  });
  await press(screen!, "TabViewNotes");
  const row = screen!.root
    .findAllByType(TablatureBar)
    .find(
      (candidate) => candidate.props.notesOnly && candidate.props.bar === 0
    )!;
  const staff = row
    .findAllByType(View)
    .find((candidate) => candidate.props.onLayout)!;
  await act(async () =>
    staff.props.onLayout({ nativeEvent: { layout: { width: 80 } } })
  );
  const event = row
    .findAllByType(G)
    .find((node) => node.props.testID === "tab-rhythm-event-24-1-24")!;
  const heads = event
    .findAllByType(Ellipse)
    .filter((node) => !node.props.testID)
    .sort((a, b) => b.props.cy - a.props.cy);
  expect(heads).toHaveLength(2);
  expect(
    Math.abs(heads[0].props.cx - heads[1].props.cx)
  ).toBeGreaterThanOrEqual(8);
  const target = row.findAll(
    (node) =>
      node.props.testID === "tab-column-target-0" &&
      typeof node.props.onPress === "function"
  )[0];
  const selectHead = (head: Renderer.ReactTestInstance, offset = 0) =>
    act(async () =>
      target.props.onPress({
        nativeEvent: {
          locationX: head.props.cx,
          locationY: head.props.cy + offset
        }
      })
    );
  const focus = (string: number) =>
    event
      .findAllByType(Ellipse)
      .find(
        (node) => node.props.testID === `tab-notation-selected-24-${string}`
      );
  await selectHead(heads[0]);
  expect(focus(lower.string)?.props).toMatchObject({
    cx: heads[0].props.cx,
    cy: heads[0].props.cy
  });
  const laterHead = row
    .findAllByType(G)
    .find((node) => node.props.testID === "tab-rhythm-event-48-1-24")!
    .findAllByType(Ellipse)[0];
  await selectHead(laterHead);
  await selectHead(heads[1], -7);
  expect(focus(lower.string)).toBeUndefined();
  expect(focus(higher.string)?.props).toMatchObject({
    cx: heads[1].props.cx,
    cy: heads[1].props.cy
  });
  const removed = higher;
  expect(button(screen!, "TabDeleteNote")?.props.disabled).toBe(false);
  await press(screen!, "TabDeleteNote");
  expect(updates.at(-1)?.notes).toEqual(
    [lower, higher, later].filter((note) => note !== removed)
  );
  expect(updates.at(-1)?.emptyPositions).toEqual([
    {
      string: removed.string,
      tick: 24,
      duration: 24
    }
  ]);
});

test("a rest on a tab column is replaced on the chosen bass string", async () => {
  const later = { string: 5, fret: 1, tick: 48, duration: 24 };
  const { updates } = await editable({
    ...emptyTablature(),
    notes: [later],
    rests: [{ tick: 24, duration: 24 }]
  });
  await press(screen!, 'TabEmptyCell:{"string":6,"bar":1,"beat":2}');
  await press(screen!, "TabFret: 3");
  expect(updates.at(-1)?.notes).toEqual([
    { string: 0, fret: 3, tick: 24, duration: 24 },
    later
  ]);
  expect(updates.at(-1)?.rests).toEqual([]);
});

test("holding a bar header copies that bar and paste replaces only the chosen bar", async () => {
  const { updates } = await editable(example);
  const second = button(screen!, 'TabBarActions:{"bar":2}');
  expect(second.props.onLongPress).toBeDefined();
  await act(async () => second.props.onLongPress());
  await press(screen!, "TabCopyBar");
  expect(updates).toHaveLength(0);
  await act(async () =>
    button(screen!, 'TabBarActions:{"bar":1}').props.onLongPress()
  );
  await press(screen!, "TabPasteBar");
  expect(updates.at(-1)?.notes).toEqual([
    { ...example.notes[2], tick: 0 },
    example.notes[2]
  ]);
});

test("selecting a range copies notes, rests and trailing empty bars", async () => {
  const first = { string: 0, fret: 3, tick: 0, duration: 24 };
  const second = { string: 1, fret: 5, tick: 96, duration: 12 };
  const rest = { tick: 108, duration: 24 };
  const { updates } = await editable({
    ...emptyTablature(),
    barCount: 4,
    notes: [first, second],
    rests: [rest]
  });
  const holdBar = (bar: number) =>
    act(async () =>
      button(screen!, `TabBarActions:{"bar":${bar}}`).props.onLongPress()
    );
  await holdBar(3);
  await press(screen!, "TabSelectBarRange");
  const rangeTarget = screen!.root.findAll(
    (node) =>
      node.props.testID === "tab-column-target-0" &&
      typeof node.props.onPress === "function"
  )[0];
  await act(async () =>
    rangeTarget.props.onPress({
      nativeEvent: { locationX: 0, locationY: 12, pageX: 40, pageY: 160 }
    })
  );
  await press(screen!, "TabCopyBar");
  expect(updates).toHaveLength(0);
  await holdBar(4);
  await press(screen!, "TabPasteBar");
  expect(updates.at(-1)?.barCount).toBe(6);
  expect(updates.at(-1)?.notes).toEqual([
    first,
    second,
    { ...first, tick: 288 },
    { ...second, tick: 384 }
  ]);
  expect(updates.at(-1)?.rests).toEqual([rest, { ...rest, tick: 396 }]);
});

test("playback cancels an unfinished bar range before editing resumes", async () => {
  const transport = mockTransport({ ...example, barCount: 4 });
  const render = (status: Transport["status"]) => (
    <TablaturePanel {...props({ ...transport, status })} standalone />
  );
  await act(async () => {
    screen = Renderer.create(render("idle"));
  });
  await act(async () =>
    button(screen!, 'TabBarActions:{"bar":1}').props.onLongPress()
  );
  await press(screen!, "TabSelectBarRange");
  expect(
    screen!.root.findAllByProps({ children: "TabChooseLastBar" }).length
  ).toBeGreaterThan(0);

  await act(async () => screen!.update(render("playing")));
  await act(async () => screen!.update(render("idle")));
  expect(
    screen!.root.findAllByProps({ children: "TabChooseLastBar" })
  ).toHaveLength(0);
  await act(async () =>
    button(screen!, 'TabBarActions:{"bar":3}').props.onLongPress()
  );
  expect(button(screen!, "TabSelectBarRange")).toBeDefined();
});

test("inserting before a pending repeat start keeps the start on its original music", async () => {
  const { updates } = await editable({ ...example, barCount: 4 });
  const holdBar = (bar: number) =>
    act(async () =>
      button(screen!, `TabBarActions:{"bar":${bar}}`).props.onLongPress()
    );
  await holdBar(2);
  await press(screen!, "TabRepeatStart");
  await holdBar(1);
  await press(screen!, "TabInsertBeforeBar");
  await holdBar(4);
  await press(screen!, "TabRepeatEnd");
  expect(updates.at(-1)?.repeats).toEqual([{ startBar: 2, endBar: 3 }]);
});

test("a range of bars can become a repeat without modifying the notes", async () => {
  const { updates } = await editable({ ...example, barCount: 3 });
  const holdBar = (bar: number) =>
    act(async () =>
      button(screen!, `TabBarActions:{"bar":${bar}}`).props.onLongPress()
    );
  await holdBar(3);
  await press(screen!, "TabSelectBarRange");
  await holdBar(1);
  await press(screen!, "TabRepeatSelectedBars");
  expect(updates.at(-1)?.repeats).toEqual([{ startBar: 0, endBar: 2 }]);
  expect(updates.at(-1)?.notes).toEqual(example.notes);
});

test("an existing repeat can be changed to four passes from its bar menu", async () => {
  const { updates } = await editable({
    ...example,
    repeats: [{ startBar: 0, endBar: 1 }]
  });
  await act(async () =>
    button(screen!, 'TabBarActions:{"bar":2}').props.onLongPress()
  );
  await press(screen!, "TabRepeatPasses");
  await press(screen!, 'TabRepeatPassValue:{"count":4}');
  expect(updates.at(-1)?.repeats).toEqual([
    { startBar: 0, endBar: 1, passes: 4 }
  ]);
});

test("holding an empty cell cuts its whole bar and preserves the clipboard for pasting", async () => {
  const initial = normalizeTablature({
    ...example,
    version: 3,
    rests: [{ tick: 120, duration: 24 }]
  })!;
  const { updates } = await editable(initial);
  const empty = button(screen!, 'TabEmptyCell:{"string":1,"bar":2,"beat":1}');
  await act(async () => empty.props.onLongPress());
  await press(screen!, "TabCutBar");
  expect(updates.at(-1)?.barCount).toBe(1);
  expect(updates.at(-1)?.notes).toEqual(initial.notes.slice(0, 2));
  await act(async () =>
    button(screen!, 'TabBarActions:{"bar":1}').props.onLongPress()
  );
  await press(screen!, "TabPasteBar");
  expect(updates.at(-1)?.notes).toEqual([{ ...initial.notes[2], tick: 0 }]);
  expect(updates.at(-1)?.rests).toEqual([{ tick: 24, duration: 24 }]);
});

test("bar delete shifts later music and the final bar remains editable", async () => {
  const { updates } = await editable(example);
  await act(async () =>
    button(screen!, 'TabBarActions:{"bar":1}').props.onLongPress()
  );
  await press(screen!, "TabDeleteBar");
  expect(updates.at(-1)?.notes).toEqual([{ ...example.notes[2], tick: 0 }]);
  await act(async () =>
    button(screen!, 'TabBarActions:{"bar":1}').props.onLongPress()
  );
  await press(screen!, "TabDeleteBar");
  expect(updates.at(-1)?.barCount).toBe(1);
  expect(updates.at(-1)?.notes).toEqual([]);
  expect(button(screen!, 'TabBarActions:{"bar":1}')).toBeDefined();
});

test("deleting the last bar keeps playback at the visible previous bar", async () => {
  const { base, updates } = await editable({ ...example, barCount: 3 });
  await act(async () =>
    button(screen!, 'TabBarActions:{"bar":3}').props.onLongPress()
  );
  await press(screen!, "TabDeleteBar");
  expect(updates.at(-1)?.barCount).toBe(2);
  expect(base.seek).toHaveBeenLastCalledWith(96);
});

test("the editor exposes all bars vertically without a pager or horizontal scrolling", async () => {
  const tab = { ...example, barCount: 40 };
  await editable(tab);
  await press(screen!, "TabActionsMenu");
  await press(screen!, "TabBarsPerRow 3");
  const { VirtualizedList, ScrollView } = require("react-native");
  const list = screen!.root.findByType(VirtualizedList);
  expect(
    list.props.getItem(
      list.props.data,
      list.props.getItemCount(list.props.data) - 1
    ).bar
  ).toBe(39);
  expect(button(screen!, "TabNextBar")).toBeUndefined();
  expect(button(screen!, "TabShowKeypad")).toBeUndefined();
  expect(
    screen!.root.findAllByType(ScrollView).some((node) => node.props.horizontal)
  ).toBe(false);
});

test.each(["combined", "tabs", "notes"])("dense rows scale both symbols and their positions in %s", async mode => {
  const tab = {
    ...emptyTablature(), barCount: 3,
    notes: Array.from({ length: 12 }, (_, i) => ({ tick: 24*i, string: 0, fret: 12, duration: 24 }))
  };
  await act(async () => {
    screen = Renderer.create(<TablatureBar tab={tab} bar={0} barCount={3} tick={0} initialWidth={720}
      compact notation={mode !== "tabs"} notesOnly={mode === "notes"} grid={24} onCell={jest.fn()} />);
  });
  const measure = async (width: number) => {
    const staff = screen!.root.findAllByType(View).find(node => node.props.onLayout)!;
    await act(async () => staff.props.onLayout({ nativeEvent: { layout: { width } } }));
    const head = screen!.root.findAllByType(Ellipse).find(node => node.props.transform && node.props.rx < 10);
    const fret = screen!.root.findAllByType(Text).find(node => node.props.children === 12);
    return {
      radius: head?.props.rx,
      size: fret && StyleSheet.flatten(fret.props.style).fontSize,
      divider: internalBarLines()[0].left
    };
  };
  const large = await measure(720);
  const small = await measure(375);
  expect(small.divider).toBeLessThan(large.divider);
  if (mode !== "tabs") expect(small.radius).toBeLessThan(large.radius);
  if (mode !== "notes") expect(small.size).toBeLessThan(large.size);
  expect(await measure(720)).toEqual(large);
});

test.each([320, 393, 430, 720])("shared accents clear the fret digits at width %i", async width => {
  const tab = normalizeTablature({
    ...emptyTablature(), barCount: 3,
    notes: [
      ...[3, 4, 5].map(string => ({ tick: 120, string, fret: string + 2, duration: 24, accent: "accent" })),
      { tick: 168, string: 2, fret: 11, duration: 48, accent: "strong" },
      { tick: 240, string: 1, fret: 8, duration: 24, accent: "accent" },
      { tick: 240, string: 2, fret: 7, duration: 24 }
    ]
  })!;
  await act(async () => {
    screen = Renderer.create(<TablatureBar tab={tab} bar={0} barCount={3} tick={0} initialWidth={width}
      compact notation grid={24} onCell={jest.fn()} />);
  });
  const marks = () => screen!.root.findAllByType(Text).filter(node => [">", ">>", "∧"].includes(node.props.children));
  expect(marks()).toHaveLength(0);
  const accents = screen!.root.findAllByType(SvgText).filter(node => node.props.testID?.startsWith("tab-accent-"));
  expect(accents.map(node => [node.props.testID, node.props.children])).toEqual([
    ["tab-accent-120", ">"], ["tab-accent-168", "∧"], ["tab-accent-240", ">"]
  ]);
  await act(async () => {
    screen!.update(<TablatureBar tab={tab} bar={0} barCount={3} tick={0} initialWidth={width}
      compact notation={false} grid={24} onCell={jest.fn()} />);
  });
  expect(marks().map(node => node.props.children)).toEqual([">", "∧", ">"]);
});

test.each([360, 375, 393, 430])("a tied subdivision cannot cross into the next measure at %i", async width => {
  const tab = normalizeTablature({
    ...emptyTablature(), version: 3, barCount: 3,
    notes: [
      ...[0,24,48,72].map(tick => ({ tick, string: 1, fret: 3, duration: 24 })),
      { tick: 72, string: 2, fret: 4, duration: 18 },
      { tick: 96, string: 1, fret: 4, duration: 24 }
    ]
  })!;
  await act(async () => {
    screen = Renderer.create(<TablatureBar tab={tab} bar={0} barCount={3} tick={0} initialWidth={width}
      compact notation grid={24} onCell={jest.fn()} />);
  });
  const head = screen!.root.findAllByType(G)
    .find(g => g.props.testID?.startsWith("tab-rhythm-event-90-1-"))!
    .findAllByType(Ellipse).find(node => node.props.transform)!.props;
  const divider = internalBarLines()[0];
  expect(head.cx + head.rx + head.strokeWidth/2).toBeLessThanOrEqual(divider.left);
  const sharp = screen!.root.findByProps({testID: "tab-notation-accidental-96-1"});
  expect(sharp.props.x - sharp.props.fontSize/4).toBeGreaterThanOrEqual(divider.left + divider.width);
});

test.each([true, false])("two-digit fret cells stay inside their bars after resize, notation %s", async notation => {
  const tab = {
    ...emptyTablature(), barCount: 2,
    notes: [0, 90, 96, 102, 191].map(tick => ({tick, string: 0, fret: 12, duration: 1}))
  };
  await act(async () => {
    screen = Renderer.create(<TablatureBar tab={tab} bar={0} barCount={2} tick={0} initialWidth={720}
      compact notation={notation} grid={24} onCell={jest.fn()} />);
  });
  for (const width of [320, 375, 393, 720]) {
    const staff = screen!.root.findAllByType(View).find(node => node.props.onLayout)!;
    await act(async () => staff.props.onLayout({ nativeEvent: { layout: { width } } }));
    const cells = screen!.root.findAllByType(View).find(node => node.props.testID === "tablature-string-0")!
      .findAllByType(View).map(node => StyleSheet.flatten(node.props.style))
      .filter(style => style?.height === "100%" && typeof style.start === "number" && style.width);
    expect(cells).toHaveLength(5);
    const line = internalBarLines()[0];
    expect(cells[0].start).toBeGreaterThanOrEqual(2);
    expect(cells[1].start + cells[1].width).toBeLessThanOrEqual(line.left);
    expect(cells[2].start).toBeGreaterThanOrEqual(line.left + 2);
    expect(cells[2].start + cells[2].width).toBeLessThanOrEqual(cells[3].start);
    expect(cells[4].start + cells[4].width).toBeLessThanOrEqual(width - (notation ? 46 : 32) - 2);
  }
});

test.each([false, true])("the last flag and displaced chord head fit the staff, chord %s", async chord => {
  const notes = [{ tick: 94.5, string: 0, fret: 7, duration: 1.5 }];
  if (chord) notes.push({ tick: 94.5, string: 1, fret: 4, duration: 1.5 });
  await act(async () => {
    screen = Renderer.create(<TablatureBar tab={{ ...emptyTablature(), notes }} bar={0}
      tick={0} initialWidth={320} compact notation notesOnly grid={24} onCell={jest.fn()} />);
  });
  const event = screen!.root.findAllByType(G)
    .find(node => node.props.testID?.startsWith("tab-rhythm-event-94.5-"))!;
  const heads = event.findAllByType(Ellipse).filter(node => node.props.transform);
  expect(heads).toHaveLength(notes.length);
  const right = 320 - 46 - 2;
  for (const {props: head} of heads)
    expect(head.cx + head.rx + head.strokeWidth / 2).toBeLessThanOrEqual(right);
  const flag = event.findAllByType(Path).find(node => node.props.d.includes("q"))!;
  const [x,, control,, end] = flag.props.d.match(/[-\d.]+/g).map(Number);
  // Horizontal extremum of the quadratic flag, including the stroke.
  expect(x + control ** 2 / (2 * control - end) + flag.props.strokeWidth / 2).toBeLessThanOrEqual(right);
});

test.each([280, 320, 393, 720])("the final augmentation dot clears the bar line at %i", async width => {
  const tab = normalizeTablature({
    ...emptyTablature(), version: 3,
    notes: [{ tick: 93.75, string: 1, fret: 3, duration: 2.25 }]
  })!;
  await act(async () => {
    screen = Renderer.create(<TablatureBar tab={tab} bar={0} tick={0} initialWidth={width}
      compact notation notesOnly grid={24} onCell={jest.fn()} />);
  });
  const dot = screen!.root.findAllByType(Ellipse)
    .find(node => node.props.testID?.startsWith("tab-augmentation-dot-"))!;
  expect(dot.props.cx + dot.props.rx).toBeLessThanOrEqual(width - 46 - 2);
});

test.each([280, 320, 393, 720])("a final short note stays inside the right bar line at %i", async width => {
  const tab = normalizeTablature({
    ...emptyTablature(), version: 3,
    notes: [0, 48, 95].map(tick => ({ tick, string: 1, fret: 12, duration: 1 }))
  })!;
  await act(async () => {
    screen = Renderer.create(<TablatureBar tab={tab} bar={0} tick={0} initialWidth={width}
      compact notation grid={24} onCell={jest.fn()} />);
  });
  const head = (tick: number) => screen!.root.findAllByType(G)
    .find(g => g.props.testID?.startsWith(`tab-rhythm-event-${tick}-1-`))!
    .findAllByType(Ellipse).find(node => node.props.transform)!.props;
  const last = head(95);
  expect(last.cx + last.rx + last.strokeWidth / 2).toBeLessThanOrEqual(width - 46 - 2);
  expect((last.cx - head(0).cx) / 95).toBeCloseTo((head(48).cx - head(0).cx) / 48);
});

test.each([false, true])("the first head fits inside the staff before a very short attack, playing %s", async playing => {
  const tab = normalizeTablature({
    ...emptyTablature(), version: 3,
    notes: [
      { string: 1, fret: 2, tick: 0, duration: 1 },
      { string: 1, fret: 3, tick: 1, duration: 23 },
      { string: 1, fret: 4, tick: 24, duration: 24 }
    ]
  })!;
  await act(async () => {
    screen = Renderer.create(<TablatureBar tab={tab} bar={0} tick={0} initialWidth={320}
      smoothPlayback={playing} compact notation onCell={jest.fn()} />);
  });
  // The 23-tick note includes tied fragments before the third attack.
  const [first, second, third] = [0, 1, 24].map(tick => screen!.root.findAllByType(G)
    .find(g => g.props.testID?.startsWith(`tab-rhythm-event-${tick}-1-`))!
    .findAllByType(Ellipse).find(node => node.props.transform)!.props);
  expect(first.cx - first.rx - first.strokeWidth / 2).toBeGreaterThanOrEqual(0);
  expect((second.cx - first.cx) * 24).toBeCloseTo(third.cx - first.cx);
});

test.each([320, 393, 720])("only sustained heads share the space between timed attacks at %i", async width => {
  const tab = normalizeTablature({
    ...emptyTablature(), version: 3,
    notes: [
      {tick: 0, string: 2, fret: 5, duration: 24},
      {tick: 0, string: 1, fret: 3, duration: 18},
      {tick: 24, string: 2, fret: 5, duration: 24},
      {tick: 48, string: 2, fret: 5, duration: 24}
    ]
  })!;
  const moved = jest.fn();
  const row = (tick: number) => <TablatureBar tab={tab} bar={0} tick={tick}
    initialWidth={width} grid={24} compact notation onCell={jest.fn()} onPlayheadPosition={moved} />;
  await act(async () => { screen = Renderer.create(row(0)); });
  const x = (tick: number) => screen!.root.findAllByType(G)
    .find(g => g.props.testID?.startsWith(`tab-rhythm-event-${tick}-1-`))!
    .findAllByType(Ellipse).find(e => e.props.transform)!.props.cx;
  expect(x(18) - x(0)).toBeCloseTo(x(24) - x(18));
  for (const tick of [0, 6, 12, 18, 24, 48]) {
    await act(async () => screen!.update(row(tick)));
    expect(moved.mock.lastCall![0]).toBeCloseTo(x(0) + (x(48) - x(0)) * tick / 48);
    if (tick % 24 === 0) expect(moved.mock.lastCall![0]).toBeCloseTo(x(tick));
  }
});

test.each([false, true])("explicit ties only move when there is no other attack (mixed %s)", async mixed => {
  const tab = normalizeTablature({
    ...emptyTablature(), version: 3,
    notes: [
      { string: 1, fret: 2, tick: 0, duration: 2, tie: true },
      { string: 1, fret: 2, tick: 2, duration: 10 },
      ...(mixed ? [{ string: 4, fret: 0, tick: 2, duration: 10 }] : []),
      { string: 1, fret: 4, tick: 12, duration: 12 }
    ]
  })!;
  await act(async () => {
    screen = Renderer.create(<TablatureBar tab={tab} bar={0} tick={0} initialWidth={360}
      selected={{ string: 1, tick: 2 }} compact notation onCell={jest.fn()} />);
  });
  const x = (tick: number) => screen!.root.findAllByType(G)
    .find(g => g.props.testID?.startsWith(`tab-rhythm-event-${tick}-1-`))!
    .findAllByType(Ellipse).find(e => e.props.transform)!.props.cx;
  const gap = x(2) - x(0);
  if (mixed) expect(gap * 6).toBeCloseTo(x(12) - x(0));
  else expect(gap).toBeGreaterThanOrEqual(10.2);
  expect(screen!.root.findByProps({ testID: "tab-notation-selected-2-1" }).props.cx).toBeCloseTo(x(2));
  expect(screen!.root.findByProps({ testID: "tab-notation-tie-0-2-1" })).toBeDefined();
});

test("close reattacks keep their timed centers and do not narrow a later note after a rest", async () => {
  const tab = normalizeTablature({
    ...emptyTablature(), version: 3,
    notes: [0, 3, 24].map(tick => ({ tick, string: 2, fret: 3, duration: 3 }))
  })!;
  await act(async () => {
    screen = Renderer.create(<TablatureBar tab={tab} bar={0} tick={0}
      initialWidth={342} compact notation onCell={jest.fn()} />);
  });
  const heads = screen!.root.findAllByType(Ellipse).filter(head => head.props.transform);
  expect(heads).toHaveLength(3);
  const [first, second, later] = heads.map(head => head.props);
  const gap = second.cx - first.cx;
  expect(gap * 8).toBeCloseTo(later.cx - first.cx);
  expect(gap).toBeGreaterThan(first.rx + second.rx + first.strokeWidth);
  expect(later.rx).toBe(4.5);
});

test.each([320, 393, 430, 720])("tied fragments leave room for the next attack without moving the beat at width %i", async width => {
  const tab = normalizeTablature({
    ...emptyTablature(), version: 3,
    notes: [0, 19, 38].map(tick => ({ tick, string: 4, fret: 3, duration: 19 }))
  })!;
  await act(async () => {
    screen = Renderer.create(<TablatureBar tab={tab} bar={0} tick={0} notation compact
      initialWidth={width - 16} onCell={jest.fn()} />);
  });
  const x = (tick: number) => screen!.root.findAllByType(G)
    .find(g => g.props.testID?.startsWith(`tab-rhythm-event-${tick}-1-`))!
    .findAllByType(Ellipse).find(e => e.props.transform)!.props.cx;
  expect(x(19) - x(0)).toBeCloseTo(x(38) - x(19));
  for (const tick of [0, 19]) {
    expect(x(tick + 19) - x(tick + 18)).toBeGreaterThanOrEqual(10.2);
    expect(x(tick + 18) - x(tick + 12)).toBeGreaterThanOrEqual(10.2);
  }
});

test.each([390, 393, 430])("three requested bars keep tied heads clear of the next attack at %i", async width => {
  const tab = normalizeTablature({
    ...emptyTablature(), version: 3, barCount: 3,
    notes: [0, 96, 192].flatMap(tick => [
      { tick, string: 1, fret: 2, duration: 42 },
      { tick, string: 2, fret: 3, duration: 48 },
      { tick: tick + 48, string: 2, fret: 5, duration: 48 }
    ])
  })!;
  await act(async () => {
    screen = Renderer.create(<TablatureBar tab={tab} bar={0} tick={0} barCount={3}
      notation compact grid={24} initialWidth={width - 16} onCell={jest.fn()} />);
  });
  const x = (tick: number) => screen!.root.findAllByType(G)
    .find(g => g.props.testID?.startsWith(`tab-rhythm-event-${tick}-1-`))!
    .findAllByType(Ellipse).find(e => e.props.transform)!.props.cx;
  for (const start of [0, 96, 192]) {
    expect(x(start + 48) - x(start + 42)).toBeGreaterThanOrEqual(10.2);
    expect(x(start + 48) - x(start)).toBeCloseTo(x(48) - x(0));
  }
});

test.each([320, 393, 430, 720])("a short final tied subdivision fits between noteheads at width %i", width => {
  const tab = normalizeTablature({
    ...emptyTablature(), barCount: 4,
    notes: [24, 42, 48].map((duration, string) => ({ tick: 192, string, fret: 0, duration }))
  })!;
  const row = tablatureRows(tab, width, 24).find(r => r.start <= 192 && r.end > 192)!;
  expect((width - 64) * 6 / (row.end - row.start)).toBeGreaterThanOrEqual(10.2);
});

test("staff rows pack sparse bars and keep a dense measure on one row", () => {
  const sparse = { ...emptyTablature(), barCount: 5 };
  expect(tablatureRows(sparse, 390)).toEqual([
    { bar: 0, start: 0, end: 288 },
    { bar: 3, start: 288, end: 480 }
  ]);
  expect(tablatureRows(sparse, 700)).toEqual([{ bar: 0, start: 0, end: 480 }]);
  const tab = normalizeTablature({
    ...emptyTablature(),
    notes: Array.from({ length: 32 }, (_, i) => ({
      string: 5,
      fret: i % 12,
      tick: i * 3,
      duration: 3
    }))
  })!;
  const rows = tablatureRows(tab, 320, 3);
  expect(rows).toEqual([{ bar: 0, start: 0, end: 96 }]);
});

test.each([280, 390, 720])(
  "the cursor follows fractional notes across staff boundaries at width %s",
  (width) => {
    const barSize = 84;
    const tab: Tablature = {
      ...emptyTablature(80, 7, 8),
      version: 3,
      barCount: 256,
      notes: Array.from({ length: 256 }, (_, bar) =>
        Array.from({ length: bar % 3 === 0 ? 32 : 2 }, (_, position) => ({
          string: position % 6,
          fret: position % 12,
          tick: bar * barSize + 2 * position + (position % 4) / 960,
          duration: 1
        }))
      ).flat()
    };
    const rows = staffRows.indexStaffRows(tab, width, 12);
    let previousEnd = 0;
    for (let index = 0; index < rows.count; index++) {
      const row = rows.get(index);
      expect(row.start).toBe(previousEnd);
      expect(rows.atTick(row.start)).toBe(index);
      expect(rows.atTick(row.end - 1 / 1920)).toBe(index);
      previousEnd = row.end;
    }
    expect(previousEnd).toBe(256 * barSize);
    expect(rows.atTick(previousEnd)).toBe(-1);
    for (const note of tab.notes) {
      const row = rows.get(rows.atTick(note.tick));
      expect(note.tick).toBeGreaterThanOrEqual(row.start);
      expect(note.tick).toBeLessThan(row.end);
    }
  }
);

test("bar actions insert before and duplicate the selected bar", async () => {
  const { updates } = await editable(example);
  const staff = () =>
    screen!.root
      .findAllByType(TablatureBar)
      .find((node) => typeof node.props.onBarLongPress === "function")!;
  await act(async () => staff().props.onBarLongPress(0, { x: 140, y: 400 }));
  await press(screen!, "TabDuplicateBar");
  expect(updates.at(-1)!.barCount).toBe(3);
  expect(updates.at(-1)!.notes).toContainEqual(
    expect.objectContaining({ fret: 7, tick: 120 })
  );
  await act(async () => staff().props.onBarLongPress(0, { x: 140, y: 400 }));
  await press(screen!, "TabInsertBeforeBar");
  expect(updates.at(-1)!.barCount).toBe(4);
  expect(updates.at(-1)!.notes.every((note) => note.tick >= 96)).toBe(true);
});

test.each([true, false])(
  "multi-track edits submit shared notes in one commit (accepted %s)",
  async (accept) => {
    const tab = normalizeTablature({ ...example, tracks: [example] })!;
    const transport = mockTransport(tab);
    const commit = jest.fn((candidate: Tablature) =>
      accept ? normalizeTablature(candidate, tab) : undefined
    );
    await act(async () => {
      screen = Renderer.create(
        <TablaturePanel {...props({ ...transport, commitEditorTab: commit })} />
      );
    });
    await press(screen!, "TabFullView");
    const staff = screen!.root
      .findAllByType(TablatureBar)
      .find((node) => typeof node.props.onBarLongPress === "function")!;
    await act(async () => staff.props.onBarLongPress(0, { x: 140, y: 400 }));
    await press(screen!, "TabDuplicateBar");
    expect(commit).toHaveBeenCalledTimes(1);
    expect(transport.setTab).not.toHaveBeenCalled();
    const candidate = commit.mock.calls[0][0];
    expect(candidate.notes[0]).toBe(tab.notes[0]);
    expect(candidate.tracks![0].notes[0]).toBe(tab.tracks![0].notes[0]);
    expect(candidate.barCount).toBe(3);
    expect(tab.barCount).toBe(2);
  }
);

test.each([0, 1])(
  "duplicating measured bar %i keeps its pulse across tracks",
  async (bar) => {
    const tab = normalizeTablature({
      version: 3,
      tempo: 120,
      beatsPerBar: 3,
      grid: [
        { numerator: 3, denominator: 4, beats: [0, 0.5, 1, 1.5] },
        {
          numerator: 7,
          denominator: 8,
          beats: [1.5, 1.75, 2, 2.25, 2.5, 2.75, 3, 3.5]
        }
      ],
      notes: [
        { tick: 0, string: 0, fret: 3, duration: 12 },
        { tick: 72, string: 0, fret: 5, duration: 12 }
      ],
      tracks: [
        {
          version: 3,
          notes: [{ tick: 72, string: 1, fret: 7, duration: 12 }]
        }
      ]
    })!;
    const { updates } = await editable(tab);
    const staff = screen!.root
      .findAllByType(TablatureBar)
      .find((node) => typeof node.props.onBarLongPress === "function")!;
    await act(async () => staff.props.onBarLongPress(bar, { x: 140, y: 400 }));
    await press(screen!, "TabDuplicateBar");
    const saved = updates.at(-1)!;
    expect(saved).toBeDefined();
    expect(saved.grid?.map((row) => row.numerator)).toEqual(
      bar ? [3, 7, 7] : [3, 3, 7]
    );
    expect(saved.grid?.[bar + 1].beats).toEqual(
      bar ? [3.5, 3.75, 4, 4.25, 4.5, 4.75, 5, 5.5] : [1.5, 2, 2.5, 3]
    );
    expect(saved.notes.map((n) => n.tick)).toEqual([0, 72, bar ? 156 : 144]);
    expect(saved.tracks?.[0].notes.map((n) => n.tick)).toEqual([
      bar ? 72 : 144
    ]);
  }
);

test("adding a second guitar keeps the first part and edits the new part independently", async () => {
  const first = { string: 5, fret: 4, tick: 0, duration: 24 };
  const { updates } = await editable({ ...emptyTablature(), notes: [first] });
  await press(screen!, "TabChooseTrack");
  await press(screen!, "TabAddTrack");
  await press(screen!, "guitar");
  expect(updates.at(-1)?.tracks).toHaveLength(1);
  expect(button(screen!, "TabChooseTrack").props.accessibilityValue.text).toBe(
    "guitar 2"
  );
  await press(screen!, 'TabEmptyCell:{"string":1,"bar":1,"beat":1}');
  await press(screen!, "TabFret: 7");
  expect(updates.at(-1)?.notes).toEqual([first]);
  expect(updates.at(-1)?.tracks?.[0].notes).toEqual([
    { string: 5, fret: 7, tick: 0, duration: 24 }
  ]);
  await press(screen!, "TabChooseTrack");
  await press(screen!, "guitar 1");
  expect(button(screen!, "TabChooseTrack").props.accessibilityValue.text).toBe(
    "guitar 1"
  );
  expect(
    screen!.root
      .findAllByType(TablatureBar)
      .every(
        (row) =>
          row.props.tab.notes.length === 1 &&
          row.props.tab.notes[0].fret === first.fret
      )
  ).toBe(true);
});

test.each([undefined, "bass", "drums"] as const)(
  "interruption cancels a pending editor audition for %s",
  async instrument => {
    const hook = jest.spyOn(audition, "useTablaturePreview").mockImplementation(
      jest.requireActual<typeof audition>("../src/screens/play/use-tablature-preview").useTablaturePreview
    );
    const listen = jest.spyOn(performanceAudio, "listen");
    const support = performanceAudio.preparedFingeringSupported;
    try {
      performanceAudio.preparedFingeringSupported = true;
      await editable(normalizeTablature({ ...emptyTablature(), instrument })!);
      const staff = screen!.root.findByType(TablatureBar);
      await act(async () => staff.props.onCell({ string: 0, tick: 0 }));
      let ready!: (value: boolean) => void;
      const probe = jest.mocked(performanceAudio.prepareFingering);
      probe.mockClear().mockReturnValueOnce(new Promise(resolve => { ready = resolve; }));
      jest.mocked(performanceAudio.guitarString).mockClear();
      const key = instrument === "drums" ? "TabDrumKick" : "TabFret: 7";
      await press(screen!, key);
      expect(probe).toHaveBeenCalledTimes(1);
      await act(async () => {
        listen.mock.lastCall![0]({ state: "playbackInterrupted" });
        ready(true);
      });
      expect(performanceAudio.guitarString).not.toHaveBeenCalled();
      const updated = screen!.root.findAllByType(TablatureBar).find(row => row.props.bar === 0)!;
      probe.mockResolvedValueOnce(true);
      await act(async () => updated.props.onNote(updated.props.tab.notes[0]));
      expect(performanceAudio.guitarString).toHaveBeenCalledTimes(1);
      expect(performanceAudio.guitarString).toHaveBeenCalledWith(probe.mock.calls[0][0], 0);
    } finally {
      listen.mockRestore();
      hook.mockRestore();
      performanceAudio.preparedFingeringSupported = support;
    }
  }
);

test("a new bass part uses four strings without changing the original guitar", async () => {
  const first = { string: 5, fret: 4, tick: 0, duration: 24 };
  const { updates } = await editable({ ...emptyTablature(), notes: [first] });
  await press(screen!, "TabChooseTrack");
  await press(screen!, "TabAddTrack");
  await press(screen!, "TabBass");
  await press(screen!, 'TabEmptyCell:{"string":1,"bar":1,"beat":1}');
  await press(screen!, "TabFret: 7");
  expect(updates.at(-1)?.notes).toEqual([first]);
  expect(updates.at(-1)?.tracks?.[0]).toMatchObject({
    instrument: "bass",
    tuning: [28, 33, 38, 43],
    notes: [{ string: 3, fret: 7, tick: 0, duration: 24 }]
  });
});

test("the drum keypad toggles independent hits on the same beat", async () => {
  const guitar = { string: 5, fret: 4, tick: 0, duration: 24 };
  const { updates } = await editable({ ...emptyTablature(), notes: [guitar] });
  await press(screen!, "TabChooseTrack");
  await press(screen!, "TabAddTrack");
  await press(screen!, "MetronomeDrums");
  const staff = screen!.root.findByType(TablatureBar);
  await act(async () => staff.props.onCell({ string: 0, tick: 0 }));
  await press(screen!, "TabDrumKick");
  await press(screen!, "TabDrumHat");
  expect(updates.at(-1)?.tracks?.[0]).toMatchObject({
    instrument: "drums",
    notes: [
      { string: 0, fret: 0, tick: 0 },
      { string: 3, fret: 0, tick: 0 }
    ]
  });
  await press(screen!, "TabDrumRide");
  expect(updates.at(-1)?.tracks?.[0].notes.at(-1)).toMatchObject({
    string: 5,
    fret: 1
  });
  await press(screen!, "TabDrumCymbal");
  expect(updates.at(-1)?.tracks?.[0].notes.at(-1)).toMatchObject({
    string: 5,
    fret: 0
  });
  await press(screen!, "TabDrumCymbal");
  await press(screen!, "TabDrumKick");
  expect(updates.at(-1)?.tracks?.[0].notes).toEqual([
    { string: 3, fret: 0, tick: 0, duration: 24 }
  ]);
  expect(updates.at(-1)?.notes).toEqual([guitar]);
});

test.each([305, 306, 307, 390])("track menu fits width %i with long part names", async width => {
  jest.mocked(useWindowDimensions).mockReturnValue({
    width, height: 640, scale: 1, fontScale: 1
  });
  const first = emptyTablature();
  const trackName = "Extended acoustic guitar part with a very long name";
  const transport = mockTransport({
    ...first, tracks: [{ ...first, trackName }, first, first, first]
  });
  await act(async () => {
    screen = Renderer.create(<TablaturePanel {...props(transport)} standalone />);
  });
  await press(screen!, "TabChooseTrack");
  const menu = screen!.root.findByProps({ accessibilityRole: "menu" });
  expect(StyleSheet.flatten(menu.props.style).width).toBeLessThanOrEqual(width - 12);
  expect(menu.findAll(node => node.props.children === trackName && node.props.numberOfLines === 1).length).toBeGreaterThan(0);
  const sliders = menu.findAll(node => node.props.accessibilityRole === "adjustable" && typeof node.type === "string");
  expect(sliders).toHaveLength(5);
});

test.each([319,320,321,390])("tapping empty staff paper uses the playback timeline at width %i", async width=>{
  const seek=jest.fn();
  await act(async()=>{
    screen=Renderer.create(<TablatureBar tab={{...emptyTablature(),barCount:2}} initialWidth={width} bar={1} tick={96} readOnly smoothPlayback onSeek={seek} />);
  });
  const target=screen!.root.findAllByProps({ testID: "tab-seek-target-1" }).find(n=>n.props.onPress)!;
  const left=14;
  const span=width-32-left;
  await act(async()=>target.props.onPress({nativeEvent:{locationX:left+span*0.375,locationY:24}}));
  expect(seek).toHaveBeenCalledWith(132);
  await act(async()=>target.props.onPress({nativeEvent:{locationX:width,locationY:24}}));
  expect(seek.mock.lastCall![0]).toBeLessThan(192);
});

test("paused editor moves the playhead on blank notation and keeps empty-string input",async()=>{
  const transport=mockTransport({...emptyTablature(),barCount:1,notes:[
    {tick:0,string:0,fret:3,duration:96}
  ]});
  await act(async()=>{screen=Renderer.create(<TablaturePanel {...props(transport)} standalone />);});
  const target=()=>screen!.root.findAllByProps({testID:"tab-column-target-0"}).find(n=>n.props.onPress)!;
  await act(async()=>target().props.onPress({nativeEvent:{locationX:110,locationY:1}}));
  expect(transport.seek).toHaveBeenCalledWith(expect.any(Number));
  expect(jest.mocked(transport.seek).mock.lastCall![0]).toBeGreaterThan(0);
  expect(transport.play).not.toHaveBeenCalled();
  expect(screen!.root.findAll(n=>n.props.accessibilityLabel==="TabFret: 7")).toHaveLength(0);
  const y=StyleSheet.flatten(target().props.style).height-2;
  await act(async()=>target().props.onPress({nativeEvent:{locationX:110,locationY:y}}));
  expect(button(screen!,"TabFret: 7")).toBeDefined();
  expect(transport.play).not.toHaveBeenCalled();
});

test("the full editor seeks while playing without opening the keypad",async()=>{
  const transport=mockTransport();
  transport.status="playing";
  await act(async()=>{ screen=Renderer.create(<TablaturePanel {...props(transport)} standalone />); });
  const target=screen!.root.findAllByProps({ testID: "tab-seek-target-0" }).find(n=>n.props.onPress)!;
  await act(async()=>target.props.onPress({nativeEvent:{locationX:40,locationY:30}}));
  expect(transport.seek).toHaveBeenCalledWith(expect.any(Number),true);
  expect(transport.pause).not.toHaveBeenCalled();
  expect(transport.setTab).not.toHaveBeenCalled();
});

test("choosing another staff while playing keeps the transport and vocal mix", async () => {
  const transport = mockTransport({
    ...example, tracks: [{ ...example, trackName: "Вокал" }]
  });
  transport.status = "playing";
  transport.tick = 36;
  await act(async () => {
    screen = Renderer.create(<TablaturePanel {...props(transport)} standalone />);
  });
  await press(screen!, "TabChooseTrack");
  for (const [track, level] of [["guitar 1", 70], ["Вокал", 100]] as const) {
    expect(screen!.root.findByProps({
      accessibilityLabel: "MetronomeVolume · " + track,
      accessibilityRole: "adjustable"
    }).props.accessibilityValue.now).toBe(level);
  }
  await press(screen!, "Вокал");
  expect(button(screen!, "TabChooseTrack").props.accessibilityValue.text).toBe("Вокал");
  expect(transport.pause).not.toHaveBeenCalled();
  expect(transport.seek).not.toHaveBeenCalled();
  expect(transport.setTab).not.toHaveBeenCalled();
});

test("selecting an empty second track keeps a rest-only score savable", async () => {
  const transport = mockTransport({
    ...emptyTablature(),
    rests: [{ tick: 0, duration: 24 }],
    tracks: [{ ...emptyTablature(), trackName: "Bass" }]
  });
  await act(async () => {
    screen = Renderer.create(
      <TablaturePanel {...props(transport)} standalone />
    );
  });
  await press(screen!, "TabChooseTrack");
  await press(screen!, "Bass");
  await press(screen!, "TabActionsMenu");
  expect(button(screen!, "TabSave").props.disabled).toBe(false);
});

test("track sliders adjust only their part without editing the score", async () => {
  const first = emptyTablature();
  const transport = mockTransport({ ...first, tracks: [first] });
  transport.practice.trackVolumes = [35];
  await act(async () => {
    screen = Renderer.create(<TablaturePanel {...props(transport)} standalone />);
  });
  await press(screen!, "TabChooseTrack");
  const slider = screen!.root.findByProps({
    accessibilityLabel: "MetronomeVolume · guitar 2",
    accessibilityRole: "adjustable"
  });
  expect(slider.props.accessibilityValue.now).toBe(100);
  await act(async () => {
    slider.props.onLayout({ nativeEvent: { layout: { width: 112 } } });
    slider.props.onResponderGrant({ nativeEvent: { locationX: 56 } });
    slider.props.onResponderMove({ nativeEvent: { locationX: 31 } });
  });
  expect(transport.setPractice).not.toHaveBeenCalled();
  await act(async () => {
    slider.props.onResponderRelease({ nativeEvent: { locationX: 31 } });
  });
  expect(transport.setPractice).toHaveBeenCalledWith({
    ...transport.practice, trackVolumes: [35, 25]
  });
  expect(transport.setTab).not.toHaveBeenCalled();
});

test("undo closes the keypad when the selected track is removed", async () => {
  const first = emptyTablature();
  const base = mockTransport();
  function Editor() {
    const [tab, setTab] = useState({ ...first, tracks: [first] } as Tablature);
    const transport = {
      ...base,
      tab,
      canUndo: true,
      undo: () => setTab(first)
    };
    return <TablaturePanel {...props(transport)} standalone />;
  }
  await act(async () => {
    screen = Renderer.create(<Editor />);
  });
  await press(screen!, "TabChooseTrack");
  await press(screen!, "guitar 2");
  await press(screen!, 'TabEmptyCell:{"string":1,"bar":1,"beat":1}');
  expect(button(screen!, "TabFret: 7")).toBeDefined();
  await press(screen!, "TabUndo");
  expect(
    screen!.root.findAll(
      (node) => node.props.accessibilityLabel === "TabFret: 7"
    )
  ).toHaveLength(0);
});

test("switching guitars keeps the cursor on the same beat of the score", async () => {
  const first = { string: 5, fret: 4, tick: 36, duration: 24 };
  const second = { ...first, fret: 7 };
  const part = emptyTablature();
  await editable({
    ...part,
    notes: [first],
    tracks: [{ ...part, notes: [second] }]
  });
  await pressNote(1, 4);
  await press(screen!, "TabChooseTrack");
  await press(screen!, "guitar 2");
  expect(
    screen!.root
      .findAllByType(TablatureBar)
      .some(
        (row) =>
          row.props.selected?.tick === 36 && row.props.selected?.string === 5
      )
  ).toBe(true);
});

test("tempo and fret changes reuse staff rows while note timing rebuilds them", async () => {
  const index = jest.spyOn(staffRows, "indexStaffRows");
  const tab = { ...example, barCount: 8 };
  const transport = mockTransport(tab);
  try {
    await act(async () => {
      screen = Renderer.create(
        <TablaturePanel {...props(transport)} standalone />
      );
    });
    const data = () => screen!.root.findByType(VirtualizedList).props.data;
    const previous = data();
    index.mockClear();
    const faster = { ...tab, tempo: tab.tempo + 10 };
    await act(async () =>
      screen!.update(
        <TablaturePanel {...props({ ...transport, tab: faster })} standalone />
      )
    );
    expect(data()).toBe(previous);
    expect(index).not.toHaveBeenCalled();

    const refretted = {
      ...faster,
      notes: faster.notes.map((note) => ({ ...note, fret: note.fret + 1 })),
      rests: []
    };
    await act(async () =>
      screen!.update(
        <TablaturePanel
          {...props({ ...transport, tab: refretted })}
          standalone
        />
      )
    );
    expect(data()).toBe(previous);
    expect(index).not.toHaveBeenCalled();

    const changed = {
      ...refretted,
      notes: refretted.notes.map((note, i) =>
        i === 0 ? { ...note, duration: 36 } : note
      )
    };
    await act(async () =>
      screen!.update(
        <TablaturePanel {...props({ ...transport, tab: changed })} standalone />
      )
    );
    expect(data()).not.toBe(previous);
    expect(index).toHaveBeenCalledTimes(1);
    const afterDurationChange = data();
    const added = {
      ...changed,
      notes: [...changed.notes, { string: 0, fret: 3, tick: 193, duration: 24 }]
    };
    await act(async () =>
      screen!.update(
        <TablaturePanel {...props({ ...transport, tab: added })} standalone />
      )
    );
    expect(data()).not.toBe(afterDurationChange);
    expect(index).toHaveBeenCalledTimes(2);
  } finally {
    index.mockRestore();
  }
});

test("switching back to a guitar reuses its staff layout for the same score", async () => {
  const index = jest.spyOn(staffRows, "indexStaffRows");
  const part = emptyTablature();
  try {
    await editable({
      ...part,
      tracks: [
        { ...part, notes: [{ string: 0, fret: 3, tick: 96, duration: 24 }] }
      ]
    });
    const select = async (track: string) => {
      await press(screen!, "TabChooseTrack");
      await press(screen!, track);
    };
    await select("guitar 2");
    index.mockClear();
    await select("guitar 1");
    await select("guitar 2");
    expect(index).not.toHaveBeenCalled();
  } finally {
    index.mockRestore();
  }
});

test("holding keypad digits navigates instead of entering frets", async () => {
  const { updates } = await editable();
  await press(screen!, 'TabEmptyCell:{"string":3,"bar":1,"beat":1}');
  const holdFret = (digit: number) =>
    act(async () => button(screen!, `TabFret: ${digit}`).props.onLongPress());
  await holdFret(6);
  await holdFret(4);
  await holdFret(6);
  await holdFret(2);
  await holdFret(8);
  await holdFret(2);
  expect(updates).toHaveLength(0);
  await press(screen!, "TabFret: 6");
  expect(updates.at(-1)?.notes).toEqual([
    { string: 4, fret: 6, tick: 24, duration: 24 }
  ]);
});

test("inserting a bar shifts both guitar tracks together", async () => {
  const first = { string: 5, fret: 4, tick: 0, duration: 24 };
  const second = { string: 0, fret: 7, tick: 0, duration: 24 };
  const { updates } = await editable({
    ...emptyTablature(),
    notes: [first],
    tracks: [{ ...emptyTablature(), notes: [second] }]
  });
  await press(screen!, "TabInsertBar");
  expect(updates.at(-1)?.barCount).toBe(2);
  expect(updates.at(-1)?.notes).toEqual([{ ...first, tick: 96 }]);
  expect(updates.at(-1)?.tracks?.[0].notes).toEqual([{ ...second, tick: 96 }]);
});

test("a dotted note sends taps and the next arrow to its exact release on that string", async () => {
  const dotted = { string: 5, fret: 3, tick: 0, duration: 36 };
  const { updates } = await editable({
    ...emptyTablature(),
    notes: [dotted, { string: 3, fret: 2, tick: 24, duration: 12 }]
  });
  await pressNote(1, 3);
  await press(screen!, "TabNextPosition");
  const release = 'TabEmptyCell:{"string":1,"bar":1,"beat":2.5}';
  expect(button(screen!, release).props.accessibilityState.selected).toBe(true);
  await press(screen!, 'TabEmptyCell:{"string":1,"bar":1,"beat":2}');
  expect(button(screen!, release).props.accessibilityState.selected).toBe(true);
  await press(screen!, 'TabDurationChoice:{"denominator":8}');
  await press(screen!, "TabFret: 5");
  expect(updates.at(-1)?.notes).toContainEqual(dotted);
  expect(updates.at(-1)?.notes).toContainEqual({
    string: 5,
    fret: 5,
    tick: 36,
    duration: 12
  });
  await press(screen!, 'TabEmptyCell:{"string":2,"bar":1,"beat":2}');
  await press(screen!, "TabFret: 6");
  expect(updates.at(-1)?.notes).toContainEqual(dotted);
  expect(updates.at(-1)?.notes).toContainEqual({
    string: 4,
    fret: 6,
    tick: 24,
    duration: 12
  });
});
