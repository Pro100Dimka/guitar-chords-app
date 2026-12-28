import { playbackSpacing } from "./staff-spacing";
import {
  barAt,
  barStart,
  barOffset,
  scoreBars as measureCount,
  beatAt
} from "../../components/score-grid";
import {
  defaultTrackVolumes,
  replaceTablatureTrack,
  tablatureHasEvents,
  tablatureTrack
} from "../../components/tablature-tracks";
import {
  drumLane,
  drumPosition,
  TAB_DRUMS
} from "../../components/tablature-drums";
import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState
} from "react";
import {
  ActivityIndicator,
  Animated,
  VirtualizedList,
  type GestureResponderEvent,
  type ViewToken,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  useWindowDimensions,
  View
} from "react-native";
import {
  SafeAreaProvider,
  SafeAreaView,
  useSafeAreaInsets
} from "react-native-safe-area-context";
import MaterialCommunityIcons from "react-native-vector-icons/MaterialCommunityIcons";
import Svg, {
  Circle,
  Ellipse,
  G,
  Path,
  Rect,
  Text as SvgText
} from "react-native-svg";
import { useTranslation } from "react-i18next";
import {
  Gesture,
  GestureDetector,
  GestureHandlerRootView
} from "react-native-gesture-handler";
import { ValueWheel } from "../../components/value-wheel";
import { useListJump } from "../../components/use-list-jump";
import Text from "../../components/styled-text";
import {
  normalizeTablature,
  TAB_MAX_BARS,
  TAB_DYNAMICS,
  emptyTablature,
  TAB_METERS,
  BASS_TUNING,
  TAB_TUNING,
  continuesTie,
  tabEventOffset,
  sortedEmptyPositions,
  tabBeatTicks,
  tabDynamicMark,
  tabNoteDuration,
  tabNotesByString,
  tabNoteSymbols,
  roundTabTick,
  tabTickEnd,
  TabTechnique,
  TabNote,
  TabRest,
  TabAccidental,
  Tablature,
  tablatureLength
} from "../../components/tablature";
import {
  indexStaffRows,
  sameStaffRowInputs,
  staffNotes,
  staffRests,
  staffScore,
  type StaffRow
} from "./tablature-rows";
import type { TabKey } from "../../components/tablature";
import {
  accidentalAlter,
  accidentalSign,
  keyAccidental,
  scorePitch,
  sliceScoreVoice,
  writtenScoreGroup,
  type ScoreGroup
} from "../../components/tablature-score";
import { saveTablatureScore } from "../../components/tablature-score-file";
import { ScoreLibrary } from "./score-library";
import TrackVolume from "./track-volume";
import palette from "../../theme/palette";
import { noteNames } from "../tuner/tunings";
import notationSymbols from "../../../assets/notation-symbols.json";
import { Action, Sheet } from "../song/tools";
import { TablatureKeypad, type TablatureKeypadMode } from "./tablature-keypad";
import { TablatureFretboard } from "./tablature-fretboard";
import { useTablaturePreview } from "./use-tablature-preview";
import { type PositionSource, useTablaturePosition } from "./use-tablature";
import type { useTablature } from "./use-tablature";
import {
  changeTabMeter,
  meterEditTick,
  copyTabBar,
  copyTabBars,
  deleteTabBar,
  pasteTabBar,
  copyTabSelection,
  deleteTabSelection,
  dottedNoteEnd,
  reservedDottedEnd,
  tabBarCoverage,
  durationLabel,
  durationParts,
  durationTicks,
  insertTabBar,
  pasteTabSelection,
  putTabNote,
  pitchFingerings,
  putTabRest,
  putScoreEvents,
  scoreChordFrets,
  TabBarClipboard,
  TabEditResult,
  type FinishTabEdit
} from "./tablature-editor";

function EditorSafeArea({ children }: { children: React.ReactNode }) {
  return (
    <SafeAreaProvider style={styles.editorScreen}>
      <GestureHandlerRootView style={styles.editorScreen}>
        <SafeAreaView style={styles.editorScreen}>{children}</SafeAreaView>
      </GestureHandlerRootView>
    </SafeAreaProvider>
  );
}

type Transport = Omit<
  ReturnType<typeof useTablature>,
  "commitEditorTab" | "toggleTrackMix" | "loadEditorTab"
> & {
  toggleTrackMix?: ReturnType<typeof useTablature>["toggleTrackMix"];
  commitEditorTab?: FinishTabEdit;
};
type Selection = Pick<TabNote, "string" | "tick">;
const lineTechniques: TabTechnique[] = ["palmMute", "letRing"];
const stringNames = ["E", "A", "D", "G", "B", "e"];
const bassOrder = [3, 2, 1, 0];
const bassClef =
  "M1 12 C1 -1 17 -1 17 10 Q17 21 1 26 Q13 19 13 10 C13 1 3 2 3 9 A3 3 0 1 1 1 12 M19 7 a1.5 1.5 0 1 0 3 0 a1.5 1.5 0 1 0 -3 0 M19 13 a1.5 1.5 0 1 0 3 0 a1.5 1.5 0 1 0 -3 0";
const instrumentLabel = (instrument?: Tablature["instrument"] | "guitar") =>
  instrument === "bass"
    ? "TabBass"
    : instrument === "drums"
      ? "MetronomeDrums"
      : "guitar";
const instrumentIcon = (instrument?: Tablature["instrument"] | "guitar") =>
  instrument === "bass"
    ? "guitar-electric"
    : instrument === "drums"
      ? "music-circle-outline"
      : "guitar-acoustic";
const guitarOrder = [5, 4, 3, 2, 1, 0];
const meterChoices = TAB_METERS;
const editorPaperInset = 8;
const editorInitialRows = 4;
const editorViewability = { viewAreaCoveragePercentThreshold: 25 };
const scoreModes = [
  { key: "combined", label: "TabViewCombined", icon: "view-agenda-outline" },
  { key: "tabs", label: "TabViewTabs", icon: "format-list-numbered" },
  { key: "notes", label: "TabViewNotes", icon: "music-clef-treble" }
] as const;
const musicGlyphs: Record<string, string> = notationSymbols.glyphs;
function MusicGlyph({
  name,
  selected = false,
  size = 22,
  tint
}: {
  name: string;
  selected?: boolean;
  size?: number;
  tint?: string;
}) {
  const color = tint ?? (selected ? palette.gold.ink : palette.notation.text);
  const tuplet = ["triplet", "quintuplet"].includes(name);
  const dynamic = ["ppp", "pp", "p", "mp", "mf", "f", "ff", "fff"].includes(
    name
  );
  const letters: Record<string, string> = {
    hammerOn: "H",
    pullOff: "P",
    palmMute: "P.M.",
    letRing: "let ring",
    tapping: "tap",
    slap: "slap",
    pop: "pop",
    rasgueado: "rasg."
  };
  const glyph =
    musicGlyphs[
      name === "doubleDotted" ? "dot" : name === "dotted" ? "dot" : name
    ];
  if (["duplet", "triplet"].includes(name)) {
    const count = name === "duplet" ? 2 : 3;
    const positions = count === 2 ? [7, 19] : [5, 12, 19];
    return (
      <Svg
        width={size + 5}
        height={size}
        viewBox="0 0 26 25"
        accessible={false}
      >
        <Path
          d="M2 8V4H8M18 4H24V8"
          fill="none"
          stroke={color}
          strokeWidth={1.1}
        />
        <SvgText
          x={13}
          y={8}
          textAnchor="middle"
          fill={color}
          fontSize={11}
          fontWeight="600"
        >
          {count}
        </SvgText>
        <Path
          d={`M${positions[0] + 2} 12H${positions.at(-1)! + 2}`}
          stroke={color}
          strokeWidth={2}
        />
        {positions.map((x) => (
          <G key={x}>
            <Path d={`M${x + 2} 12V22`} stroke={color} strokeWidth={1} />
            <Ellipse
              cx={x}
              cy={22}
              rx={2.5}
              ry={1.6}
              fill={color}
              transform={`rotate(-15 ${x} 22)`}
            />
          </G>
        ))}
      </Svg>
    );
  }
  if (["slide", "bend"].includes(name))
    return (
      <Svg width={size} height={size} viewBox="0 0 24 24" accessible={false}>
        <Path
          d={
            name === "slide"
              ? "M4 20L20 4M13 4H20V11"
              : "M4 21Q8 4 20 4M14 2L20 4L17 10"
          }
          fill="none"
          stroke={color}
          strokeWidth={1.7}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </Svg>
    );
  if (name === "dotted")
    return (
      <Svg width={size} height={size} viewBox="0 0 24 24" accessible={false}>
        <Path
          d={musicGlyphs.duration4}
          fill={color}
          transform="translate(-3 0)"
        />
        <Ellipse cx={20} cy={18} rx={1.5} ry={1.5} fill={color} />
      </Svg>
    );
  return (
    <Svg
      width={dynamic ? 30 : size}
      height={size}
      viewBox={dynamic ? "0 0 36 24" : "0 0 24 24"}
      accessible={false}
    >
      {letters[name] ? (
        <>
          <SvgText
            x={12}
            y={14}
            textAnchor="middle"
            fill={color}
            fontFamily="serif"
            fontStyle="italic"
            fontSize={letters[name].length > 3 ? 8 : 14}
          >
            {letters[name]}
          </SvgText>
          {["hammerOn", "pullOff"].includes(name) && (
            <Path
              d="M2 22Q12 12 22 22"
              fill="none"
              stroke={color}
              strokeWidth={1.3}
            />
          )}
        </>
      ) : name === "tie" ? (
        <Path d="M2 17Q12 3 22 17Q12 9 2 17Z" fill={color} />
      ) : (
        <Path
          d={glyph}
          fill={color}
          transform={
            tuplet
              ? "translate(5 0) scale(.6)"
              : name === "doubleDotted"
                ? "translate(-4 0)"
                : undefined
          }
        />
      )}
      {name === "doubleDotted" && (
        <Path d={musicGlyphs.dot} fill={color} transform="translate(4 0)" />
      )}
      {tuplet && (
        <Path
          d="M2 18V14H8M16 14H22V18"
          fill="none"
          stroke={color}
          strokeWidth={1.4}
        />
      )}
    </Svg>
  );
}
const sameNote = (a: Selection | null, b: Selection) =>
  a?.string === b.string && a.tick === b.tick;

const isScorePositionSelected = (
  tick: number,
  selectedTick: number | null | undefined,
  range: { start: number; end: number } | null
) =>
  tick === selectedTick || (!!range && tick >= range.start && tick < range.end);

type NoteSettings = Omit<TabNote, "string" | "fret" | "tick" | "duration">;

type RhythmEvent = {
  tick: number;
  duration: number;
  voice: number;
  tuplet?: TabNote["tuplet"];
  continued: boolean;
  hasAttack?: boolean;
  string: number;
  pitches?: TabNote[];
};

type StaffRest = TabRest & { measure?: boolean };

const writtenPitch = (
  note: TabNote,
  tuning: readonly number[] = TAB_TUNING,
  key?: TabKey
) => {
  const pitch = scorePitch(
    tuning[note.string] + note.fret + 12,
    key,
    note.accidental
  );
  return {
    ...pitch,
    step: (pitch.octave + 1) * 7 + pitch.letter + (tuning.length === 4 ? 12 : 0)
  };
};

export function tablatureSystemLayout(
  tab: Tablature,
  bar: number,
  bars: number,
  scale: number
) {
  return staffLayout(staffScore(tab), bar, bars, scale);
}

function staffDimensions(tab: Tablature, notes: TabNote[], scale: number) {
  let low = 37,
    high = 37;
  for (const note of notes) {
    const step = writtenPitch(note, tab.tuning, tab.keySignature).step;
    low = Math.min(low, step);
    high = Math.max(high, step);
  }
  const top = Math.max(18, (high - 45) * 3 + 26);
  // Allow a downward stem (21) and the beam margin (2) below a bass
  // when upper notes in the same system can pull the stem down.
  const below = high > 41 ? 23 : 10;
  const notationHeight = top + 24 + Math.max(12, (37 - low) * 3 + below);
  const effects = lineTechniques.filter((technique) =>
    notes.some((note) => note.techniques?.includes(technique))
  ).length;
  return {
    top: top * scale,
    notationHeight: notationHeight * scale,
    height: (16 + notationHeight + 84) * scale + effects * 16 + 8
  };
}

export function tablatureSystemHeight(
  tab: Tablature,
  bar: number,
  bars: number,
  scale: number
) {
  const notes = staffNotes(
    tab.notes,
    barStart(tab, bar),
    barStart(tab, bar + bars)
  );
  return staffDimensions(tab, notes, scale).height;
}

const staffWidth = (columns: number, scale: number) =>
  Math.max(160 * scale, 24 + columns * 18 * scale);

function addBeatColumns(
  columns: Set<number>,
  tab: Tablature,
  start: number,
  end: number
) {
  const beat = beatAt(tab, start);
  for (let at = start; at < end; at += beat) columns.add(at);
}

// A carried note shares the first beat's column. For width alone we only
// need the ordered starts, so visit each note and rest once across all bars.
export function widestMeasure(tab: Tablature, bars: number, scale: number) {
  const { notes, rests = [] } = staffScore(tab);
  const columns = new Set<number>();
  let note = 0,
    rest = 0,
    widest = 0;
  for (let bar = 0; bar < bars; bar++) {
    const end = barStart(tab, bar + 1);
    columns.clear();
    addBeatColumns(columns, tab, barStart(tab, bar), end);
    while (note < notes.length && notes[note].tick < end)
      columns.add(notes[note++].tick);
    while (rest < rests.length && rests[rest].tick < end)
      columns.add(rests[rest++].tick);
    widest = Math.max(widest, columns.size);
  }
  return staffWidth(widest, scale);
}

function staffLayout(tab: Tablature, bar: number, bars: number, scale: number) {
  const start = barStart(tab, bar),
    end = barStart(tab, bar + bars);
  const notes = staffNotes(tab.notes, start, end);
  // A shared accent belongs to the attack, never to its carried frets.
  const accents = new Map<number, string>();
  for (const note of notes) {
    if (note.tick < start) continue;
    if (note.accent === "strong") accents.set(note.tick, "∧");
    else if (note.accent === "accent" && !accents.has(note.tick))
      accents.set(note.tick, ">");
  }
  const columns = new Set<number>();
  for (let i = bar; i < bar + bars; i++) {
    addBeatColumns(columns, tab, barStart(tab, i), barStart(tab, i + 1));
  }
  notes.forEach((note) => columns.add(Math.max(start, note.tick)));
  staffRests(tab.rests, start, end)?.forEach((rest) => {
    if (rest.tick >= start) columns.add(rest.tick);
  });
  return {
    minimumWidth: staffWidth(columns.size, scale),
    accents,
    ...staffDimensions(tab, notes, scale)
  };
}
type NoteHead = { note: TabNote; x: number; y: number };

function notationPitchOffsets(steps: number[], up: boolean, scale: number) {
  const offsets = new Map<number, number>();
  let previous: number | undefined;
  let displaced = false;
  for (const step of [...new Set(steps)].sort((a, b) => (up ? a - b : b - a))) {
    displaced =
      previous !== undefined && Math.abs(step - previous) === 1 && !displaced;
    offsets.set(step, displaced ? (up ? 8 : -8) * scale : 0);
    previous = step;
  }
  return offsets;
}

function notationDotRows(
  offsets: Map<number, number>,
  top: number,
  scale: number
) {
  // Reserve spaces first. A line note prefers the space above it.
  const spaces = new Set([...offsets.keys()].filter((step) => step % 2 === 0));
  for (const step of offsets.keys()) {
    if (step % 2 === 0) continue;
    let distance = 1;
    while (spaces.has(step + distance) && spaces.has(step - distance))
      distance += 2;
    spaces.add(spaces.has(step + distance) ? step - distance : step + distance);
  }
  return [...spaces].map((step) => top + (45 - step) * 3 * scale);
}

// Bravura glyph bounds in staff spaces (width, height, center from top line).
// Our SVG paths are centered in 24 units with a 20-unit longest side.
const restMetrics = {
  1: [1.128, 0.576, 1.252],
  2: [1.128, 0.576, 1.72],
  4: [1.076, 2.992, 2.004],
  8: [0.988, 1.7, 2.154],
  16: [1.28, 2.716, 2.642],
  32: [1.452, 3.704, 2.148],
  64: [1.692, 4.732, 2.646],
  128: [1.94, 5.756, 2.122]
} as const;

function augmentationDots(parts: ReturnType<typeof durationParts>) {
  return parts?.modifier === "doubleDotted"
    ? 2
    : parts?.modifier === "dotted"
      ? 1
      : 0;
}

const dotRadius = 1.3;
const dotOffset = (index: number) => 8 + index * 4;

const durationRailLayout = { top: 0, notationHeight: 32 };

function tiedFromPrevious(tab: Tablature, note: TabNote) {
  const line = tabNotesByString(tab.notes)[note.string];
  const previous = line[tabEventOffset(line, note.tick) - 1];
  return !!previous && continuesTie(previous, note);
}

// The first head and the following attack stay on the playback timeline.
// Only continuations between them can borrow space from a longer duration.
function fitTiedHeads(
  line: { x: number; offsets: Map<number, number>; headWidth: number }[],
  first: number,
  end: number,
  limit: number,
  scale: number,
  distribute: boolean
) {
  const count = end - first;
  const span = limit - line[first].x;
  // Seconds can displace the same pitch to opposite sides of two stems.
  const gaps: number[] = [];
  let required = 0;
  for (let i = first; i < end; i++) {
    const next = line[i + 1];
    let gap = 0;
    if (next && next.x <= limit) {
      for (const [step, offset] of line[i].offsets) {
        // Only a tied continuation can move away from an adjacent pitch.
        const reach = count > 1 ? 1 : 0;
        for (let pitch = step - reach; pitch <= step + reach; pitch++) {
          const other = next.offsets.get(pitch);
          if (other !== undefined)
            gap = Math.max(gap, 11 * scale + offset - other);
        }
      }
    }
    if (!gap) gap = 6 * scale;
    required += gap;
    gaps.push(gap);
  }
  const ratio = Math.min(1, span / required);
  let edge = line[first].x;
  for (let i = 1; i < count; i++) {
    const gap = gaps[i - 1];
    required -= gap;
    const item = line[first + i];
    const target = distribute ? line[first].x + (span * i) / count : item.x;
    item.x = Math.min(
      limit - required * ratio,
      Math.max(target, edge + gap * ratio)
    );
    edge = item.x;
  }
  if (ratio < 1) {
    // Two real attacks cannot move. Keep at least the vertical diameter
    // and allow for the outline on each side of the head.
    for (let i = first; i < end; i++) {
      const next = line[i + 1];
      if (!next || next.x > limit) break;
      const gap = gaps[i - first];
      if (gap < 11 * scale) continue;
      const width = Math.max(
        6 * scale,
        next.x - line[i].x - (gap - 11 * scale) - 1.8 * scale
      );
      line[i].headWidth = Math.min(line[i].headWidth, width);
      next.headWidth = Math.min(next.headWidth, width);
    }
  }
}

