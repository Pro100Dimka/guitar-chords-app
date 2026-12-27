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
type TablatureKeypadKey = number | "delete";
export type TablatureKeypadMode = "frets" | "marks" | "library";
export type TablatureDirection = "left" | "right" | "up" | "down";
type ReleasePreparation = (() => void) | undefined;
interface Props {
  onPrepareFret: (digit: number, recent?: boolean) => ReleasePreparation;
  drumInput?: {
    pads: { label: string; active: boolean }[];
    onHit: (lane: number) => void;
  };
  pitchInput?: {
    stringCount: number;
    octave: number;
    accidental: "flat" | "natural" | "sharp";
    onOctave: (octave: number) => void;
    onAccidental: (accidental: "flat" | "natural" | "sharp") => void;
    onPitch: (pitch: number) => void;
    onPreparePitch: (pitch: number) => ReleasePreparation;
    fingerings: { string: number; fret: number }[];
    selectedString?: number;
    onFingering: (fingering: { string: number; fret: number }) => void;
    error?: string;
  };
  expanded: boolean;
  mode: TablatureKeypadMode;
  onMode: (mode: TablatureKeypadMode) => void;
  onToggle: () => void;
  workspaceHeight: number;
  sideBySide: boolean;
  disabled: boolean;
  canDelete: boolean;
  onKey: (key: TablatureKeypadKey) => void;
  onNavigate: (direction: TablatureDirection) => void;
  navigationDisabled: Record<TablatureDirection, boolean>;
  recentFrets?: number[];
  recentFretLabel?: (fret: number) => string;
  onRecent?: (fret: number) => void;
  onPaste?: () => void;
  rhythm: React.ReactElement[];
  library: React.ReactNode;
  markRows: ReadonlyArray<
    ReadonlyArray<React.ReactElement | TablatureDirection>
  >;
}
const keys = [1, 2, 3, 4, 5, 6, 7, 8, 9, "delete", 0, "next"] as const;
const pitches = [
  ["C", 0],
  ["D", 2],
  ["E", 4],
  ["F", 5],
  ["G", 7],
  ["A", 9],
  ["B", 11]
] as const;
const pitchAccidentals = [
  ["flat", "♭"],
  ["natural", "♮"],
  ["sharp", "♯"]
] as const;
const MARK_KEY_WIDTH = 54;
const MARK_KEY_GAP = 4;
const digitDirections: Partial<Record<number, TablatureDirection>> = {
  2: "up",
  4: "left",
  6: "right",
  8: "down"
};
const directionControls = {
  left: { icon: "chevron-left", label: "TabPreviousPosition" },
  right: { icon: "chevron-right", label: "TabNextPosition" },
  up: { icon: "chevron-up", label: "TabString", suffix: " ↑" },
  down: { icon: "chevron-down", label: "TabString", suffix: " ↓" }
} as const;

