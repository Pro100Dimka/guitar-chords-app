import React from "react";
import Renderer, { act } from "react-test-renderer";
import {
  defaultMetronome,
  normalizeMetronome
} from "../src/components/metronome-settings";
import { useMetronome } from "../src/screens/metronome/use-metronome";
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
