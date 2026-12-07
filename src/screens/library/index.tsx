import { requestSongDeletion } from "../../components/library-files";
// src/screens/library/index.tsx
import { useFocusEffect, useNavigation } from "@react-navigation/native";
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
import LocalSongChords from "./local-song-chords";
import {
  devChordPreviewURL,
  localSongChordsSupported
} from "../../components/local-song-chords";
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

const Library: React.FC = () => {
  const { t } = useTranslation();
  const { height } = useWindowDimensions();
  const navigation = useNavigation<NavigationProp>();
  const [adding, setAdding] = useState(false);
  const [recognizingChords, setRecognizingChords] = useState(false);
  const [importedDraft, setImportedDraft] =
    useState<RootStackParamList["createSong"]>();
  const [previewOnPC, setPreviewOnPC] = useState(false);
  const [selectFragment, setSelectFragment] = useState(false);
  const [filtering, setFiltering] = useState(false);
  const [selectedSong, setSelectedSong] = useState<ISong | null>(null);
  const [songs, setSongs] = useState<ISong[]>([]);
  const renderSong = useCallback(
    ({ item }: ListRenderItemInfo<ISong>) => (
      <LibraryItem song={item} onLongPress={setSelectedSong} />
    ),
    []
  );
  const [loading, setLoading] = useState(true); // для первой загрузки
  const [loadingMore, setLoadingMore] = useState(false); // для подгрузки
  const loadedQuery = useRef("");
  const focused = useRef(false);
  const recentCursor = useRef<RecentSongsCursor>({ offset: 0, buffered: [] });
  const [loadError, setLoadError] = useState(false);
  const pagination = useRef({
    page: 0,
    loadedCount: 0,
    after: undefined as ISong | undefined,
    hasMore: true,
    pending: false,
    failed: false,
    requestId: 0
  });
  const [filters, setFilters] = useState("");
  const [collection, setCollection] = useState("AllSongs");
  const saved = usePreferences((state) =>
    collection === "AllSongs" ? null : state.songs
  );
  const selection = useMemo(() => {
    if (collection === "AllSongs") return "";
    const entries = Object.entries(saved ?? {}).filter(([, song]) =>
      collection === "Favorites" ? song.favorite : song.opened > 0
    );
    if (collection === "RecentSongs")
      entries.sort((a, b) => b[1].opened - a[1].opened);
    return entries
      .map(([id]) => Number(id))
      .filter((id) => Number.isSafeInteger(id) && id > 0)
      .join(",");
  }, [saved, collection]);
  const selectedIds = useMemo(
    () => [...new Set(selection.split(",").filter(Boolean).map(Number))],
    [selection]
  );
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
        pagination.current.hasMore = true;
        const query = `${filters}:${collection}:${selection}`;
        if (loadedQuery.current !== query) {
          pagination.current.loadedCount = 0;
          setSongs([]);
        } else {
          limit = Math.max(limit, pagination.current.loadedCount);
        }
        loadedQuery.current = query;
        setLoading(true);
      } else setLoadingMore(true);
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
        } else {
          data = [];
          let after = pagination.current.after;
          while (data.length < limit) {
            const batchLimit = Math.min(
              LIBRARY_READ_LIMIT,
              limit - data.length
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
        }

        if (requestId !== pagination.current.requestId) return;
        if (pageNumber === 0) {
          pagination.current.loadedCount = data.length;
          setSongs((previous) => {
            if (!previous.length) return data;
            const byId = new Map(previous.map((song) => [song.id, song]));
            // The library query projects only the ID, title and artist.
            const rows = data.map((song) => {
              const old = byId.get(song.id);
              return old?.title === song.title &&
                old.band_name === song.band_name
                ? old
                : song;
            });
            return rows.length === previous.length &&
              rows.every((song, index) => song === previous[index])
              ? previous
              : rows;
          });
        } else {
          pagination.current.loadedCount += data.length;
          setSongs((prev) => [...prev, ...data]);
        }
        pagination.current.after = data.at(-1);
        pagination.current.page = pageNumber + 1;
        pagination.current.hasMore = data.length === limit;
      } catch (error) {
        console.info("Error fetching songs:", error);
        if (requestId === pagination.current.requestId) {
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
    [filters, collection, selection, selectedIds]
  );
  const latestLoadSongs = useRef(loadSongs);
  latestLoadSongs.current = loadSongs;
  useFocusEffect(
    useCallback(() => {
      focused.current = true;
      loadSongs(0);
      return () => {
        focused.current = false;
        pagination.current.requestId++;
        pagination.current.pending = false;
      };
    }, [loadSongs])
  );

  return (
    <View style={styles.container}>
      <Text accessibilityRole="header" style={styles.heading}>
        {t("library")}
      </Text>
      <SearchBar
        setFilters={setFilters}
        onAdd={() => setAdding(true)}
        onFilter={() => setFiltering(true)}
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
                () =>
                  navigation.navigate("Song", {
                    id: String(song.id),
                    recordings: true
                  })
              );
            }}
          />
        </Sheet>
      )}
      {(adding || importedDraft) && (
        <Sheet
          visible={adding}
          compact={!previewOnPC}
          title={t(
            recognizingChords
              ? previewOnPC
                ? "LocalChordsDevTitle"
                : selectFragment
                  ? "LocalChordsFragmentTitle"
                  : "LocalChordsTitle"
              : "AddSongTitle"
          )}
          onClose={() => {
            setAdding(false);
            setRecognizingChords(false);
          }}
          onDismiss={() => {
            if (!importedDraft) return;
            navigation.navigate("createSong", importedDraft);
            setImportedDraft(undefined);
            setRecognizingChords(false);
          }}
        >
          {recognizingChords ? (
            <LocalSongChords
              previewOnPC={previewOnPC}
              selectFragment={selectFragment}
              onEdit={(draft, notice) => {
                setAdding(false);
                if (Platform.OS === "ios") {
                  setImportedDraft({ draft, notice });
                } else {
                  setRecognizingChords(false);
                  navigation.navigate("createSong", { draft, notice });
                }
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
              ...(devChordPreviewURL()
                ? [
                    {
                      label: "LocalChordsDevTitle",
                      hint: "LocalChordsDevHint",
                      icon: "flask-outline",
                      keepOpen: true,
                      onPress: () => {
                        setPreviewOnPC(true);
                        setSelectFragment(false);
                        setRecognizingChords(true);
                      }
                    }
                  ]
                : []),
              ...(localSongChordsSupported()
                ? [
                    {
                      label: "LocalChordsTitle",
                      hint:
                        Platform.OS === "android"
                          ? "LocalChordsAndroidAddHint"
                          : "LocalChordsAddHint",
                      icon: "music-note-search",
                      keepOpen: true,
                      onPress: () => {
                        setPreviewOnPC(false);
                        setSelectFragment(false);
                        setRecognizingChords(true);
                      }
                    },
                    {
                      label: "LocalChordsFragmentTitle",
                      hint: "LocalChordsFragmentHint",
                      icon: "content-cut",
                      keepOpen: true,
                      onPress: () => {
                        setPreviewOnPC(false);
                        setSelectFragment(true);
                        setRecognizingChords(true);
                      }
                    }
                  ]
                : []),
              ...(Platform.OS === "android"
                ? [
                    {
                      label: "AutofillRecognize",
                      hint: "AddSongRecognizeHint",
                      icon: "music-note-search",
                      keepOpen: false,
                      onPress: () =>
                        navigation.navigate("recognizeSong", {
                          mode: "auto",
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
      {loading && !songs.length && (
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
          keyExtractor={(item) => String(item.id)}
          style={styles.list}
          renderItem={renderSong}
          onEndReached={() => {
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
          }}
          onEndReachedThreshold={0.5}
          contentContainerStyle={styles.listContent}
          ListFooterComponent={
            loadingMore ? (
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
