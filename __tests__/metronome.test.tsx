import React from "react";
import Renderer, { act } from "react-test-renderer";
import { AppState, View } from "react-native";
import { Rect } from "react-native-svg";
import {
  defaultMetronome,
  drumGrooves,
  meters,
  normalizeMetronome
} from "../src/components/metronome-settings";
import { useMetronome } from "../src/screens/metronome/use-metronome";
import Metronome from "../src/screens/metronome";
import { usePreferences } from "../src/components/preferences";
import { performanceAudio } from "../src/components/performance-audio";
import { DrumGroovePattern } from "../src/screens/metronome/drum-kit";
import {
  playMetronomePulse,
  prepareMetronomeSounds,
  prepareDrumLoop,
  stopMetronomeSounds
} from "../src/components/metronome-audio";

let mockFocused = true;
beforeEach(() => {
  jest
    .spyOn(AppState, "addEventListener")
    .mockReturnValue({ remove: jest.fn() });
});
jest.mock("@react-navigation/native", () => ({
  useIsFocused: () => mockFocused,
  useNavigation: () => ({ navigate: jest.fn() })
}));
jest.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 })
}));
jest.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key })
}));
jest.mock("../src/components/value-wheel", () => ({ ValueWheel: () => null }));
jest.mock("../src/components/performance-audio", () => ({
  performanceAudio: { listen: () => ({ remove: jest.fn() }) }
}));
jest.mock("../src/components/metronome-audio", () => ({
  prepareMetronomeSounds: jest.fn(),
  playMetronomePulse: jest.fn(),
  preloadClick: jest.fn(),
  prepareDrumLoop: jest.fn(),
  stopMetronomeSounds: jest.fn()
}));

test("hidden metronome skips Play wheel updates and shows the current tempo on return", async () => {
  const original = usePreferences.getState().metronome;
  const commits = jest.fn();
  const tree = () => <React.Profiler id="metronome" onRender={commits}><Metronome /></React.Profiler>;
  let renderer!: Renderer.ReactTestRenderer;
  try {
    await act(async () => { renderer = Renderer.create(tree()); });
    mockFocused = false;
    await act(async () => renderer.update(tree()));
    commits.mockClear();
    for (let bpm = 101; bpm <= 120; bpm++) {
      await act(async () => usePreferences.setState({ metronome: { ...original, bpm } }));
    }
    expect(commits).not.toHaveBeenCalled();
    mockFocused = true;
    await act(async () => renderer.update(tree()));
    expect(renderer.root.findAll(node =>
      node.props.accessibilityValue?.text === "120 BPM"
    ).length).toBeGreaterThan(0);
  } finally {
    mockFocused = true;
    await act(async () => renderer.unmount());
    usePreferences.setState({ metronome: original });
  }
});

test("holding the volume at its limit does not republish metronome settings", () => {
  jest.useFakeTimers();
  const original = usePreferences.getState().metronome;
  const change = jest.fn();
  const unsubscribe = usePreferences.subscribe(change);
  let renderer!: Renderer.ReactTestRenderer;
  try {
    usePreferences.setState({
      metronome: { ...defaultMetronome, volume: 0.5 }
    });
    act(() => {
      renderer = Renderer.create(<Metronome />);
    });
    const slider = renderer.root
      .findAllByType(View)
      .find((node) => node.props.accessibilityLabel === "MetronomeVolume")!;
    change.mockClear();
    act(() => {
      slider.props.onLayout({ nativeEvent: { layout: { width: 100 } } });
      slider.props.onResponderGrant({
        nativeEvent: { pageX: 200, locationX: 100 }
      });
      slider.props.onResponderMove({ nativeEvent: { pageX: 210 } });
      slider.props.onResponderMove({ nativeEvent: { pageX: 230 } });
      slider.props.onResponderRelease();
    });
    expect(usePreferences.getState().metronome.volume).toBe(1);
    expect(change).toHaveBeenCalledTimes(1);
  } finally {
    unsubscribe();
    if (renderer) act(() => renderer.unmount());
    usePreferences.setState({ metronome: original });
    jest.clearAllTimers();
    jest.useRealTimers();
  }
});

