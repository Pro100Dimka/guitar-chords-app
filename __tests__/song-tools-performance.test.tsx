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
  Diagram,
  ChordSheet,
  SongTools,
  SongPlayback
} from "../src/screens/song/tools";
import { emptyTablature } from "../src/components/tablature";
import { TablatureBar } from "../src/screens/play/tablature-panel";
import { WebView } from "react-native-webview";
import { Circle, Text as SvgText } from "react-native-svg";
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

test("changing chord diagrams reuses string labels until the fret span changes", async () => {
  const draw = (frets: (number | null)[]) => <Diagram compact selected frets={frets} />;
  const labels = () => screen!.root.findAllByType(SvgText)
    .filter(node => node.props.fontSize === 10).map(node => node.props);
  await act(async () => { screen = Renderer.create(draw([null, 0, 2, 2, 1, 0])); });
  const initial = labels();
  const unchanged = screen!.root.findAllByType(Circle)[0].props;
  expect(initial.map(label => label.children)).toEqual(["E", "A", "D", "G", "B", "e"]);
  await act(async () => screen!.update(draw([0, 2, 2, 0, 0, 0])));
  expect(screen!.root.findAllByType(Circle)).toHaveLength(2);
  expect(screen!.root.findAllByType(Circle)[1].props).toBe(unchanged);
  labels().forEach((label, i) => expect(label).toBe(initial[i]));
  await act(async () => screen!.update(draw([2, 4, 6, 0, 0, 0])));
  expect(labels()[0].y).toBe(initial[0].y + 24);
  expect(screen!.root.findAllByType(Circle).map(node => node.props.cy)).toEqual([42, 90, 138]);
});