/** Overlay keyboard: opening it never narrows or reflows the score. */
export const TablatureKeypad = React.memo(function TablatureKeypad({
  expanded,
  pitchInput,
  drumInput,
  onPrepareFret,
  mode,
  onMode,
  onToggle,
  workspaceHeight,
  sideBySide,
  disabled,
  canDelete,
  onKey,
  onNavigate,
  navigationDisabled,
  recentFrets = [],
  recentFretLabel,
  onRecent,
  onPaste,
  rhythm,
  library,
  markRows
}: Props) {
  const { t } = useTranslation();
  const { height, width } = useWindowDimensions();
  const [octavesOpen, setOctavesOpen] = React.useState(false);
  const hasPitchInput = !!pitchInput;
  React.useEffect(() => {
    if (!expanded || !hasPitchInput || mode !== "frets") setOctavesOpen(false);
  }, [expanded, hasPitchInput, mode]);
  const held = React.useRef<{
    id: string | number;
    release: ReleasePreparation;
  } | null>(null);
  React.useEffect(
    () => () => {
      held.current?.release?.();
      held.current = null;
    },
    [expanded, mode, hasPitchInput]
  );
  const hold = (id: string | number, prepare: () => ReleasePreparation) => ({
    onPressIn: () => {
      held.current = { id, release: prepare() };
    },
    onPressOut: () => {
      if (held.current?.id !== id) return;
      held.current.release?.();
      held.current = null;
    }
  });
  if (!expanded) return null;
  const modes = [
    {
      key: "frets",
      label: pitchInput ? "TabViewNotes" : "TabKeypadFrets",
      icon: pitchInput ? "music-note" : "dialpad"
    },
    { key: "marks", label: "TabKeypadMarks", icon: "music-note-eighth-dotted" },
    {
      key: "library",
      label: "TabScoreLibrary",
      icon: "music-box-multiple-outline"
    }
  ] as const;
  const pitchButton = (
    key: string,
    label: string,
    onPress: () => void,
    selected = false,
    unavailable = disabled,
    accessibilityLabel = label,
    prepare?: () => ReleasePreparation
  ) => (
    <Pressable
      key={key}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ selected, disabled: unavailable }}
      disabled={unavailable}
      onPress={onPress}
      {...(prepare && hold(key, prepare))}
      style={[
        styles.pitchKey,
        selected && styles.pitchSelected,
        unavailable && styles.disabled
      ]}
    >
      <Text style={[styles.digit, selected && styles.pitchSelectedText]}>
        {label}
      </Text>
    </Pressable>
  );
  const preferredHeight =
    mode !== "frets"
      ? Math.min(520, height * 0.68)
      : Math.min(372, height * 0.55);
  const panelHeight = workspaceHeight
    ? Math.min(preferredHeight, workspaceHeight * 0.65)
    : preferredHeight;
  const marksWidth = Math.max(0, (sideBySide ? width * 0.44 : width) - 34);
  // Keep the number pad stationary when the first recent fret appears.
  const modeButtons = modes.length + 1 + (onPaste ? 1 : 0);
  const inlineRecent =
    marksWidth >=
    modeButtons * (styles.close.width + styles.fretTabs.gap) +
      styles.recentKey.minWidth;
  const fretTabs = mode === "frets" && !pitchInput && !drumInput;
  const recent = fretTabs && recentFrets.length > 0 && (
    <ScrollView
      horizontal
      keyboardShouldPersistTaps="handled"
      showsHorizontalScrollIndicator={false}
      style={styles.recentStrip}
      contentContainerStyle={styles.recent}
    >
      {recentFrets.map((fret) => (
        <Pressable
          key={fret}
          disabled={disabled}
          accessibilityRole="button"
          accessibilityLabel={`${t("TabRecentFrets")}: ${fret}`}
          {...hold("recent-" + fret, () => onPrepareFret(fret, true))}
          onPress={() => onRecent?.(fret)}
          style={styles.recentKey}
        >
          <Text style={styles.digit}>{recentFretLabel?.(fret) ?? fret}</Text>
        </Pressable>
      ))}
    </ScrollView>
  );
  const arrowWidth = Math.max(0, (marksWidth - 4 * MARK_KEY_GAP) / 5);
  const marksPerRow = Math.max(
    1,
    Math.floor((marksWidth + MARK_KEY_GAP) / (MARK_KEY_WIDTH + MARK_KEY_GAP))
  );
  const packMarks = (rows: Props["markRows"]) => {
    const cells = rows.flat();
    return Array.from(
      { length: Math.ceil(cells.length / marksPerRow) },
      (_, index) => cells.slice(index * marksPerRow, (index + 1) * marksPerRow)
    );
  };
  const packedMarks = packMarks([
    ...markRows.slice(0, 2),
    ...markRows.slice(5)
  ]);
  const centerRow = Math.floor(packedMarks.length / 2);
  const markWidth = Math.min(MARK_KEY_WIDTH, arrowWidth);
  const rowWidth = Math.max(
    marksPerRow * (MARK_KEY_WIDTH + MARK_KEY_GAP) - MARK_KEY_GAP,
    3 * markWidth + 2 * arrowWidth + 4 * MARK_KEY_GAP
  );
  const denseColumns = mode === "frets" ? rhythm.length : 8;
  const denseMarkWidth = Math.min(
    MARK_KEY_WIDTH,
    (marksWidth - (denseColumns - 1) * MARK_KEY_GAP) / denseColumns
  );
  const [upRow, acrossRow, downRow] = markRows.slice(2, 5);
  const looseMarks = [...markRows.slice(0, 2), ...markRows.slice(5)].flat();
  const outerMarks = looseMarks.slice(7);
  const denseRows = [
    [looseMarks[0], ...upRow, looseMarks[1]],
    [
      acrossRow[0],
      looseMarks[2],
      acrossRow[1],
      acrossRow[2],
      looseMarks[3],
      acrossRow[3],
      acrossRow[4],
      looseMarks[4]
    ],
    [looseMarks[5], ...downRow, looseMarks[6]],
    outerMarks.slice(0, 8),
    ...packMarks([outerMarks.slice(8)])
  ];
  const renderMarkRows = (rows: Props["markRows"], dense = false) => (
    <View style={styles.markGrid}>
      {rows.map((row, rowIndex) => (
        <View
          key={rowIndex}
          style={[
            styles.markRow,
            dense ? styles.denseMarkRow : { width: rowWidth },
            !dense &&
              (row.length === marksPerRow ||
                row.some((cell) => typeof cell === "string")) &&
              styles.fullMarkRow
          ]}
        >
          {row.map((cell, index) => {
            if (typeof cell !== "string") {
              return (
                <View
                  key={index}
                  style={{ width: dense ? denseMarkWidth : markWidth }}
                >
                  {cell}
                </View>
              );
            }
            const direction = cell;
            const control = directionControls[direction];
            const unavailable = disabled || navigationDisabled[direction];
            return (
              <Pressable
                key={direction}
                accessibilityRole="button"
                accessibilityLabel={
                  t(control.label) + ("suffix" in control ? control.suffix : "")
                }
                accessibilityState={{ disabled: unavailable }}
                disabled={unavailable}
                onPress={() => onNavigate(direction)}
                style={({ pressed }) => [
                  styles.arrowKey,
                  { width: dense ? denseMarkWidth : arrowWidth },
                  pressed && styles.arrowPressed,
                  unavailable && styles.disabled
                ]}
              >
                <MaterialCommunityIcons
                  name={control.icon}
                  size={26}
                  color={palette.gold.ink}
                />
              </Pressable>
            );
          })}
        </View>
      ))}
    </View>
  );
  return (
    <View
      style={[
        styles.dock,
        sideBySide
          ? [styles.sideDock, { width: width * 0.44 }]
          : { maxHeight: panelHeight }
      ]}
    >
      <ScrollView
        key={mode}
        contentContainerStyle={styles.content}
        stickyHeaderIndices={
          mode !== "frets" && panelHeight >= 340 ? [0] : undefined
        }
        keyboardShouldPersistTaps="handled"
      >
        <View style={styles.keypadHeader}>
          <View style={[styles.modeTabs, fretTabs && styles.fretTabs]}>
            {inlineRecent && recent}
            {mode === "frets" && onPaste && (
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
            {drumInput && (
              <Text style={styles.drumHeading}>{t("MetronomeDrums")}</Text>
            )}
            {(drumInput ? [] : modes).map(({ key, label, icon }) => {
              const active = mode === key;
              return (
                <Pressable
                  key={key}
                  accessibilityRole="tab"
                  accessibilityLabel={t(label)}
                  accessibilityState={{ selected: active, disabled }}
                  disabled={disabled}
                  onPress={() => onMode(key)}
                  style={[styles.close, active && styles.activeModeTab]}
                >
                  <MaterialCommunityIcons
                    name={icon}
                    size={23}
                    color={active ? palette.gold.ink : palette.glass.accent}
                  />
                </Pressable>
              );
            })}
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
          {mode !== "library" &&
            (denseMarkWidth >= 32
              ? renderMarkRows([rhythm], true)
              : renderMarkRows(packMarks([rhythm])))}
        </View>
        {!inlineRecent && recent}
        {mode === "frets" && drumInput ? (
          <View style={styles.grid}>
            {drumInput.pads.map(({ label, active }, lane) => (
              <Pressable
                key={lane}
                accessibilityRole="button"
                accessibilityLabel={label}
                accessibilityState={{ selected: active, disabled }}
                disabled={disabled}
                onPress={() => drumInput.onHit(lane)}
                style={[
                  styles.key,
                  lane >= 3 && styles.cymbalKey,
                  active && styles.pitchSelected
                ]}
              >
                <Text
                  style={[styles.drumLabel, active && styles.pitchSelectedText]}
                  numberOfLines={2}
                  adjustsFontSizeToFit
                >
                  {label}
                </Text>
              </Pressable>
            ))}
            {(["left", "delete", "right"] as const).map((key) => {
              const unavailable =
                disabled ||
                (key === "delete" ? !canDelete : navigationDisabled[key]);
              return (
                <Pressable
                  key={key}
                  accessibilityRole="button"
                  accessibilityLabel={t(
                    key === "delete"
                      ? "TabDeleteNote"
                      : directionControls[key].label
                  )}
                  disabled={unavailable}
                  onPress={() =>
                    key === "delete" ? onKey("delete") : onNavigate(key)
                  }
                  style={[styles.key, unavailable && styles.disabled]}
                >
                  <MaterialCommunityIcons
                    name={
                      key === "delete"
                        ? "backspace-outline"
                        : directionControls[key].icon
                    }
                    size={22}
                    color={palette.glass.accent}
                  />
                </Pressable>
              );
            })}
          </View>
        ) : mode === "frets" && pitchInput ? (
          <View style={styles.pitchPad}>
            <View style={styles.pitchRow}>
              {pitches.map(([letter, pitch]) =>
                pitchButton(
                  letter,
                  letter,
                  () => pitchInput.onPitch(pitch),
                  false,
                  disabled,
                  letter,
                  () => pitchInput.onPreparePitch(pitch)
                )
              )}
            </View>
            <View style={styles.pitchRow}>
              {pitchAccidentals.map(([key, glyph]) =>
                pitchButton(
                  key,
                  glyph,
                  () => pitchInput.onAccidental(key),
                  pitchInput.accidental === key
                )
              )}
              {pitchButton(
                "octave",
                t("OctaveButton", { value: pitchInput.octave }),
                () => setOctavesOpen(!octavesOpen),
                octavesOpen
              )}
              {pitchButton(
                "delete",
                "⌫",
                () => onKey("delete"),
                false,
                disabled || !canDelete,
                t("TabDeleteNote")
              )}
              {pitchButton(
                "next",
                "→",
                () => onNavigate("right"),
                false,
                disabled || navigationDisabled.right,
                t("TabNextPosition")
              )}
            </View>
            {octavesOpen && (
              <View style={styles.pitchRow}>
                {(pitchInput.stringCount === 4
                  ? [2, 3, 4, 5]
                  : [3, 4, 5, 6, 7]
                ).map((octave) =>
                  pitchButton(
                    String(octave),
                    String(octave),
                    () => {
                      pitchInput.onOctave(octave);
                      setOctavesOpen(false);
                    },
                    pitchInput.octave === octave
                  )
                )}
              </View>
            )}
            {!!pitchInput.fingerings.length && (
              <View style={styles.pitchRow}>
                {pitchInput.fingerings.map((fingering) =>
                  pitchButton(
                    String(fingering.string),
                    `${pitchInput.stringCount - fingering.string} / ${fingering.fret}`,
                    () => pitchInput.onFingering(fingering),
                    pitchInput.selectedString === fingering.string,
                    disabled,
                    `${t("TabString")} ${pitchInput.stringCount - fingering.string}, ${t("TabFret")} ${fingering.fret}`
                  )
                )}
              </View>
            )}
            {!!pitchInput.error && (
              <Text style={styles.caption}>{pitchInput.error}</Text>
            )}
          </View>
        ) : mode === "frets" ? (
          <View style={styles.grid}>
            {keys.map((key) => {
              const direction =
                typeof key === "number" ? digitDirections[key] : undefined;
              const fretHold =
                typeof key === "number"
                  ? hold(key, () => onPrepareFret(key))
                  : undefined;
              const unavailable =
                disabled ||
                (key === "delete" && !canDelete) ||
                (key === "next" && navigationDisabled.right);
              return (
                <Pressable
                  key={key}
                  accessibilityRole="button"
                  accessibilityLabel={
                    typeof key === "number"
                      ? `${t("TabFret")}: ${key}`
                      : t(key === "next" ? "TabNextPosition" : "TabDeleteNote")
                  }
                  accessibilityState={{ disabled: unavailable }}
                  disabled={unavailable}
                  {...fretHold}
                  onLongPress={
                    direction
                      ? () => {
                          fretHold?.onPressOut();
                          if (!navigationDisabled[direction])
                            onNavigate(direction);
                        }
                      : undefined
                  }
                  onPress={() =>
                    key === "next" ? onNavigate("right") : onKey(key)
                  }
                  style={({ pressed }) => [
                    styles.key,
                    pressed && styles.pressed,
                    unavailable && styles.disabled
                  ]}
                >
                  {typeof key === "number" ? (
                    <>
                      <Text style={styles.digit}>{key}</Text>
                      {direction && (
                        <MaterialCommunityIcons
                          name={directionControls[direction].icon}
                          size={15}
                          color={palette.playPanel.highlight}
                          style={styles.digitArrow}
                        />
                      )}
                    </>
                  ) : (
                    <MaterialCommunityIcons
                      name={
                        key === "next" ? "arrow-right" : "backspace-outline"
                      }
                      size={22}
                      color={palette.glass.accent}
                    />
                  )}
                </Pressable>
              );
            })}
          </View>
        ) : mode === "library" ? (
          library
        ) : denseMarkWidth >= 40 ? (
          renderMarkRows(denseRows, true)
        ) : (
          renderMarkRows([
            ...packedMarks.slice(0, centerRow),
            ...markRows.slice(2, 5),
            ...packedMarks.slice(centerRow)
          ])
        )}
      </ScrollView>
    </View>
  );
});
const styles = StyleSheet.create({
  dock: {
    flexShrink: 1,
    marginHorizontal: 8,
    marginBottom: 4,
    borderRadius: 18,
    borderWidth: 1,
    borderColor: palette.glass.edge,
    backgroundColor: palette.playPanel.background,
    overflow: "hidden"
  },
  sideDock: { flexShrink: 0 },
  caption: { fontSize: 11, color: palette.glass.muted, flexShrink: 1 },
  drumHeading: {
    marginRight: "auto",
    alignSelf: "center",
    color: palette.glass.ink,
    fontSize: 13
  },
  close: {
    width: 44,
    height: 44,
    alignItems: "center",
    justifyContent: "center"
  },
  modeTabs: {
    flexDirection: "row",
    justifyContent: "flex-end",
    gap: 10,
    paddingVertical: 2
  },
  activeModeTab: {
    borderRadius: 10,
    backgroundColor: palette.playPanel.accent
  },
  content: { padding: 8, paddingTop: 0, gap: 4 },
  keypadHeader: {
    gap: 4,
    paddingBottom: 4,
    backgroundColor: palette.playPanel.background
  },
  recentStrip: { maxHeight: 44 },
  fretTabs: { gap: 4 },
  recent: {
    alignItems: "center",
    gap: 6
  },
  recentKey: {
    minWidth: 44,
    minHeight: 44,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 8,
    backgroundColor: palette.playPanel.surface
  },
  grid: { flexDirection: "row", flexWrap: "wrap", gap: 4 },
  cymbalKey: { width: "22%" },
  pitchPad: { gap: 4 },
  pitchRow: { flexDirection: "row", gap: 4 },
  pitchKey: {
    flexGrow: 1,
    minHeight: 44,
    paddingHorizontal: 4,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: palette.glass.edge,
    alignItems: "center",
    justifyContent: "center"
  },
  pitchSelected: { backgroundColor: palette.glass.accent },
  pitchSelectedText: { color: palette.playPanel.background },
  key: {
    width: "31%",
    minHeight: 44,
    flexGrow: 1,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: palette.playPanel.divider,
    backgroundColor: palette.playPanel.surface,
    alignItems: "center",
    justifyContent: "center"
  },
  markGrid: { gap: 4 },
  markRow: {
    flexDirection: "row",
    alignSelf: "center",
    gap: MARK_KEY_GAP
  },
  fullMarkRow: { justifyContent: "space-between" },
  denseMarkRow: { justifyContent: "center" },
  arrowKey: {
    minWidth: 0,
    height: 44,
    borderRadius: 10,
    backgroundColor: palette.playPanel.accent,
    alignItems: "center",
    justifyContent: "center"
  },
  arrowPressed: { backgroundColor: palette.playPanel.highlight },
  pressed: {
    backgroundColor: palette.glass.cell,
    borderColor: palette.glass.accent
  },
  disabled: { opacity: 0.4 },
  digitArrow: { position: "absolute", right: 8 },
  drumLabel: {
    color: palette.glass.ink,
    fontSize: 12,
    textAlign: "center",
    paddingHorizontal: 3
  },
  digit: {
    fontSize: 20,
    color: palette.glass.ink,
    fontVariant: ["tabular-nums"]
  }
});
