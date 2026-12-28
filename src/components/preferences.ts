import { isCatalogPage } from "./song-autofill/catalog-page";
import { chordPattern } from "./chord-theory";
import { trackRecentEdit } from "./recent-song-ids";
import { backgroundTurn, cooperativeWork } from "./cooperative-work";
import {
  defaultMetronome,
  normalizeMetronome,
  type MetronomeSettings
} from "./metronome-settings";
import { guitarTunings, standardTuning } from "../screens/tuner/tunings";
import {
  MAX_GUITAR_ZOOM,
  MIN_GUITAR_ZOOM
} from "../screens/tuner/guitar-layout";
import { create } from "zustand";
import type { SQLTransaction } from "react-native-sqlite-2";
import { db } from "./database";
import { getAllItems } from "./database/crud";
import {
  editorTablatureSnapshot,
  normalizedTablatureText,
  normalizeTablature,
  Tablature
} from "./tablature";
import { tablatureHasEvents } from "./tablature-tracks";
import { rhythms, MAX_RHYTHM_STEPS } from "../screens/song/rhythms";
import {
  normalizeTabPractice,
  TabPracticeSettings
} from "./tablature-practice";

export interface SongPreferences {
  chordTiming?: { tempo: number; cues: { chord: string; beats: number }[] };
  accompaniment?: "tabs" | "pattern";
  playOnLineSelect?: boolean;
  tablature?: Tablature;
  tabPractice?: TabPracticeSettings;
  backupId?: string;
  cover?: string;
  sourceTuning?: string;
  contentSource?: { name: string; url: string; credit?: string };
  fontSize: number;
  transpose: number;
  capo: number;
  speed: number;
  position: number;
  favorite: boolean;
  opened: number;
  shapes: Record<string, number>;
  strum: string;
  strumMeter: 2 | 3 | 4;
  strumDivision: number;
  strumPreset: string;
  tempo: number;
  rhythmSections: Record<string, SongRhythm>;
}
export type SongRhythm = Pick<
  SongPreferences,
  "strum" | "strumMeter" | "strumDivision" | "strumPreset"
> & { strumPhaseBeats?: number };
export const defaultSongPreferences: SongPreferences = {
  playOnLineSelect: true,
  fontSize: 20,
  transpose: 0,
  capo: 0,
  speed: 18,
  position: 0,
  favorite: false,
  opened: 0,
  shapes: {},
  strum: "",
  strumMeter: 4,
  strumDivision: 2,
  strumPreset: "",
  rhythmSections: {},
  tempo: 80
};
interface Preferences {
  instrument: string;
  tuning: string;
  customTuning: number[];
  tunerSound: boolean;
  guitarHaptics: boolean;
  guitarHapticStrength: number;
  guitarTension: number;
  guitarSensitivity: number;
  lyricsCloudConsent: number;
  modalAnalysis: "ask" | "device" | "cloud";
  modalInstall: string;
  controlCenterTipSeen: boolean;
  tunerReference: number;
  tunerSpectrum: boolean;
  playGuitarZoom: number;
  metronome: MetronomeSettings;
  chromaticOctave: number | null;
  autoDetect: boolean;
  stringIndex: number;
  tab: string;
  songs: Record<string, SongPreferences>;
}
interface PreferencesStore extends Preferences {
  saveError: boolean;
  update: (patch: Partial<Omit<Preferences, "songs">>) => void;
  updateSong: (id: number, patch: Partial<SongPreferences>) => void;
  removeSong: (id: number) => void;
}
let pending: ReturnType<typeof setTimeout> | undefined;
// Only explicit edits made while a transaction is pending override its result.
// Publishing an earlier commit must not count as a new edit.
const pendingEdits = new Set<Map<number, Partial<SongPreferences>>>();
let saving: Promise<void> | undefined;
let revision = 0;
let savedRevision = 0;
let recoveryKey: string | undefined;
let savedSongs: Record<string, SongPreferences> = {};
// Only local edits descended from the committed snapshot have a known delta.
// Imported libraries fall back to a full comparison.
let editedIds = new WeakMap<Preferences["songs"], Set<string>>();
function markSongsSaved(
  songs: Preferences["songs"],
  latest?: Preferences["songs"]
) {
  // Local edits share a set until commit. If both snapshots belong to that
  // chain, it also covers changes made while SQLite was writing. The next
  // comparison skips IDs whose song was already committed.
  const ids = latest && latest !== songs ? editedIds.get(latest) : undefined;
  const sameChain = songs === savedSongs || editedIds.get(songs) === ids;
  savedSongs = songs;
  editedIds = new WeakMap();
  if (latest && ids && sameChain) editedIds.set(latest, ids);
}
function trackSongEdit(
  previous: Preferences["songs"],
  songs: Preferences["songs"],
  id: number
) {
  trackRecentEdit(previous, songs, id);
  const ids =
    previous === savedSongs ? new Set<string>() : editedIds.get(previous);
  if (ids) {
    ids.add(String(id));
    editedIds.set(songs, ids);
  }
  return { songs };
}
const committedSongParts = new Map<string, string[]>();
// The existing four-entry commit cache owns the lifetime of these prefixes.
const scoreByParts = new WeakMap<string[], ReturnType<typeof scoreChunks>>();
const loadedScores = new WeakSet<Tablature>();
let serializedTab: ReturnType<typeof scoreChunks> | undefined;
const defaultGuitarFeel = {
  guitarHaptics: true,
  guitarHapticStrength: 0.85,
  guitarTension: 1,
  guitarSensitivity: 1
};

