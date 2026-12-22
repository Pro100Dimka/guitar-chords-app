import React from "react";
import Renderer, { act } from "react-test-renderer";
import {
  Alert,
  AppState,
  FlatList,
  Switch,
  Text,
  type AppStateStatus
} from "react-native";
import {
  Action,
  ChordSheet,
  SongTools,
  SongPlayback
} from "../src/screens/song/tools";
import { emptyTablature } from "../src/components/tablature";
import { TablatureBar } from "../src/screens/play/tablature-panel";
import { WebView } from "react-native-webview";
import SongRecorder from "../src/screens/song/recorder";
import { defaultSongPreferences } from "../src/components/preferences";
import * as acousticPlayer from "../src/components/acoustic-player";
import * as acousticInstrument from "../src/components/acoustic-instrument";
import * as chordTools from "../src/screens/song/chords";
import * as guitarAudio from "../src/components/guitar-audio";
import * as timed from "../src/components/timed-accompaniment";
import { sourceSong } from "../src/components/song-autofill/source-metadata";
import {
  performanceAudio,
  type PerformanceEvent
} from "../src/components/performance-audio";

jest.mock("react-i18next", () => ({
  useTranslation: () => ({ t: String, i18n: { language: "en" } })
}));
jest.mock("../src/locales", () => ({ t: String }));
jest.mock("react-native-safe-area-context", () => ({
  SafeAreaView: require("react-native").View,
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 })
}));

let screen: Renderer.ReactTestRenderer | undefined;
let previousState: AppStateStatus;
const appListeners = new Set<(state: AppStateStatus) => void>();

beforeEach(() => {
  previousState = AppState.currentState;
  AppState.currentState = "active";
  jest.spyOn(AppState, "addEventListener").mockImplementation((_, listener) => {
    appListeners.add(listener);
    return { remove: () => appListeners.delete(listener) };
  });
  jest
    .spyOn(acousticInstrument, "prepareAcousticInstrument")
    .mockResolvedValue(undefined);
});

afterEach(async () => {
  if (screen) await act(async () => screen!.unmount());
  screen = undefined;
  AppState.currentState = previousState;
  appListeners.clear();
  jest.restoreAllMocks();
  jest.clearAllMocks();
  jest.useRealTimers();
});

const content = Array.from(
  { length: 160 },
  (_, index) => `[Am]Line ${index} [C]words [G]more [Em]words`
).join("\n");
const settings = { ...defaultSongPreferences, strum: "D-D-D-D-" };
const onChange = jest.fn();
const onClose = jest.fn();

test("changing the capo cancels old suggestions and exposes only the new position", async () => {
  type Positions = Awaited<ReturnType<typeof chordTools.easierPositionsAsync>>;
  const pending: ((positions: Positions) => void)[] = [];
  const lookup = jest
    .spyOn(chordTools, "easierPositionsAsync")
    .mockImplementation(() => new Promise((resolve) => pending.push(resolve)));
  const tools = (capo: number) => (
    <SongTools
      content="[Dm]line [G]more"
      value={{ ...settings, capo }}
      onChange={onChange}
      onClose={onClose}
    />
  );
  const actions = (label: string) =>
    screen!.root
      .findAllByType(Action)
      .filter((action) => action.props.label === label);
  await act(async () => {
    screen = Renderer.create(tools(0));
  });
  await act(async () => actions("PlayEasier")[0].props.onPress());
  await act(async () => screen!.update(tools(2)));
  expect(lookup.mock.calls[0][3].aborted).toBe(true);
  const choice = (capo: number) => [
    { capo, chords: ["Dm"], shapes: { Dm: 0 }, score: 1 }
  ];
  await act(async () => pending[0](choice(1)));
  expect(actions("ApplyPosition")).toHaveLength(0);
  await act(async () => pending[1](choice(3)));
  await act(async () => actions("ApplyPosition")[0].props.onPress());
  expect(onChange).toHaveBeenCalledWith({
    capo: 3,
    shapes: { ...settings.shapes, Dm: 0 }
  });
});

test("song playback does not use the repeating strum step as lyric progress", async () => {
  const onPosition = jest.fn();
  await act(async () => {
    screen = Renderer.create(
      <SongPlayback
        content="[Am]First words [C]on one line"
        value={settings}
        onPosition={onPosition}
        onStopped={jest.fn()}
      />
    );
  });
  const player = screen!.root.findByType(WebView);
  await act(async () => {
    for (const [index, step] of [
      [0.2, 6],
      [0.5, 7],
      [0.8, 0]
    ]) {
      player.props.onMessage({
        nativeEvent: { data: JSON.stringify({ type: "position", index, step }) }
      });
    }
  });
  expect(onPosition.mock.calls).toEqual([[0.2], [0.5], [0.8]]);
});

