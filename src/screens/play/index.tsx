import { createStore, useStore, type StoreApi } from "zustand";
import React, {
  useCallback,
  useContext,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState
} from "react";
import {
  AccessibilityInfo,
  ActivityIndicator,
  Alert,
  AppState,
  BackHandler,
  type LayoutRectangle,
  NativeModules,
  PixelRatio,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  useWindowDimensions,
  View
} from "react-native";
import { TextInput } from "../../components/fields/themed-text-input";
import MaterialCommunityIcons from "react-native-vector-icons/MaterialCommunityIcons";
import {
  Canvas,
  Group,
  Image as SkiaImage,
  useImage
} from "@shopify/react-native-skia";
import {
  Gesture,
  GestureDetector,
  type GestureStateManager,
  type GestureTouchEvent
} from "react-native-gesture-handler";
import Animated, {
  useAnimatedReaction,
  useAnimatedStyle,
  useFrameCallback,
  useSharedValue,
  type SharedValue
} from "react-native-reanimated";
import { runOnJS, scheduleOnUI } from "react-native-worklets";
import { useIsFocused, useNavigation } from "@react-navigation/native";
import {
  BottomTabBarHeightContext,
  type BottomTabNavigationProp
} from "@react-navigation/bottom-tabs";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useTranslation } from "react-i18next";
import Text from "../../components/styled-text";
import { Action, Diagram, Sheet } from "../song/tools";
import GuitarSurface from "../../components/guitar-surface";
import guitar from "../tuner/config/guitar-classic";
import { guitarLayout, guitarStringSpan } from "../tuner/guitar-layout";
import {
  recoverStrokeEnd,
  recoverStrokeStart,
  stringAttackStrength,
  stringHapticIntensity,
  stringReleaseDistance,
  sweepStrings,
  type StringAttack
} from "./string-touch";
import MicrophoneStream from "../tuner/MicrophoneStream";
import { chordShapeOptions, guitarMidi } from "../song/chords";
import {
  recordedChordFrets,
  selectedChordShape
} from "../../components/acoustic-player";
import {
  liveBrushKey,
  preparedGuitarWave,
  prepareLiveBrush,
  releaseGuitarPreviews,
  trimGuitarPreviews,
  warmGuitar
} from "../../components/guitar-audio";
import {
  liveStrokeChord,
  matchesStrokePrefix,
  readLiveStrokes,
  type StrokeMotion
} from "../../components/live-guitar-strokes";
import {
  GuitarTake,
  GUITAR_TAKE_LIMIT_MS,
  saveGuitarTake
} from "../../components/guitar-take";
import { performanceAudio } from "../../components/performance-audio";
import { sustainWave } from "../../components/guitar-sustain";
import {
  preloadClick,
  prepareDrumLoop,
  releaseMetronomePreviews,
  startFreePlayMetronome,
  stopMetronomeSounds,
  type MetronomeVoice
} from "../../components/metronome-audio";
import {
  clampBpm,
  metronomeBeatMs,
  MIN_METRONOME_BPM,
  MAX_METRONOME_BPM
} from "../../components/metronome-settings";
import { ValueWheel } from "../../components/value-wheel";
import { usePreferences } from "../../components/preferences";
import palette from "../../theme/palette";
import { TAB_METERS, type TabNote } from "../../components/tablature";
import { TablaturePanel } from "./tablature-panel";
import { TablatureLibrary } from "./tablature-library";
import { TablaturePractice } from "./tablature-practice";
import { useTablature } from "./use-tablature";
import { useTablatureSession } from "./use-tablature-session";
import { GuitarZoom } from "./guitar-zoom";
import { playControlsLayout, playChordLayout } from "./controls-layout";
import ReorderableChord from "./reorderable-chord";
import { chordDropIndex, reorderChords } from "./chord-order";
import SongRecorder from "../song/recorder";
import { playRecordingsSong } from "../../components/play-recordings";
import {
  measurePosition,
  chordRoot,
  fitMeasuresToScale,
  playScaleModes,
  scaleChordChoices,
  scaleRoots,
  type PlayScaleMode
} from "./chord-measures";

// Merge with manual touches on the UI thread. Strings compares each count
// with the previous frame, so keep the previous array intact.
function showScorePlucks(plucks: SharedValue<number[]>, attacks: number[]) {
  "worklet";
  const counts = [...plucks.value];
  for (const string of attacks) counts[string] = (counts[string] ?? 0) + 1;
  plucks.value = counts;
}

type PlayedString = StringAttack & {
  frets: readonly (number | null)[];
};
type ChordClock = {
  measures: PlayedString["frets"][][];
  firstChord: number;
  origin: number;
  beatMs: number;
  beats: number;
};
function chordAt(clock: ChordClock, time: number) {
  "worklet";
  const { measures, firstChord, origin, beatMs, beats } = clock;
  return measurePosition(
    measures,
    firstChord,
    Math.max(0, (time - origin) / beatMs),
    beats
  );
}

const playClockNow = () => {
  "worklet";
  return (
    globalThis as typeof globalThis & { performance: { now(): number } }
  ).performance.now();
};

function showChord(
  highlight: SharedValue<{ index: number; part: number }>,
  next: { index: number; part: number },
  expiresAt?: number
) {
  "worklet";
  if (expiresAt !== undefined && playClockNow() >= expiresAt) return;
  const current = highlight.value;
  if (next.index !== current.index || next.part !== current.part)
    highlight.value = next;
}

type ChordCardProps = Omit<
  React.ComponentProps<typeof ReorderableChord>,
  "children" | "style" | "onLayout" | "highlight"
> & {
  highlight?: SharedValue<{ index: number; part: number }>;
  measure: string[];
  last: boolean;
  selectedPart: number | null;
  chordRowWidth?: number;
  draggingChord: boolean;
  pickerButtons: React.RefObject<Record<string, View | null>>;
  moveChord: (from: number, to: number) => void;
  onChoose: (index: number, part: number) => void;
  onRemove: (index: number, part: number) => void;
  onMeasure: (index: number, frame: LayoutRectangle) => void;
};

const ChordCard = React.memo(function ChordCard({
  index,
  highlight,
  measure,
  last,
  selectedPart,
  chordRowWidth,
  draggingChord,
  pickerButtons,
  moveChord,
  onChoose,
  onRemove,
  onMeasure,
  ...gesture
}: ChordCardProps) {
  const { t } = useTranslation();
  return (
    <ReorderableChord
      {...gesture}
      index={index}
      highlight={highlight}
      onLayout={({ nativeEvent }) => onMeasure(index, nativeEvent.layout)}
      style={[
        styles.chip,
        !highlight && selectedPart !== null && styles.selected,
        chordRowWidth !== undefined && { maxWidth: chordRowWidth }
      ]}
    >
      <View style={styles.measureParts}>
        {measure.map((name, part) => (
          <View
            key={part}
            style={[
              styles.measurePart,
              chordRowWidth !== undefined && {
                minWidth: Math.min(
                  chordPartMinWidth,
                  chordRowWidth / measure.length
                )
              },
              part < measure.length - 1 && styles.measureDivider
            ]}
          >
            <Pressable
              ref={(view) => {
                pickerButtons.current[`${index}:${part}`] = view;
              }}
              accessibilityRole="button"
              accessibilityLabel={name}
              accessibilityState={{
                selected: selectedPart === part
              }}
              accessibilityHint={t("ChordReorderHint")}
              accessibilityActions={[
                ...(index > 0
                  ? [
                      {
                        name: "moveLeft",
                        label: t("ChordMoveLeft")
                      }
                    ]
                  : []),
                ...(!last
                  ? [
                      {
                        name: "moveRight",
                        label: t("ChordMoveRight")
                      }
                    ]
                  : [])
              ]}
              onAccessibilityAction={({ nativeEvent }) => {
                if (nativeEvent.actionName === "moveLeft")
                  moveChord(index, index - 1);
                if (nativeEvent.actionName === "moveRight")
                  moveChord(index, index + 1);
              }}
              onPress={() => onChoose(index, part)}
              style={styles.chipSelect}
            >
              <ChordLabel
                key={highlight ? "timed-highlight" : "manual"}
                position={highlight}
                selectedPart={highlight ? null : selectedPart}
                index={index}
                part={part}
                split={measure.length > 1}
                name={name}
              />
            </Pressable>
            {
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`${t("Delete")} ${name}`}
                disabled={draggingChord}
                onPress={() => onRemove(index, part)}
                style={styles.chipRemove}
              >
                <MaterialCommunityIcons
                  name="close"
                  size={12}
                  color={
                    selectedPart !== null
                      ? palette.gold.ink
                      : palette.finish.highlight
                  }
                />
              </Pressable>
            }
          </View>
        ))}
      </View>
    </ReorderableChord>
  );
});

function chordInk(selected: boolean, underline: boolean) {
  "worklet";
  return {
    color: selected ? palette.gold.ink : palette.finish.highlight,
    textDecorationLine: selected && underline ? "underline" : "none"
  } as const;
}

const ChordLabel = React.memo(function ChordLabel({
  position,
  selectedPart,
  index,
  part,
  split,
  name
}: {
  position?: SharedValue<{ index: number; part: number }>;
  selectedPart: number | null;
  index: number;
  part: number;
  split: boolean;
  name: string;
}) {
  const ink = useAnimatedStyle(() => {
    if (!position) return {};
    const current = position.value;
    return chordInk(current.index === index, split && current.part === part);
  });
  return (
    <Animated.Text
      numberOfLines={1}
      adjustsFontSizeToFit
      style={[
        styles.chipText,
        position
          ? ink
          : chordInk(selectedPart !== null, split && selectedPart === part)
      ]}
    >
      {name}
    </Animated.Text>
  );
});
type PreparedStroke = { key: string; wave: string; voicing: string };
type StrokeSound = {
  direction: StrokeMotion["direction"];
  target?: PlayedString["frets"];
  recording?: PreparedStroke;
  recordedReady?: Promise<boolean>;
  mixedReady?: Promise<boolean>;
};
const strokeOverlapMs = 48;
const timedBrushWaitMs = 12;
// A full brush builds to its attack over tens of milliseconds. Allow a
// little anticipation at a chord boundary without moving individual notes.
const brushLeadMs = 35;
// Both native mixers use 0–5 for plucks and 6 for the metronome.
// A sweep must survive the first plucks of the following gesture.
const nextBrushVoice = (current?: number) => (current === 7 ? 8 : 7);

function releaseBrush(
  releases: Map<number, ReturnType<typeof setTimeout>>,
  index: number,
  take: GuitarTake | null
) {
  clearTimeout(releases.get(index));
  const timer = setTimeout(() => {
    if (releases.get(index) !== timer) return;
    releases.delete(index);
    performanceAudio.stopGuitarString(index);
    take?.release(index);
  }, strokeOverlapMs);
  releases.set(index, timer);
}

function loadRecordedStroke(
  chord: string,
  direction: StrokeMotion["direction"],
  voicing: string
): PreparedStroke | undefined {
  const wave = readLiveStrokes(chord)?.[direction];
  if (wave) return { key: `live-brush:${chord}:${direction}`, wave, voicing };
}

function guitarVoicing(frets: readonly (number | null)[]) {
  return frets.map((fret, index) =>
    fret === null ? null : guitarMidi[index] + fret
  );
}

// Keep the full scroll range, but skip offscreen buttons for quick selections.
function PickerList({
  name,
  overflows,
  remainingHeight,
  visible,
  remaining
}: {
  name: string;
  overflows: boolean;
  remainingHeight: number;
  visible: React.ReactNode;
  remaining: () => React.ReactNode;
}) {
  const [expanded, setExpanded] = useState(false);
  const pending = remainingHeight > 0 && !expanded;
  const expand = pending ? () => setExpanded(true) : undefined;
  useEffect(() => {
    if (!pending) return;
    let active = true;
    const reveal = (enabled: boolean) => {
      if (active && enabled) setExpanded(true);
    };
    const subscription = AccessibilityInfo.addEventListener(
      "screenReaderChanged",
      reveal
    );
    AccessibilityInfo.isScreenReaderEnabled().then(reveal, () => reveal(true));
    return () => {
      active = false;
      subscription.remove();
    };
  }, [pending]);
  return (
    <ScrollView
      testID={`${name}-dropdown-list`}
      style={styles.dropdownNotes}
      contentContainerStyle={styles.dropdownList}
      scrollEnabled={overflows}
      showsVerticalScrollIndicator={overflows}
      persistentScrollbar={overflows}
      onScrollBeginDrag={expand}
      onScroll={expand}
    >
      {visible}
      {pending ? (
        <View style={[styles.pickerSpace, { height: remainingHeight }]} />
      ) : remainingHeight > 0 ? (
        remaining()
      ) : null}
    </ScrollView>
  );
}

const chordFamilies = ["", "7", "m7", "maj7", "sus2", "sus4", "5"];
const chordCatalog = chordFamilies.flatMap((family) =>
  family
    ? scaleRoots.map((root) => root + family)
    : Object.keys(recordedChordFrets)
);
const scaleModes = Object.keys(playScaleModes) as PlayScaleMode[];
const scaleModeLabels: Record<PlayScaleMode, string> = {
  major: "PlayScaleMajor",
  naturalMinor: "PlayScaleNaturalMinor",
  harmonicMinor: "PlayScaleHarmonicMinor",
  melodicMinor: "PlayScaleMelodicMinor"
};
const chordPickerColumnWidth = 112;
const chordPickerCompactColumnWidth = 88;
const meterPickerColumnWidth = 64;
const chordPickerMaxColumns = 4;
const chordPickerPreferredRows = 8;
const chordPickerMaxRows = 16;
const chordPickerRowHeight = 34;
const scaleHeaderGap = 4;
const chordPickerPadding = 10;
const chordPickerMargin = 8;
const chordRailGap = 5;
const addChordButtonWidth = 44;
const chordPartMinWidth = 54;
const transportPanelHeight = 116;
const fingeringMaxHeight = 102;

// The parent hides the entire stage on blur. Apply the latest controls
// together on focus instead of reconciling offscreen gestures and labels.
const PlayDock = React.memo(
  function PlayDock({
    suspended: _,
    ...props
  }: React.ComponentProps<typeof View> & { suspended: boolean }) {
    return <View {...props} />;
  },
  (_, next) => next.suspended
);

const FretOverlay = React.memo(function FretOverlay({
  cues,
  frets,
  top,
  frame
}: {
  cues: StoreApi<TabNote[]>;
  frets?: PlayedString["frets"];
  top: number;
  frame: ReturnType<typeof guitarLayout>;
}) {
  const tabNotes = useStore(cues);
  const span = guitarStringSpan(frame, top + 16);
  // At high zoom use the gap between the dock and the side buttons.
  const tight = span.left < styles.sideTabs.width + 13;
  const markTop = tight ? top - 20 : top + 5;
  const radius = tight ? 9 : 11;
  const marks = tight ? guitarStringSpan(frame, markTop + radius) : span;
  return (
    <View pointerEvents="none" style={StyleSheet.absoluteFill}>
      {!tabNotes.length &&
        frets?.map((fret, index) =>
          fret === null ? (
            <View
              key={index}
              testID={`play-muted-string-${index}`}
              style={[
                styles.mutedString,
                {
                  top: markTop,
                  width: radius * 2,
                  height: radius * 2,
                  left: marks.left + (marks.width / 5) * index - radius
                }
              ]}
            >
              <MaterialCommunityIcons
                name="close"
                color={palette.playPanel.highlight}
                size={radius * 2 - 4}
              />
            </View>
          ) : null
        )}
      {tabNotes.map((entry) => (
        <View
          key={entry.string}
          testID={`play-tab-fret-${entry.string}`}
          style={[
            styles.tabFret,
            { top, left: span.left + (span.width / 5) * entry.string - 16 }
          ]}
        >
          <Text style={styles.tabFretText}>{entry.fret}</Text>
        </View>
      ))}
    </View>
  );
});

// A mounted, hidden guitar can read current settings during navigation
// without subscribing to every step of another screen's tempo wheel.
const inactivePreferences = {
  getState: () => usePreferences.getState(),
  getInitialState: () => usePreferences.getInitialState(),
  subscribe: () => () => {}
};

