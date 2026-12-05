/* global __DEV__ */
import { NativeModules, Platform, TurboModuleRegistry } from "react-native";
import {
  errorCodes,
  isErrorWithCode,
  pick,
  types
} from "@react-native-documents/picker";
import { FileSystem } from "react-native-file-access";
import type { FormValues } from "../screens/create-song-chords";
import initialValues from "../screens/create-song-chords/formik/initial-values";
import { songFieldLimits } from "../@interfaces";
import { theoryChordDraft } from "./chord-theory";
import {
  inferSongAccompanimentAsync,
  type SongAccompaniment
} from "./song-accompaniment";
import { allRhythms } from "./accompaniment-patterns";
import {
  songLyricsLanguageHint,
  transcribeSelectedSong
} from "./song-lyrics-service";
import {
  decodeLyricWords,
  lyricChordContent,
  type LyricWord
} from "./song-lyrics";

export interface ChordSegment {
  start: number;
  end: number;
  chord: string;
  confidence: number;
  observedChord?: string;
  theoryAdjusted?: boolean;
}
export type LocalLyricsError =
  | "LyricsQuota"
  | "LyricsFileTooLarge"
  | "LyricsUnavailable";

export interface LocalSongChords {
  title: string;
  artist: string;
  duration: number;
  segments: ChordSegment[];
  key?: string | null;
  tempo?: number;
  observedSegments?: ChordSegment[];
  accompaniment?: SongAccompaniment;
  lyricWords?: LyricWord[];
  lyricsError?: LocalLyricsError;
}
interface SelectedSong {
  token: string;
  uri: string;
  title: string;
  artist: string;
  fileName?: string;
}
interface MusicPicker {
  pickSong(): Promise<SelectedSong>;
  transcriptionClip?(token: string, start: number): Promise<string>;
  cancelSelection(): void;
  releaseSong(token: string): void;
}
interface Analyzer {
  analyzeFile(uri: string): Promise<unknown>;
  transcriptionClip?(uri: string, start: number): Promise<string>;
  cancel(): Promise<void>;
}
const picker = () => NativeModules.LocalMusicPicker as MusicPicker | undefined;
const analyzer = () =>
  NativeModules.OfflineChordAnalysis as Analyzer | undefined;
export const localSongChordsSupported = () =>
  (Platform.OS === "android" ||
    (Platform.OS === "ios" && typeof picker()?.pickSong === "function")) &&
  typeof analyzer()?.analyzeFile === "function";

async function pickAndroidSong(): Promise<SelectedSong> {
  try {
    const [file] = await pick({
      type: [types.audio],
      allowMultiSelection: false
    });
    if (!file) throw new Error("MusicSongUnavailable");
    return {
      token: file.uri,
      uri: file.uri,
      title: (file.name ?? "").replace(/\.[^.]+$/, ""),
      artist: "",
      fileName: file.name ?? undefined
    };
  } catch (error) {
    if (isErrorWithCode(error) && error.code === errorCodes.OPERATION_CANCELED)
      throw new Error("Cancelled");
    throw error;
  }
}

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

let active: { cancelled: boolean; controller?: AbortController } | undefined;
let cancelling: Promise<void> | undefined;
export const localChordError = (error: unknown): string =>
  record(error) && typeof error.code === "string"
    ? error.code
    : error instanceof Error
      ? error.message
      : "AudioAnalysisFailed";