test.each(["prepare", "transfer", "audioError", "context", "onError", "onRenderProcessGone", "onContentProcessDidTerminate"])("song playback reports a %s failure and stops once", async (stage) => {
  const failure = new Error("audio unavailable");
  const onStopped = jest.fn();
  const alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
  jest.spyOn(console, "warn").mockImplementation(() => {});
  const prepare = jest.mocked(acousticInstrument.prepareAcousticInstrument);
  if (stage === "prepare") prepare.mockRejectedValueOnce(failure);
  if (stage === "transfer") {
    prepare.mockResolvedValueOnce(["{}"]);
    jest.spyOn(acousticInstrument, "transferAcousticInstrument").mockRejectedValueOnce(failure);
  }
  await act(async () => {
    screen = Renderer.create(
      <SongPlayback content="[Am]Words" value={settings} onPosition={jest.fn()} onStopped={onStopped} />,
      { createNodeMock: () => ({ injectJavaScript: jest.fn() }) }
    );
  });
  if (stage === "context") {
    const player = screen!.root.findByType(WebView);
    const script = player.props.source.html.match(/<script>([\s\S]*?)<\/script>/)[1];
    const postMessage = jest.fn();
    require("node:vm").runInNewContext(script, {
      window: {
        AudioContext: class { constructor() { throw failure; } },
        ReactNativeWebView: { postMessage },
        addEventListener: jest.fn()
      },
      document: {
        getElementById: () => ({ setAttribute: jest.fn() }),
        addEventListener: jest.fn()
      },
      clearTimeout
    });
    expect(postMessage).toHaveBeenCalledTimes(1);
    const data = postMessage.mock.calls[0][0];
    expect(JSON.parse(data)).toEqual({ type: "audioError", message: String(failure) });
    await act(async () => player.props.onMessage({ nativeEvent: { data } }));
  } else if (stage.startsWith("on")) {
    const player = screen!.root.findByType(WebView);
    await act(async () => player.props[stage]({ nativeEvent: {} }));
  } else if (stage !== "prepare") {
    const data = stage === "transfer" ? "ready" : JSON.stringify({ type: "audioError", message: failure.message });
    await act(async () => screen!.root.findByType(WebView).props.onMessage({ nativeEvent: { data } }));
  }
  expect(screen!.root.findAllByType(WebView)).toHaveLength(0);
  expect(onStopped).toHaveBeenCalledTimes(1);
  expect(alert).toHaveBeenCalledTimes(1);
  expect(alert.mock.calls[0][0]).toBe("RhythmAudioError");
});

test.each([
  ["resume", "replaced"],
  ["renderPreview", "replaced"],
  ["resume", "current"],
  ["renderPreview", "current"],
  ["resume", "restarting"]
])("%s completion only affects its own playback request (%s)", async (stage, state) => {
  let fail!: (error: Error) => void;
  let finish!: () => void;
  const pending = new Promise<void>((resolve, reject) => { finish = resolve; fail = reject; });
  const operation = jest.fn().mockReturnValueOnce(pending).mockResolvedValue(undefined);
  const postMessage = jest.fn();
  const button = { disabled: false, setAttribute: jest.fn() };
  await act(async () => {
    screen = Renderer.create(
      <SongPlayback content="[Am]Words" value={settings} onPosition={jest.fn()} onStopped={jest.fn()} />
    );
  });
  const script = screen!.root.findByType(WebView).props.source.html.match(/<script>([\s\S]*?)<\/script>/)[1];
  const player = {
    AudioContext: class {
      currentTime = 0;
      resume = stage === "resume" ? operation : jest.fn().mockResolvedValue(undefined);
      createGain = () => ({ gain: {}, connect: jest.fn() });
      createConvolver = () => ({ connect: jest.fn() });
      createDynamicsCompressor = () => ({
        threshold: {}, knee: {}, ratio: {}, attack: {}, release: {}, connect: jest.fn()
      });
    },
    ReactNativeWebView: { postMessage },
    addEventListener: jest.fn()
  };
  const vm = require("node:vm");
  const context = vm.createContext({
    window: player, operation,
    document: { getElementById: () => button, addEventListener: jest.fn() },
    setTimeout: jest.fn(), clearTimeout: jest.fn()
  });
  vm.runInContext(script, context);
  if (stage === "renderPreview") vm.runInContext("engine.renderPreview = operation", context);
  const settle = () => new Promise<void>(resolve => setImmediate(resolve));
  const run = async (code: string) => {
    vm.runInContext(code, context);
    await settle();
  };
  const load = "window.loadInstrument({chords:['Am'], frequencies:[[]], previewKeys:[], bank:{samples:[]}})";
  const play = "window.configurePlayer({requested:true, pattern:'--', meter:4, division:2, tempo:80, stroke:null})";
  if (stage === "resume") {
    await run(load);
    await run(play);
  } else {
    await run("window.loadInstrument({chords:['C'], frequencies:[[]], previewKeys:['old'], bank:{samples:[]}})");
    if (state === "replaced") await run(load);
  }
  expect(operation).toHaveBeenCalledTimes(1);
  if (state === "current") {
    fail(new Error("audio failure"));
    await settle();
    expect(postMessage).toHaveBeenLastCalledWith(JSON.stringify({
      type: "audioError", message: "Error: audio failure"
    }));
    expect(button.disabled).toBe(false);
    return;
  }
  if (state === "restarting") {
    let start!: () => void;
    operation.mockReturnValueOnce(new Promise<void>(resolve => { start = resolve; }));
    await run(play);
    expect(button.disabled).toBe(true);
    finish();
    await settle();
    expect(button.disabled).toBe(true);
    start();
    await settle();
    expect(button.disabled).toBe(false);
    expect(postMessage).toHaveBeenLastCalledWith("started");
    return;
  }
  await run(play);
  expect(postMessage).toHaveBeenLastCalledWith("started");
  postMessage.mockClear();
  fail(new Error("obsolete operation"));
  await settle();
  expect(postMessage).not.toHaveBeenCalled();
  expect(vm.runInContext("playing", context)).toBe(true);
});