export default function PlayGuitar() {
  const { t } = useTranslation();
  const navigation =
    useNavigation<BottomTabNavigationProp<{ Metronome: undefined }>>();
  const focused = useIsFocused();
  const screenSize = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const tabBarHeight = useContext(BottomTabBarHeightContext) ?? 0;
  const [foreground, setForeground] = useState(
    AppState.currentState === "active"
  );
  const active = focused && foreground;
  const [trimArtwork, setTrimArtwork] = useState(false);
  useEffect(() => {
    const listener = AppState.addEventListener("memoryWarning", () => {
      if (Platform.OS === "android") setTrimArtwork(true);
      prepared.current.clear();
      if (active) {
        performanceAudio.releaseDecodedBrushes?.(activeRecording.current.chord);
        trimGuitarPreviews(wantedStrings.current);
        return;
      }
      releaseGuitarPreviews();
      performanceAudio.releaseDecodedBrushes?.();
      releaseMetronomePreviews(AppState.currentState === "background");
    });
    return () => listener.remove();
  }, [active]);
  const preferences = active ? usePreferences : inactivePreferences;
  const savedZoom = useStore(preferences, (state) => state.playGuitarZoom);
  const clickSettings = useStore(preferences, (state) => state.metronome);
  const guitarHaptics = useStore(preferences, (state) => state.guitarHaptics);
  const hapticStrength = useStore(
    preferences,
    (state) => state.guitarHapticStrength
  );
  const guitarTension = useStore(preferences, (state) => state.guitarTension);
  const guitarSensitivity = useStore(
    preferences,
    (state) => state.guitarSensitivity
  );
  const releaseDistance = stringReleaseDistance(guitarTension);
  useEffect(() => {
    if (active && guitarHaptics) performanceAudio.prepareGuitarHaptics();
  }, [active, guitarHaptics]);
  const savePreferences = useStore(preferences, (state) => state.update);
  const [zoom, setZoom] = useState(savedZoom);
  const [zoomAdjusting, setZoomAdjusting] = useState(false);
  const [zoomOpen, setZoomOpen] = useState(false);
  useEffect(() => setZoom(savedZoom), [savedZoom]);
  const commitZoom = useCallback(
    (value: number) => {
      setZoom(value);
      savePreferences({ playGuitarZoom: value });
    },
    [savePreferences]
  );
  const foregroundAudio = useRef(foreground);
  const [layout, setLayout] = useState({ width: 0, height: 0 });
  const [dockHeight, setDockHeight] = useState(168);
  const controlsLayout = playControlsLayout(
    layout.height - insets.top - tabBarHeight,
    dockHeight
  );
  const dockTop = controlsLayout.dockTop + insets.top;
  const dockBottom = dockTop + dockHeight;
  const [chordControlWidth, setChordControlWidth] = useState(0);
  const chordLayout = playChordLayout(
    chordControlWidth ||
      Math.max(120, ((layout.width || screenSize.width) - 42) * 0.52)
  );
  const [tabToolsOpen, setTabToolsOpen] = useState(false);
  const [progression, setProgression] = useState<string[][]>([
    ["Am"],
    ["C"],
    ["G"],
    ["Em"]
  ]);
  const [selected, setSelected] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [metronome, setMetronome] = useState(false);
  const metronomeVoice = useRef<MetronomeVoice>({}).current;
  const [shapes, setShapes] = useState<Record<string, number>>({});
  const [fingeringChord, setFingeringChord] = useState<string | null>(null);
  const [shapePage, setShapePage] = useState(0);
  const tempo = clickSettings.bpm;
  const [tempoInput, setTempoInput] = useState(String(tempo));
  const setTempo = useCallback((bpm: number) => {
    const store = usePreferences.getState();
    if (store.metronome.bpm !== bpm)
      store.update({ metronome: { ...store.metronome, bpm } });
  }, []);
  const [[beats, beatUnit], setMeter] = useState<readonly [number, 2 | 4 | 8]>([
    4, 4
  ]);
  const [selectedPart, setSelectedPart] = useState(0);
  const [chordTarget, setChordTarget] = useState<{
    index: number;
    part: number;
  } | null>(null);
  const selection = useRef({ index: selected, part: selectedPart });
  selection.current = { index: selected, part: selectedPart };
  const [scaleMode, setScaleMode] = useState<PlayScaleMode | null>(null);
  const [choosingScale, setChoosingScale] = useState(false);
  const firstRoot = chordRoot(progression[0]?.[0] ?? "");
  const availableChords = useMemo(
    () =>
      scaleChordChoices(
        scaleMode && firstRoot ? { mode: scaleMode, root: firstRoot } : null,
        chordCatalog
      ),
    [firstRoot, scaleMode]
  );
  useEffect(() => {
    if (!scaleMode || !firstRoot) return;
    setProgression((measures) =>
      measures.every((measure) =>
        measure.every((name) => availableChords.includes(name))
      )
        ? measures
        : fitMeasuresToScale(measures, availableChords)
    );
  }, [availableChords, firstRoot, scaleMode]);
  const [picker, setPicker] = useState(false);
  const [meterPicker, setMeterPicker] = useState(false);
  const pickerRoot = useRef<View>(null);
  const pickerButtons = useRef<Record<string, View | null>>({});
  const [pickerAnchor, setPickerAnchor] = useState({
    right: 132,
    top: 100,
    width: screenSize.width,
    height: screenSize.height
  });
  const openPicker = useCallback((anchor: string) => {
    setPlaying(false);
    const root = pickerRoot.current;
    const button = pickerButtons.current[anchor];
    if (!root || !button) {
      setPicker(true);
      return;
    }
    root.measureInWindow((rootX, rootY, rootWidth, rootHeight) => {
      button.measureInWindow((x, y, width, height) => {
        setPickerAnchor({
          right: x - rootX + width,
          top: y - rootY + height + 6,
          width: rootWidth,
          height: rootHeight
        });
        setPicker(true);
      });
    });
  }, []);
  const openChordPicker = useCallback(
    (target: { index: number; part: number } | null, anchor: string) => {
      setChordTarget(target);
      setChoosingScale(false);
      setMeterPicker(false);
      openPicker(anchor);
    },
    [openPicker]
  );
  useEffect(() => {
    setPicker(false);
  }, [screenSize.width, screenSize.height, focused]);
  useEffect(() => {
    if (!picker) return;
    const listener = BackHandler.addEventListener("hardwareBackPress", () => {
      if (choosingScale) setChoosingScale(false);
      else setPicker(false);
      return true;
    });
    return () => listener.remove();
  }, [picker, choosingScale]);
  const [tempoSettings, setTempoSettings] = useState(false);
  const [recordMenu, setRecordMenu] = useState(false);
  const [audioSongId, setAudioSongId] = useState<number | null>(null);
  const [audioOpen, setAudioOpen] = useState(false);
  const [takeDeadline, setTakeDeadline] = useState<number | null>(null);
  const guitarRecording = takeDeadline !== null;
  const guitarTake = useRef<GuitarTake | null>(null);
  const savingGuitar = useRef(false);
  const [openingAudio, setOpeningAudio] = useState(false);
  const chordFrames = useRef<
    Array<{ x: number; y: number; width: number; height: number }>
  >([]);
  const [chordRailWidth, setChordRailWidth] = useState(0);
  const [chordWidths, setChordWidths] = useState<number[]>([]);
  const [chordsCollapsed, setChordsCollapsed] = useState(false);
  const chordRowWidth =
    chordRailWidth > 0
      ? Math.max(1, chordRailWidth - addChordButtonWidth - chordRailGap)
      : undefined;
  const chordContentWidth = progression.reduce(
    (width, _, index) =>
      width + (chordWidths[index] ?? 0) + (index > 0 ? chordRailGap : 0),
    0
  );
  const canCollapseChords =
    chordRowWidth !== undefined && chordContentWidth > chordRowWidth;
  const scrollChords = canCollapseChords && chordsCollapsed;
  const chordStrip = useRef<ScrollView>(null);
  const stripViewport = useRef({ width: 0, contentWidth: 0, offset: 0 });
  const initialStripSelection = useRef<{
    frame?: { x: number; width: number };
  } | null>(null);
  const attachChordStrip = useCallback((strip: ScrollView | null) => {
    chordStrip.current = strip;
    stripViewport.current = { width: 0, contentWidth: 0, offset: 0 };
    initialStripSelection.current = strip ? {} : null;
  }, []);
  const dragStartOffset = useRef(0);
  const dragX = useSharedValue(0);
  const dragBounds = useSharedValue<{ center: number; width: number } | null>(
    null
  );
  const scrollDelta = useSharedValue(0);
  const revealInitialStripSelection = useCallback(() => {
    const frame = initialStripSelection.current?.frame;
    const { width, contentWidth } = stripViewport.current;
    if (!frame || !width || !contentWidth) return;
    const right = frame.x + frame.width;
    if (Math.ceil(contentWidth) < Math.floor(right)) return;
    initialStripSelection.current = null;
    const x = Math.min(frame.x, right - width, contentWidth - width);
    if (x > 0) chordStrip.current?.scrollTo({ x, animated: false });
  }, []);
  const chordDrag = useRef<number | null>(null);
  const updateDragBounds = useCallback(() => {
    const from = chordDrag.current;
    const frame = from === null ? undefined : chordFrames.current[from];
    const { width } = stripViewport.current;
    dragBounds.value =
      frame && width
        ? { center: frame.x + frame.width / 2 - dragStartOffset.current, width }
        : null;
  }, [dragBounds]);
  const [draggingChord, setDraggingChord] = useState(false);
  const reorderCurrent = useRef({ progression, selected });
  reorderCurrent.current = { progression, selected };
  const moveChord = useCallback((from: number, to: number) => {
    const current = reorderCurrent.current;
    const next = reorderChords(
      current.progression,
      current.selected,
      null,
      from,
      to
    );
    if (next.chords === current.progression) return;
    setProgression(next.chords);
    setSelected(next.selected);

    setPlaying(false);
  }, []);
  const beginChordDrag = useCallback((from: number) => {
    chordDrag.current = from;
    dragStartOffset.current = stripViewport.current.offset;
    setDraggingChord(true);
    setPlaying(false);
  }, []);
  const finishChordDrag = useCallback(() => {
    chordDrag.current = null;
    scrollDelta.value = 0;
    setDraggingChord(false);
  }, [scrollDelta]);
  const dropChord = useCallback(
    (x: number, y = 0) => {
      const from = chordDrag.current;
      if (from === null) return;
      const to = chordDropIndex(
        chordFrames.current.slice(0, reorderCurrent.current.progression.length),
        from,
        { x: x + (scrollChords ? scrollDelta.value : 0), y }
      );
      moveChord(from, to);
    },
    [moveChord, scrollChords, scrollDelta]
  );
  const edgeTimer = useRef<ReturnType<typeof setInterval> | undefined>(
    undefined
  );
  const edgeEnabled = useRef(false);
  const scrollAtEdge = useCallback(
    (direction: number) => {
      clearInterval(edgeTimer.current);
      if (!direction || !edgeEnabled.current || chordDrag.current === null)
        return;
      edgeTimer.current = setInterval(() => {
        const viewport = stripViewport.current;
        const startOffset = dragStartOffset.current;
        const offset = Math.max(
          0,
          Math.min(
            viewport.contentWidth - viewport.width,
            viewport.offset + direction * 8
          )
        );
        if (offset === viewport.offset || chordDrag.current === null) {
          clearInterval(edgeTimer.current);
          return;
        }
        viewport.offset = offset;
        scrollDelta.value = offset - startOffset;
        chordStrip.current?.scrollTo({ x: offset, animated: false });
      }, 32);
    },
    [scrollDelta]
  );
  // Only edge transitions cross to JS. No polling in the center of the strip.
  useAnimatedReaction(
    () => {
      const bounds = dragBounds.value;
      if (!bounds) return 0;
      const x = bounds.center + dragX.value;
      return x < 32 ? -1 : x > bounds.width - 32 ? 1 : 0;
    },
    (direction, previous) => {
      if (direction !== (previous ?? 0)) runOnJS(scrollAtEdge)(direction);
    }
  );
  useEffect(() => {
    if (!scrollChords || !draggingChord) return;
    edgeEnabled.current = true;
    updateDragBounds();
    return () => {
      edgeEnabled.current = false;
      dragBounds.value = null;
      clearInterval(edgeTimer.current);
    };
  }, [draggingChord, scrollChords, dragBounds, updateDragBounds]);
  useEffect(() => {
    if (!focused || !foreground) finishChordDrag();
  }, [focused, foreground, finishChordDrag]);
  const [cues] = useState(() => createStore<TabNote[]>(() => []));
  const [practiceOpen, setPracticeOpen] = useState(false);
  const [audioInterruption, setAudioInterruption] = useState(0);
  const plucks = useSharedValue<number[]>([]);
  const pluckLevels = useSharedValue<number[]>([]);
  const stringBends = useSharedValue<number[]>([]);
  // The score cursor changes only the fret overlay. Plucks and bends
  // already animate the unlabelled strings on the UI thread.
  const silent = useSharedValue(0);
  const stringScene = useMemo(() => {
    // Avoid initializing Skia and the shader for an unmeasured stage.
    if (!layout.width) return null;
    const Strings: typeof import("../tuner/strings").default =
      require("../tuner/strings").default;
    return (
      <Strings
        showNoteLabels={false}
        stringNotes={guitar.stringNotes}
        volume={silent}
        plucks={plucks}
        pluckLevels={pluckLevels}
        bends={stringBends}
        width={layout.width}
        height={layout.height}
        zoom={zoom}
      />
    );
  }, [
    silent,
    plucks,
    pluckLevels,
    stringBends,
    layout.width,
    layout.height,
    zoom
  ]);
  const touches = useSharedValue<
    Record<
      number,
      {
        position: number;
        first: number;
        time: number;
        started: number;
        frets: readonly (number | null)[];
        lastSweep?: {
          attack: StringAttack;
          startPosition: number;
          startTime: number;
          edge: number;
          direction: 1 | -1;
          time: number;
          interval: number;
          earlyEnd?: boolean;
        };
        bend: number;
        offset: number;
      }
    >
  >({});
  const chord =
    progression[selected]?.[selectedPart] ?? progression[selected]?.[0] ?? "";
  const shapeForChord = useMemo(() => {
    const names = new Set(progression.flat());
    const cached = new Map<string, ReturnType<typeof selectedChordShape>>();
    return (name: string) => {
      if (!names.has(name)) return selectedChordShape(name, shapes[name]);
      if (!cached.has(name))
        cached.set(name, selectedChordShape(name, shapes[name]));
      return cached.get(name);
    };
  }, [progression, shapes]);
  const activeShape = shapeForChord(chord);
  const frets = useMemo(
    () => activeShape?.frets ?? [0, 0, 0, 0, 0, 0],
    [activeShape]
  );
  const touchFrets = useSharedValue<readonly (number | null)[]>(frets);
  const timedFrets = useSharedValue<ChordClock | null>(null);
  const nextHighlight = useSharedValue(0);
  const highlight = useSharedValue({ index: selected, part: selectedPart });
  const highlightClock = useFrameCallback(
    useCallback(() => {
      "worklet";
      const now = playClockNow();
      if (now < nextHighlight.value) return;
      const clock = timedFrets.value;
      if (!clock) return;
      const next = chordAt(clock, now);
      showChord(highlight, next);
      // Anchor to the transport so a missed frame never shifts the next beat.
      const elapsed = Math.max(0, now - clock.origin) / clock.beatMs;
      const bar = Math.floor(elapsed / clock.beats);
      const fraction = (next.part + 1) / clock.measures[next.index].length;
      nextHighlight.value =
        clock.origin + (bar + fraction) * clock.beats * clock.beatMs;
    }, [highlight, nextHighlight, timedFrets]),
    false
  );
  useLayoutEffect(() => {
    touchFrets.value = frets;
  }, [frets, touchFrets]);
  const activeShapeOptions = useMemo(
    () => chordShapeOptions(chord, activeShape?.index),
    [chord, activeShape?.index]
  );
  const fingering = fingeringChord ? shapeForChord(fingeringChord) : undefined;
  const options = useMemo(
    () =>
      !fingeringChord
        ? []
        : fingeringChord === chord
          ? activeShapeOptions
          : chordShapeOptions(fingeringChord, fingering?.index),
    [fingeringChord, chord, activeShapeOptions, fingering?.index]
  );
  const shapePages = Math.max(1, Math.ceil(options.length / 4));
  const pitches = useMemo(() => guitarVoicing(frets), [frets]);
  const pitchKey = pitches.join(",");
  const recordedStrokeChord = liveStrokeChord(chord, frets);
  const activeRecording = useRef({
    chord: recordedStrokeChord,
    voicing: pitchKey
  });
  useLayoutEffect(() => {
    activeRecording.current = { chord: recordedStrokeChord, voicing: pitchKey };
  }, [pitchKey, recordedStrokeChord]);
  const nextStroke = useMemo(() => {
    if (!progression.length) return;
    const next =
      progression[selected]?.[selectedPart + 1] ??
      progression[(selected + 1) % progression.length]?.[0];
    if (!next) return;
    const shape = shapeForChord(next)?.frets;
    if (!shape) return;
    return {
      chord: liveStrokeChord(next, shape),
      pitches: guitarVoicing(shape)
    };
  }, [progression, selected, selectedPart, shapeForChord]);
  const recordedStrokes = useRef(new Map<string, PreparedStroke>());
  const strokePlayback = useRef<AbortController | null>(null);
  const soundingStroke = useRef<{
    anchor: number;
    voicing: string;
    sustain?: boolean;
    overlap?: number;
  } | null>(null);
  const releasingStrokes = useRef(
    new Map<number, ReturnType<typeof setTimeout>>()
  );
  const pendingStroke = useRef<{
    motion: StrokeMotion;
    expected: number[];
    attacks: PlayedString[];
    timer: ReturnType<typeof setTimeout>;
    sound: StrokeSound;
  } | null>(null);
  const currentPitches = useRef(pitches);
  const previousPitches = useRef(pitches);
  const prepared = useRef(new Map<string, number | undefined>());
  const wantedStrings = useRef(new Set<string>());
  const warmingChord = useSharedValue(false);
  const pendingPlucks = useRef(
    new Map<
      number,
      {
        controller: AbortController;
        context: object;
        midi: number;
        needsWave: boolean;
        attack?: () => void;
      }
    >()
  );
  const attackSequence = useRef(0);
  const lastSounded = useRef<number[]>([]);
  const ringing = useRef(
    new Map<
      number,
      {
        started: number;
        volume: number;
        pitch: string;
        direction?: StrokeMotion["direction"];
        strings?: number[];
      }
    >()
  );
  const linkedMetronome = useRef(false);
  const clock = useRef({
    origin: 0,
    click: false,
    beatMs: 0,
    beats: 4,
    beatUnit: 4,
    playing: false,
    firstChord: 0
  });
  currentPitches.current = pitches;
  const frame = useMemo(
    () => guitarLayout(layout.width, layout.height, zoom),
    [layout.width, layout.height, zoom]
  );
  const landscape = screenSize.width > screenSize.height;
  const recordingsVisit = useRef(0);
  useLayoutEffect(() => {
    if (!active) return;
    const visit = recordingsVisit.current;
    return () => {
      // Invalidate pending opens, but let an outgoing take finish saving.
      recordingsVisit.current = visit + 1;
    };
  }, [active]);
  const finishGuitarTake = useCallback(
    async (showRecordings = true) => {
      const take = guitarTake.current;
      if (!take) return;
      const visit = recordingsVisit.current;
      guitarTake.current = null;
      savingGuitar.current = true;
      setTakeDeadline(null);
      setOpeningAudio(true);
      try {
        const wave = await take.render(
          undefined,
          performanceAudio.unpackedBrush,
          performanceAudio.mixTake
        );
        if (!wave) return;
        const songId = await playRecordingsSong(t("PlayRecordingsTitle"));
        await saveGuitarTake(songId, wave);
        if (showRecordings && visit === recordingsVisit.current) {
          setAudioSongId(songId);
          setAudioOpen(true);
        }
      } catch {
        if (showRecordings) Alert.alert(t("RecordingError"));
      } finally {
        savingGuitar.current = false;
        setOpeningAudio(false);
      }
    },
    [t]
  );
  const saveOnExit = useEffectEvent(() => {
    void finishGuitarTake(false);
  });
  useEffect(() => {
    // A screen can unmount without rendering an inactive state first.
    if (active) return () => saveOnExit();
  }, [active]);
  useEffect(() => {
    if (takeDeadline === null) return;
    const timeout = setTimeout(
      () => void finishGuitarTake(),
      Math.max(0, Math.ceil(takeDeadline - playClockNow()))
    );
    return () => clearTimeout(timeout);
  }, [finishGuitarTake, takeDeadline]);
  const showTabNotes = useCallback(
    (notes: TabNote[]) => {
      if (!notes.length) {
        if (cues.getState().length) cues.setState([], true);
        return;
      }
      // The score has its own fingering display.
      if (tabToolsOpen || practiceOpen) return;
      const fretted = new Map<number, TabNote>();
      const attacks: number[] = [];
      for (const entry of notes) {
        fretted.set(entry.string, entry);
        attacks.push(entry.string);
      }
      const next = [...fretted.values()];
      const current = cues.getState();
      // Repeated strokes animate through plucks even when the frets stay put.
      if (
        current.length !== next.length ||
        next.some(
          ({ string, fret }, i) =>
            string !== current[i].string || fret !== current[i].fret
        )
      )
        cues.setState(next, true);
      scheduleOnUI(showScorePlucks, plucks, attacks);
    },
    [cues, plucks, practiceOpen, tabToolsOpen]
  );
  const tablature = useTablature(active, showTabNotes, false);
  const { capture: captureTabNotes, pause: pauseTabPlayback } = tablature;
  const tabRecording =
    tablature.status === "recording" ||
    (tablature.status === "countingIn" &&
      tablature.countIn?.target === "record");
  const tabPlayback =
    tablature.status === "preparing" ||
    tablature.status === "playing" ||
    (tablature.status === "countingIn" && !tabRecording);
  const tabOwnsAudio = tabPlayback || tabRecording;
  const stopBacking = useCallback(() => {
    setPlaying(false);
    setMetronome(false);
    linkedMetronome.current = false;
  }, []);
  const tabSession = useTablatureSession(
    tablature,
    active,
    tempo,
    beats,
    stopBacking,
    () => {
      setPracticeOpen(false);
      setTabToolsOpen(true);
    }
  );
  const waitingForTab =
    tabSession.requestedSongPending &&
    tabSession.draftStatus !== "readError" &&
    !tabToolsOpen &&
    !tabSession.dialog &&
    !practiceOpen;
  const tabWindowOpen =
    tabToolsOpen || !!tabSession.dialog || practiceOpen || waitingForTab;
  const showGuitar = active && !tabWindowOpen;
  const art = frame.artwork;
  // Android can present vibrating strings independently of the control
  // hierarchy. An opaque SurfaceView must also draw every background pixel.
  const coversStage =
    layout.width > 0 &&
    layout.height > 0 &&
    art.width >= layout.width &&
    art.height >= layout.height;
  // Start the asset read alongside layout. Reuse one image across tab
  // switches, but release it in the background or when memory is tight.
  const surfaceArt = useImage(
    Platform.OS === "android" &&
      foreground &&
      (showGuitar || !trimArtwork) &&
      (coversStage || !layout.width)
      ? require("../../../assets/images/screen-background/tuner-grand-auditorium.webp")
      : null
  );
  const surface = showGuitar && coversStage ? surfaceArt : null;
  // Keep only a short row of controls behind the editor or another tab.
  // Unmount the drawing surface, strings and fret overlays while hidden.
  const keepControls =
    foreground &&
    layout.width > 0 &&
    progression.length * chordPartMinWidth <= layout.width &&
    !canCollapseChords &&
    !draggingChord &&
    !recordMenu &&
    !fingeringChord &&
    !tempoSettings &&
    !audioSongId;
  useEffect(() => {
    if (!focused) return;
    NativeModules.ScreenOrientation?.setPortrait(!tabWindowOpen);
    return () => NativeModules.ScreenOrientation?.setPortrait(false);
  }, [focused, tabWindowOpen]);
  const touchContext = useMemo(
    () => ({
      active,
      status: tablature.status,
      tabWindowOpen,
      audioInterruption,
      zoomAdjusting,
      frame
    }),
    [
      active,
      tablature.status,
      tabWindowOpen,
      audioInterruption,
      zoomAdjusting,
      frame
    ]
  );
  useLayoutEffect(() => {
    const controller = new AbortController();
    strokePlayback.current = controller;
    return () => controller.abort();
  }, [active, audioInterruption, tabWindowOpen]);

  const liveTouchContext = useRef<typeof touchContext | null>(null);
  const strumTouchContext = useRef<typeof touchContext | null>(null);

  useLayoutEffect(() => {
    const previous = liveTouchContext.current;
    // Let an ongoing strum finish its own pause of tab playback. Any later
    // transport, navigation or interruption change revokes that handoff.
    if (
      strumTouchContext.current !== previous ||
      touchContext.status !== "idle" ||
      touchContext.active !== previous?.active ||
      touchContext.tabWindowOpen !== previous?.tabWindowOpen ||
      touchContext.audioInterruption !== previous?.audioInterruption ||
      touchContext.zoomAdjusting !== previous?.zoomAdjusting ||
      touchContext.frame !== previous?.frame
    )
      strumTouchContext.current = null;
    liveTouchContext.current = touchContext;
  }, [touchContext]);
  useLayoutEffect(
    () => () => {
      liveTouchContext.current = null;
      strumTouchContext.current = null;
    },
    []
  );

  useLayoutEffect(() => {
    const requests = pendingPlucks.current;
    return () => {
      requests.forEach((request) => request.controller.abort());
      requests.clear();
    };
  }, [
    active,
    pitchKey,
    tabWindowOpen,
    audioInterruption,
    frame,
    zoomAdjusting
  ]);

  useLayoutEffect(() => {
    touches.value = {};
    stringBends.value = [];
  }, [frame, zoomAdjusting, touches, stringBends]);

  useEffect(() => {
    if (tabOwnsAudio) stopBacking();
  }, [tabOwnsAudio, stopBacking]);

  useEffect(() => {
    const listener = performanceAudio.listen((event) => {
      if (event.state !== "playbackInterrupted") return;
      liveTouchContext.current = null;
      strumTouchContext.current = null;
      setAudioInterruption((value) => value + 1);
      void finishGuitarTake(false);
      prepared.current.clear();
      pauseTabPlayback();
      stopBacking();
    });
    return () => listener.remove();
  }, [finishGuitarTake, pauseTabPlayback, stopBacking]);

  useEffect(() => {
    MicrophoneStream.setKeepAwake(practiceOpen && active, "tablature-practice");
    return () => MicrophoneStream.setKeepAwake(false, "tablature-practice");
  }, [active, practiceOpen]);

  useEffect(() => {
    const listener = AppState.addEventListener("change", (state) => {
      const next = state === "active";
      const leaving = foregroundAudio.current && !next;
      foregroundAudio.current = next;
      if (leaving) prepared.current.clear();
      if (leaving && focused) {
        stopMetronomeSounds(metronomeVoice);
        stopBacking();
      }
      setForeground(next);
    });
    return () => listener.remove();
  }, [focused, metronomeVoice, stopBacking]);
  useEffect(() => {
    if (!active) {
      setZoomAdjusting(false);
      setPlaying(false);
      setMetronome(false);
      linkedMetronome.current = false;
      plucks.value = [];
      return;
    }
    return () => {
      performanceAudio.stopPlayback();
    };
  }, [active, plucks]);
  const wantsClick = active && metronome && !tabOwnsAudio;
  const playMeter = `${beats}/${beatUnit}` as const;
  const measureBeatMs = metronomeBeatMs({
    bpm: tempo,
    meter: playMeter,
    sound: clickSettings.sound
  });
  const drumGroove =
    clickSettings.sound === "drums" &&
    (clickSettings.volume > 0 || clickSettings.vibration)
      ? clickSettings.groove
      : null;
  const legacyDrumAccent =
    !performanceAudio.drumGrooveLoopSupported && clickSettings.accent;
  // Opening the editor cancels speculative warming only. Keep an explicitly
  // requested loop and its downbeat until another transport takes over.
  const needsDrums = wantsClick || (active && !tabOwnsAudio && !tabWindowOpen);
  const drumRequest = useMemo(
    () =>
      needsDrums && drumGroove
        ? {
            groove: drumGroove,
            accent: legacyDrumAccent,
            meter: playMeter,
            beats,
            measureBeatMs
          }
        : null,
    [needsDrums, drumGroove, legacyDrumAccent, playMeter, beats, measureBeatMs]
  );
  const drumWork = useRef<{
    controller: AbortController;
    done: Promise<boolean>;
  } | null>(null);
  const [readyDrums, setReadyDrums] = useState<typeof drumRequest>(null);
  // A cold downbeat must wait for the mix. An already moving chord clock
  // keeps its phase when the user adds a click or changes tempo.
  const waitingForDrums =
    wantsClick &&
    performanceAudio.hasMetronomeVoice &&
    drumRequest &&
    readyDrums !== drumRequest;
  const runClick = wantsClick && !waitingForDrums;
  const liveDrums = !!(
    wantsClick &&
    drumRequest &&
    performanceAudio.drumGrooveLoopSupported &&
    performanceAudio.drumPositionMs &&
    performanceAudio.startDrumGrooveAt
  );
  // While a replacement is being mixed, the old track still owns the beat.
  const holdingDrums =
    liveDrums &&
    waitingForDrums &&
    clock.current.click &&
    clock.current.beats === beats &&
    clock.current.beatUnit === beatUnit;
  const transportBeatMs = holdingDrums ? clock.current.beatMs : measureBeatMs;
  const runChords =
    active &&
    playing &&
    !!progression.length &&
    !tabOwnsAudio &&
    (!waitingForDrums || clock.current.playing);
  useLayoutEffect(() => {
    if (!runChords)
      scheduleOnUI(showChord, highlight, {
        index: selected,
        part: selectedPart
      });
  }, [runChords, selected, selectedPart, highlight]);
  const changingChords =
    runChords && (progression.length > 1 || progression[0].length > 1);
  useEffect(() => {
    // Only the visible chord strip needs frame-accurate highlighting.
    highlightClock.setActive(changingChords && !tabWindowOpen);
    return () => highlightClock.setActive(false);
  }, [highlightClock, changingChords, tabWindowOpen]);
  useEffect(() => {
    if (active && !runClick && !tabOwnsAudio && !tabWindowOpen)
      return preloadClick(clickSettings, beats, measureBeatMs);
  }, [
    active,
    beats,
    clickSettings,
    measureBeatMs,
    runClick,
    tabOwnsAudio,
    tabWindowOpen
  ]);
  useEffect(
    () => () => {
      drumWork.current?.controller.abort();
      drumWork.current = null;
    },
    [drumRequest]
  );
  useEffect(() => {
    if (!drumRequest) return;
    const prepare = () => {
      if (!foregroundAudio.current) return;
      if (drumWork.current) return drumWork.current;
      const controller = new AbortController();
      const done = prepareDrumLoop(
        drumRequest,
        drumRequest.measureBeatMs,
        drumRequest.beats,
        controller.signal
      )
        .then(() => true)
        .catch((error) => {
          if (!controller.signal.aborted) {
            drumWork.current = null;
            console.warn("Could not warm guitar metronome drums", error);
          }
          return false;
        });
      return (drumWork.current = { controller, done });
    };
    if (!wantsClick) {
      const timer = setTimeout(prepare, 120);
      return () => clearTimeout(timer);
    }
    if (performanceAudio.hasMetronomeVoice) {
      const work = prepare();
      if (work)
        void work.done.then((success) => {
          if (work.controller.signal.aborted) return;
          if (success) setReadyDrums(drumRequest);
          else stopBacking();
        });
    } else {
      drumWork.current?.controller.abort();
      drumWork.current = null;
    }
    return () => {
      drumWork.current?.controller.abort();
      drumWork.current = null;
      setReadyDrums(null);
    };
  }, [drumRequest, wantsClick, stopBacking]);
  // Joining a running drum loop must not tear down the native player.
  useEffect(() => {
    if (liveDrums) return () => stopMetronomeSounds(metronomeVoice);
  }, [liveDrums, metronomeVoice]);
  const chordDrivenClock =
    runChords &&
    !(
      (runClick || holdingDrums) &&
      clickSettings.sound === "drums" &&
      performanceAudio.hasMetronomeVoice
    );
  useEffect(() => {
    if (holdingDrums) return;
    const transport = clock.current;
    transport.click = runClick;
    if (!runClick && !chordDrivenClock) {
      transport.beatMs = 0;
      transport.playing = false;
      return;
    }
    const now = playClockNow();
    const beatMs = measureBeatMs;
    const restart =
      !transport.beatMs ||
      (chordDrivenClock && !transport.playing) ||
      transport.beats !== beats ||
      transport.beatUnit !== beatUnit;
    if (restart) {
      transport.origin = now;
      transport.firstChord = selection.current.index;
    } else if (beatMs !== transport.beatMs) {
      const elapsedBeats = (now - transport.origin) / transport.beatMs;
      transport.origin = now - elapsedBeats * beatMs;
    }
    transport.beatMs = beatMs;
    transport.beats = beats;
    transport.beatUnit = beatUnit;
    const origin = transport.origin;
    if (!runClick) return;
    const stop = startFreePlayMetronome(
      clickSettings,
      beats,
      beatMs,
      origin,
      restart,
      metronomeVoice,
      playClockNow,
      playMeter
    );
    // Seekable live drums are released by the session effect above.
    if (!liveDrums) return stop;
  }, [
    holdingDrums,
    liveDrums,
    runClick,
    chordDrivenClock,
    beats,
    beatUnit,
    playMeter,
    measureBeatMs,
    clickSettings,
    metronomeVoice
  ]);

  useEffect(() => {
    const transport = clock.current;
    if (runChords && !transport.playing && !chordDrivenClock) {
      // Keep the selected chord in the current bar, even after several
      // drum-only bars. The next chord enters on the next downbeat.
      const bars = Math.floor(
        Math.max(0, playClockNow() - transport.origin) /
          (transport.beatMs * beats)
      );
      transport.firstChord =
        (selection.current.index +
          progression.length -
          (bars % progression.length)) %
        progression.length;
    }
    transport.playing = runChords;
    if (!runChords) return;
    const { beatMs, firstChord } = transport;
    let origin = transport.origin;
    // Keep the entire progression on the gesture thread. Even if JS misses
    // multiple boundaries, each crossing uses the shape at its own timestamp.
    let chordClock: ChordClock | undefined;
    if (changingChords && !tabWindowOpen) {
      const open = [0, 0, 0, 0, 0, 0];
      chordClock = {
        measures: progression.map((parts) =>
          parts.map((name) => shapeForChord(name)?.frets ?? open)
        ),
        firstChord,
        origin,
        beatMs,
        beats
      };
      timedFrets.value = chordClock;
      nextHighlight.value = 0;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const advance = () => {
      const elapsed = Math.max(0, (playClockNow() - origin) / beatMs);
      const position = measurePosition(progression, firstChord, elapsed, beats);
      const parts = progression[position.index].length;
      const next =
        (Math.floor(elapsed / beats) + (position.part + 1) / parts) * beats;
      const boundary = origin + next * beatMs;
      // The UI clock may already have painted this boundary. Compare on
      // that thread so the fallback never blocks JS or repaints every label.
      scheduleOnUI(showChord, highlight, position, boundary);
      // The chord display and ringing strings share this selection. A deferred
      // transition can stay pending while the player keeps strumming.
      setSelected(position.index);
      setSelectedPart(position.part);
      if (tabWindowOpen || (progression.length === 1 && parts === 1)) return;
      timer = setTimeout(
        advance,
        Math.max(1, Math.ceil(boundary - playClockNow()))
      );
    };
    // The audio clock keeps running. Catch up once on close or interruption
    // instead of rerendering the editor at every hidden chord boundary.
    if (tabWindowOpen) return advance;
    advance();
    // Follow the presented audio, including output latency and clock drift.
    // Never replay a chord boundary when a timestamp arrives late.
    let disposed = false;
    let poll: ReturnType<typeof setTimeout> | undefined;
    const readPosition = performanceAudio.drumPositionMs;
    if (chordClock && liveDrums && !chordDrivenClock && readPosition) {
      const bar = beatMs * beats;
      const align = async () => {
        const sent = playClockNow();
        const position = await readPosition().catch(() => -1);
        if (disposed) return;
        const now = playClockNow();
        const delta = (sent + now) / 2 - origin - position;
        const error = delta - Math.round(delta / bar) * bar;
        let retry = position < 0 || now - sent > 32;
        if (!retry && Math.abs(error) > 8 && chordClock) {
          const before = chordAt(chordClock, now);
          const corrected = { ...chordClock, origin: origin + error };
          const after = chordAt(corrected, now);
          if (before.index === after.index && before.part === after.part) {
            transport.origin = origin = corrected.origin;
            timedFrets.value = chordClock = corrected;
            nextHighlight.value = 0;
            clearTimeout(timer);
            advance();
          } else retry = true;
        }
        poll = setTimeout(align, retry ? 350 : Math.max(1500, bar));
      };
      poll = setTimeout(align, 400);
    }
    return () => {
      disposed = true;
      clearTimeout(poll);
      clearTimeout(timer);
      timedFrets.value = null;
    };
  }, [
    runChords,
    chordDrivenClock,
    liveDrums,
    transportBeatMs,
    beats,
    beatUnit,
    progression,
    shapeForChord,
    highlight,
    changingChords,
    tabWindowOpen,
    nextHighlight,
    timedFrets
  ]);
  const upcomingPitches = runChords ? nextStroke?.pitches : undefined;
  useLayoutEffect(() => {
    if (!active || tabPlayback || tabWindowOpen || !foregroundAudio.current)
      return;
    const controller = new AbortController();
    const { signal } = controller;
    for (const [index, voice] of ringing.current) {
      const { direction, strings, started, volume } = voice;
      const midi = pitches[index];
      const pitch = direction ? pitchKey : String(midi);
      if (voice.pitch === pitch) continue;
      const valid = () =>
        !signal.aborted &&
        foregroundAudio.current &&
        ringing.current.get(index) === voice;
      const silence = () => {
        if (!valid()) return;
        ringing.current.delete(index);
        if (soundingStroke.current?.anchor === index) {
          const { overlap } = soundingStroke.current;
          if (overlap !== undefined) {
            performanceAudio.stopGuitarString(overlap);
            guitarTake.current?.release(overlap);
          }
          soundingStroke.current = null;
        }
        performanceAudio.stopGuitarString(index);
        guitarTake.current?.release(index);
      };
      const changePitch = async () => {
        if (playClockNow() - started >= 3000) return silence();
        let wave: string | undefined;
        let key: string;
        if (direction) {
          const shape = strings
            ? pitches.map((note, i) => (strings.includes(i) ? note : null))
            : pitches;
          if (shape.every((note) => note === null)) return silence();
          if (!strings && recordedStrokeChord) {
            key = `live-brush:${recordedStrokeChord}:${direction}`;
            const source = readLiveStrokes(recordedStrokeChord)?.[direction];
            // A natively prepared FLAC needs PCM only for this sustain cut.
            if (source)
              wave = await performanceAudio.sustainBrush(
                key,
                source,
                Math.round(playClockNow() - started),
                valid
              );
          } else {
            key = liveBrushKey(shape, direction);
            wave =
              preparedGuitarWave(key) ??
              (await prepareLiveBrush(shape, direction, signal));
          }
        } else {
          if (midi === null) return silence();
          key = `440:${midi}:string${index}`;
          if (!preparedGuitarWave(key))
            await warmGuitar([midi], 440, signal, index);
          wave = preparedGuitarWave(key);
        }
        if (!valid()) return;
        const age = Math.round(playClockNow() - started);
        const tail = wave && sustainWave(wave, age);
        if (!tail) return silence();
        const tailKey = `ring:${key}:${age}`;
        const ready = await performanceAudio.prepareFingering(
          tailKey,
          tail,
          signal
        );
        if (!valid()) return;
        if (!ready) return silence();
        voice.pitch = pitch;
        const next = direction ? nextBrushVoice(index) : index;
        if (direction) {
          const releases = releasingStrokes.current;
          clearTimeout(releases.get(next));
          releases.delete(next);
          ringing.current.delete(index);
          ringing.current.set(next, voice);
          soundingStroke.current = {
            anchor: next,
            voicing: pitch,
            sustain: true
          };
        }
        performanceAudio.dynamicGuitarString(tailKey, next, volume, 0);
        guitarTake.current?.pluck(next, tail, undefined, volume);
        if (direction)
          releaseBrush(releasingStrokes.current, index, guitarTake.current);
      };
      void changePitch().catch(silence);
    }
    return () => controller.abort();
  }, [
    active,
    pitches,
    pitchKey,
    recordedStrokeChord,
    tabPlayback,
    tabWindowOpen
  ]);
  useEffect(() => {
    if (!active || tabPlayback || tabWindowOpen) {
      warmingChord.value = false;
      // A tab switch stops playback but keeps native samples. Retain only
      // the current shapes' keys. Clearing wantedStrings forces a revision
      // check on return, including for strings common to both shapes.
      if (
        !active &&
        foregroundAudio.current &&
        !tabPlayback &&
        !tabWindowOpen
      ) {
        for (const key of prepared.current.keys())
          if (!wantedStrings.current.has(key)) prepared.current.delete(key);
      } else prepared.current.clear();
      wantedStrings.current.clear();
      return;
    }
    const controller = new AbortController();
    const notes = currentPitches.current;
    // Keep PCM only for the two active shapes under memory pressure. A
    // confirmed native key can outlive its JS audio until the next write.
    const wanted = new Set<string>();
    for (const shape of [notes, upcomingPitches]) {
      shape?.forEach((midi, index) => {
        if (midi !== null) wanted.add(`440:${midi}:string${index}`);
      });
    }
    const currentRevision = performanceAudio.preparedFingeringSupported
      ? performanceAudio.guitarCacheRevision
      : undefined;
    for (const [key, revision] of prepared.current)
      if (
        (!wanted.has(key) || !wantedStrings.current.has(key)) &&
        (revision === undefined || revision !== currentRevision)
      )
        prepared.current.delete(key);
    wantedStrings.current = wanted;
    warmingChord.value = true;
    notes.forEach((midi, index) => {
      if (previousPitches.current[index] !== midi) {
        // A ringing voice is replaced at its current playback position above.
        if (
          !ringing.current.has(index) &&
          !clock.current.playing &&
          soundingStroke.current?.anchor !== index &&
          !releasingStrokes.current.has(index)
        ) {
          performanceAudio.stopGuitarString(index);
          guitarTake.current?.release(index);
        }
      }
    });
    previousPitches.current = notes;
    void (async () => {
      try {
        for (const shape of [notes, upcomingPitches]) {
          if (!shape) continue;
          for (let index = 0; index < shape.length; index++) {
            if (controller.signal.aborted) break;
            const midi = shape[index];
            if (
              midi === null ||
              prepared.current.has(`440:${midi}:string${index}`)
            )
              continue;
            try {
              const revision = performanceAudio.guitarCacheRevision;
              await warmGuitar(
                [midi],
                440,
                controller.signal,
                index,
                undefined,
                false,
                !guitarTake.current
              );
              if (!controller.signal.aborted)
                prepared.current.set(`440:${midi}:string${index}`, revision);
            } catch {
              // A later touch can retry this string. Keep warming the other ones.
            }
          }
        }
        // Later uploads invalidate earlier residency checks. Confirm only
        // stale voices of the current chord before the first attack.
        const revision = performanceAudio.guitarCacheRevision;
        if (
          controller.signal.aborted ||
          !performanceAudio.preparedFingeringSupported ||
          revision === undefined
        )
          return;
        notes.forEach((midi, index) => {
          if (midi === null) return;
          const key = `440:${midi}:string${index}`;
          if (
            !prepared.current.has(key) ||
            prepared.current.get(key) === revision
          )
            return;
          void performanceAudio
            .prepareFingering(key, "")
            .then((ready) => {
              if (
                ready &&
                !controller.signal.aborted &&
                performanceAudio.guitarCacheRevision === revision
              )
                prepared.current.set(key, revision);
            })
            .catch(() => {});
        });
      } finally {
        if (!controller.signal.aborted) warmingChord.value = false;
      }
    })();
    return () => controller.abort();
  }, [
    active,
    audioInterruption,
    pitchKey,
    upcomingPitches,
    tabPlayback,
    tabWindowOpen,
    warmingChord
  ]);
  // Reuse a confirmed PCM hit during repeated strokes. Any concurrent
  // upload invalidates the check, including uploads from other screens.
  const probeStroke = useCallback(
    async (key: string, signal = strokePlayback.current?.signal) => {
      const revision = performanceAudio.guitarCacheRevision;
      if (revision !== undefined && prepared.current.get(key) === revision)
        return true;
      const ready = await performanceAudio.prepareFingering(key, "");
      if (
        ready &&
        revision !== undefined &&
        signal &&
        !signal.aborted &&
        performanceAudio.guitarCacheRevision === revision
      )
        prepared.current.set(key, revision);
      return ready;
    },
    []
  );
  useEffect(() => {
    if (
      !active ||
      tabPlayback ||
      tabWindowOpen ||
      !performanceAudio.preparedFingeringSupported
    )
      return;
    const controller = new AbortController();
    const prepare = setTimeout(() => {
      const voicings = [
        { chord: recordedStrokeChord, pitches },
        ...(nextStroke && nextStroke.pitches.join(",") !== pitchKey
          ? [nextStroke]
          : [])
      ];
      const sources = voicings.map(({ chord, pitches }) => {
        const pending: PreparedStroke[] = [];
        if (!chord) return { pending, pitches };
        const voicing = pitches.join(",");
        for (const direction of ["down", "up"] as const) {
          const cacheKey = `${voicing}:${direction}`;
          const cache = recordedStrokes.current;
          const cached = cache.get(cacheKey);
          if (cached) {
            cache.delete(cacheKey);
            cache.set(cacheKey, cached);
            pending.push(cached);
            continue;
          }
          const stroke = loadRecordedStroke(chord, direction, voicing);
          if (!stroke) continue;
          cache.set(cacheKey, stroke);
          const oldest = cache.keys().next().value;
          if (cache.size > 6 && oldest !== undefined) cache.delete(oldest);
          pending.push(stroke);
        }
        return pending.length ? { pending } : { pending, pitches };
      });
      // Prepare the current chord before the next one, even when the current
      // chord needs a synthetic brush and the next chord has a recording.
      void (async () => {
        for (const { pending, pitches } of sources) {
          for (const stroke of pending) {
            if (controller.signal.aborted) return;
            const ready = await probeStroke(
              stroke.key,
              controller.signal
            ).catch(() => false);
            if (!ready && !controller.signal.aborted)
              await performanceAudio
                .prepareFingering(stroke.key, stroke.wave, controller.signal)
                .catch(() => false);
          }
          if (!pitches || pitches.filter((midi) => midi !== null).length < 3)
            continue;
          for (const direction of ["down", "up"] as const) {
            if (controller.signal.aborted) return;
            const key = liveBrushKey(pitches, direction);
            try {
              if (await probeStroke(key, controller.signal)) continue;
              const wave = await prepareLiveBrush(
                pitches,
                direction,
                controller.signal
              );
              if (!controller.signal.aborted)
                await performanceAudio.prepareFingering(
                  key,
                  wave,
                  controller.signal
                );
            } catch {
              // A later sweep retries if background preparation was interrupted.
            }
          }
        }
      })();
    }, 0);
    return () => {
      controller.abort();
      clearTimeout(prepare);
    };
  }, [
    active,
    audioInterruption,
    nextStroke,
    pitchKey,
    pitches,
    probeStroke,
    recordedStrokeChord,
    tabPlayback,
    tabWindowOpen
  ]);
  useLayoutEffect(() => {
    const releases = releasingStrokes.current;
    const voices = ringing.current;
    return () => {
      voices.clear();
      if (pendingStroke.current) {
        clearTimeout(pendingStroke.current.timer);
        pendingStroke.current = null;
      }
      const sounding = soundingStroke.current;
      if (sounding) {
        for (const index of [sounding.anchor, sounding.overlap]) {
          if (index === undefined) continue;
          performanceAudio.stopGuitarString(index);
          guitarTake.current?.release(index);
        }
        soundingStroke.current = null;
      }
      for (const [anchor, timer] of releases) {
        clearTimeout(timer);
        performanceAudio.stopGuitarString(anchor);
        guitarTake.current?.release(anchor);
      }
      releases.clear();
    };
  }, [active, audioInterruption, tabPlayback, tabWindowOpen]);
  const prepareTouchedString = useCallback(
    (index: number, midi: number, attack?: () => void) => {
      const pending = pendingPlucks.current.get(index);
      const needsWave = !!guitarTake.current;
      if (
        pending?.context === touchContext &&
        pending.midi === midi &&
        (!needsWave || pending.needsWave)
      ) {
        // A second real pluck supersedes an inaudible pending one. Merely
        // touching the same string leaves the captured attack untouched.
        if (attack) pending.attack = attack;
        return;
      }
      pending?.controller.abort();
      const controller = new AbortController();
      const request = {
        controller,
        context: touchContext,
        midi,
        attack,
        needsWave
      };
      pendingPlucks.current.set(index, request);
      const revision = performanceAudio.guitarCacheRevision;
      void warmGuitar(
        [midi],
        440,
        controller.signal,
        index,
        undefined,
        true,
        !needsWave
      )
        .then(() => {
          if (
            !foregroundAudio.current ||
            controller.signal.aborted ||
            (liveTouchContext.current !== touchContext &&
              strumTouchContext.current !== touchContext)
          )
            return;
          if (currentPitches.current[index] === midi)
            prepared.current.set(`440:${midi}:string${index}`, revision);
          request.attack?.();
        })
        .catch(() => {})
        .finally(() => {
          if (pendingPlucks.current.get(index) === request)
            pendingPlucks.current.delete(index);
        });
    },
    [touchContext]
  );
  const warmContact = useCallback(
    (index: number, fret: number) => {
      const midi = guitarMidi[index] + fret;
      if (
        liveTouchContext.current === touchContext &&
        currentPitches.current[index] === midi &&
        !prepared.current.has(`440:${midi}:string${index}`)
      )
        prepareTouchedString(index, midi);
    },
    [prepareTouchedString, touchContext]
  );

  const soundStrings = useCallback(
    function soundStrings(
      attacks: PlayedString[],
      stroke?: StrokeSound,
      preparingAttack?: number,
      sample?: PreparedStroke
    ) {
      // UI-thread touches can reach JS after navigation or a new recording.
      // Only the context that received the touch may play or capture it.
      if (
        (liveTouchContext.current !== touchContext &&
          strumTouchContext.current !== touchContext) ||
        !foregroundAudio.current ||
        !touchContext.active ||
        touchContext.tabWindowOpen ||
        touchContext.zoomAdjusting
      )
        return;
      const sequence = preparingAttack ?? ++attackSequence.current;
      if (preparingAttack === undefined) {
        if (tabPlayback) {
          strumTouchContext.current = touchContext;
          pauseTabPlayback();
        }
        captureTabNotes(
          attacks.map(({ index, frets }) => ({
            string: index,
            fret: frets[index]!
          }))
        );
      }
      if (stroke && preparingAttack === undefined) {
        const signal = strokePlayback.current?.signal;
        const prepare = async () => {
          const recording = stroke.recording;
          if (recording) {
            try {
              if (
                (await (stroke.recordedReady ?? probeStroke(recording.key))) ||
                (!signal?.aborted &&
                  (await performanceAudio.prepareFingering(
                    recording.key,
                    recording.wave,
                    signal,
                    true
                  )))
              )
                return recording;
            } catch {
              if (signal?.aborted) return;
            }
          }
          if (
            signal?.aborted ||
            attacks.some(({ index }) => lastSounded.current[index] > sequence)
          )
            return;
          const fullVoicing = guitarVoicing(stroke.target ?? attacks[0].frets);
          const voicing = stroke.target
            ? fullVoicing
            : fullVoicing.map((midi, index) =>
                attacks.some((hit) => hit.index === index) ? midi : null
              );
          const key = liveBrushKey(voicing, stroke.direction);
          const resident = await (stroke.mixedReady ?? probeStroke(key));
          // Never synthesize a missing brush in the touch path. The next
          // attack can arrive before it finishes. Fall back to the actual
          // strings, which also supply the individual WAVs for a take.
          if (signal?.aborted || !resident || guitarTake.current) return;
          return { key, wave: "", voicing: fullVoicing.join(",") };
        };
        // Bound the remaining lookup even without a metronome. Late samples
        // must never replay a stroke already sounded by its individual notes.
        let finished = false;
        let timer: ReturnType<typeof setTimeout> | undefined;
        const finish = (prepared?: PreparedStroke) => {
          if (finished) return;
          finished = true;
          clearTimeout(timer);
          if (signal?.aborted) return;
          soundStrings(attacks, undefined, sequence, prepared);
        };
        timer = setTimeout(finish, timedBrushWaitMs);
        void prepare().then(finish, () => finish());
        return;
      }
      // A slow native preparation may resolve after the opposite stroke or a
      // pluck. Never let the older recording silence an attack already heard.
      if (
        preparingAttack !== undefined &&
        attacks.some(({ index }) => lastSounded.current[index] > sequence)
      )
        return;
      const sounding = soundingStroke.current;
      const releases = releasingStrokes.current;
      const reuseVoice = (index: number) => {
        clearTimeout(releases.get(index));
        releases.delete(index);
      };
      const releaseStroke = (anchor: number) => {
        ringing.current.delete(anchor);
        releaseBrush(releases, anchor, guitarTake.current);
      };
      if (sample) {
        const anchor = nextBrushVoice(sounding?.anchor);
        const take = guitarTake.current;
        const strength =
          attacks.reduce((total, hit) => total + hit.strength, 0) /
          attacks.length;
        reuseVoice(anchor);
        const volume = 0.42 + 0.55 * strength;
        const intensity = guitarHaptics
          ? stringHapticIntensity(
              hapticStrength,
              strength,
              Platform.OS === "ios"
            )
          : 0;
        performanceAudio.dynamicGuitarString(
          sample.key,
          anchor,
          volume,
          intensity
        );
        if (sample.wave) take?.pluck(anchor, sample.wave, undefined, volume);
        // Native playback can start after a JS release timer has fired.
        // Let the mixer replace the older of two matching strokes on reuse.
        const overlap =
          sounding && !sounding.sustain && sounding.voicing === sample.voicing
            ? sounding.anchor
            : undefined;
        soundingStroke.current = { anchor, voicing: sample.voicing, overlap };
        const partial = attacks[0].frets.some(
          (fret, i) => fret !== null && !attacks.some((a) => a.index === i)
        );
        ringing.current.set(anchor, {
          started: playClockNow(),
          volume,
          pitch: sample.voicing,
          direction: sample.key.endsWith(":up") ? "up" : "down",
          strings: partial ? attacks.map((a) => a.index) : undefined
        });
        if (overlap !== undefined) ringing.current.delete(overlap);
        else if (sounding) releaseStroke(sounding.anchor);
        for (const { index } of attacks) {
          lastSounded.current[index] = sequence;
          ringing.current.delete(index);
          performanceAudio.stopGuitarString(index);
          take?.release(index);
        }
        return;
      }
      const voicing = guitarVoicing(attacks[0].frets).join(",");
      attacks.forEach(({ index, strength, frets: struckFrets }) => {
        const midi = guitarMidi[index] + struckFrets[index]!;
        const key = `440:${midi}:string${index}`;
        const take = guitarTake.current;
        const wave = take && preparedGuitarWave(key);
        const volume = 0.065 + 0.205 * Math.pow(strength, 0.7);
        const intensity = guitarHaptics
          ? stringHapticIntensity(
              hapticStrength,
              strength,
              Platform.OS === "ios"
            )
          : 0;
        const sound = () => {
          if (lastSounded.current[index] > sequence) return;
          lastSounded.current[index] = sequence;
          const previous = soundingStroke.current;
          performanceAudio.dynamicGuitarString(key, index, volume, intensity);
          ringing.current.set(index, {
            started: playClockNow(),
            volume,
            pitch: String(midi)
          });
          if (
            previous &&
            !clock.current.playing &&
            previous.voicing !== voicing
          ) {
            soundingStroke.current = null;
            releaseStroke(previous.anchor);
            if (previous.overlap !== undefined) releaseStroke(previous.overlap);
          }
          const currentTake = guitarTake.current;
          const recordingWave =
            currentTake && (wave ?? preparedGuitarWave(key));
          if (recordingWave)
            currentTake?.pluck(index, recordingWave, undefined, volume);
        };
        // Reuse a confirmed hit until another sample could have evicted it.
        const revision = performanceAudio.guitarCacheRevision;
        if (
          (performanceAudio.preparedFingeringSupported
            ? revision !== undefined && prepared.current.get(key) === revision
            : prepared.current.has(key)) &&
          (!take || wave)
        )
          sound();
        else prepareTouchedString(index, midi, sound);
      });
    },
    [
      captureTabNotes,
      probeStroke,
      prepareTouchedString,
      guitarHaptics,
      hapticStrength,
      pauseTabPlayback,
      tabPlayback,
      touchContext
    ]
  );
  const playStrings = useCallback(
    (
      hits: PlayedString[],
      motion?: StrokeMotion,
      lifted?: number[],
      reversed?: number[],
      upcoming?: PlayedString["frets"]
    ) => {
      const finishStroke = (attacks: PlayedString[], sound: StrokeSound) => {
        soundStrings(
          attacks,
          attacks.length >= 3 && performanceAudio.preparedFingeringSupported
            ? sound
            : undefined
        );
      };
      // Only a completed brush can anticipate a chord change. Partial sweeps
      // and picked notes retain the strings the player actually touched.
      const finishBrush = (attacks: PlayedString[], sound: StrokeSound) => {
        const first = attacks[0].frets;
        const target = upcoming ?? attacks[attacks.length - 1].frets;
        if (
          clock.current.playing &&
          first.every(
            (fret, i) => fret === null || attacks.some((a) => a.index === i)
          ) &&
          target.some((fret, i) => fret !== first[i])
        ) {
          const voicing = guitarVoicing(target).join(",");
          const recording = recordedStrokes.current.get(
            `${voicing}:${sound.direction}`
          );
          finishStroke(attacks, {
            direction: sound.direction,
            target,
            recording
          });
        } else finishStroke(attacks, sound);
      };
      const expire = () => {
        const timer = setTimeout(() => {
          const pending = pendingStroke.current;
          if (pending?.timer !== timer) return;
          pendingStroke.current = null;
          finishStroke(pending.attacks, {
            direction: pending.motion.direction
          });
        }, 60);
        return timer;
      };
      const previous = pendingStroke.current;
      if (
        !hits.length &&
        (!previous ||
          (!lifted?.includes(previous.motion.pointer) &&
            !reversed?.includes(previous.motion.pointer)))
      )
        return;
      if (previous) {
        const sameStroke =
          motion &&
          !reversed?.includes(previous.motion.pointer) &&
          motion.pointer === previous.motion.pointer &&
          motion.started === previous.motion.started &&
          motion.direction === previous.motion.direction;
        const combined = previous.attacks.concat(hits);
        if (sameStroke && matchesStrokePrefix(combined, previous.expected)) {
          if (combined.length === previous.expected.length) {
            clearTimeout(previous.timer);
            pendingStroke.current = null;
            finishBrush(combined, previous.sound);
          } else if (lifted?.includes(previous.motion.pointer)) {
            clearTimeout(previous.timer);
            pendingStroke.current = null;
            finishStroke(combined, { direction: previous.motion.direction });
          } else {
            // Measure inactivity, not total travel across five or six strings.
            clearTimeout(previous.timer);
            previous.timer = expire();
            previous.attacks = combined;
          }
          return;
        }
        clearTimeout(previous.timer);
        pendingStroke.current = null;
        finishStroke(previous.attacks, {
          direction: previous.motion.direction
        });
      }
      if (!hits.length) return;
      const struckFrets = hits[0].frets;
      if (motion && performanceAudio.preparedFingeringSupported) {
        const struckShape = guitarVoicing(struckFrets);
        const voicing = struckShape.join(",");
        const active = activeRecording.current;
        const sample =
          recordedStrokes.current.get(`${voicing}:${motion.direction}`) ??
          (active.chord &&
          voicing === active.voicing &&
          (motion.millisecondsPerString <= 38 || hits.length >= 3)
            ? loadRecordedStroke(active.chord, motion.direction, voicing)
            : undefined);
        const expected = struckFrets.flatMap((fret, index) =>
          fret === null ? [] : [index]
        );
        if (motion.direction === "up") expected.reverse();
        const first = expected.indexOf(hits[0].index);
        const remaining = expected.slice(first);
        const sound = {
          direction: motion.direction,
          recording: first === 0 ? sample : undefined
        };
        if (
          first >= 0 &&
          remaining.length >= 3 &&
          (sound.recording || motion.millisecondsPerString <= 38) &&
          matchesStrokePrefix(hits, remaining)
        ) {
          if (hits.length === remaining.length) {
            finishBrush(hits, sound);
            return;
          }
          if (
            !lifted?.includes(motion.pointer) &&
            motion.millisecondsPerString <= 38
          ) {
            pendingStroke.current = {
              motion,
              expected: remaining,
              attacks: hits,
              timer: expire(),
              // Start the native lookup before the last string in either kind of sweep.
              sound: sound.recording
                ? {
                    ...sound,
                    recordedReady: probeStroke(sound.recording.key).catch(
                      () => false
                    )
                  }
                : {
                    ...sound,
                    mixedReady: probeStroke(
                      liveBrushKey(
                        guitarVoicing(struckFrets).map((midi, index) =>
                          remaining.includes(index) ? midi : null
                        ),
                        motion.direction
                      )
                    ).catch(() => false)
                  }
            };
            return;
          }
          if (motion.millisecondsPerString <= 38 && hits.length >= 3) {
            finishStroke(hits, { direction: motion.direction });
            return;
          }
        }
      }
      soundStrings(hits);
    },
    [probeStroke, soundStrings]
  );
  const stringHandlers = useMemo(() => {
    // A small final move near a string can make a fast brush look like a
    // pluck. Measure the continuous sweep, restarting after a pause or turn.
    const sweepTiming = (
      touch: (typeof touches.value)[number],
      position: number,
      time: number
    ) => {
      "worklet";
      const last = touch.lastSweep;
      const continuing =
        last &&
        time - last.time <= 105 &&
        (position - touch.position) * last.direction > 0;
      const startPosition = continuing ? last.startPosition : touch.position;
      // A pause at the outer string belongs to neither stroke. Use the
      // previous sweep's pace for the first returning frame only.
      const distance = Math.abs(position - touch.position);
      const returning =
        last &&
        (position - touch.position) * last.direction < 0 &&
        last.interval <= 38 &&
        distance >= releaseDistance;
      const startTime = continuing
        ? last.startTime
        : returning
          ? Math.max(touch.time, time - Math.max(8, distance * last.interval))
          : touch.time;
      const interval =
        Math.max(time - startTime, 8) / Math.abs(position - startPosition);
      return { startPosition, startTime, interval };
    };
    const atAttack = (time: number, fallback: readonly (number | null)[]) => {
      "worklet";
      const timed = timedFrets.value;
      if (!timed) return fallback;
      const { index, part } = chordAt(timed, time);
      return timed.measures[index][part];
    };
    const publish = (
      hit: PlayedString[],
      motion?: StrokeMotion,
      lifted?: number[],
      reversed?: number[]
    ) => {
      "worklet";
      if (!hit.length) {
        if (lifted?.length || reversed?.length)
          runOnJS(playStrings)(hit, motion, lifted, reversed);
        return;
      }
      const counts = [...plucks.value];
      const levels = [...pluckLevels.value];
      for (const { index, strength } of hit) {
        counts[index] = (counts[index] ?? 0) + 1;
        levels[index] = 0.4 + 0.6 * strength;
      }
      pluckLevels.value = levels;
      plucks.value = counts;
      const target =
        motion && timedFrets.value
          ? atAttack(playClockNow() + brushLeadMs, hit[0].frets)
          : undefined;
      const upcoming = target === hit[0].frets ? undefined : target;
      runOnJS(playStrings)(hit, motion, lifted, reversed, upcoming);
    };
    const showBends = (tracked: typeof touches.value) => {
      "worklet";
      const bends = [0, 0, 0, 0, 0, 0];
      for (const id in tracked) {
        const touch = tracked[id];
        if (
          touch.bend >= 0 &&
          Math.abs(touch.offset) > Math.abs(bends[touch.bend])
        ) {
          bends[touch.bend] = touch.offset;
        }
      }
      const previous = stringBends.value;
      if (bends.some((offset, index) => offset !== (previous[index] ?? 0)))
        stringBends.value = bends;
    };
    const inStringArea = (y: number) => {
      "worklet";
      return (
        active &&
        !zoomAdjusting &&
        y >= Math.max(65, frame.stringTop + 65) &&
        y <= frame.stringBottom
      );
    };
    return {
      down: (event: GestureTouchEvent, manager: GestureStateManager) => {
        "worklet";
        if (!Object.keys(touches.value).length) {
          if (
            event.changedTouches.some(
              ({ y }) => y >= dockTop && y <= dockBottom
            )
          ) {
            manager.fail();
            return;
          }
          manager.begin();
          manager.activate();
        }
        const tracked = { ...touches.value };
        const time = playClockNow();
        const frets = atAttack(time, touchFrets.value);
        for (const { id, x, y } of event.changedTouches) {
          const span = guitarStringSpan(frame, y);
          const position = (x - span.left) / (span.width / 5);
          const index = Math.round(position);
          const first =
            inStringArea(y) &&
            index >= 0 &&
            index < 6 &&
            Math.abs(position - index) <= 0.4 &&
            frets[index] !== null
              ? index
              : -1;
          if (first >= 0 && warmingChord.value)
            runOnJS(warmContact)(first, frets[first]!);
          tracked[id] = {
            position,
            first,
            time,
            started: time,
            frets,
            bend: -1,
            offset: 0
          };
        }
        touches.value = tracked;
      },
      move: (event: GestureTouchEvent) => {
        "worklet";
        const tracked = { ...touches.value };
        let bendsChanged = false;
        const hit: PlayedString[] = [];
        const reversed: number[] = [];
        let motion: StrokeMotion | undefined;
        const time = playClockNow();
        for (const { id, x, y } of event.changedTouches) {
          let previous = tracked[id];
          if (!previous) continue;
          const span = guitarStringSpan(frame, y);
          const spacing = span.width / 5;
          const position = (x - span.left) / spacing;
          const change = position - previous.position;
          const direction = change >= 0 ? 1 : -1;
          const inside = inStringArea(y);
          const lastSweep = previous.lastSweep;
          const turned =
            lastSweep &&
            (position - lastSweep.edge) * lastSweep.direction <=
              -releaseDistance;
          if (turned || (!inside && lastSweep)) reversed.push(id);
          const { startPosition, startTime, interval } = sweepTiming(
            previous,
            position,
            time
          );
          if (
            timedFrets.value ||
            !lastSweep ||
            turned ||
            time - lastSweep.time > 105
          )
            previous = {
              ...previous,
              frets: atAttack(time, previous.frets)
            };
          let released = inside
            ? sweepStrings(
                previous.position,
                position,
                spacing,
                time - previous.time,
                releaseDistance,
                previous.frets,
                guitarSensitivity
              )
            : [];
          if (interval <= 38) {
            released = recoverStrokeStart(
              released,
              previous.first,
              direction,
              previous.frets
            );
          }
          // A fast uninterrupted sweep has reached its last string at the
          // centre line. Do not wait for extra travel or for finger lift.
          const continuing = lastSweep?.direction === direction && !turned;
          if (continuing && lastSweep?.earlyEnd)
            released = released.filter(
              ({ index }) => index !== lastSweep.attack.index
            );
          const last =
            released[released.length - 1] ??
            (continuing ? lastSweep?.attack : undefined);
          const end =
            inside && interval <= 38 && last
              ? recoverStrokeEnd(last, position, direction, previous.frets)
              : undefined;
          const earlyEnd =
            !!end &&
            (previous.position - end.index) * direction < 0 &&
            (position - end.index) * direction >= 0;
          if (earlyEnd) released.push(end);
          for (const attack of released)
            hit.push({ ...attack, frets: previous.frets });
          if (released.length && event.changedTouches.length === 1) {
            motion = {
              pointer: id,
              started: previous.started,
              direction: change > 0 ? "down" : "up",
              millisecondsPerString: interval
            };
          }
          const index = Math.round(position);
          const deviation = position - index;
          const bending =
            inside &&
            index >= 0 &&
            index < 6 &&
            previous.frets[index] !== null &&
            Math.abs(deviation) < releaseDistance &&
            (deviation * change > 0 ||
              (previous.bend === index && previous.offset * deviation > 0));
          const bend = bending ? index : -1;
          const offset = bending
            ? Math.max(-16, Math.min(16, deviation * spacing))
            : 0;
          if (previous.bend !== bend || previous.offset !== offset)
            bendsChanged = true;
          tracked[id] = {
            position,
            first: inside && released.length === 0 ? previous.first : -1,
            time,
            started: previous.started,
            frets: previous.frets,
            lastSweep: !inside
              ? undefined
              : released.length
                ? {
                    attack: released[released.length - 1],
                    startPosition,
                    startTime,
                    direction,
                    edge: position,
                    time,
                    interval,
                    earlyEnd
                  }
                : lastSweep && !turned
                  ? {
                      ...lastSweep,
                      edge:
                        lastSweep.direction > 0
                          ? Math.max(lastSweep.edge, position)
                          : Math.min(lastSweep.edge, position)
                    }
                  : undefined,
            bend,
            offset
          };
        }
        touches.value = tracked;
        if (bendsChanged) showBends(tracked);
        publish(hit, motion, undefined, reversed);
      },
      up: (event: GestureTouchEvent, manager: GestureStateManager) => {
        "worklet";
        const tracked = { ...touches.value };
        let bendsChanged = false;
        const hit: PlayedString[] = [];
        let motion: StrokeMotion | undefined;
        const time = playClockNow();
        for (const { id, x, y } of event.changedTouches) {
          let touch = tracked[id];
          if (touch && inStringArea(y)) {
            const span = guitarStringSpan(frame, y);
            const spacing = span.width / 5;
            const position = (x - span.left) / spacing;
            const change = position - touch.position;
            const direction = change >= 0 ? 1 : -1;
            const { interval } = sweepTiming(touch, position, time);
            if (
              timedFrets.value ||
              !touch.lastSweep ||
              time - touch.lastSweep.time > 105
            )
              touch = {
                ...touch,
                frets: atAttack(time, touch.frets)
              };
            let released = sweepStrings(
              touch.position,
              position,
              spacing,
              time - touch.time,
              releaseDistance,
              touch.frets,
              guitarSensitivity
            );
            if (interval <= 38) {
              released = recoverStrokeStart(
                released,
                touch.first,
                direction,
                touch.frets
              );
            }
            if (
              touch.lastSweep?.earlyEnd &&
              touch.lastSweep.direction === direction
            ) {
              const lastIndex = touch.lastSweep.attack.index;
              released = released.filter(({ index }) => index !== lastIndex);
            }
            const sweep = released.length
              ? {
                  attack: released[released.length - 1],
                  direction: direction > 0 ? (1 as const) : (-1 as const),
                  time,
                  interval
                }
              : touch.lastSweep;
            if (
              sweep &&
              sweep.interval <= 38 &&
              time - sweep.time <= 105 &&
              change * sweep.direction >= -0.1
            ) {
              const end = recoverStrokeEnd(
                sweep.attack,
                position,
                sweep.direction,
                touch.frets
              );
              if (end) released.push(end);
            }
            if (released.length) {
              for (const attack of released)
                hit.push({ ...attack, frets: touch.frets });
              if (event.changedTouches.length === 1 && sweep) {
                motion = {
                  pointer: id,
                  started: touch.started,
                  direction: sweep.direction === 1 ? "down" : "up",
                  millisecondsPerString: sweep.interval
                };
              }
            } else {
              const pressed =
                touch.bend >= 0 &&
                Math.abs(position - touch.bend) < releaseDistance
                  ? touch.bend
                  : touch.first;
              if (
                pressed >= 0 &&
                touch.frets[pressed] !== null &&
                !touch.lastSweep?.earlyEnd
              ) {
                hit.push({
                  index: pressed,
                  frets: touch.frets,
                  strength: stringAttackStrength(0.65, guitarSensitivity)
                });
              }
            }
          }
          if (touch && touch.bend >= 0) bendsChanged = true;
          delete tracked[id];
        }
        touches.value = tracked;
        if (bendsChanged) showBends(tracked);
        publish(
          hit,
          motion,
          event.changedTouches.map(({ id }) => id)
        );
        if (!Object.keys(tracked).length) manager.end();
      },
      finalize: () => {
        "worklet";
        touches.value = {};
        if (stringBends.value.some((offset) => offset !== 0))
          stringBends.value = [];
      }
    };
  }, [
    active,
    dockTop,
    dockBottom,
    frame,
    playStrings,
    pluckLevels,
    plucks,
    releaseDistance,
    guitarSensitivity,
    stringBends,
    touchFrets,
    timedFrets,
    touches,
    warmingChord,
    warmContact,
    zoomAdjusting
  ]);
  // Opening a picker disables touches without rebuilding the string worklets.
  const gesture = useMemo(
    () =>
      Gesture.Manual()
        .enabled(!picker)
        .onTouchesDown(stringHandlers.down)
        .onTouchesMove(stringHandlers.move)
        .onTouchesUp(stringHandlers.up)
        .onTouchesCancelled((_event, manager) => manager.end())
        .onFinalize(stringHandlers.finalize),
    [picker, stringHandlers]
  );
  const currentPickerChord =
    chordTarget && progression[chordTarget.index]?.[chordTarget.part];
  const pickerChoices = !picker
    ? []
    : meterPicker
      ? TAB_METERS.map((meter) => meter.join("/"))
      : choosingScale
        ? scaleModes
        : currentPickerChord
          ? [
              currentPickerChord,
              ...availableChords.filter((name) => name !== currentPickerChord)
            ]
          : availableChords;
  const selectedChoice = meterPicker
    ? `${beats}/${beatUnit}`
    : choosingScale
      ? scaleMode
      : currentPickerChord;
  const showScaleHeader = !meterPicker && chordTarget === null;
  const showSplitHeader =
    !meterPicker &&
    currentPickerChord &&
    chordTarget &&
    progression[chordTarget.index].length < 3;
  const pickerHeaderHeight =
    showScaleHeader || showSplitHeader
      ? chordPickerRowHeight + scaleHeaderGap
      : 0;
  const pickerRows = Math.max(
    1,
    Math.min(
      chordPickerMaxRows,
      Math.floor(
        (pickerAnchor.height -
          insets.top -
          insets.bottom -
          chordPickerMargin -
          chordPickerPadding -
          pickerHeaderHeight) /
          chordPickerRowHeight
      )
    )
  );
  const preferredPickerRows = meterPicker ? 2 : chordPickerPreferredRows;
  const compactPickerColumnWidth = meterPicker
    ? meterPickerColumnWidth
    : chordPickerCompactColumnWidth;
  const pickerColumns = choosingScale
    ? 1
    : Math.max(
        1,
        Math.min(
          chordPickerMaxColumns,
          Math.ceil(
            pickerChoices.length / Math.min(pickerRows, preferredPickerRows)
          ),
          Math.floor(
            (pickerAnchor.width - 2 * chordPickerMargin - chordPickerPadding) /
              compactPickerColumnWidth
          )
        )
      );
  const pickerColumnWidth = choosingScale
    ? Math.min(
        230,
        pickerAnchor.width - 2 * chordPickerMargin - chordPickerPadding
      )
    : pickerColumns === 1 && !meterPicker
      ? chordPickerColumnWidth
      : compactPickerColumnWidth;
  const pickerWidth = Math.max(
    showScaleHeader || showSplitHeader
      ? Math.min(168, pickerAnchor.width - 2 * chordPickerMargin)
      : 0,
    pickerColumns * pickerColumnWidth + chordPickerPadding
  );
  const choiceRows = Math.ceil(pickerChoices.length / pickerColumns);
  const pickerOverflows = choiceRows > pickerRows;
  const pickerHeight =
    Math.min(choiceRows, pickerRows) * chordPickerRowHeight +
    chordPickerPadding +
    pickerHeaderHeight;
  const pickerListName = meterPicker
    ? "meter"
    : choosingScale
      ? "scale"
      : "chord";
  const renderChoice = (name: string, index: number) => {
    const label = choosingScale
      ? t(scaleModeLabels[name as PlayScaleMode])
      : name;
    return (
      <Pressable
        key={name}
        testID={meterPicker ? `meter-option-${name}` : undefined}
        accessibilityRole="button"
        accessibilityLabel={
          meterPicker
            ? t("TabMeterValue", {
                beats: TAB_METERS[index][0],
                unit: TAB_METERS[index][1]
              })
            : label
        }
        accessibilityState={{
          selected: selectedChoice === name
        }}
        style={({ pressed }) => [
          styles.dropdownRow,
          { width: pickerColumnWidth },
          meterPicker && styles.meterDropdownRow,
          (pressed || selectedChoice === name) && styles.dropdownRowSelected
        ]}
        onPress={() => {
          if (meterPicker) {
            setMeter(TAB_METERS[index]);
            setPicker(false);
            return;
          }
          if (choosingScale) {
            setScaleMode(name as PlayScaleMode);
            setChoosingScale(false);
            return;
          }
          if (!tabRecording) tablature.pause();
          if (chordTarget === null) {
            setProgression((list) => [...list, [name]]);
            setSelected(progression.length);
            setSelectedPart(0);
          } else {
            const { index, part } = chordTarget;
            setProgression((list) =>
              list.map((measure, i) =>
                i === index
                  ? [
                      ...measure.slice(0, part),
                      name,
                      ...measure.slice(part + 1)
                    ]
                  : measure
              )
            );
            setSelected(index);
            setSelectedPart(part);
          }
          setPlaying(false);
          setPicker(false);
          setChordTarget(null);
        }}
      >
        <Text
          numberOfLines={1}
          adjustsFontSizeToFit
          style={styles.dropdownText}
        >
          {label}
        </Text>
        {!meterPicker && selectedChoice === name && (
          <MaterialCommunityIcons
            name="check"
            size={16}
            color={palette.playPanel.highlight}
          />
        )}
      </Pressable>
    );
  };
  const firstChoices = (pickerRows + 1) * pickerColumns;
  const dropdownChoices = picker ? (
    <PickerList
      key={pickerListName}
      name={pickerListName}
      overflows={pickerOverflows}
      remainingHeight={(choiceRows - pickerRows - 1) * chordPickerRowHeight}
      visible={pickerChoices.slice(0, firstChoices).map(renderChoice)}
      remaining={() =>
        pickerChoices
          .slice(firstChoices)
          .map((name, index) => renderChoice(name, index + firstChoices))
      }
    />
  ) : null;
  const chordControl = useMemo(() => {
    if (tabPlayback || !progression.length) return null;
    const current = activeShapeOptions.findIndex(
      (option) => option.index === activeShape?.index
    );
    return (
      <View
        style={styles.chordBadge}
        onLayout={({ nativeEvent }) =>
          setChordControlWidth(nativeEvent.layout.width)
        }
      >
        {[-1, 1].map((direction) => (
          <React.Fragment key={direction}>
            {direction === 1 && (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t("Fingering")}
                onPress={() => {
                  if (!tabRecording) pauseTabPlayback();
                  setShapePage(Math.max(0, Math.floor(current / 4)));
                  setFingeringChord(chord);
                }}
                style={styles.currentChord}
              >
                <Diagram
                  frets={frets}
                  width={chordLayout.diagramWidth}
                  maxHeight={fingeringMaxHeight}
                  selected
                  compact
                />
              </Pressable>
            )}
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t(
                direction < 0 ? "PlayPreviousShape" : "PlayNextShape"
              )}
              disabled={activeShapeOptions.length < 2}
              onPress={() => {
                const count = activeShapeOptions.length;
                if (count < 2) return;
                const next =
                  activeShapeOptions[(current + direction + count) % count];
                setShapes((previous) => ({ ...previous, [chord]: next.index }));
              }}
              style={[styles.chordArrow, { width: chordLayout.arrowWidth }]}
            >
              <MaterialCommunityIcons
                name={direction < 0 ? "chevron-left" : "chevron-right"}
                size={22}
                color={palette.finish.highlight}
              />
            </Pressable>
          </React.Fragment>
        ))}
      </View>
    );
  }, [
    tabPlayback,
    progression.length,
    activeShapeOptions,
    activeShape?.index,
    t,
    tabRecording,
    pauseTabPlayback,
    chord,
    frets,
    chordLayout.diagramWidth,
    chordLayout.arrowWidth
  ]);

  const zoomControl = (
    <GuitarZoom
      vertical
      compact={controlsLayout.compact}
      value={frame.zoom}
      maximum={frame.maximumZoom}
      onChange={setZoom}
      onCommit={commitZoom}
      onInteractionChange={setZoomAdjusting}
    />
  );
  const { status: tabStatus, stopRecording: stopTabRecording } = tablature;
  const { draftReady, dirty } = tabSession;
  const sideTop = controlsLayout.tabsTop + insets.top;
  const stringsLayer = useMemo(() => {
    // Keep the gesture coordinates full-size. The transparent fallback only
    // needs the strings, including 16 points of bend and the bridge tips.
    const left = PixelRatio.roundToNearestPixel(
      Math.max(0, Math.floor(frame.stringLeft - 20))
    );
    const right = Math.ceil(frame.stringLeft + frame.stringWidth + 20);
    return (
      <GestureDetector gesture={gesture}>
        <View style={StyleSheet.absoluteFill} collapsable={false}>
          {surface ? (
            <Canvas
              key="surface"
              opaque
              style={StyleSheet.absoluteFill}
              accessible={false}
            >
              <SkiaImage
                image={surface}
                x={art.left}
                y={art.top}
                width={art.width}
                height={art.height}
                fit="fill"
              />
              {stringScene}
            </Canvas>
          ) : (
            <Canvas
              style={{
                left,
                width: right - left,
                height: Math.ceil(frame.stringBottom + 3)
              }}
              accessible={false}
            >
              <Group transform={[{ translateX: -left }]}>{stringScene}</Group>
            </Canvas>
          )}
        </View>
      </GestureDetector>
    );
  }, [frame, gesture, stringScene, surface, art]);
  const sideControls = useMemo(
    () => (
      <>
        <View style={[styles.sideTabs, { top: sideTop }]}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t(
              tabRecording ? "TabStopRecording" : "TabTitle"
            )}
            disabled={!draftReady || guitarRecording}
            onPress={() => {
              if (tabStatus === "recording") stopTabRecording();
              else if (tabRecording) pauseTabPlayback();
              else setTabToolsOpen(true);
            }}
            style={[styles.topControl, tabRecording && styles.topControlActive]}
          >
            <MaterialCommunityIcons
              name={
                tabRecording ? "stop-circle-outline" : "playlist-music-outline"
              }
              size={24}
              color={palette.glass.accent}
            />
            <Text
              numberOfLines={1}
              adjustsFontSizeToFit
              style={styles.topLabel}
            >
              {t(tabRecording ? "TabStopRecording" : "PlayTabs")}
            </Text>
            {dirty && <View style={styles.unsavedDot} />}
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t("Metronome")}
            disabled={guitarRecording || tabRecording}
            onPress={() => {
              setMetronome(false);
              linkedMetronome.current = false;
              performanceAudio.stopPlayback();
              navigation.navigate("Metronome");
            }}
            style={styles.topControl}
          >
            <MaterialCommunityIcons
              name="metronome"
              size={24}
              color={palette.glass.accent}
            />
            <Text
              numberOfLines={1}
              adjustsFontSizeToFit
              style={styles.topLabel}
            >
              {t("Metronome")}
            </Text>
          </Pressable>
        </View>
        <View style={[styles.zoomTools, { top: sideTop }]}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t("GuitarZoom")}
            accessibilityState={{ expanded: zoomOpen }}
            onPress={() => setZoomOpen((value) => !value)}
            style={[styles.topControl, styles.zoomToggle]}
          >
            <MaterialCommunityIcons
              name={zoomOpen ? "close" : "magnify-plus-outline"}
              size={24}
              color={palette.playPanel.highlight}
            />
            <Text
              numberOfLines={1}
              adjustsFontSizeToFit
              style={styles.topLabel}
            >
              {Math.round(frame.zoom * 100)}%
            </Text>
          </Pressable>
        </View>
      </>
    ),
    [
      sideTop,
      t,
      tabRecording,
      draftReady,
      guitarRecording,
      tabStatus,
      stopTabRecording,
      pauseTabPlayback,
      dirty,
      navigation,
      zoomOpen,
      frame.zoom
    ]
  );
  const hasChords = progression.length > 0;
  const transportPanel = useMemo(() => {
    const openTempoSettings = () => {
      if (!tabRecording) pauseTabPlayback();
      setPlaying(false);
      setTempoInput(String(tempo));
      setTempoSettings(true);
    };
    const recordButton = (
      recording: boolean,
      disabled: boolean,
      onPress: () => void,
      time?: string
    ) => (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t(recording ? "StopRecording" : "PlayRecord")}
        accessibilityHint={time}
        accessibilityState={{ selected: recording, disabled }}
        disabled={disabled}
        onPress={onPress}
        style={[
          styles.dockIcon,
          styles.recordButton,
          recording && styles.recordingControl
        ]}
      >
        <MaterialCommunityIcons
          name={recording ? "stop-circle-outline" : "record-circle-outline"}
          size={24}
          color={
            recording ? palette.recorder.coreEdge : palette.finish.highlight
          }
        />
        {recording && time && <Text style={styles.recordTime}>{time}</Text>}
      </Pressable>
    );

    const recordingControl = recordButton(
      guitarRecording || tabRecording,
      !active || openingAudio,
      () => {
        if (guitarTake.current) void finishGuitarTake();
        else if (tabStatus === "recording") stopTabRecording();
        else if (tabRecording) pauseTabPlayback();
        else setRecordMenu(true);
      }
    );

    return (
      <View style={styles.transportPanel}>
        <View style={styles.tempoBar}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t("Metronome")}
            accessibilityState={{
              selected: metronome,
              disabled: tabOwnsAudio
            }}
            disabled={tabOwnsAudio}
            onPress={() => {
              linkedMetronome.current = !metronome;
              setMetronome(!metronome);
            }}
            style={[styles.metronomeButton, metronome && styles.selected]}
          >
            <MaterialCommunityIcons
              name="metronome"
              size={24}
              color={metronome ? palette.gold.ink : palette.finish.highlight}
            />
          </Pressable>
          <ValueWheel
            testID="play-tempo-wheel"
            value={tempo}
            min={MIN_METRONOME_BPM}
            max={MAX_METRONOME_BPM}
            unit="BPM"
            label={t("TabTempoShort")}
            onChange={setTempo}
            onPress={openTempoSettings}
          />
        </View>
        <View style={styles.transportActions}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t(playing ? "Pause" : "AutoChords")}
            accessibilityState={{
              selected: playing,
              disabled: !hasChords || tabRecording
            }}
            disabled={!hasChords || tabRecording}
            onPress={() => {
              if (!tabRecording) pauseTabPlayback();
              if (playing) {
                // A tap can arrive after the UI crossed a boundary but
                // before the matching React update has committed.
                const timed = timedFrets.value;
                if (timed) {
                  const position = chordAt(timed, playClockNow());
                  setSelected(position.index);
                  setSelectedPart(position.part);
                }
                linkedMetronome.current = metronome;
                setMetronome(false);
              } else setMetronome(linkedMetronome.current);
              setPlaying(!playing);
            }}
            style={[styles.playButton, playing && styles.selected]}
          >
            <MaterialCommunityIcons
              name={playing ? "pause" : "play"}
              size={26}
              color={palette.gold.ink}
            />
          </Pressable>
          {recordingControl}
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t("TabMeterValue", {
              beats,
              unit: beatUnit
            })}
            ref={(view) => {
              pickerButtons.current.meter = view;
            }}
            onPress={() => {
              if (!tabRecording) pauseTabPlayback();
              setChoosingScale(false);
              setMeterPicker(true);
              openPicker("meter");
            }}
            style={[styles.dockIcon, styles.transportMenuButton]}
          >
            <Text
              numberOfLines={1}
              adjustsFontSizeToFit
              maxFontSizeMultiplier={1.25}
              style={styles.meterButtonText}
            >{`${beats}/${beatUnit}`}</Text>
          </Pressable>
        </View>
      </View>
    );
  }, [
    active,
    t,
    tabOwnsAudio,
    tabRecording,
    tabStatus,
    stopTabRecording,
    pauseTabPlayback,
    finishGuitarTake,
    openingAudio,
    guitarRecording,
    tempo,
    setTempo,
    playing,
    metronome,
    hasChords,
    timedFrets,
    beats,
    beatUnit,
    openPicker
  ]);
  const measureChord = useCallback(
    (index: number, frame: LayoutRectangle) => {
      chordFrames.current[index] = frame;
      if (scrollChords && chordDrag.current === index) updateDragBounds();
      if (
        scrollChords &&
        index === selection.current.index &&
        initialStripSelection.current
      ) {
        initialStripSelection.current.frame = frame;
        revealInitialStripSelection();
      }
      setChordWidths((widths) => {
        if (widths[index] === frame.width) return widths;
        const next = [...widths];
        next[index] = frame.width;
        return next;
      });
    },
    [scrollChords, revealInitialStripSelection, updateDragBounds]
  );
  const chooseChord = useCallback(
    (index: number, part: number) => {
      if (chordDrag.current !== null) return;
      if (
        selection.current.index === index &&
        selection.current.part === part
      ) {
        openChordPicker({ index, part }, `${index}:${part}`);
        return;
      }
      if (!tabRecording) pauseTabPlayback();
      setPlaying(false);
      setSelected(index);
      setSelectedPart(part);
    },
    [openChordPicker, tabRecording, pauseTabPlayback]
  );

  const removePart = useCallback((index: number, part: number) => {
    const { progression, selected } = reorderCurrent.current;
    const measure = progression[index];
    if (!measure || part >= measure.length) return;
    setPlaying(false);
    if (measure.length === 1) {
      const remaining = progression.filter((_, i) => i !== index);
      setProgression(remaining);
      if (selected === index) setSelectedPart(0);
      setSelected(
        selected > index
          ? selected - 1
          : Math.max(0, Math.min(selected, remaining.length - 1))
      );
      return;
    }
    setProgression((list) =>
      list.map((value, i) =>
        i === index ? value.filter((_, j) => j !== part) : value
      )
    );
    if (selected === index)
      setSelectedPart((current) =>
        current > part ? current - 1 : Math.min(current, measure.length - 2)
      );
  }, []);

  // Commit manual selection with the diagram in one Android frame.
  // Playback still follows the UI clock even while JS is busy.
  const clockHighlight = Platform.OS !== "android" || runChords;
  const chordCards = progression.map((measure, index) => (
    <ChordCard
      key={index}
      highlight={clockHighlight ? highlight : undefined}
      index={index}
      onStart={beginChordDrag}
      dragX={scrollChords ? dragX : undefined}
      onDrop={dropChord}
      onFinish={finishChordDrag}
      scrollDelta={scrollDelta}
      measure={measure}
      last={index === progression.length - 1}
      selectedPart={selected === index ? selectedPart : null}
      // Wrapped cards can use their parent's width. A horizontal ScrollView
      // has unbounded content, and narrow rows must also shrink each part.
      chordRowWidth={
        scrollChords ||
        (chordRowWidth !== undefined &&
          chordRowWidth < measure.length * chordPartMinWidth)
          ? chordRowWidth
          : undefined
      }
      draggingChord={draggingChord}
      pickerButtons={pickerButtons}
      moveChord={moveChord}
      onChoose={chooseChord}
      onRemove={removePart}
      onMeasure={measureChord}
    />
  ));

  return (
    <View ref={pickerRoot} style={styles.root}>
      {["readError", "writeError"].includes(tabSession.draftStatus) && (
        <View style={styles.draftStatus}>
          <Text accessibilityLiveRegion="polite" style={styles.draftMessage}>
            {t(
              tabSession.draftStatus === "readError"
                ? "TabDraftReadFailed"
                : "TabDraftWriteFailed"
            )}
          </Text>
          <Action
            glass
            compact
            label={t("TabDraftRetry")}
            onPress={tabSession.retryDraft}
          />
          {tabSession.draftStatus === "readError" && (
            <Action
              glass
              compact
              label={t("TabDraftStartNew")}
              onPress={tabSession.resetDraft}
            />
          )}
        </View>
      )}
      {tablature.error && !tabToolsOpen && (
        <Text accessibilityLiveRegion="polite" style={styles.draftMessage}>
          {t(tablature.error)}
        </Text>
      )}
      {waitingForTab && (
        <View style={styles.loadingTab}>
          <ActivityIndicator color={palette.glass.accent} />
          <Text accessibilityLiveRegion="polite">{t("TabLoading")}</Text>
          <Action
            label={t("Cancel")}
            onPress={tabSession.cancelRequestedSong}
          />
        </View>
      )}
      <GuitarSurface
        hidden={!showGuitar && !keepControls}
        suspended={!showGuitar}
        testID="play-guitar-stage"
        artwork={surface ? undefined : frame.artwork}
        topInset={insets.top}
        onLayout={({ nativeEvent: { layout: next } }) =>
          setLayout((previous) =>
            previous.width === next.width && previous.height === next.height
              ? previous
              : next
          )
        }
      >
        {showGuitar && layout.width > 0 && stringsLayer}
        {showGuitar && layout.width > 0 && (
          <FretOverlay
            cues={cues}
            frets={tabPlayback || !chord ? undefined : frets}
            top={sideTop}
            frame={frame}
          />
        )}
        {sideControls}
        {zoomOpen && (
          <View
            style={[
              styles.zoomRail,
              controlsLayout.compact && styles.zoomRailCompact,
              {
                height: controlsLayout.height,
                top: controlsLayout.tabsTop + insets.top + controlsLayout.top
              }
            ]}
          >
            {zoomControl}
          </View>
        )}
        <PlayDock
          suspended={!showGuitar}
          style={[styles.playDock, { top: dockTop }]}
          onLayout={({ nativeEvent }) =>
            setDockHeight(nativeEvent.layout.height)
          }
        >
          <View
            testID="play-chord-rail"
            style={styles.chordRail}
            onLayout={({ nativeEvent }) =>
              setChordRailWidth(nativeEvent.layout.width)
            }
          >
            <View style={styles.chordList}>
              {scrollChords ? (
                <ScrollView
                  testID="play-chord-strip"
                  ref={attachChordStrip}
                  horizontal
                  scrollEnabled={!draggingChord}
                  showsHorizontalScrollIndicator={false}
                  contentContainerStyle={styles.chordRow}
                  onContentSizeChange={(width) => {
                    stripViewport.current.contentWidth = width;
                    revealInitialStripSelection();
                  }}
                  onLayout={({ nativeEvent }) => {
                    stripViewport.current.width = nativeEvent.layout.width;
                    if (chordDrag.current !== null) updateDragBounds();
                    revealInitialStripSelection();
                  }}
                  onScroll={({ nativeEvent }) => {
                    stripViewport.current.offset = nativeEvent.contentOffset.x;
                  }}
                  scrollEventThrottle={16}
                >
                  {chordCards}
                </ScrollView>
              ) : (
                <View style={[styles.chordRow, styles.wrappedChords]}>
                  {chordCards}
                </View>
              )}
            </View>
            <View
              testID="play-chord-actions"
              style={[
                styles.chordRailActions,
                scrollChords && styles.inlineChordRailActions
              ]}
            >
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t("AddChord")}
                ref={(view) => {
                  pickerButtons.current.add = view;
                }}
                disabled={draggingChord || progression.length >= 24}
                onPress={() => {
                  openChordPicker(null, "add");
                }}
                style={styles.dockIcon}
              >
                <MaterialCommunityIcons
                  name="plus"
                  size={24}
                  color={palette.finish.highlight}
                />
              </Pressable>
              {canCollapseChords && (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={t(
                    scrollChords ? "PlayExpandChords" : "PlayCollapseChords"
                  )}
                  accessibilityState={{ expanded: !scrollChords }}
                  disabled={draggingChord}
                  onPress={() => setChordsCollapsed(!scrollChords)}
                  style={[
                    styles.chordRowsToggle,
                    scrollChords && styles.inlineChordRowsToggle
                  ]}
                >
                  <MaterialCommunityIcons
                    name={scrollChords ? "chevron-down" : "chevron-up"}
                    size={24}
                    color={palette.finish.highlight}
                  />
                </Pressable>
              )}
            </View>
          </View>
          <View style={styles.transportRail}>
            {chordControl}
            {transportPanel}
          </View>
        </PlayDock>
        {audioSongId && (
          <SongRecorder
            songId={audioSongId}
            active={active}
            browseOnly
            open={audioOpen}
            onOpened={() => setAudioOpen(false)}
            onStart={stopBacking}
          />
        )}
        {recordMenu && (
          <Sheet compact maxWidth={336} onClose={() => setRecordMenu(false)}>
            <View style={styles.recordActions}>
              <Action
                glass
                showLabel
                icon="guitar-acoustic"
                label={t("guitar")}
                accessibilityLabel={t("PlayRecordAudio")}
                disabled={openingAudio || tabOwnsAudio}
                onPress={() => {
                  if (guitarTake.current || savingGuitar.current) return;
                  setRecordMenu(false);
                  const began = playClockNow();
                  guitarTake.current = new GuitarTake(began);
                  setTakeDeadline(began + GUITAR_TAKE_LIMIT_MS);
                }}
              />
              <Action
                glass
                showLabel
                icon="folder-music-outline"
                label={t("MyRecordings")}
                disabled={openingAudio}
                onPress={() => {
                  const visit = recordingsVisit.current;
                  setRecordMenu(false);
                  setOpeningAudio(true);
                  void playRecordingsSong(t("PlayRecordingsTitle"))
                    .then((id) => {
                      if (visit !== recordingsVisit.current) return;
                      setAudioSongId(id);
                      setAudioOpen(true);
                    })
                    .catch(() => {
                      if (visit === recordingsVisit.current)
                        Alert.alert(t("RecordingError"));
                    })
                    .finally(() => setOpeningAudio(false));
                }}
              />
              <Action
                glass
                showLabel
                icon="playlist-music-outline"
                label={t("PlayTabs")}
                accessibilityLabel={t("PlayRecordTabs")}
                disabled={!tabSession.draftReady}
                onPress={() => {
                  setRecordMenu(false);
                  setTabToolsOpen(false);
                  tabSession.record();
                }}
              />
            </View>
          </Sheet>
        )}
        {fingeringChord && (
          <Sheet
            compact
            maxWidth={520}
            title={`${fingeringChord} · ${t("Fingering")}`}
            onClose={() => setFingeringChord(null)}
          >
            <View style={styles.grid}>
              {options.slice(shapePage * 4, shapePage * 4 + 4).map((option) => (
                <Pressable
                  key={option.index}
                  accessibilityRole="button"
                  accessibilityLabel={`${t("Fingering")} ${option.index + 1}: ${option.frets.map((fret) => fret ?? "×").join(", ")}`}
                  accessibilityState={{
                    selected: fingering?.index === option.index
                  }}
                  style={[
                    styles.shape,
                    landscape && styles.landscapeShape,
                    fingering?.index === option.index && styles.shapeSelected
                  ]}
                  onPress={() => {
                    setShapes((previous) => ({
                      ...previous,
                      [fingeringChord]: option.index
                    }));
                    setFingeringChord(null);
                  }}
                >
                  <Text style={styles.position}>
                    {option.position === 0
                      ? t("OpenPosition")
                      : t("PositionFret", { fret: option.position })}
                  </Text>
                  <Diagram
                    frets={option.frets}
                    width={104}
                    selected={fingering?.index === option.index}
                  />
                  <Text style={styles.label}>
                    {option.label}
                    {fingering?.index === option.index ? " ✓" : ""}
                  </Text>
                </Pressable>
              ))}
            </View>
            {shapePages > 1 && (
              <View style={styles.controls}>
                <Action
                  glass
                  icon="chevron-left"
                  label={t("PreviousShapes")}
                  disabled={shapePage === 0}
                  onPress={() => setShapePage(shapePage - 1)}
                />
                <Text style={styles.label}>
                  {shapePage + 1} / {shapePages}
                </Text>
                <Action
                  glass
                  icon="chevron-right"
                  label={t("NextShapes")}
                  disabled={shapePage + 1 >= shapePages}
                  onPress={() => setShapePage(shapePage + 1)}
                />
              </View>
            )}
          </Sheet>
        )}
        {tempoSettings && (
          <Sheet
            compact
            maxWidth={320}
            title={t("TabTempoShort")}
            onClose={() => setTempoSettings(false)}
          >
            <View style={styles.controls}>
              <TextInput
                accessibilityLabel={t("Tempo")}
                style={styles.tempoInput}
                keyboardType="number-pad"
                autoFocus
                selectTextOnFocus
                maxLength={3}
                value={tempoInput}
                onChangeText={(value) => {
                  const digits = value.replace(/\D/g, "");
                  setTempoInput(digits);
                  const bpm = Number(digits);
                  if (bpm >= MIN_METRONOME_BPM && bpm <= MAX_METRONOME_BPM)
                    setTempo(bpm);
                }}
                onEndEditing={() => {
                  const value = tempoInput
                    ? clampBpm(Number(tempoInput))
                    : tempo;
                  setTempo(value);
                  setTempoInput(String(value));
                }}
              />
            </View>
          </Sheet>
        )}
      </GuitarSurface>
      {tabToolsOpen && (
        <TablaturePanel
          standalone
          visible={!tabSession.dialog}
          onClose={() => setTabToolsOpen(false)}
          transport={tablature}
          title={tabSession.song?.title}
          dirty={tabSession.dirty}
          expanded={false}
          onToggle={tabSession.toggle}
          disabled={!tabSession.draftReady}
          onOpen={tabSession.open}
          onSave={tabSession.save}
          onRecord={(track) => {
            setTabToolsOpen(false);
            tabSession.record(track);
          }}
          onPractice={() => {
            if (!tabSession.draftReady || tabRecording) return;
            setTabToolsOpen(false);
            stopBacking();
            setPracticeOpen(true);
          }}
        />
      )}
      {picker && (
        <View testID="chord-dropdown-overlay" style={styles.dropdownOverlay}>
          <Pressable
            accessibilityLabel={t("Close")}
            onPress={() => setPicker(false)}
            style={StyleSheet.absoluteFill}
          />
          <View
            testID="chord-dropdown"
            style={[
              styles.dropdown,
              {
                width: pickerWidth,
                height: pickerHeight,
                left: Math.max(
                  chordPickerMargin,
                  Math.min(
                    pickerAnchor.right - pickerWidth,
                    pickerAnchor.width - pickerWidth - chordPickerMargin
                  )
                ),
                top: Math.max(
                  insets.top,
                  Math.min(
                    pickerAnchor.top,
                    pickerAnchor.height -
                      insets.bottom -
                      pickerHeight -
                      chordPickerMargin
                  )
                )
              }
            ]}
          >
            {showScaleHeader && (
              <View style={styles.scaleHeader}>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={t(
                    choosingScale ? "Back" : "PlayChooseScale"
                  )}
                  onPress={() => setChoosingScale(!choosingScale)}
                  style={[styles.dropdownRow, styles.scaleButton]}
                >
                  <Text
                    numberOfLines={1}
                    adjustsFontSizeToFit
                    style={[styles.dropdownText, styles.scaleButtonText]}
                  >
                    {choosingScale || !scaleMode
                      ? t("PlayChooseScale")
                      : [firstRoot, t(scaleModeLabels[scaleMode])]
                          .filter(Boolean)
                          .join(" · ")}
                  </Text>
                  <MaterialCommunityIcons
                    name={choosingScale ? "chevron-left" : "chevron-right"}
                    size={18}
                    color={palette.gold.ink}
                  />
                </Pressable>
                {!choosingScale && scaleMode && (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={t("PlayClearScale")}
                    onPress={() => setScaleMode(null)}
                    style={styles.clearScaleButton}
                  >
                    <MaterialCommunityIcons
                      name="close"
                      size={18}
                      color={palette.playPanel.highlight}
                    />
                  </Pressable>
                )}
              </View>
            )}
            {showSplitHeader && (
              <View style={styles.scaleHeader}>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={t("SplitChordMeasure")}
                  onPress={() =>
                    setChordTarget({
                      index: chordTarget.index,
                      part: progression[chordTarget.index].length
                    })
                  }
                  style={[styles.dropdownRow, styles.scaleButton]}
                >
                  <MaterialCommunityIcons
                    name="plus"
                    size={18}
                    color={palette.gold.ink}
                  />
                  <Text
                    numberOfLines={1}
                    adjustsFontSizeToFit
                    style={[styles.dropdownText, styles.scaleButtonText]}
                  >
                    {t("SplitChordMeasure")}
                  </Text>
                </Pressable>
              </View>
            )}
            {dropdownChoices}
          </View>
        </View>
      )}
      {tabSession.dialog && (
        <TablatureLibrary
          mode={tabSession.dialog}
          tab={tablature.tab}
          practice={tablature.practice}
          song={tabSession.song}
          onLoad={tabSession.choose}
          onSaved={tabSession.saved}
          onNew={tabSession.create}
          onClose={tabSession.close}
        />
      )}
      {practiceOpen && (
        <TablaturePractice
          transport={tablature}
          title={tabSession.song?.title}
          active={active}
          disabled={!tabSession.draftReady}
          onClose={() => {
            tablature.pause();
            setPracticeOpen(false);
          }}
        />
      )}
    </View>
  );
}

