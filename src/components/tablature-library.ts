import { tablatureHasEvents } from "./tablature-tracks";
import { fitsSongRow, songFieldLimits } from "../@interfaces";
import { db } from "./database";
import { getAllItems } from "./database/crud";
import { afterSongFilter, songSearchFilter } from "./database/crud/query";
import {
  prepareTablatureForWrite,
  SongPreferences,
  suspendPreferenceSaving,
  usePreferences,
  writePreferences
} from "./preferences";
import {
  editorTablatureSnapshot,
  isTablaturePreview,
  normalizeTablature,
  Tablature,
  normalizedTablatureText
} from "./tablature";
import {
  normalizeTabPractice,
  TabPracticeSettings
} from "./tablature-practice";

export const TAB_LIBRARY_PAGE_SIZE = 30;
export interface TablatureSong {
  id: number;
  title: string;
  band_name?: string;
}

const validId = (id: number) => Number.isSafeInteger(id) && id > 0;

// Preference updates replace the songs object. Reuse the validated IDs
// across searches and pages without retaining previous library snapshots.
const tabIds = new WeakMap<Record<string, SongPreferences>, string>();
function tablatureIds() {
  const { songs } = usePreferences.getState();
  const cached = tabIds.get(songs);
  if (cached !== undefined) return cached;
  const ids: number[] = [];
  for (const key of Object.keys(songs)) {
    const id = Number(key);
    if (validId(id) && tablatureHasEvents(songs[key].tablature)) ids.push(id);
  }
  const result = ids.join(",");
  tabIds.set(songs, result);
  return result;
}

export async function listTablatureSongs(
  search = "",
  onlyTabs = true,
  start: number | Pick<TablatureSong, "title" | "id"> = 0,
  includeNext = false
): Promise<TablatureSong[]> {
  const filters: string[] = [];
  const args: (string | number)[] = [];
  const offset = typeof start === "number" ? start : 0;
  if (!Number.isSafeInteger(offset) || offset < 0)
    throw new Error("Invalid pagination");
  if (typeof start !== "number") {
    if (!start || !validId(start.id) || typeof start.title !== "string")
      throw new Error("Invalid pagination");
    filters.push(afterSongFilter);
    args.push(start.title, start.id);
  }
  const term = search.trim().toLowerCase();
  if (term) {
    filters.push(songSearchFilter);
    args.push(term);
  }
  if (onlyTabs) {
    const ids = tablatureIds();
    if (!ids) return [];
    filters.push(`s.id IN (${ids})`);
  }
  const where = filters.length ? ` WHERE ${filters.join(" AND ")}` : "";
  args.push(TAB_LIBRARY_PAGE_SIZE + (includeNext ? 1 : 0), offset);
  const rows: TablatureSong[] = [];
  await new Promise<void>((resolve, reject) =>
    db.transaction(
      (tx) =>
        tx.executeSql(
          `SELECT s.id, s.title, b.name AS band_name FROM songs s LEFT JOIN bands b ON s.band_id = b.id${where} ORDER BY s.title COLLATE NOCASE, s.id LIMIT ? OFFSET ?`,
          args,
          (_, result) => {
            for (let index = 0; index < result.rows.length; index++)
              rows.push(result.rows.item(index));
          }
        ),
      reject,
      resolve
    )
  );
  return rows;
}

export async function getTablatureSong(
  id: number,
  mode: "copy" | "editor" | "title" = "copy"
): Promise<
  | (TablatureSong & { tablature?: Tablature; practice?: TabPracticeSettings })
  | undefined
> {
  if (!validId(id)) throw new Error("SongMissing");
  const [song] = await getAllItems<TablatureSong>({
    tableName: "songs",
    fields: "songs.id, songs.title, bands.name AS band_name",
    joins: ["LEFT JOIN bands ON songs.band_id = bands.id"],
    filters: "songs.id = ?",
    parameters: [id],
    limit: 1
  });
  if (!song || mode === "title") return song;
  const settings = usePreferences.getState().songs[id];
  const score = settings?.tablature;
  // The editor replaces immutable snapshots on edit. Other callers still
  // receive an independent copy, and unvalidated input goes through parsing.
  return {
    ...song,
    tablature:
      mode === "editor" && score
        ? editorTablatureSnapshot(score)
        : normalizeTablature(score),
    ...(settings?.tabPractice === undefined
      ? {}
      : { practice: normalizeTabPractice(settings.tabPractice) })
  };
}