test("backgrounding stops the rhythm player before it is removed and ignores late positions", async () => {
  const injectJavaScript = jest.fn();
  const onPosition = jest.fn();
  const onStopped = jest.fn();
  await act(async () => {
    screen = Renderer.create(
      <SongPlayback
        content="[Am]Words"
        value={settings}
        onPosition={onPosition}
        onStopped={onStopped}
      />,
      { createNodeMock: () => ({ injectJavaScript }) }
    );
  });
  const message = screen!.root.findByType(WebView).props.onMessage;
  await act(async () => {
    AppState.currentState = "background";
    appListeners.forEach((listener) => listener("background"));
    expect(injectJavaScript).toHaveBeenCalledWith(
      "window.stopPlayer?.();true;"
    );
    message({
      nativeEvent: { data: JSON.stringify({ type: "position", index: 0.5 }) }
    });
    message({ nativeEvent: { data: "stopped" } });
  });
  expect(onPosition).not.toHaveBeenCalled();
  expect(onStopped).toHaveBeenCalledTimes(1);
  expect(screen!.root.findAllByType(WebView)).toHaveLength(0);
});

test("the lyric cursor follows elapsed score time across unequal chord durations", async () => {
  jest.useFakeTimers();
  jest.spyOn(guitarAudio, "warmGuitar").mockResolvedValue(undefined);
  const position = jest.fn();
  await act(async () => {
    screen = Renderer.create(
      <SongPlayback
        content="[Am]Words [C]for a [G]single line"
        value={{
          ...defaultSongPreferences,
          tempo: 60,
          tablature: {
            ...emptyTablature(60),
            notes: [{ string: 0, fret: 0, tick: 0, duration: 96 }],
            chords: [
              { name: "Am", tick: 0 },
              { name: "C", tick: 24 },
              { name: "G", tick: 72 }
            ]
          }
        }}
        onPosition={position}
        onStopped={jest.fn()}
      />
    );
  });
  await act(async () => jest.advanceTimersByTimeAsync(1000));
  expect(position.mock.calls.at(-1)?.[1]).toBeCloseTo(0.25, 2);
  await act(async () => jest.advanceTimersByTimeAsync(2000));
  expect(position.mock.calls.at(-1)?.[1]).toBeCloseTo(0.75, 2);
});

test.each([
  [0, 3, 40],
  [2, 0, 42],
  [2, 2, 42],
  [-3, 4, 37]
])("song tabs sound in the selected key (transpose %i, capo %i)", async (transpose, capo, pitch) => {
  jest.useFakeTimers();
  const warm = jest.spyOn(guitarAudio, "warmGuitar").mockResolvedValue(undefined);
  const attack = jest.spyOn(performanceAudio, "guitarString");
  const note = { tick: 0, string: 0, fret: 0, duration: 24 };
  const tablature = { ...emptyTablature(80), notes: [note] };
  await act(async () => {
    screen = Renderer.create(
      <SongPlayback
        content="[Em]Words"
        value={{ ...settings, transpose, capo, tablature }}
        onPosition={jest.fn()}
        onStopped={jest.fn()}
      />
    );
  });
  expect(warm.mock.calls[0][0]).toEqual([pitch]);
  expect(attack).toHaveBeenCalledWith(guitarAudio.guitarNoteKey(note, 80, [pitch]), 0);
  expect(tablature).toEqual({ ...emptyTablature(80), notes: [note] });
});

