import { requestSongDeletion } from "../../components/library-files";
// src/screens/library/index.tsx
import {
  useFocusEffect,
  useIsFocused,
  useNavigation
} from "@react-navigation/native";
import React, { useCallback, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Image,
  FlatList,
  type ListRenderItemInfo,
  ScrollView,
  Platform,
  Pressable,
  StyleSheet,
  useWindowDimensions,
  View
} from "react-native";
import Text from "../../components/styled-text";
import { useTranslation } from "react-i18next";
import LibraryItem from "./library-item";
import SearchBar from "./search";
import { LocalSongChords } from "./local-song-chords";
import { localSongChordsSupported } from "../../components/local-song-chords";
import { songRecognitionAvailable } from "../../components/song-autofill/recognition";
import palette from "../../theme/palette";
import { ISong } from "@/@interfaces";
import { getAllItems } from "@/components/database/crud";
import { usePreferences } from "@/components/preferences";
import MaterialCommunityIcons from "react-native-vector-icons/MaterialCommunityIcons";
import { Sheet, Action } from "../song/tools";
import { NavigationProp, RootStackParamList } from "@/router";
import {
  libraryQuery,
  recentSongPage,
  type RecentSongsCursor
} from "./recent-songs";

const PAGE_LIMIT = 10;
const LIBRARY_READ_LIMIT = 40;
const songKey = (item: ISong) => String(item.id);

function reconcileSongs(previous: ISong[], data: ISong[]) {
  if (!previous.length) return data;
  // Most refreshes keep the same order. Allocate an index only if a row
  // actually moved, and copy the prefix only at the first difference.
  let byId: Map<number, ISong> | undefined;
  let rows: ISong[] | undefined;
  for (let i = 0; i < data.length; i++) {
    const song = data[i];
    let old: ISong | undefined = previous[i];
    if (old?.id !== song.id) {
      if (!byId) {
        byId = new Map();
        for (const row of previous) byId.set(row.id, row);
      }
      old = byId.get(song.id);
    }
    const row =
      old && old.title === song.title && old.band_name === song.band_name
        ? old
        : song;
    if (!rows && row !== previous[i]) rows = previous.slice(0, i);
    rows?.push(row);
  }
  if (rows) return rows;
  return previous.length === data.length
    ? previous
    : previous.slice(0, data.length);
}

