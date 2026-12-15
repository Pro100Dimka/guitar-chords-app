import React, { useLayoutEffect, useMemo, useRef, useState } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import {
  Gesture,
  GestureDetector,
  GestureHandlerRootView
} from "react-native-gesture-handler";
import { SvgXml } from "react-native-svg";
import Text from "./styled-text";
import wheel from "../../assets/tempo-wheel.json";

const wheelInk = { adjacent: "#ac9059", current: "#ffe5a3", unit: "#f6d78e" };
const wheelBackground = (
  <View pointerEvents="none" style={StyleSheet.absoluteFillObject}>
    <SvgXml xml={wheel} width="100%" height="100%" preserveAspectRatio="none" />
  </View>
);

export function ValueWheel({
  value: committed,
  label,
  min,
  max,
  step = 1,
  unit = "",
  format = String,
  disabled = false,
  testID,
  onChange,
  onPress
}: {
  value: number;
  label: string;
  min: number;
  max: number;
  step?: number;
  unit?: string;
  format?: (value: number) => string;
  disabled?: boolean;
  testID?: string;
  onChange: (value: number) => void;
  onPress?: () => void;
}) {
  const [wheelWidth, setWheelWidth] = useState(0);
  const [preview, setPreview] = useState<number | null>(null);
  const initial = useRef<number | null>(null);
  const swiped = useRef(false);
  const pressOrigin = useRef<{ x: number; y: number } | null>(null);
  const committedGesture = useRef<object | null>(null);
  const current = useRef({ committed, disabled, min, max, step, onChange });
  useLayoutEffect(() => {
    if (disabled || current.current.committed !== committed) {
      initial.current = null;
      setPreview(null);
    }
    current.current = { committed, disabled, min, max, step, onChange };
  }, [committed, disabled, min, max, step, onChange]);
  const clamp = React.useCallback(
    (next: number) => Math.max(min, Math.min(max, next)),
    [min, max]
  );
  const value = preview === null || disabled ? committed : clamp(preview);
  // Fit the lettering to the wheel instead of scaling past its fixed rim.
  const textScale = wheelWidth > 0 ? Math.min(1, wheelWidth / 110) : 1;
  const markMoved = (pageX: number, pageY: number) => {
    const origin = pressOrigin.current;
    if (
      origin &&
      (Math.abs(pageX - origin.x) > 8 || Math.abs(pageY - origin.y) > 8)
    )
      swiped.current = true;
  };
  const { gesture, identity } = useMemo(() => {
    const identity = {};
    let displayed: number | null = null;
    const valueAt = (start: number, translation: number) => {
      const distance = Math.abs(translation);
      const steps = Math.floor(distance / 5 + Math.max(0, distance - 30) / 3);
      const { min, max, step } = current.current;
      const next = start - Math.sign(translation) * steps * step;
      return Math.max(min, Math.min(max, next));
    };
    const pan = Gesture.Pan()
      .enabled(!disabled)
      .runOnJS(true)
      .activeOffsetX([-6, 6])
      .failOffsetY([-12, 12])
      .onStart(() => {
        if (committedGesture.current !== identity) return;
        initial.current = current.current.committed;
        displayed = initial.current;
        swiped.current = true;
      })
      .onUpdate(({ translationX, translationY = 0 }) => {
        const start = initial.current;
        if (
          start === null ||
          committedGesture.current !== identity ||
          current.current.disabled
        )
          return;
        const next =
          Math.abs(translationY) > Math.abs(translationX)
            ? start
            : valueAt(start, translationX);
        if (next === displayed) return;
        displayed = next;
        setPreview(next);
      })
      .onEnd(({ translationX, translationY = 0 }, success) => {
        const start = initial.current;
        if (
          !success ||
          start === null ||
          Math.abs(translationY) > Math.abs(translationX) ||
          committedGesture.current !== identity ||
          current.current.disabled
        )
          return;
        const next = valueAt(start, translationX);
        if (next !== start && next !== current.current.committed)
          current.current.onChange(next);
      })
      .onFinalize(() => {
        if (committedGesture.current !== identity) return;
        initial.current = null;
        displayed = null;
        setPreview(null);
      });
    return { gesture: pan, identity };
  }, [disabled]);
  useLayoutEffect(() => {
    committedGesture.current = identity;
    return () => {
      committedGesture.current = null;
    };
  }, [identity]);

  return (
    <GestureHandlerRootView style={styles.root}>
      <GestureDetector gesture={gesture}>
        <Pressable
          testID={testID}
          onLayout={({ nativeEvent }) =>
            setWheelWidth(nativeEvent.layout.width)
          }
          accessibilityRole="adjustable"
          accessibilityLabel={
            onPress ? `${format(value)} ${unit}, ${label}` : label
          }
          accessibilityValue={{
            min,
            max,
            now: value,
            text: [format(value), unit].filter(Boolean).join(" ")
          }}
          disabled={disabled}
          accessibilityState={{ disabled }}
          accessibilityActions={[
            ...(!disabled && committed < max ? [{ name: "increment" }] : []),
            ...(!disabled && committed > min ? [{ name: "decrement" }] : []),
            ...(onPress ? [{ name: "activate" }] : [])
          ]}
          onAccessibilityAction={({ nativeEvent }) => {
            if (disabled) return;
            if (nativeEvent.actionName === "activate") onPress?.();
            if (nativeEvent.actionName === "increment" && committed < max)
              onChange(clamp(committed + step));
            if (nativeEvent.actionName === "decrement" && committed > min)
              onChange(clamp(committed - step));
          }}
          onPressIn={({ nativeEvent }) => {
            swiped.current = false;
            pressOrigin.current = {
              x: nativeEvent.pageX,
              y: nativeEvent.pageY
            };
          }}
          onTouchMove={({ nativeEvent }) =>
            markMoved(nativeEvent.pageX, nativeEvent.pageY)
          }
          onPress={(event) => {
            if (event)
              markMoved(event.nativeEvent.pageX, event.nativeEvent.pageY);
            pressOrigin.current = null;
            if (!disabled && !swiped.current) onPress?.();
          }}
          style={[styles.control, disabled && styles.disabled]}
        >
          {wheelBackground}
          <View
            pointerEvents="none"
            style={styles.values}
            importantForAccessibility="no-hide-descendants"
            accessibilityElementsHidden
          >
            <Text
              numberOfLines={1}
              adjustsFontSizeToFit
              allowFontScaling={false}
              style={[
                styles.side,
                value <= min && styles.limit,
                { fontSize: (value <= min ? 10 : 11) * textScale }
              ]}
            >
              {value > min ? format(clamp(value - step)) : "MIN"}
            </Text>
            <View style={styles.center}>
              <Text
                numberOfLines={1}
                adjustsFontSizeToFit
                allowFontScaling={false}
                style={[
                  styles.current,
                  { fontSize: 19 * textScale, lineHeight: 22 * textScale }
                ]}
              >
                {format(value)}
              </Text>
              {!!unit && (
                <Text
                  numberOfLines={1}
                  adjustsFontSizeToFit
                  allowFontScaling={false}
                  style={[
                    styles.unit,
                    { fontSize: 8 * textScale, lineHeight: 9 * textScale }
                  ]}
                >
                  {unit}
                </Text>
              )}
            </View>
            <Text
              numberOfLines={1}
              adjustsFontSizeToFit
              allowFontScaling={false}
              style={[
                styles.side,
                value >= max && styles.limit,
                { fontSize: (value >= max ? 10 : 11) * textScale }
              ]}
            >
              {value < max ? format(clamp(value + step)) : "MAX"}
            </Text>
          </View>
        </Pressable>
      </GestureDetector>
    </GestureHandlerRootView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, minWidth: 0, height: 44 },
  control: { height: 44, justifyContent: "center" },
  disabled: { opacity: 0.45 },
  values: { flexDirection: "row", alignItems: "center", paddingHorizontal: 4 },
  side: {
    flex: 1,
    minWidth: 0,
    includeFontPadding: false,
    textAlign: "center",
    color: wheelInk.adjacent,
    fontVariant: ["tabular-nums"]
  },
  limit: { letterSpacing: 0.6 },
  center: { flex: 1.3, minWidth: 0, alignItems: "center" },
  current: {
    width: "100%",
    includeFontPadding: false,
    textAlign: "center",
    fontWeight: "700",
    color: wheelInk.current,
    fontVariant: ["tabular-nums"]
  },
  unit: {
    width: "100%",
    includeFontPadding: false,
    textAlign: "center",
    color: wheelInk.unit
  }
});
