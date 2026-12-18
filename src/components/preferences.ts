import { chordPattern } from "./chord-theory";
import { cooperativeWork } from "./cooperative-work";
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
import { normalizeTablature, Tablature } from "./tablature";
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
let savingPaused = 0;
let saving: Promise<void> | undefined;
let revision = 0;
let savedRevision = 0;
let savedSongs: Record<string, SongPreferences> = {};
const committedSongParts = new Map<string, string[]>();
let serializedTab: { tab: Tablature; text: string | undefined } | undefined;
const defaultGuitarFeel = {
  guitarHaptics: true,
  guitarHapticStrength: 0.85,
  guitarTension: 1,
  guitarSensitivity: 1
};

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
  tab: "tuner",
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
    set((state) => {
      const songs = { ...state.songs };
      delete songs[id];
      return { songs };
    });
    scheduleSave();
  },
  updateSong: (id, patch) => {
    if (!Number.isSafeInteger(id) || id <= 0) return;
    const previous = get().songs[id];
    if (
      previous?.tablature?.unmetered &&
      patch.tempo !== undefined &&
      !("tablature" in patch) &&
      patch.tempo !== previous.tempo &&
      Number.isFinite(patch.tempo) &&
      patch.tempo >= 40 &&
      patch.tempo <= 200
    )
      patch = {
        ...patch,
        tablature: { ...previous.tablature, tempo: patch.tempo }
      };
    if (
      previous &&
      Object.entries(patch).every(([key, value]) =>
        Object.is(previous[key as keyof SongPreferences], value)
      )
    )
      return;
    set((state) => ({
      songs: {
        ...state.songs,
        [id]: { ...defaultSongPreferences, ...state.songs[id], ...patch }
      }
    }));
    scheduleSave();
  }
}));
function scheduleSave() {
  revision++;
  if (pending !== undefined) clearTimeout(pending);
  pending = setTimeout(flushPreferences, 250);
}
export function suspendPreferenceSaving() {
  flushPreferences();
  savingPaused++;
  return (persistedSongs?: Record<string, SongPreferences>) => {
    if (persistedSongs) savedSongs = { ...savedSongs, ...persistedSongs };
    committedSongParts.clear();
    savingPaused--;
    flushPreferences();
  };
}
export function flushPreferences() {
  if (savingPaused) return Promise.resolve();
  if (saving) return saving;
  if (pending !== undefined) clearTimeout(pending);
  pending = undefined;
  const state = usePreferences.getState();
  if (revision === savedRevision && !usePreferences.getState().saveError)
    return Promise.resolve();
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
    db.transaction(
      (tx) => writePreferenceRows(tx, state, changedParts),
      failed,
      () => {
        if (saving !== result) return;
        saving = undefined;
        savedRevision = savingRevision;
        savedSongs = state.songs;
        // Use chunks as a baseline only after SQLite has committed them.
        for (const [id, parts] of changedParts) {
          committedSongParts.delete(id);
          if (parts.length > 1) committedSongParts.set(id, parts);
        }
        while (committedSongParts.size > 4)
          committedSongParts.delete(committedSongParts.keys().next().value!);
        if (savingRevision === revision) {
          usePreferences.setState({ saveError: false });
          finish();
        } else void flushPreferences().then(finish);
      }
    );
  } catch {
    failed();
  }
  return result;
}
export function writePreferences(tx: SQLTransaction, state: Preferences) {
  // Import and editor transactions can replace rows outside the save queue.
  committedSongParts.clear();
  writePreferenceRows(tx, state);
}

function songPreferenceText(song: SongPreferences) {
  const metadata = JSON.stringify(
    normalizeSongPreferences({ ...song, tablature: undefined })
  );
  if (!song.tablature) return metadata;
  if (serializedTab?.tab !== song.tablature) {
    serializedTab = {
      tab: song.tablature,
      text: JSON.stringify(normalizeTablature(song.tablature))
    };
  }
  // Store the score first so changes to reading settings leave its chunks intact.
  return serializedTab.text
    ? `{"tablature":${serializedTab.text},${metadata.slice(1)}`
    : metadata;
}

