import React, { useState } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { useTranslation } from "react-i18next";
import Text from "../../components/styled-text";
import type { TabKey } from "../../components/tablature";
import { tabKeyName, tabKeys } from "../../components/tablature-score";
import palette from "../../theme/palette";

const chordRoots = [
  "C",
  "C#",
  "D",
  "Eb",
  "E",
  "F",
  "F#",
  "G",
  "Ab",
  "A",
  "Bb",
  "B"
];
const chordGroups = ["7", "maj7", "m7", "m7b5", "dim7", "4", "5", "sus4"];
const orderedKeys = [...tabKeys].sort(
  (a, b) => Math.abs(a.fifths) - Math.abs(b.fifths)
);
type ScaleForm = "major" | "natural" | "harmonic" | "melodic";

function LibraryButton({
  label,
  accessibilityLabel,
  selected,
  wide,
  onPress
}: {
  label: string;
  accessibilityLabel?: string;
  selected?: boolean;
  wide?: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={{ selected }}
      onPress={onPress}
      style={({ pressed }) => [
        styles.button,
        wide && styles.wideButton,
        selected && styles.selected,
        pressed && styles.pressed
      ]}
    >
      <Text style={[styles.label, selected && styles.selectedLabel]}>
        {label}
      </Text>
    </Pressable>
  );
}

export function ScoreLibrary({
  keySignature,
  error,
  onKey,
  onChord,
  onScale
}: {
  keySignature?: TabKey;
  error?: string | null;
  onKey: (key?: TabKey) => void;
  onChord: (chord: string) => void;
  onScale: (key: TabKey, form: ScaleForm) => void;
}) {
  const { t } = useTranslation();
  const [section, setSection] = useState<"keys" | "chords">("keys");
  const [quality, setQuality] = useState("7");
  const renderKey = (key: TabKey) => (
    <LibraryButton
      key={`${key.mode}:${key.fifths}`}
      label={`${tabKeyName(key)}${key.mode === "minor" ? "m" : ""}`}
      selected={
        keySignature?.mode === key.mode && keySignature.fifths === key.fifths
      }
      onPress={() => onKey(key)}
    />
  );
  return (
    <>
      {error && (
        <Text accessibilityLiveRegion="polite" style={styles.error}>
          {t(error)}
        </Text>
      )}
      <View style={styles.sections}>
        <LibraryButton
          wide
          label={t("TabKeySignature")}
          selected={section === "keys"}
          onPress={() => setSection("keys")}
        />
        <LibraryButton
          wide
          label={t("TabScoreChords")}
          selected={section === "chords"}
          onPress={() => setSection("chords")}
        />
      </View>
      <View>
        {section === "keys" ? (
          <>
            <View style={styles.options}>
              <LibraryButton
                label={t("TabNoKeySignature")}
                selected={!keySignature}
                onPress={() => onKey(undefined)}
              />
            </View>
            {keySignature && (
              <View style={styles.options}>
                {keySignature.mode === "major" ? (
                  <LibraryButton
                    label={t("TabInsertScale")}
                    onPress={() => onScale(keySignature, "major")}
                  />
                ) : (
                  (["natural", "harmonic", "melodic"] as const).map((form) => (
                    <LibraryButton
                      key={form}
                      label={t(`TabInsertScale_${form}`)}
                      onPress={() => onScale(keySignature, form)}
                    />
                  ))
                )}
              </View>
            )}
            <View style={styles.options}>{orderedKeys.map(renderKey)}</View>
          </>
        ) : (
          <>
            <View style={styles.options}>
              {chordGroups.map((group) => (
                <LibraryButton
                  key={group}
                  label={group}
                  accessibilityLabel={
                    group === "4"
                      ? t("TabFourth")
                      : group === "5"
                        ? t("TabPowerChord")
                        : group
                  }
                  selected={quality === group}
                  onPress={() => setQuality(group)}
                />
              ))}
            </View>
            <View style={styles.options}>
              {chordRoots.map((root) => (
                <LibraryButton
                  key={root}
                  label={`${root}${quality}`}
                  onPress={() => onChord(`${root}${quality}`)}
                />
              ))}
            </View>
          </>
        )}
      </View>
    </>
  );
}

const styles = StyleSheet.create({
  error: { color: palette.error.main, fontSize: 13 },
  sections: { flexDirection: "row", gap: 4 },
  button: {
    minWidth: 44,
    minHeight: 40,
    paddingHorizontal: 10,
    paddingVertical: 6,
    justifyContent: "center",
    alignItems: "center",
    borderRadius: 10,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: palette.playPanel.divider,
    backgroundColor: palette.playPanel.surface
  },
  wideButton: { flex: 1 },
  selected: { backgroundColor: palette.playPanel.accent },
  pressed: { opacity: 0.8 },
  label: {
    color: palette.playPanel.highlight,
    fontSize: 14,
    fontWeight: "600",
    textAlign: "center"
  },
  selectedLabel: { color: palette.gold.ink },
  options: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 6,
    marginVertical: 6
  }
});
