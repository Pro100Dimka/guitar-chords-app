import React, { useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  Keyboard,
  Pressable,
  StyleSheet,
  View
} from "react-native";
import { TextInput } from "../../components/fields/themed-text-input";
import { useTranslation } from "react-i18next";
import MaterialCommunityIcons from "react-native-vector-icons/MaterialCommunityIcons";
import { songFieldLimits } from "../../@interfaces";
import Text from "../../components/styled-text";
import type { Tablature } from "../../components/tablature";
import { tablatureHasEvents } from "../../components/tablature-tracks";
import type { TabPracticeSettings } from "../../components/tablature-practice";
import {
  getTablatureSong,
  listTablatureSongs,
  saveTablature,
  TAB_LIBRARY_PAGE_SIZE,
  type TablatureSong
} from "../../components/tablature-library";
import palette from "../../theme/palette";
import { Action, Sheet } from "../song/tools";

export interface TabSongLink {
  id: number;
  title: string;
}

export function TablatureLibrary({
  mode,
  tab,
  practice,
  song,
  onLoad,
  onSaved,
  onNew,
  onClose
}: {
  mode: "open" | "save";
  tab: Tablature;
  practice?: TabPracticeSettings;
  song: TabSongLink | null;
  onLoad: (
    song: TabSongLink,
    tab: Tablature,
    practice?: TabPracticeSettings
  ) => void;
  onSaved: (song: TabSongLink, tab: Tablature) => void;
  onNew: () => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [title, setTitle] = useState(song?.title ?? "");
  const [target, setTarget] = useState<number | undefined>(song?.id);
  const [choosing, setChoosing] = useState(mode === "open");
  const [search, setSearch] = useState("");
  // Retain only the last visible song of each preceding page, not its rows.
  const [cursors, setCursors] = useState<TablatureSong[]>([]);
  const page = cursors.length;
  const after = cursors.at(-1) ?? 0;
  const [reload, setReload] = useState(0);
  const [items, setItems] = useState<TablatureSong[]>([]);
  const hasNext = items.length > TAB_LIBRARY_PAGE_SIZE;
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [refreshing, setRefreshing] = useState(mode === "save" && !!song);
  const [refreshError, setRefreshError] = useState("");
  const [refreshRevision, setRefreshRevision] = useState(0);
  const [error, setError] = useState("");
  const [importError, setImportError] = useState("");
  const inFlight = useRef(false);
  const parsing = useRef<AbortController | null>(null);
  const mounted = useRef(true);
  const editedTitle = useRef(false);
  const lastSearch = useRef("");
  const linkedId = song?.id;
  const blocked = busy || refreshing;
  const refreshFailed = !!refreshError;
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      parsing.current?.abort();
    };
  }, []);

  useEffect(() => {
    if (mode !== "save" || linkedId === undefined) {
      setRefreshing(false);
      setRefreshError("");
      return;
    }
    let current = true;
    setRefreshing(true);
    setRefreshError("");
    setError("");
    void getTablatureSong(linkedId, "title")
      .then((found) => {
        if (!current) return;
        if (!found) throw new Error("SongMissing");
        if (!editedTitle.current) setTitle(found.title);
        setTarget(found.id);
      })
      .catch((failure) => {
        if (!current) return;
        const message =
          failure instanceof Error && failure.message === "SongMissing"
            ? "SongMissing"
            : "TabLoadFailed";
        setRefreshError(message);
        setError(message);
      })
      .finally(() => {
        if (current) setRefreshing(false);
      });
    return () => {
      current = false;
    };
  }, [linkedId, mode, refreshRevision]);

  useEffect(() => {
    if (!choosing) return;
    let current = true;
    setItems([]);
    setLoading(true);
    setError("");
    const load = () => {
      void listTablatureSongs(search, mode === "open", after, true)
        .then((rows) => {
          if (current) setItems(rows);
        })
        .catch(() => {
          if (current) setError("TabLoadFailed");
        })
        .finally(() => {
          if (current) setLoading(false);
        });
    };
    // Only typing needs a debounce. Opening, paging and retrying can read now.
    const typing = search !== lastSearch.current && search.length > 0;
    lastSearch.current = search;
    let timer: ReturnType<typeof setTimeout> | undefined;
    if (typing) timer = setTimeout(load, 150);
    else load();
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [choosing, mode, after, reload, search]);

  const importScore = async () => {
    if (inFlight.current) return;
    const { fileCanceled, readLibraryFile } =
      require("../../components/library-files") as typeof import("../../components/library-files");
    inFlight.current = true;
    Keyboard.dismiss();
    setBusy(true);
    setImportError("");
    try {
      const file = await readLibraryFile("score");
      if (!mounted.current) return;
      const { importMusicXmlAsync } =
        require("../../components/tablature-musicxml-import") as typeof import("../../components/tablature-musicxml-import");
      const controller = new AbortController();
      parsing.current = controller;
      const { title, tab } = await importMusicXmlAsync(
        file.text,
        file.name,
        controller.signal
      );
      if (!mounted.current || controller.signal.aborted) return;
      const id = await saveTablature({ title, tablature: tab });
      if (!mounted.current) return;
      setSearch("");
      setCursors([]);
      setReload((value) => value + 1);
      onLoad({ id, title }, tab);
    } catch (failure) {
      if (!mounted.current || fileCanceled(failure)) return;
      const code = failure instanceof Error ? failure.message : "";
      setImportError(
        code === "FileFormatError"
          ? "TabXmlFormat"
          : code === "FileTooLarge"
            ? "TabXmlTooLarge"
            : code === "TabXmlInvalid"
              ? code
              : "TabXmlReadFailed"
      );
    } finally {
      parsing.current = null;
      inFlight.current = false;
      if (mounted.current) setBusy(false);
    }
  };

  const select = async (id: number) => {
    if (inFlight.current || refreshing) return;
    inFlight.current = true;
    setBusy(true);
    setError("");
    try {
      const found = await getTablatureSong(id, "editor");
      if (!mounted.current) return;
      if (!found) throw new Error("SongMissing");
      if (mode === "open") {
        if (!found.tablature) throw new Error("TabLoadFailed");
        onLoad(found, found.tablature, found.practice);
      } else {
        const attach = () => {
          if (!mounted.current) return;
          editedTitle.current = false;
          setTitle(found.title);
          setTarget(found.id);
          setRefreshError("");
          setChoosing(false);
        };
        if (found.tablature && found.id !== song?.id)
          Alert.alert(t("TabTitle"), t("TabReplaceAttached"), [
            { text: t("Cancel"), style: "cancel" },
            { text: t("TabAttachSong"), onPress: attach }
          ]);
        else attach();
      }
    } catch (failure) {
      if (mounted.current)
        setError(
          failure instanceof Error && failure.message === "SongMissing"
            ? "SongMissing"
            : "TabLoadFailed"
        );
    } finally {
      inFlight.current = false;
      if (mounted.current) setBusy(false);
    }
  };
  const saveDisabled =
    blocked ||
    (refreshFailed && target !== undefined) ||
    !title.trim() ||
    !tablatureHasEvents(tab);
  const save = async () => {
    if (inFlight.current || saveDisabled) return;
    inFlight.current = true;
    setBusy(true);
    setError("");
    try {
      const id = await saveTablature({
        id: target,
        source: "editor",
        title,
        tablature: tab,
        ...(practice === undefined ? {} : { practice })
      });
      if (mounted.current) onSaved({ id, title: title.trim() }, tab);
    } catch (failure) {
      if (mounted.current)
        setError(
          failure instanceof Error && failure.message === "SongMissing"
            ? "SongMissing"
            : "TabSaveFailed"
        );
    } finally {
      inFlight.current = false;
      if (mounted.current) setBusy(false);
    }
  };

  return (
    <Sheet
      compact
      title={t(mode === "open" ? "TabOpen" : "TabSave")}
      onClose={() => {
        if (!inFlight.current) onClose();
      }}
    >
      {choosing ? (
        <>
          {mode === "open" ? (
            <View style={styles.actions}>
              <Action
                glass
                primary
                label={t("TabNew")}
                onPress={onNew}
                disabled={busy}
                style={styles.openAction}
              />
              <Action
                glass
                label={t("TabImportXml")}
                onPress={() => void importScore()}
                disabled={busy}
                style={styles.openAction}
              />
            </View>
          ) : (
            <Action
              glass
              label={t("Back")}
              onPress={() => {
                setChoosing(false);
                if (refreshError) setError(refreshError);
              }}
              disabled={busy}
            />
          )}
          {!!importError && (
            <Text accessibilityRole="alert" style={styles.hint}>
              {t(importError)}
            </Text>
          )}
          <TextInput
            style={styles.input}
            accessibilityLabel={t("Search")}
            placeholder={t("Search")}
            placeholderTextColor={palette.glass.muted}
            value={search}
            maxLength={songFieldLimits.title}
            returnKeyType="search"
            keyboardAppearance="dark"
            onSubmitEditing={Keyboard.dismiss}
            autoCorrect={false}
            editable={!blocked}
            onChangeText={(value) => {
              setSearch(value);
              setCursors([]);
            }}
          />
          {(loading || busy) && (
            <ActivityIndicator
              accessibilityLabel={t("TabLoading")}
              color={palette.glass.accent}
            />
          )}
          {!loading && !error && items.length === 0 && (
            <View style={styles.empty}>
              <MaterialCommunityIcons
                name="music-box-multiple-outline"
                size={32}
                color={palette.glass.accent}
              />
              <Text style={styles.emptyText}>
                {t(mode === "open" ? "TabNoSaved" : "TabNoSongs")}
              </Text>
            </View>
          )}
          {!loading &&
            !error &&
            items.slice(0, TAB_LIBRARY_PAGE_SIZE).map((item) => (
              <Pressable
                key={item.id}
                accessibilityRole="button"
                accessibilityLabel={
                  item.band_name
                    ? `${item.title} · ${item.band_name}`
                    : item.title
                }
                disabled={busy}
                onPress={() => void select(item.id)}
                style={styles.item}
              >
                <View style={styles.itemIcon}>
                  <MaterialCommunityIcons
                    name="music-note-eighth"
                    size={22}
                    color={palette.glass.accent}
                  />
                </View>
                <View style={styles.itemText}>
                  <Text numberOfLines={2} style={styles.itemTitle}>
                    {item.title}
                  </Text>
                  {!!item.band_name && (
                    <Text numberOfLines={1} style={styles.hint}>
                      {item.band_name}
                    </Text>
                  )}
                </View>
                <MaterialCommunityIcons
                  name="chevron-right"
                  size={20}
                  color={palette.glass.muted}
                />
              </Pressable>
            ))}
          {(page > 0 || hasNext) && (
            <View style={styles.actions}>
              <Action
                glass
                label={t("TabLibraryPrevious")}
                icon="chevron-left"
                disabled={page === 0 || busy || loading}
                onPress={() => setCursors(cursors.slice(0, -1))}
              />
              <Text style={styles.hint}>{page + 1}</Text>
              <Action
                glass
                label={t("TabLibraryNext")}
                icon="chevron-right"
                disabled={!hasNext || busy || loading}
                onPress={() => {
                  if (hasNext)
                    setCursors([...cursors, items[TAB_LIBRARY_PAGE_SIZE - 1]]);
                }}
              />
            </View>
          )}
        </>
      ) : (
        <>
          <Text style={styles.hint}>{t("TabSongTitle")}</Text>
          <TextInput
            testID="tab-library-title"
            accessibilityLabel={t("TabSongTitle")}
            placeholder={t("TabNewTitle")}
            placeholderTextColor={palette.glass.muted}
            style={styles.input}
            value={title}
            maxLength={songFieldLimits.title}
            onChangeText={(value) => {
              editedTitle.current = true;
              setTitle(value);
            }}
            editable={!blocked}
            keyboardAppearance="dark"
            returnKeyType="done"
            onSubmitEditing={Keyboard.dismiss}
          />
          <View style={styles.destinations}>
            {[
              {
                label: "TabSaveAsNew",
                icon: "plus-circle-outline",
                selected: target === undefined,
                onPress: () => {
                  setTarget(undefined);
                  setRefreshError("");
                  setError("");
                }
              },
              {
                label: "TabAttachSong",
                icon: "music-box-outline",
                selected: target !== undefined,
                onPress: () => {
                  setCursors([]);
                  setSearch("");
                  setChoosing(true);
                }
              }
            ].map((destination) => (
              <Pressable
                key={destination.label}
                accessibilityRole="button"
                accessibilityLabel={t(destination.label)}
                accessibilityState={{
                  selected: destination.selected,
                  disabled: blocked
                }}
                disabled={blocked}
                onPress={destination.onPress}
                style={[
                  styles.destination,
                  destination.selected && styles.destinationSelected
                ]}
              >
                <MaterialCommunityIcons
                  name={destination.icon}
                  size={23}
                  color={palette.glass.accent}
                />
                <Text style={styles.destinationLabel}>
                  {t(destination.label)}
                </Text>
              </Pressable>
            ))}
          </View>
          <Action
            glass
            primary
            label={t(
              refreshing ? "TabLoading" : busy ? "TabSaving" : "TabSave"
            )}
            disabled={saveDisabled}
            onPress={() => void save()}
          />
        </>
      )}
      {!!error && (
        <View style={styles.error}>
          <Text accessibilityRole="alert" style={styles.hint}>
            {t(error)}
          </Text>
          {(choosing || refreshFailed) && (
            <Action
              glass
              label={t("Retry")}
              disabled={blocked || loading}
              onPress={() => {
                if (choosing) setReload(reload + 1);
                else setRefreshRevision((value) => value + 1);
              }}
            />
          )}
        </View>
      )}
    </Sheet>
  );
}