const Library: React.FC = () => {
  const { t } = useTranslation();
  const { height } = useWindowDimensions();
  const navigation = useNavigation<NavigationProp>();
  const [adding, setAdding] = useState(false);
  const [recognizingChords, setRecognizingChords] = useState(false);
  const [importedDraft, setImportedDraft] =
    useState<RootStackParamList["createSong"]>();
  useFocusEffect(
    useCallback(() => {
      // iOS keeps the import sheet mounted until its dismissal completes.
      if (!importedDraft || recognizingChords) return;
      setImportedDraft(undefined);
      navigation.navigate("createSong", importedDraft);
    }, [importedDraft, navigation, recognizingChords])
  );
  const [filtering, setFiltering] = useState(false);
  const [selectedSong, setSelectedSong] = useState<ISong | null>(null);
  const [songs, setSongs] = useState<ISong[]>([]);
  const focused = useRef(false);
  const selectSong = useCallback((song: ISong) => {
    if (focused.current) setSelectedSong(song);
  }, []);
  const renderSong = useCallback(
    ({ item }: ListRenderItemInfo<ISong>) => (
      <LibraryItem song={item} onLongPress={selectSong} />
    ),
    [selectSong]
  );
  const [loading, setLoading] = useState(true); // для первой загрузки
  const [loadingMore, setLoadingMore] = useState(false); // для подгрузки
  const loadedQuery = useRef({ filters: "", collection: "", selection: "" });
  const recentCursor = useRef<RecentSongsCursor>({ offset: 0, buffered: [] });
  const [loadError, setLoadError] = useState(false);
  const pagination = useRef({
    page: 0,
    loadedCount: 0,
    after: undefined as ISong | undefined,
    buffered: [] as ISong[],
    exhausted: false,
    hasMore: true,
    pending: false,
    failed: false,
    requestId: 0
  });
  const [filters, setFilters] = useState("");
  const [collection, setCollection] = useState("AllSongs");
  // A song can update its reading position many times while this screen
  // remains mounted underneath it. Rebuild filtered lists only on return.
  const visible = useIsFocused();
  const saved = usePreferences((state) =>
    !visible || collection === "AllSongs" ? null : state.songs
  );
  const selectedIds = useMemo(() => {
    if (!saved) return [];
    const recent = collection === "RecentSongs";
    const entries: { id: number; opened: number }[] = [];
    const ids: number[] = [];
    let aliases = false;
    for (const key of Object.keys(saved)) {
      const song = saved[key];
      const opened = recent ? song.opened : 0;
      if (recent ? !(opened > 0) : !song.favorite) continue;
      const id = Number(key);
      if (!Number.isSafeInteger(id) || id <= 0) continue;
      if (String(id) !== key) aliases = true;
      if (recent) entries.push({ id, opened });
      else ids.push(id);
    }
    if (recent) {
      entries.sort((a, b) => b.opened - a.opened);
      for (const entry of entries) ids.push(entry.id);
    }
    // Only legacy keys such as "01" can duplicate a numeric ID.
    return aliases ? [...new Set(ids)] : ids;
  }, [saved, collection]);
  const selection = useMemo(() => selectedIds.join(","), [selectedIds]);
  const loadSongs = useCallback(
    async (pageNumber: number = 0) => {
      if (!focused.current) return;
      if (
        pageNumber > 0 &&
        (!pagination.current.hasMore || pagination.current.pending)
      )
        return;
      const requestId = ++pagination.current.requestId;
      pagination.current.pending = true;
      pagination.current.failed = false;
      setLoadError(false);
      let limit = PAGE_LIMIT;
      if (pageNumber === 0) {
        pagination.current.page = 0;
        pagination.current.after = undefined;
        pagination.current.buffered = [];
        pagination.current.exhausted = false;
        pagination.current.hasMore = true;
        limit = Math.max(limit, pagination.current.loadedCount);
        setLoadingMore(false);
        setLoading(true);
      } else if (!pagination.current.buffered.length) setLoadingMore(true);
      try {
        let data: ISong[];
        if (collection === "RecentSongs") {
          const page = await recentSongPage(
            selectedIds,
            filters,
            pageNumber === 0
              ? { offset: 0, buffered: [] }
              : recentCursor.current,
            limit,
            () => requestId === pagination.current.requestId
          );
          if (!page || requestId !== pagination.current.requestId) return;
          data = page.songs;
          recentCursor.current = page.cursor;
        } else if (pagination.current.buffered.length) {
          data = pagination.current.buffered.splice(0, limit);
        } else {
          data = [];
          let after = pagination.current.after;
          // Each favorites query repeats the full ID list. Once scrolling
          // starts, read several pages but publish only one at a time.
          const readLimit =
            collection === "Favorites" && pageNumber > 0
              ? LIBRARY_READ_LIMIT
              : limit;
          while (data.length < readLimit) {
            const batchLimit = Math.min(
              LIBRARY_READ_LIMIT,
              readLimit - data.length
            );
            const batch = await getAllItems<ISong>({
              ...libraryQuery(filters, after),
              limit: batchLimit,
              ids: collection === "AllSongs" ? undefined : selectedIds,
              orderBy: "s.title COLLATE NOCASE, s.id"
            });
            if (requestId !== pagination.current.requestId) return;
            data.push(...batch);
            if (batch.length < batchLimit) break;
            after = batch.at(-1);
          }
          pagination.current.exhausted = data.length < readLimit;
          if (data.length > limit)
            pagination.current.buffered = data.splice(limit);
        }

        if (requestId !== pagination.current.requestId) return;
        if (pageNumber === 0) {
          pagination.current.loadedCount = data.length;
          setSongs((previous) => reconcileSongs(previous, data));
        } else {
          pagination.current.loadedCount += data.length;
          setSongs((prev) => [...prev, ...data]);
        }
        pagination.current.after = data.at(-1);
        pagination.current.page = pageNumber + 1;
        pagination.current.hasMore =
          collection === "RecentSongs"
            ? recentCursor.current.buffered.length > 0 ||
              recentCursor.current.offset < selectedIds.length
            : pagination.current.buffered.length > 0 ||
              (!pagination.current.exhausted &&
                (collection === "AllSongs" ||
                  pagination.current.loadedCount < selectedIds.length));
      } catch (error) {
        if (requestId === pagination.current.requestId) {
          console.info("Error fetching songs:", error);
          pagination.current.failed = true;
          setLoadError(true);
        }
      } finally {
        if (requestId === pagination.current.requestId) {
          pagination.current.pending = false;
          setLoading(false);
          setLoadingMore(false);
        }
      }
    },
    [filters, collection, selectedIds]
  );
  const latestLoadSongs = useRef(loadSongs);
  latestLoadSongs.current = loadSongs;
  const loadNext = useCallback(() => {
    const { page, pending, hasMore, failed } = pagination.current;
    // A queued scroll event can still carry the previous search's callback.
    if (
      loadSongs === latestLoadSongs.current &&
      page > 0 &&
      !failed &&
      !pending &&
      hasMore
    )
      void loadSongs(page);
  }, [loadSongs]);
  useFocusEffect(
    useCallback(() => {
      if (!visible) return;
      focused.current = true;
      // Preference edits that preserve the ordered IDs keep the current page.
      const previous = loadedQuery.current;
      if (
        previous.filters !== filters ||
        previous.collection !== collection ||
        previous.selection !== selection
      ) {
        loadedQuery.current = { filters, collection, selection };
        pagination.current.loadedCount = 0;
        setSongs([]);
      }
      latestLoadSongs.current(0);
      return () => {
        focused.current = false;
        pagination.current.requestId++;
        pagination.current.pending = false;
      };
    }, [filters, collection, selection, visible])
  );

  return (
    <View style={styles.container}>
      <Text accessibilityRole="header" style={styles.heading}>
        {t("library")}
      </Text>
      <SearchBar
        setFilters={setFilters}
        onAdd={() => {
          if (focused.current) setAdding(true);
        }}
        onFilter={() => {
          if (focused.current) setFiltering(true);
        }}
        filtered={collection !== "AllSongs"}
      />
      {filtering && (
        <Sheet
          compact
          title={t("LibraryFilter")}
          onClose={() => setFiltering(false)}
        >
          {["AllSongs", "RecentSongs", "Favorites"].map((key) => (
            <Action
              key={key}
              label={t(key)}
              selected={collection === key}
              onPress={() => {
                setCollection(key);
                setFiltering(false);
              }}
            />
          ))}
        </Sheet>
      )}
      {selectedSong && (
        <Sheet
          compact
          title={selectedSong.title}
          onClose={() => setSelectedSong(null)}
        >
          <Action
            label={t(
              usePreferences.getState().songs[selectedSong.id]?.favorite
                ? "FavoritesRemove"
                : "FavoritesAdd"
            )}
            onPress={() => {
              const state = usePreferences.getState();
              state.updateSong(selectedSong.id, {
                favorite: !state.songs[selectedSong.id]?.favorite
              });
              setSelectedSong(null);
            }}
          />
          <Action
            label={t("Delete")}
            onPress={() => {
              const song = selectedSong;
              setSelectedSong(null);
              requestSongDeletion(
                song.id,
                () => {
                  void latestLoadSongs.current(0);
                },
                () => {
                  if (!focused.current) return;
                  navigation.navigate("Song", {
                    id: String(song.id),
                    recordings: true
                  });
                }
              );
            }}
          />
        </Sheet>
      )}
      {(adding || (importedDraft && recognizingChords)) && (
        <Sheet
          visible={adding}
          compact
          title={t(recognizingChords ? "LocalChordsTitle" : "AddSongTitle")}
          onClose={() => {
            setAdding(false);
            setRecognizingChords(false);
          }}
          onDismiss={() => {
            if (importedDraft) setRecognizingChords(false);
          }}
        >
          {recognizingChords ? (
            <LocalSongChords
              onEdit={(draft, notice) => {
                setAdding(false);
                setImportedDraft({ draft, notice });
                if (Platform.OS !== "ios") setRecognizingChords(false);
              }}
            />
          ) : (
            [
              {
                label: "AddSongManual",
                hint: "AddSongManualHint",
                icon: "pencil-outline",
                keepOpen: false,
                onPress: () => navigation.navigate("createSong")
              },
              ...(localSongChordsSupported()
                ? [
                    {
                      label: "LocalChordsTitle",
                      hint:
                        Platform.OS === "android"
                          ? "LocalChordsAndroidAddHint"
                          : "LocalChordsAddHint",
                      icon: "file-music-outline",
                      keepOpen: true,
                      onPress: () => setRecognizingChords(true)
                    }
                  ]
                : []),
              ...(songRecognitionAvailable()
                ? [
                    {
                      label: "AutofillRecognize",
                      hint: "AddSongRecognizeHint",
                      icon: "microphone",
                      keepOpen: false,
                      onPress: () =>
                        navigation.navigate("recognizeSong", {
                          mode: "auto",
                          fromLibrary: true,
                          autoStart: true,
                          requestId: String(Date.now())
                        })
                    }
                  ]
                : [])
            ].map((item) => (
              <Pressable
                key={item.label}
                accessibilityRole="button"
                accessibilityLabel={t(item.label)}
                style={({ pressed }) => [
                  styles.addOption,
                  pressed && { opacity: 0.7 }
                ]}
                onPress={() => {
                  if (!item.keepOpen) setAdding(false);
                  item.onPress();
                }}
              >
                <MaterialCommunityIcons
                  name={item.icon}
                  size={26}
                  color={palette.glass.accent}
                />
                <View style={styles.optionWords}>
                  <Text style={styles.optionTitle}>{t(item.label)}</Text>
                  <Text style={styles.optionHint}>{t(item.hint)}</Text>
                </View>
                <MaterialCommunityIcons
                  name="chevron-right"
                  size={22}
                  color={palette.glass.muted}
                />
              </Pressable>
            ))
          )}
        </Sheet>
      )}
      {visible && loading && !songs.length && (
        <ActivityIndicator
          size="large"
          color={palette.colors.white}
          style={styles.activityIndicator}
        />
      )}
      {!loading && loadError && (
        <View style={styles.collections}>
          <Text style={styles.errorText}>{t("LibraryLoadError")}</Text>
          <Action
            glass
            label={t("Retry")}
            onPress={() => {
              const { page, failed } = pagination.current;
              if (failed && loadSongs === latestLoadSongs.current)
                void loadSongs(page);
            }}
          />
        </View>
      )}
      {!loading && !loadError && songs.length === 0 && (
        <ScrollView contentContainerStyle={styles.noSongsContainer}>
          <Image
            source={require("../../../assets/images/gold-folder.webp")}
            style={[styles.glow, height < 650 && styles.compactGlow]}
          />
          <Text style={styles.noSongsText}>
            {t(filters ? "NoMatchingSongs" : "NoSongs")}
          </Text>
        </ScrollView>
      )}
      {songs.length > 0 && (
        <FlatList
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
          data={songs}
          keyExtractor={songKey}
          style={styles.list}
          renderItem={renderSong}
          onEndReached={loadNext}
          onEndReachedThreshold={0.5}
          contentContainerStyle={styles.listContent}
          ListFooterComponent={
            visible && loadingMore ? (
              <ActivityIndicator style={styles.activityIndicatorFlat} />
            ) : null
          }
        />
      )}
    </View>
  );
};

