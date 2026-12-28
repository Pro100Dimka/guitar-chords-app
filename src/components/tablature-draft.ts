import { db } from "./database";
import { backgroundTurn, cooperativeWork } from "./cooperative-work";
import {
  editorTablatureSnapshot,
  normalizeTablature,
  Tablature
} from "./tablature";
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
// Leave room for local edits without shifting the rest of a large draft.
const TARGET_SIZE = CHUNK_SIZE - 4096;
const MIN_SIZE = TARGET_SIZE - 4096;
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

function normalizeDraft(value: unknown, editor = false): TablatureDraft {
  if (!record(value) || value.version !== 1) throw invalid();
  const normalize = editor ? editorTablatureSnapshot : normalizeTablature;
  const tab = normalize(value.tab as Tablature);
  const savedTab =
    value.tab === value.savedTab ? tab : normalize(value.savedTab as Tablature);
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

const draftStart = '{"version":1,"tab":';
const savedField = ',"savedTab":';

// The validated score bounds the depth of this comparison, including
// techniques, tuplets and beat times. Never coerce malformed JSON fields.
function matchesSnapshot(input: unknown, snapshot: unknown): boolean {
  if (Object.is(input, snapshot)) return true;
  if (Array.isArray(snapshot)) {
    if (!Array.isArray(input) || input.length !== snapshot.length) return false;
    for (let i = 0; i < snapshot.length; i++) {
      if (!matchesSnapshot(input[i], snapshot[i])) return false;
    }
    return true;
  }
  if (!record(snapshot) || !record(input)) return false;
  const keys = Object.keys(snapshot);
  if (keys.length !== Object.keys(input).length) return false;
  for (const key of keys) {
    if (!matchesSnapshot(input[key], snapshot[key])) return false;
  }
  return true;
}

function shareEvents(input: unknown, part: Tablature) {
  if (
    !record(input) ||
    !part.rests ||
    !matchesSnapshot(input.rests, part.rests) ||
    !matchesSnapshot(input.notes, part.notes)
  )
    return false;
  input.notes = part.notes;
  input.rests = part.rests;
  return true;
}

// The writer emits the two scores consecutively. Parse each complete JSON
// value independently so the first raw note array can be released early.
// Other field orders and older documents use the full JSON parser.
async function decodeScores(text: string): Promise<TablatureDraft | undefined> {
  if (!text.startsWith(draftStart)) return;
  const split = text.indexOf(savedField, draftStart.length);
  if (split < 0) return;
  const from = split + savedField.length;
  const end = text.indexOf(',"song":', from);
  if (end < 0) return;
  const metadata: unknown = JSON.parse("{" + text.slice(end + 1));
  if (
    !record(metadata) ||
    "version" in metadata ||
    "tab" in metadata ||
    "savedTab" in metadata
  )
    return;
  const working = text.slice(draftStart.length, split);
  const saved = text.slice(from, end);
  const checkpoint = cooperativeWork(backgroundTurn, 256);
  const parseScore = async (source: string) => {
    const score: unknown = JSON.parse(source);
    if (!record(score)) throw invalid();
    const pause = checkpoint();
    if (pause) await pause;
    return score;
  };
  const tab = normalizeTablature(await parseScore(working));
  if (!tab) throw invalid();
  let savedTab = tab;
  if (saved !== working) {
    await backgroundTurn();
    const input = await parseScore(saved);
    if (tab.grid && matchesSnapshot(input.grid, tab.grid))
      input.grid = tab.grid;
    let shared = shareEvents(input, tab);
    if (tab.tracks && Array.isArray(input.tracks)) {
      for (const [index, track] of tab.tracks.entries()) {
        const pause = checkpoint();
        if (pause) await pause;
        if (shareEvents(input.tracks[index], track)) shared = true;
      }
    }
    const pause = checkpoint();
    if (pause) await pause;
    const original = normalizeTablature(input, shared ? tab : undefined);
    if (!original) throw invalid();
    savedTab = original;
  }
  return normalizeDraft({ version: 1, tab, savedTab, ...metadata }, true);
}

async function decodeDraft(
  values: Map<string, string>
): Promise<TablatureDraft | null> {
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
  if (text.length > CHUNK_SIZE) {
    await backgroundTurn();
    try {
      const draft = await decodeScores(text);
      if (draft) return draft;
    } catch (error) {
      // A nested field can resemble a boundary in a noncanonical document.
      if (!(error instanceof SyntaxError)) throw error;
    }
  }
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
            // Match the NOCASE index for both the range and the order. Skip
            // only the exact previous key, so a differently cased duplicate
            // cannot hide on a page boundary and bypass draft validation.
            // Bound the transfer in bytes before crossing the bridge. Each
            // UTF-16 unit takes at most three UTF-8 bytes. Check the exact
            // JS length below without also scanning and slicing it in SQL.
            const readPage = (after: string) =>
              tx.executeSql(
                "SELECT key, CASE WHEN length(CAST(value AS BLOB)) <= ? THEN value END AS value FROM settings WHERE key COLLATE NOCASE >= ? AND key COLLATE NOCASE < ? AND key <> ? ORDER BY key COLLATE NOCASE LIMIT ?",
                [
                  CHUNK_SIZE * 3,
                  after || PREFIX,
                  "tablature-draft;",
                  after,
                  CHUNKS_PER_READ
                ],
                (_, result) => {
                  let lastKey = after;
                  for (let index = 0; index < result.rows.length; index++) {
                    const row = result.rows.item(index);
                    if (
                      typeof row.key !== "string" ||
                      values.has(row.key) ||
                      typeof row.value !== "string" ||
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
            void decodeDraft(values).then((draft) => {
              committedRows = values;
              resolve(draft);
            }, reject);
          }
        );
      })
  );
}

