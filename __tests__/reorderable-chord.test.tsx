import React from "react";
import Renderer, { act } from "react-test-renderer";
import ReorderableChord from "../src/screens/play/reorderable-chord";
let mockCallbacks: Record<string, (...args: any[]) => void> = {};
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
      for (const name of ["onStart", "onUpdate", "onEnd", "onFinalize"])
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
  useAnimatedStyle: (fn: any) => fn()
}));
jest.mock("react-native-worklets", () => ({ runOnJS: (fn: any) => fn }));
test("hold starts dragging; successful release commits, interrupted gestures only clean up", async () => {
  const onStart = jest.fn(),
    onMove = jest.fn(),
    onDrop = jest.fn(),
    onFinish = jest.fn();
  let screen!: Renderer.ReactTestRenderer;
  await act(async () => {
    screen = Renderer.create(
      <ReorderableChord
        index={2}
        style={{}}
        onLayout={jest.fn()}
        onStart={onStart}
        onMove={onMove}
        onDrop={onDrop}
        onFinish={onFinish}
        scrollDelta={{ value: 0 } as any}
      >
        {null}
      </ReorderableChord>
    );
  });
  expect(mockHold).toHaveBeenCalledWith(350);
  expect(onStart).not.toHaveBeenCalled();
  mockCallbacks.onStart();
  mockCallbacks.onUpdate({ translationX: 80 });
  expect(onStart).toHaveBeenCalledWith(2);
  expect(onMove).toHaveBeenCalledWith(80);
  mockCallbacks.onEnd({ translationX: 80 }, false);
  mockCallbacks.onFinalize();
  expect(onDrop).not.toHaveBeenCalled();
  expect(onFinish).toHaveBeenCalledTimes(1);
  mockCallbacks.onStart();
  mockCallbacks.onEnd({ translationX: -80 }, true);
  mockCallbacks.onFinalize();
  expect(onDrop).toHaveBeenCalledWith(-80);
  await act(async () => screen.unmount());
});