function mergeSongEdits(
  previous: Partial<SongPreferences> | undefined,
  patch: Partial<SongPreferences>
) {
  const merged = { ...previous, ...patch };
  if (
    previous?.tablature?.unmetered &&
    patch.tempo !== undefined &&
    !("tablature" in patch) &&
    patch.tempo !== previous.tempo &&
    Number.isFinite(patch.tempo) &&
    patch.tempo >= 40 &&
    patch.tempo <= 200
  )
    merged.tablature = { ...previous.tablature, tempo: patch.tempo };
  return merged;
}

export const usePreferences = create<PreferencesStore>((set, get) => ({
  instrument: "guitar",
  tuning: "standard",
  customTuning: standardTuning,
  tunerSound: true,
  ...defaultGuitarFeel,
  lyricsCloudConsent: 0,
  modalAnalysis: "ask",
  modalInstall: "",
  controlCenterTipSeen: false,
  tunerReference: 440,
  tunerSpectrum: false,
  playGuitarZoom: 1,
  metronome: defaultMetronome,
  chromaticOctave: null,
  autoDetect: true,
  stringIndex: 0,
  tab: "play",
  songs: {},
  saveError: false,
  update: (patch) => {
    const state = get();
    if (
      Object.entries(patch).every(([key, value]) =>
        Object.is(state[key as keyof Preferences], value)
      )
    )
      return;
    set(patch);
    scheduleSave();
  },
  removeSong: (id) => {
    if (get().songs[id] === undefined) return;
    for (const edits of pendingEdits) edits.delete(id);
    set((state) => {
      const songs = { ...state.songs };
      delete songs[id];
      return trackSongEdit(state.songs, songs, id);
    });
    scheduleSave();
  },
  updateSong: (id, patch) => {
    if (!Number.isSafeInteger(id) || id <= 0) return;
    const previous = get().songs[id];
    if (
      previous &&
      Object.entries(patch).every(([key, value]) =>
        Object.is(previous[key as keyof SongPreferences], value)
      )
    )
      return;
    // A tempo edit must follow the score being committed. Only carry notes
    // into the queue if the user explicitly edited them during the save.
    for (const edits of pendingEdits)
      edits.set(id, mergeSongEdits(edits.get(id), patch));
    set((state) => {
      const songs = {
        ...state.songs,
        [id]: { ...defaultSongPreferences, ...mergeSongEdits(previous, patch) }
      };
      return trackSongEdit(state.songs, songs, id);
    });
    scheduleSave();
  }
}));
function scheduleSave() {
  revision++;
  if (pending !== undefined) clearTimeout(pending);
  pending = setTimeout(flushPreferences, 250);
}
// Song transactions publish their SQLite and in-memory changes separately.
// Ordinary preference edits don't invalidate a read of the song rows.
let libraryRevision = 0;
export function stableLibraryRevision() {
  return pendingEdits.size ? undefined : libraryRevision;
}
export function suspendPreferenceSaving() {
  flushPreferences();
  const edits = new Map<number, Partial<SongPreferences>>();
  pendingEdits.add(edits);
  const resume = (persistedSongs?: Record<string, SongPreferences>) => {
    if (persistedSongs) markSongsSaved({ ...savedSongs, ...persistedSongs });
    committedSongParts.clear();
    pendingEdits.delete(edits);
    libraryRevision++;
    flushPreferences();
  };
  // The committed snapshot is already normalized. Keep later edits intact
  // until the next save validates them, just as updateSong does.
  resume.merge = (id: number, persisted?: SongPreferences): SongPreferences => {
    // The next transaction detects changes by identity. Publishing a copy
    // here would rewrite every previously saved score on subsequent saves.
    const patch = edits.get(id);
    if (persisted && !patch) return persisted;
    return {
      ...defaultSongPreferences,
      ...mergeSongEdits(persisted, patch ?? {})
    };
  };
  return resume;
}
export function flushPreferences(retry = false) {
  // A read error alone is not a pending edit. An explicit retry requests
  // a save even if the user has not changed any settings yet.
  if (
    retry &&
    revision === savedRevision &&
    usePreferences.getState().saveError
  )
    revision++;
  if (pendingEdits.size) return Promise.resolve();
  if (saving) return saving;
  if (pending !== undefined) clearTimeout(pending);
  pending = undefined;
  if (revision === savedRevision) return Promise.resolve();
  const state = usePreferences.getState();
  const savingRevision = revision;
  let finish!: () => void;
  const result = new Promise<void>((resolve) => {
    finish = resolve;
  });
  saving = result;
  const changedParts = new Map<string, string[]>();
  const failed = () => {
    if (saving !== result) return;
    saving = undefined;
    usePreferences.setState({ saveError: true });
    // A newer edit may have already used up its debounce while this write ran.
    if (savingRevision !== revision) void flushPreferences().then(finish);
    else finish();
  };
  try {
    db.transaction(preparePreferenceWrite(state, changedParts), failed, () => {
      if (saving !== result) return;
      saving = undefined;
      savedRevision = savingRevision;
      recoveryKey = undefined;
      markSongsSaved(state.songs, usePreferences.getState().songs);
      // Use chunks as a baseline only after SQLite has committed them.
      for (const [id, parts] of changedParts) {
        committedSongParts.delete(id);
        if (parts.length) committedSongParts.set(id, parts);
      }
      while (committedSongParts.size > 4)
        committedSongParts.delete(committedSongParts.keys().next().value!);
      if (savingRevision === revision) {
        usePreferences.setState({ saveError: false });
        finish();
      } else void flushPreferences().then(finish);
    });
  } catch {
    failed();
  }
  return result;
}
export function writePreferences(tx: SQLTransaction, state: Preferences) {
  preparePreferenceWrite(state)(tx);
}