test.each(meters)(
  "drum preview draws two complete %s bars for every groove",
  (meter) => {
    const beats = Number(meter.split("/")[0]);
    const eighths = meter.endsWith("/8") ? beats : beats * 2;
    for (const groove of drumGrooves) {
      let renderer!: Renderer.ReactTestRenderer;
      act(() => {
        renderer = Renderer.create(
          <DrumGroovePattern groove={groove} meter={meter} />
        );
      });
      try {
        expect(renderer.root.findAllByType(Rect)).toHaveLength(eighths * 2 * 3);
      } finally {
        act(() => renderer.unmount());
      }
    }
  }
);

test("backgrounding stops an active voice before React commits the stopped state", () => {
  let background!: () => void;
  jest
    .mocked(AppState.addEventListener)
    .mockImplementationOnce((_, handler) => {
      background = () => handler("background");
      return { remove: jest.fn() };
    });
  let transport!: ReturnType<typeof useMetronome>;
  function Harness() {
    transport = useMetronome(defaultMetronome);
    return null;
  }
  let renderer!: Renderer.ReactTestRenderer;
  try {
    act(() => {
      renderer = Renderer.create(<Harness />);
    });
    act(() => transport.setRunning(true));
    const voice = jest.mocked(playMetronomePulse).mock.lastCall![3];
    jest.mocked(stopMetronomeSounds).mockClear();
    act(() => {
      background();
      expect(stopMetronomeSounds).toHaveBeenCalledWith(voice);
    });
    expect(transport.running).toBe(false);
  } finally {
    act(() => renderer.unmount());
    jest.mocked(playMetronomePulse).mockClear();
    jest.mocked(stopMetronomeSounds).mockClear();
  }
});

test("an immediate restart after an audio interruption owns a fresh beat clock", () => {
  jest.useFakeTimers();
  let interrupt!: () => void;
  const subscription = performanceAudio.listen(() => {});
  const listen = jest
    .spyOn(performanceAudio, "listen")
    .mockImplementation((callback) => {
      interrupt = () => callback({ state: "playbackInterrupted" });
      return subscription;
    });
  const play = jest.mocked(playMetronomePulse);
  play.mockClear();
  let transport!: ReturnType<typeof useMetronome>;
  function Harness() {
    transport = useMetronome(defaultMetronome);
    return null;
  }
  let renderer!: Renderer.ReactTestRenderer;
  try {
    act(() => {
      renderer = Renderer.create(<Harness />);
    });
    act(() => transport.setRunning(true));
    act(() => jest.advanceTimersByTime(350));
    act(() => {
      interrupt();
      transport.setRunning((value) => !value);
    });
    expect(transport.running).toBe(true);
    act(() => transport.setRunning(true));
    act(() => jest.advanceTimersByTime(1500));
    expect(play.mock.calls.map((call) => call[1])).toEqual([0, 0, 1, 2]);
    act(() => interrupt());
    expect(transport.running).toBe(false);
    act(() => jest.advanceTimersByTime(1500));
    expect(play).toHaveBeenCalledTimes(4);
  } finally {
    if (renderer) act(() => renderer.unmount());
    listen.mockRestore();
    play.mockClear();
    jest.mocked(stopMetronomeSounds).mockClear();
    jest.useRealTimers();
  }
});

test("a delayed start request cannot play the metronome in the background", () => {
  const previousState = AppState.currentState;
  AppState.currentState = "background";
  const play = jest.mocked(playMetronomePulse);
  play.mockClear();
  let transport!: ReturnType<typeof useMetronome>;
  let renderer!: Renderer.ReactTestRenderer;
  function Harness() {
    transport = useMetronome(defaultMetronome);
    return null;
  }
  try {
    act(() => {
      renderer = Renderer.create(<Harness />);
    });
    act(() => transport.setRunning(true));
    expect(play).not.toHaveBeenCalled();
    expect(transport.running).toBe(false);
    AppState.currentState = "active";
    act(() => transport.setRunning(true));
    expect(play).toHaveBeenCalledTimes(1);
  } finally {
    if (renderer) act(() => renderer.unmount());
    AppState.currentState = previousState;
    play.mockClear();
    jest.mocked(stopMetronomeSounds).mockClear();
  }
});

