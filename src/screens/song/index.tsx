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
  Modal,
  Platform,
  ScrollView,
  type ScrollViewProps,
  type ViewToken,
  type TextProps,
  StyleSheet,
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
import { ISong } from "../../@interfaces";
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
  isChordLine,
  chordProSectionHeading,
  isSectionBoundary,
  songChords,
  songPlaybackLines,
  songPlaybackChunks,
  timedSongContent,
  transposeSong
} from "./chords";
import { Action, ChordSheet, SongTools, SongPlayback } from "./tools";
import { sourceSong } from "../../components/song-autofill/source-metadata";
import {
  lookupChordPage,
  matchedSongArrangement
} from "../../components/song-autofill/lyrics";
import { db } from "../../components/database";
import {
  TAB_TICKS_PER_BEAT,
  tabBarTicks,
  tablatureLength,
  isTablaturePreview
} from "../../components/tablature";
import { TablatureBar, tablatureRows } from "../play/tablature-panel";
import { type PositionSource } from "../play/use-tablature";
import SongTabStrip from "./tab-strip";
import {
  compactStackedChords,
  wrapSongLines
} from "../../components/wrap-song-lines";

const SongDetail: React.FC = () => {
  const route = useRoute<RouteProp<RootStackParamList, "Song">>();
  const navigation = useNavigation<NavigationProp>();
  const songId = Number(route?.params?.id);
  const { t } = useTranslation();
  const focused = useIsFocused();
  const insets = useSafeAreaInsets();
  const { width: screenWidth, fontScale } = useWindowDimensions();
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
  const [playbackStart, setPlaybackStart] = useState({ index: 0, request: 0 });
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
  const [activeLine, setActiveLine] = useState<number | null>(null);
  const [activeChord, setActiveChord] = useState(0);
  const playhead = useRef(new Animated.Value(0)).current;
  const playheadProgress = useRef(0);
  const blockPositions = useRef(new Map<number, number>());
  const [tools, setTools] = useState<false | "reading" | "rhythm">(false);
  const [tuner, setTuner] = useState(false);
  const [chord, setChord] = useState("");
  const preferences = usePreferences(
    (state) => state.songs[songId] ?? defaultSongPreferences
  );
  const updateSong = usePreferences((state) => state.updateSong);
  const scrollScoreEnd = useMemo(
    () =>
      preferences.tablature?.notes.length
        ? tablatureLength(preferences.tablature)
        : 0,
    [preferences.tablature]
  );
  const savedTabPreview = useMemo(
    () =>
      preferences.tablature &&
      song &&
      isTablaturePreview(song.content, preferences.tablature)
        ? preferences.tablature
        : null,
    [preferences.tablature, song]
  );
  const scoreWidth = screenWidth - insets.left - insets.right - 40;
  const scoreBarTicks = savedTabPreview ? tabBarTicks(savedTabPreview) : 0;
  const scoreBars = useMemo(
    () =>
      savedTabPreview ? tablatureLength(savedTabPreview) / scoreBarTicks : 0,
    [savedTabPreview, scoreBarTicks]
  );
  const savedTabRows = useMemo(
    () =>
      savedTabPreview
        ? tablatureRows(
            savedTabPreview,
            screenWidth - insets.left - insets.right - 24
          )
        : [],
    [savedTabPreview, screenWidth, insets.left, insets.right]
  );
  const scroll = useRef<ScrollView>(null);
  const list = useRef<FlatList>(null);
  const scrollTo = useCallback((position: number) => {
    if (list.current)
      list.current.scrollToOffset({ offset: position, animated: false });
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
    if (!focused || tuner || tools || chord || isEdit || loading)
      setAccompaniment(false);
  }, [focused, tuner, tools, chord, isEdit, loading]);
  const change = (patch: Partial<typeof preferences>) => {
    if (hasSong && deletedSong.current !== songId) updateSong(songId, patch);
  };
  const savePosition = useCallback(() => {
    if (
      metrics.current.restored &&
      deletedSong.current !== songId &&
      usePreferences.getState().songs[songId]
    )
      updateSong(songId, { position: metrics.current.position });
  }, [songId, updateSong]);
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
          "songs.id, fk_band.name as band_name, fk_band.id as band_id, title, content",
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
                  JSON.stringify(saved.tablature.notes) ===
                    JSON.stringify(
                      sourceSong(found.content ?? "", saved.tempo, false)
                        .tablature?.notes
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
              const canonical = (text: string) =>
                createSongEditorState(text).text.replace(/\s+/g, "");
              const current = usePreferences.getState().songs[songId];
              const savedNotes = JSON.stringify(saved.tablature.notes);
              if (
                !replacement.tablature?.chords?.length ||
                current?.tablature !== saved.tablature ||
                ![legacy, baseline, replacement].some(
                  (parsed) =>
                    JSON.stringify(parsed.tablature?.notes) === savedNotes
                ) ||
                JSON.stringify(replacement.tablature) ===
                  JSON.stringify(saved.tablature) ||
                ![
                  canonical(legacy.content),
                  canonical(baseline.content),
                  canonical(replacement.content)
                ].includes(canonical(found.content ?? ""))
              )
                return;
              await new Promise<void>((resolve, reject) =>
                db.transaction(
                  (tx) => {
                    tx.executeSql(
                      "UPDATE songs SET content = ? WHERE id = ? AND content = ?",
                      [replacement.content, songId, found.content],
                      (_, result) => {
                        if (result.rowsAffected !== 1)
                          throw new Error("SongMissing");
                      }
                    );
                  },
                  reject,
                  resolve
                )
              );
              if (!active || deletedSong.current === songId) return;
              setAccompaniment(false);
              updateSong(songId, { tablature: replacement.tablature });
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
    const updateAwake = (active: boolean) =>
      MicrophoneStream.setKeepAwake(focused && active);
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
      MicrophoneStream.setKeepAwake(false);
    };
  }, [focused, savePosition]);
  useEffect(() => {
    if (!playing || !focused || tuner || tools || chord || isEdit || loading)
      return;
    let frame: number;
    let previous = 0;
    const tick = (time: number) => {
      const bounds = metrics.current;
      if (!bounds.restored) {
        previous = 0;
        frame = requestAnimationFrame(tick);
        return;
      }
      const end = Math.max(0, bounds.content - bounds.viewport);
      const elapsed = previous ? Math.min(time - previous, 100) / 1000 : 0;
      if (elapsed)
        bounds.position = Math.min(
          end,
          bounds.position + elapsed * preferences.speed
        );
      previous = time;
      scrollTo(bounds.position);
      const silentTabs = showScrollCursor && scrollScoreEnd > 0;
      const lastTick = Math.max(0, scrollScoreEnd - 1 / 960);
      if (silentTabs) {
        const position =
          end > 0
            ? (bounds.position / end) * scrollScoreEnd
            : scrollCursor.tick +
              (elapsed * preferences.tempo * TAB_TICKS_PER_BEAT) / 60;
        const next = Math.min(lastTick, position);
        if (next !== scrollCursor.tick) {
          scrollCursor.tick = next;
          scrollCursor.listeners.forEach((listener) => listener());
        }
      }
      if (
        bounds.position >= end &&
        (end > 0 || !silentTabs || scrollCursor.tick >= lastTick)
      ) {
        setPlaying(false);
        savePosition();
        return;
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => {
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
      bounds.restored = !content.virtualized || bounds.target === 0;
      scrollTo(bounds.position);
    }
  };
  const startScrolling = () => {
    const bounds = metrics.current;
    const end = Math.max(0, bounds.content - bounds.viewport);
    if (bounds.restored && end > 0 && bounds.position >= end - 1) {
      bounds.position = 0;
      scrollTo(0);
    }
    setPlaying(true);
  };
  const startSilentScrolling = () => {
    const bounds = metrics.current;
    const end = Math.max(0, bounds.content - bounds.viewport);
    if (
      !showScrollCursor ||
      (end > 0 && bounds.position >= end - 1) ||
      scrollCursor.tick >= scrollScoreEnd - 1 / 960
    ) {
      scrollCursor.tick = 0;
    }
    setAccompaniment(false);
    setShowScrollCursor(true);
    startScrolling();
  };
  const openTools = () => {
    setPlaying(false);
    setTools("reading");
  };
  const display = useMemo(
    () =>
      createSongEditorState(
        transposeSong(
          timedSongContent(
            song?.content ?? "",
            preferences.accompaniment === "pattern"
              ? undefined
              : preferences.tablature
          ),
          preferences.transpose - preferences.capo
        )
      ),
    [
      song?.content,
      preferences.transpose,
      preferences.capo,
      preferences.accompaniment,
      preferences.tablature
    ]
  );
  const playbackLines = useMemo(
    () => songPlaybackLines(display.text),
    [display.text]
  );
  const playbackRanges = useMemo(
    () => indexRanges(playbackLines),
    [playbackLines]
  );
  const playbackPosition = useCallback(
    (position: number, lineProgress?: number) => {
      const line = playbackLines[Math.floor(position)];
      if (line === undefined) {
        setActiveLine(null);
        return;
      }
      setActiveChord(Math.floor(position));
      const { first, end } = playbackRanges.get(line)!;
      playheadProgress.current =
        lineProgress ??
        Math.max(0, Math.min(1, (position - first) / (end - first)));
      playhead.setValue(playheadProgress.current);
      setActiveLine(line);
    },
    [playbackLines, playbackRanges, playhead]
  );
  const startAccompaniment = useCallback(
    (index = 0) => {
      const score =
        preferences.accompaniment === "pattern"
          ? undefined
          : preferences.tablature;
      if (
        !score?.notes.length &&
        !preferences.strum &&
        !Object.values(preferences.rhythmSections).some(
          (section) => section.strum
        )
      ) {
        setTools("rhythm");
        return;
      }
      if (
        score?.notes.length &&
        (score.chords?.length
          ? index >= score.chords.length
          : index * tabBarTicks(score) >= tablatureLength(score))
      ) {
        Alert.alert(t("SongLineWithoutTabs"));
        return;
      }
      setPlaying(false);
      setShowScrollCursor(false);
      playbackPosition(index);
      setPlaybackStart((previous) => ({
        index,
        request: previous.request + 1
      }));
      setAccompaniment(true);
    },
    [preferences, playbackPosition, t]
  );
  useEffect(() => {
    if (accompaniment) return;
    if (preferences.playOnLineSelect === false)
      playbackPosition(playbackStart.index);
    else setActiveLine(null);
  }, [
    accompaniment,
    preferences.playOnLineSelect,
    playbackStart.index,
    playbackPosition
  ]);
  const selectPlaybackLine = useCallback(
    (index: number) => {
      setPlaying(false);
      setShowScrollCursor(false);
      if (preferences.playOnLineSelect !== false) {
        startAccompaniment(index);
        return;
      }
      setAccompaniment(false);
      setPlaybackStart((previous) => ({ ...previous, index }));
    },
    [preferences.playOnLineSelect, startAccompaniment]
  );
  const seekScore = useCallback(
    (tick: number) => selectPlaybackLine(Math.floor(tick / scoreBarTicks)),
    [selectPlaybackLine, scoreBarTicks]
  );
  const introLabel = t("LocalChordsIntro");
  const content = useMemo(() => {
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
    display.text.split(/\r?\n/).forEach((line, index) => {
      while (
        groupIndex < display.groups.length &&
        offset > display.groups[groupIndex].end
      )
        groupIndex++;
      const group = display.groups[groupIndex];
      const pair = group && offset >= group.start ? groupIndex : -1;
      const onlyChords = group?.end !== offset && isChordLine(line);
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
    const virtualized = rows.length > 200 || display.text.length > 20000;
    const blocks: SongRow[][] = [];
    const blockForLine = new Map<number, number>();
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
          : rows[end].pair < 0 && (!virtualized || end - index < 8))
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
    return { blocks, virtualized, blockForLine };
  }, [display, introLabel]);
  const activeBlock =
    activeLine === null ? -1 : content.blockForLine.get(activeLine);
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
  const renderBlock = (block: SongRow[], index: number) => (
    <SongReadingBlock
      key={block[0].index}
      block={block}
      columns={columns}
      fontSize={preferences.fontSize}
      selectHint={selectHint}
      fingeringLabel={fingeringLabel}
      ranges={playbackRanges}
      activeLine={index === activeBlock ? activeLine : null}
      activeChord={index === activeBlock ? activeChord : 0}
      playhead={playhead}
      playheadProgress={playheadProgress}
      onSelect={selectPlaybackLine}
      onChord={showChord}
      onLayout={measureBlock}
    />
  );
  useEffect(() => {
    const index = activeBlock;
    if (index === undefined || index < 0) return;
    if (list.current)
      list.current.scrollToIndex({ index, viewPosition: 0.3, animated: true });
    else {
      const y = blockPositions.current.get(content.blocks[index][0].index);
      if (y !== undefined)
        scroll.current?.scrollTo({
          y: Math.max(0, y - metrics.current.viewport * 0.3),
          animated: true
        });
    }
  }, [activeBlock, content.blocks]);
  const lastBlock = useRef(0);
  lastBlock.current = content.blocks.length - 1;
  const viewableItemsChanged = useRef(
    ({ viewableItems }: { viewableItems: ViewToken[] }) => {
      metrics.current.endVisible = viewableItems.some(
        (item) => item.isViewable && item.index === lastBlock.current
      );
      finishRestoration();
    }
  ).current;
  const scrollEvents: Pick<
    ScrollViewProps,
    | "onLayout"
    | "onContentSizeChange"
    | "scrollEventThrottle"
    | "onScroll"
    | "onScrollBeginDrag"
    | "onScrollEndDrag"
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
    onScroll: ({ nativeEvent }) => {
      metrics.current.position = Math.max(0, nativeEvent.contentOffset.y);
      if (Math.abs(metrics.current.position - metrics.current.target) < 1)
        metrics.current.restored = true;
      finishRestoration();
    },
    onScrollBeginDrag: () => {
      metrics.current.restored = true;
      setPlaying(false);
    },
    onScrollEndDrag: savePosition,
    onMomentumScrollEnd: savePosition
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
    () => songChords(song?.content ?? "")[0],
    [song?.content]
  );
  const previewChord = chord || firstChord;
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
          {savedTabPreview ? (
            <FlatList
              ref={list}
              {...scrollEvents}
              contentContainerStyle={readingStyle}
              data={savedTabRows}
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
                  barCount={Math.ceil(item.end / scoreBarTicks) - item.bar}
                  fromTick={item.start}
                  toTick={item.end}
                  readOnly
                  notation
                  tick={-1}
                  positionSource={
                    showScrollCursor ? scrollPositionSource : undefined
                  }
                  smoothPlayback={showScrollCursor}
                  onSeek={seekScore}
                />
              )}
            />
          ) : content.virtualized ? (
            <FlatList
              ref={list}
              {...scrollEvents}
              data={content.blocks}
              onViewableItemsChanged={viewableItemsChanged}
              keyExtractor={(block) => String(block[0].index)}
              renderItem={({ item, index }) => renderBlock(item, index)}
              initialNumToRender={4}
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
          {!savedTabPreview && !!preferences.tablature?.notes.length && (
            <SongTabStrip
              tab={preferences.tablature}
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
                startAccompaniment(playbackStart.index);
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
              onStart={startScrolling}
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
          {accompaniment && (
            <SongPlayback
              key={playbackStart.request}
              content={song.content}
              value={preferences}
              startIndex={playbackStart.index}
              onPosition={playbackPosition}
              onStopped={stopAccompaniment}
              onTabPlayback={setTabPlayback}
            />
          )}
          {tools && (
            <SongTools
              initialTab={tools}
              content={song.content}
              value={preferences}
              onChange={change}
              onClose={() => setTools(false)}
              onOpenTabs={() => {
                setTools(false);
                savePosition();
                navigation.popTo("Tabs", {
                  screen: "play",
                  params: {
                    tablatureSongId: songId,
                    tablatureRequest: Date.now()
                  }
                });
              }}
            />
          )}
          {!!previewChord && (
            <ChordSheet
              chord={previewChord}
              visible={!!chord}
              value={preferences.shapes[previewChord]}
              capo={preferences.capo}
              onChange={(index) =>
                change({
                  shapes: { ...preferences.shapes, [previewChord]: index }
                })
              }
              onClose={() => setChord("")}
            />
          )}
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

const SongReadingBlock = React.memo(function SongReadingBlock({
  block,
  columns,
  fontSize,
  selectHint,
  fingeringLabel,
  ranges,
  activeLine,
  activeChord,
  playhead,
  playheadProgress,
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
  activeLine: number | null;
  activeChord: number;
  playhead: Animated.Value;
  playheadProgress: React.RefObject<number>;
  onSelect: (index: number) => void;
  onChord: (chord: string) => void;
  onLayout: (index: number, y: number) => void;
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
  const active = activeLine !== null;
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
      onLayout: paired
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
        progressValue={playheadProgress}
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
  const first = block
    .map((item) => ranges.get(item.index)?.first)
    .find((start) => start !== undefined);
  const activeOffset = first === undefined ? 0 : activeChord - first;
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
      onLayout={({ nativeEvent }) => onLayout(row.index, nativeEvent.layout.y)}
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
  progressValue,
  background = true,
  progressRange,
  onLayout,
  ...props
}: TextProps & {
  progress: Animated.Value;
  progressValue: React.RefObject<number>;
  progressRange?: { start: number; end: number };
  background?: boolean;
}) {
  const lines = useRef<
    { text: string; x: number; y: number; width: number; height: number }[]
  >([]);
  const x = useRef(new Animated.Value(0)).current;
  const y = useRef(new Animated.Value(0)).current;
  const [height, setHeight] = useState(24);
  const place = useCallback(
    ({ value }: { value: number }) => {
      const localProgress = progressRange
        ? (value - progressRange.start) /
          (progressRange.end - progressRange.start)
        : value;
      let remaining =
        lines.current.reduce((sum, line) => sum + line.text.length, 0) *
        Math.max(0, Math.min(0.99999, localProgress));
      for (const line of lines.current) {
        if (remaining >= line.text.length) {
          remaining -= line.text.length;
          continue;
        }
        const left =
          line.x + (line.width * remaining) / Math.max(1, line.text.length);
        x.setValue(left);
        y.setValue(line.y);
        return;
      }
    },
    [x, y, progressRange]
  );
  useEffect(() => {
    const id = progress.addListener(place);
    place({ value: progressValue.current });
    return () => progress.removeListener(id);
  }, [progress, progressValue, place]);
  return (
    <View
      onLayout={onLayout}
      style={[styles.playbackLine, background && styles.activeLines]}
    >
      <Text
        {...props}
        onTextLayout={({ nativeEvent }) => {
          lines.current = nativeEvent.lines;
          setHeight(nativeEvent.lines[0]?.height ?? 24);
          place({ value: progressValue.current });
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
