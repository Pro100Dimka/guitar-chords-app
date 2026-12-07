import React, { useMemo, useRef, useState } from "react";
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
  const [preview, setPreview] = useState<number | null>(null);
  const initial = useRef(committed);
  const swiped = useRef(false);
  const value = preview ?? committed;
  const clamp = React.useCallback(
    (next: number) => Math.max(min, Math.min(max, next)),
    [min, max]
  );
  const gesture = useMemo(() => {
    const valueAt = (translation: number) => {
      const distance = Math.abs(translation);
      const steps = Math.floor(distance / 5 + Math.max(0, distance - 30) / 3);
      return clamp(initial.current - Math.sign(translation) * steps * step);
    };
    return Gesture.Pan()
      .enabled(!disabled)
      .runOnJS(true)
      .activeOffsetX([-6, 6])
      .failOffsetY([-12, 12])
      .onStart(() => {
        initial.current = committed;
        swiped.current = true;
      })
      .onUpdate(({ translationX }) => setPreview(valueAt(translationX)))
      .onEnd(({ translationX }, success) => {
        if (success && valueAt(translationX) !== initial.current)
          onChange(valueAt(translationX));
      })
      .onFinalize(() => setPreview(null));
  }, [committed, disabled, clamp, onChange, step]);

  return (
    <GestureHandlerRootView style={styles.root}>
      <GestureDetector gesture={gesture}>
        <Pressable
          testID={testID}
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
          onPressIn={() => {
            swiped.current = false;
          }}
          onPress={() => {
            if (!disabled && !swiped.current) onPress?.();
          }}
          style={[styles.control, disabled && styles.disabled]}
        >
          <View pointerEvents="none" style={StyleSheet.absoluteFillObject}>
            <SvgXml
              xml={wheel}
              width="100%"
              height="100%"
              preserveAspectRatio="none"
            />
          </View>
          <View
            pointerEvents="none"
            style={styles.values}
            importantForAccessibility="no-hide-descendants"
            accessibilityElementsHidden
          >
            <Text style={[styles.side, value <= min && styles.limit]}>
              {value > min ? format(clamp(value - step)) : "MIN"}
            </Text>
            <View style={styles.center}>
              <Text style={styles.current}>{format(value)}</Text>
              {!!unit && <Text style={styles.unit}>{unit}</Text>}
            </View>
            <Text style={[styles.side, value >= max && styles.limit]}>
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
    textAlign: "center",
    fontSize: 11,
    color: wheelInk.adjacent,
    fontVariant: ["tabular-nums"]
  },
  limit: { letterSpacing: 0.6, fontSize: 10 },
  center: { flex: 1.3, alignItems: "center" },
  current: {
    fontSize: 19,
    lineHeight: 22,
    fontWeight: "700",
    color: wheelInk.current,
    fontVariant: ["tabular-nums"]
  },
  unit: { fontSize: 8, lineHeight: 9, color: wheelInk.unit }
});
