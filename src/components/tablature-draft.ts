import { db } from "./database";
import { normalizeTablature, Tablature } from "./tablature";
import {
  normalizeTabPractice,
  TabPracticeSettings
} from "./tablature-practice";

export interface TablatureDraft {
  version: 1;
  tab: Tablature;
  savedTab: Tablature;
  song: { id: number; title: string } | null;
  practice?: TabPracticeSettings;
}

const PREFIX = "tablature-draft:";
const CHUNK_SIZE = 65536;
const CHUNKS_PER_INSERT = 4;
const CHUNKS_PER_READ = 8;
const KEYS_PER_DELETE = 128;
// The draft holds two scores, each with up to four tracks and expressive notes.
// Limit individual SQLite rows separately from the full document.
const MAX_CHUNKS = 1024;
const MAX_DRAFT_LENGTH = CHUNK_SIZE * MAX_CHUNKS;
const MAX_LEGACY_TITLE_LENGTH = CHUNK_SIZE * 16;
const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const invalid = () => new Error("TabDraftInvalid");

function normalizeDraft(value: unknown): TablatureDraft {
  if (!record(value) || value.version !== 1) throw invalid();
  const tab = normalizeTablature(value.tab);
  const savedTab =
    value.tab === value.savedTab ? tab : normalizeTablature(value.savedTab);
  if (!tab || !savedTab) throw invalid();
  const song = value.song;
  let link: TablatureDraft["song"] = null;
  if (song !== null) {
    if (
      !record(song) ||
      typeof song.id !== "number" ||
      !Number.isSafeInteger(song.id) ||
      song.id <= 0 ||
      typeof song.title !== "string" ||
      !song.title.trim() ||
      // This is an existing song's label, not a new title input. Legacy
      // libraries may exceed today's creation limit; retain their draft too.
      song.title.length > MAX_LEGACY_TITLE_LENGTH
    )
      throw invalid();
    link = { id: song.id, title: song.title };
  }
  return {
    version: 1,
    tab,
    savedTab,
    song: link,
    ...(value.practice === undefined
      ? {}
      : { practice: normalizeTabPractice(value.practice) })
  };
}

// Reads share the queue so a restore requested immediately after a flush sees
// that committed draft. A failed write must not block later saves or clearing.
let pending: Promise<void> = Promise.resolve();
// Only the ordered draft transactions change these keys. Compare against the
// last committed rows, never against an attempted or unreadable snapshot.
let committedRows: Map<string, string> | undefined;
function ordered<T>(operation: () => Promise<T>): Promise<T> {
  const result = pending.then(operation);
  pending = result.then(
    () => undefined,
    () => undefined
  );
  return result;
}

function decodeDraft(values: Map<string, string>): TablatureDraft | null {
  if (!values.size) return null;
  const metadata = values.get(`${PREFIX}meta`);
  if (!metadata) throw invalid();
  let header: unknown;
  try {
    header = JSON.parse(metadata);
  } catch {
    throw invalid();
  }
  if (
    !record(header) ||
    header.version !== 1 ||
    typeof header.parts !== "number" ||
    !Number.isInteger(header.parts) ||
    header.parts < 1 ||
    header.parts > MAX_CHUNKS ||
    typeof header.length !== "number" ||
    !Number.isInteger(header.length) ||
    header.length < 1 ||
    header.length > MAX_DRAFT_LENGTH ||
    values.size !== header.parts + 1
  )
    throw invalid();
  const chunks: string[] = [];
  for (let part = 0; part < header.parts; part++) {
    const chunk = values.get(`${PREFIX}${part}`);
    if (!chunk) throw invalid();
    chunks.push(chunk);
  }
  const text = chunks.join("");
  if (text.length !== header.length) throw invalid();
  try {
    return normalizeDraft(JSON.parse(text));
  } catch {
    throw invalid();
  }
}

