import { defaultTabPractice } from "../../components/tablature-practice";
import {
  barAt,
  barStart,
  scoreBars as measureCount
} from "../../components/score-grid";
import { tablatureNoteCount } from "../../components/tablature-tracks";
import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState
} from "react";
import MaterialCommunityIcons from "react-native-vector-icons/MaterialCommunityIcons";
import LinearGradient from "react-native-linear-gradient";
import {
  scorePlaybackCursor,
  timedRhythmSlots,
  type TimedRhythmPart
} from "../../components/timed-accompaniment";
import {
  ActivityIndicator,
  Alert,
  AppState,
  ImageBackground,
  Linking,
  Modal,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleProp,
  StyleSheet,
  Switch,
  useWindowDimensions,
  View,
  ViewStyle
} from "react-native";
import { ValueWheel } from "../../components/value-wheel";
import Text from "../../components/styled-text";
import {
  SafeAreaView,
  useSafeAreaInsets
} from "react-native-safe-area-context";
import { WebView } from "react-native-webview";
import Svg, { Circle, Line, Path, Text as SvgText } from "react-native-svg";
import { useTranslation } from "react-i18next";
import {
  SongPreferences,
  SongRhythm,
  normalizeRhythm
} from "@/components/preferences";
import palette from "@/theme/palette";
import {
  acousticEngine,
  selectedChordShape
} from "../../components/acoustic-player";
import {
  AcousticInstrument,
  PreparedInstrument,
  prepareAcousticInstrument,
  songSampleUsage,
  transferAcousticInstrument
} from "../../components/acoustic-instrument";
import { performanceAudio } from "../../components/performance-audio";
import {
  useTablature,
  useTablaturePosition,
  type PositionSource
} from "../play/use-tablature";
import {
  sameTablature,
  songPlaybackTab,
  tablatureLength
} from "../../components/tablature";
import { TablatureBar, tablatureSystemLayout } from "../play/tablature-panel";
import {
  pageBackground,
  pageBackgroundImageStyle
} from "../../components/page-background";
import {
  chordShapeOptions,
  easierPositionsAsync,
  Frets,
  songChords,
  songChordSequence,
  songPlaybackLines,
  songSections,
  createSongEditorState,
  guitarMidi,
  transposeChord
} from "./chords";
import {
  rhythms,
  pickingPatterns,
  allRhythms,
  MAX_RHYTHM_STEPS,
  rhythmSymbols,
  rhythmReference,
  pickingReference,
  rhythmMeterLabel
} from "./rhythms";

export function Action({
  label,
  onPress,
  onPressIn,
  onPressOut,
  selected = false,
  disabled = false,
  glass = false,
  accessibilityLabel,
  icon,
  primary = false,
  compact = false,
  showLabel = false,
  notation = false,
  accessibilityRole = "button",
  testID,
  style
}: {
  label: string;
  onPress: () => void;
  onPressIn?: () => void;
  onPressOut?: () => void;
  selected?: boolean;
  disabled?: boolean;
  glass?: boolean;
  accessibilityLabel?: string;
  icon?: string | React.ReactElement;
  primary?: boolean;
  compact?: boolean;
  showLabel?: boolean;
  notation?: boolean;
  accessibilityRole?: "button" | "tab";
  testID?: string;
  style?: StyleProp<ViewStyle>;
}) {
  const finish =
    selected || primary ? (notation ? palette.notation : palette.finish) : null;
  return (
    <Pressable
      testID={testID}
      accessibilityRole={accessibilityRole}
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={{ selected, disabled }}
      disabled={disabled}
      onPressIn={onPressIn}
      onPressOut={onPressOut}
      onPress={onPress}
      style={({ pressed }) => [
        styles.action,
        compact && styles.compactAction,
        selected && styles.selected,
        glass && styles.glassAction,
        (selected || primary) && styles.goldAction,
        primary && styles.primaryAction,
        !!icon && styles.iconAction,
        !!icon && compact && styles.compactIconAction,
        !!icon && showLabel && styles.labeledAction,
        !!icon && showLabel && compact && styles.compactLabeledAction,
        notation && styles.notationAction,
        notation && !!icon && showLabel && styles.notationLabeledAction,
        notation && !!icon && !showLabel && styles.notationIconAction,
        notation && (selected || primary) && styles.notationSelected,
        style,
        pressed && styles.pressed,
        disabled && styles.dim
      ]}
    >
      <LinearGradient
        pointerEvents="none"
        colors={
          finish?.goldColors ?? [
            "rgba(255,255,255,0.06)",
            "rgba(255,255,255,0)"
          ]
        }
        style={[
          styles.actionGradient,
          !!icon && styles.iconGradient,
          !!icon && showLabel && styles.labeledGradient,
          notation && styles.notationGradient
        ]}
        locations={finish?.locations ?? [0, 1]}
      />
      {typeof icon === "string" ? (
        <MaterialCommunityIcons
          name={icon}
          size={notation ? 17 : 21}
          style={notation ? styles.notationIcon : undefined}
          color={selected || primary ? palette.gold.ink : palette.glass.ink}
        />
      ) : (
        (icon ?? (
          <Text
            numberOfLines={notation ? 1 : undefined}
            adjustsFontSizeToFit={notation}
            style={[
              styles.actionText,
              compact && styles.compactActionText,
              notation && styles.notationText,
              glass && styles.glassText,
              (selected || primary) && styles.goldText
            ]}
          >
            {label}
          </Text>
        ))
      )}
      {!!icon && showLabel && (
        <Text
          numberOfLines={1}
          adjustsFontSizeToFit
          minimumFontScale={0.8}
          style={[
            styles.actionCaption,
            notation && styles.notationCaption,
            (selected || primary) && styles.goldText
          ]}
        >
          {label}
        </Text>
      )}
    </Pressable>
  );
}

export function TempoControl({
  value,
  onChange,
  label,
  accessibilityLabel = label,
  disabled = false
}: {
  value: number;
  onChange: (value: number) => void;
  label: string;
  accessibilityLabel?: string;
  disabled?: boolean;
}) {
  return (
    <View style={styles.tempoControl}>
      <Text numberOfLines={1} adjustsFontSizeToFit style={styles.tempoLabel}>
        {label}
      </Text>
      <View style={styles.stepper}>
        <ValueWheel
          value={Math.round(value)}
          label={accessibilityLabel}
          min={40}
          max={200}
          step={5}
          unit="BPM"
          disabled={disabled}
          onChange={onChange}
        />
      </View>
    </View>
  );
}

