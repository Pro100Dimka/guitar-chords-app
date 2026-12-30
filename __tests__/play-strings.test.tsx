import React from "react";
import Renderer, { act } from "react-test-renderer";
import { PixelRatio, Platform } from "react-native";
import {
  cancelAnimation,
  type SharedValue,
  useAnimatedReaction,
  useDerivedValue,
  withRepeat,
  withTiming
} from "react-native-reanimated";
import { Shader, Skia } from "@shopify/react-native-skia";
import Strings from "../src/screens/tuner/strings";
import { guitarLayout } from "../src/screens/tuner/guitar-layout";

jest.mock("../src/screens/tuner/paragraphs", () => ({}));
jest.mock("react-native-worklets", () => ({}));
jest.mock("@shopify/react-native-skia", () => ({
  Group: "Group",
  Shader: "Shader",
  Circle: "Circle",
  Rect: "Rect",
  Path: "Path",
  Skia: {
    RuntimeEffect: { Make: jest.fn((source: string) => source) },
    Path: { Make: () => ({ addCircle() {}, moveTo() {}, lineTo() {} }) }
  },
  usePathInterpolation: jest.fn()
}));
jest.mock("react-native-reanimated", () => ({
  useReducedMotion: () => false,
  useSharedValue: (value: unknown) => ({ value }),
  useDerivedValue: jest.fn((derive: () => unknown) => ({
    get value() {
      return derive();
    }
  })),
  useAnimatedReaction: jest.fn(),
  withTiming: jest.fn((value: number) => value),
  withRepeat: jest.fn((value: number) => value),
  Easing: { inOut: jest.fn(), sin: jest.fn() },
  cancelAnimation: jest.fn(),
  ReduceMotion: { Never: "never" }
}));

afterEach(() => {
  jest.restoreAllMocks();
});

test("only new attacks start a decay and only sound transitions switch the oscillator", async () => {
  jest.replaceProperty(Platform, "OS", "android");
  jest.mocked(useAnimatedReaction).mockClear();
  const notes = Array.from({ length: 6 }, () => ({ name: "E", octave: 2 }));
  let screen!: Renderer.ReactTestRenderer;
  await act(async () => {
    screen = Renderer.create(
      <Strings
        showNoteLabels={false}
        width={390}
        height={800}
        stringNotes={notes}
        bends={{ value: [] as number[] } as SharedValue<number[]>}
        volume={{ value: 0 } as SharedValue<number>}
        plucks={{ value: [] as number[] } as SharedValue<number[]>}
      />
    );
  });
  const calls = jest.mocked(useAnimatedReaction).mock.calls;
  expect(calls).toHaveLength(12);
  const pluck = calls[0][1];
  const sound = calls[1][1];
  jest.mocked(withTiming).mockClear();
  jest.mocked(withRepeat).mockClear();
  jest.mocked(cancelAnimation).mockClear();
  pluck(0, null);
  sound(false, null);
  expect(withTiming).not.toHaveBeenCalled();
  expect(cancelAnimation).not.toHaveBeenCalled();
  pluck(1, 0);
  pluck(1, 1);
  pluck(2, 1);
  expect(withTiming).toHaveBeenCalledTimes(2);
  sound(true, false);
  sound(true, true);
  expect(withRepeat).toHaveBeenCalledTimes(1);
  sound(false, true);
  sound(false, false);
  expect(cancelAnimation).toHaveBeenCalledTimes(1);
  await act(async () => screen.unmount());
});

test("one shader update combines oscillation, decay and bend overrides for all strings", async () => {
  jest.replaceProperty(Platform, "OS", "android");
  jest.mocked(useDerivedValue).mockClear();
  jest.mocked(useAnimatedReaction).mockClear();
  const notes = Array.from({ length: 6 }, (_, i) => ({
    name: "E",
    octave: 2,
    thickness: 4 - i / 2
  }));
  const bends = { value: [0, 0, -10, 0, 0, 16] } as SharedValue<number[]>;
  let screen!: Renderer.ReactTestRenderer;
  await act(async () => {
    screen = Renderer.create(
      <Strings
        showNoteLabels={false}
        width={390}
        height={800}
        stringNotes={notes}
        bends={bends}
        volume={{ value: 0 } as SharedValue<number>}
        plucks={{ value: [] as number[] } as SharedValue<number[]>}
      />
    );
  });
  expect(useDerivedValue).toHaveBeenCalledTimes(1);
  const calls = jest.mocked(useAnimatedReaction).mock.calls;
  for (let i = 0; i < 6; i++) {
    jest.mocked(withTiming).mockReturnValueOnce(0.5);
    calls[i * 2][1](1, 0);
    calls[i * 2 + 1][1](true, false);
  }
  const uniforms = screen.root.findByType(Shader).props.uniforms;
  expect(uniforms.value.low).toEqual([7, 6.75, -10]);
  expect(uniforms.value.high).toEqual([6.25, 6, 16]);
  bends.value = [];
  expect(uniforms.value.low[2]).toBe(6.5);
  expect(uniforms.value.high[2]).toBe(5.75);
  await act(async () => screen.unmount());
});