const styles = StyleSheet.create({
  addOption: {
    flexDirection: "row",
    alignItems: "center",
    gap: 16,
    paddingVertical: 18,
    borderBottomWidth: 1,
    borderColor: palette.glass.surfaceEdge
  },
  optionWords: { flex: 1, gap: 5 },
  optionTitle: { color: palette.glass.ink, fontSize: 17, fontWeight: "600" },
  optionHint: { color: palette.glass.muted, fontSize: 13, lineHeight: 19 },
  glow: {
    width: 132,
    height: 132
  },
  compactGlow: { width: 64, height: 64 },
  container: {
    flex: 1,
    padding: 20,
    width: "100%",
    maxWidth: 760,
    alignSelf: "center"
  },
  heading: {
    color: palette.glass.ink,
    fontSize: 24,
    fontWeight: "600",
    marginBottom: 14
  },
  list: { flex: 1 },
  listContent: { paddingBottom: 24 },
  errorText: {
    color: palette.glass.muted,
    flexShrink: 1,
    fontSize: 15,
    lineHeight: 23,
    textAlign: "center"
  },
  collections: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
    marginVertical: 8,
    paddingVertical: 4,
    borderRadius: 18,
    backgroundColor: palette.colors.transparent
  },
  activityIndicator: { marginTop: 20 },
  activityIndicatorFlat: { marginVertical: 12 },
  noSongsContainer: {
    padding: 8,
    borderRadius: 24,
    gap: 10,
    backgroundColor: palette.colors.transparent,
    flexGrow: 1,
    justifyContent: "center",
    alignItems: "center"
  },
  noSongsText: {
    color: palette.glass.ink,
    fontSize: 22,
    fontWeight: "700",
    marginBottom: 0,
    textAlign: "center"
  }
});

export default Library;