const dockPanelBackground = "rgba(21, 18, 13, 0.78)";

const styles = StyleSheet.create({
  recordTime: {
    fontSize: 9,
    lineHeight: 11,
    color: palette.recorder.coreEdge,
    fontVariant: ["tabular-nums"]
  },
  recordingControl: {
    borderWidth: 1,
    borderColor: palette.recorder.coreEdge,
    backgroundColor: palette.glass.control
  },
  recordActions: { flexDirection: "row", justifyContent: "center", gap: 12 },
  root: { flex: 1, backgroundColor: palette.paper.background },
  loadingTab: {
    flex: 1,
    gap: 12,
    alignItems: "center",
    justifyContent: "center"
  },
  sideTabs: {
    position: "absolute",
    left: 0,
    width: 54,
    gap: 8
  },
  zoomTools: {
    position: "absolute",
    right: 0,
    width: 54,
    alignItems: "center",
    gap: 8,
    zIndex: 2
  },
  zoomRail: { position: "absolute", right: 3, width: 48, zIndex: 2 },
  zoomRailCompact: { width: 124 },
  zoomToggle: {
    width: 54,
    borderTopRightRadius: 0,
    borderBottomRightRadius: 0,
    borderTopLeftRadius: 18,
    borderBottomLeftRadius: 18
  },
  topControl: {
    minHeight: 72,
    paddingVertical: 10,
    paddingHorizontal: 4,
    alignItems: "center",
    justifyContent: "center",
    gap: 4,
    borderTopRightRadius: 18,
    borderBottomRightRadius: 18,
    borderWidth: 1,
    borderColor: palette.playPanel.edge,
    backgroundColor: palette.playPanel.surface,
    shadowColor: palette.gold.glow,
    shadowOpacity: 0.15,
    shadowRadius: 3,
    shadowOffset: { width: 0, height: 0 },
    elevation: 5
  },
  topControlActive: { backgroundColor: palette.glass.cell },
  topLabel: {
    color: palette.finish.highlight,
    fontSize: 13,
    fontWeight: "600",
    flexShrink: 1
  },
  unsavedDot: {
    width: 5,
    height: 5,
    borderRadius: 3,
    backgroundColor: palette.glass.accent
  },
  draftStatus: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 6
  },
  draftMessage: { flexShrink: 1, fontSize: 12, color: palette.glass.muted },
  mutedString: {
    position: "absolute",
    borderRadius: 11,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: palette.playPanel.background,
    borderWidth: 1,
    borderColor: palette.playPanel.accent
  },
  tabFret: {
    position: "absolute",
    top: 72,
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: palette.glass.accent,
    alignItems: "center",
    justifyContent: "center"
  },
  tabFretText: { color: palette.gold.ink, fontSize: 16, fontWeight: "700" },
  chordBadge: {
    flex: 1,
    minWidth: 0,
    minHeight: transportPanelHeight,
    flexDirection: "row",
    alignItems: "center",
    borderRadius: 20,
    backgroundColor: dockPanelBackground,
    overflow: "hidden"
  },
  currentChord: {
    flex: 1,
    minWidth: 0,
    minHeight: 64,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 0
  },
  chordArrow: {
    width: 24,
    minHeight: 64,
    alignItems: "center",
    justifyContent: "center"
  },
  playDock: {
    position: "absolute",
    left: 8,
    right: 8,
    gap: 10,
    padding: 10,
    elevation: 6
  },
  chordRail: {
    minHeight: 44,
    flexDirection: "row",
    alignItems: "flex-start",
    borderRadius: 20,
    backgroundColor: dockPanelBackground,
    gap: chordRailGap
  },
  chordList: { flex: 1, minWidth: 0 },
  chordRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: chordRailGap
  },
  wrappedChords: { flexWrap: "wrap" },
  chordRailActions: { alignItems: "center", gap: chordRailGap },
  inlineChordRailActions: { flexDirection: "row-reverse" },
  chordRowsToggle: {
    width: addChordButtonWidth,
    height: 44,
    alignItems: "center",
    justifyContent: "center"
  },
  inlineChordRowsToggle: { width: 36 },
  chip: {
    maxWidth: "100%",
    flexGrow: 0,
    flexShrink: 0,
    height: 44,
    borderRadius: 16,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: palette.colors.blackOpacity
  },
  measureParts: {
    flexDirection: "row",
    alignItems: "center",
    maxWidth: "100%",
    height: "100%"
  },
  measurePart: {
    flexShrink: 1,
    minWidth: chordPartMinWidth,
    height: "100%",
    justifyContent: "center"
  },
  measureDivider: {
    borderRightWidth: StyleSheet.hairlineWidth,
    borderRightColor: palette.playPanel.divider
  },
  chipSelect: {
    alignSelf: "stretch",
    flex: 1,
    paddingLeft: 6,
    paddingRight: 17,
    alignItems: "center",
    justifyContent: "center"
  },
  chipRemove: {
    position: "absolute",
    top: 0,
    right: 0,
    width: 22,
    height: 28,
    alignItems: "center",
    justifyContent: "center"
  },
  selected: {
    backgroundColor: palette.playPanel.accent,
    borderColor: palette.playPanel.highlight
  },
  chipText: {
    color: palette.finish.highlight,
    fontSize: 22,
    fontWeight: "500"
  },
  transportRail: {
    flexDirection: "row",
    gap: 8
  },
  transportPanel: {
    width: "47%",
    minWidth: 150,
    minHeight: transportPanelHeight,
    gap: 8
  },
  tempoBar: {
    minHeight: 48,
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 7,
    borderRadius: 16,
    backgroundColor: dockPanelBackground
  },
  metronomeButton: {
    width: 38,
    height: 44,
    borderRadius: 15,
    alignItems: "center",
    justifyContent: "center"
  },
  transportActions: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    paddingHorizontal: 6,
    paddingVertical: 6,
    borderRadius: 20,
    backgroundColor: dockPanelBackground
  },
  meterButtonText: {
    width: "100%",
    textAlign: "center",
    color: palette.playPanel.highlight,
    fontSize: 16,
    fontWeight: "600"
  },
  transportMenuButton: {
    paddingHorizontal: 4,
    borderWidth: 1,
    borderColor: palette.playPanel.edge,
    backgroundColor: palette.playPanel.surface
  },
  dockIcon: {
    width: addChordButtonWidth,
    height: 44,
    borderRadius: 22,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: palette.colors.blackOpacity
  },
  recordButton: {
    borderWidth: 1,
    borderColor: palette.playPanel.divider
  },
  playButton: {
    width: 44,
    height: 44,
    flexShrink: 0,
    borderRadius: 22,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: palette.playPanel.accent,
    shadowColor: palette.gold.glow,
    shadowOpacity: 0.15,
    shadowRadius: 4,
    shadowOffset: { width: 0, height: 0 },
    elevation: 3
  },
  tempoInput: {
    width: 100,
    color: palette.glass.ink,
    fontSize: 22,
    textAlign: "center",
    borderWidth: 1,
    borderColor: palette.glass.edge,
    borderRadius: 12,
    padding: 10
  },
  controls: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    marginVertical: 4
  },
  shape: {
    width: "47%",
    alignItems: "center",
    paddingVertical: 10,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: palette.glass.edge,
    backgroundColor: palette.glass.surface
  },
  landscapeShape: { width: "23%" },
  shapeSelected: {
    borderColor: palette.glass.accent,
    backgroundColor: palette.glass.activeCard
  },
  position: { color: palette.glass.ink, fontSize: 13, marginBottom: 8 },
  label: { color: palette.glass.ink, fontSize: 16 },
  dropdownOverlay: {
    ...StyleSheet.absoluteFillObject,
    zIndex: 30,
    elevation: 30
  },
  dropdown: {
    position: "absolute",
    borderRadius: 10,
    padding: 4,
    borderWidth: 1,
    borderColor: palette.playPanel.highlight,
    backgroundColor: palette.playPanel.background,
    elevation: 12,
    shadowColor: palette.colors.black,
    shadowOpacity: 0.35,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 4 }
  },
  dropdownRow: {
    height: chordPickerRowHeight,
    paddingHorizontal: 10,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    borderRadius: 6,
    borderWidth: 1,
    borderColor: palette.colors.transparent
  },
  dropdownRowSelected: {
    backgroundColor: palette.glass.activeCard,
    borderColor: palette.playPanel.highlight
  },
  meterDropdownRow: { justifyContent: "center" },
  scaleHeader: {
    flexDirection: "row",
    gap: scaleHeaderGap,
    marginBottom: scaleHeaderGap
  },
  scaleButton: {
    flex: 1,
    minWidth: 0,
    backgroundColor: palette.playPanel.accent,
    borderRadius: 17
  },
  scaleButtonText: {
    flexShrink: 1,
    color: palette.gold.ink,
    fontWeight: "600"
  },
  clearScaleButton: {
    width: chordPickerRowHeight,
    height: chordPickerRowHeight,
    borderRadius: chordPickerRowHeight / 2,
    borderWidth: 1,
    borderColor: palette.playPanel.edge,
    backgroundColor: palette.playPanel.surface,
    alignItems: "center",
    justifyContent: "center"
  },
  dropdownText: { color: palette.finish.highlight, fontSize: 16 },
  dropdownNotes: { flex: 1 },
  dropdownList: { flexDirection: "row", flexWrap: "wrap" },
  pickerSpace: { width: "100%" },
  grid: { flexDirection: "row", flexWrap: "wrap", gap: 10 }
});