test("song tabs release sounding notes immediately on background without restarting", async () => {
  jest.useFakeTimers();
  jest.spyOn(guitarAudio, "warmGuitar").mockResolvedValue(undefined);
  const attack = jest.spyOn(performanceAudio, "guitarString");
  const stop = jest.spyOn(performanceAudio, "stopGuitarString");
  const onStopped = jest.fn();
  await act(async () => {
    screen = Renderer.create(
      <SongPlayback
        content="[Am]Words"
        value={{
          ...settings,
          tablature: {
            ...emptyTablature(),
            notes: [
              { tick: 0, string: 0, fret: 3, duration: 24 },
              { tick: 24, string: 1, fret: 2, duration: 24 }
            ]
          }
        }}
        onPosition={jest.fn()}
        onStopped={onStopped}
      />
    );
  });
  expect(attack).toHaveBeenCalledTimes(1);
  stop.mockClear();
  await act(async () => {
    AppState.currentState = "background";
    appListeners.forEach((listener) => listener("background"));
    expect(stop).toHaveBeenCalledWith(0);
  });
  expect(onStopped).toHaveBeenCalledTimes(1);
  await act(async () => {
    AppState.currentState = "active";
    appListeners.forEach((listener) => listener("active"));
    await jest.advanceTimersByTimeAsync(2000);
  });
  expect(attack).toHaveBeenCalledTimes(1);
});

test("a timed pattern reuses its slots while the parent updates the reading position", async () => {
  const slots = jest.spyOn(timed, "timedRhythmSlots");
  const cues = [
    { chord: "Am", beats: 2 },
    { chord: "C", beats: 4 },
    { chord: "G", beats: 1 }
  ];
  const render = (tempo: number) => (
    <SongPlayback
      content="[Am]One [C]two [G]three"
      value={{ ...settings, tempo, chordTiming: { tempo, cues } }}
      onPosition={jest.fn()}
      onStopped={jest.fn()}
    />
  );
  await act(async () => {
    screen = Renderer.create(render(90));
  });
  expect(slots).toHaveBeenCalledTimes(1);
  slots.mockClear();
  for (let frame = 0; frame < 10; frame++) {
    await act(async () => screen!.update(render(90)));
  }
  expect(slots).not.toHaveBeenCalled();
  await act(async () => screen!.update(render(120)));
  expect(slots).toHaveBeenCalledTimes(1);
});

test("the song playhead advances without re-rendering the player or recalculating score length", async () => {
  jest.useFakeTimers();
  jest.spyOn(guitarAudio, "warmGuitar").mockResolvedValue(undefined);
  const length = jest.spyOn(
    require("../src/components/tablature"),
    "tablatureLength"
  );
  const position = jest.fn();
  const rendered = jest.fn();
  await act(async () => {
    screen = Renderer.create(
      <React.Profiler id="song-playhead" onRender={rendered}>
        <SongPlayback
          content="[Em]Original words"
          value={{
            ...defaultSongPreferences,
            tempo: 60,
            tablature: {
              ...emptyTablature(60),
              barCount: 128,
              notes: Array.from({ length: 4096 }, (_, index) => ({
                string: 0,
                fret: 0,
                tick: index * 3,
                duration: 3
              })),
              chords: [{ name: "Em", tick: 0 }]
            }
          }}
          onPosition={position}
          onStopped={jest.fn()}
        />
      </React.Profiler>
    );
  });
  await act(async () => jest.advanceTimersByTimeAsync(100));
  expect(rendered).toHaveBeenCalled();
  rendered.mockClear();
  length.mockClear();
  for (let frame = 0; frame < 10; frame++)
    await act(async () => jest.advanceTimersByTimeAsync(25));
  expect(position.mock.calls.at(-1)?.[0]).toBeGreaterThan(0);
  expect(rendered).not.toHaveBeenCalled();
  expect(length).not.toHaveBeenCalled();
});