// The preview and the SQLite transaction must refer to the same snapshot,
// even if editing continues while the insert is pending.
export function prepareTablatureForWrite(value: Tablature, source?: "editor") {
  const tab =
    source === "editor"
      ? editorTablatureSnapshot(value)
      : normalizeTablature(value);
  if (!tab) throw new Error("TablatureInvalid");
  return {
    tab,
    preferences: (metadata: Partial<SongPreferences>) =>
      checkedSongForWrite(metadata, tab)
  };
}

function splitSongText(text: string, parts: string[] = []) {
  for (let start = 0; start < text.length; ) {
    let end = Math.min(text.length, start + 65536);
    if (end < text.length && /[\uD800-\uDBFF]/.test(text[end - 1])) end--;
    parts.push(text.slice(start, end));
    start = end;
  }
  return parts;
}

function scoreChunks(tab: Tablature, normalized = tab) {
  const parts = splitSongText(`{"tablature":${JSON.stringify(normalized)},`);
  const tail = parts.pop()!;
  return { tab, parts, tail };
}

function songPreferenceParts(song: SongPreferences, previous?: string[]) {
  const metadata = JSON.stringify(
    songPreferencesForWrite({ ...song, tablature: undefined })
  );
  const score = song.tablature;
  if (score === undefined) return splitSongText(metadata);
  const cached = previous && scoreByParts.get(previous);
  if (cached?.tab === score) serializedTab = cached;
  if (serializedTab?.tab !== score) {
    // Loaded snapshots already passed validation. Reuse their notes and
    // rests while checking the surrounding metadata and timing as usual.
    const tab = normalizeTablature(
      score,
      loadedScores.has(score) ? score : undefined
    );
    if (!tab) throw new Error("TablatureInvalid");
    serializedTab = scoreChunks(score, tab);
  }
  // Only the last score chunk shares space with mutable reading settings.
  const parts = splitSongText(
    serializedTab.tail + metadata.slice(1),
    serializedTab.parts.slice()
  );
  scoreByParts.set(parts, serializedTab);
  return parts;
}

// WebSQL invokes the transaction body asynchronously. Validate the snapshot
// before enqueueing it so serialization errors reach the caller.
export function preparePreferenceWrite(
  state: Preferences,
  changedParts?: Map<string, string[]>
) {
  const { songs } = state;
  const changes = new Map<string, string[]>();
  const ids = changedParts && editedIds.get(songs);
  const candidates = ids && Array.from(ids);
  if (songs !== savedSongs)
    for (const id of candidates ?? Object.keys(songs)) {
      if (id in songs && savedSongs[id] !== songs[id])
        changes.set(
          id,
          songPreferenceParts(
            songs[id],
            changedParts && committedSongParts.get(id)
          )
        );
    }
  return (tx: SQLTransaction) => {
    // Import and editor transactions can replace rows outside the save queue.
    if (!changedParts) committedSongParts.clear();
    writePreferenceRows(tx, state, changes, changedParts, candidates);
  };
}