test("only a visible metronome requests haptic preparation when vibration is enabled", () => {
  const prepare = jest.mocked(prepareMetronomeSounds);
  prepare.mockClear();
  function Harness({ vibration }: { vibration: boolean }) {
    useMetronome({ ...defaultMetronome, vibration });
    return null;
  }
  let renderer!: Renderer.ReactTestRenderer;
  try {
    act(() => { renderer = Renderer.create(<Harness vibration={false} />); });
    expect(prepare).toHaveBeenLastCalledWith({ standalone: true }, defaultMetronome);
    mockFocused = false;
    prepare.mockClear();
    act(() => renderer.update(<Harness vibration />));
    expect(prepare).not.toHaveBeenCalled();
    mockFocused = true;
    act(() => renderer.update(<Harness vibration />));
    expect(prepare).toHaveBeenCalledWith({ standalone: true }, {
      ...defaultMetronome,
      vibration: true
    });
  } finally {
    mockFocused = true;
    act(() => renderer.unmount());
    prepare.mockClear();
  }
});

test("keeps subdivisions on the beat clock and stops the old screen on blur", () => {
  jest.useFakeTimers();
  let renderer!: Renderer.ReactTestRenderer;
  const settings = {
    ...defaultMetronome,
    bpm: 120,
    meter: "3/4",
    division: 2,
    vibration: true
  } as const;
  let transport!: ReturnType<typeof useMetronome>;
  let renders = 0;
  function Harness() {
    renders++;
    transport = useMetronome(settings);
    return null;
  }
  try {
    act(() => {
      renderer = Renderer.create(<Harness />);
    });
    act(() => transport.setRunning(true));
    expect(playMetronomePulse).toHaveBeenLastCalledWith(
      settings,
      0,
      3,
      { standalone: true },
      500,
      0
    );
    const rendersAtStart = renders;
    act(() => jest.advanceTimersByTime(249));
    expect(playMetronomePulse).toHaveBeenCalledTimes(1);
    act(() => jest.advanceTimersByTime(1));
    expect(playMetronomePulse).toHaveBeenLastCalledWith(
      settings,
      1,
      3,
      { standalone: true },
      500,
      0
    );
    act(() => jest.advanceTimersByTime(250));
    expect(playMetronomePulse).toHaveBeenLastCalledWith(
      settings,
      2,
      3,
      { standalone: true },
      500,
      0
    );
    act(() => jest.advanceTimersByTime(1000));
    expect(renders).toBe(rendersAtStart);
    expect(
      jest.mocked(playMetronomePulse).mock.calls.map((call) => call[1])
    ).toEqual([0, 1, 2, 3, 4, 5, 6]);
    expect(playMetronomePulse).toHaveBeenCalledTimes(7);
    mockFocused = false;
    act(() => renderer.update(<Harness />));
    expect(stopMetronomeSounds).toHaveBeenCalledTimes(1);
    act(() => jest.advanceTimersByTime(1500));
    expect(playMetronomePulse).toHaveBeenCalledTimes(7);
    expect(transport.running).toBe(false);
  } finally {
    if (renderer) act(() => renderer.unmount());
    mockFocused = true;
    jest.useRealTimers();
  }
});

test("a delayed click is dropped without moving the next beat", () => {
  jest.useFakeTimers();
  let now = 0;
  const clock = jest.spyOn(performance, "now").mockImplementation(() => now);
  let renderer!: Renderer.ReactTestRenderer;
  let transport!: ReturnType<typeof useMetronome>;
  const settings = { ...defaultMetronome, bpm: 120 };
  function Harness() {
    transport = useMetronome(settings);
    return null;
  }
  try {
    act(() => {
      renderer = Renderer.create(<Harness />);
    });
    jest.mocked(playMetronomePulse).mockClear();
    act(() => transport.setRunning(true));
    now = 980;
    act(() => jest.advanceTimersByTime(500));
    expect(
      jest.mocked(playMetronomePulse).mock.calls.map((call) => call[1])
    ).toEqual([0]);
    now = 1000;
    act(() => jest.advanceTimersByTime(20));
    expect(
      jest.mocked(playMetronomePulse).mock.calls.map((call) => call[1])
    ).toEqual([0, 2]);
  } finally {
    if (renderer) act(() => renderer.unmount());
    clock.mockRestore();
    jest.useRealTimers();
  }
});