test.each(["preset", "editor", "song", "timed"])(
  "the %s player publishes only the position updates its UI uses",
  async mode => {
    const song = mode === "song" || mode === "timed";
    await act(async () => {
      screen = Renderer.create(song ? (
        <SongPlayback content="[Am]Words [C]more" value={settings} onPosition={jest.fn()} onStopped={onClose} />
      ) : (
        <SongTools initialTab="rhythm" content="[Am]Words [C]more" value={mode === "preset" ? defaultSongPreferences : settings} onChange={onChange} onClose={onClose} />
      ));
    });
    if (mode === "editor") await act(async () =>
      screen!.root.findAllByType(Action).find(node => node.props.label === "EditRhythm")!.props.onPress()
    );
    const html = screen!.root.findByType(WebView).props.source.html;
    const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];
    const positions: {index: number; step: number}[] = [];
    let text = "", writes = 0, time = 0, tick = () => {}, delay = 0;
    const count = {
      get textContent() { return text; },
      set textContent(value: string) { text = value; writes++; }
    };
    const node = () => ({connect() {}, gain: {}, threshold: {}, knee: {}, ratio: {}, attack: {}, release: {}});
    const player: any = {
      AudioContext: class {
        get currentTime() { return time; }
        resume = async () => {};
        createGain = node;
        createConvolver = node;
        createDynamicsCompressor = node;
      },
      ReactNativeWebView: { postMessage(value: string) {
        if (value.startsWith("{") && JSON.parse(value).type === "position") positions.push(JSON.parse(value));
      } },
      addEventListener() {}
    };
    const vm = require("node:vm");
    const sandbox = vm.createContext({
      window: player,
      document: {getElementById: (id: string) => id === "count" ? count : {setAttribute() {}}, addEventListener() {}},
      setTimeout: (work: () => void, ms: number) => { tick = work; delay = ms; },
      clearTimeout() { delay = 0; }
    });
    vm.runInContext(script, sandbox);
    player.loadInstrument({chords: ["Am", "C"], frequencies: [[], []], previewKeys: [], bank: { samples: [] }});
    player.configurePlayer({
      requested: true, pattern: "--------", tempo: 120, division: 2, meter: 4, stroke: null,
      timedPlayback: mode === "timed" ? { starts: [0, 4], end: 8, slots: [] } : undefined
    });
    await new Promise<void>(resolve => setImmediate(resolve));
    writes = 0;
    let callbacks = 0;
    while (delay > 0 && time + delay / 1000 <= 2.001 && callbacks < 150) {
      time += delay / 1000;
      callbacks++;
      tick();
    }
    if (song) {
      expect(positions.length).toBeGreaterThan(40);
      expect(positions.at(-1)!.index).toBeGreaterThan(0.97);
    } else expect(positions).toHaveLength(mode === "editor" ? 8 : 0);
    if (mode === "editor") expect(positions.map(p => p.step)).toEqual([0,1,2,3,4,5,6,7]);
    expect(writes).toBe(mode === "editor" ? 8 : 0);
    if (!song) expect(callbacks).toBeLessThanOrEqual(18);
    if (song) {
      const attacks: number[] = [];
      player.attack = (when: number) => {
        expect(when).toBeGreaterThanOrEqual(time);
        attacks.push(when);
      };
      vm.runInContext("engine.stroke=(_,hit,when)=>window.attack(when)", sandbox);
      for (const tempo of [60, 87, 193]) {
        time = 0;
        attacks.length = positions.length = 0;
        const slots = Array.from({length: 8}, (_, i) => ({
          time: i, chordIndex: i >> 2, position: i % 4, hit: "D", pattern: "D-D-D-D-"
        }));
        player.configurePlayer({
          requested: true, pattern: "D-D-D-D-", tempo, division: 2, meter: 4, stroke: null,
          timedPlayback: mode === "timed" ? {starts: [0, 4], end: 8, slots} : undefined
        });
        await new Promise<void>(resolve => setImmediate(resolve));
        let ticks = 0;
        while (delay > 0 && ticks < 500) {
          time += (delay + (ticks++ % 3) * 2) / 1000;
          tick();
        }
        expect(attacks).toHaveLength(8);
        attacks.forEach((when, i) => expect(when).toBeCloseTo(.015 + i * 60 / tempo, 8));
        expect(time).toBeGreaterThanOrEqual(.015 + 480 / tempo);
        expect(time).toBeLessThan(.041 + 480 / tempo);
        expect(positions.at(-1)!.index).toBeGreaterThan(1.97);
        expect(positions.length).toBeGreaterThan(90);
        if (tempo === 60) expect(ticks).toBeLessThan(225);
      }
    }
    if (mode === "preset") {
      const attacks: number[] = [];
      player.attack = (when: number) => {
        expect(when).toBeGreaterThanOrEqual(time);
        attacks.push(when);
      };
      vm.runInContext("engine.stroke=(_,hit,when)=>window.attack(when)", sandbox);
      for (const tempo of [67, 137, 210]) {
        attacks.length = 0;
        time = 0;
        player.configurePlayer({
          requested: true, pattern: "D---U---", tempo, division: 2, meter: 4,
          stroke: null, practice: true
        });
        await new Promise<void>(resolve => setImmediate(resolve));
        let ticks = 0;
        while (delay > 0 && time < 61) {
          time += (delay + (ticks++ % 4) * 3) / 1000;
          tick();
        }
        expect(time).toBeGreaterThanOrEqual(60.015);
        expect(time).toBeLessThan(60.05);
        expect(attacks).toHaveLength(Math.ceil(tempo / 2));
        attacks.forEach((when, i) =>
          expect(when).toBeCloseTo(.015 + i * 120 / tempo, 8)
        );
        expect(ticks).toBeLessThan(1000);
      }
    }
  }
);