function writePreferenceRows(
  tx: SQLTransaction,
  state: Preferences,
  changes: Map<string, string[]>,
  changedParts?: Map<string, string[]>,
  candidates?: string[]
) {
  const { songs } = state;
  const settings = Object.fromEntries(
    Object.entries(state).filter(
      ([key, value]) =>
        !["songs", "saveError"].includes(key) && typeof value !== "function"
    )
  );
  // Keep the unreadable document in SQLite, including any legacy songs.
  // Editor/import transactions can reach this write before the save queue.
  if (recoveryKey)
    tx.executeSql(
      "UPDATE settings SET key = ? WHERE key = 'experience' AND NOT EXISTS (SELECT 1 FROM settings WHERE key = ?)",
      [recoveryKey, recoveryKey]
    );
  // Check the actual row inside this transaction. Imports and recovery can
  // replace it independently of the last successful preference flush.
  tx.executeSql(
    "INSERT OR REPLACE INTO settings (key, value) " +
      "SELECT k, v FROM (SELECT ? AS k, ? AS v) " +
      "WHERE NOT EXISTS (SELECT 1 FROM settings WHERE key = k AND value = v)",
    ["experience", JSON.stringify(settings)]
  );
  if (songs === savedSongs) return;
  writeSongChanges(tx, changes, changedParts);
  for (const id of candidates ?? Object.keys(savedSongs)) {
    if (!(id in songs) && id in savedSongs) {
      tx.executeSql("DELETE FROM settings WHERE key LIKE ?", [`song:${id}:%`]);
      changedParts?.set(id, []);
    }
  }
}

function writeSongChanges(
  tx: SQLTransaction,
  changes: Map<string, string[]>,
  changedParts?: Map<string, string[]>
) {
  for (const [id, parts] of changes) {
    const previous = changedParts && committedSongParts.get(id);
    if (!previous)
      tx.executeSql("DELETE FROM settings WHERE key LIKE ?", [`song:${id}:%`]);
    for (let part = 0; part < parts.length; part++) {
      const value = parts[part];
      if (previous?.[part] !== value)
        tx.executeSql(
          "INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)",
          [`song:${id}:${part}`, value]
        );
    }
    for (let part = parts.length; part < (previous?.length ?? 0); part++)
      tx.executeSql("DELETE FROM settings WHERE key = ?", [
        `song:${id}:${part}`
      ]);
    changedParts?.set(id, parts);
  }
}
const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const number = (value: unknown, fallback: number, min: number, max: number) =>
  typeof value === "number" && Number.isFinite(value)
    ? Math.max(min, Math.min(max, value))
    : fallback;