test("legacy multiple selections become accents and only main beats are played", () => {
  jest.useFakeTimers();
  jest.mocked(playMetronomePulse).mockClear();
  let renderer!: Renderer.ReactTestRenderer;
  let transport!: ReturnType<typeof useMetronome>;
  const settings = normalizeMetronome({
    bpm: 100,
    division: 1,
    selectedDivisions: [3, 2, 99, 3]
  });
  expect(settings.accentBeats).toEqual([2, 3]);
  expect(normalizeMetronome({ selectedDivisions: [] }).accentBeats).toEqual([]);
  function Harness() {
    transport = useMetronome(settings);
    return null;
  }
  try {
    act(() => {
      renderer = Renderer.create(<Harness />);
    });
    const lights = transport.beatCountLights.map((light) =>
      jest.spyOn(light, "setValue")
    );
    act(() => transport.setRunning(true));
    expect(lights[0]).toHaveBeenCalledWith(1);
    expect(lights[1]).not.toHaveBeenCalledWith(1);
    lights.forEach((light) => light.mockClear());
    act(() => jest.advanceTimersByTime(599));
    lights.forEach((light) => expect(light).not.toHaveBeenCalledWith(1));
    act(() => jest.advanceTimersByTime(1));
    expect(lights[1]).toHaveBeenCalledWith(1);
    expect(lights[2]).not.toHaveBeenCalledWith(1);
    expect(
      jest.mocked(playMetronomePulse).mock.calls.map((call) => call[1])
    ).toEqual([0, 1]);
    act(() => jest.advanceTimersByTime(600));
    expect(lights[2]).toHaveBeenCalledWith(1);
    act(() => jest.advanceTimersByTime(600));
    expect(lights[3]).toHaveBeenCalledWith(1);
    act(() => jest.advanceTimersByTime(600));
    expect(lights[0]).toHaveBeenCalledWith(1);
  } finally {
    if (renderer) act(() => renderer.unmount());
    jest.useRealTimers();
  }
});

test.each(["button", "background"] as const)(
  "drum preparation cannot start late after stopping through %s",
  async (stop) => {
    jest.useFakeTimers();
    const settings = { ...defaultMetronome, sound: "drums" } as const;
    const completions: Array<() => void> = [];
    const prepare = jest.mocked(prepareDrumLoop);
    const play = jest.mocked(playMetronomePulse);
    let background!: () => void;
    const appState = jest
      .spyOn(AppState, "addEventListener")
      .mockImplementation((_event, listener) => {
        background = () => listener("background");
        return { remove: jest.fn() };
      });
    play.mockClear();
    prepare.mockImplementation(
      () =>
        new Promise<string>((resolve) =>
          completions.push(() => resolve("prepared"))
        )
    );
    let transport!: ReturnType<typeof useMetronome>;
    let renderer!: Renderer.ReactTestRenderer;
    function Harness() {
      transport = useMetronome(settings);
      return null;
    }
    try {
      await act(async () => {
        renderer = Renderer.create(<Harness />);
      });
      await act(async () => transport.setRunning(true));
      expect(play).not.toHaveBeenCalled();
      const firstSignal = prepare.mock.lastCall![3];
      if (stop === "background") {
        await act(async () => {
          background();
          expect(firstSignal.aborted).toBe(true);
          completions[0]();
        });
      } else {
        await act(async () => transport.setRunning(false));
        await act(async () => completions[0]());
      }
      expect(firstSignal.aborted).toBe(true);
      expect(play).not.toHaveBeenCalled();
      await act(async () => transport.setRunning(true));
      await act(async () => completions[1]());
      expect(play).toHaveBeenCalledTimes(1);
      expect(play.mock.lastCall?.[1]).toBe(0);
    } finally {
      if (renderer) await act(async () => renderer.unmount());
      prepare.mockReset();
      appState.mockRestore();
      jest.useRealTimers();
    }
  }
);