test("a visible rhythm player releases idle audio and cancels a pending suspension on replay", async () => {
  await act(async () => {
    screen = Renderer.create(
      <SongTools initialTab="rhythm" content="[Am]Words" value={defaultSongPreferences}
        onChange={onChange} onClose={onClose} />
    );
  });
  const html = screen!.root.findByType(WebView).props.source.html;
  const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];
  const node = () => ({ connect() {}, gain: {}, threshold: {}, knee: {}, ratio: {}, attack: {}, release: {} });
  let running = true;
  const suspend = jest.fn(async () => { running = false; });
  const button: any = { setAttribute() {} };
  const player: any = {
    AudioContext: class {
      get state() { return running ? "running" : "suspended"; }
      get currentTime() { return Date.now() / 1000; }
      resume = async () => { running = true; };
      suspend = suspend;
      createGain = node;
      createDynamicsCompressor = node;
    },
    addEventListener() {}
  };
  jest.useFakeTimers();
  require("node:vm").runInNewContext(script, {
    window: player, document: {
      getElementById: (id: string) => id === "play" ? button : {}, addEventListener() {}
    }, setTimeout, clearTimeout
  });
  player.loadInstrument({chords: ["Am"], frequencies: [[]], previewKeys: [], bank: {samples: []}});
  player.configurePlayer({requested: false, pattern: "--------", tempo: 120, division: 2, meter: 4, stroke: null});
  await jest.advanceTimersByTimeAsync(2000);
  expect(suspend).toHaveBeenCalledTimes(1);
  const toggle = async () => {
    button.onclick();
    await jest.advanceTimersByTimeAsync(100);
  };
  await toggle();
  expect(running).toBe(true);
  await toggle();
  expect(running).toBe(true);
  await toggle();
  await jest.advanceTimersByTimeAsync(2000);
  expect(suspend).toHaveBeenCalledTimes(1);
  await toggle();
  await jest.advanceTimersByTimeAsync(2000);
  expect(suspend).toHaveBeenCalledTimes(2);
  expect(running).toBe(false);
  expect(jest.getTimerCount()).toBe(0);
});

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

test("a WebView reload rebuilds the released bank, while repeated ready messages reuse the player", async () => {
  const prepare = jest.mocked(acousticInstrument.prepareAcousticInstrument)
    .mockResolvedValueOnce({ chunks: ["first"], bankStart: 1 }).mockResolvedValueOnce({ chunks: ["reload"], bankStart: 1 });
  const transfer = jest.spyOn(acousticInstrument, "transferAcousticInstrument")
    .mockResolvedValue(undefined);
  await act(async () => {
    screen = Renderer.create(
      <SongPlayback content="[Am]Words" value={settings} onPosition={jest.fn()} onStopped={onClose} />,
      { createNodeMock: () => ({injectJavaScript: jest.fn()}) }
    );
  });
  const player = screen!.root.findByType(WebView);
  const ready = () => act(async () => player.props.onMessage({nativeEvent: {data: "ready"}}));
  await ready();
  await ready();
  expect(prepare).toHaveBeenCalledTimes(1);
  expect(transfer.mock.calls.map(([prepared]) => prepared.chunks)).toEqual([["first"]]);
  await act(async () => player.props.onLoadStart());
  await ready();
  expect(prepare).toHaveBeenCalledTimes(2);
  expect(transfer.mock.calls.map(([prepared]) => prepared.chunks)).toEqual([["first"], ["reload"]]);
});

