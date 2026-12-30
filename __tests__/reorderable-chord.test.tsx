import React from "react";
import Renderer, { act } from "react-test-renderer";
import { Platform, StyleSheet, View } from "react-native";
import ReorderableChord from "../src/screens/play/reorderable-chord";
let mockCallbacks: Record<string, (...args: any[]) => void> = {};
let mockStyle: () => { transform: object[]; backgroundColor: string };
const mockHold = jest.fn();
jest.mock("react-native-gesture-handler", () => ({
  GestureDetector: ({ children }: any) => children,
  Gesture: {
    Pan: () => {
      const gesture: any = {};
      gesture.activateAfterLongPress = (ms: number) => {
        mockHold(ms);
        return gesture;
      };
      gesture.maxPointers = () => gesture;
      for (const name of [
        "onTouchesDown",
        "onStart",
        "onUpdate",
        "onEnd",
        "onFinalize"
      ])
        gesture[name] = (fn: any) => {
          mockCallbacks[name] = fn;
          return gesture;
        };
      return gesture;
    }
  }
}));
jest.mock("react-native-reanimated", () => ({
  __esModule: true,
  default: { View: require("react-native").View },
  useSharedValue: (value: unknown) =>
    require("react").useRef({ value }).current,
  useAnimatedStyle: (fn: any) => {
    mockStyle = fn;
    return fn();
  }
}));
jest.mock("react-native-worklets", () => ({ runOnJS: (fn: any) => fn }));
test("Android removes the clock color without replacing the gesture surface", async () => {
  const os = jest.replaceProperty(Platform, "OS", "android");
  const position = { value: { index: 1, part: 0 } };
  const card = (playing: boolean) => (
    <ReorderableChord
      index={1}
      highlight={playing ? position as any : undefined}
      style={{ backgroundColor: "black" }}
      onLayout={jest.fn()}
      onStart={jest.fn()}
      onDrop={jest.fn()}
      onFinish={jest.fn()}
      scrollDelta={{ value: 0 } as any}
    >
      {null}
    </ReorderableChord>
  );
  let screen!: Renderer.ReactTestRenderer;
  try {
    await act(async () => { screen = Renderer.create(card(true)); });
    const [surface, clock] = screen.root.findAllByType(View);
    expect(StyleSheet.flatten(clock.props.style).backgroundColor).not.toBe("transparent");
    position.value.index = 0;
    expect(mockStyle().backgroundColor).toBe("transparent");
    await act(async () => screen.update(card(false)));
    expect(screen.root.findByType(View)).toBe(surface);
    expect(StyleSheet.flatten(surface.props.style).backgroundColor).toBe("black");
  } finally {
    os.restore();
    await act(async () => screen?.unmount());
  }
});

test("hold starts dragging; successful release commits, interrupted gestures only clean up", async () => {
  const onStart = jest.fn(),
    onDrop = jest.fn(),
    onFinish = jest.fn();
  let screen!: Renderer.ReactTestRenderer;
  const highlight = { value: { index: 0, part: 0 } };
  await act(async () => {
    screen = Renderer.create(
      <ReorderableChord
        index={2}
        highlight={highlight as any}
        style={{}}
        onLayout={jest.fn()}
        onStart={onStart}
        onDrop={onDrop}
        onFinish={onFinish}
        scrollDelta={{ value: 0 } as any}
      >
        {null}
      </ReorderableChord>
    );
  });
  expect(mockHold).toHaveBeenCalledWith(350);
  const resting = mockStyle();
  highlight.value.index = 1;
  expect(mockStyle().transform).toBe(resting.transform);
  highlight.value.index = 2;
  expect(mockStyle().backgroundColor).not.toBe(resting.backgroundColor);
  expect(onStart).not.toHaveBeenCalled();
  mockCallbacks.onTouchesDown({
    changedTouches: [{ absoluteX: 100, absoluteY: 100 }]
  });
  mockCallbacks.onStart();
  mockCallbacks.onUpdate({ absoluteX: 180, absoluteY: 150 });
  expect(mockStyle().transform).toEqual([
    { translateX: 80 }, { translateY: 50 }, { scale: 1.06 }
  ]);
  expect(onStart).toHaveBeenCalledWith(2);
  mockCallbacks.onEnd({ absoluteX: 180, absoluteY: 150 }, false);
  mockCallbacks.onFinalize();
  expect(mockStyle().transform).toBe(resting.transform);
  expect(onDrop).not.toHaveBeenCalled();
  expect(onFinish).toHaveBeenCalledTimes(1);
  mockCallbacks.onTouchesDown({
    changedTouches: [{ absoluteX: 100, absoluteY: 100 }]
  });
  mockCallbacks.onStart();
  mockCallbacks.onEnd({ absoluteX: 20, absoluteY: 150 }, true);
  mockCallbacks.onFinalize();
  expect(onDrop).toHaveBeenCalledWith(-80, 50);
  await act(async () => screen.unmount());
});