const RhythmNotation = React.memo(function RhythmNotation({
  events,
  measureEdge,
  incomingTies = 0,
  columns,
  spacing,
  cellWidth,
  beatTicks,
  start,
  end,
  scale,
  rowHeight,
  notation,
  barTicks,
  eighthGroupTicks = beatTicks,
  tuning,
  keySignature,
  rests = [],
  selectedTick = null,
  selectedNote = null,
  selectedRange = null,
  noteHeads,
  rhythmOnly = false
}: {
  events: RhythmEvent[];
  measureEdge: (tick: number) => number;
  incomingTies?: number;
  noteHeads?: React.RefObject<NoteHead[]>;
  rhythmOnly?: boolean;
  columns: number[];
  spacing?: ReturnType<typeof playbackSpacing>;
  cellWidth: number;
  beatTicks: number;
  start: number;
  end: number;
  scale: number;
  rowHeight: number;
  notation?: {
    top: number;
    notationHeight: number;
    accents?: Map<number, string>;
  };
  barTicks?: number;
  eighthGroupTicks?: number;
  tuning?: readonly number[];
  keySignature?: TabKey;
  rests?: StaffRest[];
  selectedTick?: number | null;
  selectedNote?: Selection | null;
  selectedRange?: { start: number; end: number } | null;
}) {
  const staffHeight = notation
    ? notation.notationHeight - 32 * scale
    : rowHeight * (tuning?.length ?? 6);
  const accidentals = new Map<string, number>();
  const dynamicsByVoice = new Map<number, string>();
  const items = events.map((event) => {
    const parts = durationParts(event.duration);
    const denominator = event.tuplet?.denominator ?? parts?.denominator;
    const pitches =
      event.pitches?.map((note) => {
        if (rhythmOnly)
          return {
            step: 37,
            accidental: "",
            dead: note.accent === "dead",
            y: 24 * scale,
            note
          };
        const pitch = writtenPitch(note, tuning, keySignature);
        const key = `${Math.floor(event.tick / (barTicks ?? beatTicks))}:${pitch.step}`;
        const accidental =
          (accidentals.get(key) ??
            keyAccidental(pitch.letter, keySignature)) !== pitch.alter ||
          (note.accidental && accidentalAlter[note.accidental] === pitch.alter)
            ? accidentalSign[pitch.alter]
            : "";
        accidentals.set(key, pitch.alter);
        return {
          ...pitch,
          note,
          accidental,
          dead: note.accent === "dead",
          y: (notation?.top ?? 0) + 24 * scale - (pitch.step - 37) * 3 * scale
        };
      }) ?? [];
    const x =
      (spacing?.center(event.tick) ??
        (columns.indexOf(event.tick) + 0.5) * cellWidth) +
      (event.voice - 1) * 2 * scale;
    const ys = pitches.map((pitch) => pitch.y);
    const up =
      event.voice === 1 &&
      (!notation || !ys.length || Math.max(...ys) >= notation.top + 12 * scale);
    const stemX = notation ? x + (up ? 4 : -4) * scale : x - 10 * scale;
    const valueY = notation
      ? up
        ? Math.max(...ys)
        : Math.min(...ys)
      : ((tuning?.length ?? 6) - 1 - event.string + 0.5) * rowHeight +
        6 * scale;
    const stemY = notation
      ? up
        ? Math.min(...ys) - 21 * scale
        : Math.max(...ys) + 21 * scale
      : staffHeight + 28 * scale;
    return {
      ...event,
      pitches,
      offsets: new Map<number, number>(),
      headWidth: 9 * scale,
      up,
      stemX,
      valueY,
      stemY,
      parts,
      denominator,
      x,
      flags: denominator ? Math.max(0, Math.log2(denominator) - 2) : 0
    };
  });
  const beams: {
    from: (typeof items)[number];
    to: (typeof items)[number];
    x1: number;
    x2: number;
    level: number;
    y1: number;
    y2: number;
  }[] = [];
  const beamLevels = (
    left: (typeof items)[number],
    right: (typeof items)[number]
  ) => {
    const mutedStroke = [...left.pitches, ...right.pitches].some(
      ({ dead }) => dead
    );
    const groupTicks =
      notation && !mutedStroke && Math.max(left.flags, right.flags) === 1
        ? eighthGroupTicks
        : beatTicks;
    const levels = Math.min(left.flags, right.flags);
    if (
      (left.continued && left.tick === start) ||
      !levels ||
      Math.floor((left.tick - start) / groupTicks) !==
        Math.floor((right.tick - start) / groupTicks)
    )
      return 0;
    const release = tabTickEnd(left.tick, left.duration);
    if (Math.abs(release - right.tick) <= 1 / 960) return levels;
    // Keep the primary beam over a written rest within a pulse. Secondary
    // beams break at the silence so the subdivisions stay legible.
    if (
      !notation ||
      release >= right.tick ||
      Math.floor((left.tick - start) / beatTicks) !==
        Math.floor((right.tick - start) / beatTicks)
    )
      return 0;
    const rest = rests[tabEventOffset(rests, release)];
    return rest?.tick === release &&
      tabTickEnd(rest.tick, rest.duration) === right.tick
      ? 1
      : 0;
  };
  const voices = new Set(items.map((item) => item.voice));
  const attacks = new Set(
    items.filter((item) => item.hasAttack).map((item) => item.tick)
  );
  for (const voice of voices) {
    const line = items.filter((item) => item.voice === voice);
    if (notation) {
      let group: typeof items = [];
      const align = () => {
        if (!group.length) return;
        const ys = group.flatMap((item) =>
          item.pitches.map((pitch) => pitch.y)
        );
        const middle = notation.top + 12 * scale;
        // A lone bass should not reverse the stems of a whole upper chord.
        // For mixed beams use the outer notes of the group as a tie-breaker.
        const balances = group.map((item) =>
          item.pitches.reduce(
            (sum, pitch) => sum + Math.sign(pitch.y - middle),
            0
          )
        );
        const up =
          rhythmOnly ||
          (voice === 1 &&
            (voices.size > 1 ||
              balances.every((balance) => balance > 0) ||
              (!balances.every((balance) => balance < 0) &&
                (Math.max(...ys) + Math.min(...ys)) / 2 > middle)));
        group.forEach((item) => {
          const heights = item.pitches.map((pitch) => pitch.y);
          item.up = up;
          item.offsets = notationPitchOffsets(
            item.pitches.map((pitch) => pitch.step),
            up,
            // Preserve the horizontal separation of two selectable pitches.
            Math.max(1, scale)
          );
          item.valueY = up ? Math.max(...heights) : Math.min(...heights);
          item.stemY = up
            ? Math.min(...heights) - 21 * scale
            : Math.max(...heights) + 21 * scale;
        });
        const ends = group.map((item) => item.stemY);
        const y = up
          ? Math.max(2 * scale, Math.min(...ends))
          : Math.min(notation.notationHeight - 2 * scale, Math.max(...ends));
        group.forEach((item) => {
          item.stemY = y;
        });
      };
      for (const item of line) {
        const previous = group.at(-1);
        if (previous && !beamLevels(previous, item)) {
          align();
          group = [];
        }
        group.push(item);
      }
      align();
      if (spacing && !rhythmOnly) {
        let anchor = 0;
        for (let i = 1; i <= line.length; i++) {
          const next = line[i];
          const prev = line[i - 1];
          const release = tabTickEnd(prev.tick, prev.duration);
          if (
            next &&
            !attacks.has(next.tick) &&
            (next.tick - start) % (barTicks ?? beatTicks) !== 0
          )
            continue;
          // A continuation belongs before the divider, even when the
          // following attack sits well to its right.
          const limit =
            barTicks && (release - start) % barTicks === 0
              ? measureEdge(release)
              : next && next.tick === release
                ? next.x
                : spacing.center(release);
          // A second voice may attack between these heads. Keep its time
          // references intact, and never redistribute across a rest.
          fitTiedHeads(
            line,
            anchor,
            i,
            limit,
            scale,
            voices.size === 1 && next?.tick === release
          );
          anchor = i;
        }
      }
      for (const item of line) {
        const stemOffset = item.headWidth / 2 - 0.5 * scale;
        item.stemX = item.x + (item.up ? stemOffset : -stemOffset);
        if (item.headWidth < 9 * scale)
          for (const [step, offset] of item.offsets)
            if (offset)
              item.offsets.set(step, Math.sign(offset) * 2 * stemOffset);
      }
    }
    for (let index = 1; index < line.length; index++) {
      const left = line[index - 1],
        right = line[index];
      const levels = beamLevels(left, right);
      for (let level = 0; level < levels; level++)
        beams.push({
          from: left,
          to: right,
          x1: left.stemX,
          x2: right.stemX,
          y1:
            (notation ? left.stemY : staffHeight + 27 * scale) +
            (notation && left.up ? 1 : -1) * level * 3 * scale,
          y2:
            (notation ? right.stemY : staffHeight + 27 * scale) +
            (notation && right.up ? 1 : -1) * level * 3 * scale,
          level
        });
    }
  }
  const heads = items.flatMap((item) =>
    item.pitches.map((pitch) => ({
      note: pitch.note,
      tick: item.tick,
      release: tabTickEnd(item.tick, item.duration),
      x: item.x + (item.offsets.get(pitch.step) ?? 0),
      y: pitch.y,
      stemUp: item.up
    }))
  );
  const headsByPosition = new Map(
    heads.map((head) => [`${head.tick}:${head.note.string}`, head])
  );
  const accentPositions = new Map<number, { x: number; y: number }>();
  if (notation?.accents?.size) {
    for (const item of items) {
      if (!notation.accents.has(item.tick) || !item.pitches.length) continue;
      const y =
        Math.min(
          notation.top,
          item.stemY,
          ...item.pitches.map((pitch) => pitch.y)
        ) -
        (item.pitches.some((pitch) => pitch.note.fermata) ? 16 : 5) * scale;
      if (y < (accentPositions.get(item.tick)?.y ?? Infinity))
        accentPositions.set(item.tick, { x: item.x, y });
    }
  }
  useLayoutEffect(() => {
    if (noteHeads) {
      noteHeads.current = heads;
    }
  });
  return (
    <Svg
      width={columns.length * cellWidth}
      height={staffHeight + 32 * scale}
      style={[
        styles.rhythmSvg,
        notation ? styles.notationSvg : { top: -staffHeight }
      ]}
      accessible={false}
    >
      {notation &&
        Array.from({ length: 5 }, (_, line) => (
          <Path
            key={line}
            d={`M0 ${notation.top + line * 6 * scale}H${columns.length * cellWidth}`}
            stroke={palette.paper.line}
            strokeWidth={1}
          />
        ))}
      {notation &&
        rests.map((rest) => {
          const parts = durationParts(rest.measure ? 96 : rest.duration);
          const denominator = parts?.denominator ?? 4;
          const [width, height, center] = restMetrics[denominator];
          const dots = augmentationDots(parts);
          const space = Math.min(
            6 * scale,
            cellWidth / (width + dots * 0.7 + 0.25),
            notation.notationHeight / height
          );
          const x = rest.measure
            ? (measureEdge(rest.tick) +
                measureEdge(rest.tick + rest.duration)) /
              2
            : (spacing?.center(rest.tick) ??
                (columns.indexOf(Math.max(start, rest.tick)) + 0.5) *
                  cellWidth) -
              dots * 0.35 * space;
          const size = (Math.max(width, height) * space) / 20;
          const halfHeight = (height * space) / 2;
          const centerY = Math.min(
            notation.notationHeight - halfHeight,
            Math.max(halfHeight, notation.top + center * 6 * scale)
          );
          return (
            <G key={rest.tick} testID={`tab-rest-${rest.tick}`}>
              <Path
                d={musicGlyphs[`rest${denominator}`]}
                transform={`translate(${x - 12 * size} ${centerY - 12 * size}) scale(${size})`}
                fill={palette.glass.accent}
              />
              {Array.from({ length: dots }, (_, index) => (
                <Ellipse
                  key={index}
                  cx={x + (width / 2 + 0.45 + index * 0.7) * space}
                  cy={notation.top + (denominator >= 32 ? 3 : 9) * scale}
                  rx={0.21 * space}
                  ry={0.21 * space}
                  fill={palette.glass.accent}
                />
              ))}
            </G>
          );
        })}
      {Array.from(accentPositions, ([tick, { x, y }]) => (
        <SvgText
          key={tick}
          testID={`tab-accent-${tick}`}
          x={x}
          y={Math.max(8 * scale, y)}
          textAnchor="middle"
          fontSize={11 * scale}
          fill={palette.glass.accent}
        >
          {notation?.accents?.get(tick)}
        </SvgText>
      ))}
      {items.map((item) => {
        const chosen = isScorePositionSelected(
          item.tick,
          selectedTick,
          selectedRange
        );
        const color = chosen ? palette.glass.ink : palette.glass.accent;
        const x = item.x;
        const { valueY } = item;
        const marked = notation && !item.continued;
        const hasFermata =
          marked && item.pitches.some(({ note }) => note.fermata);
        const dynamic = marked
          ? tabDynamicMark(item.pitches[0]?.note.velocity)
          : undefined;
        const changeDynamic =
          dynamic && dynamic !== dynamicsByVoice.get(item.voice);
        if (dynamic) dynamicsByVoice.set(item.voice, dynamic);
        const tuplet =
          item.tuplet?.actual ??
          {
            plain: undefined,
            dotted: undefined,
            doubleDotted: undefined,
            triplet: 3,
            duplet: 2,
            quintuplet: 5
          }[item.parts?.modifier ?? "plain"];
        const dots = augmentationDots(item.parts);
        const staffDots =
          dots && notation && !rhythmOnly && item.pitches.length;
        const dotRows = staffDots
          ? notationDotRows(item.offsets, notation.top, scale)
          : [valueY - 6 * scale];
        const dotX = staffDots ? x + Math.max(0, ...item.offsets.values()) : x;
        return (
          <G
            key={`${item.tick}:${item.voice}:${item.duration}`}
            testID={`tab-rhythm-event-${item.tick}-${item.voice}-${item.duration}`}
          >
            {hasFermata && (
              <Path
                d={musicGlyphs.fermata}
                fill={color}
                transform={`translate(${x - 7 * scale} ${Math.max(0, Math.min(item.stemY, ...item.pitches.map(({ y }) => y)) - 14 * scale)}) scale(${0.6 * scale})`}
              />
            )}
            {changeDynamic && (
              <Path
                d={musicGlyphs[dynamic]}
                fill={color}
                transform={`translate(${x - 9 * scale} ${(notation?.top ?? 0) + 29 * scale}) scale(${0.55 * scale})`}
              />
            )}
            {notation &&
              item.pitches.map((pitch, index) => {
                const x = item.x + (item.offsets.get(pitch.step) ?? 0);
                return (
                  <G key={index}>
                    {marked &&
                      (pitch.note.leftFinger || pitch.note.rightFinger) && (
                        <SvgText
                          x={x + 6 * scale}
                          y={pitch.y + 2 * scale}
                          fill={color}
                          fontSize={7 * scale}
                        >
                          {[pitch.note.leftFinger, pitch.note.rightFinger]
                            .filter(Boolean)
                            .join(" ")}
                        </SvgText>
                      )}
                    {sameNote(selectedNote, pitch.note) && !item.continued && (
                      <Ellipse
                        testID={`tab-notation-selected-${item.tick}-${pitch.note.string}`}
                        cx={x}
                        cy={pitch.y}
                        rx={8 * scale}
                        ry={7 * scale}
                        fill={palette.glass.activeLine}
                        stroke={palette.glass.accent}
                      />
                    )}
                    {Array.from(
                      {
                        length: Math.max(
                          0,
                          Math.floor(
                            (pitch.step < 37
                              ? 37 - pitch.step
                              : pitch.step - 45) / 2
                          )
                        )
                      },
                      (_, line) => {
                        const step =
                          pitch.step < 37 ? 35 - line * 2 : 47 + line * 2;
                        const y =
                          notation.top + 24 * scale - (step - 37) * 3 * scale;
                        return (
                          <Path
                            key={line}
                            d={`M${x - 8 * scale} ${y}H${x + 8 * scale}`}
                            stroke={color}
                            strokeWidth={1}
                          />
                        );
                      }
                    )}
                    {pitch.accidental && (
                      <SvgText
                        testID={`tab-notation-accidental-${item.tick}-${pitch.note.string}`}
                        x={x - 11 * scale}
                        y={pitch.y + 4 * scale}
                        fill={color}
                        fontSize={12 * scale}
                        textAnchor="middle"
                      >
                        {pitch.accidental}
                      </SvgText>
                    )}
                    {pitch.dead ? (
                      <Path
                        testID={`tab-dead-head-${item.tick}-${pitch.note.string}`}
                        d={`M${x - 4 * scale} ${pitch.y - 3 * scale}l${8 * scale} ${6 * scale}m0 ${-6 * scale}l${-8 * scale} ${6 * scale}`}
                        stroke={color}
                      />
                    ) : (
                      <Ellipse
                        cx={x}
                        cy={pitch.y}
                        rx={item.headWidth / 2}
                        ry={3 * scale}
                        transform={`rotate(-15 ${x} ${pitch.y})`}
                        fill={
                          item.denominator && item.denominator <= 2
                            ? palette.paper.background
                            : color
                        }
                        stroke={color}
                        strokeWidth={1.2 * scale}
                      />
                    )}
                  </G>
                );
              })}
            {item.denominator ? (
              <>
                {item.denominator > 1 && (
                  <Path
                    testID={`tab-rhythm-stem-${item.tick}-${item.voice}`}
                    d={`M${item.stemX} ${valueY}V${item.stemY}`}
                    stroke={color}
                    strokeWidth={1.2 * scale}
                  />
                )}
                {Array.from({ length: item.flags }, (_, level) => {
                  // Simultaneous durations can have separate stems in one voice.
                  const touches = (beam: (typeof beams)[number]) =>
                    beam.from === item || beam.to === item;
                  if (
                    beams.some((beam) => beam.level === level && touches(beam))
                  )
                    return null;
                  const y = notation
                    ? item.stemY + (item.up ? 1 : -1) * level * 3 * scale
                    : staffHeight + (27 - level * 3) * scale;
                  if (level > 0) {
                    const primary = beams.filter(
                      (beam) => beam.level === 0 && touches(beam)
                    );
                    const left = primary.find((beam) => beam.to === item);
                    const right = primary.find((beam) => beam.from === item);
                    const halfBeat = beatTicks / 2;
                    const towardRight =
                      right &&
                      (!left || Math.abs(item.tick % halfBeat) < 1 / 960);
                    const neighbor = towardRight ? right : left;
                    if (neighbor) {
                      const length = Math.min(
                        8 * scale,
                        Math.abs(neighbor.x2 - neighbor.x1) * 0.4
                      );
                      return (
                        <Path
                          key={level}
                          testID={`tab-rhythm-beamlet-${item.tick}-${item.voice}-${level}`}
                          d={`M${item.stemX} ${y}h${towardRight ? length : -length}`}
                          stroke={color}
                          strokeWidth={2 * scale}
                        />
                      );
                    }
                  }
                  return (
                    <Path
                      key={level}
                      d={
                        notation
                          ? `M${item.stemX} ${y}q${8 * scale} ${(item.up ? 4 : -4) * scale} ${4 * scale} ${(item.up ? 11 : -11) * scale}`
                          : `M${x - 10 * scale} ${y}q${-8 * scale} ${-4 * scale} ${-4 * scale} ${-10 * scale}`
                      }
                      stroke={color}
                      strokeWidth={1.6 * scale}
                      fill="none"
                    />
                  );
                })}
                {dots > 0 &&
                  dotRows.map((y) =>
                    Array.from({ length: dots }, (_, index) => (
                      <Ellipse
                        key={`${y}:${index}`}
                        testID={`tab-augmentation-dot-${item.tick}-${item.voice}-${y}-${index}`}
                        cx={dotX + dotOffset(index) * scale}
                        cy={y}
                        rx={dotRadius * scale}
                        ry={dotRadius * scale}
                        fill={color}
                      />
                    ))
                  )}
                {tuplet && (
                  <SvgText
                    x={x}
                    y={
                      notation
                        ? item.stemY + (item.up ? -6 : 10) * scale
                        : staffHeight + 7 * scale
                    }
                    fontSize={8 * scale}
                    textAnchor="middle"
                    fill={palette.glass.accent}
                  >
                    {tuplet}
                  </SvgText>
                )}
              </>
            ) : (
              <SvgText
                x={x}
                y={staffHeight + 18 * scale}
                textAnchor="middle"
                fontSize={9 * scale}
                fill={color}
              >
                {durationLabel(item.duration)}
              </SvgText>
            )}
          </G>
        );
      })}
      {beams.map((beam) => (
        <Path
          key={`${beam.from.voice}:${beam.from.tick}:${beam.level}`}
          testID={`tab-rhythm-beam-${beam.from.tick}-${beam.to.tick}-${beam.level}`}
          d={`M${beam.x1} ${beam.y1}L${beam.x2} ${beam.y2}`}
          stroke={palette.glass.accent}
          strokeWidth={(notation ? 1.8 : 2.8) * scale}
        />
      ))}
      {notation &&
        !rhythmOnly &&
        heads.map((head) => {
          if (
            head.tick !== start ||
            head.note.accent === "dead" ||
            (head.note.tick >= start &&
              !(incomingTies & (1 << head.note.string)))
          )
            return null;
          const direction = head.stemUp ? 1 : -1;
          const y = head.y + direction * 4 * scale;
          const x = head.x - Math.min(2 * scale, head.x / 4);
          if (x <= 0) return null;
          const edgeY = y + direction * Math.min(3 * scale, x / 3);
          return (
            <Path
              key={`in-${head.note.string}`}
              testID={`tab-notation-tie-in-${start}-${head.note.string}`}
              d={`M0 ${edgeY}Q${x * 0.6} ${edgeY} ${x} ${y}`}
              stroke={palette.glass.accent}
              strokeWidth={1.2 * scale}
              fill="none"
            />
          );
        })}
      {notation &&
        !rhythmOnly &&
        heads.map((from) => {
          const release = from.release;
          const spansBar =
            release < tabTickEnd(from.note.tick, tabNoteDuration(from.note));
          if ((!spansBar && !from.note.tie) || from.note.accent === "dead")
            return null;
          const to = headsByPosition.get(`${release}:${from.note.string}`);
          if (
            to
              ? to.note.accent === "dead" ||
                to.note.fret !== from.note.fret ||
                (to.note.voice ?? 1) !== (from.note.voice ?? 1)
              : release !== end
          )
            return null;
          const targetX = to?.x ?? columns.length * cellWidth;
          const inset = Math.min((to ? 4 : 2) * scale, (targetX - from.x) / 4);
          const x1 = from.x + inset;
          const x2 = to ? targetX - inset : targetX;
          if (x1 >= x2) return null;
          const direction = from.stemUp ? 1 : -1;
          const y1 = from.y + direction * 4 * scale;
          const y2 = (to?.y ?? from.y) + direction * 4 * scale;
          const edgeY = y1 + direction * Math.min(3 * scale, (x2 - x1) / 3);
          return (
            <Path
              key={`${from.tick}:${from.note.string}`}
              testID={`tab-notation-tie-${from.tick}-${release}-${from.note.string}`}
              d={
                to
                  ? `M${x1} ${y1}Q${(x1 + x2) / 2} ${(y1 + y2) / 2 + direction * 7 * scale} ${x2} ${y2}`
                  : `M${x1} ${y1}Q${x1 + (x2 - x1) * 0.4} ${edgeY} ${x2} ${edgeY}`
              }
              stroke={palette.glass.accent}
              strokeWidth={1.2 * scale}
              fill="none"
            />
          );
        })}
    </Svg>
  );
});

function columnAtTick(columns: readonly number[], tick: number) {
  let low = 0,
    high = columns.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (columns[middle] <= tick) low = middle + 1;
    else high = middle;
  }
  return low - 1;
}

function RepeatSymbol({
  end = false,
  height = 21,
  color = palette.glass.ink,
  staffScale,
  tabLines = false
}: {
  end?: boolean;
  height?: number;
  color?: string;
  staffScale?: number;
  tabLines?: boolean;
}) {
  const scale = staffScale ?? height / 20;
  const width = 12 * scale;
  const inset = staffScale === undefined ? 2 * scale : 0;
  const dot = tabLines ? 0.3 : 0.375;
  return (
    <Svg width={width} height={height} accessible={false}>
      <G
        fill={color}
        transform={end ? `translate(${width} 0) scale(-1 1)` : undefined}
      >
        <Rect x={0} y={inset} width={3 * scale} height={height - 2 * inset} />
        <Rect
          x={5 * scale}
          y={inset}
          width={scale}
          height={height - 2 * inset}
        />
        <Circle cx={9 * scale} cy={height * dot} r={1.35 * scale} />
        <Circle cx={9 * scale} cy={height * (1 - dot)} r={1.35 * scale} />
      </G>
    </Svg>
  );
}

// Moving the playhead inside a column only moves its overlay.
function StaffPlayhead({
  scheduled,
  initialTick,
  positionSource,
  columns,
  spacing,
  smooth,
  onPosition,
  cellWidth,
  end,
  top,
  height,
  bar,
  onGrab,
  onTap,
  onMove,
  onRelease
}: {
  scheduled?: boolean;
  initialTick: number;
  positionSource?: PositionSource;
  columns: number[];
  spacing?: ReturnType<typeof playbackSpacing>;
  smooth: boolean;
  onPosition?: (x: number) => void;
  cellWidth: number;
  end: number;
  top: number;
  height: number;
  bar: number;
  onGrab?: (tick: number, y: number) => void;
  onTap?: (x: number, y: number) => void;
  onMove: (x: number, y: number) => void;
  onRelease: () => void;
}) {
  const { t } = useTranslation();
  // Subscribe before Play. Audio starts before React commits the controls.
  const preparing = useContext(StaffCursorState) === "preparing";
  const returning = preparing
    ? positionSource?.getQueuedLoop?.(end)
    : undefined;
  const readPlayback =
    smooth || (spacing && positionSource?.getPlaybackMotion)
      ? positionSource?.getPlaybackPosition
      : undefined;
  const tick = useTablaturePosition({
    tick: initialTick,
    positionSource: readPlayback ? undefined : positionSource
  });
  const positionAt = useCallback(
    (at: number) => {
      // The native driver crosses both row edges even if JS is busy scrolling.
      if (scheduled && at < columns[0]) return -1;
      if (scheduled && at >= end) return columns.length * cellWidth + 1;
      if (spacing) return spacing.center(at);
      const i = Math.max(0, columnAtTick(columns, at));
      const current = columns[i];
      const next = columns[i + 1] ?? end;
      const from = i + 0.5;
      const to = next === end ? columns.length : i + 1.5;
      const fraction =
        next > current
          ? Math.max(0, Math.min(1, (at - current) / (next - current)))
          : 0;
      return (from + (to - from) * fraction) * cellWidth;
    },
    [cellWidth, columns, end, scheduled, spacing]
  );
  const x = positionAt(tick);
  const [offset] = useState(
    () =>
      new Animated.Value(
        returning
          ? -1
          : scheduled && readPlayback
            ? positionAt(readPlayback())
            : x
      )
  );
  // iOS interpolates between native timing samples. Wrap the continuous
  // coordinate after sampling so no frame sweeps backwards through the bar.
  const wrap = useMemo(() => {
    if (!scheduled) return;
    const boundary = new Animated.Value(0);
    const span = new Animated.Value(0);
    const crossed = Animated.subtract(boundary, offset).interpolate({
      inputRange: [-1, 0, 0, 1],
      outputRange: [1, 1, 0, 0],
      extrapolate: "clamp"
    });
    return {
      boundary,
      span,
      display: Animated.subtract(offset, Animated.multiply(span, crossed))
    };
  }, [offset, scheduled]);
  // Becoming active must not stop an incoming row already moving natively.
  const readHandoff = useEditorEvent(() => ({ preparing, returning }));
  useLayoutEffect(() => {
    if (!readPlayback) {
      onPosition?.(x);
      return;
    }
    if (positionSource?.getPlaybackMotion) {
      let clock: object | undefined;
      let queued: ReturnType<NonNullable<PositionSource["getPlaybackMotion"]>>;
      let until = 0;
      let animation: Animated.CompositeAnimation | undefined;
      const update = () => {
        const { preparing, returning } = readHandoff();
        const motion = positionSource.getPlaybackMotion?.(
          returning?.end ?? end
        );
        // Once the wrap is committed the next render owns this cursor.
        if (returning && !motion?.continuation) return;
        const time = performance.now();
        // The mixer swaps clocks when adopting a queued pass. Do not
        // restart the incoming animation if its timeline did not change.
        if (
          returning &&
          motion &&
          time < until &&
          queued?.until === motion.until &&
          queued.continuation?.start === motion.continuation?.start &&
          queued.continuation?.until === motion.continuation?.until
        ) {
          clock = motion.clock;
          return;
        }
        if (motion && motion.clock === clock && time < until) {
          onPosition?.(positionAt(readPlayback()));
          return;
        }
        animation?.stop();
        animation = undefined;
        clock = motion?.clock;
        queued = motion;
        const from = returning ? -1 : positionAt(readPlayback());
        // A backwards seek or loop can notify the old row before React
        // removes it. Only an incoming row should move before its first beat.
        if (scheduled && from < 0 && !preparing) return;
        // Replace the unwrapped coordinate before removing its correction.
        offset.setValue(from);
        wrap?.span.setValue(0);
        onPosition?.(from);
        if (!motion) return;
        const next = motion.continuation;
        const follow =
          wrap &&
          next &&
          next.start >= columns[0] &&
          next.start < end &&
          !returning &&
          next.until <= time + 4000;
        const boundary = positionAt(motion.tickAt(motion.until));
        const span = follow ? boundary - positionAt(next.start) : 0;
        // A buffered repeat can land on an earlier mounted row. Sample its
        // next pass directly without sweeping back through the previous row.
        const coordinate = (at: number) => {
          if (returning && next)
            return at < motion.until ? -1 : positionAt(next.tickAt(at));
          return follow && at >= motion.until
            ? positionAt(next.tickAt(at)) + span
            : positionAt(motion.tickAt(at));
        };
        until = Math.min(
          next && (follow || returning) ? next.until : motion.until,
          time + 4000
        );
        // A loop or range can end exactly where this waiting row begins.
        if (from < 0 && motion.tickAt(motion.until) <= columns[0]) return;
        const duration = until - time;
        const to = coordinate(until);
        if (duration <= 0 || to <= from) {
          until = 0;
          return;
        }
        if (follow) {
          wrap.boundary.setValue(boundary);
          wrap.span.setValue(span);
        }
        // TimingAnimation rounds each row independently to 60 Hz samples.
        // Keep the outgoing row until the first sample at or after the edge.
        const frameMs = 1000 / 60;
        const sampledDuration =
          !follow && (from < 0 || to > columns.length * cellWidth)
            ? Math.ceil(duration / frameMs) * frameMs
            : duration;
        animation = Animated.timing(offset, {
          toValue: to,
          duration: sampledDuration,
          easing: (t) =>
            (coordinate(time + Math.min(duration, t * sampledDuration)) -
              from) /
            (to - from),
          useNativeDriver: true,
          isInteraction: false
        });
        animation.start();
      };
      update();
      const unsubscribe = positionSource.subscribe(update);
      return () => {
        unsubscribe();
        animation?.stop();
      };
    }
    // Silent autoscroll publishes each frame itself, including seeks.
    let previous = NaN;
    const update = () => {
      const next = positionAt(readPlayback());
      if (next !== previous) {
        previous = next;
        offset.setValue(next);
        onPosition?.(next);
      }
    };
    update();
    return positionSource?.subscribe(update);
  }, [
    cellWidth,
    columns,
    end,
    offset,
    onPosition,
    positionAt,
    positionSource,
    readHandoff,
    readPlayback,
    scheduled,
    wrap,
    x
  ]);
  const display = wrap?.display ?? offset;
  const width = columns.length * cellWidth;
  // Native interpolation can cross the clef before reaching the first beat.
  const firstBeat = scheduled ? positionAt(returning?.start ?? columns[0]) : 0;
  const { pending, publish } = useContext(CursorHandoff);
  const start = columns[0];
  useLayoutEffect(() => {
    if (!preparing || !scheduled || !publish) return;
    // Both rows must switch on the same native frame even when their
    // animations were submitted in different React commits.
    const entry = {
      start,
      loopEnd: returning?.end,
      previousOpacity: display.interpolate({
        inputRange: [firstBeat - 1, firstBeat],
        outputRange: [1, 0],
        extrapolate: "clamp"
      })
    };
    publish(entry);
    return () => publish((current) => (current === entry ? null : current));
  }, [display, firstBeat, preparing, publish, returning, scheduled, start]);
  const previousOpacity =
    pending &&
    (pending.loopEnd === undefined
      ? pending.start === end
      : pending.loopEnd > start && pending.loopEnd <= end)
      ? pending.previousOpacity
      : undefined;
  const opacity = useMemo(
    () =>
      previousOpacity ??
      (scheduled && preparing
        ? display.interpolate({
            inputRange: [firstBeat - 1, firstBeat, width, width + 1],
            outputRange: [0, 1, 1, 0],
            extrapolate: "clamp"
          })
        : 1),
    [display, firstBeat, preparing, previousOpacity, scheduled, width]
  );
  const visibleX = useMemo(
    () =>
      scheduled && width > firstBeat
        ? display.interpolate({
            inputRange: [firstBeat, width],
            outputRange: [firstBeat, width],
            extrapolate: "clamp"
          })
        : display,
    [display, firstBeat, scheduled, width]
  );
  const movingStyle = readPlayback
    ? { transform: [{ translateX: visibleX }], opacity }
    : undefined;
  const left = readPlayback ? 0 : x;
  return (
    <>
      <Animated.View
        pointerEvents="none"
        testID={`tab-playhead-${bar}`}
        style={[styles.playhead, { left: left - 1, top, height }, movingStyle]}
      >
        <View style={styles.playheadCap} />
      </Animated.View>
      {onGrab && (
        <Animated.View
          style={[
            styles.playheadHandle,
            { left: left - 11, top: top - 14 },
            movingStyle
          ]}
        >
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t("TabMoveCursor")}
            onPress={
              onTap
                ? ({ nativeEvent }) =>
                    onTap(
                      positionAt(readPlayback?.() ?? tick) -
                        11 +
                        nativeEvent.locationX,
                      top - 14 + nativeEvent.locationY
                    )
                : undefined
            }
            onLongPress={(event) =>
              onGrab(readPlayback?.() ?? tick, event.nativeEvent.pageY)
            }
            onTouchMove={(event) =>
              onMove(event.nativeEvent.pageX, event.nativeEvent.pageY)
            }
            onPressOut={onRelease}
            style={StyleSheet.absoluteFill}
          />
        </Animated.View>
      )}
    </>
  );
}

const ActiveStaffColumn = createContext(-1);
const StaffCursorState = createContext<"hidden" | "preparing" | "active">(
  "hidden"
);
const preparingStaff = -2;
const MovingStaffCursor = createContext(false);
type PendingCursor = {
  start: number;
  loopEnd?: number;
  previousOpacity: Animated.AnimatedInterpolation<number>;
};
const CursorHandoff = createContext<{
  pending?: PendingCursor | null;
  publish?: React.Dispatch<React.SetStateAction<PendingCursor | null>>;
}>({});

function StaffCursors({
  moving,
  alignmentKey,
  rows,
  tick,
  positionSource,
  onFollow,
  children
}: {
  moving: boolean;
  alignmentKey: string;
  rows: ReturnType<typeof indexStaffRows> | null;
  tick: number;
  positionSource?: PositionSource;
  onFollow: (row: number, advanced: boolean) => void | (() => void);
  children: React.ReactNode;
}) {
  // Row changes should move the list without recreating its cells or controls.
  const row = useTablaturePosition(
    { tick, positionSource },
    (at) => rows?.atTick(at) ?? -1
  );
  const previous = useRef(-1);
  useEffect(() => {
    const advanced = previous.current >= 0 && row === previous.current + 1;
    previous.current = moving ? row : -1;
    return onFollow(row, advanced);
  }, [moving, row, onFollow, alignmentKey]);
  const [pending, publish] = useState<PendingCursor | null>(null);
  const handoff = useMemo(() => ({ pending, publish }), [pending]);
  return (
    <MovingStaffCursor.Provider value={moving}>
      <CursorHandoff.Provider value={handoff}>
        {children}
      </CursorHandoff.Provider>
    </MovingStaffCursor.Provider>
  );
}

function StaffTarget({
  bar,
  seek,
  playback,
  ...edit
}: React.ComponentProps<typeof Pressable> & {
  bar: number;
  seek: (x: number, y: number) => void;
  playback: boolean;
}) {
  const moving = useContext(MovingStaffCursor);
  return moving || playback ? (
    <Pressable
      accessible={false}
      testID={`tab-seek-target-${bar}`}
      style={edit.style}
      onPress={({ nativeEvent }) =>
        seek(nativeEvent.locationX, nativeEvent.locationY)
      }
    />
  ) : (
    <Pressable {...edit} testID={`tab-column-target-${bar}`} />
  );
}

function StaffCursorScope({
  prepareFrom,
  onsets,
  playback,
  tick,
  positionSource,
  columns,
  start,
  end,
  children
}: {
  tick: number;
  positionSource?: PositionSource;
  columns: number[];
  start: number;
  end: number;
  children: React.ReactNode;
  prepareFrom?: number;
  onsets: number[];
  playback: boolean;
}) {
  const moving = useContext(MovingStaffCursor);

  const active = useTablaturePosition({ tick, positionSource }, (at) => {
    if (moving && (at < start || at >= end)) {
      const loop = positionSource?.getQueuedLoop?.(end);
      if (loop)
        return loop.start >= start && loop.start < end ? preparingStaff : -1;
    }
    if (
      moving &&
      prepareFrom !== undefined &&
      at >= prepareFrom &&
      at < start &&
      positionSource?.getPlaybackMotion &&
      positionSource.getPlaybackPosition
    )
      return preparingStaff;
    if (at < start || at >= end) return -1;
    const position = moving || playback ? onsets[columnAtTick(onsets, at)] : at;
    return columnAtTick(columns, position);
  });
  // The playhead follows the transport directly. Only its handoff between
  // rows depends on the selected column.
  const state =
    active === -1
      ? "hidden"
      : active === preparingStaff
        ? "preparing"
        : "active";
  return (
    <StaffCursorState.Provider value={state}>
      <ActiveStaffColumn.Provider value={active}>
        {children}
      </ActiveStaffColumn.Provider>
    </StaffCursorState.Provider>
  );
}

function StaffCursor(props: React.ComponentProps<typeof StaffPlayhead>) {
  const moving = useContext(MovingStaffCursor);
  return useContext(StaffCursorState) === "hidden" ? null : (
    <StaffPlayhead
      {...props}
      scheduled={moving && !!props.positionSource?.getPlaybackMotion}
      smooth={moving || props.smooth}
      onGrab={moving ? undefined : props.onGrab}
    />
  );
}

// Keep the type size independent of how iOS rounds each string's height.
// Reserve room for both digits and the parentheses on ties and ghost notes.
function fretWidth(note: TabNote, continued?: boolean) {
  const digits = note.fret >= 10 ? 21 : 12;
  return digits + (continued || note.accent === "ghost" ? 9 : 0);
}

function StaffBeat(
  props: React.ComponentProps<typeof Text> & { column: number }
) {
  // Empty columns still handle bar actions but have no text to highlight.
  if (props.children !== "") return <HighlightedBeat {...props} />;
  const { column: _, ...text } = props;
  return <Text {...text} />;
}

function HighlightedBeat(
  props: React.ComponentProps<typeof Text> & { column: number }
) {
  const highlighted = useContext(ActiveStaffColumn) === props.column;
  return useMemo(() => {
    const { column: _, style, ...text } = props;
    return <Text {...text} style={[style, highlighted && styles.activeBeat]} />;
  }, [props, highlighted]);
}

// Keep callbacks installed on virtualized rows stable while using the latest edit state.
export function useEditorEvent<Args extends unknown[], Result = void>(
  handler: (...args: Args) => Result
) {
  const current = useRef(handler);
  useLayoutEffect(() => {
    current.current = handler;
  }, [handler]);
  return useCallback((...args: Args) => current.current(...args), []);
}

