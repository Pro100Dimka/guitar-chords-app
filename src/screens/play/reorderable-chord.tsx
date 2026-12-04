import React, { useMemo } from "react";
import type { LayoutChangeEvent, StyleProp, ViewStyle } from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  type SharedValue
} from "react-native-reanimated";
import { runOnJS } from "react-native-worklets";

/** The native pan waits for a hold, leaving ordinary taps and scrolling alone. */
export default function ReorderableChord({
  index,
  style,
  children,
  onLayout,
  onStart,
  onMove,
  onDrop,
  onFinish,
  scrollDelta
}: {
  index: number;
  style: StyleProp<ViewStyle>;
  children: React.ReactNode;
  onLayout: (event: LayoutChangeEvent) => void;
  onStart: (index: number) => void;
  onMove: (translation: number) => void;
  onDrop: (translation: number) => void;
  onFinish: () => void;
  scrollDelta: SharedValue<number>;
}) {
  const translation = useSharedValue(0);
  const active = useSharedValue(false);
  const gesture = useMemo(
    () =>
      Gesture.Pan()
        .activateAfterLongPress(350)
        .maxPointers(1)
        .onStart(() => {
          active.value = true;
          translation.value = 0;
          runOnJS(onStart)(index);
        })
        .onUpdate((event) => {
          translation.value = event.translationX;
          runOnJS(onMove)(event.translationX);
        })
        .onEnd((event, success) => {
          if (success) runOnJS(onDrop)(event.translationX);
        })
        .onFinalize(() => {
          active.value = false;
          translation.value = 0;
          runOnJS(onFinish)();
        }),
    [index, onStart, onMove, onDrop, onFinish, active, translation]
  );
  const animated = useAnimatedStyle(() => ({
    zIndex: active.value ? 10 : 0,
    elevation: active.value ? 8 : 0,
    transform: [
      { translateX: active.value ? translation.value + scrollDelta.value : 0 },
      { scale: active.value ? 1.06 : 1 }
    ]
  }));
  return (
    <GestureDetector gesture={gesture}>
      <Animated.View onLayout={onLayout} style={[style, animated]}>
        {children}
      </Animated.View>
    </GestureDetector>
  );
}