export async function refreshSongArrangement(
  id: number,
  originalContent: string,
  originalTab: Tablature,
  content: string,
  tablature: Tablature
) {
  const resume = suspendPreferenceSaving();
  let snapshot: SongPreferences | undefined;
  let persisted: SongPreferences | undefined;
  let committed = false;
  try {
    await new Promise<void>((resolve, reject) =>
      db.transaction(
        (tx) => {
          tx.executeSql(
            "UPDATE songs SET content = ? WHERE id = ? AND content = ?",
            [content, id, originalContent],
            (_, result) => {
              if (result.rowsAffected !== 1) throw new Error("SongMissing");
              const state = usePreferences.getState();
              snapshot = state.songs[id];
              if (snapshot?.tablature !== originalTab)
                throw new Error("SongChanged");
              persisted = { ...snapshot, tablature };
              writePreferences(tx, {
                ...state,
                songs: { ...state.songs, [id]: persisted }
              });
            }
          );
        },
        reject,
        resolve
      )
    );
    committed = true;
    // The screen can close before commit. Keep later user edits in the store.
    const { songs } = usePreferences.getState();
    const latest = songs[id];
    if (persisted && latest?.tablature === originalTab) {
      const updated =
        latest === snapshot ? persisted : { ...latest, tablature };
      usePreferences.setState({ songs: { ...songs, [id]: updated } });
    }
  } finally {
    resume(committed && persisted ? { [id]: persisted } : undefined);
  }
}

// Retain at most one generated preview. A save after a small edit can
// verify the previous text without formatting the previous score again.
let lastPreview = new WeakMap<Tablature, string>();

export async function saveTablature({
  id,
  title,
  tablature,
  source,
  practice
}: {
  id?: number;
  title: string;
  tablature: Tablature;
  /** Only the editor keeps its score immutable throughout the transaction. */
  source?: "editor";
  practice?: TabPracticeSettings;
}): Promise<number> {
  const prepared = prepareTablatureForWrite(tablature, source);
  const { tab } = prepared;
  if (!tablatureHasEvents(tab)) throw new Error("TablatureInvalid");
  const name = title.trim();
  if (!name) throw new Error("FieldRequired");
  if (name.length > songFieldLimits.title) throw new Error("FileTooLarge");
  if (id !== undefined && !validId(id)) throw new Error("SongMissing");
  // Existing lyrics are preserved, so only format an updated preview if the
  // row actually contains a generated one.
  const preview = () => {
    const cached = lastPreview.get(tab);
    if (cached !== undefined) return cached;
    const text = normalizedTablatureText(tab);
    if (text.length > songFieldLimits.content) throw new Error("FileTooLarge");
    lastPreview = new WeakMap([[tab, text]]);
    return text;
  };
  const resume = suspendPreferenceSaving();
  let savedId = id ?? 0;
  let persisted: Record<string, SongPreferences> | undefined;
  let committed = false;
  try {
    await new Promise<void>((resolve, reject) =>
      db.transaction(
        (tx) => {
          const savePreferences = (songId: number) => {
            savedId = songId;
            const state = usePreferences.getState();
            persisted = {
              [songId]: prepared.preferences({
                ...state.songs[songId],
                ...(practice === undefined ? {} : { tabPractice: practice })
              })
            };
            writePreferences(tx, {
              ...state,
              songs: { ...state.songs, ...persisted }
            });
          };
          if (id === undefined) {
            tx.executeSql(
              "INSERT INTO songs (title, content, band_id, youtube_music, youtobe_lesson, search_text_lower) VALUES (?, ?, ?, ?, ?, ?)",
              [name, preview(), null, "", "", name.toLowerCase()],
              (_, result) => savePreferences(result.insertId)
            );
            return;
          }
          tx.executeSql(
            "SELECT content, bands.name AS band_name, youtube_music, youtobe_lesson FROM songs LEFT JOIN bands ON bands.id = songs.band_id WHERE songs.id = ?",
            [id],
            (_, result) => {
              if (result.rows.length !== 1) throw new Error("SongMissing");
              const row = result.rows.item(0);
              const original = row.content as string;
              const previous = usePreferences.getState().songs[id]?.tablature;
              const content =
                previous &&
                ((original && lastPreview.get(previous) === original) ||
                  isTablaturePreview(original, previous))
                  ? preview()
                  : original;
              if (!fitsSongRow({ ...row, title: name, content }))
                throw new Error("FileTooLarge");
              tx.executeSql(
                "UPDATE songs SET title = ?, content = ?, search_text_lower = ? WHERE id = ?",
                [name, content, name.toLowerCase(), id],
                (_, update) => {
                  if (update.rowsAffected !== 1) throw new Error("SongMissing");
                  savePreferences(id);
                }
              );
            }
          );
        },
        reject,
        resolve
      )
    );
    committed = true;
    usePreferences.setState((state) => ({
      songs: {
        ...state.songs,
        [savedId]: resume.merge(savedId, persisted?.[savedId])
      }
    }));
    return savedId;
  } finally {
    resume(committed ? persisted : undefined);
  }
}
