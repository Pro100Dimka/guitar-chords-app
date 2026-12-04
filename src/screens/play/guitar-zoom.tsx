import { useEffect, useRef, useState } from "react";
import {
  GestureResponderEvent,
  Pressable,
  StyleSheet,
  View
} from "react-native";
import MaterialCommunityIcons from "react-native-vector-icons/MaterialCommunityIcons";
import { useTranslation } from "react-i18next";
import Text from "../../components/styled-text";
import palette from "../../theme/palette";
import { MIN_GUITAR_ZOOM } from "../tuner/guitar-layout";

const inset = 14;

export function GuitarZoom({
  value,
  maximum,
  compact = false,
  vertical = false,
  onChange,
  onCommit,
  onInteractionChange
}: {
  value: number;
  maximum: number;
  compact?: boolean;
  vertical?: boolean;
  onChange: (value: number) => void;
  onCommit: (value: number) => void;
  onInteractionChange: (active: boolean) => void;
}) {
  const { t } = useTranslation();
  const [width, setWidth] = useState(0);
  const dragging = useRef(false);
  const trackOrigin = useRef(0);
  const latest = useRef(value);
  const callbacks = useRef({ onCommit, onInteractionChange });
  callbacks.current = { onCommit, onInteractionChange };
  if (!dragging.current) latest.current = value;
  useEffect(
    () => () => {
      // Release its input lock even if the native responder never sends an end.
      if (!dragging.current) return;
      dragging.current = false;
      callbacks.current.onCommit(latest.current);
      callbacks.current.onInteractionChange(false);
    },
    [vertical, compact]
  );
  const clamp = (next: number) =>
    Math.max(MIN_GUITAR_ZOOM, Math.min(maximum, Math.round(next * 100) / 100));
  const update = (event: GestureResponderEvent) => {
    if (width <= inset * 2) return;
    const position = Math.max(
      0,
      Math.min(
        1,
        ((vertical ? event.nativeEvent.pageY : event.nativeEvent.pageX) -
          trackOrigin.current -
          inset) /
          (width - inset * 2)
      )
    );
    const next = clamp(
      MIN_GUITAR_ZOOM +
        (vertical ? 1 - position : position) * (maximum - MIN_GUITAR_ZOOM)
    );
    if (next === latest.current) return;
    latest.current = next;
    onChange(next);
  };
  const finish = () => {
    if (!dragging.current) return;
    dragging.current = false;
    onCommit(latest.current);
    onInteractionChange(false);
  };
  const percent = Math.round(value * 100);
  const progress =
    maximum > MIN_GUITAR_ZOOM
      ? (value - MIN_GUITAR_ZOOM) / (maximum - MIN_GUITAR_ZOOM)
      : 0;
  const thumb = inset + Math.max(0, width - inset * 2) * progress;
  const step = (direction: number) => {
    const next = clamp(value + direction * 0.05);
    onChange(next);
    onCommit(next);
  };
  const stepButton = (direction: number) => (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={t(direction > 0 ? "GuitarZoomIn" : "GuitarZoomOut")}
      disabled={direction > 0 ? value >= maximum : value <= MIN_GUITAR_ZOOM}
      onPress={() => step(direction)}
      style={[
        styles.step,
        (direction > 0 ? value >= maximum : value <= MIN_GUITAR_ZOOM) &&
          styles.disabled
      ]}
    >
      <MaterialCommunityIcons
        name={direction > 0 ? "plus" : "minus"}
        size={24}
        color={palette.finish.highlight}
      />
    </Pressable>
  );

  return (
    <View
      style={[
        styles.row,
        compact && styles.compact,
        vertical && styles.vertical
      ]}
    >
      {!vertical && (
        <View style={styles.caption}>
          {!compact && (
            <Text numberOfLines={1} style={styles.label}>
              {t("GuitarZoom")}
            </Text>
          )}
          <Text style={styles.value}>{percent}%</Text>
        </View>
      )}
      {vertical && stepButton(1)}
      {!(vertical && compact) && (
        <View
          accessible
          accessibilityRole="adjustable"
          accessibilityLabel={t("GuitarZoom")}
          accessibilityHint={t("GuitarZoomHint")}
          accessibilityValue={{
            min: MIN_GUITAR_ZOOM * 100,
            max: Math.round(maximum * 100),
            now: percent,
            text: `${percent}%`
          }}
          accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
          onAccessibilityAction={({ nativeEvent }) => {
            const direction =
              nativeEvent.actionName === "increment"
                ? 1
                : nativeEvent.actionName === "decrement"
                  ? -1
                  : 0;
            if (!direction) return;
            const next = clamp(value + direction * 0.05);
            onChange(next);
            onCommit(next);
          }}
          onLayout={({ nativeEvent }) =>
            setWidth(
              vertical ? nativeEvent.layout.height : nativeEvent.layout.width
            )
          }
          onStartShouldSetResponder={() => true}
          onMoveShouldSetResponder={() => true}
          onResponderGrant={(event) => {
            // Local touch coordinates may change when a drag leaves the track.
            trackOrigin.current = vertical
              ? event.nativeEvent.pageY - event.nativeEvent.locationY
              : event.nativeEvent.pageX - event.nativeEvent.locationX;
            dragging.current = true;
            onInteractionChange(true);
            update(event);
          }}
          onResponderMove={(event) => {
            if (dragging.current) update(event);
          }}
          onResponderRelease={(event) => {
            if (!dragging.current) return;
            update(event);
            finish();
          }}
          onResponderTerminate={finish}
          onResponderTerminationRequest={() => false}
          style={[styles.slider, vertical && styles.verticalSlider]}
        >
          <View
            pointerEvents="none"
            style={vertical ? styles.verticalTrack : styles.track}
          />
          <View
            pointerEvents="none"
            style={
              vertical
                ? [styles.verticalFill, { height: Math.max(0, thumb - inset) }]
                : [styles.fill, { width: Math.max(0, thumb - inset) }]
            }
          />
          <View
            pointerEvents="none"
            style={[
              styles.thumb,
              vertical ? { bottom: thumb - 12 } : { left: thumb - 12 }
            ]}
          />
        </View>
      )}
      {vertical && stepButton(-1)}
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t("GuitarZoomReset")}
        disabled={value === 1}
        onPress={() => {
          onChange(1);
          onCommit(1);
        }}
        style={[
          styles.reset,
          vertical && styles.verticalReset,
          !vertical && value === 1 && styles.disabled
        ]}
      >
        <MaterialCommunityIcons
          name="restore"
          size={20}
          color={palette.glass.accent}
        />
        <Text style={vertical ? styles.value : styles.resetText}>
          {vertical ? `${percent}%` : "100%"}
        </Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  vertical: {
    flex: 1,
    flexDirection: "column",
    paddingTop: 58,
    paddingBottom: 4,
    paddingHorizontal: 0,
    gap: 0,
    borderWidth: 1,
    borderBottomWidth: 1,
    borderColor: palette.playPanel.edge,
    borderBottomColor: palette.playPanel.edge,
    borderRadius: 24,
    backgroundColor: palette.playPanel.surface,
    shadowColor: palette.gold.glow,
    shadowOpacity: 0.15,
    shadowRadius: 3,
    shadowOffset: { width: 0, height: 0 },
    elevation: 5
  },
  verticalSlider: {
    minWidth: 44,
    width: 44,
    height: undefined,
    minHeight: 44,
    alignItems: "center"
  },
  verticalTrack: {
    position: "absolute",
    width: 4,
    top: inset,
    bottom: inset,
    borderRadius: 2,
    backgroundColor: palette.gold.rimShade
  },
  verticalFill: {
    position: "absolute",
    width: 4,
    bottom: inset,
    borderRadius: 2,
    backgroundColor: palette.playPanel.accent
  },
  verticalReset: { position: "absolute", top: 6, minWidth: 44, minHeight: 48 },
  step: {
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: "center",
    justifyContent: "center"
  },
  row: {
    minHeight: 48,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 12,
    borderBottomWidth: 1,
    borderBottomColor: palette.glass.surfaceEdge
  },
  compact: {
    flex: 1,
    minHeight: 44,
    paddingHorizontal: 0,
    borderBottomWidth: 0
  },
  caption: { maxWidth: 120, flexShrink: 1 },
  label: { color: palette.glass.muted, fontSize: 11 },
  value: {
    color: palette.finish.highlight,
    fontSize: 14,
    fontWeight: "600",
    fontVariant: ["tabular-nums"]
  },
  slider: { flex: 1, minWidth: 88, height: 44, justifyContent: "center" },
  track: {
    position: "absolute",
    left: inset,
    right: inset,
    height: 4,
    borderRadius: 2,
    backgroundColor: palette.glass.edge
  },
  fill: {
    position: "absolute",
    left: inset,
    height: 4,
    borderRadius: 2,
    backgroundColor: palette.glass.accent
  },
  thumb: {
    position: "absolute",
    width: 24,
    height: 24,
    borderRadius: 12,
    backgroundColor: palette.playPanel.accent,
    borderWidth: 2,
    borderColor: palette.gold.ink
  },
  reset: {
    minWidth: 48,
    minHeight: 44,
    alignItems: "center",
    justifyContent: "center"
  },
  resetText: { color: palette.glass.muted, fontSize: 10 },
  disabled: { opacity: 0.4 }
});
