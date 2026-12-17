import React, { useMemo } from "react";
import type { LayoutChangeEvent, StyleProp, ViewStyle } from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  type SharedValue
} from "react-native-reanimated";
import { runOnJS } from "react-native-worklets";
import palette from "../../theme/palette";

/** The native pan waits for a hold, leaving ordinary taps and scrolling alone. */
export default function ReorderableChord({
  index,
  highlight,
  style,
  children,
  onLayout,
  onStart,
  dragX,
  onDrop,
  onFinish,
  scrollDelta
}: {
  index: number;
  highlight?: SharedValue<{ index: number; part: number }>;
  style: StyleProp<ViewStyle>;
  children: React.ReactNode;
  onLayout: (event: LayoutChangeEvent) => void;
  onStart: (index: number) => void;
  dragX?: SharedValue<number>;
  onDrop: (x: number, y: number) => void;
  onFinish: () => void;
  scrollDelta: SharedValue<number>;
}) {
  const origin = useSharedValue({ x: 0, y: 0 });
  const translation = useSharedValue({ x: 0, y: 0 });
  const active = useSharedValue(false);
  const gesture = useMemo(
    () =>
      Gesture.Pan()
        .activateAfterLongPress(350)
        .maxPointers(1)
        .onTouchesDown(({ changedTouches }) => {
          const touch = changedTouches[0];
          if (touch) origin.value = { x: touch.absoluteX, y: touch.absoluteY };
        })
        .onStart(() => {
          active.value = true;
          translation.value = { x: 0, y: 0 };
          if (dragX) dragX.value = 0;
          runOnJS(onStart)(index);
        })
        .onUpdate((event) => {
          const x = event.absoluteX - origin.value.x;
          translation.value = { x, y: event.absoluteY - origin.value.y };
          if (dragX) dragX.value = x;
        })
        .onEnd((event, success) => {
          if (success)
            runOnJS(onDrop)(
              event.absoluteX - origin.value.x,
              event.absoluteY - origin.value.y
            );
        })
        .onFinalize(() => {
          if (!active.value) return;
          active.value = false;
          translation.value = { x: 0, y: 0 };
          runOnJS(onFinish)();
        }),
    [index, onStart, dragX, onDrop, onFinish, active, origin, translation]
  );
  const animated = useAnimatedStyle(() => ({
    backgroundColor:
      highlight?.value.index === index
        ? palette.playPanel.accent
        : palette.colors.blackOpacity,
    zIndex: active.value ? 10 : 0,
    elevation: active.value ? 8 : 0,
    transform: [
      {
        translateX: active.value ? translation.value.x + scrollDelta.value : 0
      },
      { translateY: translation.value.y },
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