// Keep at most the current baseline in the editor session. Undo history
// must not retain an encoded copy of each intermediate score.
export interface DraftBaseline {
  current?: { score: Tablature; text: string };
}

function encodeDraft(draft: TablatureDraft, baseline?: DraftBaseline) {
  const normalized = normalizeDraft(draft, !!baseline);
  if (!baseline) return [JSON.stringify(normalized)];
  const { tab, savedTab, song, practice } = normalized;
  if (baseline.current?.score !== savedTab) {
    baseline.current = { score: savedTab, text: JSON.stringify(savedTab) };
  }
  const saved = baseline.current.text;
  const current = tab === savedTab ? saved : JSON.stringify(tab);
  const metadata = JSON.stringify({ song, practice });
  return [draftStart, current, savedField, saved, ",", metadata.slice(1)];
}

function draftRows(parts: string[], previous?: Map<string, string>) {
  const rows = new Map<string, string>();
  if (!parts.length) return rows;
  const length = parts.reduce((sum, text) => sum + text.length, 0);
  if (length > MAX_DRAFT_LENGTH) throw invalid();
  // Keep the original full capacity near the document limit.
  const compact = length <= CHUNK_SIZE || length > MIN_SIZE * MAX_CHUNKS;
  const target = compact ? CHUNK_SIZE : TARGET_SIZE;
  const meta = `${PREFIX}meta`;
  const header = previous?.get(meta);
  let delta = header && !compact ? length - JSON.parse(header).length : 0;
  let part = 0;
  let start = 0;
  // Read across the two scores without joining them into a second document.
  const slice = (width: number) => {
    let text = "";
    for (let i = part; i < parts.length && text.length < width; i++) {
      const offset = i === part ? start : 0;
      text += parts[i].slice(offset, offset + width - text.length);
    }
    return text;
  };
  while (part < parts.length) {
    const key = `${PREFIX}${rows.size}`;
    const old = compact ? undefined : previous?.get(key);
    const width = old && old.length > MIN_SIZE ? old.length : target;
    let chunk = slice(width);
    // Absorb a single insertion/deletion at the first changed row. All
    // following rows still undergo a full content comparison before commit.
    if (delta && chunk !== old) {
      const adjusted = width + delta;
      if (old && adjusted > MIN_SIZE && adjusted <= CHUNK_SIZE)
        chunk = slice(adjusted);
      else if (width !== target) chunk = slice(target);
      delta = 0;
    }
    if (/[\uD800-\uDBFF]/.test(chunk[chunk.length - 1]))
      chunk = chunk.slice(0, -1);
    rows.set(key, chunk);
    start += chunk.length;
    while (part < parts.length && start >= parts[part].length) {
      start -= parts[part].length;
      part++;
    }
  }
  if (rows.size > MAX_CHUNKS) throw invalid();
  rows.set(meta, JSON.stringify({ version: 1, parts: rows.size, length }));
  return rows;
}

export async function writeTablatureDraft(
  draft: TablatureDraft | null,
  baseline?: DraftBaseline
): Promise<void> {
  // Snapshot before queueing: a caller may continue editing this object while
  // an earlier SQLite transaction is still in flight.
  const parts = draft === null ? [] : encodeDraft(draft, baseline);
  return ordered(async () => {
    const previous = committedRows;
    if (draft === null && previous?.size === 0) return;
    const rows = draftRows(parts, previous);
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