const styles = StyleSheet.create({
  destinations: { flexDirection: "row", gap: 10 },
  destination: {
    flex: 1,
    minHeight: 60,
    padding: 10,
    flexDirection: "row",
    gap: 8,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: palette.glass.edge,
    backgroundColor: palette.glass.control,
    alignItems: "center",
    justifyContent: "center"
  },
  destinationSelected: {
    borderColor: palette.glass.accent,
    backgroundColor: palette.glass.cell
  },
  destinationLabel: {
    flex: 1,
    fontSize: 13,
    lineHeight: 18,
    color: palette.glass.ink,
    textAlign: "left"
  },
  input: {
    fontFamily: palette.typography.body,
    fontSize: 16,
    color: palette.glass.ink,
    backgroundColor: palette.glass.surface,
    borderColor: palette.glass.edge,
    borderWidth: 1,
    borderRadius: 12,
    padding: 12,
    minHeight: 48
  },
  hint: { color: palette.glass.muted, fontSize: 14 },
  empty: {
    alignItems: "center",
    paddingVertical: 24,
    paddingHorizontal: 12,
    gap: 12
  },
  emptyText: {
    color: palette.glass.muted,
    fontSize: 14,
    lineHeight: 21,
    textAlign: "center"
  },
  actions: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8
  },
  openAction: { flexGrow: 1 },
  item: {
    minHeight: 68,
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    backgroundColor: palette.glass.control,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: palette.glass.edge,
    padding: 12
  },
  itemIcon: {
    width: 40,
    height: 40,
    borderRadius: 12,
    backgroundColor: palette.glass.cell,
    alignItems: "center",
    justifyContent: "center"
  },
  itemText: { flex: 1 },
  itemTitle: {
    color: palette.glass.ink,
    fontSize: 16,
    lineHeight: 22
  },
  error: { gap: 8 }
});
