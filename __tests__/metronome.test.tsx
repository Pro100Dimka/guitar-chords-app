import React from "react";
import Renderer, { act } from "react-test-renderer";
import {
  defaultMetronome,
  normalizeMetronome
} from "../src/components/metronome-settings";
import { useMetronome } from "../src/screens/metronome/use-metronome";
import {
  playMetronomeSound,
  stopMetronomeSounds
} from "../src/screens/metronome/sound";

let mockFocused = true;
jest.mock("@react-navigation/native", () => ({
  useIsFocused: () => mockFocused
}));
jest.mock("../src/components/performance-audio", () => ({
  performanceAudio: { listen: () => ({ remove: jest.fn() }) }
}));
jest.mock("../src/screens/metronome/sound", () => ({
  prepareMetronomeSounds: jest.fn(),
  playMetronomeSound: jest.fn(),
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
  function Harness() {
    transport = useMetronome(settings);
    return null;
  }
  try {
    act(() => {
      renderer = Renderer.create(<Harness />);
    });
    act(() => transport.setRunning(true));
    expect(playMetronomeSound).toHaveBeenLastCalledWith(2, 0.69, false, true);
    act(() => jest.advanceTimersByTime(249));
    expect(playMetronomeSound).toHaveBeenCalledTimes(1);
    act(() => jest.advanceTimersByTime(1));
    expect(transport.pulse).toBe(1);
    expect(playMetronomeSound).toHaveBeenLastCalledWith(0, 0.69, false, false);
    act(() => jest.advanceTimersByTime(250));
    expect(transport.pulse).toBe(2);
    expect(playMetronomeSound).toHaveBeenLastCalledWith(1, 0.69, false, true);
    act(() => jest.advanceTimersByTime(1000));
    expect(transport.pulse).toBe(0);
    expect(playMetronomeSound).toHaveBeenCalledTimes(7);
    mockFocused = false;
    act(() => renderer.update(<Harness />));
    expect(stopMetronomeSounds).toHaveBeenCalledTimes(1);
    act(() => jest.advanceTimersByTime(1500));
    expect(playMetronomeSound).toHaveBeenCalledTimes(7);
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