function writePreferenceRows(
  tx: SQLTransaction,
  state: Preferences,
  changedParts?: Map<string, string[]>
) {
  const { songs } = state;
  const settings = Object.fromEntries(
    Object.entries(state).filter(
      ([key, value]) =>
        !["songs", "saveError"].includes(key) && typeof value !== "function"
    )
  );
  tx.executeSql("INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)", [
    "experience",
    JSON.stringify(settings)
  ]);
  if (songs === savedSongs) return;
  for (const [id, song] of Object.entries(songs)) {
    if (savedSongs[id] === song) continue;
    const previous = changedParts && committedSongParts.get(id);
    if (!previous)
      tx.executeSql("DELETE FROM settings WHERE key LIKE ?", [`song:${id}:%`]);
    const text = songPreferenceText(song);
    const parts: string[] = [];
    for (let start = 0; start < text.length; ) {
      let end = Math.min(text.length, start + 65536);
      if (end < text.length && /[\uD800-\uDBFF]/.test(text[end - 1])) end--;
      const part = parts.length;
      const value = text.slice(start, end);
      if (previous?.[part] !== value)
        tx.executeSql(
          "INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)",
          [`song:${id}:${part}`, value]
        );
      parts.push(value);
      start = end;
    }
    for (let part = parts.length; part < (previous?.length ?? 0); part++)
      tx.executeSql("DELETE FROM settings WHERE key = ?", [
        `song:${id}:${part}`
      ]);
    changedParts?.set(id, parts);
  }
  for (const id of Object.keys(savedSongs)) {
    if (!(id in songs)) {
      tx.executeSql("DELETE FROM settings WHERE key LIKE ?", [`song:${id}:%`]);
      changedParts?.set(id, []);
    }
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
    value.cues.length > 15000 ||
    !value.cues.every(
      (cue: unknown) =>
        record(cue) &&
        typeof cue.chord === "string" &&
        (/^[A-G][#b]?[a-z0-9]{0,8}$/.test(cue.chord) ||
          (cue.chord !== "N" && chordPattern.test(cue.chord))) &&
        typeof cue.beats === "number" &&
        Number.isFinite(cue.beats) &&
        cue.beats > 0 &&
        cue.beats <= 3000
    )
  )
    return;
  return { tempo: value.tempo, cues: value.cues };
}

export function normalizeSongPreferences(value: unknown): SongPreferences {
  const song = record(value) ? value : {};
  const source = record(song.contentSource) ? song.contentSource : {};
  const shapes: Record<string, number> = {};
  if (record(song.shapes))
    Object.entries(song.shapes).forEach(([chord, index]) => {
      if (
        typeof index === "number" &&
        Number.isInteger(index) &&
        index >= 0 &&
        index < 256
      )
        shapes[chord] = index;
    });
  const tablature = normalizeTablature(song.tablature);
  return {
    tablature,
    chordTiming: normalizeChordTiming(song.chordTiming),
    playOnLineSelect: song.playOnLineSelect !== false,
    accompaniment: (["tabs", "pattern"] as const).find(
      (mode) => mode === song.accompaniment
    ),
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
      typeof source.name === "string" &&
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
      ].includes(source.name) &&
      typeof source.url === "string" &&
      source.url.length < 1000 &&
      (source.name === "Jamendo"
        ? /^https:\/\/www\.jamendo\.com\/track\/\d+$/.test(source.url)
        : source.name === "Wikimedia Commons"
          ? /^https:\/\/commons\.wikimedia\.org\/w\/index\.php\?curid=\d+$/.test(
              source.url
            )
          : source.name === "UA-Zvuk"
            ? /^https:\/\/ua-zvuk\.net\/\d+-[a-z0-9-]+\/$/.test(source.url)
            : source.name === "LiveMuz"
              ? /^https:\/\/livemuz\.com\/song\/[a-z0-9-]{1,320}\/$/.test(
                  source.url
                )
              : source.name === "Audius"
                ? /^https:\/\/audius\.co\/[a-zA-Z0-9_]{1,64}\/[a-zA-Z0-9_-]{1,320}$/.test(
                    source.url
                  )
                : source.name === "Internet Archive"
                  ? /^https:\/\/archive\.org\/details\/[a-zA-Z0-9][a-zA-Z0-9._-]{0,149}$/.test(
                      source.url
                    )
                  : /^https:\/\/(?:pisennyk\.com\.ua|lrclib\.net|api\.lyrics\.ovh|www\.cifraclub\.com|www\.e-chords\.com|www\.cifras\.com\.br|www\.guitaretab\.com|akkords\.pro|musicaccord\.ru|www\.chords-and-tabs\.net|www\.sonidos\.com\.br|guitar\.weingchicken\.com|akkords\.fun|lalatracker\.com|www\.shazam\.com)\//.test(
                      source.url
                    ))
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
    rhythmSections: Object.fromEntries(
      Object.entries(record(song.rhythmSections) ? song.rhythmSections : {})
        .filter(([key]) => key.length > 0 && key.length <= 100)
        .slice(0, 128)
        .map(([key, rhythm]) => [key, normalizeRhythm(rhythm)])
    ),
    tempo: tablature?.unmetered
      ? tablature.tempo
      : number(song.tempo, 80, 30, 300)
  };
}
export function preserveSongPreferenceChanges(
  persisted: SongPreferences | undefined,
  snapshot: SongPreferences | undefined,
  current: SongPreferences | undefined
) {
  return normalizeSongPreferences({
    ...persisted,
    ...Object.fromEntries(
      Object.entries(current ?? {}).filter(
        ([key, value]) => value !== snapshot?.[key as keyof SongPreferences]
      )
    )
  });
}