test.each(["ios", "android"] as const)(
  "%s keeps all six bend offsets and materials when zoom or rotation changes the rendering path",
  async (os) => {
    jest.replaceProperty(Platform, "OS", os);
    const bends = [16, -16, 0, 5, -12, 8];
    const notes = bends.map((_, i) => ({
      name: "E",
      octave: 2,
      thickness: 4 - 0.5 * i,
      baseColor: [0.8, 0.7, 0.1 * i] as [number, number, number]
    }));
    let screen: Renderer.ReactTestRenderer | undefined;
    jest.mocked(Skia.RuntimeEffect.Make).mockClear();
    for (const [width, height, zoom] of [
      [390, 800, 1],
      [241, 800, 1],
      [242, 800, 1],
      [243, 800, 1],
      [780, 360, 1.5],
      [320, 520, 1],
      [320, 520, 1.5]
    ]) {
      const props = {
        showNoteLabels: false as const,
        width,
        height,
        zoom,
        stringNotes: notes,
        bends: { value: bends } as SharedValue<number[]>,
        volume: { value: 0 } as SharedValue<number>,
        plucks: { value: [] as number[] } as SharedValue<number[]>
      };
      await act(async () => {
        if (screen) screen.update(<Strings {...props} />);
        else screen = Renderer.create(<Strings {...props} />);
      });
      const frame = guitarLayout(width, height, zoom);
      const shaders = screen!.root.findAllByType(Shader);
      if (frame.stringWidth / 5 < 38) {
        expect(shaders).toHaveLength(6);
        shaders.forEach((s, i) =>
          expect(s.props.uniforms.value.amplitude).toBeCloseTo(bends[i])
        );
      } else {
        expect(shaders).toHaveLength(1);
        const u = shaders[0].props.uniforms.value;
        expect(u.stage).toEqual([
          frame.stringLeft,
          frame.stringWidth / 5,
          frame.stringBottom,
          PixelRatio.get()
        ]);
        [...u.low, ...u.high].forEach((offset, i) => {
          expect(offset).toBeCloseTo(bends[i]);
          const tone = [...notes[i].baseColor, notes[i].thickness]
            .map((value) => value.toFixed(8))
            .join(",");
          expect(shaders[0].props.source).toContain(
            `tone${i} = float4(${tone})`
          );
        });
        expect(Object.keys(u).sort()).toEqual(["high", "low", "stage"]);
      }
    }
    expect(Skia.RuntimeEffect.Make).toHaveBeenCalledTimes(1);
    await act(async () => screen!.unmount());
  }
);

test("a failed shared shader falls back to individual strings without recompiling on each resize", async () => {
  const make = jest.mocked(Skia.RuntimeEffect.Make).mockClear();
  make.mockReturnValueOnce(null);
  const notes = Array.from({ length: 6 }, () => ({
    name: "A",
    octave: 2,
    thickness: 2
  }));
  const props = {
    showNoteLabels: false as const,
    height: 800,
    zoom: 1,
    stringNotes: notes,
    bends: { value: [] as number[] } as SharedValue<number[]>,
    volume: { value: 0 } as SharedValue<number>,
    plucks: { value: [] as number[] } as SharedValue<number[]>
  };
  let screen!: Renderer.ReactTestRenderer;
  await act(async () => {
    screen = Renderer.create(<Strings {...props} width={390} />);
  });
  expect(screen.root.findAllByType(Shader)).toHaveLength(6);
  await act(async () => screen.update(<Strings {...props} width={430} />));
  expect(screen.root.findAllByType(Shader)).toHaveLength(6);
  expect(make).toHaveBeenCalledTimes(1);
  await act(async () =>
    screen.update(
      <Strings {...props} width={430} stringNotes={notes.slice()} />
    )
  );
  expect(make).toHaveBeenCalledTimes(2);
  expect(screen.root.findAllByType(Shader)).toHaveLength(1);
  await act(async () => screen.unmount());
});