test("tab preview follows key changes without retuning the displayed guitar", async () => {
  jest.useFakeTimers();
  jest.spyOn(guitarAudio, "warmGuitar").mockResolvedValue(undefined);
  const sound = jest.spyOn(performanceAudio, "guitarString");
  const tablature = {
    ...emptyTablature(),
    tuning: [38, 45, 50, 55, 59, 64],
    notes: [{ tick: 0, string: 0, fret: 0, duration: 24 }]
  };
  for (const transpose of [2, -1, 0]) {
    const tools = <SongTools initialTab="rhythm" content="[D]Words"
      value={{ ...settings, tablature, transpose, capo: 2 }}
      onChange={onChange} onClose={onClose} />;
    await act(async () => {
      if (screen) screen.update(tools);
      else screen = Renderer.create(tools);
    });
    expect(screen!.root.findByType(TablatureBar).props.tab.tuning).toEqual(tablature.tuning);
    await act(async () => screen!.root.findAllByType(Action)
      .find(node => node.props.label === "TabPlay")!.props.onPress());
    expect(sound).toHaveBeenLastCalledWith(`440:${38 + transpose}:string0`, 0);
  }
});

test.each(["rhythm", "reading"])(
  "the %s tab plays imported notes without choosing a stock pattern",
  async (tab) => {
    jest.useFakeTimers();
    jest.spyOn(guitarAudio, "warmGuitar").mockResolvedValue(undefined);
    const sound = jest
      .spyOn(performanceAudio, "guitarString")
      .mockImplementation(() => {});
    const imported = sourceSong(
      [
        "E|---------0-",
        "B|-------0---",
        "G|-----0-----",
        "D|---2-------",
        "A|--2--------",
        "E|-0---------",
        "[Em]Example words for this song"
      ].join("\n")
    );
    await act(async () => {
      screen = Renderer.create(
        <SongTools
          initialTab="rhythm"
          content={imported.content}
          value={{
            ...defaultSongPreferences,
            tablature: imported.tablature,
            tempo: 80
          }}
          onChange={onChange}
          onClose={onClose}
        />
      );
    });
    if (tab === "reading") {
      await act(async () => {
        screen!.root
          .findAll(
            (node) =>
              node.props.accessibilityRole === "tab" &&
              node
                .findAllByType(Text)
                .some((text) => text.props.children === "Reading")
          )[0]
          .props.onPress();
      });
      expect(screen!.root.findByType(Switch).props.accessibilityLabel).toBe(
        "SongPlayOnLineSelect"
      );
      await act(async () => {
        screen!.root
          .findAll(
            (node) =>
              node.props.accessibilityRole === "tab" &&
              typeof node.props.onPress === "function" &&
              node
                .findAllByType(Text)
                .some(
                  (text) => text.props.children === "SongAccompanimentSettings"
                )
          )[0]
          .props.onPress();
      });
    }
    expect(screen!.root.findAllByType(Switch)).toHaveLength(0);
    expect(screen!.root.findByType(TablatureBar).props.plainPreview).toBe(true);
    expect(
      screen!.root.findAll((node) =>
        node.props.testID?.startsWith("tab-rhythm-stem-")
      ).length
    ).toBeGreaterThan(0);
    expect(JSON.stringify(screen!.toJSON())).not.toContain("SongTabNoteCount");
    const controls = screen!.root
      .findAllByType(Action)
      .filter((node) => node.props.label === "TabPlay");
    expect(controls).toHaveLength(1);
    await act(async () => controls[0].props.onPress());
    await act(async () => jest.advanceTimersByTimeAsync(400));
    expect(sound).toHaveBeenCalledWith("440:40:string0", 0);
    expect(sound).toHaveBeenCalledWith("440:47:string1", 1);
    expect(acousticInstrument.prepareAcousticInstrument).not.toHaveBeenCalled();
    jest.mocked(performanceAudio.stopGuitarString).mockClear();
    await act(async () => screen!.unmount());
    expect(performanceAudio.stopGuitarString).toHaveBeenCalledTimes(6);
    screen = undefined;
  }
);

test("rhythm preparation resolves each distinct voicing once and preserves the full progression", async () => {
  const selectedShape = acousticPlayer.selectedChordShape;
  const select = jest.spyOn(acousticPlayer, "selectedChordShape");
  await act(async () => {
    screen = Renderer.create(
      <SongTools
        initialTab="rhythm"
        content={content}
        value={settings}
        onChange={onChange}
        onClose={onClose}
      />
    );
  });
  // One availability check and one frequency resolution per distinct chord.
  expect(select).toHaveBeenCalledTimes(8);
  const instrument = jest.mocked(acousticInstrument.prepareAcousticInstrument)
    .mock.calls[0][0];
  const expected = chordTools.songChordSequence(content);
  expect(instrument.chords).toEqual(expected);
  expect(instrument.frequencies).toHaveLength(expected.length);
  const voicings = new Map(
    [...new Set(expected)].map((chord) => [
      chord,
      selectedShape(chord)!.frets.flatMap((fret, string) =>
        fret === null
          ? []
          : [
              {
                string,
                frequency:
                  440 * 2 ** ((chordTools.guitarMidi[string] + fret - 69) / 12)
              }
            ]
      )
    ])
  );
  expect(instrument.frequencies).toEqual(
    expected.map((chord) => voicings.get(chord))
  );
});