export function Sheet({
  title,
  onClose,
  onDismiss,
  children,
  musical = false,
  compact = false,
  visible = true,
  landscapeOnly = false,
  maxWidth = 760,
  scrollable = true,
  subtitle,
  toolbar,
  footer,
  dense = false,
  scrollKey,
  headerAccessory
}: {
  title?: string;
  onClose: () => void;
  onDismiss?: () => void;
  children: React.ReactNode;
  musical?: boolean;
  compact?: boolean;
  visible?: boolean;
  landscapeOnly?: boolean;
  maxWidth?: number;
  scrollable?: boolean;
  subtitle?: string;
  toolbar?: React.ReactNode;
  footer?: React.ReactNode;
  dense?: boolean;
  scrollKey?: string;
  headerAccessory?: React.ReactNode;
}) {
  const { t } = useTranslation();
  const { width } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const plainCompact = compact && !musical && !dense;
  return (
    <Modal
      visible={visible}
      transparent
      statusBarTranslucent
      navigationBarTranslucent
      supportedOrientations={
        landscapeOnly ? ["landscape-right"] : ["portrait", "landscape"]
      }
      animationType="slide"
      onRequestClose={onClose}
      onDismiss={onDismiss}
    >
      <KeyboardAvoidingView
        behavior={Platform.OS === "ios" ? "padding" : "height"}
        style={[
          styles.scrim,
          { paddingTop: insets.top + 8 },
          dense && styles.notationScrim
        ]}
      >
        <Pressable
          style={styles.backdrop}
          accessibilityLabel={t("Close")}
          onPress={onClose}
        />
        <SafeAreaView
          edges={compact ? [] : ["bottom", "left", "right"]}
          style={[
            styles.sheet,
            !compact && styles.fullSheet,
            plainCompact && styles.compactPanel,
            compact && styles.floatingSheet,
            {
              width: Math.min(
                width - 16 - (compact ? insets.left + insets.right : 0),
                maxWidth
              )
            },
            compact && {
              marginBottom: insets.bottom,
              marginLeft: insets.left,
              marginRight: insets.right
            }
          ]}
        >
          {musical && (
            <ImageBackground
              source={pageBackground}
              imageStyle={pageBackgroundImageStyle}
              resizeMode="stretch"
              blurRadius={0}
              style={StyleSheet.absoluteFillObject}
            />
          )}
          {!plainCompact && (
            <LinearGradient
              pointerEvents="none"
              colors={[
                "rgba(5,9,12,0.04)",
                "rgba(5,9,12,0.18)",
                "rgba(5,9,12,0.55)"
              ]}
              style={StyleSheet.absoluteFillObject}
            />
          )}
          {(title || subtitle || headerAccessory) && (
            <View
              style={[
                styles.sheetHeader,
                plainCompact && styles.compactPanelHeader,
                dense && styles.denseSheetHeader
              ]}
            >
              <Text
                accessibilityRole="header"
                style={[styles.sheetTitle, dense && styles.notationTitle]}
              >
                {title}
              </Text>
              {!!subtitle && (
                <Text
                  numberOfLines={1}
                  style={[
                    styles.sheetSubtitle,
                    dense && styles.notationSubtitle
                  ]}
                >
                  {subtitle}
                </Text>
              )}
              {headerAccessory}
              <Action
                compact
                notation={dense}
                style={dense ? styles.notationClose : undefined}
                icon="close"
                testID="sheet-close"
                label={t("Close")}
                onPress={onClose}
              />
            </View>
          )}
          {toolbar}
          {scrollable ? (
            <ScrollView
              key={scrollKey}
              keyboardShouldPersistTaps="handled"
              keyboardDismissMode="on-drag"
              style={compact ? styles.compactScroll : styles.musicScroll}
              contentContainerStyle={[
                styles.sheetContent,
                plainCompact && styles.compactPanelContent,
                dense && styles.denseSheetContent
              ]}
            >
              {children}
            </ScrollView>
          ) : (
            <View style={compact ? styles.compactScroll : styles.musicScroll}>
              {children}
            </View>
          )}
          {footer}
        </SafeAreaView>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const stringNames = ["E", "A", "D", "G", "B", "e"];

const StringMarker = React.memo(function StringMarker({
  fret,
  x,
  start,
  ink
}: {
  fret: number | null;
  x: number;
  start: number;
  ink: string;
}) {
  return fret === null || fret === 0 ? (
    <SvgText x={x} y={20} textAnchor="middle" fontSize={13} fill={ink}>
      {fret === null ? "×" : "○"}
    </SvgText>
  ) : (
    <Circle cx={x} cy={42 + (fret - start) * 24} r={7} fill={ink} />
  );
});

export function Diagram({
  frets,
  width = 104,
  selected = false,
  compact = false,
  maxHeight
}: {
  frets: Frets;
  width?: number;
  selected?: boolean;
  compact?: boolean;
  maxHeight?: number;
}) {
  const ink = selected ? palette.glass.accent : palette.glass.ink;
  const positive = frets.filter(
    (fret): fret is number => fret !== null && fret > 0
  );
  const start = Math.max(...positive) > 4 ? Math.min(...positive) : 1;
  const fretCount = Math.max(4, Math.max(...positive) - start + 1);
  const bottom = 30 + fretCount * 24;
  const viewLeft = compact && start <= 1 ? 17 : 0;
  const viewTop = compact ? 8 : 0;
  const viewWidth = compact ? 139 - viewLeft : 150;
  const viewHeight = bottom + (compact ? 25 : 28) - viewTop;
  const height = Math.min(
    (viewHeight * width) / viewWidth,
    maxHeight ?? Infinity
  );
  const stroke = selected ? palette.glass.accent : palette.glass.muted;
  const nutWidth = start === 1 ? 3 : 1;
  const strings = frets.length;
  // Keep horizontal and vertical strokes separate at their intersections.
  const grid = useMemo(
    () => (
      <>
        <Line
          x1={28}
          x2={128}
          y1={30}
          y2={30}
          stroke={stroke}
          strokeWidth={nutWidth}
        />
        <Path
          d={Array.from(
            { length: fretCount },
            (_, i) => `M28 ${54 + i * 24}H128`
          ).join("")}
          stroke={stroke}
          fill="none"
        />
        <Path
          d={Array.from(
            { length: strings },
            (_, i) => `M${28 + i * 20} 30V${bottom}`
          ).join("")}
          stroke={stroke}
          fill="none"
        />
        {stringNames.slice(0, strings).map((name, i) => (
          <SvgText
            key={name}
            x={28 + i * 20}
            y={bottom + 22}
            textAnchor="middle"
            fontSize={10}
            fill={palette.glass.muted}
          >
            {name}
          </SvgText>
        ))}
      </>
    ),
    [bottom, fretCount, nutWidth, strings, stroke]
  );
  return (
    <Svg
      width={(viewWidth * height) / viewHeight}
      height={height}
      viewBox={`${viewLeft} ${viewTop} ${viewWidth} ${viewHeight}`}
      accessible={false}
    >
      {grid}
      {frets.map((fret, i) => (
        <StringMarker
          key={i}
          fret={fret}
          x={28 + i * 20}
          start={start}
          ink={ink}
        />
      ))}
      {start > 1 && (
        <SvgText x={5} y={47} fontSize={12} fill={palette.glass.ink}>
          {start}
        </SvgText>
      )}
    </Svg>
  );
}

export function ChordSheet({
  capo = 0,
  chord,
  value,
  onChange,
  onClose,
  visible: opened = true
}: {
  chord: string;
  capo?: number;
  value?: number;
  onChange: (index: number) => void;
  onClose: () => void;
  visible?: boolean;
}) {
  const { t } = useTranslation();

  const selectedIndex = useMemo(
    () => selectedChordShape(chord, value)?.index,
    [chord, value]
  );
  const options = useMemo(
    () => chordShapeOptions(chord, selectedIndex),
    [chord, selectedIndex]
  );
  const { width, height } = useWindowDimensions();
  const landscape = width > height;
  const diagramWidth = Math.min(
    132,
    (Math.min(width, 704) - 64) / (landscape ? 4 : 2) - 28
  );
  const selectedPage = Math.max(
    0,
    Math.floor(
      options.findIndex((option) => option.index === selectedIndex) / 4
    )
  );
  const [page, setPage] = useState(selectedPage);
  const pageCount = Math.max(1, Math.ceil(options.length / 4));
  const currentPage = Math.min(page, pageCount - 1);
  const visible = useMemo(
    () => options.slice(currentPage * 4, currentPage * 4 + 4),
    [options, currentPage]
  );
  const nativePreview = performanceAudio.preparedFingeringSupported;
  const previewKeys = visible.map(
    ({ frets }) => `fingering:${JSON.stringify([capo, ...frets])}`
  );
  const previewKeysKey = JSON.stringify(previewKeys);
  // A fully resident page needs neither a WebView nor offline WAV renders.
  const [renderPage, setRenderPage] = useState<{
    page: string;
    keys: string[];
  }>();
  const preparedPreviews = useRef(new Map<string, string>());
  const requestPreviews = useCallback(
    (missing: string[]) => {
      // A tap may have started a render while the page probes were pending.
      const ready = new Set(preparedPreviews.current.keys());
      setRenderPage((previous) => {
        const current = previous?.page === previewKeysKey ? previous.keys : [];
        const added = missing.filter(
          (key) => !ready.has(key) && !current.includes(key)
        );
        if (!added.length) return current.length ? previous : undefined;
        return {
          page: previewKeysKey,
          keys: [...current.filter((key) => !ready.has(key)), ...added]
        };
      });
    },
    [previewKeysKey]
  );
  const pendingPreview = useRef<string | null>(null);
  const previewOwner = useRef(true);
  const previewVisible = useRef(opened);
  previewVisible.current = opened;
  useEffect(() => {
    previewOwner.current = true;
    const subscription = AppState.addEventListener("change", (state) => {
      if (state !== "active") {
        pendingPreview.current = null;
        performanceAudio.stopPlayback();
      }
    });
    return () => {
      subscription.remove();
      previewOwner.current = false;
      pendingPreview.current = null;
      performanceAudio.stopPlayback();
    };
  }, []);
  const playWhenReady = useCallback((key: string, prepared: boolean) => {
    if (!prepared || !previewOwner.current || !previewVisible.current) return;
    if (pendingPreview.current === key) {
      pendingPreview.current = null;
      performanceAudio.playPreparedGuitar(key);
    }
  }, []);
  useEffect(() => {
    preparedPreviews.current.clear();
    pendingPreview.current = null;
    if (!opened || !nativePreview || !visible.length) {
      setRenderPage(undefined);
      return;
    }
    let canceled = false;
    const keys: string[] = JSON.parse(previewKeysKey);
    void Promise.all(
      keys.map(async (key) => {
        const prepared = await performanceAudio
          .prepareFingering(key, "")
          .catch(() => false);
        if (!canceled) playWhenReady(key, prepared);
        return prepared;
      })
    ).then((resident) => {
      if (!canceled) requestPreviews(keys.filter((_, i) => !resident[i]));
    });
    return () => {
      canceled = true;
    };
  }, [
    previewKeysKey,
    nativePreview,
    opened,
    playWhenReady,
    visible.length,
    requestPreviews
  ]);
  useEffect(() => {
    if (!opened) {
      pendingPreview.current = null;
      if (nativePreview) performanceAudio.stopPlayback();
    }
  }, [opened, nativePreview]);
  const [audition, setAudition] = useState({
    index: selectedIndex,
    request: 0
  });
  const previousChord = useRef(chord);
  useEffect(() => {
    if (previousChord.current !== chord) {
      previousChord.current = chord;
      setPage(selectedPage);
      setAudition({ index: 0, request: 0 });
    } else if (!opened) {
      setAudition((previous) => ({ ...previous, request: 0 }));
    }
  }, [chord, opened, selectedPage]);
  const waitingForCache = nativePreview && renderPage?.page !== previewKeysKey;
  const renderIndices = previewKeys.flatMap((key, index) =>
    !nativePreview || waitingForCache || renderPage?.keys.includes(key)
      ? [index]
      : []
  );
  return (
    <>
      {opened && (!nativePreview || renderPage !== undefined) && (
        <RhythmPlayer
          waitingForCache={waitingForCache}
          autoplay
          autoStart={
            !nativePreview &&
            opened &&
            previousChord.current === chord &&
            audition.request > 0 &&
            visible.some((option) => option.index === audition.index)
          }
          stroke={audition.request}
          chords={[chord]}
          capo={capo}
          fingerings={renderIndices.map((index) => visible[index].frets)}
          previewKeys={
            nativePreview
              ? renderIndices.map((index) => previewKeys[index])
              : undefined
          }
          onPreviewReady={(key, wave) => {
            if (!previewVisible.current || !previewKeys.includes(key)) return;
            preparedPreviews.current.set(key, wave);
            // The sheet retains the WAVs for native eviction recovery. Release
            // the offline renderer and its decoded bank after the last one.
            if (
              renderPage?.page === previewKeysKey &&
              renderPage.keys.every((id) => preparedPreviews.current.has(id))
            )
              setRenderPage((page) => (page === renderPage ? undefined : page));
            void performanceAudio
              .prepareFingering(key, wave)
              .then((prepared) => playWhenReady(key, prepared))
              .catch(() => preparedPreviews.current.delete(key));
          }}
          activeFingering={Math.max(
            0,
            renderIndices.findIndex(
              (index) => visible[index].index === audition.index
            )
          )}
          pattern="D-------"
          meter={4}
          tempo={68}
        />
      )}
      <Sheet
        title={chord}
        onClose={() => {
          pendingPreview.current = null;
          if (nativePreview) performanceAudio.stopPlayback();
          onClose();
        }}
        musical
        visible={opened}
      >
        {options.length === 0 && (
          <Text style={styles.description}>{t("NoFingering")}</Text>
        )}
        <View style={styles.shapes}>
          {visible.map(({ frets, index, position, label }, visibleIndex) => (
            <Pressable
              key={String(frets)}
              accessibilityRole="button"
              accessibilityLabel={`${t("Fingering")} ${index + 1}: ${frets.map((fret) => fret ?? "×").join(", ")}`}
              accessibilityState={{ selected: selectedIndex === index }}
              onPressIn={() => {
                if (nativePreview) {
                  const key = previewKeys[visibleIndex];
                  pendingPreview.current = key;
                  void performanceAudio
                    .prepareFingering(key, "")
                    .catch(() => false)
                    .then(async (prepared) => {
                      if (
                        !prepared &&
                        previewOwner.current &&
                        previewVisible.current &&
                        pendingPreview.current === key
                      ) {
                        const wave = preparedPreviews.current.get(key);
                        if (wave)
                          prepared = await performanceAudio.prepareFingering(
                            key,
                            wave
                          );
                        else requestPreviews([key]);
                      }
                      playWhenReady(key, prepared);
                    })
                    .catch(() => preparedPreviews.current.delete(key));
                }
                setAudition((previous) => ({
                  index,
                  request: previous.request + 1
                }));
              }}
              onPress={() => onChange(index)}
              style={[
                styles.shape,
                landscape && styles.landscapeShape,
                selectedIndex === index && styles.chordSelected
              ]}
            >
              <LinearGradient
                pointerEvents="none"
                colors={["rgba(255,255,255,0.035)", "rgba(255,255,255,0)"]}
                style={styles.shapeGradient}
              />
              <Text style={styles.positionLabel}>
                {position === 0
                  ? t("OpenPosition")
                  : t("PositionFret", {
                      fret: position
                    })}
              </Text>
              <Diagram
                frets={frets}
                width={diagramWidth}
                selected={selectedIndex === index}
              />
              <Text style={[styles.actionText, styles.glassText]}>
                {label}
                {selectedIndex === index ? " ✓" : ""}
              </Text>
            </Pressable>
          ))}
        </View>
        {pageCount > 1 && (
          <View style={styles.pages}>
            <Action
              glass
              icon="chevron-left"
              label={t("PreviousShapes")}
              disabled={currentPage === 0}
              onPress={() => setPage(currentPage - 1)}
            />
            <View
              style={styles.pageDots}
              accessibilityLabel={`${currentPage + 1} / ${pageCount}`}
            >
              {Array.from({ length: Math.min(5, pageCount) }, (_, i) => {
                const index =
                  Math.min(
                    Math.max(0, currentPage - 2),
                    Math.max(0, pageCount - 5)
                  ) + i;
                return (
                  <View
                    key={index}
                    style={[
                      styles.pageDot,
                      index === currentPage && styles.pageDotActive
                    ]}
                  />
                );
              })}
            </View>
            <Action
              glass
              icon="chevron-right"
              label={t("NextShapes")}
              disabled={currentPage + 1 === pageCount}
              onPress={() => setPage(currentPage + 1)}
            />
          </View>
        )}
      </Sheet>
    </>
  );
}

export function SongTools({
  content = "",
  value,
  onChange,
  onClose,
  onOpenTabs,
  initialTab = "reading"
}: {
  content?: string;
  initialTab?: "reading" | "rhythm";
  value: SongPreferences;
  onChange: (patch: Partial<SongPreferences>) => void;
  onClose: () => void;
  onOpenTabs?: () => void;
}) {
  const { t } = useTranslation();
  const [tab, setTab] = useState<"reading" | "rhythm">(initialTab);
  const [easier, setEasier] = useState(false);
  const hasTabNotes = tablatureNoteCount(value.tablature) > 0;
  const manualRhythm = value.accompaniment === "pattern" || !hasTabNotes;
  const controls: {
    key: "fontSize" | "transpose" | "capo" | "speed" | "tempo";
    label: string;
    min: number;
    max: number;
    step: number;
  }[] = [
    { key: "fontSize", label: t("TextSize"), min: 16, max: 32, step: 2 },
    { key: "transpose", label: t("Transpose"), min: -11, max: 11, step: 1 },
    { key: "capo", label: t("Capo"), min: 0, max: 12, step: 1 },
    { key: "speed", label: t("ScrollSpeed"), min: 4, max: 60, step: 2 }
  ];
  return (
    <Sheet
      title={t(easier && tab === "reading" ? "PlayEasier" : "SongTools")}
      onClose={onClose}
      compact
    >
      <View style={styles.segments}>
        {(["reading", "rhythm"] as const).map((key) => (
          <Pressable
            key={key}
            accessibilityRole="tab"
            accessibilityState={{ selected: tab === key }}
            style={[styles.segment, tab === key && styles.segmentSelected]}
            onPress={() => setTab(key)}
          >
            <Text
              numberOfLines={1}
              adjustsFontSizeToFit
              minimumFontScale={0.75}
              style={[styles.segmentText, tab === key && styles.goldText]}
            >
              {t(
                { reading: "Reading", rhythm: "SongAccompanimentSettings" }[key]
              )}
            </Text>
          </Pressable>
        ))}
      </View>
      {tab === "reading" && !easier && (
        <View style={styles.controlRow}>
          <Text style={styles.label}>{t("SongPlayOnLineSelect")}</Text>
          <Switch
            accessibilityLabel={t("SongPlayOnLineSelect")}
            value={value.playOnLineSelect !== false}
            onValueChange={(playOnLineSelect) => onChange({ playOnLineSelect })}
            trackColor={{
              false: palette.glass.edge,
              true: palette.glass.accent
            }}
            thumbColor={palette.glass.ink}
          />
        </View>
      )}
      {tab === "rhythm" && hasTabNotes && (
        <View style={styles.segments} accessibilityRole="tablist">
          {(
            [
              { mode: "tabs", label: "SongTablature", selected: !manualRhythm },
              { mode: "pattern", label: "Rhythm", selected: manualRhythm }
            ] as const
          ).map(({ mode, label, selected }) => (
            <Pressable
              key={mode}
              accessibilityRole="tab"
              accessibilityState={{ selected }}
              accessibilityLabel={t(label)}
              onPress={() => onChange({ accompaniment: mode })}
              style={[styles.segment, selected && styles.segmentSelected]}
            >
              <Text
                numberOfLines={1}
                adjustsFontSizeToFit
                minimumFontScale={0.75}
                style={[styles.segmentText, selected && styles.goldText]}
              >
                {t(label)}
              </Text>
            </Pressable>
          ))}
        </View>
      )}
      {tab === "reading" ? (
        <>
          {!easier && (
            <View style={styles.controlList}>
              {controls.map(({ key, label, min, max, step }) => (
                <View key={key} style={styles.controlRow}>
                  <Text style={styles.label}>{label}</Text>
                  <View style={styles.stepper}>
                    <ValueWheel
                      label={label}
                      value={value[key]}
                      min={min}
                      max={max}
                      step={step}
                      onChange={(next) => onChange({ [key]: next })}
                    />
                  </View>
                </View>
              ))}
            </View>
          )}
          <Action
            glass
            label={t(easier ? "BackToReading" : "PlayEasier")}
            selected={easier}
            onPress={() => setEasier(!easier)}
          />
          {easier && (
            <EasierChords content={content} value={value} onChange={onChange} />
          )}
        </>
      ) : hasTabNotes && value.tablature && !manualRhythm ? (
        <SongTablature
          value={value}
          onChange={onChange}
          onOpenTabs={onOpenTabs}
        />
      ) : (
        <RhythmEditor value={value} onChange={onChange} content={content} />
      )}
    </Sheet>
  );
}

function useSongMix(
  { setPractice }: ReturnType<typeof useTablature>,
  value: SongPreferences
) {
  const trackVolumes = value.tabPractice?.trackVolumes;
  useEffect(() => {
    setPractice({ ...defaultTabPractice(), trackVolumes });
  }, [setPractice, trackVolumes]);
}

function SongTablature({
  value,
  onChange,
  onOpenTabs
}: {
  value: SongPreferences;
  onChange: (patch: Partial<SongPreferences>) => void;
  onOpenTabs?: () => void;
}) {
  const { t } = useTranslation();
  const { width } = useWindowDimensions();
  const transport = useTablature(true, () => {}, false);
  useSongMix(transport, value);
  const previewScroll = useRef<ScrollView>(null);
  const previewOffset = useRef({ bar: -1, x: 0 });
  const { replaceTab, setPlaybackTempo, play } = transport;
  const score = value.tablature;
  const loaded = useRef<{
    score: NonNullable<typeof score>;
    transpose: number;
  } | null>(null);
  const previewStatus = useRef(transport.status);
  previewStatus.current = transport.status;
  useEffect(() => {
    const previous = loaded.current?.score;
    if (!score) {
      loaded.current = null;
      return;
    }
    const next = songPlaybackTab(score, value.tempo);
    const sameMusic =
      previous &&
      loaded.current?.transpose === value.transpose &&
      sameTablature(previous, { ...next, tempo: previous.tempo });
    if (sameMusic) {
      if (previous.tempo === next.tempo) return;
      const resume = ["preparing", "countingIn"].includes(
        previewStatus.current
      );
      setPlaybackTempo(next.tempo);
      if (resume) void play();
    } else if (!replaceTab(next, undefined, value.transpose)) return;
    loaded.current = { score: next, transpose: value.transpose };
  }, [score, value.tempo, value.transpose, replaceTab, setPlaybackTempo, play]);
  const tab = useMemo(
    () => songPlaybackTab(transport.tab, value.tempo),
    [transport.tab, value.tempo]
  );

  const bars = useMemo(() => measureCount(tab, tablatureLength(tab)), [tab]);
  const bar = useTablaturePosition(transport, (tick) =>
    Math.min(bars - 1, barAt(tab, tick))
  );
  const availableWidth = Math.max(1, Math.min(width - 56, 720));
  const pairStart = bar - (bar % 2);
  const columns =
    pairStart + 1 < bars &&
    tablatureSystemLayout(tab, pairStart, 2, 1).minimumWidth <= availableWidth
      ? 2
      : 1;
  const previewBar = columns === 2 ? pairStart : bar;
  const previewWidth = Math.max(
    availableWidth,
    tablatureSystemLayout(tab, previewBar, columns, 1).minimumWidth
  );
  const running = ["playing", "preparing", "countingIn"].includes(
    transport.status
  );
  const followPreview = useCallback(
    (x: number) => {
      if (previewOffset.current.bar !== previewBar)
        previewOffset.current = { bar: previewBar, x: 0 };
      if (transport.status !== "playing") return;
      const cursor = x + 32; // String labels sit before the first column.
      const offset = previewOffset.current.x;
      if (cursor >= offset && cursor < offset + availableWidth * 0.82) return;
      const next = Math.max(
        0,
        Math.min(previewWidth - availableWidth, cursor - availableWidth * 0.25)
      );
      if (next === offset) return;
      previewOffset.current.x = next;
      previewScroll.current?.scrollTo({ x: next, animated: true });
    },
    [availableWidth, previewBar, previewWidth, transport.status]
  );
  if (!score) return null;
  const seek = (position: number) => {
    if (transport.status === "playing") transport.seek(position, true);
    else {
      transport.seek(position);
      if (running) void transport.play();
    }
  };
  const preview = (
    <TablatureBar
      tab={tab}
      scoreBars={bars}
      bar={previewBar}
      barCount={columns}
      initialWidth={previewWidth}
      tick={transport.tick}
      positionSource={transport.positionSource}
      smoothPlayback={transport.status === "playing"}
      onPlayheadPosition={followPreview}
      readOnly
      plainPreview
      onSeek={seek}
    />
  );
  return (
    <>
      {score.arrangementSource && (
        <Text
          accessibilityRole="link"
          style={styles.description}
          onPress={() => {
            if (score.arrangementSource)
              void Linking.openURL(score.arrangementSource.url);
          }}
        >
          {score.arrangementSource.name}
        </Text>
      )}
      <View style={styles.tabPreview}>
        <View style={[styles.row, styles.barNavigation]}>
          <Action
            glass
            compact
            icon="chevron-left"
            label={t("TabPreviousBar")}
            disabled={bar === 0}
            onPress={() => seek(barStart(tab, bar - 1))}
          />
          <Text style={styles.segmentText}>
            {t("TabBarOf", { current: bar + 1, total: bars })}
          </Text>
          <Action
            glass
            compact
            icon="chevron-right"
            label={t("TabNextBar")}
            disabled={bar >= bars - 1}
            onPress={() => seek(barStart(tab, bar + 1))}
          />
        </View>
        {previewWidth > availableWidth ? (
          <ScrollView
            key={previewBar}
            ref={previewScroll}
            horizontal
            showsHorizontalScrollIndicator={false}
            onScrollEndDrag={({ nativeEvent }) => {
              previewOffset.current = {
                bar: previewBar,
                x: nativeEvent.contentOffset.x
              };
            }}
          >
            <View style={{ width: previewWidth }}>{preview}</View>
          </ScrollView>
        ) : (
          preview
        )}
        <View style={styles.tabTransport}>
          <Action
            primary
            compact
            label={t(running ? "Pause" : "TabPlay")}
            onPressIn={running ? undefined : transport.primePlay}
            onPressOut={transport.releasePlayPress}
            icon={running ? "pause" : "play"}
            onPress={() => {
              if (running) transport.pause();
              else void transport.play();
            }}
          />
          <Action
            glass
            compact
            icon="skip-backward"
            label={t("TabRewind")}
            onPress={transport.rewind}
          />
          <Action
            glass
            compact
            icon="repeat"
            label={t("TabLoop")}
            selected={transport.loop}
            onPress={() => transport.setLoop(!transport.loop)}
          />
          <View style={styles.tabTempoWheel}>
            <ValueWheel
              label={t("Tempo")}
              value={Math.round(value.tempo)}
              min={40}
              max={200}
              step={5}
              unit="BPM"
              onChange={(tempo) =>
                onChange({ tempo, tablature: { ...score, tempo } })
              }
            />
          </View>
        </View>
      </View>
      {transport.error && (
        <Text style={styles.description}>{t(transport.error)}</Text>
      )}
      {onOpenTabs && (
        <Action
          glass
          icon="pencil-outline"
          showLabel
          label={t("TabEditSongScore")}
          onPress={onOpenTabs}
        />
      )}
    </>
  );
}

type SongPlaybackProps = {
  content: string;
  scoreOnly?: boolean;
  value: SongPreferences;
  startIndex?: number;
  startTick?: number;
  onPosition: (index: number, lineProgress?: number) => void;
  onStopped: () => void;
  onTabPlayback?: (source: PositionSource | undefined) => void;
};

export function SongPlayback(props: SongPlaybackProps) {
  const { content, value, startIndex = 0, onPosition, onStopped } = props;
  if (
    value.accompaniment !== "pattern" &&
    value.tablature &&
    tablatureNoteCount(value.tablature)
  )
    return <ScorePlayback {...props} score={value.tablature} />;
  return (
    <TransitionPractice
      content={content}
      value={value}
      startIndex={startIndex}
      onChange={() => {}}
      onChooseRhythm={onStopped}
      autoplay
      onPosition={onPosition}
      onStopped={onStopped}
    />
  );
}

function ScorePlayback({
  content,
  scoreOnly,
  value,
  score,
  startIndex = 0,
  startTick,
  onPosition,
  onStopped,
  onTabPlayback
}: SongPlaybackProps & { score: NonNullable<SongPreferences["tablature"]> }) {
  const cursor = useMemo(
    () =>
      score.chords?.length
        ? scorePlaybackCursor(
            score.chords,
            scoreOnly
              ? []
              : songPlaybackLines(createSongEditorState(content).text),
            tablatureLength(score)
          )
        : undefined,
    [score, content, scoreOnly]
  );
  const started = useRef(false);
  const loaded = useRef<{
    score: typeof score;
    start: number;
    transpose: number;
  } | null>(null);
  const transport = useTablature(true, () => {}, false);
  useSongMix(transport, value);
  const {
    replaceTab,
    setPlaybackTempo,
    seek,
    play,
    status,
    error,
    positionSource
  } = transport;
  useEffect(() => {
    if (status !== "playing" || !onTabPlayback) return;
    onTabPlayback(positionSource);
    return () => onTabPlayback(undefined);
  }, [status, positionSource, onTabPlayback]);
  useEffect(() => {
    if (status !== "playing" || !positionSource) return;
    let previous: number | undefined;
    const publishPosition = () => {
      const tick = positionSource.getSnapshot();
      if (tick === previous) return;
      previous = tick;
      if (cursor) onPosition(...cursor(tick));
      else {
        const bar = barAt(score, tick);
        onPosition(
          bar +
            (tick - barStart(score, bar)) /
              (barStart(score, bar + 1) - barStart(score, bar))
        );
      }
    };
    const unsubscribe = positionSource.subscribe(publishPosition);
    publishPosition();
    return unsubscribe;
  }, [score, cursor, status, positionSource, onPosition]);
  useEffect(() => {
    const start =
      startTick ??
      score.chords?.[startIndex]?.tick ??
      barStart(score, startIndex);
    const next = songPlaybackTab(score, value.tempo);
    const previous = loaded.current;
    const sameMusic =
      previous &&
      previous.start === start &&
      previous.transpose === value.transpose &&
      sameTablature(previous.score, { ...next, tempo: previous.score.tempo });
    if (sameMusic) {
      if (previous.score.tempo === next.tempo) return;
      loaded.current = { ...previous, score: next };
      setPlaybackTempo(next.tempo);
      if (status === "preparing" || status === "countingIn") void play();
      return;
    }
    if (!replaceTab(next, undefined, value.transpose)) return;
    loaded.current = { score: next, start, transpose: value.transpose };
    started.current = false;
    seek(start);
    void play();
  }, [
    score,
    value.tempo,
    value.transpose,
    replaceTab,
    seek,
    play,
    setPlaybackTempo,
    status,
    startIndex,
    startTick
  ]);
  useEffect(() => {
    if (status === "playing") started.current = true;
    if (error || (started.current && status === "idle")) onStopped();
  }, [status, error, onStopped]);
  return null;
}

function EasierChords({
  content,
  value,
  onChange
}: {
  content: string;
  value: SongPreferences;
  onChange: (patch: Partial<SongPreferences>) => void;
}) {
  const { t } = useTranslation();
  const [previous, setPrevious] = useState<Pick<
    SongPreferences,
    "capo" | "shapes"
  > | null>(null);
  const chords = useMemo(() => songChords(content), [content]);
  const query = useMemo(
    () => ({ chords, transpose: value.transpose, capo: value.capo }),
    [chords, value.transpose, value.capo]
  );
  const [result, setResult] = useState<{
    query: typeof query;
    options: Awaited<ReturnType<typeof easierPositionsAsync>> | null;
  }>();
  useEffect(() => {
    const controller = new AbortController();
    void easierPositionsAsync(
      query.chords,
      query.transpose,
      query.capo,
      controller.signal
    ).then(
      (options) => {
        if (!controller.signal.aborted) setResult({ query, options });
      },
      () => {
        if (!controller.signal.aborted) setResult({ query, options: null });
      }
    );
    return () => controller.abort();
  }, [query]);
  const options = result?.query === query ? result.options : undefined;
  return (
    <>
      <Text style={styles.label}>{t("CurrentCapo", { capo: value.capo })}</Text>
      {options === undefined ? (
        <ActivityIndicator
          color={palette.glass.ink}
          accessibilityLabel={t("FileLoading")}
        />
      ) : (
        !options?.length && (
          <Text style={styles.description}>
            {t(
              options === null
                ? "ErrorLoadingItems"
                : chords.length
                  ? "NoEasierPosition"
                  : "NoSongChords"
            )}
          </Text>
        )
      )}
      {options?.map((option) => (
        <View key={option.capo} style={styles.rhythmCard}>
          <Text style={styles.label}>
            {t(option.capo ? "CapoPosition" : "WithoutCapo", {
              capo: option.capo
            })}
          </Text>
          <Text style={styles.description}>{option.chords.join(" · ")}</Text>
          <Action
            glass
            primary
            label={t("ApplyPosition")}
            onPress={() => {
              setPrevious({ capo: value.capo, shapes: value.shapes });
              onChange({
                capo: option.capo,
                shapes: { ...value.shapes, ...option.shapes }
              });
            }}
          />
        </View>
      ))}
      {previous && (
        <Action
          glass
          label={t("UndoPosition")}
          onPress={() => {
            onChange(previous);
            setPrevious(null);
          }}
        />
      )}
    </>
  );
}

function chordTransposer(semitones: number) {
  const names = new Map<string, string>();
  return (chord: string) => {
    let name = names.get(chord);
    if (name === undefined) {
      name = transposeChord(chord, semitones);
      names.set(chord, name);
    }
    return name;
  };
}

function fromStart<T>(sequence: T[], start: number) {
  return start
    ? sequence.slice(start).concat(sequence.slice(0, start))
    : sequence;
}

function TransitionPractice({
  content,
  value,
  onChange,
  onChooseRhythm,
  autoplay = false,
  startIndex = 0,
  onPosition,
  onStopped
}: {
  content: string;
  value: SongPreferences;
  onChange: (patch: Partial<SongPreferences>) => void;
  onChooseRhythm: () => void;
  autoplay?: boolean;
  startIndex?: number;
  onPosition?: (index: number) => void;
  onStopped?: () => void;
}) {
  const { t } = useTranslation();
  const source = useMemo(
    () =>
      songSections(content).flatMap((section) =>
        songChordSequence(section.content).map((chord) => ({
          chord,
          section: section.id
        }))
      ),
    [content]
  );
  const sequence = useMemo(() => {
    const transpose = chordTransposer(value.transpose - value.capo);
    return source.map((entry) => transpose(entry.chord));
  }, [source, value.transpose, value.capo]);
  const chords = useMemo(() => [...new Set(sequence)], [sequence]);
  const [start, setStart] = useState(0);
  const ordered = useMemo(() => fromStart(sequence, start), [sequence, start]);
  const baseRhythm = useMemo(
    () =>
      normalizeRhythm({
        strum: value.strum,
        strumMeter: value.strumMeter,
        strumDivision: value.strumDivision,
        strumPreset: value.strumPreset
      }),
    [value.strum, value.strumMeter, value.strumDivision, value.strumPreset]
  );
  const arrangements = useMemo(
    () =>
      Object.keys(value.rhythmSections ?? {}).length
        ? fromStart(source, start).map(
            (entry) => value.rhythmSections[entry.section] ?? baseRhythm
          )
        : undefined,
    [source, start, value.rhythmSections, baseRhythm]
  );
  const timing = autoplay ? value.chordTiming?.cues : undefined;
  const chordBeats = useMemo(
    () =>
      timing?.length === source.length &&
      timing.every((cue, index) => cue.chord === source[index].chord)
        ? timing.map((cue) => cue.beats)
        : undefined,
    [timing, source]
  );
  const missingChords = !sequence.length ? t("NoSongChords") : undefined;
  useEffect(() => {
    if (autoplay && missingChords) {
      onStopped?.();
      Alert.alert(missingChords);
    }
  }, [autoplay, missingChords, onStopped]);
  if (missingChords)
    return autoplay ? null : (
      <Text style={styles.description}>{missingChords}</Text>
    );
  const player = (
    <RhythmPlayer
      pattern={value.strum}
      meter={value.strumMeter}
      division={value.strumDivision}
      tempo={value.tempo}
      practice={autoplay ? undefined : ordered}
      arrangements={arrangements}
      chords={ordered}
      capo={value.capo}
      shapes={value.shapes}
      autoplay={autoplay}
      playOnce={autoplay}
      chordBeats={chordBeats}
      startIndex={startIndex}
      onPosition={onPosition}
      onStopped={onStopped}
    />
  );
  if (autoplay) return player;
  return (
    <>
      {value.strum ||
      source.some((entry) => value.rhythmSections[entry.section]?.strum) ? (
        player
      ) : (
        <Action label={t("ChooseSongRhythm")} onPress={onChooseRhythm} />
      )}
      <TempoControl
        label={t("Tempo")}
        value={value.tempo}
        onChange={(tempo) => onChange({ tempo })}
      />
      <Text style={styles.description}>{t("PracticeStartChord")}</Text>
      <View style={styles.row}>
        {chords.map((chord) => (
          <Action
            glass
            key={chord}
            label={chord}
            selected={ordered[0] === chord}
            onPress={() => setStart(sequence.indexOf(chord))}
          />
        ))}
      </View>
      <Text numberOfLines={2} style={styles.description}>
        {sequence.join(" → ")}
      </Text>
    </>
  );
}

const rhythmCounts: Record<number, string[]> = {
  2: ["", "&"],
  3: ["", "&", "a"],
  4: ["", "e", "&", "a"]
};

export function RhythmGrid({
  pattern,
  meter,
  division = 2,
  activeStep
}: {
  pattern: string;
  meter: number;
  division?: number;
  activeStep?: number;
}) {
  const beatsPerRow = division > 2 ? (meter % 2 === 0 ? 2 : 1) : meter;
  const columns = beatsPerRow * division;
  const slots =
    Math.ceil(pattern.length / (meter * division)) * meter * division;
  return (
    <View style={styles.rhythmRows}>
      {Array.from({ length: Math.ceil(slots / columns) }, (_, bar) => (
        <View key={bar} style={styles.beats}>
          {Array.from({ length: columns }, (_, step) => {
            const position = bar * columns + step;
            const beat = position % (meter * division);
            const symbol = pattern[position] ?? "-";
            return (
              <View
                key={step}
                style={[
                  styles.beat,
                  symbol !== "-" && styles.beatPlayed,
                  position === activeStep && styles.activeBeat
                ]}
              >
                <Text style={styles.beatCount}>
                  {beat % division === 0
                    ? beat / division + 1
                    : rhythmCounts[division][beat % division]}
                </Text>
                <Text style={styles.beatSymbol}>{rhythmSymbols[symbol]}</Text>
              </View>
            );
          })}
        </View>
      ))}
    </View>
  );
}

function RhythmPlayer({
  waitingForCache = false,
  pattern,
  meter,
  division = 2,
  tempo,
  compact = false,
  autoplay = false,
  autoStart = autoplay,
  onStopped,
  onStarted,
  onPosition,
  onStep,
  playOnce = false,
  startIndex = 0,
  practice,
  chords = ["Am", "C", "G", "Em"],
  capo = 0,
  shapes = {},
  fingerings,
  previewKeys,
  onPreviewReady,
  activeFingering = 0,
  stroke,
  arrangements,
  chordBeats
}: {
  waitingForCache?: boolean;
  arrangements?: SongRhythm[];
  chordBeats?: number[];
  autoplay?: boolean;
  stroke?: number;
  fingerings?: Frets[];
  previewKeys?: string[];
  onPreviewReady?: (key: string, wave: string) => void;
  activeFingering?: number;
  autoStart?: boolean;
  onStopped?: () => void;
  onStarted?: () => void;
  onPosition?: (index: number) => void;
  onStep?: (step: number) => void;
  playOnce?: boolean;
  startIndex?: number;
  practice?: string[];
  compact?: boolean;
  chords?: string[];
  capo?: number;
  shapes?: Record<string, number>;
  pattern: string;
  meter: number;
  division?: number;
  tempo: number;
}) {
  const { t } = useTranslation();
  const [active, setActive] = useState(AppState.currentState === "active");
  const web = useRef<WebView>(null);
  const foreground = useRef(active);
  const stopPlayback = useRef(onStopped);
  stopPlayback.current = onStopped;
  const [ready, setReady] = useState(false);
  const [preparationError, setPreparationError] = useState(false);
  const [preparedSpec, setPreparedSpec] = useState<AcousticInstrument | null>(
    null
  );
  const pendingChunks = useRef<PreparedInstrument | null>(null);
  const transferToken = useRef(0);
  useEffect(() => {
    const listener = AppState.addEventListener("change", (state) => {
      const next = state === "active";
      const leaving = foreground.current && !next;
      foreground.current = next;
      if (leaving) {
        web.current?.injectJavaScript("window.stopPlayer?.();true;");
        if (autoplay) stopPlayback.current?.();
      }
      setActive(next);
    });
    return () => listener.remove();
  }, [autoplay]);
  const slots =
    Math.ceil(pattern.length / (meter * division)) * meter * division;
  const padded = pattern.padEnd(slots, "-");
  const progressionKey = useMemo(
    () => (chords.length ? chords.join(" ") : "C"),
    [chords]
  );
  const progression = useMemo(
    () => progressionKey.split(" "),
    [progressionKey]
  );
  const distinctChords = useMemo(
    () => [...new Set(progression)],
    [progression]
  );
  const shapesKey = JSON.stringify(
    fingerings
      ? {}
      : Object.fromEntries(
          distinctChords.map((chord) => [chord, shapes[chord]])
        )
  );
  const fingeringsKey = JSON.stringify(fingerings ?? null);
  const previewKeysKey = JSON.stringify(previewKeys ?? []);
  const frequencies = useMemo(() => {
    const selected: Record<string, number> = JSON.parse(shapesKey);
    const notesFor = (frets: Frets | undefined) =>
      frets?.flatMap((fret, string) =>
        fret === null
          ? []
          : [
              {
                frequency:
                  440 * 2 ** ((guitarMidi[string] + fret + capo - 69) / 12),
                string
              }
            ]
      ) ?? [];
    const positions: Frets[] | null = JSON.parse(fingeringsKey);
    if (positions) return positions.map(notesFor);
    const byChord = new Map(
      distinctChords.map((chord) => [
        chord,
        notesFor(selectedChordShape(chord, selected[chord])?.frets)
      ])
    );
    return progression.map((chord) => byChord.get(chord)!);
  }, [progression, distinctChords, shapesKey, fingeringsKey, capo]);
  const fingeringPreview = stroke !== undefined;
  const nativePreview = !!previewKeys?.length;
  const timedPlayback = useMemo(() => {
    if (
      !autoplay ||
      !chordBeats?.length ||
      chordBeats.some((beats) => beats <= 0)
    )
      return undefined;
    const starts: number[] = [];
    const parts: TimedRhythmPart[] = [];
    let previousRhythm: SongRhythm | undefined;
    let end = 0;
    for (const [index, duration] of chordBeats.entries()) {
      starts.push(end);
      const rhythm = arrangements?.[index];
      const part = {
        start: end,
        end: end + duration,
        pattern: rhythm ? rhythm.strum : padded,
        meter: rhythm?.strumMeter ?? meter,
        division: rhythm?.strumDivision ?? division,
        phase:
          rhythm?.strumPhaseBeats === undefined
            ? undefined
            : end + rhythm.strumPhaseBeats
      };
      const previous = parts.at(-1);
      if (
        previous?.pattern === part.pattern &&
        previous.meter === part.meter &&
        previous.division === part.division &&
        (previousRhythm === rhythm ||
          (previous.phase === undefined && part.phase === undefined))
      )
        previous.end = part.end;
      else parts.push(part);
      previousRhythm = rhythm;
      end = part.end;
    }
    return {
      starts,
      end,
      slots: timedRhythmSlots(parts, starts, 1, (0.08 * tempo) / 60).filter(
        (event) => event.hit !== "-" && event.chordIndex >= 0
      )
    };
  }, [autoplay, chordBeats, arrangements, padded, meter, division, tempo]);
  const usageKey = useMemo(() => {
    if (!autoplay || !playOnce || fingeringPreview) return;
    // A partial timing map may repeat a pattern. Use the full bank for it.
    if (chordBeats?.length && !timedPlayback) return;
    return JSON.stringify(
      songSampleUsage(
        frequencies,
        (index) => arrangements?.[index]?.strum ?? padded,
        timedPlayback?.slots
      )
    );
  }, [
    autoplay,
    playOnce,
    fingeringPreview,
    chordBeats,
    timedPlayback,
    frequencies,
    arrangements,
    padded
  ]);
  const instrumentSpec = useMemo<AcousticInstrument>(
    () => ({
      chords: progression,
      frequencies,
      previewKeys: JSON.parse(previewKeysKey),
      preview: fingeringPreview,
      usage: usageKey ? JSON.parse(usageKey) : undefined
    }),
    [frequencies, progression, previewKeysKey, fingeringPreview, usageKey]
  );
  useEffect(() => {
    pendingChunks.current = null;
    setPreparedSpec(null);
    setPreparationError(false);
    web.current?.injectJavaScript("window.invalidateInstrument?.();true;");
    if (
      !active ||
      waitingForCache ||
      !frequencies.every((notes) => notes.length)
    )
      return;
    const controller = new AbortController();
    void prepareAcousticInstrument(instrumentSpec, controller.signal)
      .then((chunks) => {
        if (chunks && !controller.signal.aborted) {
          pendingChunks.current = chunks;
          setPreparedSpec(instrumentSpec);
        }
      })
      .catch((error) => {
        if (!controller.signal.aborted) {
          console.warn("Rhythm instrument preparation failed", error);
          setPreparationError(true);
        }
      });
    return () => controller.abort();
  }, [active, waitingForCache, frequencies, instrumentSpec]);
  const labels = JSON.stringify({
    play: t(practice ? "StartPractice" : "ListenRhythm"),
    stop: t("Pause"),
    error: t("RhythmAudioError"),
    done: t("PracticeDone"),
    seconds: t("SecondsShort")
  });
  const playConfig = useMemo(
    () =>
      JSON.stringify({
        pattern: padded,
        meter,
        division,
        tempo,
        practice: !!practice,
        stroke: stroke ?? null,
        activeFingering,
        // tickTimed uses the compiled schedule exclusively.
        arrangements:
          timedPlayback && !fingeringPreview ? undefined : arrangements,
        chordBeats: timedPlayback && !fingeringPreview ? undefined : chordBeats,
        timedPlayback,
        startIndex,
        requested: autoplay ? autoStart : null
      }),
    [
      padded,
      meter,
      division,
      tempo,
      practice,
      stroke,
      fingeringPreview,
      activeFingering,
      arrangements,
      chordBeats,
      timedPlayback,
      startIndex,
      autoplay,
      autoStart
    ]
  );
  const reportPosition = !!onPosition;
  const reportStep = !!onStep;
  const showCount = !autoplay && !compact;
  const preview = useMemo(
    () => `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><style>html,body{background:transparent}body{margin:0;background:transparent;font-family:system-ui;color:${palette.glass.ink}}button{width:100%;height:48px;border:1px solid ${palette.glass.edge};border-radius:14px;background:${palette.glass.play};color:${palette.gold.ink};box-shadow:0 0 12px #ffb00077,inset 0 1px 1px #fff9c9;border-color:#ffe59b;background:linear-gradient(#fff2a6,#ffd65a 16%,#ffbc08 48%,#ffaa00 52%,#ffd34a);font:600 19px system-ui}#count{height:28px;line-height:28px;text-align:center;font-size:13px}${compact ? "button{width:44px;height:44px;border-radius:50%;margin:2px;box-shadow:0 0 2px #ffb00077,inset 0 1px 1px #fff9c9}#count{display:none}" : ""}</style></head><body><button id="play"></button><div id="count"></div><script>
    const reportPosition=${reportPosition},reportStep=${reportStep},showCount=${showCount};
    let lastStep=-1;
    const progressStep=.01;
    function progressDelay(position,seconds){
      // Wake for the next visible change or chord boundary. Stay well
      // inside the half-second audio queue even on a long held chord.
      const untilChange=(progressStep-(position-lastPosition))*seconds*1000;
      const boundary=Math.ceil((1-position%1)*seconds*1000);
      // Preserve the existing 20 ms cadence of messages to React Native.
      return Math.max(20,Math.min(200,boundary,Math.ceil(untilChange/20)*20));
    }
    function publish(position,step){
      const progress=reportPosition&&Math.abs(position-lastPosition)>progressStep;
      if(!progress&&!(reportStep&&step!==lastStep))return;
      lastPosition=position;lastStep=step;
      window.ReactNativeWebView?.postMessage(JSON.stringify({type:'position',index:position,step}));
    }
    let context,engine,timer,playing=false,step=0,next=0,start=0,preparing=Promise.resolve(),playToken=0,lastChord=-1,singleStroke=false,activeFingering=0,loading=true,wantsPlay=false,instrumentToken=0,lastPosition=-1;
    let pattern='D-D-D-D-',tempo=80,meter=4,division=2,practice=false,arrangements=[],chordBeats=[],initialBar=0,bar=0,slot=0,patternSlot=0,previousPattern=null,scheduled=[];
    let chords=[],frequencies=[],incomingToken=0,incomingChunks=[],timedPlayback,timedSlot=0,timedChord=0,beatOffset=0;
    const beatCounts=${JSON.stringify(rhythmCounts)};
    const labels=${labels};
    const button=document.getElementById('play'), count=document.getElementById('count');button.textContent=${compact ? JSON.stringify("▶") : "labels.play"};button.setAttribute('aria-label',labels.play);
    let idleTimer;
    function cancelIdle(){clearTimeout(idleTimer);idleTimer=undefined;}
    function releaseIdle(seconds){
      cancelIdle();
      if(${nativePreview}||context?.state!=='running'||playing||wantsPlay)return;
      idleTimer=setTimeout(()=>{
        idleTimer=undefined;
        if(!playing&&!wantsPlay&&context.state==='running')context.suspend().catch(()=>{});
      },Math.ceil(seconds*1000));
    }
    function stop(){
      playToken++;playing=false;wantsPlay=false;button.disabled=false;clearTimeout(timer);
      // Allow the last fade and any room tail to finish before releasing audio.
      releaseIdle(engine?.stop()||0);
      button.textContent=${compact ? JSON.stringify("▶") : "labels.play"};button.setAttribute('aria-label',labels.play);count.textContent='';
    }
    window.stopPlayer=()=>{
      stop();cancelIdle();
      if(!${nativePreview}&&context&&context.state!=='closed')
        context.suspend().catch(()=>{});
    };
    const createAcousticPlayer=${acousticEngine};
    function tickTimed(now){
      const secondsPerBeat=60/tempo;
      const elapsed=Math.max(0,(now-start)/secondsPerBeat)+beatOffset;
      if(elapsed>=timedPlayback.end){stop();window.ReactNativeWebView?.postMessage('stopped');return;}
      const events=timedPlayback.slots;
      while(timedSlot<events.length){
        const event=events[timedSlot],when=start+(event.time-beatOffset)*secondsPerBeat;
        if(when>=now+.5)break;
        timedSlot++;
        if(when<now-.05)continue;
        const i=event.chordIndex;
        engine.stroke(frequencies[i],event.hit,Math.max(now,when),event.position,lastChord!==-1&&chords[lastChord]!==chords[i],event.pattern);
        lastChord=i;
      }
      const starts=timedPlayback.starts;
      while(timedChord+1<starts.length&&starts[timedChord+1]<=elapsed)timedChord++;
      const duration=(starts[timedChord+1]??timedPlayback.end)-starts[timedChord];
      const position=timedChord+Math.min(.9999,(elapsed-starts[timedChord])/duration);
      if(now>=start){
        publish(position,0);
        if(showCount&&count.textContent!==chords[timedChord])count.textContent=chords[timedChord];
      }
      timer=setTimeout(tick,reportPosition&&now>=start?progressDelay(position,duration*secondsPerBeat):20);
    }
    function tick(){
      if(!playing)return;const now=context.currentTime;
      if(timedPlayback&&!singleStroke){tickTimed(now);return;}
      if(practice&&now-start>=60){stop();count.textContent=labels.done;return;}
      if(${playOnce}&&bar>=chords.length&&now>=next){stop();window.ReactNativeWebView?.postMessage('stopped');return;}
      if(next<now){const delay=now+.025-next;start+=delay;next+=delay;}
      const lookahead=.5;
      while(next<=now+lookahead){
        if(practice&&next>=start+60)break;
        if(${playOnce}&&bar>=chords.length)break;
        const chordIndex=singleStroke?activeFingering:bar%chords.length;
        const plan=arrangements[chordIndex]||{strum:pattern,strumMeter:meter,strumDivision:division};
        const beats=plan.strumMeter||meter,parts=plan.strumDivision||division;
        const raw=plan.strum||'-'.repeat(beats*parts),activePattern=raw.padEnd(Math.ceil(raw.length/(beats*parts))*beats*parts,'-');
        const duration=chordBeats[chordIndex], timed=duration>0;
        const slots=timed?Math.max(1,Math.round(duration*parts)):activePattern.length;
        const slotSeconds=timed?60/tempo*duration/slots:60/tempo/parts;
        const signature=parts+':'+activePattern;
        if(signature!==previousPattern){previousPattern=signature;patternSlot=0;}
        const index=timed?patternSlot%activePattern.length:slot,hit=activePattern[index];
        scheduled.push({when:next,chordIndex,patternIndex:index,fraction:slot/slots,barSeconds:slotSeconds*slots,beat:index%parts===0?String(Math.floor(index/parts)%beats+1):beatCounts[parts][index%parts]});
        step++;
        if(hit!=='-'){
          const end=engine.stroke(frequencies[chordIndex],hit,next,index,lastChord!==-1&&chords[lastChord]!==chords[chordIndex],activePattern);
          lastChord=chordIndex;
          if(singleStroke){timer=setTimeout(()=>{stop();},Math.max(0,(end||next+1)-context.currentTime)*1000);return;}
        }
        next+=slotSeconds;patternSlot++;
        if(++slot>=slots){slot=0;bar++;}
      }
      while(scheduled.length>1&&scheduled[1].when<=now)scheduled.shift();
      const current=scheduled[0],elapsed=Math.max(0,now-start);
      let delay=20;
      if(current&&current.when<=now){
        if(reportPosition||reportStep){
          const position=current.chordIndex+Math.min(.9999,current.fraction+(now-current.when)/current.barSeconds);
          publish(position,current.patternIndex);
          if(reportPosition&&!reportStep&&!showCount&&!practice)delay=progressDelay(position,current.barSeconds);
        }
        if(showCount){
          const label=chords[current.chordIndex]+' · '+current.beat+(practice?' · '+Math.max(0,60-Math.floor(elapsed))+' '+labels.seconds:'');
          if(count.textContent!==label)count.textContent=label;
        }
      }
      // The preset and editor need only the next audible step or count.
      // Keep the half-second audio lookahead and continuous song progress.
      if(!reportPosition){
        const finished=${playOnce}&&bar>=chords.length;
        const cutoff=practice?start+60:Infinity;
        let due=next>=cutoff?cutoff:finished?next:next-lookahead;
        if(reportStep||showCount){
          const visible=current&&current.when>now?current:scheduled[1];
          if(visible)due=Math.min(due,visible.when);
          if(showCount&&practice)due=Math.min(due,start+Math.floor(elapsed)+1);
        }
        delay=Math.max(20,Math.ceil((due-context.currentTime)*1000));
      }
      timer=setTimeout(tick,delay);
    }
    function prepareAudio(){
      if(!context){
        context=${nativePreview ? `new OfflineAudioContext(2,1,${performanceAudio.sampleRate ?? 44100})` : "new(window.AudioContext||window.webkitAudioContext)({latencyHint:'interactive'})"};
        engine=createAcousticPlayer(context);
        if(!${nativePreview}){
          context.onstatechange=()=>{if(context.state==='running'&&idleTimer===undefined)releaseIdle(0);};
          releaseIdle(0);
        }
      }
      return preparing;
    }
    function audioError(error){stop();button.textContent=labels.error;button.setAttribute('aria-label',labels.error);window.ReactNativeWebView?.postMessage(JSON.stringify({type:'audioError',message:String(error)}));}
    async function prepareFingerings(data,token){
      const remaining=new Set(data.previewKeys.map((_,index)=>index));
      while(remaining.size&&token===instrumentToken){
        const index=remaining.has(activeFingering)?activeFingering:remaining.values().next().value;
        remaining.delete(index);
        const wave=await engine.renderPreview(data.frequencies[index]);
        if(token!==instrumentToken)return;
        window.ReactNativeWebView?.postMessage(JSON.stringify({type:'fingering',key:data.previewKeys[index],wave}));
        await new Promise(resolve=>setTimeout(resolve,0));
      }
    }
    async function play(){
      cancelIdle();
      const token=++playToken;wantsPlay=true;button.disabled=true;
      try{
        if(window.navigator?.audioSession)window.navigator.audioSession.type='playback';
        const prepared=prepareAudio();await context.resume();await prepared;
        if(token!==playToken||document.hidden)return;
        step=0;bar=Math.min(initialBar,chords.length-1);slot=0;patternSlot=0;previousPattern=null;scheduled=[];lastChord=-1;lastPosition=-1;lastStep=-1;start=context.currentTime+.015;next=start;playing=true;
        if(timedPlayback){timedChord=bar;beatOffset=timedPlayback.starts[bar]??0;timedSlot=timedPlayback.slots.findIndex(event=>event.time>=beatOffset);if(timedSlot<0)timedSlot=timedPlayback.slots.length;}
        button.textContent=${compact ? JSON.stringify("❚❚") : "labels.stop"};button.setAttribute('aria-label',labels.stop);tick();window.ReactNativeWebView?.postMessage('started');
      }catch(e){if(token===playToken)audioError(e);}
      finally{if(token===playToken)button.disabled=false;}
    }
    window.invalidateInstrument=()=>{
      const resume=playing||wantsPlay;stop();wantsPlay=resume;loading=true;
      engine?.cancelLoad();
      instrumentToken++;incomingToken=0;incomingChunks=[];
    };
    window.beginInstrument=token=>{window.invalidateInstrument();incomingToken=token;};
    window.appendInstrument=(token,chunk)=>{if(token===incomingToken)incomingChunks.push(chunk);};
    window.cancelInstrument=token=>{if(token===incomingToken)window.invalidateInstrument();};
    window.finishInstrument=token=>{
      if(token!==incomingToken)return;
      const encoded=incomingChunks.join('');incomingChunks=[];
      try{
        const data=JSON.parse(encoded),groups=data.frequencies;
        // Repeated voicings refer to their first occurrence in this song.
        for(let i=0;i<groups.length;i++){
          if(typeof groups[i]==='number')groups[i]=groups[groups[i]];
        }
        window.loadInstrument(data);
      }
      catch(error){loading=true;audioError(error);}
    };
    window.loadInstrument=data=>{
      const resume=playing||wantsPlay,token=++instrumentToken;
      stop();wantsPlay=resume;loading=true;chords=data.chords;frequencies=data.frequencies;
      prepareAudio();preparing=engine.loadBank(data.bank);
      preparing.then(()=>{
        if(token!==instrumentToken)return;loading=false;
        if(data.previewKeys.length)prepareFingerings(data,token).catch(error=>{
          if(token===instrumentToken)audioError(error);
        });
        if(wantsPlay)play();
      }).catch(error=>{if(token!==instrumentToken)return;loading=false;audioError(error);});
    };
    window.configurePlayer=config=>{
      const resume=config.requested===null?(playing||wantsPlay):config.requested;
      stop();arrangements=config.arrangements||[];chordBeats=config.chordBeats||[];timedPlayback=config.timedPlayback;initialBar=config.startIndex||0;pattern=config.pattern;tempo=config.tempo;meter=config.meter;division=config.division||2;practice=config.practice;singleStroke=config.stroke!==null;activeFingering=config.activeFingering;
      wantsPlay=resume;if(resume&&!loading)play();
    };
    button.onclick=()=>{
      if(playing||wantsPlay){stop();return;}
      if(!loading){play();return;}
      cancelIdle();
      wantsPlay=true;
      prepareAudio();
      const token=playToken;
      context.resume().catch(()=>{
        if(token!==playToken)return;
        stop();button.textContent=labels.error;button.setAttribute('aria-label',labels.error);
        window.ReactNativeWebView?.postMessage('stopped');
      });
    };
    try{prepareAudio();window.ReactNativeWebView?.postMessage('ready');}
    catch(error){audioError(error);}
    document.addEventListener('visibilitychange',()=>{if(document.hidden){window.stopPlayer();window.ReactNativeWebView?.postMessage('stopped');}});
    window.addEventListener('pagehide',()=>{stop();cancelIdle();context?.close().catch(()=>{});});
  </script></body></html>`,
    [
      labels,
      compact,
      nativePreview,
      playOnce,
      reportPosition,
      reportStep,
      showCount
    ]
  );
  useEffect(() => {
    setReady(false);
  }, [preview, active]);
  useEffect(() => {
    if (!active || !ready || waitingForCache || preparedSpec !== instrumentSpec)
      return;
    const player = web.current;
    if (!player) return;
    const controller = new AbortController();
    const token = ++transferToken.current;
    // The initial preparation overlaps WebView startup. Transfer owns the
    // serialized bank from here on. Only a real reload needs it rebuilt.
    const send = async () => {
      const chunks =
        pendingChunks.current ??
        (await prepareAcousticInstrument(instrumentSpec, controller.signal));
      if (!chunks || controller.signal.aborted) return;
      pendingChunks.current = null;
      await transferAcousticInstrument(
        chunks,
        token,
        (script) => player.injectJavaScript(script),
        controller.signal
      );
    };
    void send().catch((error) => {
      if (!controller.signal.aborted) {
        console.warn("Rhythm instrument transfer failed", error);
        setPreparationError(true);
      }
    });
    return () => {
      controller.abort();
      player.injectJavaScript(`window.cancelInstrument?.(${token});true;`);
    };
  }, [active, ready, waitingForCache, preparedSpec, instrumentSpec]);
  useEffect(() => {
    if (ready)
      web.current?.injectJavaScript(
        `window.configurePlayer(${playConfig});true;`
      );
  }, [ready, playConfig]);
  const source = useMemo(() => ({ html: preview }), [preview]);
  const unavailable = useMemo(
    () => [
      ...new Set(progression.filter((_, index) => !frequencies[index]?.length))
    ],
    [progression, frequencies]
  );
  const failure = preparationError
    ? t("RhythmAudioError")
    : unavailable.length
      ? `${t("NoFingering")} ${unavailable.join(", ")}`
      : undefined;
  useEffect(() => {
    // A hidden player cannot show an inline error or send a later stop event.
    if (!failure || (autoplay && !autoStart)) return;
    stopPlayback.current?.();
    if (autoplay) Alert.alert(failure);
  }, [autoplay, autoStart, failure]);
  if (failure) {
    if (autoplay && (autoStart || unavailable.length)) return null;
    return <Text style={styles.description}>{failure}</Text>;
  }
  const playerFailed = () => setPreparationError(true);
  return (
    <View style={autoplay ? styles.hiddenPreview : undefined}>
      {active && (
        <WebView
          ref={web}
          onLoadStart={() => setReady(false)}
          onError={playerFailed}
          onRenderProcessGone={playerFailed}
          onContentProcessDidTerminate={playerFailed}
          originWhitelist={["about:blank"]}
          source={source}
          style={
            autoplay
              ? styles.hiddenPreview
              : compact
                ? styles.compactPreview
                : styles.preview
          }
          scrollEnabled={false}
          javaScriptEnabled
          mediaPlaybackRequiresUserAction={false}
          allowsInlineMediaPlayback
          ignoreSilentHardwareSwitch={!nativePreview}
          onMessage={({ nativeEvent }) => {
            if (!foreground.current) return;
            if (nativeEvent.data.startsWith("{")) {
              try {
                const message = JSON.parse(nativeEvent.data);
                if (
                  message.type === "position" &&
                  Number.isFinite(message.index) &&
                  message.index >= 0
                ) {
                  onPosition?.(message.index);
                  if (Number.isSafeInteger(message.step))
                    onStep?.(message.step);
                }
                if (message.type === "audioError") {
                  console.warn("Rhythm audio failed", message.message);
                  playerFailed();
                }
                if (
                  message.type === "fingering" &&
                  typeof message.key === "string" &&
                  typeof message.wave === "string" &&
                  message.wave.length <= 8000000
                )
                  onPreviewReady?.(message.key, message.wave);
              } catch {}
              return;
            }
            if (nativeEvent.data === "ready") setReady(true);
            if (nativeEvent.data === "started") onStarted?.();
            if (nativeEvent.data === "stopped") onStopped?.();
          }}
          onShouldStartLoadWithRequest={({ url }) => url === "about:blank"}
        />
      )}
    </View>
  );
}

const sectionLabels = [
  [/^(intro|інтро|интро|вступ|вступление)$/i, "SongSectionIntro"],
  [/^(verse|куплет)$/i, "SongSectionVerse"],
  [/^(chorus|refrain|приспів|припев|рефрен)$/i, "SongSectionChorus"],
  [/^(bridge|брідж|бридж)$/i, "SongSectionBridge"],
  [/^(interlude|instrumental|програш|проигрыш)$/i, "SongSectionInterlude"],
  [/^(solo|соло)$/i, "SongSectionSolo"],
  [/^(outro|аутро)$/i, "SongSectionOutro"]
] as const;

function RhythmEditor({
  content,
  value,
  onChange
}: {
  content: string;
  value: SongPreferences;
  onChange: (patch: Partial<SongPreferences>) => void;
}) {
  const { t } = useTranslation();
  const [scope, setScope] = useState("");
  const blocks = useMemo(
    () =>
      songSections(content).map((section) => ({
        ...section,
        chords: songChordSequence(section.content)
      })),
    [content]
  );
  const sections = useMemo(
    () =>
      [
        ...new Map(
          blocks
            .filter((section) => section.id)
            .map((section) => [section.id, section])
        ).values()
      ].slice(0, 128),
    [blocks]
  );
  const selected = sections.find((section) => section.id === scope);
  const override = selected ? value.rhythmSections?.[selected.id] : undefined;
  const current = { ...value, ...override };
  const baseRhythm = useMemo(
    () =>
      normalizeRhythm({
        strum: value.strum,
        strumMeter: value.strumMeter,
        strumDivision: value.strumDivision,
        strumPreset: value.strumPreset
      }),
    [value.strum, value.strumMeter, value.strumDivision, value.strumPreset]
  );
  const arrangements = useMemo(
    () =>
      Object.keys(value.rhythmSections ?? {}).length
        ? blocks.flatMap((section) =>
            section.chords.map(
              () => value.rhythmSections[section.id] ?? baseRhythm
            )
          )
        : undefined,
    [blocks, value.rhythmSections, baseRhythm]
  );
  const selectedContent = useMemo(
    () =>
      selected
        ? blocks
            .filter((block) => block.id === selected.id)
            .map((block) => block.content)
            .join("\n")
        : content,
    [selected, blocks, content]
  );
  const change = (patch: Partial<SongPreferences>) => {
    if (patch.tempo !== undefined) {
      onChange({ tempo: patch.tempo });
      return;
    }
    if (selected)
      onChange({
        rhythmSections: {
          ...value.rhythmSections,
          [selected.id]: normalizeRhythm({ ...current, ...patch })
        }
      });
    else onChange(patch);
  };
  return (
    <>
      <Text style={styles.label}>{t("PatternForSection")}</Text>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={[styles.row, styles.sectionChoices]}
      >
        <Action
          glass
          label={t("WholeSong")}
          selected={!selected}
          onPress={() => setScope("")}
        />
        {sections.map((section) => {
          const heading = /^(.*?)(\s+\d+)?$/.exec(section.title);
          const label = sectionLabels.find(([pattern]) =>
            pattern.test(heading?.[1] ?? section.title)
          )?.[1];
          return (
            <Action
              glass
              key={section.id}
              label={label ? `${t(label)}${heading?.[2] ?? ""}` : section.title}
              selected={selected?.id === section.id}
              onPress={() => setScope(section.id)}
            />
          );
        })}
      </ScrollView>
      {!sections.length && (
        <Text style={styles.description}>{t("AddSongSectionsHint")}</Text>
      )}
      {selected && (
        <Text style={styles.description}>
          {t(override ? "SectionPatternOwn" : "SectionPatternInherited")}
        </Text>
      )}
      {selected && override && (
        <Action
          glass
          label={t("UseWholeSongPattern")}
          onPress={() => {
            const next = { ...value.rhythmSections };
            delete next[selected.id];
            onChange({ rhythmSections: next });
          }}
        />
      )}
      <PatternEditor
        key={selected?.id ?? ""}
        content={selectedContent}
        value={current}
        onChange={change}
        arrangements={selected ? undefined : arrangements}
      />
    </>
  );
}

function PatternEditor({
  content,
  value,
  onChange,
  arrangements
}: {
  arrangements?: SongRhythm[];
  content: string;
  value: SongPreferences;
  onChange: (patch: Partial<SongPreferences>) => void;
}) {
  const { t } = useTranslation();
  const sequence = useMemo(() => songChordSequence(content), [content]);
  const chords = useMemo(
    () => sequence.map(chordTransposer(value.transpose - value.capo)),
    [sequence, value.transpose, value.capo]
  );
  const [kind, setKind] = useState<"strum" | "picking">(
    /[1-6]/.test(value.strum) ? "picking" : "strum"
  );
  const catalog = kind === "picking" ? pickingPatterns : rhythms;
  const [browsing, setBrowsing] = useState(
    !value.strum && !arrangements?.some((setting) => setting.strum)
  );
  const [editing, setEditing] = useState(false);
  const [audition, setAudition] = useState("");
  const [playingAudition, setPlayingAudition] = useState("");
  const [repeat, setRepeat] = useState(true);
  const [activeStep, setActiveStep] = useState<number>();
  const [start, setStart] = useState(0);
  const [choosingStart, setChoosingStart] = useState(false);
  const orderedChords = useMemo(
    () => fromStart(chords, start),
    [chords, start]
  );
  const orderedArrangements = useMemo(
    () => arrangements && fromStart(arrangements, start),
    [arrangements, start]
  );
  const chooseRhythm = (item: (typeof allRhythms)[number]) => {
    onChange({
      strum: item.pattern,
      strumMeter: item.meter,
      strumDivision: item.division,
      strumPreset: item.id
    });
    setBrowsing(false);
    setEditing(false);
    setAudition("");
    setPlayingAudition("");
    setActiveStep(undefined);
  };
  const modes = (
    <View style={styles.row}>
      {(["strum", "picking"] as const).map((mode) => (
        <Action
          glass
          key={mode}
          label={t(mode === "strum" ? "Strumming" : "Fingerpicking")}
          selected={kind === mode}
          onPress={() => {
            setKind(mode);
            setBrowsing(true);
            setAudition("");
            setEditing(false);
          }}
        />
      ))}
    </View>
  );
  const unavailable = useMemo(
    () =>
      [...new Set(chords)].filter(
        (chord) => !selectedChordShape(chord, value.shapes[chord])
      ),
    [chords, value.shapes]
  );
  const previewRhythm = allRhythms.find((item) => item.id === audition);
  const preset = allRhythms.find(
    (item) =>
      item.id === value.strumPreset &&
      item.pattern === value.strum &&
      item.meter === value.strumMeter
  );
  if (browsing)
    return (
      <>
        {modes}
        {kind === "picking" && (
          <Text style={styles.description}>{t("PickingNotationHint")}</Text>
        )}
        <Text style={[styles.title, styles.glassText]}>
          {t("RhythmCatalog")}
        </Text>
        {unavailable.length > 0 && (
          <Text style={styles.description}>
            {t("NoFingering")}: {unavailable.join(", ")}
          </Text>
        )}
        {catalog.map((item) => (
          <View
            key={item.id}
            style={[
              styles.rhythmCard,
              preset?.id === item.id && styles.rhythmCardSelected
            ]}
          >
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t(item.title)}
              accessibilityState={{ selected: preset?.id === item.id }}
              onPress={() => chooseRhythm(item)}
              style={[styles.rhythmRows, styles.rhythmChoice]}
            >
              <View style={[styles.rhythmHeading, styles.rhythmCardTitle]}>
                <Text style={styles.label}>{t(item.title)}</Text>
                <Text style={styles.positionLabel}>
                  {rhythmMeterLabel(item.meter, item.division)}
                </Text>
              </View>
              <RhythmGrid
                pattern={item.pattern}
                meter={item.meter}
                division={item.division}
              />
            </Pressable>
            <View style={styles.rhythmControls}>
              <Action
                primary
                disabled={unavailable.length > 0}
                icon={playingAudition === item.id ? "pause" : "play"}
                label={`${t(playingAudition === item.id ? "Pause" : "ListenRhythm")}: ${t(item.title)}`}
                onPress={() => {
                  setPlayingAudition("");
                  setAudition(audition === item.id ? "" : item.id);
                }}
              />
              <Action
                icon={preset?.id === item.id ? "check-circle" : "check"}
                selected={preset?.id === item.id}
                label={`${t("ChooseRhythm")}: ${t(item.title)}`}
                onPress={() => chooseRhythm(item)}
              />
            </View>
          </View>
        ))}
        <RhythmPlayer
          autoplay
          autoStart={!!previewRhythm}
          pattern={previewRhythm?.pattern ?? rhythms[0].pattern}
          meter={previewRhythm?.meter ?? rhythms[0].meter}
          division={previewRhythm?.division ?? rhythms[0].division}
          tempo={value.tempo}
          chords={chords}
          capo={value.capo}
          shapes={value.shapes}
          onStarted={() => setPlayingAudition(audition)}
          onStopped={() => {
            setPlayingAudition("");
            setAudition("");
          }}
        />

        <Action
          glass
          label={t("CustomRhythm")}
          onPress={() => {
            setEditing(true);
            setBrowsing(false);
          }}
        />
        <Action
          glass
          label={t("RhythmReference")}
          onPress={() => {
            Linking.openURL(
              kind === "picking" ? pickingReference : rhythmReference
            ).catch(() => Alert.alert(t("LinkOpenError")));
          }}
        />
      </>
    );
  return (
    <>
      <View style={styles.row}>
        <Text style={[styles.title, styles.glassText]}>
          {t(
            preset?.title ??
              (arrangements && !value.strum ? "SectionArrangement" : "MyStrum")
          )}
        </Text>
        <Action
          glass
          label={t("ChooseRhythm")}
          onPress={() => setBrowsing(true)}
        />
      </View>

      <TempoControl
        label={t("Tempo")}
        value={value.tempo}
        onChange={(tempo) => onChange({ tempo })}
      />
      {value.strum ? (
        <RhythmGrid
          pattern={value.strum}
          meter={value.strumMeter}
          division={value.strumDivision}
          activeStep={activeStep}
        />
      ) : (
        <Text style={styles.description}>
          {t(arrangements ? "SectionArrangement" : "NoStrum")}
        </Text>
      )}
      {(/[DUXBA1-6]/.test(value.strum) ||
        arrangements?.some((setting) => /[DUXBA1-6]/.test(setting.strum))) && (
        <RhythmPlayer
          pattern={value.strum}
          meter={value.strumMeter}
          division={value.strumDivision}
          tempo={value.tempo}
          chords={orderedChords}
          capo={value.capo}
          shapes={value.shapes}
          arrangements={orderedArrangements}
          playOnce={!repeat}
          onStep={setActiveStep}
          onStopped={() => setActiveStep(undefined)}
        />
      )}
      <View style={styles.row}>
        <Action
          glass
          icon="repeat"
          showLabel
          label={t("TabLoop")}
          selected={repeat}
          onPress={() => setRepeat(!repeat)}
        />
        <Action
          glass
          label={t("EditRhythm")}
          selected={editing}
          onPress={() => setEditing(!editing)}
        />
      </View>
      {!!chords.length && (
        <Action
          glass
          label={`${t("PracticeStartChord")}: ${orderedChords[0]}`}
          selected={choosingStart}
          onPress={() => setChoosingStart(!choosingStart)}
        />
      )}
      {choosingStart && (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={[styles.row, styles.sectionChoices]}
        >
          {[...new Set(chords)].map((chord) => (
            <Action
              glass
              key={chord}
              label={chord}
              selected={orderedChords[0] === chord}
              onPress={() => {
                setStart(chords.indexOf(chord));
                setChoosingStart(false);
                setActiveStep(undefined);
              }}
            />
          ))}
        </ScrollView>
      )}
      {editing && (
        <>
          <View style={styles.row}>
            <Text style={styles.label}>{t("Meter")}</Text>
            {([2, 3, 4] as const).map((meter) => (
              <Action
                glass
                key={meter}
                label={rhythmMeterLabel(meter, value.strumDivision)}
                selected={value.strumMeter === meter}
                onPress={() => onChange({ strumMeter: meter, strumPreset: "" })}
              />
            ))}
          </View>
          <View style={styles.divider} />
          <Text style={styles.label}>{t("EditRhythm")}</Text>

          <View style={styles.row}>
            {Object.entries(rhythmSymbols)
              .filter(([symbol]) =>
                (kind === "picking"
                  ? ["B", "A", "1", "2", "3", "4", "5", "6", "-"]
                  : ["D", "U", "X", "B", "-"]
                ).includes(symbol)
              )
              .map(([symbol, label]) => (
                <Action
                  glass
                  key={symbol}
                  label={label}
                  disabled={value.strum.length >= MAX_RHYTHM_STEPS}
                  onPress={() =>
                    onChange({ strum: value.strum + symbol, strumPreset: "" })
                  }
                />
              ))}
            <Action
              glass
              label={t("Undo")}
              disabled={!value.strum}
              onPress={() =>
                onChange({ strum: value.strum.slice(0, -1), strumPreset: "" })
              }
            />
          </View>
        </>
      )}
    </>
  );
}

export const styles = StyleSheet.create({
  tempoControl: {
    width: 148,
    minHeight: 44,
    flexShrink: 0,
    alignItems: "center"
  },
  tempoLabel: {
    color: palette.glass.muted,
    fontSize: 10,
    lineHeight: 12,
    textAlign: "center"
  },
  sectionChoices: { flexWrap: "nowrap", paddingBottom: 8 },
  iconAction: {
    width: 48,
    height: 48,
    paddingHorizontal: 0,
    paddingVertical: 0,
    borderRadius: 24
  },
  iconGradient: { borderRadius: 24 },
  compactIconAction: { width: 44, height: 44 },
  labeledAction: {
    flex: 1,
    minWidth: 48,
    width: undefined,
    height: undefined,
    minHeight: 56,
    borderRadius: 12,
    paddingHorizontal: 4,
    paddingVertical: 6,
    gap: 3
  },
  labeledGradient: { borderRadius: 12 },
  compactLabeledAction: { minHeight: 44, paddingVertical: 2 },
  actionCaption: {
    color: palette.glass.ink,
    fontSize: 11,
    lineHeight: 15,
    textAlign: "center"
  },
  segments: {
    flexDirection: "row",
    padding: 4,
    gap: 4,
    borderRadius: 18,
    borderWidth: 1,
    borderColor: palette.playPanel.divider,
    backgroundColor: palette.playPanel.surface
  },
  segment: {
    flex: 1,
    minHeight: 44,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 4,
    borderRadius: 14
  },
  segmentSelected: { backgroundColor: palette.playPanel.accent },
  segmentText: {
    fontSize: 14,
    fontWeight: "600",
    color: palette.glass.muted,
    textAlign: "center"
  },
  controlList: { gap: 8 },
  controlRow: { flexDirection: "row", alignItems: "center", gap: 12 },
  stepper: { width: 128, flexDirection: "row" },
  goldText: { color: palette.gold.ink },
  compactAction: { paddingHorizontal: 9 },
  compactActionText: { fontSize: 14 },
  goldAction: {
    borderColor: palette.gold.top,
    borderTopColor: palette.gold.rimLight,
    borderBottomColor: palette.gold.rimShade
  },
  primaryAction: {
    minHeight: 48,
    shadowColor: palette.gold.glow,
    shadowOpacity: 0.48,
    shadowRadius: 10,
    shadowOffset: { width: 0, height: 0 },
    elevation: 2
  },
  actionGradient: { ...StyleSheet.absoluteFillObject, borderRadius: 14 },
  chordSelected: {
    borderColor: palette.glass.accent,
    backgroundColor: palette.glass.activeCard,
    shadowColor: palette.gold.glow,
    shadowOpacity: 0.26,
    shadowRadius: 10,
    shadowOffset: { width: 0, height: 0 }
  },
  pages: {
    flexDirection: "row",
    justifyContent: "center",
    alignItems: "center",
    gap: 22
  },
  pageDots: { flexDirection: "row", gap: 9, alignItems: "center" },
  pageDot: {
    width: 7,
    height: 7,
    borderRadius: 4,
    backgroundColor: palette.finish.dot
  },
  pageDotActive: {
    width: 10,
    height: 10,
    borderRadius: 5,
    backgroundColor: palette.gold.top
  },
  sheetHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingHorizontal: 16,
    paddingVertical: 8,
    backgroundColor: palette.glass.control,
    borderBottomWidth: 1,
    borderColor: palette.glass.surfaceEdge
  },
  denseSheetHeader: { paddingVertical: 4, paddingHorizontal: 12, gap: 8 },
  denseSheetContent: { padding: 0, paddingBottom: 0 },
  notationScrim: { paddingTop: 2 },
  notationClose: {
    width: 40,
    minWidth: 40,
    height: 40,
    minHeight: 40,
    borderRadius: 20
  },
  notationTitle: { flex: 1, fontSize: 18, lineHeight: 22 },
  notationSubtitle: {
    flex: 1,
    fontSize: 10,
    marginHorizontal: 4,
    borderLeftWidth: 1,
    borderLeftColor: palette.notation.divider,
    paddingLeft: 10
  },
  notationGradient: { borderRadius: 6 },
  notationSelected: {
    borderColor: palette.notation.gold,
    borderTopColor: palette.notation.gold,
    borderBottomColor: palette.notation.gold
  },
  notationAction: {
    flex: 0,
    width: 48,
    height: 40,
    minWidth: 48,
    minHeight: 40,
    paddingHorizontal: 4,
    paddingVertical: 0,
    borderRadius: 7,
    backgroundColor: palette.notation.control,
    borderColor: palette.notation.edge,
    gap: 1
  },
  notationLabeledAction: {
    height: 40,
    minHeight: 40,
    paddingVertical: 2,
    gap: 0
  },
  notationIconAction: { width: 48 },
  notationIcon: { lineHeight: 18 },
  notationText: { fontSize: 10, lineHeight: 13 },
  notationCaption: { fontSize: 9, lineHeight: 10 },
  sheetSubtitle: {
    flex: 2,
    fontSize: 12,
    color: palette.glass.muted,
    marginHorizontal: 16
  },
  sheetTitle: {
    flex: 1,
    color: palette.glass.ink,
    fontSize: 21,
    fontWeight: "600"
  },
  shapeGradient: { ...StyleSheet.absoluteFillObject, borderRadius: 14 },
  glassText: { color: palette.glass.ink },
  fullSheet: { height: "100%" },
  floatingSheet: { flexShrink: 1 },
  compactPanel: {
    backgroundColor: palette.playPanel.background,
    borderColor: palette.playPanel.divider
  },
  compactPanelHeader: {
    backgroundColor: palette.playPanel.background,
    borderColor: palette.playPanel.divider
  },
  compactPanelContent: { padding: 12, paddingBottom: 12 },
  compactScroll: { flexGrow: 0, flexShrink: 1 },
  musicScroll: {
    flex: 1,
    borderWidth: 0,
    backgroundColor: palette.colors.transparent
  },
  glassAction: {
    backgroundColor: palette.glass.control,
    borderColor: palette.glass.edge,
    borderRadius: 14
  },
  positionLabel: { color: palette.glass.muted, fontSize: 12, marginBottom: 4 },
  rhythmRows: { gap: 8 },
  rhythmChoice: { minWidth: 0 },
  rhythmCardTitle: { paddingRight: 108 },
  rhythmControls: {
    position: "absolute",
    top: 16,
    right: 16,
    flexDirection: "row",
    gap: 8
  },
  beats: { flexDirection: "row", gap: 3 },
  beat: {
    flex: 1,
    minWidth: 0,
    alignItems: "center",
    paddingVertical: 6,
    gap: 4,
    borderRadius: 8,
    backgroundColor: palette.colors.transparent
  },
  beatPlayed: { backgroundColor: palette.colors.transparent },
  activeBeat: { borderLeftWidth: 3, borderLeftColor: palette.glass.play },
  barNavigation: { justifyContent: "space-between" },
  tabPreview: {
    gap: 6,
    padding: 8,
    borderRadius: 16,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: palette.playPanel.divider,
    backgroundColor: palette.paper.background
  },
  tabTransport: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    flexWrap: "wrap"
  },
  tabTempoWheel: { flexDirection: "row", marginLeft: "auto", width: 118 },
  beatCount: { fontSize: 11, color: palette.glass.muted },
  beatSymbol: {
    fontSize: 32,
    color: palette.finish.highlight,
    textShadowColor: palette.finish.glow,
    textShadowRadius: 10,
    textShadowOffset: { width: 0, height: 0 }
  },
  rhythmCard: {
    backgroundColor: palette.glass.card,
    borderWidth: 1,
    borderColor: palette.glass.cell,
    borderRadius: 16,
    padding: 16,
    gap: 12
  },
  rhythmCardSelected: {
    borderColor: palette.glass.accent,
    backgroundColor: palette.glass.activeCard
  },
  rhythmHeading: {
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    gap: 12
  },
  action: {
    minHeight: 44,
    minWidth: 44,
    paddingHorizontal: 12,
    paddingVertical: 10,
    justifyContent: "center",
    alignItems: "center",
    borderWidth: 1,
    borderColor: palette.glass.edge,
    backgroundColor: palette.paper.background,
    borderRadius: 14
  },
  actionText: {
    color: palette.chromatic.ink,
    fontSize: 16,
    lineHeight: 22,
    fontWeight: "600",
    textAlign: "center"
  },
  selected: {
    backgroundColor: palette.chromatic.selected,
    borderColor: palette.chromatic.brass
  },
  dim: { opacity: 0.5 },
  pressed: { opacity: 0.78 },
  scrim: {
    flex: 1,
    paddingBottom: 8,
    justifyContent: "flex-end",
    backgroundColor: palette.finish.scrim
  },
  backdrop: { ...StyleSheet.absoluteFillObject },
  sheet: {
    alignSelf: "center",
    maxHeight: "100%",
    borderRadius: 22,
    borderWidth: 1,
    borderColor: palette.glass.surfaceEdge,
    overflow: "hidden",
    backgroundColor: palette.paper.background,
    padding: 0
  },
  sheetContent: { gap: 12, padding: 16, paddingBottom: 24 },
  row: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8 },
  title: {
    flexBasis: 0,
    flexGrow: 1,
    flexShrink: 1,
    fontSize: 21,
    fontWeight: "600",
    color: palette.chromatic.ink
  },
  label: { flex: 1, fontSize: 16, lineHeight: 23, color: palette.glass.ink },

  description: { color: palette.glass.muted, fontSize: 15, lineHeight: 23 },
  divider: { height: 1, backgroundColor: palette.glass.edge },
  preview: { height: 78, backgroundColor: palette.colors.transparent },
  hiddenPreview: {
    position: "absolute",
    width: 1,
    height: 1,
    opacity: 0,
    pointerEvents: "none"
  },
  compactPreview: {
    width: 48,
    height: 48,
    backgroundColor: palette.colors.transparent
  },
  shapes: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 12,
    justifyContent: "center"
  },
  landscapeShape: { width: "23%" },
  shape: {
    width: "47%",
    maxWidth: 210,
    backgroundColor: palette.glass.diagram,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: palette.glass.surfaceEdge,
    padding: 10,
    alignItems: "center"
  }
});
