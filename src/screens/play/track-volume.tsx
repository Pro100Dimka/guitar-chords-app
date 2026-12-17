import React, { useRef, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import palette from "../../theme/palette";

export default function TrackVolume({
  label,
  volume,
  onChange
}: {
  label: string;
  volume: number;
  onChange: (value: number) => void;
}) {
  const width = useRef(0);
  const [draft, setDraft] = useState<number>();
  const current = draft ?? volume;
  const at = (x: number) =>
    width.current > 12
      ? Math.max(
          0,
          Math.min(100, Math.round(((x - 6) * 100) / (width.current - 12)))
        )
      : volume;
  const commit = (next: number) => {
    setDraft(undefined);
    if (next !== volume) onChange(next);
  };
  return (
    <View style={styles.row}>
      <View
        accessible
        accessibilityRole="adjustable"
        accessibilityLabel={label}
        accessibilityValue={{
          min: 0,
          max: 100,
          now: current,
          text: current + "%"
        }}
        accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
        onAccessibilityAction={({ nativeEvent: { actionName } }) => {
          if (actionName === "increment") commit(Math.min(100, volume + 5));
          if (actionName === "decrement") commit(Math.max(0, volume - 5));
        }}
        style={styles.touch}
        onLayout={(e) => {
          width.current = e.nativeEvent.layout.width;
        }}
        onStartShouldSetResponder={() => true}
        onResponderGrant={(e) => setDraft(at(e.nativeEvent.locationX))}
        onResponderMove={(e) => setDraft(at(e.nativeEvent.locationX))}
        onResponderRelease={(e) => commit(at(e.nativeEvent.locationX))}
        onResponderTerminationRequest={() => true}
        onResponderTerminate={() => setDraft(undefined)}
      >
        <View pointerEvents="none" style={styles.rail}>
          <View style={[styles.fill, { width: `${current}%` }]} />
          <View style={[styles.thumb, { left: `${current}%` }]} />
        </View>
      </View>
      <Text numberOfLines={1} adjustsFontSizeToFit style={styles.value}>
        {current}%
      </Text>
    </View>
  );
}
const styles = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center", paddingHorizontal: 8 },
  touch: {
    height: 32,
    justifyContent: "center",
    flex: 1,
    paddingHorizontal: 6
  },
  rail: {
    height: 4,
    borderRadius: 2,
    backgroundColor: palette.glass.edge
  },
  fill: { height: 4, borderRadius: 2, backgroundColor: palette.glass.accent },
  thumb: {
    position: "absolute",
    top: -4,
    marginLeft: -6,
    height: 12,
    width: 12,
    borderRadius: 6,
    backgroundColor: palette.glass.accent
  },
  value: {
    width: 46,
    textAlign: "right",
    fontSize: 12,
    fontVariant: ["tabular-nums"],
    color: palette.glass.accent
  }
});
