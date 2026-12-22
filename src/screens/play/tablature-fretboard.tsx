import React, { memo, useMemo, useState } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import MaterialCommunityIcons from "react-native-vector-icons/MaterialCommunityIcons";
import Svg, {
  Circle,
  Defs,
  Line,
  LinearGradient,
  Rect,
  Stop,
  Text as SvgText
} from "react-native-svg";
import { useTranslation } from "react-i18next";
import Text from "../../components/styled-text";
import {
  TAB_TUNING,
  tabEventOffset,
  tabNoteEnd,
  tabNotesByString,
  tabRingingHead,
  type TabNote,
  type Tablature
} from "../../components/tablature";
import palette from "../../theme/palette";
import { noteNames } from "../tuner/tunings";
import { type PositionSource, useTablaturePosition } from "./use-tablature";

const { playPanel } = palette;
const boardLeft = 31;
const boardWidth = 317;
const stringY = (string: number, count: number) =>
  13 + ((count - 1 - string) * 55) / (count - 1);

export const TablatureFretboard = memo(function TablatureFretboard({
  notes: editNotes,
  selectedString,
  tuning = TAB_TUNING,
  playingTab,
  positionSource,
  tick = 0
}: {
  notes: readonly TabNote[];
  selectedString?: number;
  tuning?: readonly number[];
  playingTab?: Tablature;
  positionSource?: PositionSource;
  tick?: number;
}) {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState(true);
  const playback = useMemo(
    () =>
      expanded && playingTab
        ? {
            strings: tabNotesByString(playingTab.notes),
            releases: new WeakMap<TabNote, number>()
          }
        : undefined,
    [expanded, playingTab]
  );
  const strings = playback?.strings;
  const sounding = useTablaturePosition(
    { positionSource: expanded ? positionSource : undefined, tick },
    (position) => {
      if (!playback || !playingTab) return "";
      const { strings, releases } = playback;
      return strings
        .map((entries) => {
          const index = tabEventOffset(entries, position, true) - 1;
          const entry = entries[index];
          if (!entry) return "";
          const note = tabRingingHead(playingTab.notes, entry);
          let end = releases.get(note);
          if (end === undefined) {
            end = tabNoteEnd(playingTab, note);
            releases.set(note, end);
          }
          return position < end ? index : "";
        })
        .join(",");
    }
  );
  const notes = useMemo(
    () =>
      playingTab && strings
        ? sounding
            .split(",")
            .flatMap((index, string) =>
              index === "" ? [] : [strings[string][Number(index)]]
            )
        : playingTab
          ? []
          : editNotes,
    [sounding, editNotes, playingTab, strings]
  );
  const active = playingTab
    ? undefined
    : notes.find((note) => note.string === selectedString);
  const fretted = notes.filter((note) => note.fret > 0);
  const lowest = Math.min(...fretted.map(({ fret }) => fret));
  const highest = Math.max(0, ...fretted.map(({ fret }) => fret));
  const first = highest <= 5 ? 1 : Math.min(lowest, highest - 4);
  const last = Math.max(first + 4, highest);
  const step = boardWidth / (last - first + 1);
  const fretboardGrid = useMemo(() => {
    const frets = Array.from({ length: last - first + 1 }, (_, i) => first + i);
    return (
      <>
        <Defs>
          <LinearGradient id="tabNeck" x1="0%" y1="0%" x2="0%" y2="100%">
            <Stop offset="0" stopColor="#5b3c2b" />
            <Stop offset="0.65" stopColor="#352218" />
            <Stop offset="1" stopColor="#4b3223" />
          </LinearGradient>
        </Defs>
        <Rect
          x={boardLeft - 9}
          y={4}
          width={boardWidth + 9}
          height={72}
          rx={3}
          fill="url(#tabNeck)"
        />
        {[9, 20, 31, 42, 53, 64, 73].map((y) => (
          <Line
            key={y}
            x1={boardLeft - 8}
            x2={348}
            y1={y}
            y2={y}
            stroke="#916545"
            opacity={0.25}
          />
        ))}
        <Line
          x1={boardLeft}
          x2={boardLeft}
          y1={4}
          y2={76}
          stroke="#e6d3ae"
          strokeWidth={first === 1 ? 2.5 : 0.8}
        />
        {frets.map((fret, index) => {
          const x = boardLeft + step * (index + 0.5);
          const right = x + step / 2;
          return (
            <React.Fragment key={fret}>
              <Line x1={right} x2={right} y1={4} y2={76} stroke="#aeaa93" />
              {[3, 5, 7, 9, 12, 15, 17, 19, 21, 24].includes(fret) && (
                <Circle cx={x} cy={40.5} r={1.9} fill="#c5b793" />
              )}
              <SvgText
                x={x}
                y={88}
                fill={playPanel.highlight}
                fontSize={9}
                textAnchor="middle"
              >
                {fret}
              </SvgText>
            </React.Fragment>
          );
        })}
        {tuning.map((pitch, string) => {
          const y = stringY(string, tuning.length);
          return (
            <React.Fragment key={string}>
              <SvgText
                x={11}
                y={y + 3}
                fill={playPanel.highlight}
                fontSize={9}
                textAnchor="middle"
              >
                {noteNames[pitch % 12]}
              </SvgText>
              <Line
                x1={boardLeft - 9}
                x2={348}
                y1={y}
                y2={y}
                stroke="#d5c7a5"
                strokeWidth={0.5 + (5 - string) * 0.17}
              />
            </React.Fragment>
          );
        })}
      </>
    );
  }, [first, last, step, tuning]);
  const description = active
    ? `${t("TabString")} ${tuning.length - active.string} · ${t("TabFret")} ${active.fret}`
    : undefined;

  if (!notes.length && !playingTab?.notes.length) return null;

  return (
    <View style={styles.panel}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t("Fingering")}
        accessibilityState={{ expanded }}
        onPress={() => setExpanded((value) => !value)}
        style={styles.header}
      >
        <Text style={styles.title}>{t("Fingering")}</Text>
        {description && (
          <Text style={styles.description} numberOfLines={1}>
            {description}
          </Text>
        )}
        <MaterialCommunityIcons
          name={expanded ? "chevron-up" : "chevron-down"}
          size={21}
          style={styles.chevron}
          color={playPanel.highlight}
        />
      </Pressable>
      {expanded && (
        <View
          accessible
          accessibilityLabel={notes
            .map(
              ({ string, fret }) =>
                `${t("TabString")} ${tuning.length - string}, ${t("TabFret")} ${fret}`
            )
            .join("; ")}
        >
          <Svg width="100%" height={91} viewBox="0 0 352 91">
            {fretboardGrid}
            {notes.map(({ string, fret }) => {
              const x =
                fret === 0
                  ? boardLeft - 6
                  : boardLeft + (fret - first + 0.5) * step;
              const y = stringY(string, tuning.length);
              const focused = string === selectedString;
              const radius = fret === 0 ? 5.2 : Math.min(7, step * 0.44);
              return (
                <React.Fragment key={string}>
                  {focused && (
                    <Circle
                      cx={x}
                      cy={y}
                      r={radius + 2}
                      fill="#20170f"
                      stroke={playPanel.highlight}
                    />
                  )}
                  <Circle
                    cx={x}
                    cy={y}
                    r={radius}
                    fill={
                      fret === 0 ? "#211910" : focused ? "#ee927c" : "#edcc80"
                    }
                    stroke={playPanel.highlight}
                    strokeWidth={fret === 0 ? 1 : 0}
                  />
                  <SvgText
                    x={x}
                    y={y + 2.7}
                    textAnchor="middle"
                    fontSize={Math.min(8, radius + 1)}
                    fontWeight="bold"
                    fill={fret === 0 ? playPanel.highlight : "#211910"}
                  >
                    {fret}
                  </SvgText>
                </React.Fragment>
              );
            })}
          </Svg>
        </View>
      )}
    </View>
  );
});

const styles = StyleSheet.create({
  panel: {
    marginHorizontal: 8,
    marginBottom: 4,
    paddingHorizontal: 8,
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: playPanel.divider,
    backgroundColor: playPanel.background
  },
  header: {
    minHeight: 36,
    flexDirection: "row",
    alignItems: "center",
    gap: 8
  },
  chevron: { marginLeft: "auto" },
  title: { color: playPanel.highlight, fontSize: 13, fontWeight: "bold" },
  description: { flex: 1, color: playPanel.highlight, fontSize: 11 }
});