const EmptyStaffCell = React.memo(function EmptyStaffCell({
  left,
  stringCount,
  drumLabel,
  string,
  tick,
  bar,
  beat,
  selected,
  disabled,
  width,
  height,
  onCell,
  onHold,
  onMove,
  onRelease
}: Selection & {
  left: number;
  stringCount: number;
  drumLabel?: string;
  bar: number;
  beat: number;
  selected: boolean;
  disabled: boolean;
  width: number;
  height: number;
  onCell: (cell: Selection) => void;
  onHold?: (
    cell: Selection,
    selected: boolean,
    event?: GestureResponderEvent
  ) => void;
  onMove: (event: GestureResponderEvent) => void;
  onRelease: () => void;
}) {
  const { t } = useTranslation();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={
        drumLabel
          ? t("TabDrumPosition", { drum: drumLabel, bar, beat })
          : t("TabEmptyCell", { string: stringCount - string, bar, beat })
      }
      accessibilityState={{ selected, disabled }}
      disabled={disabled}
      onPress={() => onCell({ string, tick })}
      onLongPress={
        onHold && ((event) => onHold({ string, tick }, selected, event))
      }
      onTouchMove={onMove}
      onPressOut={onRelease}
      style={[
        styles.emptyCell,
        styles.readingCell,
        { width, height, left },
        selected && styles.cursorCell
      ]}
    >
      {selected && <Text style={styles.cursorText}>+</Text>}
    </Pressable>
  );
});