export async function recognizeLocalSong(
  onPhase: (phase: "selecting" | "analyzing" | "transcribing") => void,
  uploadAudio = false
): Promise<LocalSongChords> {
  if (!localSongChordsSupported()) throw new Error("AnalysisUnsupported");
  if (active || cancelling) throw new Error("Busy");
  const job = { cancelled: false, controller: new AbortController() };
  const source = Platform.OS === "ios" ? picker() : undefined;
  const engine = analyzer()!;
  active = job;
  let selected: SelectedSong | undefined;
  const temporaryClips: string[] = [];
  try {
    onPhase("selecting");
    selected = await (source ? source.pickSong() : pickAndroidSong());
    if (job.cancelled) throw new Error("Cancelled");
    if (
      !selected ||
      typeof selected.token !== "string" ||
      !selected.token ||
      typeof selected.uri !== "string" ||
      (!selected.uri.startsWith("file://") &&
        !(
          Platform.OS === "android" && selected.uri.startsWith("content://")
        )) ||
      typeof selected.title !== "string" ||
      typeof selected.artist !== "string"
    )
      throw new Error("MusicSongUnavailable");
    onPhase("analyzing");
    const nativeResult = await engine.analyzeFile(selected.uri);
    const raw: unknown =
      typeof nativeResult === "string"
        ? JSON.parse(nativeResult)
        : nativeResult;
    const result = decodeLocalChords(raw);
    if (job.cancelled) throw new Error("Cancelled");
    const segments = theoryChordDraft(result.segments, result.key ?? null);
    let lyricWords: LyricWord[] | undefined;
    let lyricsError: LocalLyricsError | undefined;
    if (uploadAudio) {
      onPhase("transcribing");
      try {
        lyricWords = await transcribeSelectedSong(
          selected.uri,
          result.duration,
          job.controller.signal,
          source?.transcriptionClip
            ? (start) => source.transcriptionClip!(selected!.token, start)
            : engine.transcriptionClip
              ? async (start) => {
                  const clip = await engine.transcriptionClip!(
                    selected!.uri,
                    start
                  );
                  temporaryClips.push(clip);
                  return clip;
                }
              : undefined,
          selected.fileName,
          songLyricsLanguageHint(selected.title, selected.artist)
        );
        if (!lyricWords.length) lyricsError = "LyricsUnavailable";
      } catch (error) {
        if (job.cancelled) throw new Error("Cancelled");
        const code = localChordError(error);
        lyricsError =
          code === "LyricsQuota" || code === "LyricsFileTooLarge"
            ? code
            : "LyricsUnavailable";
      }
    }
    if (job.cancelled) throw new Error("Cancelled");
    return {
      ...result,
      tempo: record(raw) && finite(raw.tempo) ? raw.tempo : undefined,
      lyricWords,
      lyricsError,
      accompaniment: await inferSongAccompanimentAsync(
        { ...(record(raw) ? raw : {}), segments },
        result.duration,
        () => job.cancelled
      ),
      segments,
      observedSegments: segments.some((segment) => segment.theoryAdjusted)
        ? result.segments
        : undefined,
      title: selected.title.slice(0, songFieldLimits.title),
      artist: selected.artist.slice(0, songFieldLimits.band_name)
    };
  } finally {
    try {
      await Promise.all(
        temporaryClips.map((uri) => FileSystem.unlink(uri).catch(() => {}))
      );
      if (typeof selected?.token === "string")
        source?.releaseSong(selected.token);
    } finally {
      if (active === job) active = undefined;
    }
  }
}