test("tempo and rhythm editor controls reuse score parsing and voicing checks", async () => {
  const parse = jest.spyOn(chordTools, "songChordSequence");
  const transpose = jest.spyOn(chordTools, "transposeChord");
  const select = jest.spyOn(acousticPlayer, "selectedChordShape");
  const render = (value = settings, source = content) => (
    <SongTools
      initialTab="rhythm"
      content={source}
      value={value}
      onChange={onChange}
      onClose={onClose}
    />
  );
  await act(async () => {
    screen = Renderer.create(render());
  });
  expect(parse).toHaveBeenCalled();
  parse.mockClear();
  transpose.mockClear();
  select.mockClear();
  jest.mocked(acousticInstrument.prepareAcousticInstrument).mockClear();
  await act(async () => screen!.update(render({ ...settings, tempo: 120 })));
  await act(async () =>
    screen!.root
      .findAllByType(Action)
      .find((node) => node.props.label === "EditRhythm")!
      .props.onPress()
  );
  expect(parse.mock.calls.length).toBe(0);
  expect(transpose.mock.calls.length).toBe(0);
  expect(select.mock.calls.length).toBe(0);
  expect(acousticInstrument.prepareAcousticInstrument).not.toHaveBeenCalled();
  await act(async () =>
    screen!.update(render({ ...settings, shapes: { Fm: 3 } }))
  );
  expect(acousticInstrument.prepareAcousticInstrument).not.toHaveBeenCalled();
  await act(async () => screen!.update(render(settings, "[Dm]New [G]words")));
  expect(parse).toHaveBeenCalled();
  expect(
    jest
      .mocked(acousticInstrument.prepareAcousticInstrument)
      .mock.calls.at(-1)![0].chords
  ).toEqual(["Dm", "G"]);
});

test("the rhythm editor localizes stored section headings", async () => {
  await act(async () => {
    screen = Renderer.create(
      <SongTools
        initialTab="rhythm"
        content={"[Вступление]\nAm\n[Проигрыш]\nA\n[Куплет 2]\nC"}
        value={settings}
        onChange={onChange}
        onClose={onClose}
      />
    );
  });
  await act(async () =>
    screen!.root
      .findAllByType(Action)
      .find((node) => node.props.label === "EditRhythm")!
      .props.onPress()
  );
  const labels = screen!.root
    .findAllByType(Action)
    .map((node) => node.props.label);
  expect(labels).toEqual(
    expect.arrayContaining([
      "SongSectionIntro",
      "SongSectionInterlude",
      "SongSectionVerse 2"
    ])
  );
});

test("practice tempo and start-chord controls reuse parsed section progressions", async () => {
  const parse = jest.spyOn(chordTools, "songChordSequence");
  const sections = jest.spyOn(chordTools, "songSections");
  const render = (tempo: number) => (
    <SongTools
      content={content}
      value={{ ...settings, tempo }}
      onChange={onChange}
      onClose={onClose}
    />
  );
  await act(async () => {
    screen = Renderer.create(render(80));
  });
  await act(async () =>
    screen!.root
      .findAll(
        (node) =>
          node.props.accessibilityRole === "tab" &&
          typeof node.props.onPress === "function" &&
          node
            .findAllByType(Text)
            .some((text) => text.props.children === "SongAccompanimentSettings")
      )[0]
      .props.onPress()
  );
  expect(parse).toHaveBeenCalled();
  parse.mockClear();
  sections.mockClear();
  await act(async () => screen!.update(render(120)));
  await act(async () =>
    screen!.root
      .findAllByType(Action)
      .find((node) => node.props.label.startsWith("PracticeStartChord:"))!
      .props.onPress()
  );
  await act(async () =>
    screen!.root
      .findAllByType(Action)
      .find((node) => node.props.label === "C")!
      .props.onPress()
  );
  expect(parse.mock.calls.length).toBe(0);
  expect(sections.mock.calls.length).toBe(0);
  const instrument = jest
    .mocked(acousticInstrument.prepareAcousticInstrument)
    .mock.calls.at(-1)![0];
  expect(instrument.chords.slice(0, 5)).toEqual(["C", "G", "Em", "Am", "C"]);
});

test("inactive recorders never stop audio owned by another screen", async () => {
  await act(async () => {
    screen = Renderer.create(
      <SongRecorder songId={1} active={false} onStart={() => {}} />
    );
  });
  await act(async () => {
    AppState.currentState = "background";
    appListeners.forEach((callback) => callback("background"));
  });
  await act(async () => screen!.unmount());
  screen = undefined;
  expect(performanceAudio.stopPlayback).not.toHaveBeenCalled();
});