/** Connected staff; empty cells become insertion targets in the editor. */
const TablatureStaff = React.memo(function TablatureStaff({
  previousStart,
  rowFraction = 1,
  tab,
  incomingTies = 0,
  bar,
  barCount = 1,
  initialWidth = 0,
  tick: initialTick,
  positionSource,
  compact = false,
  selected = null,
  selectedRest = null,
  grid = 6,
  disabled = false,
  readOnly = false,
  notation: showNotation = false,
  plainPreview: durationPreview = false,
  smoothPlayback = false,
  onPlayheadPosition,
  notesOnly: showNotesOnly = false,
  pendingRepeatStart,
  readingScale: requestedScale,
  availableHeight = 0,
  multiBar = false,
  onNote,
  onCell,
  onRest,
  selectedRange = null,
  onRange,
  onMeter,
  onBarLongPress,
  choosingBarRange = false,
  onNoteLongPress,
  onCursorMove,
  fromTick,
  toTick,
  onSeek
}: {
  tab: Tablature;
  incomingTies?: number;
  previousStart?: number;
  rowFraction?: number;
  bar: number;
  barCount?: number;
  initialWidth?: number;
  tick: number;
  positionSource?: PositionSource;
  compact?: boolean;
  selected?: Selection | null;
  selectedRest?: number | null;
  grid?: number;
  disabled?: boolean;
  readOnly?: boolean;
  notation?: boolean;
  plainPreview?: boolean;
  smoothPlayback?: boolean;
  onPlayheadPosition?: (x: number) => void;
  notesOnly?: boolean;
  pendingRepeatStart?: number | null;
  readingScale?: number;
  followPlayback?: boolean;
  availableHeight?: number;
  multiBar?: boolean;
  onManualScroll?: () => void;
  onNote?: (note: TabNote) => void;
  onCell?: (cell: Selection) => void;
  onRest?: (rest: TabRest) => void;
  selectedRange?: { start: number; end: number } | null;
  onRange?: (
    range: { start: number; end: number },
    selecting?: boolean
  ) => void;
  onMeter?: () => void;
  onBarLongPress?: (bar: number, point?: { x: number; y: number }) => void;
  choosingBarRange?: boolean;
  onNoteLongPress?: (note: TabNote, point?: { x: number; y: number }) => void;
  onCursorMove?: (cell: Selection) => void;
  fromTick?: number;
  toTick?: number;
  onSeek?: (tick: number) => void;
}) {
  const { t } = useTranslation();
  const drums = tab.instrument === "drums";
  const bass = tab.instrument === "bass";
  const stringOrder = bass ? bassOrder : guitarOrder;
  const notation = showNotation && !drums;
  const notesOnly = showNotesOnly && !drums;
  const plainPreview = durationPreview || drums;
  const { width, height, fontScale } = useWindowDimensions();
  const dense = compact && (height < 700 || width > height);
  const reading = readOnly || notation;
  // Start full-screen scores at their paper width. Native layout corrects horizontal
  // safe-area insets and split-screen differences without first showing a 1-point grid.
  const [staffWidth, setStaffWidth] = useState(initialWidth);
  const staffElement = useRef<View>(null);
  const staffOrigin = useRef(0);
  const rangeAnchor = useRef<number | null>(null);
  const rangeStartX = useRef<number | null>(null);
  const dragRange = useRef<{ start: number; end: number } | null>(null);
  const cursorDrag = useRef<{ cell: Selection; y: number } | null>(null);
  const meter = tab.grid?.[bar];
  const numerator = meter?.numerator ?? tab.beatsPerBar;
  const denominator = meter?.denominator ?? tab.beatUnit ?? 4;
  const barTicks = barStart(tab, bar + 1) - barStart(tab, bar);
  const beatTicks = 96 / denominator;
  const start = fromTick ?? barStart(tab, bar);
  const staffEnd = toTick ?? barStart(tab, bar + barCount);
  // Keep the editor's paper mounted. Only the cursor and hit targets switch
  // modes, so starting audio never rebuilds every note in the list window.
  const editable = !!onCell && !readOnly && !smoothPlayback;
  const seekOnly = smoothPlayback || readOnly;
  const NoteTarget = readOnly && !onSeek ? View : Pressable;
  const selectedTick = selected?.tick ?? selectedRest;
  const rowNotes = useMemo(
    () => staffNotes(tab.notes, start, staffEnd),
    [tab.notes, start, staffEnd]
  );
  const { eventTimes, onsets, notes, rests } = useMemo(() => {
    const times = new Set<number>();
    const entries = new Map<
      string,
      { note: TabNote; end: number; position: number; continued: boolean }
    >();
    const nextByString = new Map<number, number>();
    for (let index = rowNotes.length - 1; index >= 0; index--) {
      const note = rowNotes[index];
      const end = Math.min(
        tabTickEnd(note.tick, tabNoteDuration(note)),
        nextByString.get(note.string) ?? Number.POSITIVE_INFINITY
      );
      nextByString.set(note.string, note.tick);
      for (
        let position = Math.max(start, note.tick);
        position < Math.min(end, staffEnd);
      ) {
        const next = Math.min(end, barStart(tab, barAt(tab, position) + 1));
        times.add(position);
        entries.set(`${note.string}:${position}`, {
          note,
          end: next,
          continued:
            note.tick < position ||
            (position === start
              ? !!(incomingTies & (1 << note.string))
              : tiedFromPrevious(tab, note)),
          position
        });
        position = next;
      }
    }
    const pauses = new Map<number, TabRest>();
    for (const rest of staffRests(tab.rests, start, staffEnd) ?? []) {
      const position = Math.max(start, rest.tick);
      times.add(position);
      pauses.set(position, rest);
    }
    return {
      eventTimes: times,
      onsets: [start, ...Array.from(times).filter((t) => t > start)].sort(
        (a, b) => a - b
      ),
      notes: entries,
      rests: pauses
    };
  }, [rowNotes, tab, start, staffEnd, incomingTies]);
  const written = useMemo(() => {
    if (!notation) return [];
    const voices = new Map<number, ScoreGroup[]>();
    for (const { position, end, note } of notes.values()) {
      const voice = note.voice ?? 1;
      const groups = voices.get(voice) ?? [];
      groups.push({ start: position, end, notes: [note] });
      voices.set(voice, groups);
    }
    return [...voices.values()].flatMap((groups) =>
      sliceScoreVoice(groups.sort((a, b) => a.start - b.start)).flatMap(
        (group) => writtenScoreGroup(group, true)
      )
    );
  }, [notation, notes]);
  const baseColumns = useMemo(() => {
    const times = new Set([start]);
    for (let index = bar; barStart(tab, index) < staffEnd; index++) {
      const from = barStart(tab, index);
      const step = Math.max(
        1,
        Math.round((editable ? grid : beatAt(tab, from)) * 960)
      );
      const first =
        from * 960 +
        Math.max(0, Math.ceil(Math.round((start - from) * 960) / step)) * step;
      const stop = Math.round(
        Math.min(staffEnd, barStart(tab, index + 1)) * 960
      );
      for (let at = first; at < stop; at += step) times.add(at / 960);
    }
    eventTimes.forEach((tick) => times.add(tick));
    written.forEach((group) => times.add(group.start));
    if (editable) {
      rowNotes.forEach((note) => {
        const release = dottedNoteEnd(note);
        if (release !== undefined && release >= start && release < staffEnd)
          times.add(release);
      });
      const empty = sortedEmptyPositions(tab.emptyPositions);
      for (
        let i = tabEventOffset(empty, start),
          end = tabEventOffset(empty, staffEnd);
        i < end;
        i++
      )
        times.add(empty[i].tick);
    }
    return [...times].sort((a, b) => a - b);
  }, [
    eventTimes,
    written,
    bar,
    start,
    tab,
    editable,
    grid,
    rowNotes,
    staffEnd
  ]);
  const columns = useMemo(() => {
    // Only an off-grid insertion changes the layout. Hiding a selection on
    // Play must not replace the time axis and restart the native animation.
    if (
      !editable ||
      selectedTick === null ||
      selectedTick < start ||
      selectedTick >= staffEnd ||
      baseColumns.includes(selectedTick)
    )
      return baseColumns;
    return [...baseColumns, selectedTick].sort((a, b) => a - b);
  }, [baseColumns, editable, selectedTick, start, staffEnd]);
  const prefixWidth = bar === 0 && !compact && !reading ? 64 : 0;
  const fifths = tab.keySignature?.fifths ?? 0;
  const keySteps = (
    fifths < 0 ? [41, 44, 40, 43, 39, 42, 38] : [45, 42, 46, 43, 40, 44, 41]
  ).slice(0, Math.abs(fifths));
  const previousMeter = tab.grid?.[bar - 1];
  const showMeter =
    notation &&
    start === barStart(tab, bar) &&
    (!bar ||
      (!!previousMeter &&
        (previousMeter.numerator !== numerator ||
          previousMeter.denominator !== denominator)));
  // Use the same scale for both staves, including stems, accidentals and
  // fret text. Empty edit cells must not change the size when selected.
  const adaptive = compact && !readOnly && requestedScale === undefined;
  // Reserve the same gutter on following lines even when the meter is not repeated.
  const reserveMeter = showMeter || (adaptive && previousStart !== undefined);
  const headerWidth =
    28 + (notation ? 7 * keySteps.length + (reserveMeter ? 18 : 0) : 0);
  // A sparse or silent measure still takes its share of the time axis.
  // Fit to the busiest measure so it cannot borrow space from its neighbours.
  const density = useMemo(() => {
    if (barCount === 1) return onsets.length;
    let busiest = 0,
      cursor = 0;
    for (let i = bar; i < bar + barCount; i++) {
      const from = barStart(tab, i);
      const to = barStart(tab, i + 1);
      const first = cursor;
      while (cursor < onsets.length && onsets[cursor] < to) cursor++;
      busiest = Math.max(busiest, (cursor - first) / (to - from));
    }
    return busiest * (staffEnd - start);
  }, [bar, barCount, onsets, staffEnd, start, tab]);
  const naturalWidth = Math.max(32, headerWidth) + 17 + density * 34;
  const fit =
    adaptive && staffWidth > 0
      ? Math.min(1, Math.max(0.75, staffWidth / naturalWidth))
      : 1;
  const readingScale = requestedScale ?? fit;
  const textScale = Math.max(1, fontScale) * fit;
  const labelWidth = reading
    ? Math.max(32, headerWidth * readingScale)
    : 32 * textScale;
  const paperWidth = Math.max(
    columns.length,
    staffWidth - labelWidth - prefixWidth
  );
  const lastSymbol = useMemo(() => {
    if (!compact) return;
    const tick = written.reduce(
      (last, group) => Math.max(last, group.start),
      onsets.at(-1) ?? start
    );
    let radius = notation ? 8 * readingScale : 17 * textScale;
    for (const group of written) {
      if (group.start !== tick) continue;
      const parts = durationParts(roundTabTick(group.end - tick));
      const dots = augmentationDots(parts);
      // Beam direction is resolved later. Reserve the wider, up-stem case
      // for a second, and include the flag curve and its stroke.
      const offsets = notationPitchOffsets(
        group.notes.map(
          (note) => writtenPitch(note, tab.tuning, tab.keySignature).step
        ),
        true,
        Math.max(1, readingScale)
      );
      const voice = ((group.notes[0].voice ?? 1) - 1) * 2;
      const right = Math.max(
        (group.notes[0].tuplet?.denominator ?? parts?.denominator ?? 0) >= 8
          ? 11
          : 8,
        dots ? dotOffset(dots - 1) + dotRadius : 0
      );
      radius = Math.max(
        radius,
        Math.max(0, ...offsets.values()) + (voice + right) * readingScale
      );
    }
    if (!notesOnly && notation)
      for (const entry of notes.values())
        if (entry.position === tick)
          radius = Math.max(
            radius,
            (fretWidth(entry.note, entry.continued) * readingScale) / 2
          );
    return { tick, radius: radius + 2 };
  }, [
    compact,
    written,
    tab,
    onsets,
    start,
    notation,
    readingScale,
    textScale,
    notesOnly,
    notes
  ]);
  const spacing = useMemo(
    () =>
      smoothPlayback || editable
        ? playbackSpacing(
            baseColumns,
            staffEnd,
            paperWidth,
            tab,
            editable,
            compact && eventTimes.has(start)
              ? notation
                ? 17 * readingScale
                : 19 * textScale
              : notation
                ? 6 * readingScale
                : 0,
            lastSymbol,
            rowFraction,
            // Ignore subdivisions of the opening cell, but never reserve
            // more than half an average slot in the busiest measure.
            adaptive && editable
              ? start + Math.min(grid, barTicks, (staffEnd - start) / density)
              : undefined
          )
        : undefined,
    [
      smoothPlayback,
      editable,
      baseColumns,
      staffEnd,
      paperWidth,
      rowFraction,
      adaptive,
      grid,
      barTicks,
      density,
      tab,
      notation,
      compact,
      eventTimes,
      start,
      textScale,
      lastSymbol,
      readingScale
    ]
  );
  const timelineWidth = spacing?.width ?? paperWidth;
  const cellWidth = timelineWidth / Math.max(1, columns.length);
  const leftAt = (index: number) =>
    spacing
      ? spacing.center(columns[index]) - cellWidth / 2
      : index * cellWidth;
  const edgeAt = (index: number) => {
    if (!spacing || index <= 0 || index >= columns.length)
      return index * cellWidth;
    return (
      (spacing.center(columns[index - 1]) + spacing.center(columns[index])) / 2
    );
  };
  const nearestColumn = (x: number) => {
    if (!spacing)
      return Math.max(
        0,
        Math.min(columns.length - 1, Math.floor(x / cellWidth))
      );
    const i = Math.max(0, columnAtTick(columns, spacing.tick(x)));
    return i + 1 < columns.length && x >= edgeAt(i + 1) ? i + 1 : i;
  };
  const editingRowHeight =
    availableHeight > 0 && width > height
      ? Math.max(
          14 * textScale,
          Math.min(
            26 * textScale,
            (availableHeight - 70 * textScale) / stringOrder.length
          )
        )
      : (width > height ? 26 : 44) * textScale;
  const bareFrets = notation || plainPreview;
  const rowHeight = reading
    ? (bareFrets ? 14 : 32) * readingScale
    : dense
      ? 18 * textScale
      : compact
        ? 18 * textScale
        : editingRowHeight;
  const rowStyle = { height: rowHeight };
  // Only printed onsets constrain a divider. Insertion cells and tied
  // releases can be much closer to the bar line than the sounding notes.
  const spacedDivider = useCallback(
    (position: number) => {
      if (!spacing || position <= start) return 0;
      if (position >= staffEnd) return timelineWidth;
      const i = columnAtTick(onsets, position);
      const previous = onsets[onsets[i] === position ? i - 1 : i];
      const center = spacing.center(position);
      const prior = spacing.center(previous);
      if (adaptive && notation && barOffset(tab, position) === 0) {
        // Reserve the accidental to the left of the downbeat and the ledger
        // line to the right of the previous head, without moving either.
        const margin = 15 * readingScale + 2;
        return Math.max(
          center - margin,
          Math.min(prior + 8 * readingScale, (center + prior) / 2)
        );
      }
      return Math.max(center - spacing.center(start), (center + prior) / 2);
    },
    [
      spacing,
      start,
      staffEnd,
      timelineWidth,
      onsets,
      adaptive,
      notation,
      tab,
      readingScale
    ]
  );
  const fretWidths = useMemo(() => {
    const widths = new Map<string, number>();
    if (!compact || !spacing || notesOnly) return widths;
    for (const string of stringOrder) {
      let previous: string | undefined;
      let previousX = 0;
      for (const position of columns) {
        const key = `${string}:${position}`;
        if (!notes.has(key)) continue;
        const x = spacing.center(position);
        const measure = barAt(tab, position);
        const left = spacedDivider(barStart(tab, measure)) + 2;
        const right = spacedDivider(barStart(tab, measure + 1)) - 2;
        let room = 2 * Math.min(x - left, right - x);
        if (previous) {
          const gap = x - previousX;
          widths.set(previous, Math.min(widths.get(previous)!, gap));
          room = Math.min(room, gap);
        }
        widths.set(key, Math.max(1, Math.min(room, cellWidth)));
        previous = key;
        previousX = x;
      }
    }
    return widths;
  }, [
    compact,
    spacing,
    notesOnly,
    stringOrder,
    columns,
    notes,
    tab,
    spacedDivider,
    cellWidth
  ]);
  const stringLines = useMemo(() => {
    if (notesOnly) return [];
    const width = columns.length * cellWidth;
    return stringOrder.map((string) => {
      const spans: React.ReactElement[] = [];
      let left = 0;
      const segment = (end: number) => {
        if (left < end)
          spans.push(
            <View
              key={left}
              pointerEvents="none"
              style={[
                styles.stringSegment,
                { start: left, width: end - left, top: (rowHeight - 1) / 2 }
              ]}
            />
          );
      };
      if (bareFrets) {
        columns.forEach((position, index) => {
          const entry = notes.get(`${string}:${position}`);
          if (!entry) return;
          const gap = Math.min(
            fretWidths.get(`${string}:${position}`) ?? cellWidth,
            fretWidth(entry.note, entry.continued) * readingScale
          );
          const center = spacing?.center(position) ?? (index + 0.5) * cellWidth;
          segment(center - gap / 2);
          left = center + gap / 2;
        });
      }
      segment(width);
      return spans;
    });
  }, [
    notesOnly,
    columns,
    spacing,
    cellWidth,
    bareFrets,
    fretWidths,
    notes,
    readingScale,
    rowHeight,
    stringOrder
  ]);
  const effectRuns = useMemo(() => {
    return lineTechniques
      .map((technique) => {
        const spans: Array<{ start: number; end: number }> = [];
        rowNotes
          .filter(
            (note) =>
              note.techniques?.includes(technique) &&
              note.tick < staffEnd &&
              note.tick + tabNoteDuration(note) > start
          )
          .sort((a, b) => a.tick - b.tick)
          .forEach((note) => {
            const first = Math.max(start, note.tick);
            const last = Math.min(staffEnd, note.tick + tabNoteDuration(note));
            const previous = spans.at(-1);
            if (previous && first <= previous.end)
              previous.end = Math.max(previous.end, last);
            else spans.push({ start: first, end: last });
          });
        return { technique, spans };
      })
      .filter(({ spans }) => spans.length);
  }, [rowNotes, start, staffEnd]);
  const systemLayout = useMemo(
    () => staffLayout(tab, bar, barCount, readingScale),
    [tab, bar, barCount, readingScale]
  );
  const showAccents =
    !notation && !plainPreview && systemLayout.accents.size > 0;
  const effectHeight =
    notesOnly || plainPreview
      ? 0
      : (effectRuns.length + (showAccents ? 1 : 0)) * 16;
  const notationHeight = notation
    ? systemLayout.notationHeight
    : plainPreview
      ? durationRailLayout.notationHeight * readingScale
      : 0;
  const harmonyHeader =
    notation || (compact && !plainPreview && editable && !!tab.chords?.length);
  const chordNames = useMemo(() => {
    const names = new Map<number, string>();
    if (tab.chords) {
      const first = tabEventOffset(tab.chords, start);
      const end = tabEventOffset(tab.chords, staffEnd);
      let anchor = -1;
      for (let i = first; i < end; i++) {
        const { tick, name } = tab.chords[i];
        if (!harmonyHeader) {
          names.set(tick, name);
          continue;
        }
        // A direction over a rest or a single bass note updates the measure
        // label. Keep changes attached to separately played chords.
        const measure = Math.max(start, barStart(tab, barAt(tab, tick)));
        const at = tabEventOffset(tab.notes, tick);
        if (tab.notes[at]?.tick === tick && tab.notes[at + 1]?.tick === tick)
          anchor = tick;
        else if (anchor < measure) anchor = measure;
        names.set(anchor, name);
      }
    }
    return names;
  }, [tab, harmonyHeader, start, staffEnd]);
  const visibleRests = useMemo(() => {
    let result: StaffRest[] = [...rests.values()];
    if (!notation) return result;
    for (let index = bar; barStart(tab, index) < staffEnd; index++) {
      const from = barStart(tab, index);
      const to = barStart(tab, index + 1);
      if (
        from < start ||
        to > staffEnd ||
        written.some((group) => group.start >= from && group.start < to) ||
        result.some(
          (rest) =>
            !("implicit" in rest) &&
            rest.tick < to &&
            rest.tick + rest.duration > from
        )
      )
        continue;
      // A transcribed empty bar may already contain several automatic rests.
      result = result.filter((rest) => rest.tick < from || rest.tick >= to);
      result.push({ tick: from, duration: to - from, measure: true });
    }
    return result.sort((a, b) => a.tick - b.tick);
  }, [rests, notation, bar, tab, start, staffEnd, written]);
  const compactBarHeader = editable && notation && chordNames.size === 0;
  const barLineTop = reading
    ? (notation ? (compactBarHeader ? 4 : editable ? 12 : 16) : 20) *
      readingScale
    : (dense ? 14 : 18) * textScale;
  const stringsTop = barLineTop + notationHeight + effectHeight;
  const barLineHeight = notesOnly ? 0 : rowHeight * stringOrder.length;
  const notationSpan = 24 * readingScale;
  const showRests =
    !bareFrets && (readOnly || notes.size > 0 || rests.size > 0);
  const rhythmScale = reading ? readingScale : textScale;
  const rhythmEvents = useMemo(() => {
    if (notation)
      return written
        .map(({ start: tick, end, notes: pitches }) => {
          const duration = roundTabTick(end - tick);
          const onset = pitches.find((note) => note.tick === tick);
          return {
            tick,
            duration,
            pitches,
            voice: pitches[0].voice ?? 1,
            string: Math.min(...pitches.map((note) => note.string)),
            // An explicit tie is still selectable, but only an actual
            // attack fixes this column to the playback timeline.
            continued: !onset,
            hasAttack: pitches.some(
              (note) => notes.get(`${note.string}:${tick}`)?.continued === false
            ),
            tuplet:
              onset && duration === tabNoteDuration(onset)
                ? onset.tuplet
                : undefined
          };
        })
        .sort((a, b) => a.tick - b.tick || a.voice - b.voice);
    const events = new Map<string, RhythmEvent>();
    for (const { note, end, position } of notes.values()) {
      const duration = plainPreview
        ? end - position
        : note.tick < start
          ? Math.min(end, staffEnd) - start
          : Math.min(tabNoteDuration(note), staffEnd - note.tick);
      const voice = note.voice ?? 1;
      const key = `${position}:${voice}:${duration}`;
      const previous = events.get(key);
      events.set(key, {
        tick: position,
        duration,
        voice,
        tuplet: note.tuplet,
        continued: note.tick < position && (previous?.continued ?? true),
        string: Math.min(note.string, previous?.string ?? note.string),
        ...(plainPreview ? { pitches: [note] } : {})
      });
    }
    return [...events.values()].sort(
      (left, right) => left.tick - right.tick || left.voice - right.voice
    );
  }, [notes, notation, written, plainPreview, staffEnd, start]);
  const beamTicks =
    denominator === 8 && numerator % 3 === 0 ? beatTicks * 3 : beatTicks;
  const incompleteBars = useMemo(() => {
    if (!editable) return [];
    const first = barStart(tab, bar);
    const last = barStart(tab, bar + barCount);
    const row = {
      ...tab,
      notes: staffNotes(tab.notes, first, last),
      rests: staffRests(tab.rests, first, last)
    };
    return Array.from({ length: barCount }, (_, index) => ({
      index: bar + index,
      coverage: tabBarCoverage(row, bar + index)
    })).filter(
      ({ coverage }) =>
        coverage.covered < coverage.expected - 1 / 960 || coverage.overflow
    );
  }, [tab, bar, barCount, editable]);
  const beginRange = (
    position: number,
    noteDuration: number,
    dragging = false
  ) => {
    if (!onRange || disabled) return;
    const anchor = selectedRange?.start ?? position;
    rangeAnchor.current = dragging ? anchor : null;
    onRange({
      start: Math.min(anchor, position),
      end: Math.min(
        tablatureLength(tab),
        Math.max(
          selectedRange?.end ?? 0,
          anchor + noteDuration,
          position + noteDuration
        )
      )
    });
  };
  const pressNote = (note: TabNote) => onNote?.(note);
  const touchPoint = (event?: GestureResponderEvent) =>
    event?.nativeEvent
      ? { x: event.nativeEvent.pageX, y: event.nativeEvent.pageY }
      : undefined;
  const moveCursor = (pageX: number, pageY: number) => {
    const drag = cursorDrag.current;
    if (!drag || !onCursorMove || disabled) return;
    const index = columnAt(pageX - staffOrigin.current);
    const string = Math.max(
      0,
      Math.min(
        stringOrder[0],
        drag.cell.string - Math.round((pageY - drag.y) / rowHeight)
      )
    );
    onCursorMove({ string, tick: columns[index] });
  };
  const holdEmptyCell = useEditorEvent(
    (cell: Selection, chosen: boolean, event?: GestureResponderEvent) => {
      if (!onBarLongPress) {
        beginRange(cell.tick, grid, true);
      } else if (chosen && onCursorMove) {
        cursorDrag.current = { cell, y: event?.nativeEvent.pageY ?? 0 };
      } else {
        onBarLongPress(barAt(tab, cell.tick), touchPoint(event));
      }
    }
  );
  const moveFromCell = useEditorEvent((event: GestureResponderEvent) =>
    moveCursor(event.nativeEvent.pageX, event.nativeEvent.pageY)
  );
  const releaseCell = useCallback(() => {
    cursorDrag.current = null;
  }, []);
  const moveRange = (x: number, selecting = false) => {
    if (rangeAnchor.current === null || !onRange || disabled) return;
    const position = columns[columnAt(x)];
    if (position === undefined) return;
    const next = {
      start: Math.min(rangeAnchor.current, position),
      end: Math.min(
        staffEnd,
        Math.max(
          rangeAnchor.current + durationAt(rangeAnchor.current),
          position + durationAt(position)
        )
      )
    };
    if (
      !selecting ||
      next.start !== dragRange.current?.start ||
      next.end !== dragRange.current?.end
    ) {
      if (selecting) dragRange.current = next;
      onRange(next, selecting);
    }
  };
  const columnAt = (x: number) => nearestColumn(x - labelWidth - prefixWidth);
  const tickAtX = (x: number) => {
    if (spacing && !editable) return spacing.tick(x);
    // Editing targets span whole cells, including the area before a fret.
    const index = nearestColumn(x);
    const left = edgeAt(index);
    const fraction = Math.max(
      0,
      Math.min(1, (x - left) / (edgeAt(index + 1) - left))
    );
    return (
      columns[index] +
      fraction * ((columns[index + 1] ?? staffEnd) - columns[index])
    );
  };
  const xAtTick = (position: number) => {
    if (spacing)
      return position <= start
        ? 0
        : position >= staffEnd
          ? timelineWidth
          : spacing.center(position);
    if (position >= staffEnd) return columns.length * cellWidth;
    const index = Math.max(0, columnAtTick(columns, position));
    return (
      (index +
        (position - columns[index]) /
          ((columns[index + 1] ?? staffEnd) - columns[index])) *
      cellWidth
    );
  };
  const dividerAt = spacing ? spacedDivider : xAtTick;
  // Harmony occupies the empty header up to the next chord or bar line.
  const chordCell = (index: number) => {
    if (!harmonyHeader || !spacing || !chordNames.has(columns[index])) return;
    const left = (i: number) =>
      Math.max(0, spacing.center(columns[i]) - 6 * readingScale);
    const end = barStart(tab, barAt(tab, columns[index]) + 1);
    let next = index + 1;
    while (columns[next] < end && !chordNames.has(columns[next])) next++;
    const right =
      columns[next] < end ? left(next) : dividerAt(Math.min(end, staffEnd));
    return { left: left(index), width: Math.max(0, right - left(index)) };
  };
  const repeatMarks = (tab.repeats ?? []).flatMap(
    ({ startBar, endBar, passes }) => [
      { tick: barStart(tab, startBar), end: false, passes: undefined },
      { tick: barStart(tab, endBar + 1), end: true, passes }
    ]
  );
  if (
    pendingRepeatStart != null &&
    !tab.repeats?.some(({ startBar }) => startBar === pendingRepeatStart)
  )
    repeatMarks.push({
      tick: barStart(tab, pendingRepeatStart),
      end: false,
      passes: undefined
    });
  const visibleRepeats = repeatMarks.filter(({ tick, end }) =>
    end ? tick > start && tick <= staffEnd : tick >= start && tick < staffEnd
  );
  const repeatTicks = new Set(visibleRepeats.map(({ tick }) => tick));
  const repeatMark = ({
    tick,
    end,
    passes
  }: (typeof visibleRepeats)[number]) => {
    const width = 12 * rhythmScale;
    const label = end ? "TabRepeatEnd" : "TabRepeatStart";
    const notationTop = barLineTop + systemLayout.top;
    const tabTop = stringsTop + rowHeight / 2;
    const top = notation ? notationTop : tabTop;
    const tabSpan = barLineHeight - rowHeight;
    const countInset = passes ? 14 * rhythmScale : 0;
    return (
      <View
        pointerEvents="none"
        key={`${tick}:${label}`}
        accessible
        accessibilityLabel={
          passes
            ? `${t(label)}, ${t("TabRepeatPassValue", { count: passes })}`
            : t(label)
        }
        style={[
          styles.repeatMark,
          {
            left: Math.max(
              0,
              Math.min(
                columns.length * cellWidth - width,
                dividerAt(tick) - (end ? width : 0)
              )
            ),
            top: top - countInset,
            width,
            height:
              countInset + (notesOnly ? notationSpan : tabTop - top + tabSpan)
          }
        ]}
      >
        {!!passes && <Text style={styles.repeatPassLabel}>{passes}×</Text>}
        {notation && (
          <View style={[styles.repeatStaff, { top: countInset }]}>
            <RepeatSymbol
              end={end}
              height={notationSpan}
              staffScale={rhythmScale}
              color={palette.glass.accent}
            />
          </View>
        )}
        {!notesOnly && (
          <View
            style={[styles.repeatStaff, { top: countInset + tabTop - top }]}
          >
            <RepeatSymbol
              end={end}
              height={tabSpan}
              staffScale={rhythmScale}
              tabLines
              color={palette.glass.accent}
            />
          </View>
        )}
      </View>
    );
  };
  const playheadTop = notation
    ? barLineTop + systemLayout.top - 4 * readingScale
    : plainPreview
      ? barLineTop
      : stringsTop;
  const noteHeads = useRef<NoteHead[]>([]);
  const seekAt = (x: number, y: number) => {
    if (!onSeek || disabled) return;
    // Seeking follows the cursor through the printed note centers.
    const column = Math.max(
      0,
      Math.min(columns.length - 1, Math.floor(x / cellWidth - 0.5))
    );
    const fraction =
      Math.max(0, x / cellWidth - column - 0.5) *
      (column === columns.length - 1 ? 2 : 1);
    const tick = spacing
      ? spacing.tick(x)
      : columns[column] +
        fraction * ((columns[column + 1] ?? staffEnd) - columns[column]);
    // A sustained note can cover a whole bar. Only snap on its printed
    // head or fret, leaving the rest of its duration available to seek.
    if (notation && y < notationHeight) {
      const head = noteHeads.current.find(
        (h) => Math.hypot(h.x - x, h.y - y) <= 7 * rhythmScale
      );
      if (head) return onSeek(Math.max(start, head.note.tick));
    } else if (!notesOnly) {
      const lane =
        stringOrder[Math.floor((y + barLineTop - stringsTop) / rowHeight)];
      if (lane !== undefined) {
        const i = columnAtTick(columns, tick);
        let distance = Infinity;
        let hit: number | undefined;
        for (const index of [i, i + 1]) {
          if (index < 0 || index >= columns.length) continue;
          const at = columns[index];
          const entry = notes.get(`${lane}:${at}`);
          if (!entry) continue;
          const dx = Math.abs(
            x - (spacing?.center(at) ?? (index + 0.5) * cellWidth)
          );
          if (
            dx < distance &&
            dx <=
              Math.min(
                fretWidths.get(`${lane}:${at}`) ?? Infinity,
                fretWidth(entry.note, entry.continued) * readingScale
              ) /
                2
          ) {
            distance = dx;
            hit = at;
          }
        }
        if (hit !== undefined) return onSeek(hit);
      }
    }
    onSeek(Math.max(start, Math.min(staffEnd - 1 / 960, roundTabTick(tick))));
  };
  const targetAt = (x: number, y: number) => {
    const at = tickAtX(x);
    const targetStep =
      37 +
      (barLineTop + systemLayout.top + 24 * readingScale - y) /
        (3 * readingScale);
    const inStrings =
      !notesOnly && y >= stringsTop && y < stringsTop + barLineHeight;
    const string =
      stringOrder[
        Math.max(
          0,
          Math.min(stringOrder[0], Math.floor((y - stringsTop) / rowHeight))
        )
      ];
    const cellTick = columns[nearestColumn(x)];
    let closest: TabNote | undefined;
    let closestDistance = Infinity;
    if (notation && !inStrings) {
      for (const head of noteHeads.current) {
        const dx = (x - head.x) / ((notesOnly ? 12 : 7) * rhythmScale);
        const dy =
          (y - barLineTop - head.y) / ((notesOnly ? 10 : 6) * rhythmScale);
        const distance = dx * dx + dy * dy;
        if (distance <= 1 && distance < closestDistance) {
          closest = head.note;
          closestDistance = distance;
        }
      }
    }
    const candidates = (notesOnly ? [] : [...notes.values()])
      .filter((entry) => entry.position <= at && at < entry.end)
      .sort(
        (a, b) =>
          (notation && !inStrings
            ? Math.abs(
                writtenPitch(a.note, tab.tuning, tab.keySignature).step -
                  targetStep
              ) -
              Math.abs(
                writtenPitch(b.note, tab.tuning, tab.keySignature).step -
                  targetStep
              )
            : inStrings
              ? Math.abs(a.note.string - string) -
                Math.abs(b.note.string - string)
              : 0) ||
          b.note.tick - a.note.tick ||
          b.note.string - a.note.string
      );
    const rest = [...rests.values()].find(
      (entry) =>
        !("implicit" in entry) &&
        entry.tick <= at &&
        at < entry.tick + entry.duration
    );
    const stringEntry = inStrings
      ? notes.get(`${string}:${cellTick}`)
      : undefined;
    return {
      head: closest,
      note: inStrings
        ? stringEntry && at < stringEntry.end
          ? stringEntry.note
          : undefined
        : (closest ?? candidates[0]?.note),
      rest,
      cell: {
        string: inStrings
          ? string
          : ([selected?.string ?? stringOrder[0], ...stringOrder].find(
              (candidate) => !notes.has(`${candidate}:${cellTick}`)
            ) ?? stringOrder[0]),
        tick: cellTick
      }
    };
  };
  const pressStaff = (x: number, y: number) => {
    if (!editable || disabled) return;
    const target = targetAt(x, y);
    if (
      onSeek &&
      notation &&
      y < barLineTop + notationHeight &&
      !target.head &&
      !target.rest
    )
      seekAt(x, y - barLineTop);
    else if (target.note) pressNote(target.note);
    else if (target.rest && onRest && (notesOnly || y < stringsTop))
      onRest(target.rest);
    else onCell?.(target.cell);
  };
  const selectedEntry =
    !selectedRange && selected
      ? [...notes.values()].find(({ note }) => sameNote(selected, note))
      : undefined;
  const noteSelectionWidth = Math.min(
    cellWidth,
    notation ? 24 * readingScale : 40 * rhythmScale
  );
  const durationAt = (position: number) =>
    Math.max(
      grid,
      ...[...notes.values()]
        .filter((entry) => entry.note.tick === position)
        .map((entry) => tabNoteDuration(entry.note)),
      rests.get(position)?.duration ?? 0
    );
  const beatPosition = (position: number) =>
    Number((1 + barOffset(tab, position) / beatTicks).toFixed(2));
  const rangeCallbacks = {
    begin: (startX: number, x: number) => {
      const gridStart = labelWidth + prefixWidth;
      if (
        startX < gridStart ||
        startX >= gridStart + columns.length * cellWidth
      )
        return;
      rangeAnchor.current ??= columns[columnAt(startX)] ?? null;
      moveRange(x, true);
    },
    move: (x: number) => moveRange(x, true),
    finish: () => {
      if (dragRange.current) onRange?.(dragRange.current);
      dragRange.current = null;
      rangeAnchor.current = null;
    }
  };
  const rangeCallbacksRef = useRef(rangeCallbacks);
  rangeCallbacksRef.current = rangeCallbacks;
  const rangeEnabled = editable && !!onRange && !disabled;
  // Both gestures need the same native wrapper. Switching to AnimatedWrap
  // would unmount the entire staff, including the running playhead.
  const inactiveRange = useMemo(
    () => Gesture.Pan().runOnJS(true).enabled(false),
    []
  );
  const rangeGesture = useMemo(
    () =>
      Gesture.Pan()
        .enabled(rangeEnabled)
        .runOnJS(true)
        .activeOffsetX([-8, 8])
        .failOffsetY([-12, 12])
        .maxPointers(1)
        .onBegin(({ x }) => {
          rangeStartX.current = x;
        })
        .onStart(({ x }) => {
          if (rangeStartX.current !== null)
            rangeCallbacksRef.current.begin(rangeStartX.current, x);
        })
        .onUpdate(({ x }) => rangeCallbacksRef.current.move(x))
        .onEnd(({ x }) => rangeCallbacksRef.current.move(x))
        .onFinalize(() => {
          rangeStartX.current = null;
          rangeCallbacksRef.current.finish();
        }),
    [rangeEnabled]
  );
  const staff = (
    <View
      ref={staffElement}
      style={[styles.staff, editable && styles.editableStaff]}
      onLayout={(event) => {
        setStaffWidth(event.nativeEvent.layout.width);
        staffElement.current?.measureInWindow?.((x) => {
          staffOrigin.current = x;
        });
      }}
    >
      <View style={[styles.stringLabels, { width: labelWidth }]}>
        <View
          style={[
            styles.beatRow,
            dense && styles.denseBeats,
            { height: barLineTop }
          ]}
        />
        {notation && (
          <Svg width={labelWidth} height={notationHeight} accessible={false}>
            {Array.from({ length: 5 }, (_, line) => (
              <Path
                key={line}
                d={`M0 ${systemLayout.top + line * 6 * readingScale}H${labelWidth}`}
                stroke={palette.paper.line}
                strokeWidth={1}
              />
            ))}
            <Path
              d={bass ? bassClef : musicGlyphs.trebleClef}
              fill={palette.glass.accent}
              transform={
                bass
                  ? `translate(2 ${systemLayout.top - 4 * readingScale}) scale(${readingScale})`
                  : `translate(2 ${systemLayout.top - 5.4 * readingScale}) scale(${0.65 * readingScale})`
              }
            />
            <SvgText
              x={8 * readingScale}
              y={systemLayout.top + 38 * readingScale}
              fontSize={8 * readingScale}
              fill={palette.glass.muted}
            >
              8
            </SvgText>
            {keySteps.map((step, index) => (
              <SvgText
                key={step}
                x={(27 + index * 7) * readingScale}
                y={
                  systemLayout.top +
                  (27 - (step - 37 - (bass ? 2 : 0)) * 3) * readingScale
                }
                fontSize={13 * readingScale}
                fill={palette.glass.accent}
              >
                {fifths < 0 ? "♭" : "♯"}
              </SvgText>
            ))}
            {showMeter &&
              [numerator, denominator].map((value, index) => (
                <SvgText
                  key={index}
                  x={labelWidth - 9 * readingScale}
                  y={systemLayout.top + (11 + 12 * index) * readingScale}
                  fontSize={12 * readingScale}
                  fontWeight="bold"
                  textAnchor="middle"
                  fill={palette.glass.accent}
                >
                  {value}
                </SvgText>
              ))}
          </Svg>
        )}
        {!notation && notationHeight > 0 && (
          <View style={{ height: notationHeight }} />
        )}
        {showMeter && onMeter && (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t("TabMeter")}
            disabled={disabled}
            onPress={onMeter}
            style={[
              styles.notationMeterTarget,
              { top: barLineTop + systemLayout.top }
            ]}
          />
        )}
        {effectHeight > 0 && <View style={{ height: effectHeight }} />}
        {!notesOnly &&
          stringOrder.map((string) => (
            <View key={string} style={[styles.stringLabel, rowStyle]}>
              <Text
                numberOfLines={1}
                allowFontScaling={!reading}
                style={[
                  styles.stringName,
                  reading && {
                    fontSize: 10 * readingScale,
                    lineHeight: 12 * readingScale
                  }
                ]}
              >
                {drums
                  ? TAB_DRUMS[string].short
                  : tab.tuning
                    ? string === 5
                      ? noteNames[tab.tuning[string] % 12].toLowerCase()
                      : noteNames[tab.tuning[string] % 12]
                    : stringNames[string]}
              </Text>
            </View>
          ))}
        {showRests && <View style={{ height: 32 * rhythmScale }} />}
      </View>
      {prefixWidth > 0 && (
        <View
          style={[
            styles.staffPrefix,
            {
              width: prefixWidth,
              paddingBottom: Number(showRests) * 32 * rhythmScale
            }
          ]}
        >
          <Svg
            testID="tab-treble-clef"
            width={28}
            height={Math.min(90, barLineHeight)}
            viewBox="0 0 24 72"
            accessible={false}
          >
            <Path
              d={bass ? bassClef : musicGlyphs.trebleClef}
              fill={palette.glass.accent}
            />
          </Svg>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t("TabMeterValue", {
              beats: numerator,
              unit: denominator
            })}
            disabled={!onMeter || disabled}
            onPress={onMeter}
            style={styles.staffMeter}
          >
            <Text style={styles.staffMeterText}>
              {numerator}/{denominator}
            </Text>
          </Pressable>
        </View>
      )}
      <View
        style={rowFraction < 1 ? { width: timelineWidth } : styles.staffContent}
      >
        {visibleRepeats.map(repeatMark)}
        <View>
          {selectedEntry && (
            <View
              pointerEvents="none"
              testID={`tab-note-span-${bar}`}
              style={[
                styles.noteSelection,
                {
                  left: spacing
                    ? spacing.center(selectedEntry.position) -
                      noteSelectionWidth / 2
                    : xAtTick(selectedEntry.position) +
                      (cellWidth - noteSelectionWidth) / 2,
                  top: playheadTop,
                  width: noteSelectionWidth,
                  height: stringsTop + barLineHeight - playheadTop
                }
              ]}
            />
          )}
          {selectedRange && (
            <View
              pointerEvents="box-none"
              style={[
                StyleSheet.absoluteFillObject,
                { top: notation ? barLineTop : stringsTop }
              ]}
            >
              {columns.map((position, index) =>
                position >= selectedRange.start &&
                position < selectedRange.end ? (
                  <View
                    key={position}
                    pointerEvents="none"
                    testID={`tab-range-cell-${position}`}
                    style={[
                      styles.rangeCell,
                      {
                        left: edgeAt(index),
                        width: edgeAt(index + 1) - edgeAt(index),
                        height: barLineHeight + (notation ? notationHeight : 0)
                      }
                    ]}
                  />
                ) : null
              )}
            </View>
          )}
          <View
            style={[
              styles.beatRow,
              dense && styles.denseBeats,
              { height: barLineTop }
            ]}
          >
            {columns.map((position, index) => (
              <View
                key={position}
                style={[
                  styles.cell,
                  { width: cellWidth },
                  spacing && styles.readingCell,
                  spacing && { left: leftAt(index) },
                  chordCell(index)
                ]}
              >
                <StaffBeat
                  column={index}
                  allowFontScaling={!reading}
                  accessibilityRole={
                    (onSeek || onBarLongPress) && barOffset(tab, position) === 0
                      ? "button"
                      : undefined
                  }
                  accessibilityLabel={
                    onBarLongPress && barOffset(tab, position) === 0
                      ? t("TabBarActions", {
                          bar: barAt(tab, position) + 1
                        })
                      : onSeek && barOffset(tab, position) === 0
                        ? t("TabPracticeSeekBar", {
                            bar: barAt(tab, position) + 1
                          })
                        : undefined
                  }
                  onPress={
                    !disabled &&
                    onBarLongPress &&
                    barOffset(tab, position) === 0
                      ? (event) =>
                          onBarLongPress(
                            barAt(tab, position),
                            touchPoint(event)
                          )
                      : onSeek && barOffset(tab, position) === 0
                        ? () => onSeek(position)
                        : undefined
                  }
                  onLongPress={
                    !disabled && onBarLongPress
                      ? (event) =>
                          onBarLongPress(
                            barAt(tab, position),
                            touchPoint(event)
                          )
                      : undefined
                  }
                  numberOfLines={1}
                  style={[
                    styles.beat,
                    (reading || harmonyHeader) && {
                      fontSize: 11 * readingScale
                    },
                    harmonyHeader &&
                      spacing &&
                      chordNames.has(position) &&
                      styles.chordLabel
                  ]}
                >
                  {chordNames.get(position) ??
                    (plainPreview
                      ? ""
                      : harmonyHeader
                        ? !editable && barOffset(tab, position) === 0
                          ? barAt(tab, position) + 1
                          : ""
                        : multiBar
                          ? index === Math.floor(columns.length / 2)
                            ? bar + 1
                            : ""
                          : beatPosition(position))}
                </StaffBeat>
              </View>
            ))}
          </View>
          {(notation || plainPreview) && (
            <View style={{ height: notationHeight }}>
              <RhythmNotation
                events={rhythmEvents}
                measureEdge={dividerAt}
                incomingTies={incomingTies}
                noteHeads={noteHeads}
                columns={columns}
                spacing={spacing}
                cellWidth={cellWidth}
                beatTicks={beamTicks}
                start={start}
                end={staffEnd}
                scale={rhythmScale}
                rowHeight={rowHeight}
                notation={plainPreview ? durationRailLayout : systemLayout}
                rhythmOnly={plainPreview}
                barTicks={barTicks}
                eighthGroupTicks={
                  numerator === 4 && denominator === 4
                    ? beatTicks * 2
                    : beamTicks
                }
                tuning={tab.tuning}
                keySignature={tab.keySignature}
                rests={visibleRests}
                selectedTick={selectedTick}
                selectedNote={selected}
                selectedRange={selectedRange}
              />
            </View>
          )}
          {!notesOnly &&
            !plainPreview &&
            effectRuns.map(({ technique, spans }) => (
              <View key={technique} style={styles.effectRow}>
                {spans.map((span) => {
                  const first = Math.max(
                    0,
                    columns.findIndex((at) => at >= span.start)
                  );
                  const end = columns.findIndex((at) => at >= span.end);
                  const width = spacing
                    ? xAtTick(span.end) - xAtTick(span.start)
                    : ((end < 0 ? columns.length : end) - first) * cellWidth;
                  return (
                    <View
                      key={span.start}
                      style={[
                        styles.effectSpan,
                        {
                          left: spacing
                            ? xAtTick(span.start)
                            : first * cellWidth,
                          width
                        }
                      ]}
                    >
                      <Text style={styles.effectLabel}>
                        {technique === "palmMute" ? "P.M." : "l.r."}
                      </Text>
                      <View style={styles.effectRule} />
                    </View>
                  );
                })}
              </View>
            ))}
          {showAccents && (
            <View pointerEvents="none" style={styles.effectRow}>
              {columns.map((position, index) => {
                const accent = systemLayout.accents.get(position);
                return accent ? (
                  <Text
                    key={position}
                    testID={`tab-accent-${position}`}
                    allowFontScaling={false}
                    style={[
                      styles.noteSymbol,
                      styles.attackAccent,
                      { start: leftAt(index) + cellWidth / 2 - 9 }
                    ]}
                  >
                    {accent}
                  </Text>
                ) : null;
              })}
            </View>
          )}
          <View
            pointerEvents="none"
            style={[
              styles.barLines,
              {
                top: notation
                  ? barLineTop + systemLayout.top
                  : stringsTop + rowHeight / 2,
                height: notesOnly
                  ? notationSpan
                  : notation
                    ? stringsTop +
                      barLineHeight -
                      rowHeight / 2 -
                      barLineTop -
                      systemLayout.top
                    : barLineHeight - rowHeight
              }
            ]}
          >
            {!repeatTicks.has(start) && (
              <View style={[styles.barLine, styles.barStart]} />
            )}
            {columns.map((position, index) =>
              index > 0 &&
              !repeatTicks.has(position) &&
              (barOffset(tab, position) === 0 ||
                (!notation &&
                  (!plainPreview || drums) &&
                  barOffset(tab, position) % beatAt(tab, position) === 0)) ? (
                <View
                  key={position}
                  style={[
                    styles.barLine,
                    barOffset(tab, position) !== 0 && styles.beatLine,
                    { left: dividerAt(position) }
                  ]}
                />
              ) : null
            )}
            {!repeatTicks.has(staffEnd) && (
              <View style={[styles.barLine, styles.barEnd]} />
            )}
          </View>
          {!notesOnly &&
            stringOrder.map((string, stringIndex) => (
              <View
                key={string}
                testID={`tablature-string-${string}`}
                style={[styles.row, rowStyle]}
              >
                {stringLines[stringIndex]}
                {columns.map((position, index) => {
                  const entry = notes.get(`${string}:${position}`);
                  const note = entry?.note;
                  const continued = entry?.continued;
                  const cell = { string, tick: position };
                  const chosen = sameNote(selected, note ?? cell);
                  if (!note && editable)
                    return (
                      <EmptyStaffCell
                        stringCount={stringOrder.length}
                        key={position}
                        left={leftAt(index)}
                        drumLabel={
                          drums ? t(TAB_DRUMS[string].label) : undefined
                        }
                        string={string}
                        tick={position}
                        bar={barAt(tab, position) + 1}
                        beat={beatPosition(position)}
                        selected={chosen}
                        disabled={disabled}
                        width={cellWidth}
                        height={rowHeight}
                        onCell={onCell}
                        onHold={
                          onBarLongPress || onRange ? holdEmptyCell : undefined
                        }
                        onMove={moveFromCell}
                        onRelease={releaseCell}
                      />
                    );
                  // In reading mode blank paper has no touch or accessibility target.
                  // Position the sounding frets directly on their original columns.
                  if (!note) return null;
                  const slot =
                    fretWidths.get(`${string}:${position}`) ?? cellWidth;
                  const labelWidth = fretWidth(note, continued) * readingScale;
                  const highlighted = isScorePositionSelected(
                    position,
                    selectedTick,
                    selectedRange
                  );
                  const symbol = tabNoteSymbols({
                    ...note,
                    accent:
                      note.accent === "accent" || note.accent === "strong"
                        ? undefined
                        : note.accent,
                    techniques: note.techniques?.filter(
                      (technique) => !lineTechniques.includes(technique)
                    )
                  });
                  return (
                    <View
                      key={position}
                      style={[
                        styles.cell,
                        { width: slot },
                        styles.readingCell,
                        { start: leftAt(index) + (cellWidth - slot) / 2 }
                      ]}
                    >
                      <NoteTarget
                        accessible
                        accessibilityRole={
                          readOnly && !onSeek ? "text" : "button"
                        }
                        accessibilityLabel={`${continued ? `${t("TabContinuation")}, ` : ""}${
                          drums
                            ? t("TabDrumPosition", {
                                drum: t(
                                  TAB_DRUMS[drumLane(string, note.fret)].label
                                ),
                                bar: barAt(tab, note.tick) + 1,
                                beat: beatPosition(note.tick)
                              })
                            : t("TabNoteDescription", {
                                string: stringOrder.length - string,
                                fret: note.fret,
                                bar: barAt(tab, note.tick) + 1,
                                beat: Number(
                                  (
                                    1 +
                                    barOffset(tab, note.tick) / beatTicks
                                  ).toFixed(2)
                                )
                              })
                        }, ${t("TabDurationValue", { duration: durationLabel(tabNoteDuration(note)) })}`}
                        accessibilityState={
                          readOnly
                            ? undefined
                            : {
                                selected: chosen,
                                disabled: disabled || !onNote
                              }
                        }
                        disabled={disabled || (readOnly ? !onSeek : !onNote)}
                        onPress={
                          readOnly
                            ? onSeek
                              ? () => onSeek(position)
                              : undefined
                            : () => pressNote(note)
                        }
                        onLongPress={
                          readOnly
                            ? undefined
                            : (event) =>
                                onNoteLongPress
                                  ? onNoteLongPress(note, touchPoint(event))
                                  : beginRange(
                                      position,
                                      tabNoteDuration(note),
                                      true
                                    )
                        }
                        onTouchMove={(event) =>
                          moveCursor(
                            event.nativeEvent.pageX,
                            event.nativeEvent.pageY
                          )
                        }
                        onPressOut={() => {
                          cursorDrag.current = null;
                        }}
                        style={[
                          styles.note,
                          !compact && styles.editableCell,
                          !compact &&
                            !readOnly && { height: editingRowHeight - 2 },
                          readOnly && { height: rowHeight - 2 },
                          continued && styles.continuation,
                          !bareFrets && styles.ovalNote,
                          {
                            width: bareFrets
                              ? Math.min(slot, 22 * readingScale)
                              : readOnly
                                ? 38 * readingScale
                                : 34 * textScale,
                            height: Math.max(
                              12,
                              Math.min(rowHeight - 2, 26 * rhythmScale)
                            )
                          },
                          bareFrets && styles.notationNote,
                          bareFrets && {
                            height: rowHeight
                          }
                        ]}
                      >
                        {!bareFrets && (
                          <Svg
                            pointerEvents="none"
                            style={StyleSheet.absoluteFillObject}
                            width="100%"
                            height="100%"
                            viewBox="0 0 38 26"
                            accessible={false}
                          >
                            <Ellipse
                              testID={`tab-notehead-${position}-${string}`}
                              cx={19}
                              cy={13}
                              rx={16}
                              ry={10}
                              transform="rotate(-12 19 13)"
                              fill={
                                highlighted || tabNoteDuration(note) >= 48
                                  ? palette.paper.background
                                  : palette.glass.accent
                              }
                              stroke={palette.glass.accent}
                              strokeWidth={1.5}
                            />
                            {chosen && (
                              <Ellipse
                                cx={19}
                                cy={13}
                                rx={18}
                                ry={12}
                                fill="none"
                                stroke={palette.glass.accent}
                                strokeWidth={0.8}
                              />
                            )}
                          </Svg>
                        )}
                        {(notation || drums) && chosen && !continued && (
                          <View
                            pointerEvents="none"
                            testID={`tab-fret-focus-${position}-${string}`}
                            style={styles.fretFocus}
                          />
                        )}
                        <Text
                          allowFontScaling={!reading}
                          numberOfLines={1}
                          adjustsFontSizeToFit={
                            compact && !bareFrets && !spacing
                          }
                          style={[
                            styles.fret,
                            compact && styles.compactFret,
                            dense && styles.denseFret,
                            adaptive &&
                              !reading && {
                                fontSize: (dense ? 10 : 12) * fit,
                                lineHeight: (dense ? 12 : 14) * fit
                              },
                            reading && {
                              fontSize: (bareFrets ? 12 : 20) * readingScale,
                              lineHeight: (bareFrets ? 14 : 22) * readingScale
                            },
                            (bareFrets ||
                              (compact && spacing && !readOnly)) && {
                              width: labelWidth,
                              transform: [
                                { scaleX: Math.min(1, slot / labelWidth) }
                              ]
                            },
                            {
                              color: highlighted
                                ? palette.glass.ink
                                : bareFrets || tabNoteDuration(note) >= 48
                                  ? palette.glass.accent
                                  : palette.gold.ink
                            }
                          ]}
                        >
                          {drums && drumLane(string, note.fret) === 6
                            ? "R"
                            : drums && string === 4
                              ? "⊗"
                              : drums || note.accent === "dead"
                                ? "×"
                                : continued || note.accent === "ghost"
                                  ? `(${note.fret})`
                                  : note.fret}
                        </Text>
                        {!plainPreview && !!symbol && (
                          <Text
                            numberOfLines={1}
                            style={[styles.noteSymbol, styles.noteMark]}
                          >
                            {symbol}
                          </Text>
                        )}
                      </NoteTarget>
                    </View>
                  );
                })}
              </View>
            ))}
          {showRests && (
            <View style={[styles.row, { height: 32 * rhythmScale }]}>
              <View pointerEvents="none" style={StyleSheet.absoluteFillObject}>
                <RhythmNotation
                  events={rhythmEvents}
                  measureEdge={dividerAt}
                  columns={columns}
                  spacing={spacing}
                  cellWidth={cellWidth}
                  beatTicks={beamTicks}
                  start={start}
                  end={staffEnd}
                  scale={rhythmScale}
                  rowHeight={rowHeight}
                />
              </View>
              {columns.map((position, index) => {
                const rest = rests.get(position);
                if (spacing && !rest) return null;
                const implicit = rest && "implicit" in rest;
                const restDisabled = disabled || (implicit ? !onCell : !onRest);
                return (
                  <View
                    key={position}
                    style={[
                      styles.cell,
                      { width: cellWidth },
                      spacing && styles.readingCell,
                      spacing && { left: leftAt(index) }
                    ]}
                  >
                    {rest && (
                      <NoteTarget
                        accessible
                        accessibilityRole={readOnly ? "text" : "button"}
                        accessibilityLabel={`${rest.tick < start ? `${t("TabContinuation")}, ` : ""}${t(
                          "TabRestDescription",
                          {
                            bar: barAt(tab, rest.tick) + 1,
                            beat: Number(
                              (
                                1 +
                                barOffset(tab, rest.tick) / beatTicks
                              ).toFixed(2)
                            ),
                            duration: durationLabel(rest.duration)
                          }
                        )}`}
                        accessibilityState={
                          readOnly
                            ? undefined
                            : {
                                selected: selectedRest === rest.tick,
                                disabled: restDisabled
                              }
                        }
                        disabled={disabled || readOnly || restDisabled}
                        onPress={
                          readOnly
                            ? undefined
                            : () =>
                                implicit
                                  ? onCell?.({
                                      tick: position,
                                      string: selected?.string ?? stringOrder[0]
                                    })
                                  : onRest?.(rest)
                        }
                        onLongPress={
                          readOnly || !onRange
                            ? undefined
                            : () => beginRange(position, rest.duration)
                        }
                        style={[
                          styles.note,
                          !compact && styles.editableCell,
                          !compact &&
                            !readOnly && { height: editingRowHeight - 2 },
                          readOnly && { height: 32 * readingScale - 2 },
                          rest.tick < start && styles.continuation,
                          selectedRest === rest.tick && styles.activeNote
                        ]}
                      >
                        <MusicGlyph
                          tint={
                            selectedRest === rest.tick
                              ? palette.gold.ink
                              : palette.glass.accent
                          }
                          name={`rest${durationParts(rest.duration)?.denominator ?? 4}`}
                          selected={selectedRest === rest.tick}
                          size={22 * rhythmScale}
                        />
                      </NoteTarget>
                    )}
                  </View>
                );
              })}
            </View>
          )}
          {!disabled && (editable || (seekOnly && onSeek)) && (
            <StaffTarget
              accessible={false}
              bar={bar}
              playback={seekOnly}
              seek={seekAt}
              onPress={(event) => {
                const { locationX, locationY } = event.nativeEvent;
                if (choosingBarRange) {
                  onBarLongPress?.(
                    Math.floor(tickAtX(locationX) / barTicks),
                    touchPoint(event)
                  );
                } else pressStaff(locationX, locationY + barLineTop);
              }}
              onLongPress={(event) => {
                if (choosingBarRange) {
                  onBarLongPress?.(
                    Math.floor(tickAtX(event.nativeEvent.locationX) / barTicks),
                    touchPoint(event)
                  );
                  return;
                }
                const target = targetAt(
                  event.nativeEvent.locationX,
                  event.nativeEvent.locationY + barLineTop
                );
                if (target.note) {
                  if (onNoteLongPress)
                    onNoteLongPress(target.note, touchPoint(event));
                  else
                    beginRange(
                      target.note.tick,
                      tabNoteDuration(target.note),
                      true
                    );
                } else if (target.rest)
                  beginRange(target.rest.tick, target.rest.duration, true);
                else if (sameNote(selected, target.cell) && onCursorMove)
                  cursorDrag.current = {
                    cell: target.cell,
                    y: event.nativeEvent.pageY
                  };
                else
                  onBarLongPress?.(
                    barAt(tab, target.cell.tick),
                    touchPoint(event)
                  );
              }}
              onTouchMove={(event) =>
                moveCursor(event.nativeEvent.pageX, event.nativeEvent.pageY)
              }
              onPressOut={() => {
                cursorDrag.current = null;
              }}
              style={[
                styles.columnTarget,
                choosingBarRange && styles.barRangeTarget,
                {
                  top: barLineTop,
                  height:
                    stringsTop +
                    barLineHeight +
                    Number(showRests) * 32 * rhythmScale -
                    barLineTop
                }
              ]}
            />
          )}
          {selectedRange && rangeEnabled && !choosingBarRange && (
            <View
              pointerEvents="box-none"
              style={StyleSheet.absoluteFillObject}
            >
              {[
                {
                  key: "start",
                  tick: selectedRange.start,
                  anchor: selectedRange.end - grid,
                  label: "TabSelectionStart"
                },
                {
                  key: "end",
                  tick: selectedRange.end,
                  anchor: selectedRange.start,
                  label: "TabSelectionEnd"
                }
              ]
                .filter(
                  (handle) => handle.tick >= start && handle.tick <= staffEnd
                )
                .map((handle) => {
                  const index =
                    handle.tick === staffEnd
                      ? columns.length
                      : Math.max(
                          0,
                          columns.findIndex((at) => at >= handle.tick)
                        );
                  return (
                    <Pressable
                      key={handle.key}
                      accessibilityRole="button"
                      accessibilityLabel={t(handle.label)}
                      onPressIn={() => {
                        rangeAnchor.current = handle.anchor;
                      }}
                      onTouchMove={(event) =>
                        moveRange(event.nativeEvent.pageX - staffOrigin.current)
                      }
                      onPressOut={() => {
                        rangeAnchor.current = null;
                      }}
                      style={[
                        styles.rangeHandle,
                        {
                          left: edgeAt(index) - 18,
                          top: stringsTop + barLineHeight - 18
                        }
                      ]}
                    >
                      <View style={styles.rangeHandleDot} />
                    </Pressable>
                  );
                })}
            </View>
          )}
          <StaffCursor
            initialTick={initialTick}
            positionSource={positionSource}
            columns={columns}
            spacing={spacing}
            smooth={smoothPlayback}
            onPosition={onPlayheadPosition}
            cellWidth={cellWidth}
            end={staffEnd}
            top={playheadTop}
            height={
              notation
                ? stringsTop +
                  barLineHeight -
                  barLineTop -
                  systemLayout.top +
                  4 * readingScale
                : stringsTop -
                  playheadTop +
                  barLineHeight +
                  Number(showRests) * 32 * rhythmScale
            }
            bar={bar}
            onGrab={
              onCursorMove && !disabled && !choosingBarRange
                ? (tick, y) => {
                    cursorDrag.current = {
                      cell: selected ?? { string: stringOrder[0], tick },
                      y
                    };
                  }
                : undefined
            }
            onTap={
              notation
                ? (x, y) => {
                    const note = targetAt(x, y).note;
                    if (note) pressNote(note);
                  }
                : undefined
            }
            onMove={moveCursor}
            onRelease={() => {
              cursorDrag.current = null;
            }}
          />
          {!!incompleteBars.length && (
            <View style={styles.durationWarnings}>
              {incompleteBars.map(({ index, coverage }) => {
                const left = dividerAt(Math.max(start, barStart(tab, index)));
                const right = dividerAt(
                  Math.min(staffEnd, barStart(tab, index + 1))
                );
                return (
                  <View
                    key={index}
                    testID={`tab-invalid-duration-${index}`}
                    accessibilityLabel={t("TabInvalidDuration", {
                      actual: Number((coverage.covered / beatTicks).toFixed(2)),
                      expected: coverage.expected / beatTicks
                    })}
                    style={[
                      styles.invalidDuration,
                      { left: left + 2, width: Math.max(0, right - left - 4) }
                    ]}
                  >
                    <Text style={styles.invalidDurationText}>
                      {Number((coverage.covered / beatTicks).toFixed(2))}/
                      {numerator}
                      {coverage.overflow ? "+" : ""}
                    </Text>
                  </View>
                );
              })}
            </View>
          )}
        </View>
      </View>
    </View>
  );
  return (
    <StaffCursorScope
      prepareFrom={
        previousStart === undefined
          ? undefined
          : Math.max(previousStart, start - beatTicks)
      }
      onsets={onsets}
      playback={smoothPlayback}
      tick={initialTick}
      positionSource={positionSource}
      columns={columns}
      start={start}
      end={staffEnd}
    >
      <MovingStaffCursor.Consumer>
        {(moving) => (
          <GestureDetector gesture={moving ? inactiveRange : rangeGesture}>
            {staff}
          </GestureDetector>
        )}
      </MovingStaffCursor.Consumer>
    </StaffCursorScope>
  );
});