export function normalizeRhythm(value: unknown): SongRhythm {
  const rhythm = record(value) ? value : {};
  let strum =
    typeof rhythm.strum === "string"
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
  return {
    strum,
    strumMeter:
      ([2, 3, 4] as const).find((meter) => meter === rhythm.strumMeter) ?? 4,
    strumDivision:
      updatedPreset?.division ??
      [2, 3, 4].find((entry) => entry === numericDivision) ??
      2,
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
function readSavedSong(value: unknown): SongPreferences {
  try {
    if (!record(value)) throw new Error("PreferenceReadFailed");
    const song = normalizeSongPreferences(value);
    // Do not silently discard a damaged score during an otherwise successful
    // startup or legacy migration. The stored document must remain recoverable.
    if (value.tablature !== undefined && !song.tablature)
      throw new Error("PreferenceReadFailed");
    return song;
  } catch {
    usePreferences.setState({ saveError: true });
    throw new Error("PreferenceReadFailed");
  }
}
export async function loadPreferences() {
  // A cheap settings row should not cost a timer turn of its own. Expensive
  // scores and covers still yield as soon as the shared 4 ms budget expires.
  const checkpoint = cooperativeWork(undefined, 128);
  const [size] = await getAllItems<{ length: number }>({
    tableName: "settings",
    fields: "length(value) AS length",
    filters: "key = ?",
    parameters: ["experience"]
  });
  let text = "";
  for (let offset = 1; offset <= (size?.length ?? 0); offset += 65536) {
    const [chunk] = await getAllItems<{ value: string }>({
      tableName: "settings",
      fields: `substr(value, ${offset}, 65536) AS value`,
      filters: "key = ?",
      parameters: ["experience"]
    });
    if (!chunk) throw new Error("PreferenceReadFailed");
    text += chunk.value;
  }
  let data: Record<string, unknown> = {};
  try {
    const parsed: unknown = text ? JSON.parse(text) : {};
    if (!record(parsed)) throw new Error("PreferenceReadFailed");
    data = parsed;
  } catch {
    usePreferences.setState({ saveError: true });
  }
  const songs: Record<string, SongPreferences> = {};
  if (record(data.songs))
    for (const [id, song] of Object.entries(data.songs)) {
      if (record(song) && /^\d+$/.test(id)) songs[id] = readSavedSong(song);
      const pause = checkpoint();
      if (pause) await pause;
    }
  let songId: string | undefined;
  const parts = new Map<number, string>();
  const finishSong = () => {
    if (songId === undefined) return;
    try {
      const document = Array.from({ length: parts.size }, (_, index) => {
        const part = parts.get(index);
        if (part === undefined) throw new Error("PreferenceReadFailed");
        return part;
      }).join("");
      songs[songId] = readSavedSong(JSON.parse(document));
    } catch {
      usePreferences.setState({ saveError: true });
      throw new Error("PreferenceReadFailed");
    }
    parts.clear();
  };
  // A long library can contain thousands of score chunks. Bound each native
  // query result and resume from its last key using the settings index.
  const pageSize = 32;
  const songKeys = "key LIKE ? AND key >= ? AND key < ?";
  const songRange = ["song:%", "song:", "song;"];
  let after: string | undefined;
  do {
    const rows = await getAllItems<{ key: string; value: string }>({
      tableName: "settings",
      filters: after ? `${songKeys} AND key > ?` : songKeys,
      parameters: after ? [...songRange, after] : songRange,
      orderBy: "key",
      limit: pageSize
    });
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
    after = rows.length === pageSize ? rows.at(-1)?.key : undefined;
  } while (after);
  finishSong();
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
        : "tuner"
  };
  if (record(data.songs)) {
    await new Promise<void>((resolve, reject) =>
      db.transaction((tx) => writePreferences(tx, state), reject, resolve)
    );
  }
  savedSongs = songs;
  committedSongParts.clear();
  usePreferences.setState(state);
}