test("recording events are scoped to the active song without duplicate alerts", async () => {
  const listeners = new Set<(event: PerformanceEvent) => void>();
  jest.spyOn(performanceAudio, "listen").mockImplementation((listener) => {
    listeners.add(listener);
    return {
      remove: () => {
        listeners.delete(listener);
      }
    } as unknown as ReturnType<typeof performanceAudio.listen>;
  });
  const alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
  await act(async () => {
    screen = Renderer.create(
      <>
        <SongRecorder songId={1} active onStart={() => {}} />
        <SongRecorder songId={2} active={false} onStart={() => {}} />
      </>
    );
  });
  await act(async () => {
    listeners.forEach((listener) =>
      listener({ state: "processingFailed", uri: "/song-2-10.m4a" })
    );
  });
  expect(alert).not.toHaveBeenCalled();
  await act(async () => {
    listeners.forEach((listener) =>
      listener({ state: "processingFailed", uri: "/song-1-10.m4a" })
    );
  });
  expect(alert).toHaveBeenCalledTimes(1);
  expect(alert).toHaveBeenCalledWith("RecordingPolishFailed");
});

test("a stale recording-list failure never displays an error for the next song", async () => {
  let fail!: (error: Error) => void;
  const take = { path: "/song-2-10.m4a", date: 10, bytes: 100 };
  jest
    .mocked(performanceAudio.list)
    .mockReturnValueOnce(
      new Promise((_resolve, reject) => {
        fail = reject;
      })
    )
    .mockResolvedValue([take]);
  const alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
  const render = (songId: number) => (
    <SongRecorder songId={songId} active open onStart={() => {}} />
  );
  await act(async () => {
    screen = Renderer.create(render(1));
  });
  await act(async () => screen!.update(render(2)));
  await act(async () => fail(new Error("Old request failed")));
  expect(alert).not.toHaveBeenCalled();
  expect(screen!.root.findByType(FlatList).props.data).toEqual([take]);
});

test("hidden recording lists do not rescan files for global processing events", async () => {
  const listeners = new Set<(event: PerformanceEvent) => void>();
  const subscription = performanceAudio.listen(() => {});
  jest.spyOn(performanceAudio, "listen").mockImplementation((listener) => {
    listeners.add(listener);
    return subscription;
  });
  const take = { path: "/song-1-10.m4a", date: 10, bytes: 100 };
  jest.mocked(performanceAudio.list).mockResolvedValue([take]);
  await act(async () => {
    screen = Renderer.create(
      <>
        <SongRecorder songId={1} active onStart={() => {}} />
        <SongRecorder songId={2} active={false} onStart={() => {}} />
      </>
    );
  });
  await act(async () => {
    for (const state of ["processing", "saved"] as const)
      listeners.forEach((listener) => listener({ state, uri: take.path }));
  });
  expect(performanceAudio.list).not.toHaveBeenCalled();
  await act(async () =>
    screen!.root
      .findAllByType(Action)
      .find(
        (node) =>
          node.props.label === "RecordPerformance" && !node.props.disabled
      )!
      .props.onPress()
  );
  expect(performanceAudio.list).toHaveBeenCalledTimes(1);
  expect(screen!.root.findByType(FlatList).props.data).toEqual([take]);
});

test("backgrounded recording lists refresh once with the latest files on return", async () => {
  let listener!: (event: PerformanceEvent) => void;
  const subscription = performanceAudio.listen(() => {});
  jest.spyOn(performanceAudio, "listen").mockImplementation((callback) => {
    listener = callback;
    return subscription;
  });
  const take = {
    path: "/song-1-10.m4a",
    date: 10,
    bytes: 100,
    processing: true
  };
  jest.mocked(performanceAudio.list).mockResolvedValue([take]);
  await act(async () => {
    screen = Renderer.create(
      <SongRecorder songId={1} active open onStart={() => {}} />
    );
  });
  jest.mocked(performanceAudio.list).mockClear();
  await act(async () => {
    AppState.currentState = "background";
    appListeners.forEach((callback) => callback("background"));
  });
  const saved = { ...take, processing: false };
  jest.mocked(performanceAudio.list).mockResolvedValue([saved]);
  await act(async () => {
    listener({ state: "processing", uri: take.path });
    listener({ state: "saved", uri: take.path });
  });
  expect(performanceAudio.list).not.toHaveBeenCalled();
  await act(async () => {
    AppState.currentState = "active";
    appListeners.forEach((callback) => callback("active"));
  });
  expect(performanceAudio.list).toHaveBeenCalledTimes(1);
  expect(screen!.root.findByType(FlatList).props.data).toEqual([saved]);
});