export function readTablatureDraft(): Promise<TablatureDraft | null> {
  return ordered(
    () =>
      new Promise<TablatureDraft | null>((resolve, reject) => {
        committedRows = undefined;
        const values = new Map<string, string>();
        db.transaction(
          (tx) => {
            // Keep each native result small and all pages in one snapshot.
            const readPage = (after: string) =>
              tx.executeSql(
                "SELECT key, length(value) AS size, substr(value, 1, ?) AS value FROM settings WHERE key LIKE ? AND key > ? ORDER BY key LIMIT ?",
                [CHUNK_SIZE + 1, `${PREFIX}%`, after, CHUNKS_PER_READ],
                (_, result) => {
                  let lastKey = after;
                  for (let index = 0; index < result.rows.length; index++) {
                    const row = result.rows.item(index);
                    if (
                      typeof row.key !== "string" ||
                      typeof row.value !== "string" ||
                      typeof row.size !== "number" ||
                      row.size > CHUNK_SIZE ||
                      row.value.length > CHUNK_SIZE ||
                      values.size >= MAX_CHUNKS + 1
                    )
                      throw invalid();
                    values.set(row.key, row.value);
                    lastKey = row.key;
                  }
                  if (result.rows.length === CHUNKS_PER_READ) readPage(lastKey);
                }
              );
            readPage("");
          },
          reject,
          () => {
            try {
              const draft = decodeDraft(values);
              committedRows = values;
              resolve(draft);
            } catch (error) {
              reject(error);
            }
          }
        );
      })
  );
}

export async function writeTablatureDraft(
  draft: TablatureDraft | null
): Promise<void> {
  // Snapshot before queueing: a caller may continue editing this object while
  // an earlier SQLite transaction is still in flight.
  const text = draft === null ? null : JSON.stringify(normalizeDraft(draft));
  if (text && text.length > MAX_DRAFT_LENGTH) throw invalid();
  const rows = new Map<string, string>();
  if (text) {
    for (let start = 0; start < text.length; ) {
      let end = Math.min(text.length, start + CHUNK_SIZE);
      if (end < text.length && /[\uD800-\uDBFF]/.test(text[end - 1])) end--;
      rows.set(`${PREFIX}${rows.size}`, text.slice(start, end));
      start = end;
    }
    if (rows.size > MAX_CHUNKS) throw invalid();
    rows.set(
      `${PREFIX}meta`,
      JSON.stringify({ version: 1, parts: rows.size, length: text.length })
    );
  }
  return ordered(async () => {
    const previous = committedRows;
    const inserts = [...rows].filter(
      ([key, value]) => previous?.get(key) !== value
    );
    const deleteAll = !previous || draft === null;
    const deletes =
      previous && !deleteAll
        ? [...previous.keys()].filter((key) => !rows.has(key))
        : [];
    if (!deleteAll && !inserts.length && !deletes.length) return;
    await new Promise<void>((resolve, reject) =>
      db.transaction(
        (tx) => {
          if (deleteAll) {
            tx.executeSql("DELETE FROM settings WHERE key LIKE ?", [
              `${PREFIX}%`
            ]);
          }
          for (
            let first = 0;
            first < deletes.length;
            first += KEYS_PER_DELETE
          ) {
            const keys = deletes.slice(first, first + KEYS_PER_DELETE);
            tx.executeSql(
              `DELETE FROM settings WHERE key IN (${keys.map(() => "?").join(", ")})`,
              keys
            );
          }
          for (
            let first = 0;
            first < inserts.length;
            first += CHUNKS_PER_INSERT
          ) {
            const batch = inserts.slice(first, first + CHUNKS_PER_INSERT);
            tx.executeSql(
              `INSERT OR REPLACE INTO settings (key, value) VALUES ${batch.map(() => "(?, ?)").join(", ")}`,
              batch.flat()
            );
          }
        },
        reject,
        resolve
      )
    );
    committedRows = rows;
  });
}