export function tablatureRows(
  tab: Tablature,
  width: number,
  grid = tabBeatTicks(tab)
) {
  const rows = indexStaffRows(tab, width, grid);
  return Array.from({ length: rows.count }, (_, index) => rows.get(index));
}

type StaffProps = React.ComponentProps<typeof TablatureStaff>;

// Whole surrounding bars determine ledger-line height and duration warnings, including
// for a dense bar divided across multiple rows. Preserve notes ringing in from earlier bars.
function staffDocument(
  tab: Tablature,
  bar: number,
  count: number,
  totalBars: number
): Tablature {
  const start = barStart(tab, bar),
    end = barStart(tab, bar + count);
  const empty = sortedEmptyPositions(tab.emptyPositions);
  return {
    version: tab.version,
    tempo: tab.tempo,
    grid: tab.grid,
    sourceTempo: tab.sourceTempo,
    beatsPerBar: tab.beatsPerBar,
    beatUnit: tab.beatUnit,
    barCount: totalBars,
    instrument: tab.instrument,
    keySignature: tab.keySignature,
    tuning: tab.tuning,
    repeats: tab.repeats,
    notes: staffNotes(tab.notes, start, end),
    rests: staffRests(tab.rests, start, end),
    emptyPositions:
      tab.emptyPositions &&
      empty.slice(tabEventOffset(empty, start), tabEventOffset(empty, end)),
    chords: tab.chords?.slice(
      tabEventOffset(tab.chords, start),
      tabEventOffset(tab.chords, end)
    )
  };
}

function ScoreStaff({
  tab,
  totalBars,
  ...props
}: StaffProps & { totalBars: number }) {
  const { bar, barCount = 1 } = props;
  const document = useMemo(() => {
    const local = staffDocument(tab, bar, barCount, totalBars);
    // Normalization recreates note objects even when editing a different bar.
    // A score may have hundreds of measures. The grid is shared by all rows.
    const { grid, ...row } = local;
    return { local, grid, key: JSON.stringify(row) };
  }, [tab, bar, barCount, totalBars]);
  const committed = useRef(document);
  const stable =
    committed.current.grid === document.grid &&
    committed.current.key === document.key
      ? committed.current
      : document;
  useLayoutEffect(() => {
    committed.current = stable;
  }, [stable]);
  return <TablatureStaff {...props} tab={stable.local} />;
}

export function TablatureBar(props: StaffProps & { scoreBars?: number }) {
  return <MemoizedBar {...props} />;
}

const MemoizedBar = React.memo(function Bar({
  scoreBars,
  tab,
  ...props
}: StaffProps & { scoreBars?: number }) {
  const display = staffScore(tab);
  // Resolve incoming explicit ties before ScoreStaff slices away the previous bar.
  const start = props.fromTick ?? barStart(tab, props.bar);
  const incomingTies = useMemo(() => {
    if (start <= 0) return 0;
    let mask = 0;
    for (
      let i = tabEventOffset(tab.notes, start);
      tab.notes[i]?.tick === start;
      i++
    ) {
      const note = tab.notes[i];
      if (tiedFromPrevious(tab, note)) mask |= 1 << note.string;
    }
    return mask;
  }, [tab, start]);
  return scoreBars === undefined ? (
    <TablatureStaff {...props} incomingTies={incomingTies} tab={display} />
  ) : (
    <ScoreStaff
      {...props}
      incomingTies={incomingTies}
      tab={display}
      totalBars={scoreBars}
    />
  );
});

