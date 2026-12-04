import { NativeModules, Platform } from "react-native";
import type { FormValues } from "../screens/create-song-chords";
import initialValues from "../screens/create-song-chords/formik/initial-values";
import { songFieldLimits } from "../@interfaces";
import { theoryChordDraft } from "./chord-theory";

export interface ChordSegment {
  start: number;
  end: number;
  chord: string;
  confidence: number;
  observedChord?: string;
  theoryAdjusted?: boolean;
}
export interface LocalSongChords {
  title: string;
  artist: string;
  duration: number;
  segments: ChordSegment[];
  key?: string | null;
  observedSegments?: ChordSegment[];
}
interface SelectedSong {
  token: string;
  uri: string;
  title: string;
  artist: string;
}
interface MusicPicker {
  pickSong(): Promise<SelectedSong>;
  cancelSelection(): void;
  releaseSong(token: string): void;
}
interface Analyzer {
  analyzeFile(uri: string): Promise<unknown>;
  cancel(): Promise<void>;
}
const picker = () => NativeModules.LocalMusicPicker as MusicPicker | undefined;
const analyzer = () =>
  NativeModules.OfflineChordAnalysis as Analyzer | undefined;
export const localSongChordsSupported = () =>
  Platform.OS === "ios" &&
  typeof picker()?.pickSong === "function" &&
  typeof analyzer()?.analyzeFile === "function";

const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const finite = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);
const chordPattern =
  /^(?:N|[A-G](?:#|b)?(?:m|5|sus2|sus4|6|m6|7|maj7|m7|dim|aug|add9|madd9)?)$/;

export function decodeLocalChords(
  value: unknown
): Pick<LocalSongChords, "duration" | "segments" | "key"> {
  if (
    !record(value) ||
    value.engine !== "chroma-v2" ||
    !finite(value.duration) ||
    value.duration < 1 ||
    value.duration > 900 ||
    !Array.isArray(value.segments) ||
    value.segments.length > Math.ceil((900 * 16000) / 1024)
  )
    throw new Error("AudioAnalysisFailed");
  const duration = value.duration;
  let previousEnd = 0;
  const segments = value.segments.map((segment): ChordSegment => {
    if (
      !record(segment) ||
      !finite(segment.start) ||
      !finite(segment.end) ||
      segment.start < previousEnd ||
      segment.start < 0 ||
      segment.end <= segment.start ||
      segment.end > duration + 0.001 ||
      typeof segment.chord !== "string" ||
      !chordPattern.test(segment.chord) ||
      !finite(segment.confidence) ||
      segment.confidence < 0 ||
      segment.confidence > 1
    )
      throw new Error("AudioAnalysisFailed");
    previousEnd = segment.end;
    return {
      start: segment.start,
      end: Math.min(duration, segment.end),
      chord: segment.chord,
      confidence: segment.confidence
    };
  });
  const key =
    typeof value.key === "string" && /^[A-G]#?m?$/.test(value.key)
      ? value.key
      : null;
  return { duration, segments, key };
}

let active: { cancelled: boolean } | undefined;
let cancelling: Promise<void> | undefined;
export const localChordError = (error: unknown): string =>
  record(error) && typeof error.code === "string"
    ? error.code
    : error instanceof Error
      ? error.message
      : "AudioAnalysisFailed";

export async function recognizeLocalSong(
  onPhase: (phase: "selecting" | "analyzing") => void
): Promise<LocalSongChords> {
  if (!localSongChordsSupported()) throw new Error("AnalysisUnsupported");
  if (active || cancelling) throw new Error("Busy");
  const job = { cancelled: false };
  const source = picker()!;
  const engine = analyzer()!;
  active = job;
  let selected: SelectedSong | undefined;
  try {
    onPhase("selecting");
    selected = await source.pickSong();
    if (job.cancelled) throw new Error("Cancelled");
    if (
      !selected ||
      typeof selected.token !== "string" ||
      !selected.token ||
      typeof selected.uri !== "string" ||
      !selected.uri.startsWith("file://") ||
      typeof selected.title !== "string" ||
      typeof selected.artist !== "string"
    )
      throw new Error("MusicSongUnavailable");
    onPhase("analyzing");
    const result = decodeLocalChords(await engine.analyzeFile(selected.uri));
    if (job.cancelled) throw new Error("Cancelled");
    const segments = theoryChordDraft(result.segments, result.key ?? null);
    return {
      ...result,
      segments,
      observedSegments: segments.some((segment) => segment.theoryAdjusted)
        ? result.segments
        : undefined,
      title: selected.title.slice(0, songFieldLimits.title),
      artist: selected.artist.slice(0, songFieldLimits.band_name)
    };
  } finally {
    try {
      if (typeof selected?.token === "string")
        source.releaseSong(selected.token);
    } finally {
      if (active === job) active = undefined;
    }
  }
}

export function cancelLocalSong(): Promise<void> {
  if (cancelling) return cancelling;
  if (!active) return Promise.resolve();
  active.cancelled = true;
  const operation = Promise.resolve()
    .then(async () => {
      try {
        picker()?.cancelSelection();
      } finally {
        await analyzer()?.cancel();
      }
    })
    .finally(() => {
      if (cancelling === operation) cancelling = undefined;
    });
  cancelling = operation;
  return operation;
}

export function localChordTime(seconds: number): string {
  const hundredths = Math.round(seconds * 100);
  return `${Math.floor(hundredths / 6000)}:${String(Math.floor(hundredths / 100) % 60).padStart(2, "0")}.${String(hundredths % 100).padStart(2, "0")}`;
}

export function localChordDraft(
  result: LocalSongChords,
  fallbackTitle: string,
  unknown: string
): Partial<FormValues> {
  const content = result.segments
    .map(
      (segment) =>
        `${segment.chord === "N" ? unknown : `[${segment.chord}]`} ${localChordTime(segment.start)}–${localChordTime(segment.end)}`
    )
    .join("\n");
  if (content.length > songFieldLimits.content)
    throw new Error("ChordChartTooLarge");
  return {
    ...initialValues,
    title: result.title.trim() || fallbackTitle,
    content,
    fk_band: {
      id: "",
      name: result.artist,
      search_text_lower: result.artist.toLowerCase()
    }
  };
}