test("a groove switch keeps the old beat until the latest replacement is ready", async () => {
  jest.useFakeTimers();
  const prepare = jest.mocked(prepareDrumLoop);
  const play = jest.mocked(playMetronomePulse);
  const stop = jest.mocked(stopMetronomeSounds);
  const pending: Array<() => void> = [];
  prepare.mockImplementation(() => new Promise(resolve => pending.push(() => resolve("wave"))));
  let transport!: ReturnType<typeof useMetronome>;
  let renderer!: Renderer.ReactTestRenderer;
  function Harness({ groove }: { groove: typeof drumGrooves[number] }) {
    transport = useMetronome({ ...defaultMetronome, sound: "drums", groove });
    return null;
  }
  try {
    await act(async () => { renderer = Renderer.create(<Harness groove="original" />); });
    const swing = jest.spyOn(transport.swing, "setValue");
    const lamp = jest.spyOn(transport.beatLight, "setValue");
    await act(async () => transport.setRunning(true));
    await act(async () => pending[0]());
    stop.mockClear();
    await act(async () => renderer.update(<Harness groove="1" />));
    await act(async () => renderer.update(<Harness groove="2" />));
    expect(stop).not.toHaveBeenCalled();
    await act(async () => pending[1]());
    await act(async () => jest.advanceTimersByTimeAsync(750));
    expect(play.mock.lastCall![0].groove).toBe("original");
    await act(async () => pending[2]());
    await act(async () => jest.advanceTimersByTimeAsync(750));
    expect(play.mock.lastCall![0].groove).toBe("2");
    expect(swing.mock.calls.length + lamp.mock.calls.length).toBe(0);
    expect(play.mock.lastCall![1]).toBe(0);
    expect(stop).not.toHaveBeenCalled();
  } finally {
    await act(async () => renderer.unmount());
    prepare.mockReset();
    jest.useRealTimers();
  }
});

test("starting drums reuses preparation already in progress", async () => {
  jest.useFakeTimers();
  const prepare = jest.mocked(prepareDrumLoop);
  const play = jest.mocked(playMetronomePulse);
  const settings = { ...defaultMetronome, sound: "drums" } as const;
  let finish!: (wave: string) => void;
  let transport!: ReturnType<typeof useMetronome>;
  let renderer!: Renderer.ReactTestRenderer;
  function Harness() {
    transport = useMetronome(settings);
    return null;
  }
  prepare.mockClear().mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      })
  );
  play.mockClear();
  try {
    await act(async () => {
      renderer = Renderer.create(<Harness />);
    });
    await act(async () => jest.advanceTimersByTimeAsync(120));
    expect(prepare).toHaveBeenCalledTimes(1);
    const signal = prepare.mock.lastCall![3];
    await act(async () => transport.setRunning(true));
    expect(prepare).toHaveBeenCalledTimes(1);
    expect(signal.aborted).toBe(false);
    expect(play).not.toHaveBeenCalled();
    await act(async () => finish("prepared"));
    expect(play).toHaveBeenCalledTimes(1);
    expect(play.mock.lastCall?.[1]).toBe(0);
    await act(async () => transport.setRunning(false));
    expect(signal.aborted).toBe(true);
  } finally {
    if (renderer) await act(async () => renderer.unmount());
    prepare.mockReset();
    jest.useRealTimers();
  }
});

test("switching to clicks discards a pending drum loop during playback", async () => {
  jest.useFakeTimers();
  const prepare = jest.mocked(prepareDrumLoop);
  const play = jest.mocked(playMetronomePulse);
  let finish!: (value: string) => void;
  prepare.mockImplementationOnce(
    () =>
      new Promise<string>((resolve) => {
        finish = resolve;
      })
  );
  play.mockClear();
  let transport!: ReturnType<typeof useMetronome>;
  let renderer!: Renderer.ReactTestRenderer;
  function Harness({ drums }: { drums: boolean }) {
    transport = useMetronome(
      drums ? { ...defaultMetronome, sound: "drums" } : defaultMetronome
    );
    return null;
  }
  try {
    await act(async () => {
      renderer = Renderer.create(<Harness drums />);
    });
    await act(async () => transport.setRunning(true));
    const drumSignal = prepare.mock.lastCall![3];
    expect(play).not.toHaveBeenCalled();
    await act(async () => renderer.update(<Harness drums={false} />));
    expect(drumSignal.aborted).toBe(true);
    expect(play).toHaveBeenCalledTimes(1);
    expect(play.mock.lastCall?.[0].sound).toBe(defaultMetronome.sound);
    await act(async () => finish("stale drums"));
    expect(play).toHaveBeenCalledTimes(1);
  } finally {
    if (renderer) await act(async () => renderer.unmount());
    prepare.mockReset();
    jest.useRealTimers();
  }
});