function normalizeChordTiming(value: unknown): SongPreferences["chordTiming"] {
  if (
    !record(value) ||
    typeof value.tempo !== "number" ||
    !Number.isFinite(value.tempo) ||
    value.tempo < 30 ||
    value.tempo > 300 ||
    !Array.isArray(value.cues) ||
    value.cues.length > 15000
  )
    return;
  // Array.every skips holes, which JSON would persist as invalid null cues.
  for (const cue of value.cues as unknown[]) {
    if (
      !record(cue) ||
      typeof cue.chord !== "string" ||
      !(
        /^[A-G][#b]?[a-z0-9]{0,8}$/.test(cue.chord) ||
        (cue.chord !== "N" && chordPattern.test(cue.chord))
      ) ||
      typeof cue.beats !== "number" ||
      !Number.isFinite(cue.beats) ||
      cue.beats <= 0 ||
      // A cue can span the full 900-second recording at up to 300 BPM.
      cue.beats > (900 * 300) / 60
    )
      return;
  }
  return { tempo: value.tempo, cues: value.cues };
}

export function normalizeSongPreferences(value: unknown): SongPreferences {
  const song = record(value) ? value : {};
  return normalizeSongFields(song, normalizeTablature(song.tablature));
}

function normalizeSongFields(
  song: Record<string, unknown>,
  tablature: Tablature | undefined
): SongPreferences {
  const source = record(song.contentSource) ? song.contentSource : undefined;
  const shapes: Record<string, number> = {};
  const savedShapes = song.shapes;
  if (record(savedShapes))
    for (const chord of Object.keys(savedShapes)) {
      const index = savedShapes[chord];
      if (
        typeof index === "number" &&
        Number.isInteger(index) &&
        index >= 0 &&
        index < 256
      )
        shapes[chord] = index;
    }
  const sections = song.rhythmSections;
  const rhythmSections: Record<string, SongRhythm> = {};
  if (record(sections)) {
    let count = 0;
    for (const key of Object.keys(sections)) {
      if (!key || key.length > 100) continue;
      const value = normalizeRhythm(sections[key]);
      // Preserve arbitrary section names as data, including "__proto__".
      if (key === "__proto__")
        Object.defineProperty(rhythmSections, key, {
          value,
          enumerable: true,
          writable: true,
          configurable: true
        });
      else rhythmSections[key] = value;
      if (++count === 128) break;
    }
  }
  return {
    tablature,
    chordTiming: normalizeChordTiming(song.chordTiming),
    playOnLineSelect: song.playOnLineSelect !== false,
    accompaniment:
      song.accompaniment === "tabs" || song.accompaniment === "pattern"
        ? song.accompaniment
        : undefined,
    tabPractice:
      song.tabPractice === undefined
        ? undefined
        : normalizeTabPractice(song.tabPractice),
    backupId:
      typeof song.backupId === "string" &&
      /^[a-zA-Z0-9:-]{1,100}$/.test(song.backupId)
        ? song.backupId
        : undefined,
    sourceTuning:
      typeof song.sourceTuning === "string"
        ? song.sourceTuning.slice(0, 100)
        : undefined,
    contentSource:
      typeof source?.name === "string" &&
      typeof source.url === "string" &&
      source.url.length < 1000 &&
      knownSongSource(source.name, source.url)
        ? {
            name: source.name,
            url: source.url,
            ...(typeof source.credit === "string" &&
            source.credit.length <= 2000
              ? { credit: source.credit }
              : {})
          }
        : undefined,
    cover:
      typeof song.cover === "string" &&
      song.cover.startsWith("data:image/jpeg;base64,") &&
      song.cover.length <= 300000
        ? song.cover
        : "",
    fontSize: number(song.fontSize, 20, 16, 32),
    transpose: Math.round(number(song.transpose, 0, -11, 11)),
    capo: Math.round(number(song.capo, 0, 0, 12)),
    speed: number(song.speed, 18, 4, 60),
    position: number(song.position, 0, 0, 1000000),
    favorite: song.favorite === true,
    opened: number(song.opened, 0, 0, Number.MAX_SAFE_INTEGER),
    shapes,
    ...normalizeRhythm(song),
    rhythmSections,
    tempo: tablature?.unmetered
      ? tablature.tempo
      : number(song.tempo, 80, 30, 300)
  };
}

export function normalizeRhythm(value: unknown): SongRhythm {
  const rhythm = record(value) ? value : {};
  let strum =
    typeof rhythm.strum === "string" && rhythm.strum
      ? rhythm.strum.replace(/[^DUXBA1-6-]/g, "").slice(0, MAX_RHYTHM_STEPS)
      : "";
  const updatedPreset =
    rhythm.strumPreset === "nine"
      ? rhythms.find(
          (preset) =>
            ["nine", "nine-alt"].includes(preset.id) &&
            (preset.pattern === strum ||
              (preset.id === "nine" &&
                ["D-DU-UD-D-DU--D-", "D-U-D--U-U-U-DUD"].includes(strum)))
        )
      : undefined;
  strum = updatedPreset?.pattern ?? strum;
  const division = rhythm.strumDivision;
  const numericDivision =
    typeof division === "number" || typeof division === "string"
      ? Number(division)
      : NaN;
  const meter = rhythm.strumMeter;
  return {
    strum,
    strumMeter: meter === 2 || meter === 3 ? meter : 4,
    strumDivision:
      updatedPreset?.division ??
      (numericDivision === 3 || numericDivision === 4 ? numericDivision : 2),
    strumPreset:
      updatedPreset?.id ??
      (typeof rhythm.strumPreset === "string"
        ? rhythm.strumPreset.slice(0, 32)
        : ""),
    ...(typeof rhythm.strumPhaseBeats === "number" &&
      Number.isFinite(rhythm.strumPhaseBeats) &&
      Math.abs(rhythm.strumPhaseBeats) <= 3600 && {
        strumPhaseBeats: rhythm.strumPhaseBeats
      })
  };
}
// A missing optional field is valid. Losing a stored arrangement or its
// identity during normalization would make the next write irreversible.
export function lostArrangementData(
  stored: Record<string, unknown> | undefined,
  song: SongPreferences
) {
  return (
    (stored?.backupId !== undefined && !song.backupId) ||
    (stored?.chordTiming !== undefined && !song.chordTiming) ||
    (stored?.tablature !== undefined && !song.tablature)
  );
}

export function songPreferencesForWrite(value: Partial<SongPreferences>) {
  return checkedSongForWrite(value, normalizeTablature(value.tablature));
}

function checkedSongForWrite(
  value: Partial<SongPreferences>,
  tab: Tablature | undefined
) {
  if (value.tablature !== undefined && !tab)
    throw new Error("TablatureInvalid");
  const song = normalizeSongFields(value, tab);
  if (lostArrangementData(value, song))
    throw new Error("SongPreferencesInvalid");
  if (tab && serializedTab?.tab !== tab) serializedTab = scoreChunks(tab);
  return song;
}

function readSavedSong(value: unknown): SongPreferences {
  try {
    if (!record(value)) throw new Error("PreferenceReadFailed");
    const song = normalizeSongPreferences(value);
    if (lostArrangementData(value, song))
      throw new Error("PreferenceReadFailed");
    if (song.tablature) loadedScores.add(song.tablature);
    return song;
  } catch {
    usePreferences.setState({ saveError: true });
    throw new Error("PreferenceReadFailed");
  }
}
export async function loadPreferences() {
  // Most installations fit in one read. Keep offsets in SQLite characters
  // for legacy documents containing non-BMP text.
  const [first] = await getAllItems<{ length: number; value: string }>({
    tableName: "settings",
    fields: "length(value) AS length, substr(value, 1, 65536) AS value",
    filters: "key = ?",
    parameters: ["experience"]
  });
  let text = first?.value ?? "";
  for (let offset = 65537; offset <= (first?.length ?? 0); offset += 65536) {
    const [chunk] = await getAllItems<{ value: string }>({
      tableName: "settings",
      fields: `substr(value, ${offset}, 65536) AS value`,
      filters: "key = ?",
      parameters: ["experience"]
    });
    if (!chunk) throw new Error("PreferenceReadFailed");
    text += chunk.value;
  }
  let checkpoint = cooperativeWork(backgroundTurn, 128);
  let data: Record<string, unknown> = {};
  let saveError = false;
  try {
    const parsed: unknown = first ? JSON.parse(text) : {};
    if (!record(parsed)) throw new Error("PreferenceReadFailed");
    data = parsed;
    if (data.songs !== undefined && !record(data.songs)) saveError = true;
  } catch {
    saveError = true;
  }
  const songs: Record<string, SongPreferences> = {};
  const aliases = new Set<string>();
  const conflictingAliases = new Set<string>();
  if (record(data.songs))
    for (const [id, song] of Object.entries(data.songs)) {
      // Migration replaces the whole document. Preserve the original if
      // any entry cannot be addressed by the numeric song ID used by the app.
      const songId = Number(id);
      if (Number.isSafeInteger(songId) && songId > 0 && /^\d+$/.test(id)) {
        songs[id] = readSavedSong(song);
        if (id.startsWith("0")) aliases.add(id);
      } else saveError = true;
      const pause = checkpoint();
      if (pause) await pause;
    }
  let conflictingVersions = false;
  const migrate = record(data.songs);
  const importedIds: number[] = [];
  function rememberImport(key: string, song: SongPreferences) {
    if (!song.tablature?.sourceText) return;
    const id = Number(key);
    if (Number.isSafeInteger(id) && id > 0) importedIds.push(id);
  }
  let songId: string | undefined;
  const parts = new Map<number, string>();
  const finishSong = () => {
    if (songId === undefined) return;
    try {
      const document =
        parts.size === 1
          ? parts.get(0)
          : Array.from({ length: parts.size }, (_, index) => {
              const part = parts.get(index);
              if (part === undefined) throw new Error("PreferenceReadFailed");
              return part;
            }).join("");
      if (document === undefined) throw new Error("PreferenceReadFailed");
      const current = readSavedSong(JSON.parse(document));
      // Chunked rows take precedence, but migration must not erase a
      // different arrangement still present in the legacy document.
      const legacy = songs[songId];
      if (
        legacy &&
        !conflictingVersions &&
        JSON.stringify(legacy) !== JSON.stringify(current)
      )
        conflictingVersions = true;
      songs[songId] = current;
      if (
        songId.startsWith("0") &&
        Number.isSafeInteger(Number(songId)) &&
        Number(songId) > 0
      )
        aliases.add(songId);
      else if (!migrate) rememberImport(songId, current);
    } catch {
      usePreferences.setState({ saveError: true });
      throw new Error("PreferenceReadFailed");
    }
    parts.clear();
  };
  // A long library can contain thousands of score chunks. Bound each native
  // query result and resume from its last key using the settings index.
  const pageSize = 32;
  // In binary key order 'song;' immediately follows the 'song:' prefix.
  // A second lower bound can make SQLite seek back to page one every time.
  let after = "song:";
  for (;;) {
    const rows = await getAllItems<{ key: string; value: string }>({
      tableName: "settings",
      filters: "key > ? AND key < ?",
      parameters: [after, "song;"],
      orderBy: "key",
      limit: pageSize
    });
    // A native read already gave the UI a turn. Charge only this page's
    // parsing to the JS budget, including a song spanning several pages.
    checkpoint = cooperativeWork(backgroundTurn, 128);
    for (const row of rows) {
      const pause = checkpoint();
      if (pause) await pause;
      const match = /^song:(\d+):(\d+)$/.exec(row.key);
      if (!match) continue;
      const [, id, part] = match;
      // Ordered keys keep each song together, even across query boundaries.
      // Numeric chunk order can differ from key order (for example 10 and 2).
      if (songId !== undefined && id !== songId) {
        finishSong();
        const pause = checkpoint();
        if (pause) await pause;
      }
      songId = id;
      parts.set(Number(part), row.value);
    }
    if (rows.length < pageSize) break;
    after = rows[rows.length - 1].key;
  }
  finishSong();
  // The library treats padded IDs as the same song. Keep the canonical
  // arrangement, but retain membership in Favorites and the last visit.
  const songChanges = new Map<string, string[]>();
  for (const alias of aliases) {
    const id = String(Number(alias));
    const previous = songs[alias];
    const current = songs[id];
    if (current) {
      conflictingAliases.add(alias);
      if (record(data.songs) && Object.hasOwn(data.songs, alias))
        saveError = true;
      current.favorite ||= previous.favorite;
      current.opened = Math.max(current.opened, previous.opened);
    } else {
      songs[id] = previous;
      if (!migrate) rememberImport(id, previous);
    }
    delete songs[alias];
    if (!migrate) songChanges.set(id, songPreferenceParts(songs[id]));
    const pause = checkpoint();
    if (pause) await pause;
  }
  const pauseAfterSongs = checkpoint();
  if (pauseAfterSongs) await pauseAfterSongs;
  const state: Preferences = {
    songs,
    instrument: data.instrument === "chromatic" ? "chromatic" : "guitar",
    tuning:
      typeof data.tuning === "string" &&
      [...Object.keys(guitarTunings), "custom"].includes(data.tuning)
        ? data.tuning
        : "standard",
    customTuning:
      Array.isArray(data.customTuning) && data.customTuning.length === 6
        ? data.customTuning.map((note, i) =>
            Math.round(number(note, standardTuning[i], 28, 88))
          )
        : standardTuning,
    tunerSound: data.tunerSound !== false,
    guitarHaptics:
      typeof data.guitarHaptics === "boolean"
        ? data.guitarHaptics
        : defaultGuitarFeel.guitarHaptics,
    guitarHapticStrength: number(
      data.guitarHapticStrength,
      defaultGuitarFeel.guitarHapticStrength,
      0,
      1
    ),
    guitarTension: number(
      data.guitarTension,
      defaultGuitarFeel.guitarTension,
      0,
      1
    ),
    guitarSensitivity: number(
      data.guitarSensitivity,
      defaultGuitarFeel.guitarSensitivity,
      0,
      1
    ),
    lyricsCloudConsent: data.lyricsCloudConsent === 1 ? 1 : 0,
    modalAnalysis:
      data.modalAnalysis === "cloud" || data.modalAnalysis === "device"
        ? data.modalAnalysis
        : "ask",
    modalInstall:
      typeof data.modalInstall === "string" &&
      /^[a-f0-9]{32}$/.test(data.modalInstall)
        ? data.modalInstall
        : "",
    controlCenterTipSeen: data.controlCenterTipSeen === true,
    tunerReference: Math.round(number(data.tunerReference, 440, 400, 480)),
    tunerSpectrum: data.tunerSpectrum === true,
    metronome: normalizeMetronome(data.metronome),
    playGuitarZoom: number(
      data.playGuitarZoom,
      1,
      MIN_GUITAR_ZOOM,
      MAX_GUITAR_ZOOM
    ),
    chromaticOctave:
      typeof data.chromaticOctave === "number" &&
      [1, 2, 3, 4, 5, 6].includes(data.chromaticOctave)
        ? data.chromaticOctave
        : null,
    autoDetect: data.autoDetect !== false,
    stringIndex: Math.round(number(data.stringIndex, 0, 0, 5)),
    tab:
      typeof data.tab === "string" &&
      ["tuner", "play", "library", "settings", "guide"].includes(data.tab)
        ? data.tab
        : "play"
  };
  // Only the merged legacy snapshot needs another traversal. Collect its
  // imports while preparing the migration, after resolving all conflicts.
  if (migrate) {
    for (const id of Object.keys(songs)) {
      rememberImport(id, songs[id]);
      songChanges.set(id, songPreferenceParts(songs[id]));
      const pause = checkpoint();
      if (pause) await pause;
    }
  }
  // Older editor saves stripped all six ASCII rows even when no lyrics
  // remained. Recover only empty rows with a surviving imported score.
  const previews = new Map<number, string>();
  if (importedIds.length) {
    const emptyRows = await getAllItems<{ id: number }>({
      tableName: "songs",
      fields: "id",
      ids: importedIds,
      filters: "content = ?",
      parameters: [""]
    });
    for (const { id } of emptyRows) {
      const tab = songs[id]?.tablature;
      if (tab && tablatureHasEvents(tab))
        previews.set(id, normalizedTablatureText(tab));
      const pause = checkpoint();
      if (pause) await pause;
    }
  }
  recoveryKey =
    saveError || conflictingVersions
      ? `experience:damaged:${Date.now()}-${Math.random().toString(36).slice(2)}`
      : undefined;
  if (migrate || previews.size || aliases.size) {
    await new Promise<void>((resolve, reject) =>
      db.transaction(
        (tx) => {
          for (const alias of aliases) {
            const key = `song:${alias}:%`;
            if (conflictingAliases.has(alias))
              tx.executeSql(
                "UPDATE settings SET key = ? || key WHERE key LIKE ?",
                [`conflict:${Date.now()}:`, key]
              );
            else tx.executeSql("DELETE FROM settings WHERE key LIKE ?", [key]);
          }
          if (migrate) {
            committedSongParts.clear();
            writePreferenceRows(tx, state, songChanges);
          } else writeSongChanges(tx, songChanges);
          for (const [id, preview] of previews)
            tx.executeSql(
              "UPDATE songs SET content = ? WHERE id = ? AND content = ''",
              [preview, id]
            );
        },
        reject,
        resolve
      )
    );
  }
  markSongsSaved(songs);
  committedSongParts.clear();
  usePreferences.setState({ ...state, saveError });
}

function knownSongSource(name: string, url: string) {
  if (isCatalogPage(name, url)) return true;
  return (
    [
      "LRCLIB",
      "Пісенник",
      "lyrics.ovh",
      "Cifra Club",
      "E-Chords",
      "Cifras",
      "GuitareTab",
      "Akkords.pro",
      "Musicaccord.ru",
      "Chords & Tabs",
      "Sonidos",
      "WeingGuitar",
      "Akkords.fun",
      "LalaTracker",
      "Shazam",
      "Audius",
      "LiveMuz",
      "UA-Zvuk",
      "Jamendo",
      "Wikimedia Commons",
      "Internet Archive"
    ].includes(name) &&
    (name === "Jamendo"
      ? /^https:\/\/www\.jamendo\.com\/track\/\d+$/.test(url)
      : name === "Wikimedia Commons"
        ? /^https:\/\/commons\.wikimedia\.org\/w\/index\.php\?curid=\d+$/.test(
            url
          )
        : name === "UA-Zvuk"
          ? /^https:\/\/ua-zvuk\.net\/\d+-[a-z0-9-]+\/$/.test(url)
          : name === "LiveMuz"
            ? /^https:\/\/livemuz\.com\/song\/[a-z0-9-]{1,320}\/$/.test(url)
            : name === "Audius"
              ? /^https:\/\/audius\.co\/[a-zA-Z0-9_]{1,64}\/[a-zA-Z0-9_-]{1,320}$/.test(
                  url
                )
              : name === "Internet Archive"
                ? /^https:\/\/archive\.org\/details\/[a-zA-Z0-9][a-zA-Z0-9._-]{0,149}$/.test(
                    url
                  )
                : /^https:\/\/(?:pisennyk\.com\.ua|lrclib\.net|api\.lyrics\.ovh|www\.cifraclub\.com|www\.e-chords\.com|www\.cifras\.com\.br|www\.guitaretab\.com|akkords\.pro|musicaccord\.ru|www\.chords-and-tabs\.net|www\.sonidos\.com\.br|guitar\.weingchicken\.com|akkords\.fun|lalatracker\.com|www\.shazam\.com)\//.test(
                    url
                  ))
  );
}
