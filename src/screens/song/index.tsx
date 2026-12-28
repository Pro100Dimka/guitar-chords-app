import {
  barAt,
  barStart,
  scoreBars as measureCount
} from "../../components/score-grid";
import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState
} from "react";
import {
  Alert,
  AppState,
  Animated,
  FlatList,
  VirtualizedList,
  Modal,
  PixelRatio,
  Platform,
  ScrollView,
  type ScrollViewProps,
  type ViewToken,
  type TextProps,
  StyleSheet,
  useAnimatedValue,
  useWindowDimensions,
  Text,
  View
} from "react-native";
import {
  SafeAreaView,
  useSafeAreaInsets
} from "react-native-safe-area-context";
import {
  useFocusEffect,
  useIsFocused,
  useRoute,
  useNavigation,
  RouteProp
} from "@react-navigation/native";
import { useTranslation } from "react-i18next";
import MaterialCommunityIcons from "react-native-vector-icons/MaterialCommunityIcons";
import CreateChordSong from "../create-song-chords";
import SongRecorder from "./recorder";
import SongModal from "./header-modal";
import Header from "../../components/header";
import palette from "../../theme/palette";
import { NavigationProp, RootStackParamList } from "../../router";
import { fitsSongRow, ISong } from "../../@interfaces";
import { getAllItems } from "@/components/database/crud";
import {
  defaultSongPreferences,
  flushPreferences,
  usePreferences
} from "@/components/preferences";
import RequireMicAccess from "../tuner";
import MicrophoneStream from "../tuner/MicrophoneStream";
import {
  createSongEditorState,
  chordNotationPattern,
  chordLineParts,
  chordProSectionHeading,
  isSectionBoundary,
  firstSongChord,
  songReadingLines,
  songPlaybackChunks,
  timedSongContent,
  transposeSong
} from "./chords";
import { Action, ChordSheet, SongTools, SongPlayback } from "./tools";
import { tablatureTrack } from "../../components/tablature-tracks";
import { sourceSong } from "../../components/song-autofill/source-metadata";
import {
  lookupChordPage,
  matchedSongArrangement
} from "../../components/song-autofill/lyrics";
import { refreshSongArrangement } from "../../components/tablature-library";
import {
  TAB_TICKS_PER_BEAT,
  sameTablature,
  tabEventOffset,
  tablatureLength,
  isTablaturePreview
} from "../../components/tablature";
import { TablatureBar } from "../play/tablature-panel";
import { indexStaffRows, type StaffRow } from "../play/tablature-rows";
import type { PositionSource } from "../play/use-tablature";
import SongTabStrip from "./tab-strip";
import { createStore, useStore, type StoreApi } from "zustand";
import { useShallow } from "zustand/react/shallow";
import { useListJump } from "../../components/use-list-jump";
import {
  compactStackedChords,
  wrapSongLines
} from "../../components/wrap-song-lines";

type Highlight = { line: number; chord: number } | null;