export function TablaturePanel({
  transport: scoreTransport,
  title,
  dirty,
  expanded,
  disabled = false,
  onToggle,
  onOpen,
  onSave,
  onRecord,
  onPractice,
  standalone = false,
  visible = true,
  onClose
}: {
  transport: Transport;
  title?: string;
  dirty: boolean;
  expanded: boolean;
  disabled?: boolean;
  onToggle: () => void;
  onOpen: () => void;
  onSave: () => void;
  onRecord: (track?: number) => void;
  onPractice?: () => void;
  standalone?: boolean;
  visible?: boolean;
  onClose?: () => void;
}) {
  const { t } = useTranslation();
  const { width, height } = useWindowDimensions();
  const { bottom } = useSafeAreaInsets();
  const narrow = width < 600;
  const dense = height < 700 || width > height;
  const score = scoreTransport.tab;
  const [selectedTrack, setSelectedTrack] = useState(0);
  const [trackMenuOpen, setTrackMenuOpen] = useState(false);
  const [trackPickerStep, setTrackPickerStep] = useState<
    "tracks" | "instrument"
  >("tracks");
  const [footerHeight, setFooterHeight] = useState(49);
  const [footerWidth, setFooterWidth] = useState(0);
  const [footerTrackWidth, setFooterTrackWidth] = useState(88);
  // Three playback buttons and their two gaps. Reserve the measured width
  // of the track controls because the track number scales with system text.
  const footerAvailable = (footerWidth || width) - 12;
  const inlineTempoWidth = Math.floor(
    footerAvailable - 116 - footerTrackWidth - 8
  );
  const splitFooter = inlineTempoWidth < 86;
  const footerTempoWidth = Math.min(
    116,
    splitFooter ? footerAvailable - footerTrackWidth - 4 : inlineTempoWidth
  );
  const trackIndex = Math.min(selectedTrack, score.tracks?.length ?? 0);
  // Reuse each displayed part during playback. A mix toggle changes only
  // routing, so its score layout and inferred rests stay valid.
  const playingParts = useMemo(() => new Map<number, Tablature>(), []);
  const playingScore = scoreTransport.status === "playing";
  const tab = useMemo(() => {
    if (!score.tracks?.length) return score;
    const next = tablatureTrack(score, trackIndex);
    if (!playingScore) return next;
    const previous = playingParts.get(trackIndex);
    if (
      previous &&
      (Object.keys({ ...previous, ...next }) as (keyof Tablature)[]).every(
        (key) =>
          key === "muted" || key === "solo" || previous[key] === next[key]
      )
    )
      return previous;
    return next;
  }, [score, trackIndex, playingParts, playingScore]);
  useLayoutEffect(() => {
    if (scoreTransport.status === "playing") playingParts.set(trackIndex, tab);
    else playingParts.clear();
  }, [playingParts, scoreTransport.status, trackIndex, tab]);
  const drums = tab.instrument === "drums";
  const bass = tab.instrument === "bass";
  const stringOrder = bass ? bassOrder : guitarOrder;
  const transport = {
    ...scoreTransport,
    tab,
    setTab: (next: Tablature) =>
      scoreTransport.setTab(replaceTablatureTrack(score, trackIndex, next)),
    commitEditorTab: scoreTransport.commitEditorTab
      ? (next: Tablature) => {
          const applied = scoreTransport.commitEditorTab?.(
            replaceTablatureTrack(score, trackIndex, next)
          );
          return applied ? tablatureTrack(applied, trackIndex) : undefined;
        }
      : undefined
  };
  const { status, range, releasePlayPress } = transport;
  useEffect(
    () => (visible ? releasePlayPress : undefined),
    [visible, releasePlayPress]
  );

  const [full, setFull] = useState(standalone);
  const playbackBar = useTablaturePosition(
    full ? { tick: -1 } : transport,
    (tick) => (full ? -1 : barAt(tab, tick))
  );
  const [scoreMode, setScoreMode] =
    useState<(typeof scoreModes)[number]["key"]>("combined");
  const [barsPerRow, setBarsPerRow] = useState(2);
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState(false);
  const exportInFlight = useRef<AbortController | null>(null);
  const exportSurface = !visible
    ? null
    : full
      ? "full"
      : expanded
        ? "inline"
        : null;
  useEffect(() => () => exportInFlight.current?.abort(), [exportSurface]);
  const [repeatStart, setRepeatStart] = useState<number | null>(null);
  const [repeatPassStart, setRepeatPassStart] = useState<number | null>(null);
  const [customTuplet, setCustomTuplet] = useState<{
    actual: number;
    normal: number;
  } | null>(null);
  const [actionsMenuOpen, setActionsMenuOpen] = useState(false);
  const [menuPosition, setMenuPosition] = useState({ top: 0, right: 12 });
  const [editorSection, setEditorSection] = useState<
    "score" | "bars" | "meter"
  >("score");
  // The standalone panel remounts while the transport retains its playhead.
  const [page, setPage] = useState(() =>
    standalone
      ? barAt(tab, transport.positionSource?.getSnapshot() ?? transport.tick)
      : 0
  );
  const [selectedBar, setSelectedBar] = useState<number | null>(null);
  const [barRangeAnchor, setBarRangeAnchor] = useState<number | null>(null);
  const [lastSelectedBar, setLastSelectedBar] = useState<number | null>(null);
  const [copiedBars, setBarClipboard] = useState<TabBarClipboard | null>(null);
  const barClipboard =
    copiedBars?.instrument === tab.instrument ? copiedBars : null;
  const [selection, setSelection] = useState<Selection | null>(() => ({
    string: stringOrder[0],
    tick: barStart(tab, page)
  }));
  const [restSelection, setRestSelection] = useState<number | null>(null);
  const [insertDuration, setInsertDuration] = useState(24);
  const [editError, setEditError] = useState<string | null>(null);
  const [insertSettings, setInsertSettings] = useState<NoteSettings>({});
  const [copiedNotes, setNoteClipboard] = useState<TabBarClipboard | null>(
    null
  );
  const noteClipboard =
    copiedNotes?.instrument === tab.instrument ? copiedNotes : null;
  const [noteRange, setNoteRange] = useState<{
    start: number;
    end: number;
  } | null>(null);
  const [contextVisible, setContextVisible] = useState(false);
  const [contextPosition, setContextPosition] = useState({
    top: 120,
    left: 12
  });
  const editorList = useRef<VirtualizedList<StaffRow>>(null);
  const visibleStaffRows = useRef(new Set<number>());
  const [editorListStart, setEditorListStart] = useState(0);
  const editorWindowStart = useRef(0);
  const pendingWindowAlignment = useRef<number | null>(null);
  const editorLayoutFrame = useRef<number | undefined>(undefined);
  const cancelWindowAlignment = useCallback(() => {
    pendingWindowAlignment.current = null;
    if (editorLayoutFrame.current !== undefined)
      cancelAnimationFrame(editorLayoutFrame.current);
    editorLayoutFrame.current = undefined;
  }, []);
  useEffect(() => cancelWindowAlignment, [cancelWindowAlignment]);
  const openEditorWindow = useCallback(
    (index: number) => {
      cancelWindowAlignment();
      visibleStaffRows.current.clear();
      editorWindowStart.current = index;
      pendingWindowAlignment.current = index > 0 ? index : null;
      setEditorListStart(index);
    },
    [cancelWindowAlignment]
  );
  const getEditorList = useCallback(() => editorList.current, []);
  const getEditorRowCount = useCallback(() => {
    const listProps = editorList.current?.props;
    return listProps?.getItemCount?.(listProps.data) ?? 0;
  }, []);
  const {
    scroll: jumpToRow,
    cancel: cancelRowJump,
    onScrollToIndexFailed
  } = useListJump(getEditorList, getEditorRowCount);
  const stopAlignmentAtVisibleRow = useCallback(
    ({ viewableItems }: { viewableItems: ViewToken[] }) => {
      visibleStaffRows.current = new Set(
        viewableItems.flatMap(({ index, isViewable }) =>
          index !== null && isViewable ? [index] : []
        )
      );
      const target = pendingWindowAlignment.current;
      if (target === null || !visibleStaffRows.current.has(target)) return;
      cancelWindowAlignment();
      cancelRowJump();
    },
    [cancelWindowAlignment, cancelRowJump]
  );
  const alignEditorWindow = () => {
    const index = pendingWindowAlignment.current;
    if (index === null || editorLayoutFrame.current !== undefined) return;
    const list = editorList.current;
    // A distant initial index can be laid out before its leading spacer.
    // Retry against the mounted list after native content layout updates.
    editorLayoutFrame.current = requestAnimationFrame(() => {
      editorLayoutFrame.current = undefined;
      if (
        pendingWindowAlignment.current !== index ||
        editorList.current !== list
      )
        return;
      jumpToRow({ index, animated: false, viewPosition: 0.25 });
    });
  };
  const handleEditorJumpFailure = (failure: {
    index: number;
    highestMeasuredFrameIndex: number;
    averageItemLength: number;
  }) => {
    const { index, highestMeasuredFrameIndex } = failure;
    // The native list clamps the tail spacer to measured rows. Render a new
    // window at a distant target instead of scrolling to that spacer repeatedly.
    if (
      index - highestMeasuredFrameIndex > editorInitialRows &&
      index !== editorListStart &&
      index < getEditorRowCount()
    ) {
      cancelRowJump();
      openEditorWindow(index);
      return;
    }
    onScrollToIndexFailed(failure);
  };
  const manualScrollUntil = useRef(0);
  const [resumeScrollAt, setResumeScrollAt] = useState(0);
  const beginManualScroll = () => {
    manualScrollUntil.current = Infinity;
    setResumeScrollAt(0);
  };
  const endManualScroll = () => {
    const deadline = Date.now() + 1500;
    manualScrollUntil.current = deadline;
    setResumeScrollAt(deadline);
  };
  const [recentFrets, setRecentFrets] = useState<number[]>([]);
  const [meterChoice, setMeterChoice] = useState<[number, 2 | 4 | 8]>([
    tab.beatsPerBar,
    tab.beatUnit ?? 4
  ]);
  const [meterError, setMeterError] = useState<string | null>(null);
  const [keypadExpanded, setKeypadExpanded] = useState(false);
  // Subdivide empty cells only during entry. Keep the chosen duration for the next note.
  const grid = keypadExpanded ? Math.min(24, insertDuration) : 24;
  const [keypadMode, setKeypadMode] = useState<TablatureKeypadMode>("frets");
  const [entryWorkspaceHeight, setEntryWorkspaceHeight] = useState(0);
  const sideBySideKeypad = keypadExpanded && width > height && height < 480;
  const [listWidth, setListWidth] = useState(0);
  const editorWidth =
    listWidth || (sideBySideKeypad ? width * 0.56 - 16 : width);
  const [pitchOctave, setPitchOctave] = useState(4);
  const [pitchAlter, setPitchAlter] = useState<"sharp" | "flat" | "natural">(
    "natural"
  );
  const fretInput = useRef<{
    string: number;
    tick: number;
    fret: number;
    time: number;
  } | null>(null);
  const length = useMemo(() => tablatureLength(score), [score]);
  const bars = measureCount(tab, length);
  const bar = Math.max(0, Math.min(page, bars - 1));
  const recording = status === "recording";
  const countingIn = status === "countingIn";
  const recordPending = countingIn && transport.countIn?.target === "record";
  const controlsLocked =
    disabled || recording || countingIn || status === "preparing";
  const readOnly = controlsLocked || status === "playing";
  useEffect(() => {
    if (readOnly || (selectedBar !== null && selectedBar >= bars))
      setSelectedBar(null);
    if (readOnly || (barRangeAnchor !== null && barRangeAnchor >= bars))
      setBarRangeAnchor(null);
  }, [readOnly, selectedBar, barRangeAnchor, bars]);
  const { preview, cancelPreview, primePreview } = useTablaturePreview(
    visible && !readOnly && (full || expanded),
    tab.tempo,
    tab.tuning,
    tab.instrument
  );
  useLayoutEffect(() => {
    if (selectedTrack === trackIndex) return;
    setSelectedTrack(trackIndex);
    setSelection((prev) =>
      prev && prev.string > stringOrder[0]
        ? { ...prev, string: stringOrder[0] }
        : prev
    );
    setRestSelection(null);
    setNoteRange(null);
    setSelectedBar(null);
    setBarRangeAnchor(null);
    setContextVisible(false);
    setKeypadExpanded(false);
    fretInput.current = null;
    cancelPreview();
  }, [trackIndex, selectedTrack, cancelPreview, stringOrder]);
  const moving = status === "playing" || recording;
  const wasMoving = useRef(false);
  const sounding = status === "playing" || status === "preparing" || countingIn;
  const hasEvents = tab.notes.length > 0 || !!tab.rests?.length;
  const scoreHasEvents = tablatureHasEvents(score);
  const primePlay = transport.primePlay;
  useEffect(() => {
    if (!visible || !full || !scoreHasEvents || status !== "idle") return;
    // Once the score has painted, warm its opening samples ahead of Play.
    const timer = setTimeout(() => primePlay?.(), 250);
    return () => clearTimeout(timer);
  }, [visible, full, score, scoreHasEvents, status, primePlay]);
  const chordAt = (notes: TabNote[], at: number) =>
    notes.slice(tabEventOffset(notes, at), tabEventOffset(notes, at, true));
  const fingeringNotes = useMemo(() => {
    if (!selection) return [];
    const start = tabEventOffset(tab.notes, selection.tick);
    return tab.notes.slice(
      start,
      tabEventOffset(tab.notes, selection.tick, true)
    );
  }, [tab.notes, selection]);
  const selected = fingeringNotes.find((note) => sameNote(selection, note));
  const restTick = restSelection ?? selection?.tick;
  const rests = tab.rests;
  const restAtCursor =
    !selected && rests && restTick !== undefined
      ? rests[tabEventOffset(rests, restTick)]
      : undefined;
  const selectedRest =
    restAtCursor?.tick === restTick ? restAtCursor : undefined;
  const selectedRestEnd =
    selectedRest && tabTickEnd(selectedRest.tick, selectedRest.duration);
  const cursor = selection ?? {
    string: stringOrder[0],
    tick: restSelection ?? barStart(tab, bar)
  };
  const emptyPositions = sortedEmptyPositions(tab.emptyPositions);
  const emptyDuration = emptyPositions
    .slice(
      tabEventOffset(emptyPositions, cursor.tick),
      tabEventOffset(emptyPositions, cursor.tick, true)
    )
    .find((entry) => sameNote(cursor, entry))?.duration;
  const duration = selected
    ? tabNoteDuration(selected)
    : ((restSelection !== null ? selectedRest?.duration : undefined) ??
      emptyDuration ??
      insertDuration);
  const parts = durationParts(duration);
  const position = selectedRest?.tick ?? cursor.tick;
  useEffect(() => {
    // Pause captures the live clock, which can cross a bar since the last frame.
    if (!moving && wasMoving.current)
      setPage(
        barAt(tab, transport.positionSource?.getSnapshot() ?? transport.tick)
      );
    else if (moving && !full) setPage(playbackBar);
    wasMoving.current = moving;
  }, [
    full,
    moving,
    playbackBar,
    tab,
    transport.positionSource,
    transport.tick
  ]);
  // Playback and rewind may change the page without moving the edit selection.
  // When editing resumes, every action must target the visible bar.
  useEffect(() => {
    if (moving) return;
    const selectedAt = selection?.tick ?? restSelection;
    const start = barStart(tab, bar);
    if (
      selectedAt !== null &&
      (selectedAt < start || selectedAt >= barStart(tab, bar + 1))
    ) {
      setSelection({
        string: selection?.string ?? stringOrder[0],
        tick: start
      });
      setRestSelection(null);
    }
  }, [bar, tab, moving, selection, restSelection, stringOrder]);
  // A loaded shorter document must never leave insertion aimed outside its page.
  useEffect(() => {
    if (selection && selection.tick >= length)
      setSelection({
        ...selection,
        tick: roundTabTick(Math.max(0, length - grid))
      });
    if (restSelection !== null && restSelection >= length)
      setRestSelection(null);
  }, [length, selection, restSelection, grid]);
  const selectNote = (note: TabNote) => {
    setSelectedBar(null);
    setNoteRange(null);
    transport.setRange(null);
    setContextVisible(false);
    setInsertDuration(tabNoteDuration(note));
    setPitchOctave(writtenPitch(note, tab.tuning, tab.keySignature).octave);
    fretInput.current = null;
    if (readOnly) return;
    transport.pause();
    setSelection(note);
    transport.seek(note.tick);
    if (!keypadExpanded) setKeypadMode("frets");
    setKeypadExpanded(true);
    setRestSelection(null);
    setPage(barAt(tab, note.tick));
    setEditError(null);
    preview(chordAt(tab.notes, note.tick));
  };
  const selectCell = (cell: Selection) => {
    setSelectedBar(null);
    setNoteRange(null);
    transport.setRange(null);
    setContextVisible(false);
    fretInput.current = null;
    if (readOnly) return;
    cancelPreview();
    transport.pause();
    let at = roundTabTick(cell.tick);
    if (
      !drums &&
      !chordAt(tab.notes, at).some((note) => note.string === cell.string)
    )
      at = reservedDottedEnd(tab.notes, { ...cell, tick: at });
    if (at >= barStart(tab, TAB_MAX_BARS)) {
      setEditError("TabEditLimit");
      return;
    }
    if (
      at >= length &&
      !edit((finish) => insertTabBar(tab, bars, undefined, finish))
    )
      return;
    setSelection({ ...cell, tick: at });
    transport.seek(at);
    if (!keypadExpanded) setKeypadMode("frets");
    setKeypadExpanded(true);
    setPage(barAt(tab, at));
    setRestSelection(null);
    setEditError(null);
  };
  const selectRest = (rest: TabRest) => {
    setSelectedBar(null);
    setNoteRange(null);
    transport.setRange(null);
    setContextVisible(false);
    fretInput.current = null;
    if (readOnly) return;
    cancelPreview();
    transport.pause();
    setSelection({ string: cursor.string, tick: rest.tick });
    transport.seek(rest.tick);
    setRestSelection(rest.tick);
    if (!keypadExpanded) setKeypadMode("frets");
    setKeypadExpanded(true);
    setPage(barAt(tab, rest.tick));
    setEditError(null);
  };
  const closeEditor = () => {
    openEditorWindow(0);
    setTrackMenuOpen(false);
    setBarRangeAnchor(null);
    setKeypadExpanded(false);
    setContextVisible(false);
    setSelectedBar(null);
    setActionsMenuOpen(false);
    cancelPreview();
    setFull(false);
    if (standalone) onClose?.();
  };
  const showEditor = (note?: TabNote) => {
    if (readOnly) return;
    transport.pause();
    if (note) selectNote(note);
    setEditorSection("score");
    setEditError(null);
    setFull(true);
  };
  const apply = (result: TabEditResult) => {
    if (readOnly) return false;
    if (result.error) {
      setEditError(result.error);
      return false;
    }
    if (!result.tab || transport.setTab(result.tab) === false) {
      setEditError("TabInvalidData");
      return false;
    }
    setEditError(null);
    return true;
  };
  const edit = (command: (finish: FinishTabEdit) => TabEditResult) => {
    if (readOnly) return;
    if (!transport.commitEditorTab) {
      const result = command(normalizeTablature);
      return apply(result) ? result.tab : undefined;
    }
    const result = command(transport.commitEditorTab);
    setEditError(result.error ?? null);
    return result.tab;
  };
  const changeAccidental = (accidental: TabAccidental) => {
    if (!selected) return;
    const pitch = writtenPitch(selected, tab.tuning, tab.keySignature);
    const fret = selected.fret + accidentalAlter[accidental] - pitch.alter;
    if (fret < 0 || fret > 24) {
      setEditError("TabAccidentalOutsideFretboard");
      return;
    }
    const note = { ...selected, fret, accidental };
    if (edit((finish) => putTabNote(tab, note, selected, finish))) {
      transport.seek(note.tick);
      preview([note]);
    }
  };
  const insertChord = (name: string) => {
    const tuning = tab.tuning ?? TAB_TUNING;
    const frets = scoreChordFrets(name, tuning);
    if (!frets) {
      setEditError("TabAccidentalOutsideFretboard");
      return;
    }
    const entry = frets.flatMap((fret, string) =>
      fret === null ? [] : [{ fret, string, tick: position, duration }]
    );
    if (edit((finish) => putScoreEvents(tab, entry, name, finish))) {
      setSelection(entry.at(-1) ?? null);
      setRestSelection(null);
      transport.seek(position);
      setKeypadMode("frets");
      preview(entry);
    }
  };
  const insertScale = (
    key: TabKey,
    form: "major" | "natural" | "harmonic" | "melodic"
  ) => {
    const tonic =
      (((7 * key.fifths + (key.mode === "minor" ? 9 : 0)) % 12) + 12) % 12;
    const base = bass ? 33 : 45;
    const scaleStart = base + ((tonic - (base % 12) + 12) % 12);
    const tuning = tab.tuning ?? TAB_TUNING;
    const sequence = {
      major: [0, 2, 4, 5, 7, 9, 11, 12],
      natural: [0, 2, 3, 5, 7, 8, 10, 12],
      harmonic: [0, 2, 3, 5, 7, 8, 11, 12],
      melodic: [0, 2, 3, 5, 7, 9, 11, 12]
    }[form];
    const notes = sequence.flatMap((step, index) => {
      const midi = scaleStart + step;
      const string = stringOrder.find(
        (candidate) =>
          midi >= tuning[candidate] && midi - tuning[candidate] <= 24
      );
      return string === undefined
        ? []
        : [
            {
              string,
              fret: midi - tuning[string],
              tick: roundTabTick(position + index * duration),
              duration
            }
          ];
    });
    if (notes.length !== sequence.length) {
      setEditError("TabAccidentalOutsideFretboard");
      return;
    }
    if (
      edit((finish) =>
        putScoreEvents({ ...tab, keySignature: key }, notes, undefined, finish)
      )
    ) {
      setSelection(notes[0]);
      setRestSelection(null);
      transport.seek(position);
      setKeypadMode("frets");
    }
  };
  const addRepeat = (startBar: number, endBar: number) => {
    if (
      endBar < startBar ||
      tab.repeats?.some(
        (repeat) => repeat.startBar <= endBar && startBar <= repeat.endBar
      )
    ) {
      setEditError("TabRepeatOverlap");
      return false;
    }
    const added = apply({
      tab: { ...tab, repeats: [...(tab.repeats ?? []), { startBar, endBar }] }
    });
    if (added) transport.seek(position);
    return added;
  };
  // Dragging a range only changes its bounds. Materialize notes when an
  // edit needs them, using the same half-open interval as copyTabSelection.
  const scopedNotes = () =>
    noteRange
      ? tab.notes.slice(
          tabEventOffset(tab.notes, noteRange.start),
          tabEventOffset(tab.notes, noteRange.end)
        )
      : selected
        ? fingeringNotes
        : [];
  const hasSelection = !!(selected || selectedRest || noteRange);
  const removeSelection = (wholePosition = false) => {
    const removed =
      wholePosition || noteRange ? scopedNotes() : selected ? [selected] : [];
    if (readOnly || (!removed.length && !noteRange && !selectedRest)) return;
    cancelPreview();
    fretInput.current = null;
    if (selectedRest && !removed.length && !noteRange) {
      if (
        apply({
          tab: {
            ...tab,
            rests: (tab.rests ?? []).filter((rest) => rest !== selectedRest)
          }
        })
      ) {
        setInsertDuration(selectedRest.duration);
        setSelection({ ...cursor, tick: selectedRest.tick });
        setRestSelection(null);
      }
      return;
    }
    if (
      edit((finish) =>
        deleteTabSelection(tab, removed, noteRange ?? undefined, finish)
      )
    ) {
      setSelection(cursor);
      setRestSelection(null);
      setNoteRange(null);
      transport.setRange(null);
    }
  };
  const enterNote = (
    next: TabNote,
    previous: TabNote | null | undefined = selected
  ) => {
    if (readOnly) return false;
    const target = (tab.rests ?? []).find(
      (rest) =>
        rest.tick <= next.tick &&
        tabTickEnd(rest.tick, rest.duration) > next.tick
    );
    const end = tabTickEnd(next.tick, tabNoteDuration(next));
    const rests = (tab.rests ?? []).flatMap((rest) =>
      rest !== target
        ? [rest]
        : [
            ...(rest.tick < next.tick
              ? [
                  {
                    tick: rest.tick,
                    duration: roundTabTick(next.tick - rest.tick)
                  }
                ]
              : []),
            ...(tabTickEnd(rest.tick, rest.duration) > end
              ? [
                  {
                    tick: end,
                    duration: roundTabTick(
                      tabTickEnd(rest.tick, rest.duration) - end
                    )
                  }
                ]
              : [])
          ]
    );
    const accepted = edit((finish) =>
      putTabNote({ ...tab, rests }, next, previous ?? undefined, finish)
    );
    if (!accepted) return false;
    preview(drums ? [next] : chordAt(accepted.notes, next.tick));
    setSelection(next);
    setRestSelection(null);
    return true;
  };
  const toggleDrumHit = (lane: number) => {
    const { string, fret } = drumPosition(lane);
    const hit = chordAt(tab.notes, position).find(
      (note) => note.string === string
    );
    if (hit && drumLane(hit.string, hit.fret) === lane) {
      if (edit((finish) => deleteTabSelection(tab, [hit], undefined, finish)))
        setSelection({ tick: position, string });
      return;
    }
    enterNote(
      hit ? { ...hit, fret } : { string, fret, tick: position, duration },
      hit ?? null
    );
  };
  const primeNote = (note: TabNote | undefined) => {
    if (readOnly || !note) return;
    const chord = chordAt(tab.notes, note.tick).filter(
      (entry) => entry.string !== note.string
    );
    chord.push(note);
    return primePreview(chord.sort((a, b) => a.string - b.string));
  };
  const fretNote = (digit: number, time: number, recent = false): TabNote => {
    const previous = recent ? null : fretInput.current;
    const combined =
      previous &&
      previous.string === cursor.string &&
      previous.tick === cursor.tick &&
      time - previous.time < 1200
        ? previous.fret * 10 + digit
        : digit;
    const fret = combined <= 24 ? combined : digit;
    return { ...(selected ?? insertSettings), ...cursor, fret, duration };
  };
  const enterFret = (digit: number) => {
    const time = Date.now();
    const note = fretNote(digit, time);
    if (!enterNote(note)) return;
    const { fret } = note;
    fretInput.current = { ...cursor, fret, time };
    setRecentFrets((values) =>
      [fret, ...values.filter((value) => value !== fret)].slice(0, 6)
    );
  };
  const pitchNote = (pitch: number): TabNote | undefined => {
    const midi = pitchOctave * 12 + pitch + accidentalAlter[pitchAlter];
    const choices = pitchFingerings(tab, cursor, midi, selected);
    const fingering =
      choices.find(({ string }) => string === cursor.string) ?? choices[0];
    if (fingering)
      return {
        ...(selected ?? insertSettings),
        ...cursor,
        ...fingering,
        duration,
        accidental: pitchAlter
      };
  };
  const enterPitch = (pitch: number) => {
    const note = pitchNote(pitch);
    if (note) enterNote(note);
    else setEditError("TabAccidentalOutsideFretboard");
  };
  const pitchChoices =
    scoreMode === "notes" && selected
      ? pitchFingerings(
          tab,
          cursor,
          (tab.tuning ?? TAB_TUNING)[selected.string] + selected.fret,
          selected
        )
      : [];
  const movePosition = (direction: number) => {
    if (readOnly) return;
    const forward = direction > 0;
    const dottedEnd = forward && selected ? dottedNoteEnd(selected) : undefined;
    let next =
      dottedEnd ??
      (forward ? position + duration : Math.max(0, position - insertDuration));
    if (dottedEnd === undefined) {
      const consider = (tick: number) => {
        if (
          forward
            ? tick > position && tick < next
            : tick < position && tick > next
        )
          next = tick;
      };
      for (const events of [tab.notes, tab.rests ?? [], emptyPositions]) {
        const index = tabEventOffset(events, position, forward);
        const event = events[forward ? index : index - 1];
        if (event) consider(event.tick);
      }
    }
    const target = roundTabTick(next);
    if (target >= barStart(tab, TAB_MAX_BARS)) return;
    selectCell({ ...cursor, tick: target });
  };
  const selectRange = (
    next: { start: number; end: number },
    selecting = false
  ) => {
    setSelectedBar(null);
    if (readOnly) return;
    cancelPreview();
    transport.pause();
    const bounded = {
      start: roundTabTick(Math.max(0, next.start)),
      end: roundTabTick(Math.min(length, next.end))
    };
    if (bounded.start >= bounded.end) return;
    setNoteRange(bounded);
    setContextVisible(!selecting);
    transport.setRange(bounded);
  };
  const noteSettings = selected ?? insertSettings;
  const patchSettings = (patch: NoteSettings, selectedStringOnly = false) => {
    if (readOnly || selectedRest) return;
    if (!selected) {
      setInsertSettings((settings) => ({ ...settings, ...patch }));
      return;
    }
    const next = {
      ...tab,
      version: 3 as const,
      notes: tab.notes.map((note) =>
        (
          noteRange
            ? note.tick >= noteRange.start && note.tick < noteRange.end
            : note.tick === selected.tick &&
              (!selectedStringOnly || note.string === selected.string)
        )
          ? { ...note, ...patch }
          : note
      )
    };
    if (apply({ tab: next })) {
      transport.seek(selected.tick);
      preview(chordAt(next.notes, selected.tick));
    }
  };
  const toggleTechnique = (technique: TabTechnique) =>
    patchSettings({
      techniques: noteSettings.techniques?.includes(technique)
        ? noteSettings.techniques.filter((entry) => entry !== technique)
        : [...(noteSettings.techniques ?? []), technique]
    });
  const selectedClipboard = () =>
    copyTabSelection(
      tab,
      noteRange?.start ?? position,
      noteRange?.end ??
        tabTickEnd(
          position,
          Math.max(duration, ...scopedNotes().map(tabNoteDuration))
        ),
      !noteRange && selected ? { tick: selected.tick } : undefined
    );
  const saveNotesToClipboard = (cut = false) => {
    if (readOnly || !hasSelection) return;
    setNoteClipboard(selectedClipboard());
    if (cut) removeSelection(true);
  };
  const pasteNotes = (duplicate = false) => {
    if (readOnly) return;
    const source = duplicate ? selectedClipboard() : noteClipboard;
    if (!source || (!source.notes.length && !source.rests.length)) return;
    const at = duplicate
      ? tabTickEnd(noteRange?.start ?? position, source.ticks)
      : cursor.tick;
    if (
      edit((finish) =>
        pasteTabSelection(
          tab,
          at,
          source,
          noteRange || drums ? undefined : cursor.string,
          finish
        )
      )
    ) {
      setNoteRange(null);
      transport.setRange(null);
      setSelection({ ...cursor, tick: at });
      setRestSelection(null);
      setPage(barAt(tab, at));
    }
  };
  const convertToRest = () => {
    if (readOnly || selectedRest) return;
    const selectedNotes = scopedNotes();
    const scoped = new Set(selectedNotes);
    const notes = tab.notes.filter((note) => !scoped.has(note));
    const at = position;
    const restDuration = selectedNotes.reduce(
      (longest, note) => Math.max(longest, tabNoteDuration(note)),
      duration
    );
    if (
      edit((finish) =>
        putTabRest(
          { ...tab, notes },
          { tick: at, duration: restDuration },
          undefined,
          finish
        )
      )
    ) {
      cancelPreview();
      setSelection(null);
      setRestSelection(at);
    }
  };
  const changeRest = (patch: Partial<TabRest>) => {
    if (!selectedRest || readOnly) return;
    const next = { ...selectedRest, ...patch };
    if (edit((finish) => putTabRest(tab, next, selectedRest.tick, finish))) {
      setRestSelection(next.tick);
      setPage(barAt(tab, next.tick));
      transport.seek(next.tick);
    }
  };
  const changeDuration = (next: number, tuplet?: TabNote["tuplet"]) => {
    if (readOnly) return;
    fretInput.current = null;
    if (selected) {
      const notes = tab.notes.map((note) =>
        sameNote(selected, note) ? { ...note, duration: next, tuplet } : note
      );
      if (apply({ tab: { ...tab, version: 3, notes } })) {
        setSelection({ string: selected.string, tick: selected.tick });
        transport.seek(selected.tick);
      }
    } else if (restSelection !== null && selectedRest)
      changeRest({ duration: next });
    else {
      setEditError(null);
      if (emptyDuration)
        apply({
          tab: {
            ...tab,
            emptyPositions: tab.emptyPositions?.map((entry) =>
              sameNote(cursor, entry) ? { ...entry, duration: next } : entry
            )
          }
        });
      setInsertSettings((settings) => ({ ...settings, tuplet }));
    }
    setInsertDuration(next);
  };
  const choosePage = (next: number) => {
    const tick = barStart(tab, next);
    cancelPreview();
    transport.pause();
    transport.seek(tick);
    fretInput.current = null;
    setPage(next);
    setSelection({ ...cursor, tick });
    setRestSelection(null);
    setEditError(null);
  };
  const contextWidth = Math.min(294, width - 24);
  const placeContext = (point?: { x: number; y: number }) => {
    setKeypadExpanded(false);
    setContextPosition({
      top: Math.max(96, Math.min(height - 110, (point?.y ?? 220) - 70)),
      left: Math.max(
        12,
        Math.min(
          width - contextWidth - 12,
          (point?.x ?? width / 2) - contextWidth / 2
        )
      )
    });
    setContextVisible(true);
  };
  const openBarActions = (target: number, point?: { x: number; y: number }) => {
    if (readOnly || target < 0 || target >= bars) return;
    choosePage(target);
    setSelection(null);
    setRestSelection(null);
    setNoteRange(null);
    transport.setRange(null);
    setContextVisible(false);
    const anchor = barRangeAnchor ?? target;
    setSelectedBar(Math.min(target, anchor));
    setLastSelectedBar(Math.max(target, anchor));
    setBarRangeAnchor(null);
    placeContext(point);
  };
  const shiftScoreBars = (
    at: number,
    operation: "insert" | "duplicate" | "delete"
  ) => {
    const clipboard =
      operation === "duplicate" ? copyTabBar(tab, at - 1) : undefined;
    const keepRepeatStart = (accepted?: Tablature) => {
      if (accepted)
        setRepeatStart((start) => {
          if (start === null) return null;
          if (operation !== "delete") return start + Number(at <= start);
          return at === start ? null : start - Number(at < start);
        });
      return accepted;
    };
    const change = (
      part: Tablature,
      copied?: TabBarClipboard,
      finish?: FinishTabEdit
    ) =>
      operation === "delete"
        ? deleteTabBar(part, at, finish)
        : insertTabBar(part, at, copied, finish, operation);
    if (!score.tracks?.length)
      return keepRepeatStart(edit((finish) => change(tab, clipboard, finish)));
    // The transport validates the entire score against its previous snapshot.
    // Keep each part's original note references until that single commit.
    const commit = scoreTransport.commitEditorTab;
    const finishPart: FinishTabEdit = commit
      ? (part) => part
      : normalizeTablature;
    const parts = Array.from({ length: score.tracks.length + 1 }, (_, index) =>
      change(
        tablatureTrack(score, index),
        index === trackIndex ? clipboard : undefined,
        finishPart
      )
    );
    const failure = parts.find((part) => !part.tab);
    if (failure) {
      setEditError(failure.error ?? "TabInvalidData");
      return;
    }
    const [first, ...rest] = parts.map((part) => part.tab!);
    const next = { ...first, tracks: rest };
    const applied = commit ? commit(next) : scoreTransport.setTab(next) && next;
    if (!applied) {
      setEditError(
        commit && parts.some((part) => !normalizeTablature(part.tab))
          ? "TabRestCollision"
          : "TabInvalidData"
      );
      return;
    }
    setEditError(null);
    return keepRepeatStart(tablatureTrack(applied, trackIndex));
  };
  const editBar = (
    action: "copy" | "cut" | "delete" | "paste" | "insert" | "duplicate"
  ) => {
    if (readOnly || selectedBar === null || selectedBar >= bars) return;
    const target = selectedBar;
    const copied =
      action === "copy"
        ? copyTabBars(
            tab,
            target,
            Math.min(bars - 1, lastSelectedBar ?? target)
          )
        : action === "cut"
          ? copyTabBar(tab, target)
          : null;
    if (action === "copy") {
      setBarClipboard(copied);
      return;
    }
    if (action === "paste" && !barClipboard) return;
    const accepted =
      action === "paste"
        ? edit((finish) => pasteTabBar(tab, target, barClipboard!, finish))
        : action === "insert"
          ? shiftScoreBars(target, "insert")
          : action === "duplicate"
            ? shiftScoreBars(target + 1, "duplicate")
            : shiftScoreBars(target, "delete");
    if (!accepted) return;
    if (copied) setBarClipboard(copied);
    setSelectedBar(null);
    choosePage(
      Math.min(target, measureCount(accepted, tablatureLength(accepted)) - 1)
    );
  };
  const rowsForTrack = useMemo(() => {
    const rowsByTrack = new Map<
      number,
      { part: Tablature; rows: ReturnType<typeof indexStaffRows> }
    >();
    return (index: number, part: Tablature) => {
      const cached = rowsByTrack.get(index);
      if (cached && sameStaffRowInputs(cached.part, part)) {
        cached.part = part;
        return cached.rows;
      }
      const rows = indexStaffRows(part, editorWidth, grid, length, barsPerRow);
      rowsByTrack.set(index, { part, rows });
      return rows;
    };
  }, [editorWidth, grid, length, barsPerRow]);
  const editorRows = full ? rowsForTrack(trackIndex, tab) : null;
  // Pause publishes the final tick before the page and selection effects run.
  // Following the stale selection would unmount the current playback window.
  const followClock =
    moving || wasMoving.current || barAt(tab, position) !== bar;
  const waitingToFollow = moving && resumeScrollAt !== 0;
  useEffect(() => {
    if (!full) {
      manualScrollUntil.current = 0;
      setResumeScrollAt(0);
      return;
    }
    if (!waitingToFollow) return;
    const timeout = setTimeout(
      () => {
        if (manualScrollUntil.current !== resumeScrollAt) return;
        manualScrollUntil.current = 0;
        setResumeScrollAt(0);
      },
      Math.max(0, resumeScrollAt - Date.now())
    );
    return () => clearTimeout(timeout);
  }, [full, resumeScrollAt, waitingToFollow]);
  const followStaff = useCallback(
    (followRow: number, advanced: boolean) => {
      if (
        full &&
        followRow >= 0 &&
        manualScrollUntil.current !== Infinity &&
        !waitingToFollow
      ) {
        if (pendingWindowAlignment.current !== followRow)
          cancelWindowAlignment();
        // Recentring an already visible row on pause or preparation mounts
        // another batch of notation just as the user may resume playback.
        const visible = visibleStaffRows.current;
        if (visible.has(followRow)) {
          // Scroll while the last visible staff is playing, before its successor starts.
          if (
            playingScore &&
            advanced &&
            visible.has(followRow - 1) &&
            !visible.has(followRow + 1) &&
            followRow + 1 < getEditorRowCount()
          ) {
            jumpToRow({ index: followRow, animated: true, viewPosition: 0 });
            return cancelRowJump;
          }
          return;
        }
        if (editorWindowStart.current - followRow > editorInitialRows) {
          cancelRowJump();
          openEditorWindow(followRow);
          return;
        }
        jumpToRow({
          index: followRow,
          animated: false,
          viewPosition: 0.25
        });
        return cancelRowJump;
      }
    },
    [
      full,
      playingScore,
      getEditorRowCount,
      waitingToFollow,
      jumpToRow,
      cancelRowJump,
      cancelWindowAlignment,
      openEditorWindow
    ]
  );
  const playback = (
    <Action
      glass
      compact={standalone}
      style={full ? styles.roundControl : undefined}
      primary={scoreHasEvents && !sounding}
      icon={sounding ? "pause" : "play"}
      label={t(
        countingIn
          ? "TabCancelCountIn"
          : status === "preparing"
            ? "TabCancelPreparing"
            : sounding
              ? "Pause"
              : "TabPlay"
      )}
      selected={sounding}
      disabled={disabled || recording || (!scoreHasEvents && !sounding)}
      onPressIn={sounding ? undefined : transport.primePlay}
      onPressOut={transport.releasePlayPress}
      onPress={() => {
        cancelPreview();
        if (sounding) transport.pause();
        else void transport.play();
      }}
    />
  );
  const barsMenuItem = {
    key: "bars",
    icon: "view-column-outline",
    label: t("TabBars"),
    disabled: readOnly,
    onPress: () => {
      setActionsMenuOpen(false);
      fretInput.current = null;
      setEditorSection("bars");
    }
  };
  const practiceDisabled =
    !hasEvents ||
    (standalone
      ? controlsLocked
      : disabled || recording || recordPending || full);
  const practiceAction = {
    icon: "music-box-outline",
    label: t("TabPractice"),
    disabled: practiceDisabled,
    onPress: () => {
      if (practiceDisabled) return;
      setActionsMenuOpen(false);
      cancelPreview();
      onPractice?.();
    }
  };
  const actionItems = [
    ...(["pdf", "musicxml"] as const).map((format) => ({
      key: `export-score-${format}`,
      icon: format === "pdf" ? "file-pdf-box" : "file-music-outline",
      label:
        format === "pdf"
          ? t("TabExportScore").replace("MusicXML", "PDF")
          : "MusicXML",
      disabled: !scoreHasEvents || controlsLocked || exporting,
      onPress: async () => {
        if (exportInFlight.current) return;
        const controller = new AbortController();
        exportInFlight.current = controller;
        setActionsMenuOpen(false);
        setExportError(false);
        setExporting(true);
        try {
          await saveTablatureScore(
            score,
            title || t("TabTitle"),
            format,
            controller.signal
          );
        } catch {
          if (!controller.signal.aborted) setExportError(true);
        } finally {
          exportInFlight.current = null;
          setExporting(false);
        }
      }
    })),
    {
      key: "open",
      icon: "folder-open-outline",
      label: t("TabOpen"),
      disabled: controlsLocked,
      onPress: () => {
        setActionsMenuOpen(false);
        cancelPreview();
        if (!standalone) setFull(false);
        onOpen();
      }
    },
    {
      key: "record",
      icon: recording || recordPending ? "stop" : "record-circle-outline",
      label: t(
        recording
          ? "TabStopRecording"
          : recordPending
            ? "TabCancelCountIn"
            : "TabRecord"
      ),
      selected: recording || recordPending,
      disabled:
        drums ||
        bass ||
        disabled ||
        (!recordPending && (countingIn || status === "preparing")),
      onPress: () => {
        setActionsMenuOpen(false);
        cancelPreview();
        setFull(false);
        if (recording) transport.stopRecording();
        else if (recordPending) transport.pause();
        else onRecord(trackIndex);
      }
    },
    {
      key: "save",
      icon: "content-save-outline",
      label: t("TabSave"),
      disabled: !scoreHasEvents || controlsLocked,
      onPress: () => {
        setActionsMenuOpen(false);
        cancelPreview();
        if (!standalone) setFull(false);
        onSave();
      }
    },
    ...(standalone && onPractice
      ? [{ key: "practice", ...practiceAction }]
      : [])
  ];
  const actions = (
    <View style={styles.actions}>
      {actionItems.map((item) => (
        <Action
          key={item.key}
          glass
          compact={standalone}
          showLabel
          icon={item.icon}
          label={item.label}
          selected={item.selected}
          disabled={item.disabled}
          onPress={item.onPress}
        />
      ))}
      {!full && playback}
    </View>
  );
  const openMeter = () => {
    setMeterError(null);
    setMeterChoice([tab.beatsPerBar, tab.beatUnit ?? 4]);
    setEditorSection("meter");
  };
  const glyph = (name: string, selected = false) => (
    <MusicGlyph name={name} selected={selected} size={22} />
  );
  type NoteControl = {
    label: string;
    accessibilityLabel?: string;
    icon?: React.ReactElement;
    selected?: boolean;
    disabled?: boolean;
    onPress: () => void;
  };
  const baseDenominator =
    noteSettings.tuplet?.denominator ?? parts?.denominator ?? 4;
  const durationChoice = (denominator: number): NoteControl => ({
    label: `1/${denominator}`,
    accessibilityLabel: t("TabDurationChoice", { denominator }),
    icon: glyph(`duration${denominator}`, baseDenominator === denominator),
    selected: baseDenominator === denominator,
    onPress: () => changeDuration(durationTicks(denominator))
  });
  const rhythmControls = [1, 2, 4, 8, 16, 32, 64].map(durationChoice);
  rhythmControls.push({
    label: t("TabRestShort"),
    accessibilityLabel: t("TabAddRest"),
    icon: glyph("rest4", !!selectedRest),
    selected: !!selectedRest,
    onPress: convertToRest
  });
  const markControls: NoteControl[] = [
    ...(["sharp", "flat", "natural"] as const).map((accidental) => ({
      label: accidentalSign[accidentalAlter[accidental]],
      accessibilityLabel: t("TabAccidental_" + accidental),
      selected: selected?.accidental === accidental,
      disabled: !selected,
      onPress: () => changeAccidental(accidental)
    })),
    {
      label: t("TabDotShort"),
      accessibilityLabel: t("TabDotted"),
      icon: glyph(
        "dotted",
        parts?.modifier === "dotted" && !noteSettings.tuplet
      ),
      selected: parts?.modifier === "dotted" && !noteSettings.tuplet,
      onPress: () =>
        changeDuration(
          durationTicks(
            baseDenominator,
            parts?.modifier === "dotted" && !noteSettings.tuplet
              ? "plain"
              : "dotted"
          )
        )
    },
    {
      label: t("TabTie"),
      icon: glyph("tie", noteSettings.tie),
      selected: !!noteSettings.tie,
      disabled: !!selectedRest,
      onPress: () => patchSettings({ tie: !noteSettings.tie })
    }
  ];
  const [rhythmMarks, performanceMarks, dynamics]: NoteControl[][] = [
    [
      {
        label: t("TabMutedShort"),
        accessibilityLabel: t("TabDeadNote"),
        icon: glyph("dead", noteSettings.accent === "dead"),
        selected: noteSettings.accent === "dead",
        disabled: !!selectedRest,
        onPress: () =>
          patchSettings({
            accent: noteSettings.accent === "dead" ? undefined : "dead"
          })
      },
      ...(
        [
          { name: "duplet", label: "TabDuplet", actual: 2, normal: 3 },
          { name: "triplet", label: "TabTriplet", actual: 3, normal: 2 }
        ] as const
      ).map((item) => ({
        label: t(item.label),
        icon: glyph(item.name, noteSettings.tuplet?.actual === item.actual),
        selected: noteSettings.tuplet?.actual === item.actual,
        onPress: () =>
          noteSettings.tuplet?.actual === item.actual
            ? changeDuration(durationTicks(baseDenominator))
            : changeDuration(durationTicks(baseDenominator, item.name), {
                actual: item.actual,
                normal: item.normal,
                denominator: baseDenominator
              })
      }))
    ],
    [
      ...(
        [
          { key: "down", label: "TabPick_down" },
          { key: "up", label: "TabPick_up" },
          { key: "downBrush", label: "TabPick_downBrush" },
          { key: "upBrush", label: "TabPick_upBrush" },
          { key: "arpeggio", label: "TabPick_arpeggio" }
        ] as const
      ).map((item) => ({
        label: t(item.label),
        icon: glyph(item.key, noteSettings.pick === item.key),
        selected: noteSettings.pick === item.key,
        disabled: !!selectedRest,
        onPress: () =>
          patchSettings({
            pick: noteSettings.pick === item.key ? undefined : item.key
          })
      })),
      ...(
        [
          "palmMute",
          "letRing",
          "hammerOn",
          "pullOff",
          "slide",
          "bend",
          "vibrato",
          "harmonic"
        ] as const
      ).map((technique) => ({
        label:
          technique === "palmMute" || technique === "letRing"
            ? t(`TabTechniqueShort_${technique}`)
            : t(`TabTechnique_${technique}`),
        accessibilityLabel: t(`TabTechnique_${technique}`),
        icon: glyph(technique, noteSettings.techniques?.includes(technique)),
        selected: noteSettings.techniques?.includes(technique),
        disabled: !!selectedRest,
        onPress: () => toggleTechnique(technique)
      }))
    ],
    [
      ...(["p", "mp", "mf", "f"] as const).map((key) => ({
        label: key,
        accessibilityLabel: t("TabVelocityValue", { value: key }),
        icon: glyph(key, (noteSettings.velocity ?? 64) === TAB_DYNAMICS[key]),
        selected: (noteSettings.velocity ?? 64) === TAB_DYNAMICS[key],
        disabled: !!selectedRest,
        onPress: () => patchSettings({ velocity: TAB_DYNAMICS[key] })
      })),
      ...(
        [
          { key: "accent", label: "TabAccent" },
          { key: "staccato", label: "TabStaccato" }
        ] as const
      ).map((item) => ({
        label: t(item.label),
        icon: glyph(item.key, noteSettings.accent === item.key),
        selected: noteSettings.accent === item.key,
        disabled: !!selectedRest,
        onPress: () =>
          patchSettings({
            accent: noteSettings.accent === item.key ? undefined : item.key
          })
      }))
    ]
  ];
  const renderNoteControl = (item: NoteControl) => (
    <Action
      key={item.accessibilityLabel ?? item.label}
      notation
      compact
      showLabel
      style={[
        styles.keypadNoteControl,
        styles.keypadMarkCell,
        item.selected && styles.keypadSelectedControl
      ]}
      label={item.label}
      accessibilityLabel={item.accessibilityLabel ?? item.label}
      icon={item.icon}
      selected={item.selected}
      disabled={readOnly || item.disabled}
      onPress={item.onPress}
    />
  );
  const [sharp, flat, natural, dotted, tie] = markControls.map((item) =>
    renderNoteControl(item)
  );
  const [dead, duplet, triplet] = rhythmMarks.map((item) =>
    renderNoteControl(item)
  );
  const [
    pickDown,
    pickUp,
    strumDown,
    strumUp,
    arpeggio,
    palmMute,
    letRing,
    hammerOn,
    pullOff,
    slide,
    bend,
    vibrato,
    harmonic
  ] = performanceMarks.map((item) => renderNoteControl(item));
  const bendAmounts = noteSettings.techniques?.includes("bend")
    ? [0.5, 1, 1.5].map((amount) =>
        renderNoteControl({
          label: amount + " " + t("TabTone"),
          selected: (noteSettings.bend ?? 1) === amount,
          disabled: !!selectedRest,
          onPress: () => patchSettings({ bend: amount })
        })
      )
    : [];
  const expressionMarks: NoteControl[] = [
    ...(["double-sharp", "flat-flat"] as const).map((accidental) => ({
      label: accidentalSign[accidentalAlter[accidental]],
      accessibilityLabel: t(`TabAccidental_${accidental}`),
      selected: selected?.accidental === accidental,
      disabled: !selected,
      onPress: () => changeAccidental(accidental)
    })),
    {
      label: t("TabDoubleDotted"),
      icon: glyph("doubleDotted", parts?.modifier === "doubleDotted"),
      selected: parts?.modifier === "doubleDotted" && !noteSettings.tuplet,
      onPress: () =>
        changeDuration(
          durationTicks(
            baseDenominator,
            parts?.modifier === "doubleDotted" ? "plain" : "doubleDotted"
          )
        )
    },
    {
      label: t("TabQuintuplet"),
      icon: glyph("quintuplet", noteSettings.tuplet?.actual === 5),
      selected: noteSettings.tuplet?.actual === 5,
      disabled: !!selectedRest,
      onPress: () =>
        noteSettings.tuplet?.actual === 5
          ? changeDuration(durationTicks(baseDenominator))
          : changeDuration(durationTicks(baseDenominator, "quintuplet"), {
              actual: 5,
              normal: 4,
              denominator: baseDenominator
            })
    },
    {
      label: t("TabCustomTuplet"),
      disabled: !!selectedRest,
      onPress: () =>
        setCustomTuplet(noteSettings.tuplet ?? { actual: 7, normal: 4 })
    },
    {
      label: t("TabFermata"),
      icon: glyph("fermata", noteSettings.fermata),
      selected: !!noteSettings.fermata,
      disabled: !!selectedRest,
      onPress: () =>
        patchSettings({ fermata: noteSettings.fermata ? undefined : true })
    },
    ...(["ppp", "pp", "ff", "fff"] as const).map((key) => ({
      label: key,
      accessibilityLabel: t("TabVelocityValue", { value: key }),
      icon: glyph(key, noteSettings.velocity === TAB_DYNAMICS[key]),
      selected: noteSettings.velocity === TAB_DYNAMICS[key],
      disabled: !!selectedRest,
      onPress: () => patchSettings({ velocity: TAB_DYNAMICS[key] })
    })),
    ...(
      [
        ["in", "fadeIn"],
        ["out", "fadeOut"],
        ["crescendo", "crescendo"],
        ["diminuendo", "diminuendo"]
      ] as const
    ).map(([fade, symbol]) => ({
      label: t(`TabFade_${fade}`),
      icon: glyph(symbol, noteSettings.fade === fade),
      selected: noteSettings.fade === fade,
      disabled: !!selectedRest,
      onPress: () =>
        patchSettings({ fade: noteSettings.fade === fade ? undefined : fade })
    })),
    ...(
      [
        "grace",
        "trill",
        "tapping",
        "tremolo",
        "slap",
        "pop",
        "rasgueado",
        "whammy",
        "mordent",
        "turn",
        "golpe",
        "pickScrape"
      ] as const
    ).map((technique) => ({
      label: t(`TabTechnique_${technique}`),
      icon:
        technique === "pickScrape"
          ? undefined
          : glyph(technique, noteSettings.techniques?.includes(technique)),
      selected: noteSettings.techniques?.includes(technique),
      disabled: !!selectedRest,
      onPress: () => toggleTechnique(technique)
    })),
    {
      label: t("TabStrongAccent"),
      icon: glyph("strong", noteSettings.accent === "strong"),
      selected: noteSettings.accent === "strong",
      disabled: !!selectedRest,
      onPress: () =>
        patchSettings({
          accent: noteSettings.accent === "strong" ? undefined : "strong"
        })
    },
    {
      label: t("TabGhostNote"),
      selected: noteSettings.accent === "ghost",
      disabled: !!selectedRest,
      onPress: () =>
        patchSettings({
          accent: noteSettings.accent === "ghost" ? undefined : "ghost"
        })
    },
    ...[1, 2, 3, 4].map((finger) => ({
      label: `${t("TabLeftShort")} ${finger}`,
      selected: noteSettings.leftFinger === finger,
      disabled: !!selectedRest,
      onPress: () =>
        patchSettings(
          {
            leftFinger: noteSettings.leftFinger === finger ? undefined : finger
          },
          true
        )
    })),
    ...(["p", "i", "m", "a", "c"] as const).map((finger) => ({
      label: `${t("TabRightShort")} ${finger}`,
      selected: noteSettings.rightFinger === finger,
      disabled: !!selectedRest,
      onPress: () =>
        patchSettings(
          {
            rightFinger:
              noteSettings.rightFinger === finger ? undefined : finger
          },
          true
        )
    }))
  ];
  const markRows = [
    [sharp, dead, flat],
    [palmMute, letRing, slide, bend, vibrato],
    [dotted, duplet, "up", triplet, tie],
    [pickDown, "left", arpeggio, "right", pickUp],
    [strumDown, hammerOn, "down", pullOff, strumUp],
    [
      harmonic,
      natural,
      ...dynamics.slice(0, 3).map((item) => renderNoteControl(item))
    ],
    [
      ...dynamics.slice(3).map((item) => renderNoteControl(item)),
      ...bendAmounts.slice(0, 2)
    ],
    ...(bendAmounts.length ? [bendAmounts.slice(2)] : []),
    expressionMarks.map(renderNoteControl)
  ] as const;
  const tempoControls = (
    <View style={[styles.tempoControls, { width: footerTempoWidth }]}>
      <ValueWheel
        label={t("TabQuarterTempo")}
        value={Math.round(tab.tempo)}
        min={40}
        max={200}
        unit="BPM"
        disabled={readOnly}
        onChange={(tempo) => {
          const tick =
            transport.positionSource?.getSnapshot() ?? transport.tick;
          if (apply({ tab: { ...tab, tempo } })) transport.seek(tick);
        }}
      />
    </View>
  );

  const selectTrack = (index: number) => {
    setTrackMenuOpen(false);
    setBarRangeAnchor(null);
    // Defer rebuilding the visible staves so transport work can run first.
    if (status === "playing")
      React.startTransition(() => setSelectedTrack(index));
    else setSelectedTrack(index);
    setSelection(
      selection || restSelection !== null
        ? { string: cursor.string, tick: position }
        : null
    );
    setRestSelection(null);
    setNoteRange(null);
    setSelectedBar(null);
    setKeypadExpanded(false);
    setKeypadMode("frets");
    setContextVisible(false);
    setEditError(null);
    fretInput.current = null;
    cancelPreview();
  };
  const tracks = score.tracks ?? [];
  const trackInstrument = (index: number) =>
    (index === 0 ? score : tracks[index - 1])?.instrument;
  const trackIcon = (index: number) => instrumentIcon(trackInstrument(index));
  const trackLabel = (index: number) =>
    (index === 0 ? score.trackName : tracks[index - 1]?.trackName) ||
    `${t(instrumentLabel(trackInstrument(index)))} ${index + 1}`;
  const levels = useMemo(() => defaultTrackVolumes(score), [score]);
  const toggleTrackMix = (index: number, key: "muted" | "solo") => {
    if (scoreTransport.toggleTrackMix)
      return scoreTransport.toggleTrackMix(index, key);
    const part = tablatureTrack(score, index);
    scoreTransport.setTab(
      replaceTablatureTrack(score, index, { ...part, [key]: !part[key] })
    );
  };
  const addTrack = (instrument?: Tablature["instrument"]) => {
    if (readOnly) return;
    if (
      scoreTransport.setTab({
        ...score,
        tracks: [
          ...tracks,
          {
            ...emptyTablature(score.tempo, score.beatsPerBar, score.beatUnit),
            ...(instrument ? { instrument } : {}),
            ...(instrument === "bass" ? { tuning: [...BASS_TUNING] } : {}),
            barCount: score.barCount
          }
        ]
      })
    )
      selectTrack(tracks.length + 1);
  };
  const trackMenu = trackMenuOpen && (
    <>
      <Pressable
        accessibilityLabel={t("Close")}
        onPress={() => setTrackMenuOpen(false)}
        style={styles.contextDismiss}
      />
      <View
        accessibilityRole="menu"
        accessibilityViewIsModal
        style={[
          styles.actionsMenu,
          styles.trackMenu,
          {
            bottom: footerHeight + 4,
            width: Math.min(294, (footerWidth || width) - 12)
          }
        ]}
      >
        {trackPickerStep === "instrument" ? (
          <>
            <Pressable
              accessibilityRole="button"
              style={styles.actionsMenuItem}
              onPress={() => setTrackPickerStep("tracks")}
            >
              <MaterialCommunityIcons
                name="chevron-left"
                size={18}
                color={palette.glass.accent}
              />
              <Text style={styles.actionsMenuLabel}>{t("TabAddTrack")}</Text>
            </Pressable>
            {(["guitar", "bass", "drums"] as const).map((instrument) => (
              <Pressable
                key={instrument}
                accessibilityRole="menuitem"
                accessibilityLabel={t(instrumentLabel(instrument))}
                style={styles.actionsMenuItem}
                onPress={() =>
                  addTrack(instrument === "guitar" ? undefined : instrument)
                }
              >
                <MaterialCommunityIcons
                  name={instrumentIcon(instrument)}
                  size={18}
                  color={palette.glass.accent}
                />
                <Text style={styles.actionsMenuLabel}>
                  {t(instrumentLabel(instrument))}
                </Text>
              </Pressable>
            ))}
          </>
        ) : (
          <>
            <VirtualizedList<number>
              data={{ count: tracks.length + 1 }}
              getItem={(_, index) => index}
              getItemCount={(data) => data.count}
              keyExtractor={(index) => String(index)}
              initialNumToRender={8}
              maxToRenderPerBatch={10}
              windowSize={5}
              style={{
                maxHeight: Math.min(
                  320,
                  Math.max(120, height - footerHeight - 100)
                )
              }}
              renderItem={({ item: index }) => {
                const selected = index === trackIndex;
                return (
                  <View
                    key={index}
                    style={[
                      styles.trackMenuRow,
                      selected && styles.selectedTrackRow
                    ]}
                  >
                    <View style={styles.trackHeader}>
                      <Pressable
                        accessibilityRole="menuitem"
                        accessibilityLabel={trackLabel(index)}
                        accessibilityState={{ selected }}
                        onPress={() => selectTrack(index)}
                        style={({ pressed }) => [
                          styles.trackMenuChoice,
                          pressed && styles.actionsMenuPressed
                        ]}
                      >
                        <MaterialCommunityIcons
                          name={trackIcon(index)}
                          size={17}
                          color={palette.glass.accent}
                        />
                        <Text
                          numberOfLines={1}
                          style={[
                            styles.actionsMenuLabel,
                            styles.trackMenuLabel
                          ]}
                        >
                          {trackLabel(index)}
                        </Text>
                        {selected && (
                          <MaterialCommunityIcons
                            name="check"
                            size={17}
                            color={palette.glass.accent}
                          />
                        )}
                      </Pressable>
                      {(["muted", "solo"] as const).map((key) => {
                        const active = !!(index === 0
                          ? score[key]
                          : tracks[index - 1]?.[key]);
                        return (
                          <Pressable
                            key={key}
                            accessibilityRole="button"
                            accessibilityLabel={t(
                              key === "muted" ? "TabMuteTrack" : "TabSoloTrack",
                              {
                                track: trackLabel(index)
                              }
                            )}
                            accessibilityState={{ selected: active }}
                            onPress={() => toggleTrackMix(index, key)}
                            style={styles.trackAudioToggle}
                          >
                            <View
                              style={[
                                styles.trackAudioIcon,
                                active && styles.trackAudioActive
                              ]}
                            >
                              {key === "muted" ? (
                                <MaterialCommunityIcons
                                  name={active ? "volume-off" : "volume-high"}
                                  size={17}
                                  color={
                                    active
                                      ? palette.gold.ink
                                      : palette.glass.ink
                                  }
                                />
                              ) : (
                                <Text
                                  style={[
                                    styles.trackSoloLabel,
                                    active && styles.selectedScoreModeLabel
                                  ]}
                                >
                                  S
                                </Text>
                              )}
                            </View>
                          </Pressable>
                        );
                      })}
                    </View>
                    <TrackVolume
                      label={t("MetronomeVolume") + " · " + trackLabel(index)}
                      volume={
                        scoreTransport.practice.trackVolumes?.[index] ??
                        levels[index]
                      }
                      onChange={(volume) => {
                        const { practice } = scoreTransport;
                        const trackVolumes = [...(practice.trackVolumes ?? [])];
                        while (trackVolumes.length <= index)
                          trackVolumes.push(levels[trackVolumes.length]);
                        trackVolumes[index] = volume;
                        scoreTransport.setPractice({
                          ...practice,
                          trackVolumes
                        });
                      }}
                    />
                  </View>
                );
              }}
            />
            {!readOnly && (
              <Pressable
                accessibilityRole="menuitem"
                accessibilityLabel={t("TabAddTrack")}
                onPress={() => setTrackPickerStep("instrument")}
                style={styles.actionsMenuItem}
              >
                <MaterialCommunityIcons
                  name="plus"
                  size={18}
                  color={palette.glass.accent}
                />
                <Text style={styles.actionsMenuLabel}>{t("TabAddTrack")}</Text>
              </Pressable>
            )}
          </>
        )}
      </View>
    </>
  );
  const scoreModeSwitcher = !drums && (
    <View style={styles.scoreModes}>
      {scoreModes.map(({ key, label, icon }) => {
        const selected = scoreMode === key;
        return (
          <Pressable
            key={key}
            accessibilityRole="tab"
            accessibilityLabel={t(label)}
            accessibilityState={{ selected }}
            onPress={() => {
              fretInput.current = null;
              if (key === "notes") setKeypadMode("frets");
              setScoreMode(key);
            }}
            style={({ pressed }) => [
              styles.scoreModeButton,
              selected
                ? styles.selectedScoreMode
                : pressed && styles.pressedScoreMode
            ]}
          >
            <MaterialCommunityIcons
              name={icon}
              size={17}
              color={selected ? palette.gold.ink : palette.playPanel.highlight}
            />
            <Text
              numberOfLines={1}
              style={[
                styles.scoreModeLabel,
                selected && styles.selectedScoreModeLabel
              ]}
            >
              {t(label)}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );

  const rowNote = useEditorEvent((note: TabNote) => {
    if (playingScore) rowSeek(note.tick);
    else if (!readOnly) selectNote(note);
  });
  const rowCell = useEditorEvent((cell: Selection) => {
    if (playingScore) rowSeek(cell.tick);
    else if (!readOnly) selectCell(cell);
  });
  const rowRest = useEditorEvent((rest: TabRest) => {
    if (playingScore) rowSeek(rest.tick);
    else if (!readOnly) selectRest(rest);
  });
  const rowRange = useEditorEvent(
    (...args: Parameters<NonNullable<StaffProps["onRange"]>>) => {
      if (!readOnly) selectRange(...args);
    }
  );
  const rowBarActions = useEditorEvent(
    (...args: Parameters<NonNullable<StaffProps["onBarLongPress"]>>) => {
      if (playingScore) rowSeek(barStart(tab, args[0]));
      else if (!readOnly) openBarActions(...args);
    }
  );
  const rowMeter = useEditorEvent(() => {
    if (!readOnly) openMeter();
  });
  const rowNoteMenu = useEditorEvent<
    Parameters<NonNullable<StaffProps["onNoteLongPress"]>>
  >((note, point) => {
    if (readOnly) return;
    selectNote(note);
    placeContext(point);
  });
  const rowSeek = useEditorEvent((tick: number) => {
    if (controlsLocked || (range && (tick < range.start || tick >= range.end)))
      return;
    if (status === "playing") {
      transport.seek(tick, true);
      return;
    }
    cancelPreview();
    setKeypadExpanded(false);
    setSelection(null);
    setRestSelection(null);
    setSelectedBar(null);
    setNoteRange(null);
    setContextVisible(false);
    setPage(barAt(tab, tick));
    transport.seek(tick);
  });
  const rowCursor = useEditorEvent((cell: Selection) => {
    if (readOnly) return;
    setKeypadExpanded(false);
    setSelection(cell);
    setRestSelection(null);
    transport.seek(cell.tick);
  });
  const editorRange = useMemo(() => {
    const first = selectedBar ?? barRangeAnchor;
    return first === null
      ? noteRange
      : {
          start: barStart(tab, first),
          end: barStart(
            tab,
            (selectedBar === null ? first : (lastSelectedBar ?? first)) + 1
          )
        };
  }, [selectedBar, lastSelectedBar, barRangeAnchor, noteRange, tab]);
  const copyingMultiple =
    selectedBar !== null && (lastSelectedBar ?? selectedBar) > selectedBar;
  return (
    <View style={standalone ? undefined : styles.panel}>
      {!standalone && (
        <View style={styles.heading}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t(expanded ? "TabCollapse" : "TabExpand")}
            accessibilityState={{ expanded }}
            onPress={() => {
              if (expanded) cancelPreview();
              onToggle();
            }}
            style={styles.headingButton}
          >
            <MaterialCommunityIcons
              name={expanded ? "chevron-up" : "chevron-down"}
              size={20}
              color={palette.glass.accent}
            />
            <Text numberOfLines={1} style={styles.title}>
              {title || t("TabTitle")}
            </Text>
            {dirty && (
              <Text accessibilityLabel={t("TabUnsaved")} style={styles.dirty}>
                •
              </Text>
            )}
          </Pressable>
          {onPractice && <Action glass compact {...practiceAction} />}
          <Action
            glass
            compact
            icon={recording || recordPending ? "stop" : "pencil-outline"}
            label={t(
              recording
                ? "TabStopRecording"
                : recordPending
                  ? "TabCancelCountIn"
                  : "TabFullView"
            )}
            selected={recording || recordPending}
            disabled={disabled || (!recording && !recordPending && readOnly)}
            onPress={() => {
              if (recording) transport.stopRecording();
              else if (recordPending) transport.pause();
              else showEditor();
            }}
          />
        </View>
      )}
      {expanded && !standalone && (
        <>
          {hasEvents ? (
            <TablatureBar
              tab={tab}
              bar={Math.floor(bar / 2) * 2}
              barCount={Math.min(2, bars - Math.floor(bar / 2) * 2)}
              tick={transport.tick}
              positionSource={transport.positionSource}
              smoothPlayback={status === "playing"}
              onSeek={status === "playing" ? rowSeek : undefined}
              compact
              notation
              disabled={controlsLocked}
              onNote={showEditor}
              onRest={(rest) => {
                selectRest(rest);
                setEditorSection("score");
                setFull(true);
              }}
            />
          ) : (
            <Text style={styles.empty}>
              {t(recording ? "TabRecordingHint" : "TabEmptyHint")}
            </Text>
          )}
          {actions}
          {(!dense || recording || status === "preparing" || countingIn) && (
            <View style={styles.metadata}>
              <Text style={styles.caption}>
                {countingIn && transport.countIn
                  ? t("TabCountInStatus", {
                      bar: transport.countIn.bar,
                      bars: transport.countIn.bars,
                      beat: transport.countIn.beat,
                      beats:
                        tab.grid?.[
                          transport.countIn.target === "record"
                            ? 0
                            : barAt(tab, transport.tick)
                        ]?.numerator ?? tab.beatsPerBar
                    })
                  : recording
                    ? t("TabRecording")
                    : status === "preparing"
                      ? t("TabPreparing")
                      : `${Math.round(transport.practiceBpm)} ♩ BPM · ${tab.grid?.[bar]?.numerator ?? tab.beatsPerBar}/${tab.grid?.[bar]?.denominator ?? tab.beatUnit ?? 4}`}
              </Text>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t("TabFullView")}
                disabled={readOnly}
                onPress={() => showEditor()}
                style={styles.details}
              >
                <Text style={styles.caption}>
                  {t("TabBarOf", { current: bar + 1, total: bars })}
                </Text>
              </Pressable>
            </View>
          )}
        </>
      )}
      {transport.error && (
        <Text accessibilityLiveRegion="polite" style={styles.error}>
          {t(transport.error)}
        </Text>
      )}
      {full && (
        <Modal
          visible={visible}
          animationType={standalone ? "none" : "fade"}
          statusBarTranslucent
          supportedOrientations={["portrait", "landscape"]}
          onRequestClose={() =>
            trackMenuOpen
              ? setTrackMenuOpen(false)
              : actionsMenuOpen
                ? setActionsMenuOpen(false)
                : closeEditor()
          }
        >
          <EditorSafeArea>
            <View
              style={[styles.editorHeader, narrow && styles.narrowHeader]}
              onLayout={(event) =>
                setMenuPosition({
                  top:
                    event.nativeEvent.layout.y +
                    event.nativeEvent.layout.height +
                    4,
                  right:
                    width -
                    event.nativeEvent.layout.x -
                    event.nativeEvent.layout.width +
                    12
                })
              }
            >
              <Action
                glass
                compact
                icon="arrow-left"
                style={styles.roundControl}
                testID="tab-editor-close"
                label={t("Close")}
                onPress={closeEditor}
              />
              <View style={styles.editorIdentity}>
                <Text numberOfLines={1} style={styles.editorTitle}>
                  {title || t("TabTitle")}
                </Text>
              </View>
              {!narrow && scoreModeSwitcher}
              <View style={styles.headerControls}>
                {[
                  {
                    icon: "undo",
                    label: "TabUndo",
                    enabled: transport.canUndo,
                    action: transport.undo
                  },
                  {
                    icon: "redo",
                    label: "TabRedo",
                    enabled: transport.canRedo,
                    action: transport.redo
                  }
                ].map((item) => (
                  <Action
                    key={item.label}
                    glass
                    compact
                    style={styles.roundControl}
                    icon={item.icon}
                    label={t(item.label)}
                    disabled={readOnly || !item.enabled}
                    onPress={() => {
                      cancelPreview();
                      fretInput.current = null;
                      item.action();
                      setRepeatStart(null);
                      setEditError(null);
                    }}
                  />
                ))}
                <Action
                  glass
                  compact
                  icon="dots-vertical"
                  style={styles.roundControl}
                  label={t("TabActionsMenu")}
                  selected={actionsMenuOpen || recording || recordPending}
                  onPress={() => setActionsMenuOpen(!actionsMenuOpen)}
                />
              </View>
            </View>
            {exporting && (
              <View style={styles.exportStatus}>
                <ActivityIndicator size="small" color={palette.glass.accent} />
                <Text
                  testID="tab-export-status"
                  accessibilityLiveRegion="polite"
                  style={styles.exportStatusText}
                >
                  {t("FileLoading")}
                </Text>
                <Action
                  glass
                  compact
                  label={t("Cancel")}
                  onPress={() => exportInFlight.current?.abort()}
                />
              </View>
            )}
            {exportError && (
              <Text
                testID="tab-export-error"
                accessibilityLiveRegion="polite"
                style={styles.error}
              >
                {t("TabExportScoreError")}
              </Text>
            )}
            {narrow && !drums && (
              <View style={styles.scoreModeShelf}>{scoreModeSwitcher}</View>
            )}
            {actionsMenuOpen && (
              <ScrollView
                accessibilityViewIsModal
                accessibilityRole="menu"
                style={[
                  styles.actionsMenu,
                  menuPosition,
                  { maxHeight: height - menuPosition.top - bottom }
                ]}
                contentContainerStyle={styles.actionsMenuContent}
              >
                <Text style={styles.rowCountLabel}>{t("TabBarsPerRow")}</Text>
                <View style={styles.scoreModes}>
                  {[1, 2, 3].map((count) => (
                    <Pressable
                      key={count}
                      accessibilityRole="radio"
                      accessibilityLabel={`${t("TabBarsPerRow")} ${count}`}
                      accessibilityState={{ selected: count === barsPerRow }}
                      onPress={() => {
                        setActionsMenuOpen(false);
                        if (count === barsPerRow) return;
                        visibleStaffRows.current.clear();
                        setBarsPerRow(count);
                      }}
                      style={({ pressed }) => [
                        styles.scoreModeButton,
                        styles.entryWorkspace,
                        count === barsPerRow
                          ? styles.selectedScoreMode
                          : pressed && styles.pressedScoreMode
                      ]}
                    >
                      <Text
                        style={[
                          styles.scoreModeLabel,
                          count === barsPerRow && styles.selectedScoreModeLabel
                        ]}
                      >
                        {count}
                      </Text>
                    </Pressable>
                  ))}
                </View>
                {[barsMenuItem, ...actionItems].map((item) => (
                  <Pressable
                    key={item.key}
                    accessibilityRole="menuitem"
                    accessibilityLabel={item.label}
                    accessibilityState={{ disabled: item.disabled }}
                    disabled={item.disabled}
                    onPress={item.onPress}
                    style={({ pressed }) => [
                      styles.actionsMenuItem,
                      pressed && styles.actionsMenuPressed,
                      item.disabled && styles.actionsMenuDisabled
                    ]}
                  >
                    <MaterialCommunityIcons
                      name={item.icon}
                      size={21}
                      color={palette.glass.accent}
                    />
                    <Text style={styles.actionsMenuLabel}>{item.label}</Text>
                  </Pressable>
                ))}
              </ScrollView>
            )}
            {actionsMenuOpen && (
              <Pressable
                accessibilityLabel={t("Close")}
                style={[StyleSheet.absoluteFillObject, styles.menuBackdrop]}
                onPress={() => setActionsMenuOpen(false)}
              />
            )}
            {barRangeAnchor !== null && (
              <View style={styles.trackControls}>
                <Text style={styles.scoreModeLabel}>
                  {t("TabChooseLastBar")}
                </Text>
                <Action
                  glass
                  compact
                  icon="close"
                  label={t("TabCancelSelection")}
                  onPress={() => setBarRangeAnchor(null)}
                />
              </View>
            )}
            {contextVisible && !readOnly && (
              <>
                <Pressable
                  style={styles.contextDismiss}
                  accessibilityLabel={t("TabCancelSelection")}
                  onPress={() => {
                    setContextVisible(false);
                    setSelectedBar(null);
                  }}
                />
                <View
                  accessibilityRole="menu"
                  style={[
                    styles.floatingContext,
                    contextPosition,
                    { width: contextWidth }
                  ]}
                >
                  {(copyingMultiple
                    ? [
                        {
                          icon: "content-copy",
                          label: "TabCopyBar",
                          disabled: false,
                          action: () => editBar("copy")
                        },
                        {
                          icon: (
                            <View style={styles.repeatRangeIcon}>
                              <RepeatSymbol height={17} />
                              <RepeatSymbol height={17} end />
                            </View>
                          ),
                          label: "TabRepeatSelectedBars",
                          disabled: false,
                          action: () => {
                            if (
                              selectedBar !== null &&
                              lastSelectedBar !== null &&
                              addRepeat(selectedBar, lastSelectedBar)
                            )
                              setRepeatStart(null);
                          }
                        }
                      ]
                    : selectedBar !== null
                      ? [
                          {
                            icon: <RepeatSymbol />,
                            label: "TabRepeatStart",
                            disabled: false,
                            action: () =>
                              setRepeatStart((start) =>
                                start === selectedBar ? null : selectedBar
                              )
                          },
                          {
                            icon: <RepeatSymbol end />,
                            label: "TabRepeatEnd",
                            disabled: false,
                            action: () => {
                              if (
                                addRepeat(
                                  repeatStart ?? selectedBar,
                                  selectedBar
                                )
                              )
                                setRepeatStart(null);
                            }
                          },
                          ...(tab.repeats?.some(
                            ({ startBar, endBar }) =>
                              selectedBar >= startBar && selectedBar <= endBar
                          )
                            ? [
                                {
                                  icon: "counter",
                                  label: "TabRepeatPasses",
                                  disabled: false,
                                  action: () =>
                                    setRepeatPassStart(
                                      tab.repeats?.find(
                                        ({ startBar, endBar }) =>
                                          selectedBar >= startBar &&
                                          selectedBar <= endBar
                                      )?.startBar ?? null
                                    )
                                },
                                {
                                  icon: "close",
                                  label: "TabRemoveRepeat",
                                  disabled: false,
                                  action: () => {
                                    if (
                                      apply({
                                        tab: {
                                          ...tab,
                                          repeats: tab.repeats?.filter(
                                            ({ startBar, endBar }) =>
                                              selectedBar < startBar ||
                                              selectedBar > endBar
                                          )
                                        }
                                      })
                                    )
                                      transport.seek(position);
                                  }
                                }
                              ]
                            : []),
                          ...(bars > 1
                            ? [
                                {
                                  icon: "select-group",
                                  label: "TabSelectBarRange",
                                  disabled: false,
                                  action: () => setBarRangeAnchor(selectedBar)
                                }
                              ]
                            : []),
                          {
                            icon: "content-copy",
                            label: "TabCopyBar",
                            disabled: false,
                            action: () => editBar("copy")
                          },
                          {
                            icon: "content-cut",
                            label: "TabCutBar",
                            disabled: false,
                            action: () => editBar("cut")
                          },
                          {
                            icon: "content-paste",
                            label: "TabPasteBar",
                            disabled: !barClipboard,
                            action: () => editBar("paste")
                          },
                          {
                            icon: "content-duplicate",
                            label: "TabDuplicateBar",
                            disabled: false,
                            action: () => editBar("duplicate")
                          },
                          {
                            icon: "table-column-plus-before",
                            label: "TabInsertBeforeBar",
                            disabled: false,
                            action: () => editBar("insert")
                          },
                          {
                            icon: "trash-can-outline",
                            label: "TabDeleteBar",
                            disabled: false,
                            action: () => editBar("delete")
                          }
                        ]
                      : [
                          {
                            icon: "music-note-eighth",
                            label: "TabKeypadMarks",
                            disabled: !hasSelection,
                            action: () => {
                              setKeypadMode("marks");
                              setKeypadExpanded(true);
                            }
                          },
                          {
                            icon: "content-copy",
                            label: "TabCopyNotes",
                            disabled: !hasSelection,
                            action: () => saveNotesToClipboard()
                          },
                          {
                            icon: "content-cut",
                            label: "TabCutNotes",
                            disabled: !selected && !noteRange,
                            action: () => saveNotesToClipboard(true)
                          },
                          {
                            icon: "content-paste",
                            label: "TabPasteNotes",
                            disabled: !noteClipboard,
                            action: () => pasteNotes()
                          },
                          {
                            icon: "content-duplicate",
                            label: "TabDuplicateNotes",
                            disabled: !hasSelection,
                            action: () => pasteNotes(true)
                          },
                          {
                            icon: "trash-can-outline",
                            label: "TabDeleteNote",
                            disabled: !hasSelection,
                            action: () => removeSelection(true)
                          }
                        ]
                  ).map((item) => (
                    <Action
                      key={item.label}
                      glass
                      compact
                      style={styles.roundControl}
                      icon={item.icon}
                      label={t(item.label)}
                      disabled={item.disabled}
                      onPress={() => {
                        item.action();
                        setContextVisible(false);
                        setSelectedBar(null);
                      }}
                    />
                  ))}
                  {copyingMultiple && (
                    <Text style={styles.scoreModeLabel}>
                      {t("TabBarRangeCount", {
                        count:
                          (lastSelectedBar ?? selectedBar!) - selectedBar! + 1
                      })}
                    </Text>
                  )}
                  <Action
                    glass
                    compact
                    style={styles.roundControl}
                    icon="close"
                    label={t("TabCancelSelection")}
                    onPress={() => {
                      setContextVisible(false);
                      setSelectedBar(null);
                    }}
                  />
                </View>
              </>
            )}
            {!drums && (
              <View style={sideBySideKeypad && styles.hiddenFretboard}>
                <TablatureFretboard
                  notes={fingeringNotes}
                  selectedString={selection?.string}
                  tuning={tab.tuning}
                  playingTab={status === "playing" ? tab : undefined}
                  positionSource={
                    status === "playing" ? transport.positionSource : undefined
                  }
                  tick={
                    status === "playing" && !transport.positionSource
                      ? transport.tick
                      : 0
                  }
                />
              </View>
            )}
            <View
              style={[
                styles.entryWorkspace,
                sideBySideKeypad && styles.sideBySideWorkspace
              ]}
              onLayout={({ nativeEvent }) =>
                setEntryWorkspaceHeight(nativeEvent.layout.height)
              }
            >
              <StaffCursors
                moving={playingScore}
                alignmentKey={`${trackIndex}:${editorWidth}:${height}:${grid}:${scoreMode}:${status}:${moving}`}
                rows={editorRows}
                tick={followClock ? transport.tick : position}
                positionSource={
                  followClock ? transport.positionSource : undefined
                }
                onFollow={followStaff}
              >
                <VirtualizedList<StaffRow>
                  key={editorListStart}
                  ref={editorList}
                  onLayout={({ nativeEvent }) =>
                    setListWidth(nativeEvent.layout.width)
                  }
                  initialScrollIndex={
                    editorRows?.count
                      ? Math.min(editorListStart, editorRows.count - 1)
                      : undefined
                  }
                  style={styles.workspace}
                  contentContainerStyle={styles.workspaceContent}
                  keyboardShouldPersistTaps="handled"
                  data={editorRows}
                  getItemCount={(rows) => rows?.count ?? 0}
                  getItem={(rows, index) => rows.get(index)}
                  keyExtractor={(row) => `${row.bar}:${row.start}`}
                  initialNumToRender={editorInitialRows}
                  windowSize={5}
                  maxToRenderPerBatch={playingScore ? 1 : 2}
                  onContentSizeChange={alignEditorWindow}
                  viewabilityConfig={editorViewability}
                  onViewableItemsChanged={stopAlignmentAtVisibleRow}
                  onScrollBeginDrag={() => {
                    cancelWindowAlignment();
                    cancelRowJump();
                    beginManualScroll();
                  }}
                  onScrollEndDrag={endManualScroll}
                  onMomentumScrollBegin={() => {
                    if (Date.now() < manualScrollUntil.current)
                      beginManualScroll();
                  }}
                  onMomentumScrollEnd={() => {
                    if (manualScrollUntil.current === Infinity)
                      endManualScroll();
                  }}
                  onScrollToIndexFailed={handleEditorJumpFailure}
                  ListHeaderComponent={
                    transport.error ? (
                      <Text style={styles.error}>{t(transport.error)}</Text>
                    ) : null
                  }
                  ListFooterComponent={
                    editError ? (
                      <Text
                        accessibilityLiveRegion="polite"
                        style={styles.error}
                      >
                        {t(editError)}
                      </Text>
                    ) : null
                  }
                  renderItem={({ item, index }) => (
                    // Fabric otherwise reparents the whole staff when the
                    // preparation lock switches pointerEvents to/from none.
                    <View
                      collapsable={false}
                      pointerEvents={controlsLocked ? "none" : "auto"}
                    >
                      <TablatureBar
                        rowFraction={item.fraction}
                        previousStart={
                          index ? editorRows?.get(index - 1).start : undefined
                        }
                        tab={tab}
                        scoreBars={bars}
                        initialWidth={editorWidth - 2 * editorPaperInset}
                        bar={item.bar}
                        barCount={measureCount(tab, item.end) - item.bar}
                        fromTick={item.start}
                        toTick={item.end}
                        tick={
                          transport.positionSource
                            ? 0
                            : transport.tick >= item.start &&
                                transport.tick < item.end
                              ? transport.tick
                              : -1
                        }
                        positionSource={transport.positionSource}
                        compact
                        notation={scoreMode !== "tabs"}
                        notesOnly={scoreMode === "notes"}
                        pendingRepeatStart={repeatStart}
                        selected={
                          !moving &&
                          selection &&
                          selection.tick < item.end &&
                          (selection.tick >= item.start ||
                            (selected &&
                              selected.tick + tabNoteDuration(selected) >
                                item.start))
                            ? selection
                            : null
                        }
                        selectedRest={
                          !moving &&
                          restSelection !== null &&
                          restSelection < item.end &&
                          selectedRestEnd !== undefined &&
                          selectedRestEnd > item.start
                            ? restSelection
                            : null
                        }
                        grid={grid}
                        disabled={disabled}
                        onSeek={rowSeek}
                        onNote={rowNote}
                        onCell={rowCell}
                        onRest={rowRest}
                        selectedRange={editorRange}
                        onRange={rowRange}
                        onBarLongPress={rowBarActions}
                        choosingBarRange={barRangeAnchor !== null}
                        onMeter={rowMeter}
                        onNoteLongPress={rowNoteMenu}
                        onCursorMove={rowCursor}
                      />
                    </View>
                  )}
                />
              </StaffCursors>
              <TablatureKeypad
                drumInput={
                  drums
                    ? {
                        pads: TAB_DRUMS.map(({ label }, lane) => ({
                          label: t(label),
                          active: chordAt(tab.notes, position).some(
                            (note) => drumLane(note.string, note.fret) === lane
                          )
                        })),
                        onHit: toggleDrumHit
                      }
                    : undefined
                }
                onPrepareFret={(digit, recent) =>
                  primeNote(fretNote(digit, Date.now(), recent))
                }
                pitchInput={
                  !drums && scoreMode === "notes"
                    ? {
                        stringCount: stringOrder.length,
                        octave: pitchOctave,
                        accidental: pitchAlter,
                        onOctave: setPitchOctave,
                        onAccidental: setPitchAlter,
                        onPitch: enterPitch,
                        onPreparePitch: (pitch) => primeNote(pitchNote(pitch)),
                        fingerings: pitchChoices.length > 1 ? pitchChoices : [],
                        selectedString: selected?.string,
                        onFingering: (fingering) => {
                          if (selected)
                            enterNote({ ...selected, ...fingering });
                        },
                        error: editError ? t(editError) : undefined
                      }
                    : undefined
                }
                rhythm={rhythmControls.map((item) => renderNoteControl(item))}
                library={
                  <ScoreLibrary
                    keySignature={tab.keySignature}
                    error={editError}
                    onKey={(keySignature) => {
                      if (apply({ tab: { ...tab, keySignature } }))
                        transport.seek(position);
                    }}
                    onChord={insertChord}
                    onScale={insertScale}
                  />
                }
                markRows={markRows}
                onPaste={
                  noteClipboard && !readOnly ? () => pasteNotes() : undefined
                }
                recentFrets={recentFrets}
                recentFretLabel={(fret) =>
                  noteNames[
                    ((tab.tuning ?? TAB_TUNING)[cursor.string] + fret) % 12
                  ]
                }
                onRecent={(fret) => {
                  fretInput.current = null;
                  enterFret(fret);
                }}
                expanded={keypadExpanded}
                mode={keypadMode}
                onMode={(mode) => {
                  fretInput.current = null;
                  setEditError(null);
                  setKeypadMode(mode);
                }}
                workspaceHeight={entryWorkspaceHeight}
                sideBySide={sideBySideKeypad}
                onToggle={() => {
                  fretInput.current = null;
                  setKeypadExpanded(false);
                }}
                disabled={readOnly}
                canDelete={!!selected || !!selectedRest}
                navigationDisabled={{
                  left: position <= 0,
                  right: position + duration >= barStart(tab, TAB_MAX_BARS),
                  up: cursor.string >= stringOrder[0],
                  down: cursor.string <= 0
                }}
                onNavigate={(direction) => {
                  if (direction === "left" || direction === "right")
                    movePosition(direction === "left" ? -1 : 1);
                  else
                    selectCell({
                      ...cursor,
                      string: cursor.string + (direction === "up" ? 1 : -1)
                    });
                }}
                onKey={(key) =>
                  typeof key === "number" ? enterFret(key) : removeSelection()
                }
              />
            </View>
            {trackMenu}
            <View
              style={[
                styles.compactFooter,
                splitFooter && styles.splitFooter,
                trackMenuOpen && styles.trackFooterOpen
              ]}
              onLayout={({ nativeEvent }) => {
                setFooterHeight(nativeEvent.layout.height);
                setFooterWidth(nativeEvent.layout.width);
              }}
            >
              <View
                style={[
                  styles.headerControls,
                  styles.footerGroup,
                  splitFooter && styles.splitPlayback
                ]}
              >
                <Action
                  glass
                  compact
                  style={styles.roundControl}
                  icon="skip-backward"
                  label={t("TabRewind")}
                  disabled={disabled || recording || recordPending}
                  onPress={() => {
                    cancelPreview();
                    transport.rewind();
                    const tick = range?.start ?? 0;
                    fretInput.current = null;
                    setSelection({ ...cursor, tick });
                    setRestSelection(null);
                    setPage(barAt(tab, tick));
                  }}
                />
                {playback}
                <Action
                  glass
                  compact
                  style={styles.roundControl}
                  icon="skip-forward"
                  label={t("TabLastPosition")}
                  disabled={readOnly}
                  onPress={() => choosePage(bars - 1)}
                />
              </View>
              {tempoControls}
              <View
                style={[styles.headerControls, styles.footerGroup]}
                onLayout={({ nativeEvent }) =>
                  setFooterTrackWidth(nativeEvent.layout.width)
                }
              >
                <Action
                  glass
                  compact
                  icon="repeat"
                  label={t("TabLoopShort")}
                  style={styles.roundControl}
                  selected={transport.loop}
                  disabled={controlsLocked || !scoreHasEvents}
                  onPress={() => transport.setLoop(!transport.loop)}
                />
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={t("TabChooseTrack")}
                  accessibilityValue={{ text: trackLabel(trackIndex) }}
                  accessibilityState={{ expanded: trackMenuOpen }}
                  onPress={() => {
                    setActionsMenuOpen(false);
                    setTrackPickerStep("tracks");
                    setTrackMenuOpen(!trackMenuOpen);
                  }}
                  style={[
                    styles.trackChip,
                    trackMenuOpen && styles.actionsMenuPressed
                  ]}
                >
                  <MaterialCommunityIcons
                    name={trackIcon(trackIndex)}
                    size={15}
                    color={palette.glass.accent}
                  />
                  <Text style={styles.scoreModeLabel}>{trackIndex + 1}</Text>
                  <MaterialCommunityIcons
                    name={trackMenuOpen ? "chevron-up" : "chevron-down"}
                    size={11}
                    color={palette.glass.accent}
                  />
                </Pressable>
              </View>
            </View>
            {customTuplet && (
              <Sheet
                compact
                dense
                title={t("TabCustomTuplet")}
                onClose={() => setCustomTuplet(null)}
              >
                <View style={styles.paletteRow}>
                  <ValueWheel
                    label={t("TabTupletActual")}
                    value={customTuplet.actual}
                    min={2}
                    max={16}
                    onChange={(actual) =>
                      setCustomTuplet(
                        (choice) => choice && { ...choice, actual }
                      )
                    }
                  />
                  <ValueWheel
                    label={t("TabTupletNormal")}
                    value={customTuplet.normal}
                    min={1}
                    max={16}
                    onChange={(normal) =>
                      setCustomTuplet(
                        (choice) => choice && { ...choice, normal }
                      )
                    }
                  />
                </View>
                <Action
                  glass
                  primary
                  label={t("Apply")}
                  disabled={customTuplet.actual === customTuplet.normal}
                  onPress={() => {
                    changeDuration(
                      roundTabTick(
                        (durationTicks(baseDenominator) * customTuplet.normal) /
                          customTuplet.actual
                      ),
                      { ...customTuplet, denominator: baseDenominator }
                    );
                    setCustomTuplet(null);
                  }}
                />
              </Sheet>
            )}
            {repeatPassStart !== null && (
              <Sheet
                compact
                dense
                title={t("TabRepeatPasses")}
                onClose={() => setRepeatPassStart(null)}
              >
                <View style={styles.paletteRow}>
                  {[2, 3, 4, 5, 6, 7, 8].map((passes) => (
                    <Action
                      key={passes}
                      notation
                      label={String(passes)}
                      accessibilityLabel={t("TabRepeatPassValue", {
                        count: passes
                      })}
                      selected={
                        (tab.repeats?.find(
                          ({ startBar }) => startBar === repeatPassStart
                        )?.passes ?? 2) === passes
                      }
                      onPress={() => {
                        if (
                          apply({
                            tab: {
                              ...tab,
                              repeats: tab.repeats?.map((repeat) =>
                                repeat.startBar === repeatPassStart
                                  ? {
                                      ...repeat,
                                      passes: passes === 2 ? undefined : passes
                                    }
                                  : repeat
                              )
                            }
                          })
                        )
                          transport.seek(position);
                        setRepeatPassStart(null);
                      }}
                    />
                  ))}
                </View>
              </Sheet>
            )}
            {editorSection !== "score" && (
              <Sheet
                compact
                dense
                maxWidth={width - 24}
                title={t(editorSection === "meter" ? "TabMeter" : "TabBars")}
                onClose={() => setEditorSection("score")}
              >
                {editorSection === "meter" && (
                  <>
                    <View style={styles.paletteRow}>
                      {meterChoices.map(([beats, unit]) => (
                        <Action
                          key={`${beats}/${unit}`}
                          notation
                          showLabel
                          style={styles.paletteCell}
                          label={`${beats}/${unit}`}
                          accessibilityLabel={t("TabMeterValue", {
                            beats,
                            unit
                          })}
                          selected={
                            meterChoice[0] === beats && meterChoice[1] === unit
                          }
                          disabled={readOnly}
                          onPress={() => {
                            setMeterError(null);
                            setMeterChoice([beats, unit]);
                          }}
                        />
                      ))}
                    </View>
                    {!!meterError && (
                      <Text
                        accessibilityLiveRegion="polite"
                        style={styles.error}
                      >
                        {t(meterError)}
                      </Text>
                    )}
                    <View style={styles.meterFooter}>
                      <Action
                        glass
                        label={t("Cancel")}
                        onPress={() => setEditorSection("score")}
                      />
                      <Action
                        glass
                        primary
                        label={t("Apply")}
                        disabled={readOnly}
                        onPress={() => {
                          if (readOnly) return;
                          const changed = changeTabMeter(
                            score,
                            ...meterChoice,
                            scoreTransport.commitEditorTab ??
                              ((candidate) => {
                                const normalized =
                                  normalizeTablature(candidate);
                                return normalized &&
                                  scoreTransport.setTab(normalized) !== false
                                  ? normalized
                                  : undefined;
                              })
                          );
                          setMeterError(changed.error ?? null);
                          if (!changed.tab) return;
                          setEditError(null);
                          cancelPreview();
                          fretInput.current = null;
                          setNoteRange(null);
                          transport.setRange(null);
                          const tick = meterEditTick(
                            score,
                            changed.tab,
                            position
                          );
                          if (selection) setSelection({ ...selection, tick });
                          if (restSelection !== null) setRestSelection(tick);
                          transport.seek(tick);
                          setPage(barAt(changed.tab, tick));
                          setEditorSection("score");
                        }}
                      />
                    </View>
                  </>
                )}
                {editorSection === "bars" && (
                  <View style={styles.paletteRow}>
                    <Action
                      glass
                      label={t("TabMeter")}
                      disabled={readOnly}
                      onPress={openMeter}
                    />
                    {[
                      { label: "TabInsertBar", at: bar },
                      { label: "TabAppendBar", at: bars }
                    ].map((item) => (
                      <Action
                        key={item.label}
                        glass
                        icon="plus"
                        label={t(item.label)}
                        disabled={readOnly || bars >= TAB_MAX_BARS}
                        onPress={() => {
                          if (shiftScoreBars(item.at, "insert")) {
                            choosePage(item.at);
                            setEditorSection("score");
                          }
                        }}
                      />
                    ))}
                  </View>
                )}
              </Sheet>
            )}
          </EditorSafeArea>
        </Modal>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  notationMeterTarget: {
    position: "absolute",
    right: 0,
    width: 24,
    height: 32
  },
  repeatMark: { position: "absolute", zIndex: 2 },
  repeatStaff: { position: "absolute" },
  repeatPassLabel: {
    position: "absolute",
    top: 0,
    right: 0,
    color: palette.glass.accent,
    fontSize: 10,
    fontWeight: "600"
  },
  repeatRangeIcon: { flexDirection: "row", gap: 2 },
  scoreModes: {
    flexDirection: "row",
    gap: 3,
    padding: 3,
    borderRadius: 14,
    backgroundColor: palette.playPanel.background,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: palette.playPanel.divider
  },
  trackControls: {
    flexDirection: "row",
    justifyContent: "center",
    gap: 6,
    paddingVertical: 4
  },
  trackMenuLabel: { flex: 1, minWidth: 0 },
  trackMenu: { right: 6 },
  trackHeader: { flexDirection: "row", alignItems: "center" },
  trackMenuRow: {
    borderRadius: 10,
    paddingRight: 4,
    marginBottom: 3
  },
  selectedTrackRow: { backgroundColor: palette.glass.cell },
  trackMenuChoice: {
    flex: 1,
    minWidth: 0,
    minHeight: 40,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 8,
    borderRadius: 8
  },
  trackAudioToggle: {
    width: 40,
    minHeight: 40,
    alignItems: "center",
    justifyContent: "center"
  },
  trackAudioIcon: {
    width: 32,
    height: 32,
    borderRadius: 16,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: palette.glass.control
  },
  trackAudioActive: { backgroundColor: palette.playPanel.accent },
  trackSoloLabel: { color: palette.glass.ink, fontSize: 13, fontWeight: "700" },
  trackFooterOpen: { zIndex: 21 },
  trackChip: {
    minHeight: 36,
    minWidth: 48,
    paddingHorizontal: 5,
    flexDirection: "row",
    gap: 2,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 18,
    backgroundColor: palette.playPanel.surface
  },
  scoreModeShelf: { alignItems: "center", paddingVertical: 4 },
  scoreModeButton: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    minHeight: 38,
    paddingHorizontal: 10,
    gap: 5,
    borderRadius: 10
  },
  selectedScoreMode: { backgroundColor: palette.playPanel.accent },
  pressedScoreMode: { backgroundColor: palette.playPanel.surface },
  scoreModeLabel: {
    color: palette.playPanel.highlight,
    fontSize: 12,
    fontWeight: "600"
  },
  selectedScoreModeLabel: { color: palette.gold.ink },
  columnTarget: { position: "absolute", left: 0, right: 0 },
  barRangeTarget: { zIndex: 2 },
  rangeHandle: {
    position: "absolute",
    width: 36,
    height: 36,
    alignItems: "center",
    justifyContent: "center"
  },
  rangeHandleDot: {
    width: 12,
    height: 12,
    borderRadius: 6,
    backgroundColor: palette.glass.accent
  },
  staffPrefix: { flexDirection: "row", alignItems: "center" },
  rangeCell: {
    position: "absolute",
    backgroundColor: palette.glass.cell,
    opacity: 0.65,
    borderTopWidth: 1,
    borderBottomWidth: 1,
    borderColor: palette.glass.accent
  },
  noteSelection: {
    position: "absolute",
    backgroundColor: palette.glass.control,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 3,
    borderColor: palette.playPanel.edge
  },
  ovalNote: {
    backgroundColor: palette.colors.transparent,
    minWidth: 0,
    marginHorizontal: 0,
    paddingHorizontal: 0,
    borderRadius: 18
  },
  noteMark: { position: "absolute", top: -10 },
  attackAccent: {
    position: "absolute",
    width: 18,
    textAlign: "center",
    fontSize: 12,
    lineHeight: 16
  },

  staffMeter: { minHeight: 36, justifyContent: "center", paddingHorizontal: 2 },
  staffMeterText: {
    color: palette.glass.accent,
    fontSize: 14,
    fontWeight: "600"
  },
  durationWarnings: { height: 16 },
  invalidDuration: {
    position: "absolute",
    borderTopWidth: 2,
    borderTopColor: palette.error.main,
    paddingTop: 2
  },
  invalidDurationText: {
    color: palette.error.main,
    fontSize: 10,
    textAlign: "center"
  },
  keypadNoteControl: {
    backgroundColor: palette.playPanel.surface,
    borderColor: palette.playPanel.divider,
    borderRadius: 10
  },
  keypadSelectedControl: {
    backgroundColor: palette.playPanel.accent,
    borderColor: palette.playPanel.accent
  },
  keypadMarkCell: {
    width: "100%",
    minWidth: 0,
    height: 44,
    minHeight: 44,
    borderRadius: 10
  },
  paletteRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 6,
    paddingVertical: 6
  },
  paletteCell: {
    width: 56,
    minWidth: 56,
    maxWidth: 56,
    height: 44,
    minHeight: 44,
    flex: 0
  },
  meterFooter: {
    flexDirection: "row",
    justifyContent: "flex-end",
    gap: 8,
    marginTop: 8
  },
  roundControl: {
    width: 36,
    height: 36,
    minWidth: 36,
    minHeight: 36,
    borderRadius: 18,
    flex: 0,
    paddingHorizontal: 0
  },
  headerControls: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    flexShrink: 0
  },
  tempoControls: { flexDirection: "row" },
  footerGroup: { gap: 4 },
  compactFooter: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 6,
    paddingVertical: 6,
    gap: 4,
    borderTopWidth: 1,
    borderTopColor: palette.glass.edge
  },
  splitFooter: { flexWrap: "wrap" },
  splitPlayback: { width: "100%", justifyContent: "center" },
  editorScreen: { flex: 1, backgroundColor: palette.paper.background },
  editorHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingHorizontal: 12,
    paddingVertical: 4,
    borderBottomWidth: 1,
    borderBottomColor: palette.glass.edge,
    zIndex: 20
  },
  narrowHeader: { flexWrap: "wrap", gap: 6 },
  editorIdentity: { flex: 1, minWidth: 40, gap: 2 },
  editorTitle: { fontSize: 19, fontWeight: "600" },
  contextDismiss: { ...StyleSheet.absoluteFillObject, zIndex: 20 },
  menuBackdrop: { zIndex: 10 },
  actionsMenu: {
    position: "absolute",
    zIndex: 30,
    width: 210,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: palette.glass.edge,
    backgroundColor: palette.glass.header,
    elevation: 12
  },
  actionsMenuContent: { padding: 6 },
  rowCountLabel: { color: palette.glass.ink, fontSize: 14, padding: 10 },
  actionsMenuItem: {
    minHeight: 44,
    paddingHorizontal: 12,
    paddingVertical: 10,
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    borderRadius: 8
  },
  actionsMenuLabel: { color: palette.glass.ink, fontSize: 14 },
  actionsMenuPressed: { backgroundColor: palette.glass.cell },
  actionsMenuDisabled: { opacity: 0.4 },
  workspace: { flex: 1 },
  noteSymbol: { color: palette.glass.accent, fontSize: 9, lineHeight: 11 },
  entryWorkspace: { flex: 1 },
  sideBySideWorkspace: { flexDirection: "row" },
  hiddenFretboard: { display: "none" },
  floatingContext: {
    position: "absolute",
    zIndex: 30,
    elevation: 24,
    padding: 8,
    gap: 4,
    flexDirection: "row",
    flexWrap: "wrap",
    justifyContent: "center",
    borderRadius: 16,
    borderWidth: 1,
    borderColor: palette.glass.edge,
    backgroundColor: palette.glass.header
  },
  workspaceContent: { padding: editorPaperInset, gap: 3 },
  panel: {
    marginHorizontal: 12,
    marginTop: 8,
    borderRadius: 18,
    borderWidth: 1,
    borderColor: palette.glass.edge,
    backgroundColor: palette.glass.header,
    paddingHorizontal: 10,
    paddingBottom: 8
  },
  heading: { flexDirection: "row", alignItems: "center", gap: 8 },
  headingButton: {
    flex: 1,
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    gap: 6
  },
  title: { flexShrink: 1, fontSize: 15, fontWeight: "600" },
  dirty: { color: palette.glass.accent, fontSize: 20 },
  staff: { flexDirection: "row", marginVertical: 4 },
  editableStaff: { marginVertical: 0 },
  staffContent: { flex: 1, minWidth: 0 },
  rhythmSvg: { position: "absolute" },
  notationSvg: { top: 0 },
  notationNote: {
    minWidth: 0,
    paddingHorizontal: 0,
    marginHorizontal: 0,
    backgroundColor: palette.colors.transparent,
    borderWidth: 0,
    borderRadius: 0
  },
  stringLabels: { width: 32, flexShrink: 0 },
  stringLabel: { alignItems: "center", justifyContent: "center" },
  stringName: {
    color: palette.glass.muted,
    fontSize: 12,
    lineHeight: 16,
    includeFontPadding: false
  },
  row: { flexDirection: "row", alignItems: "center" },
  barLines: {
    position: "absolute",
    left: 0,
    right: 0,
    zIndex: 1
  },
  barLine: {
    position: "absolute",
    width: 2,
    height: "100%",
    backgroundColor: palette.paper.line
  },
  beatLine: { width: 1 },
  barStart: { left: 0 },
  barEnd: { right: 0 },
  beatRow: { height: 18, flexDirection: "row", alignItems: "center" },
  effectRow: { height: 16 },
  effectSpan: {
    position: "absolute",
    height: 16,
    flexDirection: "row",
    alignItems: "center",
    paddingLeft: 3
  },
  effectLabel: { color: palette.glass.accent, fontSize: 10, marginRight: 4 },
  effectRule: { flex: 1, height: 1, backgroundColor: palette.glass.accent },
  denseBeats: { height: 14 },
  beat: { color: palette.glass.muted, fontSize: 10, textAlign: "center" },
  chordLabel: { textAlign: "left" },
  activeBeat: { color: palette.glass.accent },
  playhead: {
    position: "absolute",
    width: 2,
    backgroundColor: palette.glass.play,
    zIndex: 2
  },
  playheadHandle: {
    position: "absolute",
    width: 22,
    height: 14,
    zIndex: 2
  },
  playheadCap: {
    position: "absolute",
    left: -2,
    top: -3,
    width: 6,
    height: 6,
    borderRadius: 3,
    backgroundColor: palette.glass.play
  },
  cell: { height: "100%", justifyContent: "center" },
  readingCell: { position: "absolute" },
  stringSegment: {
    position: "absolute",
    height: 1,
    backgroundColor: palette.paper.line
  },
  note: {
    alignSelf: "center",
    minWidth: 32,
    maxWidth: "100%",
    paddingHorizontal: 4,
    marginHorizontal: 4,
    borderRadius: 5,
    backgroundColor: palette.glass.control,
    alignItems: "center",
    justifyContent: "center"
  },
  editableCell: { height: 42, marginHorizontal: 1 },
  continuation: {
    borderWidth: 1,
    borderStyle: "dashed",
    borderColor: palette.glass.muted
  },
  emptyCell: {
    height: 44,
    width: 44,
    borderRadius: 5,
    alignItems: "center",
    justifyContent: "center"
  },
  cursorCell: {
    borderWidth: 1,
    borderColor: palette.glass.accent,
    backgroundColor: palette.glass.control
  },
  cursorText: { color: palette.glass.accent, fontSize: 20 },
  activeNote: { backgroundColor: palette.glass.accent },
  fret: {
    textAlign: "center",
    fontSize: 14,
    lineHeight: 16,
    fontWeight: "600",
    color: palette.glass.accent
  },
  fretFocus: {
    position: "absolute",
    width: "100%",
    height: "96%",
    borderWidth: 1,
    borderColor: palette.glass.accent,
    borderRadius: 8,
    backgroundColor: palette.paper.background
  },
  compactFret: { fontSize: 12 },
  denseFret: { fontSize: 10, lineHeight: 12 },
  actions: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "stretch",
    justifyContent: "space-between",
    gap: 6
  },
  metadata: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 4
  },
  caption: { color: palette.glass.muted, fontSize: 12 },
  exportStatus: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 8
  },
  exportStatusText: { flex: 1, color: palette.glass.ink, fontSize: 13 },
  details: { paddingVertical: 5 },
  empty: { color: palette.glass.muted, fontSize: 13, paddingVertical: 12 },
  error: { color: palette.gold.rimLight, fontSize: 13, marginVertical: 6 }
});