test.each(["prepare", "transfer", "audioError", "context", "onError", "onRenderProcessGone", "onContentProcessDidTerminate"])("song playback reports a %s failure and stops once", async (stage) => {
  const failure = new Error("audio unavailable");
  const onStopped = jest.fn();
  const alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
  jest.spyOn(console, "warn").mockImplementation(() => {});
  const prepare = jest.mocked(acousticInstrument.prepareAcousticInstrument);
  if (stage === "prepare") prepare.mockRejectedValueOnce(failure);
  if (stage === "transfer") {
    prepare.mockResolvedValueOnce({ chunks: ["{}"], bankStart: 1 });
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

test("the WebView expands repeated voicings before playback and preview", async () => {
  await act(async () => {
    screen = Renderer.create(
      <SongPlayback content="[Am]Words" value={settings} onPosition={jest.fn()} onStopped={jest.fn()} />
    );
  });
  const script = screen!.root.findByType(WebView).props.source.html.match(/<script>([\s\S]*?)<\/script>/)[1];
  const load = jest.fn();
  const context = require("node:vm").createContext({
    window: { addEventListener: jest.fn() },
    document: { getElementById: () => ({ setAttribute: jest.fn() }), addEventListener: jest.fn() },
    setTimeout: jest.fn(), clearTimeout: jest.fn()
  });
  require("node:vm").runInContext(script, context);
  const player = context.window;
  player.loadInstrument = load;
  const a = [{ frequency: 440, string: 1 }];
  const b = [{ frequency: 220, string: 2 }];
  player.beginInstrument(1);
  player.appendInstrument(1, JSON.stringify({ frequencies: [a, b, 1, 0] }));
  player.finishInstrument(1);
  expect(load).toHaveBeenCalledWith({ frequencies: [a, b, b, a] });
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

test("song playback covers all section hits and reuses the bank across timing edits", async () => {
  const prepare = jest.mocked(acousticInstrument.prepareAcousticInstrument);
  const render = (strum: string) => (
    <SongPlayback
      content={"[Am]start\n[Chorus]\n[C]more"}
      value={{...settings, strum, rhythmSections: {
        chorus: { strum: "U-1-X---", strumDivision: 2, strumMeter: 4, strumPreset: "" }
      }}}
      onPosition={jest.fn()}
      onStopped={onClose}
    />
  );
  await act(async () => { screen = Renderer.create(render("D-------")); });
  expect(Object.values(prepare.mock.calls[0][0].usage!)).toEqual([
    {down: 1, up: 0, soft: 0, medium: 0}, {down: 1, up: 1, soft: 32, medium: 0}
  ]);
  await act(async () => screen!.update(render("--D-----")));
  expect(prepare).toHaveBeenCalledTimes(1);
  await act(async () => screen!.update(render("B-A-----")));
  expect(Object.values(prepare.mock.calls[1][0].usage!)).toEqual([
    {down: 0, up: 0, soft: 0, medium: 192}, {down: 1, up: 1, soft: 32, medium: 0}
  ]);
});

test.each([0, 1])("rhythm edits reuse identical audio layers at capo %i", async (capo) => {
  const prepare = jest.mocked(acousticInstrument.prepareAcousticInstrument);
  const render = (strum: string) => (
    <SongPlayback content="[Am]start" value={{...settings, capo, strum}}
      onPosition={jest.fn()} onStopped={onClose} />
  );
  await act(async () => { screen = Renderer.create(render("D-D-D---")); });
  await act(async () => screen!.update(render("DDDDDDDD")));
  expect(prepare).toHaveBeenCalledTimes(1);
  await act(async () => screen!.update(render("DUDUDUDU")));
  // Moving the open Am fingering up a fret uses the same string samples
  // for both strokes. The recorded open shape also needs the upstrokes.
  expect(prepare).toHaveBeenCalledTimes(capo ? 1 : 2);
});

test("timed playback sends the compiled schedule without duplicate per-chord settings", async () => {
  const injectJavaScript = jest.fn();
  const cues = Array.from({length: 256}, (_, i) => ({
    chord: i % 2 ? "Am" : "C", beats: 1 + i % 4
  }));
  const {strum, strumDivision, strumMeter, strumPreset} = settings;
  const value = {
    ...settings, tempo: 120, chordTiming: {tempo: 120, cues},
    rhythmSections: {verse: {strum, strumDivision, strumMeter, strumPreset}}
  };
  await act(async () => {
    screen = Renderer.create(
      <SongPlayback content={cues.map(cue => `[${cue.chord}]word`).join(" ")}
        value={value} onPosition={jest.fn()} onStopped={onClose} />,
      {createNodeMock: () => ({injectJavaScript})}
    );
  });
  await act(async () => screen!.root.findByType(WebView).props.onMessage({nativeEvent: {data: "ready"}}));
  const script = injectJavaScript.mock.calls.find(([s]) => s.startsWith("window.configurePlayer("))![0];
  const config = JSON.parse(script.slice("window.configurePlayer(".length, -");true;".length));
  expect(config.timedPlayback.starts).toHaveLength(cues.length);
  expect(config.timedPlayback.end).toBe(640);
  expect(config.timedPlayback.slots.length).toBeGreaterThan(0);
  expect(config.arrangements).toBeUndefined();
  expect(config.chordBeats).toBeUndefined();
});

test("a timed pattern reuses its slots while the parent updates the reading position", async () => {
  const transport = jest.spyOn(require("../src/screens/play/use-tablature"), "useTablature");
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
  expect(transport).not.toHaveBeenCalled();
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
  const transpose = jest.spyOn(chordTools, "transposeChord");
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
  expect(transpose).toHaveBeenCalledTimes(4);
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

test.each(["Am", "G7", "Csus4"])("only missing %s previews are rendered, including later evictions", async chord => {
  jest.replaceProperty(performanceAudio, "preparedFingeringSupported", true);
  const keys: string[] = [];
  const missing = new Set<string>();
  jest.mocked(performanceAudio.prepareFingering).mockImplementation(async (key, wave) => {
    if (!keys.includes(key)) {
      keys.push(key);
      if (keys.length === 3) missing.add(key);
    }
    if (wave) missing.delete(key);
    return !missing.has(key);
  });
  await act(async () => {
    screen = Renderer.create(<ChordSheet chord={chord} onChange={onChange} onClose={onClose} />);
  });
  const calls = jest.mocked(acousticInstrument.prepareAcousticInstrument).mock.calls;
  expect(keys).toHaveLength(4);
  expect(calls).toHaveLength(1);
  expect(calls[0][0].previewKeys).toEqual([keys[2]]);
  const frets = JSON.parse(keys[2].slice("fingering:".length)).slice(1);
  const notes = frets.flatMap((fret: number | null, string: number) =>
    fret === null ? [] : [{ string, frequency: 440 * 2 ** (([40, 45, 50, 55, 59, 64][string] + fret - 69) / 12) }]
  );
  expect(calls[0][0].frequencies).toEqual([notes]);
  await act(async () => screen!.root.findByType(WebView).props.onMessage({
    nativeEvent: { data: JSON.stringify({ type: "fingering", key: keys[2], wave: "AAAA" }) }
  }));
  const cards = screen!.root.findAll(node => typeof node.props.onPressIn === "function" &&
    String(node.props.accessibilityLabel).startsWith("Fingering "));
  missing.add(keys[1]);
  await act(async () => cards[1].props.onPressIn());
  expect(calls).toHaveLength(2);
  expect(calls[1][0].previewKeys).toEqual([keys[1]]);
  expect(performanceAudio.playPreparedGuitar).not.toHaveBeenCalled();
  await act(async () => screen!.root.findByType(WebView).props.onMessage({
    nativeEvent: { data: JSON.stringify({ type: "fingering", key: keys[1], wave: "BBBB" }) }
  }));
  expect(performanceAudio.playPreparedGuitar).toHaveBeenCalledWith(keys[1]);
});

test("a tap can render before slow page probes finish without repeating the completed preview", async () => {
  jest.replaceProperty(performanceAudio, "preparedFingeringSupported", true);
  let finish!: (hit: boolean) => void;
  const slow = new Promise<boolean>(resolve => { finish = resolve; });
  const probe = jest.mocked(performanceAudio.prepareFingering)
    .mockImplementation(async (_, wave) => !!wave)
    .mockReturnValueOnce(slow)
    .mockResolvedValueOnce(true)
    .mockResolvedValueOnce(true)
    .mockResolvedValueOnce(false);
  await act(async () => {
    screen = Renderer.create(<ChordSheet chord="C" onChange={onChange} onClose={onClose} />);
  });
  const keys = probe.mock.calls.map(([key]) => key);
  const card = screen!.root.findAll(node => typeof node.props.onPressIn === "function" &&
    String(node.props.accessibilityLabel).startsWith("Fingering "))[0];
  await act(async () => card.props.onPressIn());
  const calls = jest.mocked(acousticInstrument.prepareAcousticInstrument).mock.calls;
  expect(calls[0][0].previewKeys).toEqual([keys[0]]);
  await act(async () => screen!.root.findByType(WebView).props.onMessage({
    nativeEvent: { data: JSON.stringify({ type: "fingering", key: keys[0], wave: "AAAA" }) }
  }));
  await act(async () => finish(false));
  expect(calls[1][0].previewKeys).toEqual([keys[3]]);
  expect(performanceAudio.playPreparedGuitar).toHaveBeenCalledTimes(1);
  expect(performanceAudio.playPreparedGuitar).toHaveBeenCalledWith(keys[0]);
});

test.each(["C", "Bm", "G7"])("release the %s renderer after the final WAV and reuse it after eviction", async chord => {
  jest.replaceProperty(performanceAudio, "preparedFingeringSupported", true);
  const resident = new Set<string>();
  const prepare = jest.mocked(performanceAudio.prepareFingering)
    .mockImplementation(async (key, wave) => {
      if (wave) resident.add(key);
      return resident.has(key);
    });
  await act(async () => {
    screen = Renderer.create(<ChordSheet chord={chord} onChange={onChange} onClose={onClose} />);
  });
  const keys = prepare.mock.calls.map(([key]) => key);
  expect(keys).toHaveLength(4);
  const renderer = screen!.root.findByType(WebView);
  const send = async (index: number) => act(async () => renderer.props.onMessage({
    nativeEvent: { data: JSON.stringify({ type: "fingering", key: keys[index], wave: "AAA" + index }) }
  }));
  for (const index of [2, 0, 3]) await send(index);
  expect(screen!.root.findByType(WebView) === renderer).toBe(true);
  await send(1);
  expect(screen!.root.findAllByType(WebView)).toHaveLength(0);
  const card = screen!.root.findAll(node => typeof node.props.onPressIn === "function" &&
    String(node.props.accessibilityLabel).startsWith("Fingering "))[0];
  await act(async () => card.props.onPressIn());
  resident.clear();
  await act(async () => card.props.onPressIn());
  expect(prepare).toHaveBeenLastCalledWith(keys[0], "AAA0");
  expect(performanceAudio.playPreparedGuitar).toHaveBeenCalledTimes(2);
  expect(acousticInstrument.prepareAcousticInstrument).toHaveBeenCalledTimes(1);
  expect(screen!.root.findAllByType(WebView)).toHaveLength(0);
});

test("cold fingering pages share one WebView until a fully cached page", async () => {
  jest.replaceProperty(performanceAudio, "preparedFingeringSupported", true);
  const probe = jest.mocked(performanceAudio.prepareFingering).mockResolvedValue(false);
  const render = (chord: string) => (
    <ChordSheet chord={chord} onChange={onChange} onClose={onClose} />
  );
  await act(async () => { screen = Renderer.create(render("Am")); });
  const first = screen!.root.findByType(WebView);
  await act(async () => screen!.update(render("C")));
  expect(screen!.root.findByType(WebView) === first).toBe(true);
  expect(acousticInstrument.prepareAcousticInstrument).toHaveBeenCalledTimes(2);
  probe.mockResolvedValue(true);
  await act(async () => screen!.update(render("G")));
  expect(screen!.root.findAllByType(WebView)).toHaveLength(0);
  expect(acousticInstrument.prepareAcousticInstrument).toHaveBeenCalledTimes(2);
});

test("resident fingerings skip the WebView and recover if evicted before a tap", async () => {
  jest.replaceProperty(performanceAudio, "preparedFingeringSupported", true);
  let resident = true;
  const prepare = jest.mocked(performanceAudio.prepareFingering)
    .mockImplementation(async (_, wave) => resident || !!wave);
  await act(async () => {
    screen = Renderer.create(
      <ChordSheet chord="Am" onChange={onChange} onClose={onClose} />
    );
  });
  expect(prepare.mock.calls.length).toBeGreaterThan(1);
  expect(acousticInstrument.prepareAcousticInstrument).not.toHaveBeenCalled();
  expect(screen!.root.findAllByType(WebView)).toHaveLength(0);
  const card = screen!.root.findAll(
    node => typeof node.props.onPressIn === "function" &&
      String(node.props.accessibilityLabel).startsWith("Fingering ")
  )[0];
  const key = prepare.mock.calls[0][0];
  await act(async () => card.props.onPressIn());
  expect(performanceAudio.playPreparedGuitar).toHaveBeenCalledWith(key);
  expect(screen!.root.findAllByType(WebView)).toHaveLength(0);
  resident = false;
  await act(async () => card.props.onPressIn());
  expect(acousticInstrument.prepareAcousticInstrument).toHaveBeenCalledTimes(1);
  expect(performanceAudio.playPreparedGuitar).toHaveBeenCalledTimes(1);
  await act(async () => screen!.root.findByType(WebView).props.onMessage({
    nativeEvent: { data: JSON.stringify({ type: "fingering", key, wave: "AAAA" }) }
  }));
  expect(prepare).toHaveBeenCalledWith(key, "AAAA");
  expect(performanceAudio.playPreparedGuitar).toHaveBeenCalledTimes(2);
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
  jest.mocked(performanceAudio.prepareFingering).mockImplementation(async (_, wave) => !!wave);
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