test("deferred drum preloading skips work after the app enters the background", async () => {
  jest.useFakeTimers();
  const previousState = AppState.currentState;
  AppState.currentState = "active";
  const prepare = jest.mocked(prepareDrumLoop);
  prepare.mockClear();
  prepare.mockResolvedValue("prepared");
  const settings = { ...defaultMetronome, sound: "drums" } as const;
  let renderer!: Renderer.ReactTestRenderer;
  function Harness() {
    useMetronome(settings);
    return null;
  }
  try {
    await act(async () => {
      renderer = Renderer.create(<Harness />);
    });
    expect(prepare).not.toHaveBeenCalled();
    AppState.currentState = "background";
    await act(async () => jest.advanceTimersByTime(150));
    expect(prepare).not.toHaveBeenCalled();
  } finally {
    if (renderer) await act(async () => renderer.unmount());
    prepare.mockReset();
    AppState.currentState = previousState;
    jest.useRealTimers();
  }
});

test("drum preloading stops on background and resumes silently on foreground", async () => {
  jest.useFakeTimers();
  const previousState = AppState.currentState;
  AppState.currentState = "active";
  const prepare = jest.mocked(prepareDrumLoop);
  const play = jest.mocked(playMetronomePulse);
  prepare.mockClear();
  play.mockClear();
  prepare.mockImplementation(() => new Promise(() => {}));
  let changeState!: (state: "background" | "active") => void;
  jest
    .mocked(AppState.addEventListener)
    .mockImplementationOnce((_, listener) => {
      changeState = (state) => {
        AppState.currentState = state;
        listener(state);
      };
      return { remove: jest.fn() };
    });
  const settings = { ...defaultMetronome, sound: "drums" } as const;
  let renderer!: Renderer.ReactTestRenderer;
  function Harness() {
    useMetronome(settings);
    return null;
  }
  try {
    await act(async () => {
      renderer = Renderer.create(<Harness />);
    });
    await act(async () => jest.advanceTimersByTime(150));
    const signal = prepare.mock.lastCall![3];
    expect(signal.aborted).toBe(false);
    act(() => changeState("background"));
    expect(signal.aborted).toBe(true);
    await act(async () => jest.advanceTimersByTime(250));
    expect(prepare).toHaveBeenCalledTimes(1);
    act(() => changeState("active"));
    await act(async () => jest.advanceTimersByTime(120));
    expect(prepare).toHaveBeenCalledTimes(2);
    expect(prepare.mock.lastCall![3].aborted).toBe(false);
    expect(play).not.toHaveBeenCalled();
  } finally {
    if (renderer) await act(async () => renderer.unmount());
    prepare.mockReset();
    AppState.currentState = previousState;
    jest.useRealTimers();
  }
});

test("legacy drums warm the latest accent before playing the first beat", async () => {
  jest.useFakeTimers();
  const prepare = jest.mocked(prepareDrumLoop);
  const play = jest.mocked(playMetronomePulse);
  play.mockClear();
  const finish: Array<() => void> = [];
  prepare.mockImplementation(
    () => new Promise<string>((resolve) => finish.push(() => resolve("ready")))
  );
  let transport!: ReturnType<typeof useMetronome>;
  let renderer!: Renderer.ReactTestRenderer;
  function Harness({ accent }: { accent: boolean }) {
    transport = useMetronome({ ...defaultMetronome, sound: "drums", accent });
    return null;
  }
  try {
    await act(async () => {
      renderer = Renderer.create(<Harness accent />);
    });
    await act(async () => transport.setRunning(true));
    await act(async () => renderer.update(<Harness accent={false} />));
    await act(async () => finish[0]());
    expect(play).not.toHaveBeenCalled();
    expect(prepare.mock.lastCall?.[0].accent).toBe(false);
    await act(async () => finish[1]());
    expect(play).toHaveBeenCalledTimes(1);
  } finally {
    if (renderer) await act(async () => renderer.unmount());
    prepare.mockReset();
    jest.useRealTimers();
  }
});

test("validates previously saved metronome settings and retains mute", () => {
  expect(normalizeMetronome(undefined)).toEqual(defaultMetronome);
  expect(
    normalizeMetronome({
      bpm: 999,
      meter: "6/8",
      division: 0,
      volume: 0,
      accent: false
    })
  ).toEqual({
    ...defaultMetronome,
    bpm: 300,
    meter: "6/8",
    volume: 0,
    accent: false
  });
});
