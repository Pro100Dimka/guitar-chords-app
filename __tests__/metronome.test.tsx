import React from "react";
import Renderer, { act } from "react-test-renderer";
import { Rect } from "react-native-svg";
import {
  defaultMetronome,
  drumGrooves,
  meters,
  normalizeMetronome
} from "../src/components/metronome-settings";
import { useMetronome } from "../src/screens/metronome/use-metronome";
import { DrumGroovePattern } from "../src/screens/metronome/drum-kit";
import {
  playMetronomePulse,
  stopMetronomeSounds
} from "../src/components/metronome-audio";

let mockFocused = true;
jest.mock("@react-navigation/native", () => ({
  useIsFocused: () => mockFocused
}));
jest.mock("../src/components/performance-audio", () => ({
  performanceAudio: { listen: () => ({ remove: jest.fn() }) }
}));
jest.mock("../src/components/metronome-audio", () => ({
  prepareMetronomeSounds: jest.fn(),
  playMetronomePulse: jest.fn(),
  stopMetronomeSounds: jest.fn()
}));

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
