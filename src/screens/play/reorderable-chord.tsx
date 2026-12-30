import React, { useMemo } from "react";
import {
  Platform,
  StyleSheet,
  type LayoutChangeEvent,
  type StyleProp,
  type ViewStyle
} from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  type SharedValue
} from "react-native-reanimated";
import { runOnJS } from "react-native-worklets";
import palette from "../../theme/palette";

// Reanimated compares style fields by reference. Keep untouched cards out
// of the native update when only the highlighted chord changes.
const restingTransform = [{ translateX: 0 }, { translateY: 0 }, { scale: 1 }];
type Position = SharedValue<{ index: number; part: number }>;

// Android retains animated colors on a native tag even after the worklet
// detaches. Give the clock its own layer without remounting the gesture.
function ClockBackdrop({
  position,
  index
}: {
  position: Position;
  index: number;
}) {
  const color = useAnimatedStyle(() => ({
    backgroundColor:
      position.value.index === index ? palette.playPanel.accent : "transparent"
  }));
  return <Animated.View pointerEvents="none" style={[backdrop, color]} />;
}
const backdrop = { ...StyleSheet.absoluteFillObject, borderRadius: 16 };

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
  highlight?: Position;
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
  const layer = Platform.OS === "android";
  const animated = useAnimatedStyle(() => ({
    ...(!layer &&
      highlight && {
        backgroundColor:
          highlight.value.index === index
            ? palette.playPanel.accent
            : palette.colors.blackOpacity
      }),
    zIndex: active.value ? 10 : 0,
    elevation: active.value ? 8 : 0,
    transform: active.value
      ? [
          { translateX: translation.value.x + scrollDelta.value },
          { translateY: translation.value.y },
          { scale: 1.06 }
        ]
      : restingTransform
  }));
  return (
    <GestureDetector gesture={gesture}>
      <Animated.View onLayout={onLayout} style={[style, animated]}>
        {layer && highlight && (
          <ClockBackdrop position={highlight} index={index} />
        )}
        {children}
      </Animated.View>
    </GestureDetector>
  );
}