const SongDetail: React.FC = () => {
  const route = useRoute<RouteProp<RootStackParamList, "Song">>();
  const navigation = useNavigation<NavigationProp>();
  const songId = Number(route?.params?.id);
  const { t } = useTranslation();
  const focused = useIsFocused();
  const insets = useSafeAreaInsets();
  const {
    width: screenWidth,
    height: screenHeight,
    fontScale
  } = useWindowDimensions();
  const readingStyle = [
    styles.scroll,
    { paddingLeft: insets.left + 20, paddingRight: insets.right + 20 }
  ];
  const [song, setSong] = useState<ISong>();
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [isEdit, setIsEdit] = useState(false);
  const editorExitAllowed = useRef(false);
  const deletedSong = useRef<number | null>(null);
  const [playing, setPlaying] = useState(false);
  const [accompaniment, setAccompaniment] = useState(false);
  const [playbackStart, setPlaybackStart] = useState<{
    index: number;
    request: number;
    tick?: number;
  }>({ index: 0, request: 0 });
  const [tabPlayback, setTabPlayback] = useState<PositionSource>();
  const [showScrollCursor, setShowScrollCursor] = useState(false);
  const scrollCursor = useRef({
    tick: 0,
    listeners: new Set<() => void>()
  }).current;
  const scrollPositionSource = useMemo<PositionSource>(
    () => ({
      getSnapshot: () => scrollCursor.tick,
      getPlaybackPosition: playing ? () => scrollCursor.tick : undefined,
      subscribe: (listener) => {
        scrollCursor.listeners.add(listener);
        return () => {
          scrollCursor.listeners.delete(listener);
        };
      }
    }),
    [playing, scrollCursor]
  );
  const [highlight] = useState(() => createStore<Highlight>(() => null));
  // Only the visible cursor needs progress. Animate its coordinates directly.
  const [playhead] = useState(() => createStore<number>(() => 0));
  const blockPositions = useRef(new Map<number, number>());
  const [tools, setTools] = useState<false | "reading" | "rhythm">(false);
  const [tuner, setTuner] = useState(false);
  const [chord, setChord] = useState("");
  // Live scroll offsets belong to metrics. Saving them must not rerender
  // the list or change the playback inputs at the end of every gesture.
  const [initialPosition] = useState(
    () => usePreferences.getState().songs[songId]?.position ?? 0
  );
  const preferences = usePreferences(
    useShallow((state) => ({
      ...(state.songs[songId] ?? defaultSongPreferences),
      position: initialPosition
    }))
  );
  const updateSong = usePreferences((state) => state.updateSong);
  const [verifiedTabPreview, setVerifiedTabPreview] = useState<{
    song: ISong;
    tab: NonNullable<typeof preferences.tablature>;
  }>();
  const tab = preferences.tablature;
  const stripTab = useMemo(() => {
    if (!tab) return undefined;
    if (tab.notes.length) return tab;
    const part = tab.tracks?.findIndex((track) => track.notes.length > 0) ?? -1;
    if (part >= 0)
      return { ...tablatureTrack(tab, part + 1), chords: tab.chords };
  }, [tab]);
  const savedTabPreview = useMemo(
    () =>
      preferences.tablature &&
      song &&
      ((verifiedTabPreview?.song === song &&
        verifiedTabPreview.tab === preferences.tablature) ||
        isTablaturePreview(song.content, preferences.tablature))
        ? preferences.tablature
        : null,
    [preferences.tablature, song, verifiedTabPreview]
  );
  const scoreWidth = screenWidth - insets.left - insets.right - 40;
  const hasTabNotes = !!stripTab;
  const score = hasTabNotes ? tab : savedTabPreview;
  const scoreLength = useMemo(
    () => (score ? tablatureLength(score) : 0),
    [score]
  );
  const scrollScoreEnd = hasTabNotes ? scoreLength : 0;

  const scoreBars = useMemo(
    () => (savedTabPreview ? measureCount(savedTabPreview, scoreLength) : 0),
    [savedTabPreview, scoreLength]
  );
  const savedTabRows = useMemo(
    () =>
      savedTabPreview
        ? indexStaffRows(
            savedTabPreview,
            screenWidth - insets.left - insets.right - 24,
            undefined,
            scoreLength
          )
        : null,
    [savedTabPreview, screenWidth, insets.left, insets.right, scoreLength]
  );
  const scroll = useRef<ScrollView>(null);
  const list = useRef<FlatList>(null);
  const scoreList = useRef<VirtualizedList<StaffRow>>(null);
  const followBlockedUntil = useRef(0);
  const [followDeadline, setFollowDeadline] = useState(0);
  const pauseFollowingUntil = useCallback((deadline: number) => {
    followBlockedUntil.current = deadline;
    setFollowDeadline(deadline);
  }, []);
  const autoscrollInterruptedByDrag = useRef(false);
  const recordingOwnsScroll = useRef(false);
  const getReadingList = useCallback(
    () => scoreList.current ?? list.current,
    []
  );
  const getReadingRowCount = useCallback(() => {
    const listProps = scoreList.current?.props;
    return listProps
      ? (listProps.getItemCount?.(listProps.data) ?? 0)
      : (list.current?.props.data?.length ?? 0);
  }, []);
  const {
    scroll: jumpToRow,
    cancel: cancelRowJump,
    onScrollToIndexFailed
  } = useListJump(getReadingList, getReadingRowCount);
  const scrollTo = useCallback((position: number) => {
    const virtualList = scoreList.current ?? list.current;
    if (virtualList)
      virtualList.scrollToOffset({ offset: position, animated: false });
    else scroll.current?.scrollTo({ y: position, animated: false });
  }, []);
  const metrics = useRef({
    position: 0,
    content: 0,
    viewport: 0,
    restored: false,
    target: preferences.position,
    endVisible: false
  });
  const hasSong = !loading && song?.id === songId;
  const stopAccompaniment = useCallback(() => setAccompaniment(false), []);
  useEffect(() => {
    if (!focused) setPlaying(false);
    if (!focused || tuner || tools || chord || isEdit || loading)
      setAccompaniment(false);
  }, [focused, tuner, tools, chord, isEdit, loading]);
  const change = useCallback(
    (patch: Partial<typeof preferences>) => {
      if (hasSong && deletedSong.current !== songId) updateSong(songId, patch);
    },
    [hasSong, songId, updateSong]
  );
  const savePosition = useCallback(() => {
    if (
      metrics.current.restored &&
      deletedSong.current !== songId &&
      usePreferences.getState().songs[songId]
    )
      updateSong(songId, { position: metrics.current.position });
  }, [songId, updateSong]);
  const openTabs = useCallback(() => {
    setTools(false);
    savePosition();
    navigation.popTo("Tabs", {
      screen: "play",
      params: { tablatureSongId: songId, tablatureRequest: Date.now() }
    });
  }, [navigation, savePosition, songId]);
  const finishRestoration = useCallback(() => {
    const bounds = metrics.current;
    const end = Math.max(0, bounds.content - bounds.viewport);
    if (
      !bounds.restored &&
      bounds.content > 0 &&
      bounds.viewport > 0 &&
      bounds.endVisible &&
      bounds.position >= end - 1
    ) {
      bounds.target = Math.min(bounds.target, end);
      bounds.restored = true;
    }
  }, []);
  useFocusEffect(
    useCallback(() => {
      if (isEdit) return;
      setLoadError("");
      if (!Number.isSafeInteger(songId) || songId <= 0) {
        setSong(undefined);
        setLoading(false);
        return;
      }
      let active = true;
      const controller = new AbortController();
      metrics.current.restored = false;
      metrics.current.endVisible = false;
      metrics.current.target =
        usePreferences.getState().songs[songId]?.position ?? 0;
      setLoading(true);
      getAllItems<ISong>({
        tableName: "songs",
        filters: "songs.id = ?",
        parameters: [songId],
        fields:
          "songs.id, fk_band.name as band_name, fk_band.id as band_id, title, content, youtube_music, youtobe_lesson",
        joins: ["LEFT JOIN bands fk_band ON songs.band_id = fk_band.id"],
        limit: 1
      })
        .then(async ([found]) => {
          if (active && deletedSong.current !== songId) {
            if (!found) {
              setSong(undefined);
              return;
            }
            const saved = usePreferences.getState().songs[songId];
            const savedTab = saved?.tablature;
            const matchesSavedTab = (parsed: ReturnType<typeof sourceSong>) =>
              !!savedTab &&
              !!parsed.tablature &&
              sameTablature(
                savedTab,
                // Older imports did not retain the provider text.
                savedTab.sourceText === undefined
                  ? { ...parsed.tablature, sourceText: undefined }
                  : parsed.tablature
              );
            if (
              saved?.tablature &&
              isTablaturePreview(found.content ?? "", saved.tablature)
            ) {
              setVerifiedTabPreview({
                song: found,
                tab: saved.tablature
              });
              setSong(found);
              updateSong(songId, { opened: Date.now() });
              setLoading(false);
              return;
            }
            const arrangement = matchedSongArrangement(
              found.title,
              found.band_name ?? ""
            );
            const imported = sourceSong(
              found.content ?? "",
              saved?.tempo,
              true,
              arrangement
            );
            setSong({ ...found, content: imported.content });
            updateSong(songId, {
              opened: Date.now(),
              ...((!saved?.tablature ||
                (!saved.tablature.chords?.length &&
                  imported.tablature?.chords?.length &&
                  matchesSavedTab(
                    sourceSong(found.content ?? "", saved.tempo, false)
                  ))) &&
              imported.tablature
                ? { tablature: imported.tablature }
                : {})
            });
            setLoading(false);
            const provider = (
              [
                "Cifra Club",
                "E-Chords",
                "Cifras",
                "GuitareTab",
                "Akkords.pro"
              ] as const
            ).find((name) => name === saved?.contentSource?.name);
            if (
              !saved?.tablature ||
              saved.tablature.arrangementSource ||
              (!saved.tablature.sourceText &&
                (!provider || !saved.contentSource))
            )
              return;
            try {
              const options =
                Platform.OS === "android" &&
                !saved.tablature.sourceText &&
                provider &&
                saved.contentSource
                  ? await lookupChordPage(
                      found.title,
                      found.band_name ?? "",
                      provider,
                      controller.signal,
                      saved.contentSource.url
                    )
                  : [];
              const option = options.find(
                (option) => option.url === saved.contentSource?.url
              );
              const rawText = saved.tablature.sourceText ?? option?.content;
              if (!rawText || !active || deletedSong.current === songId) return;
              const legacy = sourceSong(rawText, saved.tempo, false);
              const baseline = sourceSong(rawText, saved.tempo);
              const replacement = sourceSong(
                rawText,
                saved.tempo,
                true,
                arrangement
              );
              // Spaces locate chord changes above the lyrics.
              const canonical = (text: string) =>
                createSongEditorState(text.replace(/\r\n?/g, "\n")).text;
              const current = usePreferences.getState().songs[songId];
              if (
                !replacement.tablature?.chords?.length ||
                !fitsSongRow({ ...found, content: replacement.content }) ||
                current?.tablature !== saved.tablature ||
                sameTablature(replacement.tablature, saved.tablature) ||
                ![legacy, baseline, replacement].some(matchesSavedTab) ||
                ![
                  canonical(legacy.content),
                  canonical(baseline.content),
                  canonical(replacement.content)
                ].includes(canonical(found.content ?? ""))
              )
                return;
              await refreshSongArrangement(
                songId,
                found.content,
                saved.tablature,
                replacement.content,
                replacement.tablature
              );
              if (!active || deletedSong.current === songId) return;
              if (
                usePreferences.getState().songs[songId]?.tablature ===
                replacement.tablature
              )
                setAccompaniment(false);
              setSong({ ...found, content: replacement.content });
            } catch (error) {
              if (!controller.signal.aborted)
                console.warn("Song arrangement refresh failed", error);
            }
          }
        })
        .catch((error) => {
          console.error("Error loading song:", error);
          if (active) {
            setSong(undefined);
            setLoadError("SongLoadError");
          }
        })
        .finally(() => {
          if (active) setLoading(false);
        });
      return () => {
        active = false;
        controller.abort();
        setPlaying(false);
        savePosition();
        flushPreferences();
      };
      // Retry restarts the focus-scoped request and cancels its previous owner.
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [songId, isEdit, savePosition, updateSong, loadAttempt])
  );
  useEffect(() => {
    metrics.current = {
      position: 0,
      content: 0,
      viewport: 0,
      restored: false,
      target: usePreferences.getState().songs[songId]?.position ?? 0,
      endVisible: false
    };
  }, [songId, isEdit]);
  useEffect(() => {
    if (!focused) return;
    const owner = `song:${route.key}`;
    const updateAwake = (active: boolean) =>
      MicrophoneStream.setKeepAwake(active, owner);
    updateAwake(AppState.currentState === "active");
    const subscription = AppState.addEventListener("change", (state) => {
      updateAwake(state === "active");
      if (state !== "active") {
        setAccompaniment(false);
        setPlaying(false);
        setTools(false);
        setChord("");
        savePosition();
        flushPreferences();
      }
    });
    return () => {
      subscription.remove();
      updateAwake(false);
    };
  }, [focused, route.key, savePosition]);
  useEffect(() => {
    if (!playing || !focused || tuner || tools || chord || isEdit || loading)
      return;
    let frame: number;
    let wake: ReturnType<typeof setTimeout> | undefined;
    let previous = 0;
    let position: number | undefined;
    let sentOffset: number | undefined;
    const pixel = 1 / PixelRatio.get();
    const tick = (time: number) => {
      // A drag can start before React commits the stopped playback state.
      if (
        autoscrollInterruptedByDrag.current ||
        AppState.currentState === "background" ||
        AppState.currentState === "inactive"
      )
        return;
      const bounds = metrics.current;
      if (!bounds.restored) {
        previous = 0;
        frame = requestAnimationFrame(tick);
        return;
      }
      const end = Math.max(0, bounds.content - bounds.viewport);
      const elapsed = previous ? Math.min(time - previous, 100) / 1000 : 0;
      position = Math.min(
        end,
        (position ?? bounds.position) + elapsed * preferences.speed
      );
      previous = time;
      if (
        sentOffset === undefined ||
        Math.abs(position - sentOffset) >= pixel ||
        (position === end && position !== sentOffset)
      ) {
        sentOffset = position;
        bounds.position = position;
        scrollTo(position);
      }
      const silentTabs = showScrollCursor && scrollScoreEnd > 0;
      const lastTick = Math.max(0, scrollScoreEnd - 1 / 960);
      if (silentTabs) {
        const scorePosition =
          end > 0
            ? (position / end) * scrollScoreEnd
            : scrollCursor.tick +
              (elapsed * preferences.tempo * TAB_TICKS_PER_BEAT) / 60;
        const next = Math.min(lastTick, scorePosition);
        if (next !== scrollCursor.tick) {
          scrollCursor.tick = next;
          scrollCursor.listeners.forEach((listener) => listener());
        }
      }
      if (
        position >= end &&
        (end > 0 || !silentTabs || scrollCursor.tick >= lastTick)
      ) {
        setPlaying(false);
        savePosition();
        return;
      }
      // Slow lyrics can spend several frames on the same physical pixel.
      // Keep the score cursor frame-driven and stay below the 100 ms stall cap.
      if (!silentTabs && preferences.speed > 0) {
        const distance = Math.min(
          end - position,
          pixel - Math.abs(position - sentOffset)
        );
        const wait = (1000 * distance) / preferences.speed - 16;
        if (wait >= 32) {
          wake = setTimeout(
            () => {
              frame = requestAnimationFrame(tick);
            },
            Math.min(64, wait)
          );
          return;
        }
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => {
      clearTimeout(wake);
      cancelAnimationFrame(frame);
      savePosition();
    };
  }, [
    playing,
    focused,
    tuner,
    tools,
    chord,
    isEdit,
    loading,
    preferences.speed,
    preferences.tempo,
    showScrollCursor,
    scrollScoreEnd,
    scrollCursor,
    savePosition,
    scrollTo
  ]);
  const restorePosition = () => {
    const bounds = metrics.current;
    if (!bounds.restored && bounds.content > 0 && bounds.viewport > 0) {
      bounds.position = Math.min(
        bounds.target,
        Math.max(0, bounds.content - bounds.viewport)
      );
      bounds.restored =
        (!savedTabRows && !content.virtualized) || bounds.target === 0;
      scrollTo(bounds.position);
      finishRestoration();
    }
  };
  const startScrolling = () => {
    autoscrollInterruptedByDrag.current = false;
    pauseFollowingUntil(0);
    const bounds = metrics.current;
    const end = Math.max(0, bounds.content - bounds.viewport);
    if (bounds.restored && end > 0 && bounds.position >= end - 1) {
      bounds.position = 0;
      scrollTo(0);
    }
    setPlaying(true);
  };
  const startSilentScrolling = () => {
    recordingOwnsScroll.current = false;
    startScrolling();
    const bounds = metrics.current;
    const end = Math.max(0, bounds.content - bounds.viewport);
    const lastTick = Math.max(0, scrollScoreEnd - 1 / 960);
    const resumeTick = showScrollCursor
      ? scrollCursor.tick
      : (playbackStart.tick ?? 0);
    const tick =
      end > 0
        ? Math.min(lastTick, (bounds.position / end) * scrollScoreEnd)
        : resumeTick >= lastTick
          ? 0
          : resumeTick;
    if (tick !== scrollCursor.tick) {
      scrollCursor.tick = tick;
      scrollCursor.listeners.forEach((listener) => listener());
    }
    setAccompaniment(false);
    setShowScrollCursor(true);
  };
  const openTools = () => {
    setPlaying(false);
    setTools("reading");
  };
  const recordingChanged = useCallback((recording: boolean) => {
    if (recording || !recordingOwnsScroll.current) return;
    recordingOwnsScroll.current = false;
    setPlaying(false);
  }, []);
  const textScore =
    preferences.accompaniment === "pattern" || !hasTabNotes ? undefined : tab;
  const textScoreEnd = textScore ? scrollScoreEnd : 0;
  const { strum, rhythmSections } = preferences;
  const songText = song?.content ?? "";
  // A verified tab export is rendered as staff rows, never as lyrics.
  const readingText = savedTabPreview ? "" : songText;
  const timedText = useMemo(
    () => (readingText ? timedSongContent(readingText, textScore) : ""),
    [readingText, textScore]
  );
  const semitones = preferences.transpose - preferences.capo;
  const display = useMemo(() => {
    if (!timedText) return null;
    const editor = createSongEditorState(transposeSong(timedText, semitones));
    return { ...editor, ...songReadingLines(editor.text) };
  }, [timedText, semitones]);
  const playbackLines = useMemo(() => display?.playbackLines ?? [], [display]);
  const playbackRanges = useMemo(
    () => indexRanges(playbackLines),
    [playbackLines]
  );
  const playbackPosition = useCallback(
    (position: number, lineProgress?: number) => {
      const chord = Math.floor(position);
      const line = playbackLines[chord];
      if (line === undefined) {
        highlight.setState(null);
        return;
      }
      const { first, end } = playbackRanges.get(line)!;
      const progress =
        lineProgress ??
        Math.max(0, Math.min(1, (position - first) / (end - first)));
      playhead.setState(progress, true);
      const current = highlight.getState();
      if (current?.line !== line || current.chord !== chord)
        highlight.setState({ line, chord }, true);
    },
    [playbackLines, playbackRanges, playhead, highlight]
  );
  const startAccompaniment = useCallback(
    (index = 0, tick?: number) => {
      if (
        !textScore &&
        !strum &&
        !Object.values(rhythmSections).some((section) => section.strum)
      ) {
        setTools("rhythm");
        return;
      }
      if (
        textScore &&
        (tick !== undefined
          ? tick < 0 || tick >= textScoreEnd
          : textScore.chords?.length
            ? index >= textScore.chords.length
            : barStart(textScore, index) >= textScoreEnd)
      ) {
        Alert.alert(t("SongLineWithoutTabs"));
        return;
      }
      setPlaying(false);
      setShowScrollCursor(false);
      pauseFollowingUntil(0);
      playbackPosition(index);
      setPlaybackStart((previous) => ({
        index,
        tick,
        request: previous.request + 1
      }));
      setAccompaniment(true);
    },
    [
      textScore,
      textScoreEnd,
      strum,
      rhythmSections,
      playbackPosition,
      pauseFollowingUntil,
      t
    ]
  );
  useEffect(() => {
    if (accompaniment) return;
    if (preferences.playOnLineSelect === false)
      playbackPosition(playbackStart.index);
    else highlight.setState(null);
  }, [
    accompaniment,
    preferences.playOnLineSelect,
    playbackStart.index,
    highlight,
    playbackPosition
  ]);
  const selectPlaybackLine = useCallback(
    (index: number, tick?: number) => {
      setPlaying(false);
      setShowScrollCursor(false);
      pauseFollowingUntil(0);
      if (preferences.playOnLineSelect !== false) {
        startAccompaniment(index, tick);
        return;
      }
      setAccompaniment(false);
      setPlaybackStart((previous) => ({ ...previous, index, tick }));
    },
    [preferences.playOnLineSelect, startAccompaniment, pauseFollowingUntil]
  );
  const seekScore = useCallback(
    (tick: number) => {
      const cues = savedTabPreview?.chords;
      const index = cues?.length
        ? Math.max(0, tabEventOffset(cues, tick + 1 / 960) - 1)
        : savedTabPreview
          ? barAt(savedTabPreview, tick)
          : 0;
      selectPlaybackLine(index, tick);
    },
    [savedTabPreview, selectPlaybackLine]
  );
  const introLabel = t("LocalChordsIntro");
  // Keep the scroll container stable across rotation and font changes.
  const initialRows = useRef(
    Math.max(
      4,
      Math.ceil(screenHeight / (preferences.fontSize * fontScale * 1.65))
    )
  ).current;
  const content = useMemo(() => {
    const blocks: SongRow[][] = [];
    const blockForLine = new Map<number, number>();
    if (!display) return { blocks, virtualized: false, blockForLine };
    let offset = 0;
    let groupIndex = 0;
    let inIntro = false;
    let blank: SongRow | undefined;
    const rows: SongRow[] = [];
    const introNames = new Set([
      "intro",
      "вступление",
      "вступ",
      "інтро",
      "интро",
      introLabel.trim().toLowerCase()
    ]);
    display.lines.forEach((line, index) => {
      while (
        groupIndex < display.groups.length &&
        offset > display.groups[groupIndex].end
      )
        groupIndex++;
      const group = display.groups[groupIndex];
      const pair = group && offset >= group.start ? groupIndex : -1;
      const onlyChords = group?.end !== offset && display.chordRows.has(index);
      offset += line.length + 1;
      const heading = chordProSectionHeading(line);
      if (heading === null) return;
      if (!line.trim()) {
        if (rows.length && !blank)
          blank = { line: "", index, onlyChords: false, pair: -1 };
        return;
      }
      const section = heading !== undefined || isSectionBoundary(line);
      const title = (heading ?? line)
        .trim()
        .replace(/^\[|\]$/g, "")
        .trim();
      const intro =
        section && introNames.has(title.replace(/\s+\d+$/, "").toLowerCase());
      if (intro && inIntro) return;
      if (section) inIntro = intro;
      if (blank && !section) rows.push(blank);
      blank = undefined;
      rows.push({
        line,
        index,
        onlyChords,
        pair,
        heading: intro ? title.replace(/\s+\d+$/, "") : heading
      });
    });
    const large = rows.length > 200 || display.text.length > 20000;
    for (let index = 0; index < rows.length; ) {
      const row = rows[index];
      blockForLine.set(row.index, blocks.length);
      if (!row.onlyChords) {
        blocks.push([row]);
        index++;
        continue;
      }
      let end = index + 1;
      while (
        end < rows.length &&
        rows[end].onlyChords &&
        rows[end].index === rows[end - 1].index + 1 &&
        (row.pair >= 0
          ? rows[end].pair === row.pair
          : rows[end].pair < 0 && (!large || end - index < 8))
      )
        end++;
      if (
        rows[end]?.line.trim() &&
        !rows[end].onlyChords &&
        rows[end].index === rows[end - 1].index + 1 &&
        !rows[end].heading &&
        !isSectionBoundary(rows[end].line)
      )
        end++;
      for (let i = index + 1; i < end; i++)
        blockForLine.set(rows[i].index, blocks.length);
      blocks.push(rows.slice(index, end));
      index = end;
    }
    return {
      blocks,
      virtualized: large || blocks.length > initialRows * 3,
      initialBatch: large || display.chordRows.size ? 4 : initialRows,
      blockForLine
    };
  }, [display, introLabel, initialRows]);
  const columns = Math.floor(
    (screenWidth - insets.left - insets.right - 40) /
      (preferences.fontSize * fontScale * 0.62)
  );
  const showChord = useCallback((value: string) => {
    setPlaying(false);
    setChord(value);
  }, []);
  const measureBlock = useCallback((index: number, y: number) => {
    blockPositions.current.set(index, y);
  }, []);
  const selectHint = t(
    preferences.playOnLineSelect === false
      ? "SongSelectPlaybackLine"
      : "SongPlayFromLine"
  );
  const fingeringLabel = t("Fingering");
  const renderBlock = (block: SongRow[]) => {
    const row = block[0];
    // Only playback targets need measured offsets and highlight subscriptions.
    if (
      !row.onlyChords &&
      row.heading === undefined &&
      !row.line.includes("[") &&
      !playbackRanges.has(row.index)
    )
      return (
        <PlainLyric
          key={row.index}
          line={row.line}
          fontSize={preferences.fontSize}
        />
      );
    return (
      <SongReadingBlock
        key={block[0].index}
        block={block}
        columns={columns}
        fontSize={preferences.fontSize}
        selectHint={selectHint}
        fingeringLabel={fingeringLabel}
        ranges={playbackRanges}
        playbackLines={playbackLines}
        highlight={highlight}
        playhead={playhead}
        onSelect={selectPlaybackLine}
        onChord={showChord}
        onLayout={content.virtualized ? undefined : measureBlock}
      />
    );
  };
  const scorePlayback = savedTabRows ? tabPlayback : undefined;
  const waitingToFollow = accompaniment && followDeadline !== 0;
  useEffect(() => {
    if (!focused || !waitingToFollow || !Number.isFinite(followDeadline))
      return;
    const timeout = setTimeout(
      () => {
        if (followBlockedUntil.current === followDeadline)
          pauseFollowingUntil(0);
      },
      Math.max(0, followDeadline - Date.now())
    );
    return () => clearTimeout(timeout);
  }, [focused, waitingToFollow, followDeadline, pauseFollowingUntil]);
  useEffect(() => {
    if (!focused || waitingToFollow) return;
    // The row cursors subscribe independently. Scrolling needs only the
    // destination index, without rerendering the whole list on each jump.
    let previous: number | undefined;
    const follow = (index: number | undefined) => {
      if (index === previous || Date.now() < followBlockedUntil.current) return;
      previous = index;
      if (index === undefined || index < 0) return cancelRowJump();
      if (savedTabRows || list.current)
        return jumpToRow({ index, viewPosition: 0.3, animated: true });
      const y = blockPositions.current.get(content.blocks[index][0].index);
      if (y !== undefined)
        scroll.current?.scrollTo({
          y: Math.max(0, y - metrics.current.viewport * 0.3),
          animated: true
        });
    };
    let unsubscribe: () => void;
    if (savedTabRows) {
      if (!scorePlayback) return;
      const followScore = () =>
        follow(savedTabRows.atTick(scorePlayback.getSnapshot()));
      unsubscribe = scorePlayback.subscribe(followScore);
      followScore();
    } else {
      const followLine = (current: Highlight) =>
        follow(current ? content.blockForLine.get(current.line) : undefined);
      unsubscribe = highlight.subscribe(followLine);
      followLine(highlight.getState());
    }
    return () => {
      unsubscribe();
      cancelRowJump();
    };
  }, [
    focused,
    highlight,
    content,
    savedTabRows,
    scorePlayback,
    waitingToFollow,
    jumpToRow,
    cancelRowJump
  ]);
  const lastBlock = useRef(0);
  lastBlock.current = (savedTabRows?.count ?? content.blocks.length) - 1;
  const viewableItemsChanged = useRef(
    ({ viewableItems }: { viewableItems: ViewToken[] }) => {
      metrics.current.endVisible = viewableItems.some(
        (item) => item.isViewable && item.index === lastBlock.current
      );
      finishRestoration();
    }
  ).current;
  const updateScrollPosition: NonNullable<ScrollViewProps["onScroll"]> = ({
    nativeEvent
  }) => {
    metrics.current.position = Math.max(0, nativeEvent.contentOffset.y);
    if (Math.abs(metrics.current.position - metrics.current.target) < 1)
      metrics.current.restored = true;
    finishRestoration();
  };
  const scrollEvents: Pick<
    ScrollViewProps,
    | "onLayout"
    | "onContentSizeChange"
    | "scrollEventThrottle"
    | "onScroll"
    | "onScrollBeginDrag"
    | "onScrollEndDrag"
    | "onMomentumScrollBegin"
    | "onMomentumScrollEnd"
  > = {
    onLayout: ({ nativeEvent }) => {
      metrics.current.viewport = nativeEvent.layout.height;
      restorePosition();
    },
    onContentSizeChange: (_, height) => {
      metrics.current.content = height;
      restorePosition();
    },
    scrollEventThrottle: 32,
    onScroll: updateScrollPosition,
    onScrollBeginDrag: () => {
      autoscrollInterruptedByDrag.current = true;
      if (accompaniment) pauseFollowingUntil(Infinity);
      cancelRowJump();
      metrics.current.restored = true;
      setPlaying(false);
    },
    onScrollEndDrag: (event) => {
      if (accompaniment) pauseFollowingUntil(Date.now() + 750);
      updateScrollPosition(event);
      savePosition();
    },
    onMomentumScrollBegin: () => {
      if (accompaniment && Date.now() < followBlockedUntil.current)
        pauseFollowingUntil(Infinity);
    },
    onMomentumScrollEnd: (event) => {
      if (accompaniment && followBlockedUntil.current !== 0)
        pauseFollowingUntil(Date.now());
      updateScrollPosition(event);
      savePosition();
    }
  };
  const hasReadingMetadata =
    preferences.transpose !== 0 ||
    preferences.capo !== 0 ||
    !!preferences.sourceTuning;
  const metadata = hasReadingMetadata ? (
    <>
      {(preferences.transpose !== 0 || preferences.capo !== 0) && (
        <Text style={styles.metadata}>
          {t("Transpose")}: {preferences.transpose > 0 ? "+" : ""}
          {preferences.transpose} · {t("Capo")}: {preferences.capo}
        </Text>
      )}
      {!!preferences.sourceTuning && (
        <Text style={styles.metadata}>
          {t("Tuning")}: {preferences.sourceTuning}
        </Text>
      )}
    </>
  ) : null;
  const firstChord = useMemo(
    () => (readingText ? firstSongChord(readingText) : undefined),
    [readingText]
  );
  const previewChord = chord || firstChord;
  // Playhead updates change the highlighted text, not the audio inputs.
  const player = useMemo(
    () =>
      accompaniment && (
        <SongPlayback
          key={playbackStart.request}
          content={songText}
          scoreOnly={!!savedTabPreview}
          value={preferences}
          startIndex={playbackStart.index}
          startTick={playbackStart.tick}
          onPosition={playbackPosition}
          onStopped={stopAccompaniment}
          onTabPlayback={setTabPlayback}
        />
      ),
    [
      accompaniment,
      playbackStart,
      songText,
      savedTabPreview,
      preferences,
      playbackPosition,
      stopAccompaniment
    ]
  );
  const { shapes, capo } = preferences;
  const chordSheet = useMemo(
    () =>
      !!previewChord && (
        <ChordSheet
          chord={previewChord}
          visible={!!chord}
          value={shapes[previewChord]}
          capo={capo}
          onChange={(index) =>
            change({ shapes: { ...shapes, [previewChord]: index } })
          }
          onClose={() => setChord("")}
        />
      ),
    [previewChord, chord, shapes, capo, change]
  );
  return (
    <View style={styles.background}>
      <Header glass title={song?.title ?? t("SongTitle")} showBack>
        <Action
          glass
          label={preferences.favorite ? "★" : "☆"}
          accessibilityLabel={t(
            preferences.favorite ? "FavoritesRemove" : "FavoritesAdd"
          )}
          selected={preferences.favorite}
          disabled={!hasSong}
          onPress={() => change({ favorite: !preferences.favorite })}
        />
        <Action
          glass
          compact
          label={t("tuner")}
          icon={
            screenWidth - insets.left - insets.right < 360 || fontScale > 1.3
              ? "waveform"
              : undefined
          }
          onPress={() => {
            setPlaying(false);
            savePosition();
            setTuner(true);
          }}
        />
        <SongModal
          disabled={!hasSong}
          setIsEdit={(edit) => {
            if (edit && !hasSong) return;
            editorExitAllowed.current = false;
            setPlaying(false);
            setIsEdit(edit);
          }}
          songId={songId}
          onDeleted={() => {
            deletedSong.current = songId;
            editorExitAllowed.current = true;
            navigation.popTo("Tabs", { screen: "library" });
          }}
        />
      </Header>
      {loading || !song ? (
        <View style={styles.center}>
          <Text style={styles.status}>
            {t(loading ? "LoadingSong" : loadError || "SongNotFound")}
          </Text>
          {!loading && !!loadError && (
            <Action
              glass
              label={t("Retry")}
              onPress={() => setLoadAttempt((value) => value + 1)}
            />
          )}
        </View>
      ) : isEdit ? (
        <>
          <CreateChordSong
            song={song}
            setIsEdit={setIsEdit}
            exitAllowed={editorExitAllowed}
          />
          <SongRecorder
            songId={songId}
            browseOnly
            open={route.params?.recordings}
            onOpened={() => navigation.setParams({ recordings: false })}
            active={focused && !tuner}
            onStart={() => setPlaying(false)}
          />
        </>
      ) : (
        <>
          {savedTabPreview && savedTabRows ? (
            <VirtualizedList<StaffRow>
              ref={scoreList}
              {...scrollEvents}
              contentContainerStyle={readingStyle}
              data={savedTabRows}
              getItemCount={(rows) => rows.count}
              getItem={(rows, index) => rows.get(index)}
              onViewableItemsChanged={viewableItemsChanged}
              onScrollToIndexFailed={onScrollToIndexFailed}
              keyExtractor={(row) => `${row.bar}:${row.start}`}
              initialNumToRender={4}
              maxToRenderPerBatch={4}
              windowSize={5}
              ListHeaderComponent={metadata}
              renderItem={({ item }) => (
                <TablatureBar
                  tab={savedTabPreview}
                  scoreBars={scoreBars}
                  initialWidth={scoreWidth}
                  bar={item.bar}
                  barCount={measureCount(savedTabPreview, item.end) - item.bar}
                  fromTick={item.start}
                  toTick={item.end}
                  readOnly
                  notation
                  tick={playbackStart.tick ?? -1}
                  positionSource={
                    tabPlayback ??
                    (showScrollCursor ? scrollPositionSource : undefined)
                  }
                  smoothPlayback={!!tabPlayback || showScrollCursor}
                  onSeek={seekScore}
                />
              )}
            />
          ) : content.virtualized ? (
            <FlatList
              ref={list}
              {...scrollEvents}
              data={content.blocks}
              onScrollToIndexFailed={onScrollToIndexFailed}
              onViewableItemsChanged={viewableItemsChanged}
              keyExtractor={(block) => String(block[0].index)}
              renderItem={({ item }) => renderBlock(item)}
              initialNumToRender={content.initialBatch}
              maxToRenderPerBatch={4}
              windowSize={3}
              contentContainerStyle={[readingStyle, styles.virtualScroll]}
              ListHeaderComponent={metadata}
            />
          ) : (
            <ScrollView
              ref={scroll}
              {...scrollEvents}
              contentContainerStyle={readingStyle}
            >
              <View style={styles.paper}>
                {metadata}
                {content.blocks.map(renderBlock)}
              </View>
            </ScrollView>
          )}
          {!savedTabPreview && stripTab && (
            <SongTabStrip
              tab={stripTab}
              onOpenTabs={openTabs}
              width={screenWidth - insets.left - insets.right - 24}
              paddingLeft={insets.left + 12}
              paddingRight={insets.right + 12}
              selectedIndex={playbackStart.index}
              positionSource={
                tabPlayback ??
                (showScrollCursor ? scrollPositionSource : undefined)
              }
            />
          )}
          <View
            style={[
              styles.toolbar,
              {
                paddingBottom: Math.max(insets.bottom, 12),
                paddingLeft: insets.left + 12,
                paddingRight: insets.right + 12
              }
            ]}
          >
            <Action
              glass
              compact
              label={t("SongAccompaniment")}
              icon={
                <SongTransportIcon active={accompaniment} marker="music-note" />
              }
              accessibilityLabel={t(
                accompaniment ? "StopSongAccompaniment" : "SongAccompaniment"
              )}
              selected={accompaniment}
              onPress={() => {
                if (accompaniment) {
                  setAccompaniment(false);
                  return;
                }
                startAccompaniment(playbackStart.index, playbackStart.tick);
              }}
            />
            <Action
              glass
              compact
              label={t("ScrollLyrics")}
              icon={
                <SongTransportIcon
                  active={playing}
                  marker="chevron-double-down"
                />
              }
              accessibilityLabel={playing ? t("Pause") : t("AutoScroll")}
              selected={playing}
              onPress={() => {
                if (playing) {
                  savePosition();
                  setPlaying(false);
                } else startSilentScrolling();
              }}
            />
            <SongRecorder
              songId={songId}
              open={route.params?.recordings}
              onOpened={() => navigation.setParams({ recordings: false })}
              active={focused && !tuner && !isEdit}
              controlsEnabled={focused && !tuner && !tools && !chord && !isEdit}
              onStart={() => {
                if (playing) return;
                recordingOwnsScroll.current = true;
                startScrolling();
              }}
              onRecordingChange={recordingChanged}
            />
            <Action
              glass
              compact
              label="⚙"
              icon="cog"
              accessibilityLabel={t("SongTools")}
              onPress={openTools}
            />
          </View>
          {player}
          {tools && (
            <SongTools
              initialTab={tools}
              content={song.content}
              value={preferences}
              onChange={change}
              onClose={() => setTools(false)}
              onOpenTabs={openTabs}
            />
          )}
          {chordSheet}
        </>
      )}
      {tuner && (
        <Modal animationType="slide" onRequestClose={() => setTuner(false)}>
          <SafeAreaView style={styles.tuner}>
            <View style={styles.returnBar}>
              <Action
                label={t("ReturnToSong")}
                onPress={() => setTuner(false)}
              />
            </View>
            <RequireMicAccess />
          </SafeAreaView>
        </Modal>
      )}
    </View>
  );
};
type SongRow = {
  line: string;
  index: number;
  onlyChords: boolean;
  pair: number;
  heading?: string;
};

function indexRanges(values: number[]) {
  const ranges = new Map<number, { first: number; end: number }>();
  values.forEach((value, i) => {
    const previous = ranges.get(value);
    if (previous) previous.end = i + 1;
    else ranges.set(value, { first: i, end: i + 1 });
  });
  return ranges;
}

const PlainLyric = React.memo(function PlainLyric({
  line,
  fontSize
}: {
  line: string;
  fontSize: number;
}) {
  return (
    <Text
      testID="song-lyric-row"
      style={[styles.content, { fontSize, lineHeight: fontSize * 1.65 }]}
    >
      {line || " "}
    </Text>
  );
});

const SongReadingBlock = React.memo(function SongReadingBlock({
  block,
  columns,
  fontSize,
  selectHint,
  fingeringLabel,
  ranges,
  playbackLines,
  highlight,
  playhead,
  onSelect,
  onChord,
  onLayout
}: {
  block: SongRow[];
  columns: number;
  fontSize: number;
  selectHint: string;
  fingeringLabel: string;
  ranges: ReturnType<typeof indexRanges>;
  playbackLines: number[];
  highlight: StoreApi<Highlight>;
  playhead: StoreApi<number>;
  onSelect: (index: number) => void;
  onChord: (chord: string) => void;
  onLayout?: (index: number, y: number) => void;
}) {
  const chunks = useMemo(
    () =>
      block[0].onlyChords
        ? wrapSongLines(
            block.map((row) => row.line),
            columns
          )
        : [],
    [block, columns]
  );
  const compactChords = useMemo(
    () =>
      chunks.map((lines) =>
        compactStackedChords(
          lines.filter((_, index) => block[index].onlyChords),
          columns
        )
      ),
    [block, chunks, columns]
  );
  const chordChunks = useMemo(() => songPlaybackChunks(chunks), [chunks]);
  const chunkRanges = useMemo(() => indexRanges(chordChunks), [chordChunks]);
  const runStarts = useMemo(() => {
    if (chunkRanges.size < 2) return;
    let start = 0;
    return chordChunks.map((chunk, index) => {
      if (chunk !== chordChunks[index - 1]) start = index;
      return start;
    });
  }, [chordChunks, chunkRanges]);
  const first = useMemo(
    () =>
      block
        .map((item) => ranges.get(item.index)?.first)
        .find((start) => start !== undefined),
    [block, ranges]
  );
  // The animated playhead moves independently. Subscribe only to the
  // start of the visible run, keeping separate visits to stacked rows.
  const selected = useStore(highlight, (current) => {
    if (
      !current ||
      current.line < block[0].index ||
      current.line > block[block.length - 1].index ||
      playbackLines[current.chord] !== current.line
    )
      return null;
    const start = ranges.get(current.line)!.first;
    if (first === undefined || !chordChunks.length) return start;
    const offset = current.chord - first;
    if (chordChunks[offset] === undefined) return current.chord;
    return Math.max(start, first + (runStarts?.[offset] ?? 0));
  });
  const active = selected !== null;
  const activeLine = selected === null ? null : playbackLines[selected];
  const renderChord = (displayed: string, key: number) => {
    return (
      <Text
        key={key}
        accessibilityRole="button"
        accessibilityLabel={`${displayed}, ${fingeringLabel}`}
        onPress={(event) => {
          event.stopPropagation();
          onChord(displayed);
        }}
        style={styles.chord}
      >
        {displayed}
      </Text>
    );
  };
  const renderLine = (
    line: string,
    index: number,
    onlyChords: boolean,
    paired = false,
    showCursor = index === activeLine,
    progressRange?: { start: number; end: number },
    chordParts?: string[],
    playbackStart?: number
  ) => {
    const parts =
      chordParts ??
      (onlyChords ? chordLineParts(line) : line.split(/(\[[^\[\]]+\])/));
    const start = playbackStart ?? ranges.get(index)?.first;
    const props: TextProps = {
      testID: onlyChords ? "song-chord-row" : "song-lyric-row",
      ...(start !== undefined
        ? {
            accessibilityRole: "button" as const,
            accessibilityHint: selectHint,
            onPress: () => onSelect(start)
          }
        : {}),
      onLayout:
        paired || !onLayout
          ? undefined
          : ({ nativeEvent }) => onLayout(index, nativeEvent.layout.y),
      style: [
        styles.content,
        {
          fontSize: fontSize,
          lineHeight: fontSize * 1.65
        }
      ]
    };
    const children = (
      <>
        {parts.length > 256
          ? line
          : parts.map((part, i) => {
              const token = onlyChords ? part : part.slice(1, -1);
              return (onlyChords || /^\[.*\]$/.test(part)) &&
                chordNotationPattern.test(token)
                ? renderChord(token, i)
                : part;
            })}
        {line ? "" : " "}
      </>
    );
    return showCursor ? (
      <PlaybackLyricLine
        key={index}
        {...props}
        progress={playhead}
        progressRange={progressRange}
        background={!paired}
      >
        {children}
      </PlaybackLyricLine>
    ) : (
      <Text key={index} {...props}>
        {children}
      </Text>
    );
  };
  const row = block[0];
  const activeOffset = first === undefined ? 0 : (selected ?? 0) - first;
  const activeChunk = chordChunks[activeOffset] ?? 0;
  let runStart = activeOffset;
  let runEnd = activeOffset + 1;
  if (active && chordChunks[activeOffset] !== undefined) {
    while (chordChunks[runStart - 1] === activeChunk) runStart--;
    while (chordChunks[runEnd] === activeChunk) runEnd++;
  }
  if (row.heading !== undefined) {
    return (
      <Text accessibilityRole="header" style={styles.sectionTitle}>
        {row.heading}
      </Text>
    );
  }
  if (!row.onlyChords) return renderLine(row.line, row.index, false);
  return (
    <View
      key={row.index}
      testID="song-line-pair"
      style={styles.pairedLines}
      onLayout={
        onLayout &&
        (({ nativeEvent }) => onLayout(row.index, nativeEvent.layout.y))
      }
    >
      {chunks.map((lines, chunk) => {
        const sequence = compactChords[chunk];
        const firstChordRow = sequence
          ? block.findIndex((item, index) => item.onlyChords && lines[index])
          : -1;
        const visibleLines = sequence
          ? lines.map((line, index) =>
              block[index].onlyChords
                ? index === firstChordRow
                  ? sequence.join("")
                  : ""
                : line
            )
          : lines;
        const preferred = block.findIndex(
          (item, index) => item.index === activeLine && visibleLines[index]
        );
        const cursorRow =
          preferred >= 0
            ? preferred
            : visibleLines.reduce(
                (last, line, index) => (line ? index : last),
                -1
              );
        const range = chunkRanges.get(chunk);
        const progressRange =
          chunk === activeChunk && chordChunks[activeOffset] !== undefined
            ? {
                start: runStart / chordChunks.length,
                end: runEnd / chordChunks.length
              }
            : undefined;
        return (
          <View
            key={chunk}
            style={
              active && chunk === activeChunk ? styles.activeLines : undefined
            }
          >
            {block.map((item, index) =>
              visibleLines[index]
                ? renderLine(
                    visibleLines[index],
                    item.index,
                    item.onlyChords,
                    true,
                    active && chunk === activeChunk && index === cursorRow,
                    progressRange,
                    index === firstChordRow ? sequence : undefined,
                    first === undefined
                      ? undefined
                      : first + (range?.first ?? 0)
                  )
                : null
            )}
          </View>
        );
      })}
    </View>
  );
});

function PlaybackLyricLine({
  progress,
  background = true,
  progressRange,
  onLayout,
  ...props
}: TextProps & {
  progress: StoreApi<number>;
  progressRange?: { start: number; end: number };
  background?: boolean;
}) {
  const lines = useRef<
    { text: string; x: number; y: number; width: number; height: number }[]
  >([]);
  const textLength = useRef(0);
  const x = useAnimatedValue(0);
  const y = useAnimatedValue(0);
  const placed = useRef({ x: 0, y: 0 });
  const [height, setHeight] = useState(24);
  const place = useCallback(
    (value: number) => {
      const localProgress = progressRange
        ? (value - progressRange.start) /
          (progressRange.end - progressRange.start)
        : value;
      let remaining =
        textLength.current * Math.max(0, Math.min(0.99999, localProgress));
      for (const line of lines.current) {
        if (remaining >= line.text.length) {
          remaining -= line.text.length;
          continue;
        }
        const left =
          line.x + (line.width * remaining) / Math.max(1, line.text.length);
        if (placed.current.x !== left) {
          placed.current.x = left;
          x.setValue(left);
        }
        if (placed.current.y !== line.y) {
          placed.current.y = line.y;
          y.setValue(line.y);
        }
        return;
      }
    },
    [x, y, progressRange]
  );
  useEffect(() => {
    place(progress.getState());
    return progress.subscribe(place);
  }, [progress, place]);
  return (
    <View
      onLayout={onLayout}
      style={[styles.playbackLine, background && styles.activeLines]}
    >
      <Text
        {...props}
        onTextLayout={({ nativeEvent }) => {
          lines.current = nativeEvent.lines;
          textLength.current = lines.current.reduce(
            (sum, line) => sum + line.text.length,
            0
          );
          setHeight(nativeEvent.lines[0]?.height ?? 24);
          place(progress.getState());
        }}
      />
      <Animated.View
        pointerEvents="none"
        testID="song-playback-cursor"
        style={[
          styles.playbackCursor,
          {
            height,
            transform: [{ translateX: x }, { translateY: y }]
          }
        ]}
      />
    </View>
  );
}

function SongTransportIcon({
  active,
  marker
}: {
  active: boolean;
  marker: "music-note" | "chevron-double-down";
}) {
  const color = active ? palette.gold.ink : palette.glass.ink;
  const control = active
    ? marker === "music-note"
      ? "stop"
      : "pause"
    : "play";
  return (
    <View style={styles.transportIcon} accessible={false}>
      <MaterialCommunityIcons name={control} size={21} color={color} />
      <MaterialCommunityIcons name={marker} size={14} color={color} />
    </View>
  );
}

const styles = StyleSheet.create({
  transportIcon: { flexDirection: "row", alignItems: "center" },
  background: { flex: 1 },
  center: { flex: 1, justifyContent: "center", alignItems: "center" },
  status: {
    fontFamily: palette.typography.body,
    color: palette.glass.ink,
    backgroundColor: palette.glass.header,
    padding: 20,
    borderRadius: 16
  },
  scroll: { paddingTop: 8, gap: 16, paddingBottom: 28 },
  virtualScroll: { gap: 0 },
  paper: {
    borderRadius: 20,
    paddingBottom: 12,
    backgroundColor: palette.colors.transparent
  },
  sectionTitle: {
    paddingTop: 14,
    paddingBottom: 6,
    fontSize: 15,
    fontWeight: "600",
    color: palette.glass.muted
  },
  pairedLines: { width: "100%" },
  activeLines: { backgroundColor: palette.glass.activeLine },
  playbackLine: { position: "relative" },
  playbackCursor: {
    position: "absolute",
    top: 0,
    left: 0,
    width: 2,
    backgroundColor: palette.glass.play
  },
  content: {
    color: palette.glass.ink,
    fontFamily: Platform.OS === "ios" ? "Menlo" : "monospace"
  },
  chord: {
    color: palette.glass.play,
    fontWeight: "800",
    textDecorationLine: "none"
  },
  metadata: {
    fontFamily: palette.typography.body,
    color: palette.glass.muted,
    fontSize: 14,
    lineHeight: 21,
    marginBottom: 20
  },
  toolbar: {
    flexDirection: "row",
    flexWrap: "wrap",
    justifyContent: "space-evenly",
    alignItems: "center",
    gap: 8,
    padding: 12,
    borderTopWidth: 1,
    borderColor: palette.glass.edge,
    backgroundColor: palette.glass.header
  },
  tuner: { flex: 1, backgroundColor: palette.paper.background },
  returnBar: { padding: 12 }
});
// Navigation may reuse a route instance with a different song ID. Remount
// the editor, recording controls and scroll state rather than carrying them
// into the next song (a recording flag alone must not remount the screen).
export default function SongScreen() {
  const route = useRoute<RouteProp<RootStackParamList, "Song">>();
  return <SongDetail key={route.params?.id ?? "missing"} />;
}