export function cancelLocalSong(): Promise<void> {
  if (cancelling) return cancelling;
  if (!active) return Promise.resolve();
  active.cancelled = true;
  active.controller?.abort();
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

export function localChordDraft(
  result: LocalSongChords,
  fallbackTitle: string,
  partLabel = "Part"
): Partial<FormValues> {
  const segments: ChordSegment[] = [];
  for (const segment of result.segments) {
    const previous = segments.at(-1);
    if (
      previous &&
      previous.chord === segment.chord &&
      Math.abs(previous.end - segment.start) < 0.001
    ) {
      previous.end = segment.end;
    } else segments.push({ ...segment });
  }
  const tempo = result.accompaniment?.tempo ?? result.tempo;
  const cues: { chord: string; start: number; end: number }[] = [];
  const contentFor = (start: number, end: number) => {
    for (const segment of segments) {
      if (segment.start < end && segment.end > start && segment.chord !== "N")
        cues.push({
          chord: segment.chord,
          start: Math.max(start, segment.start),
          end: Math.min(end, segment.end)
        });
    }
    return lyricChordContent(segments, result.lyricWords ?? [], start, end);
  };
  let content: string;
  let rhythm: FormValues["rhythm"];
  if (result.accompaniment?.sections.length) {
    rhythm = {
      strum: "",
      strumMeter: 4,
      strumDivision: 2,
      strumPreset: "",
      rhythmSections: {}
    };
    const boundaries = [
      ...new Set([
        0,
        result.duration,
        ...result.accompaniment.sections.flatMap((section) => [
          section.start,
          section.end
        ])
      ])
    ].sort((a, b) => a - b);
    content = boundaries
      .slice(0, -1)
      .map((start, index) => {
        const end = boundaries[index + 1];
        const section = result.accompaniment!.sections.find(
          (s) => start >= s.start && start < s.end
        );
        const preset = allRhythms.find((p) => p.id === section?.preset);
        const title = `${partLabel} ${index + 1}`;
        if (preset)
          rhythm!.rhythmSections[
            title.normalize("NFKC").toLowerCase().replace(/\s+/g, " ")
          ] = {
            strum: preset.pattern,
            strumMeter: preset.meter,
            strumDivision: preset.division,
            strumPreset: preset.id
          };
        return `{start_of_verse:${title}}\n` + contentFor(start, end);
      })
      .join("\n\n");
  } else content = contentFor(0, result.duration);
  const chordTiming =
    tempo && tempo >= 40 && tempo <= 200 && cues.length
      ? {
          tempo,
          cues: cues.map((cue, index) => ({
            chord: cue.chord,
            beats:
              (((cues[index + 1]?.start ?? cue.end) - cue.start) * tempo) / 60
          }))
        }
      : undefined;
  if (content.length > songFieldLimits.content)
    throw new Error("ChordChartTooLarge");
  return {
    ...initialValues,
    title: result.title.trim() || fallbackTitle,
    content,
    ...(rhythm ? { rhythm } : {}),
    ...(chordTiming ? { chordTiming, tempo } : {}),
    fk_band: {
      id: "",
      name: result.artist,
      search_text_lower: result.artist.toLowerCase()
    }
  };
}

/** Dev-only preview of the file explicitly configured on the local Metro PC. */
export function devChordPreviewURL(): string | null {
  if (!__DEV__ || Platform.OS !== "ios") return null;
  const source =
    NativeModules.SourceCode ?? TurboModuleRegistry.get("SourceCode");
  const script = source?.getConstants?.()?.scriptURL ?? source?.scriptURL;
  const origin =
    typeof script === "string"
      ? /^(https?:\/\/[^/]+)/.exec(script)?.[1]
      : undefined;
  return origin ? origin + "/__freetune_chords/analyze-local" : null;
}

export async function recognizeDevSong(
  onPhase: (phase: "selecting" | "analyzing") => void
): Promise<LocalSongChords> {
  const url = devChordPreviewURL();
  if (!url) throw new Error("AnalysisUnsupported");
  if (active || cancelling) throw new Error("Busy");
  const job = { cancelled: false, controller: new AbortController() };
  active = job;
  try {
    onPhase("analyzing");
    const response = await fetch(url, {
      method: "POST",
      credentials: "omit",
      signal: job.controller.signal
    });
    if (!response.ok)
      throw new Error(
        response.status === 429 ? "Busy" : "DevBridgeUnavailable"
      );
    const raw: unknown = await response.json();
    const result = decodeLocalChords(raw);
    if (job.cancelled) throw new Error("Cancelled");
    const segments = theoryChordDraft(result.segments, result.key ?? null);
    return {
      ...result,
      tempo: record(raw) && finite(raw.tempo) ? raw.tempo : undefined,
      ...(record(raw) && raw.lyricWords !== undefined
        ? { lyricWords: decodeLyricWords(raw.lyricWords, result.duration) }
        : {}),
      accompaniment: await inferSongAccompanimentAsync(
        { ...(record(raw) ? raw : {}), segments },
        result.duration,
        () => job.cancelled
      ),
      segments,
      observedSegments: segments.some((s) => s.theoryAdjusted)
        ? result.segments
        : undefined,
      title:
        record(raw) && typeof raw.title === "string"
          ? raw.title.slice(0, songFieldLimits.title)
          : "",
      artist:
        record(raw) && typeof raw.artist === "string"
          ? raw.artist.slice(0, songFieldLimits.band_name)
          : ""
    };
  } catch (error) {
    if (job.cancelled) throw new Error("Cancelled");
    throw error;
  } finally {
    if (active === job) active = undefined;
  }
}