test("a recording finalized while its list is opening refreshes after the sheet becomes visible", async () => {
  let listener!: (event: PerformanceEvent) => void;
  const subscription = performanceAudio.listen(() => {});
  jest.spyOn(performanceAudio, "listen").mockImplementation((callback) => {
    listener = callback;
    return subscription;
  });
  const take = {
    path: "/song-1-10.m4a",
    date: 10,
    bytes: 100,
    processing: true
  };
  const saved = { ...take, processing: false };
  let finish!: (takes: (typeof take)[]) => void;
  jest
    .mocked(performanceAudio.list)
    .mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      })
    )
    .mockResolvedValue([saved]);
  await act(async () => {
    screen = Renderer.create(
      <SongRecorder songId={1} active onStart={() => {}} />
    );
  });
  await act(async () =>
    screen!.root
      .findAllByType(Action)
      .find((node) => node.props.label === "RecordPerformance")!
      .props.onPress()
  );
  await act(async () => listener({ state: "saved", uri: take.path }));
  expect(performanceAudio.list).toHaveBeenCalledTimes(1);
  await act(async () => finish([take]));
  expect(performanceAudio.list).toHaveBeenCalledTimes(2);
  expect(screen!.root.findByType(FlatList).props.data).toEqual([saved]);
});

test.each([false, true])(
  "fingering taps upload the retained waveform only after native eviction: %s",
  async (evicted) => {
    jest.replaceProperty(performanceAudio, "preparedFingeringSupported", true);
    const cached = new Set<string>();
    jest
      .mocked(performanceAudio.prepareFingering)
      .mockImplementation(async (key, wave) => {
        if (wave) cached.add(key);
        return cached.has(key);
      });
    await act(async () => {
      screen = Renderer.create(
        <ChordSheet chord="Am" onChange={onChange} onClose={onClose} />
      );
    });
    const card = screen!.root.findAll(
      (node) =>
        typeof node.props.onPressIn === "function" &&
        String(node.props.accessibilityLabel).startsWith("Fingering ")
    )[0];
    const key =
      "fingering:" +
      JSON.stringify([
        0,
        ...String(card.props.accessibilityLabel)
          .split(": ")[1]
          .split(", ")
          .map((fret) => (fret === "×" ? null : Number(fret)))
      ]);
    const wave = "A".repeat(512000);
    await act(async () =>
      screen!.root.findByType(WebView).props.onMessage({
        nativeEvent: { data: JSON.stringify({ type: "fingering", key, wave }) }
      })
    );
    if (evicted) cached.clear();
    jest.mocked(performanceAudio.prepareFingering).mockClear();
    await act(async () => card.props.onPressIn());
    expect(
      jest
        .mocked(performanceAudio.prepareFingering)
        .mock.calls.map(([, payload]) => payload.length)
    ).toEqual(evicted ? [0, wave.length] : [0]);
    expect(performanceAudio.playPreparedGuitar).toHaveBeenCalledTimes(1);
    expect(performanceAudio.playPreparedGuitar).toHaveBeenCalledWith(key);
  }
);

test("a closed fingering sheet does not upload a waveform after its cache probe completes", async () => {
  jest.replaceProperty(performanceAudio, "preparedFingeringSupported", true);
  jest.mocked(performanceAudio.prepareFingering).mockResolvedValue(true);
  const render = (visible: boolean) => (
    <ChordSheet
      chord="Am"
      visible={visible}
      onChange={onChange}
      onClose={onClose}
    />
  );
  await act(async () => {
    screen = Renderer.create(render(true));
  });
  const card = screen!.root.findAll(
    (node) =>
      typeof node.props.onPressIn === "function" &&
      String(node.props.accessibilityLabel).startsWith("Fingering ")
  )[0];
  const key = jest.mocked(performanceAudio.prepareFingering).mock.calls[0][0];
  await act(async () =>
    screen!.root.findByType(WebView).props.onMessage({
      nativeEvent: {
        data: JSON.stringify({
          type: "fingering",
          key,
          wave: "A".repeat(512000)
        })
      }
    })
  );
  let finish!: (ready: boolean) => void;
  jest
    .mocked(performanceAudio.prepareFingering)
    .mockReset()
    .mockReturnValue(
      new Promise((resolve) => {
        finish = resolve;
      })
    );
  await act(async () => card.props.onPressIn());
  await act(async () => screen!.update(render(false)));
  await act(async () => finish(false));
  expect(
    jest
      .mocked(performanceAudio.prepareFingering)
      .mock.calls.map(([, payload]) => payload.length)
  ).toEqual([0]);
  expect(performanceAudio.playPreparedGuitar).not.toHaveBeenCalled();
});
