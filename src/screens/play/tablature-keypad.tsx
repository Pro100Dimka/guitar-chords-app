import React from "react";
import {
  Pressable,
  ScrollView,
  StyleSheet,
  useWindowDimensions,
  View
} from "react-native";
import { useTranslation } from "react-i18next";
import MaterialCommunityIcons from "react-native-vector-icons/MaterialCommunityIcons";
import Text from "../../components/styled-text";
import palette from "../../theme/palette";

export const TABLATURE_KEYPAD_WIDTH = 174;
export const TABLATURE_KEYPAD_TAB_WIDTH = 44;
export const TABLATURE_KEYPAD_EXPANDED_WIDTH =
  TABLATURE_KEYPAD_WIDTH + TABLATURE_KEYPAD_TAB_WIDTH;
export type TablatureKeypadKey = number | "delete" | "next";
interface Props {
  expanded: boolean;
  onToggle: () => void;
  caption: string;
  disabled: boolean;
  canDelete: boolean;
  canAdvance: boolean;
  onKey: (key: TablatureKeypadKey) => void;
  recentFrets?: number[];
  recentFretLabel?: (fret: number) => string;
  onRecent?: (fret: number) => void;
  onPaste?: () => void;
}
const keys = [1, 2, 3, 4, 5, 6, 7, 8, 9, "delete", 0, "next"] as const;

/** Overlay keyboard: opening it never narrows or reflows the score. */
export const TablatureKeypad = React.memo(function TablatureKeypad({
  expanded,
  onToggle,
  caption,
  disabled,
  canDelete,
  canAdvance,
  onKey,
  recentFrets = [],
  recentFretLabel,
  onRecent,
  onPaste
}: Props) {
  const { t } = useTranslation();
  const { height } = useWindowDimensions();
  if (!expanded) return null;
  return (
    <View style={[styles.dock, { maxHeight: Math.min(330, height * 0.48) }]}>
      <View style={styles.heading}>
        <Text style={styles.caption}>{caption}</Text>
        {onPaste && (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t("TabPasteNotes")}
            onPress={onPaste}
            style={styles.close}
          >
            <MaterialCommunityIcons
              name="content-paste"
              size={22}
              color={palette.glass.accent}
            />
          </Pressable>
        )}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t("TabHideKeypad")}
          onPress={onToggle}
          style={styles.close}
        >
          <MaterialCommunityIcons
            name="keyboard-close"
            size={23}
            color={palette.glass.accent}
          />
        </Pressable>
      </View>
      <ScrollView
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled"
      >
        {!!recentFrets.length && (
          <View style={styles.recent}>
            <Text style={styles.caption}>{t("TabRecentFrets")}</Text>
            {recentFrets.map((fret) => (
              <Pressable
                key={fret}
                disabled={disabled}
                accessibilityRole="button"
                accessibilityLabel={`${t("TabRecentFrets")}: ${fret}`}
                onPress={() => onRecent?.(fret)}
                style={styles.recentKey}
              >
                <Text style={styles.digit}>
                  {recentFretLabel?.(fret) ?? fret}
                </Text>
              </Pressable>
            ))}
          </View>
        )}
        <View style={styles.grid}>
          {keys.map((key) => {
            const unavailable =
              disabled ||
              (key === "delete" && !canDelete) ||
              (key === "next" && !canAdvance);
            return (
              <Pressable
                key={key}
                accessibilityRole="button"
                accessibilityLabel={
                  typeof key === "number"
                    ? `${t("TabFret")}: ${key}`
                    : t(key === "delete" ? "TabDeleteNote" : "TabNextPosition")
                }
                accessibilityState={{ disabled: unavailable }}
                disabled={unavailable}
                onPress={() => onKey(key)}
                style={({ pressed }) => [
                  styles.key,
                  pressed && styles.pressed,
                  unavailable && styles.disabled
                ]}
              >
                {typeof key === "number" ? (
                  <Text style={styles.digit}>{key}</Text>
                ) : (
                  <MaterialCommunityIcons
                    name={
                      key === "delete" ? "backspace-outline" : "arrow-right"
                    }
                    size={22}
                    color={palette.glass.accent}
                  />
                )}
              </Pressable>
            );
          })}
        </View>
      </ScrollView>
    </View>
  );
});
const styles = StyleSheet.create({
  dock: {
    position: "absolute",
    bottom: 4,
    left: 8,
    right: 8,
    zIndex: 10,
    elevation: 16,
    borderRadius: 18,
    borderWidth: 1,
    borderColor: palette.glass.edge,
    backgroundColor: palette.glass.header,
    overflow: "hidden"
  },
  heading: {
    minHeight: 40,
    flexDirection: "row",
    alignItems: "center",
    paddingLeft: 12,
    justifyContent: "space-between"
  },
  caption: { fontSize: 11, color: palette.glass.muted, flexShrink: 1 },
  close: {
    width: 44,
    height: 40,
    alignItems: "center",
    justifyContent: "center"
  },
  content: { padding: 8, paddingTop: 0, gap: 8 },
  recent: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 6
  },
  recentKey: {
    minWidth: 38,
    minHeight: 36,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 8,
    backgroundColor: palette.glass.cell
  },
  grid: { flexDirection: "row", flexWrap: "wrap", gap: 4 },
  key: {
    width: "31%",
    minHeight: 44,
    flexGrow: 1,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: palette.glass.edge,
    backgroundColor: palette.paper.background,
    alignItems: "center",
    justifyContent: "center"
  },
  pressed: {
    backgroundColor: palette.glass.cell,
    borderColor: palette.glass.accent
  },
  disabled: { opacity: 0.4 },
  digit: {
    fontSize: 20,
    color: palette.glass.ink,
    fontVariant: ["tabular-nums"]
  }
});
