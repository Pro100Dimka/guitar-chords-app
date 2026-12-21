import { measuredAccompaniment } from "./measured-accompaniment";
/* global __DEV__ */
import { NativeModules, Platform, TurboModuleRegistry } from "react-native";
import {
  errorCodes,
  isErrorWithCode,
  pick,
  types
} from "@react-native-documents/picker";
import { FileSystem } from "react-native-file-access";
import { chooseModal, confirmLocalAnalysis } from "./modal-consent";
import {
  modalAnalysis,
  waitForAnalysisForeground,
  type PendingAnalysis,
  type CloudPhase
} from "./modal-analysis";
import { usePreferences } from "./preferences";
import type { FormValues } from "../screens/create-song-chords";
import initialValues from "../screens/create-song-chords/formik/initial-values";
import { songFieldLimits } from "../@interfaces";
import {
  chordPattern,
  refineGuitarHarmony,
  theoryChordDraft
} from "./chord-theory";
import { recordedGuitarScore } from "./recorded-guitar-tablature";
import {
  beginRecognitionDiagnostics,
  type RecognitionTrace
} from "./recognition-diagnostics";
import { normalizedTablatureText, normalizeTablature } from "./tablature";
import {
  inferSongAccompanimentAsync,
  recoverRecurringChordChanges,
  refineChordChangesNearEstimatedWords,
  supplementFilteredStereoAccompaniment,
  supplementSongAccompaniment,
  type SongAccompaniment
} from "./song-accompaniment";
import { allRhythms } from "./accompaniment-patterns";
import { lookupRecordingLyrics } from "./song-autofill/lyrics";
import {
  completeLyricsFromReferencesAsync,
  compressedLyricClipStart,
  lyricSearchIdentity,
  openingTimingClipStart,
  reanchorEstimatedLyricPrefix,
  realignCompressedLyrics,
  refineOpeningBoundaryWord,
  refineEstimatedLyricTiming,
  refineStretchedLineTiming,
  stretchedLineTimingClip
} from "./song-lyrics-reference";
import {
  songLyricsLanguageHint,
  transcribeSelectedSong,
  transcribeTimingClip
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
  contentSource?: FormValues["contentSource"];
  title: string;
  artist: string;
  duration: number;
  segments: ChordSegment[];
  key?: string | null;
  tempo?: number;
  observedSegments?: ChordSegment[];
  accompaniment?: SongAccompaniment;
  tablature?: FormValues["tablature"];
  lyricWords?: LyricWord[];
  lyricsError?: LocalLyricsError;
}
interface SelectedSong {
  token: string;
  uri: string;
  title: string;
  artist: string;
  fileName?: string;
  analysisUri?: string;
}
type RecognizedRecording = {
  title: string;
  artist: string;
  album?: string;
  duration?: number;
};
interface MusicPicker {
  pickSong(): Promise<SelectedSong>;
  pickSongForAnalysis?(uploadAudio: boolean): Promise<SelectedSong>;
  matchSongForAnalysis?(
    identity: RecognizedRecording
  ): Promise<SelectedSong | null>;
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

async function recognizeAccompaniment(
  raw: unknown,
  result: ReturnType<typeof decodeLocalChords>,
  segments: ChordSegment[],
  cancelled: () => boolean
): Promise<SongAccompaniment | undefined> {
  if (!record(raw)) return;
  let guitar: Record<string, unknown> | undefined;
  let alternate = result.segments;
  if (record(raw.guitarEvidence)) {
    try {
      const decoded = decodeLocalChords(raw.guitarEvidence);
      if (Math.abs(decoded.duration - result.duration) <= 0.08) {
        guitar = raw.guitarEvidence;
        alternate = theoryChordDraft(decoded.segments, decoded.key ?? null);
      }
    } catch {
      // An optional guitar track must not invalidate the song import.
    }
  }
  const evidence = guitar
    ? {
        tempo: raw.tempo,
        rhythmGrid: raw.rhythmGrid,
        noteEvents: guitar.noteEvents,
        noteEventsVersion: guitar.noteEventsVersion,
        noteEventsTruncated: guitar.noteEventsTruncated
      }
    : raw;
  let primary = await inferSongAccompanimentAsync(
    { ...evidence, segments },
    result.duration,
    cancelled
  );
  const panned = record(raw.pannedChannelNoteEvidence)
    ? raw.pannedChannelNoteEvidence
    : undefined;
  const filtered = panned ?? raw.filteredStereoNoteEvidence;
  if (primary && !guitar && record(filtered)) {
    primary = supplementFilteredStereoAccompaniment(
      primary,
      await inferSongAccompanimentAsync(
        {
          tempo: raw.tempo,
          rhythmGrid: raw.rhythmGrid,
          noteEvents: filtered.noteEvents,
          noteEventsVersion: filtered.noteEventsVersion,
          noteEventsTruncated: filtered.noteEventsTruncated,
          segments
        },
        result.duration,
        cancelled
      ),
      raw.stereoNoteEvidence,
      segments,
      result.duration,
      Boolean(panned)
    );
  }
  if (
    !primary ||
    (!guitar &&
      !segments.some(
        (segment, index) => segment.chord !== alternate[index]?.chord
      ))
  )
    return primary;
  return supplementSongAccompaniment(
    primary,
    await inferSongAccompanimentAsync(
      { ...evidence, segments: alternate },
      result.duration,
      cancelled
    )
  );
}

async function performanceFromAudio(
  raw: unknown,
  result: ReturnType<typeof decodeLocalChords>,
  segments: ChordSegment[],
  cancelled: () => boolean,
  trace?: RecognitionTrace
) {
  if (record(raw) && raw.stemScore) {
    const tablature = normalizeTablature(raw.stemScore);
    if (!tablature) throw new Error("AudioAnalysisFailed");
    if (__DEV__)
      console.info(
        "FreeTuneScore",
        tablature.tempo,
        tablature.notes.length,
        tablature.tracks?.map((track) => track.notes.length)
      );
    return {
      tablature,
      accompaniment: measuredAccompaniment(
        tablature,
        undefined,
        result.duration
      )
    };
  }
  // Gridded attacks carry their own timing. Match presets only for
  // legacy evidence or if the new score could not be constructed.
  let accompaniment =
    record(raw) && raw.rhythmGrid
      ? undefined
      : await recognizeAccompaniment(raw, result, segments, cancelled);
  const tablature = recordedGuitarScore(
    raw,
    result.duration,
    segments,
    accompaniment,
    trace
  );
  if (!tablature && record(raw) && raw.rhythmGrid)
    accompaniment = await recognizeAccompaniment(
      raw,
      result,
      segments,
      cancelled
    );
  return {
    tablature,
    accompaniment:
      record(raw) && raw.rhythmGrid
        ? measuredAccompaniment(tablature, accompaniment, result.duration)
        : accompaniment
  };
}

let active: { cancelled: boolean; controller?: AbortController } | undefined;
let cancelling: Promise<void> | undefined;
export const localChordError = (error: unknown): string =>
  record(error) && typeof error.code === "string"
    ? error.code
    : error instanceof Error
      ? error.message
      : "AudioAnalysisFailed";

function withoutOpeningMusicCue(words: LyricWord[]): LyricWord[] {
  const [first, second] = words;
  return first &&
    second &&
    first.start < 0.5 &&
    first.end < 1 &&
    second.start - first.end >= 2 &&
    /^(?:music|музыка|музика)[.!]?$/iu.test(first.word.trim())
    ? words.slice(1)
    : words;
}

export async function recognizeCatalogSong(
  identity: RecognizedRecording,
  onPhase: Parameters<typeof recognizeLocalSong>[0],
  signal: AbortSignal
) {
  if (signal.aborted) throw new Error("Cancelled");
  await chooseModal(signal);
  if (signal.aborted) throw new Error("Cancelled");
  if (usePreferences.getState().modalAnalysis !== "cloud") return null;
  try {
    return await recognizeLocalSong(onPhase, false, {
      catalog: identity,
      signal
    });
  } catch (error) {
    if (!(error instanceof Error) || error.message !== "CatalogUnavailable")
      throw error;
    await waitForAnalysisForeground(signal);
    if (signal.aborted || !(await confirmLocalAnalysis(signal)))
      throw new Error("Cancelled");
    return null;
  }
}

export async function recognizeMatchedLocalSong(
  identity: RecognizedRecording,
  onPhase: Parameters<typeof recognizeLocalSong>[0],
  signal: AbortSignal
) {
  if (
    Platform.OS !== "ios" ||
    !localSongChordsSupported() ||
    !picker()?.matchSongForAnalysis
  )
    return null;
  try {
    return await recognizeLocalSong(
      onPhase,
      false,
      { match: identity, signal },
      false
    );
  } catch (error) {
    if (
      signal.aborted ||
      !(error instanceof Error) ||
      error.message !== "MusicSongUnavailable"
    )
      throw error;
    return null;
  }
}

export async function recognizeLocalSong(
  onPhase: (
    phase: "selecting" | "analyzing" | "transcribing" | CloudPhase
  ) => void,
  uploadAudio = false,
  input?: (
    | { song: SelectedSong }
    | { match: RecognizedRecording }
    | { catalog: RecognizedRecording }
  ) & {
    signal: AbortSignal;
  },
  tryCloud = uploadAudio || !!input,
  resume?: PendingAnalysis
): Promise<LocalSongChords> {
  if (!localSongChordsSupported()) throw new Error("AnalysisUnsupported");
  if (active || cancelling) throw new Error("Busy");
  if (input?.signal.aborted) throw new Error("Cancelled");
  const job = { cancelled: false, controller: new AbortController() };
  const match = input && "match" in input ? input.match : undefined;
  const catalog = input && "catalog" in input ? input.catalog : undefined;
  const source =
    !resume && (!input || match) && Platform.OS === "ios"
      ? picker()
      : undefined;
  const engine = analyzer()!;
  active = job;
  const stopInput = () => void cancelLocalSong().catch(() => {});
  input?.signal.addEventListener("abort", stopInput, { once: true });
  // Revocation must also stop work already awaiting the picker, file or server.
  const unsubscribe = usePreferences.subscribe((next, previous) => {
    if (
      (tryCloud &&
        previous.modalAnalysis === "cloud" &&
        next.modalAnalysis !== "cloud") ||
      (uploadAudio && previous.lyricsCloudConsent && !next.lyricsCloudConsent)
    )
      stopInput();
  });
  let selected: SelectedSong | undefined;
  let acknowledge: (() => Promise<void>) | undefined;
  let diagnostic: Awaited<ReturnType<typeof beginRecognitionDiagnostics>>;
  let completed: LocalSongChords | undefined;
  const temporaryClips: string[] = [];
  try {
    const remoteIdentity = resume ?? catalog;
    if (remoteIdentity) {
      uploadAudio = false;
      selected = {
        title: remoteIdentity.title,
        artist: remoteIdentity.artist,
        uri: "",
        token: ""
      };
    } else if (match) {
      selected = (await source?.matchSongForAnalysis?.(match)) ?? undefined;
    } else if (input && "song" in input) {
      selected = input.song;
    } else {
      onPhase("selecting");
      selected = await (source
        ? (source.pickSongForAnalysis?.(uploadAudio || tryCloud) ??
          source.pickSong())
        : pickAndroidSong());
    }
    if (job.cancelled) throw new Error("Cancelled");
    if (
      !selected ||
      typeof selected.token !== "string" ||
      (!remoteIdentity &&
        (!selected.token ||
          typeof selected.uri !== "string" ||
          (!selected.uri.startsWith("file://") &&
            !(
              Platform.OS === "android" && selected.uri.startsWith("content://")
            )))) ||
      typeof selected.title !== "string" ||
      typeof selected.artist !== "string"
    )
      throw new Error("MusicSongUnavailable");
    if (!tryCloud || usePreferences.getState().modalAnalysis !== "cloud")
      onPhase("analyzing");
    diagnostic = await beginRecognitionDiagnostics();
    if (job.cancelled) throw new Error("Cancelled");
    const analysisUri =
      source && selected.analysisUri?.startsWith("file://")
        ? selected.analysisUri
        : selected.uri;
    const analyze = async () => {
      // Explicit device-only selection always wins, including on a retry.
      if (tryCloud && usePreferences.getState().modalAnalysis !== "device") {
        const remote = await modalAnalysis(
          selected!.uri,
          job.controller.signal,
          onPhase,
          (value) => {
            decodeLocalChords(value);
            return (
              record(value) &&
              !!value.stemScore &&
              !!normalizeTablature(value.stemScore)
            );
          },
          {
            title: selected!.title,
            artist: selected!.artist,
            catalog,
            resume,
            deferAck: (ack) => {
              acknowledge = ack;
            }
          }
        );
        if (job.cancelled) throw new Error("Cancelled");
        if (remote) return remote;
        await waitForAnalysisForeground(job.controller.signal);
        if (job.cancelled) throw new Error("Cancelled");
        if (catalog) throw new Error("CatalogUnavailable");
        if (resume) throw new Error("AudioAnalysisFailed");
        if (
          usePreferences.getState().modalAnalysis === "cloud" &&
          !(await confirmLocalAnalysis(job.controller.signal))
        )
          throw new Error("Cancelled");
        if (job.cancelled) throw new Error("Cancelled");
        onPhase("analyzing");
      }
      if (resume || catalog) throw new Error("Cancelled");
      return engine.analyzeFile(analysisUri);
    };
    const analysis = analyze().then((nativeResult) => {
      if (typeof nativeResult === "string")
        diagnostic?.trace("native-wire", nativeResult);
      const raw: unknown =
        typeof nativeResult === "string"
          ? JSON.parse(nativeResult)
          : nativeResult;
      diagnostic?.trace("native", raw);
      return { raw, result: decodeLocalChords(raw) };
    });
    const duration = uploadAudio
      ? analysis.then(({ result }) => result.duration)
      : undefined;
    // The duration is needed to validate timestamps, after the upload.
    void duration?.catch(() => {});
    const language = songLyricsLanguageHint(selected.title, selected.artist);
    const timingEvidence = new Map<number, LyricWord[]>();
    const clipFor = source?.transcriptionClip
      ? (start: number) => source.transcriptionClip!(selected!.token, start)
      : engine.transcriptionClip
        ? async (start: number) => {
            const clip = await engine.transcriptionClip!(selected!.uri, start);
            temporaryClips.push(clip);
            return clip;
          }
        : undefined;
    const transcription = duration
      ? transcribeSelectedSong(
          selected.uri,
          duration,
          job.controller.signal,
          clipFor,
          selected.fileName,
          language,
          (start, words) => timingEvidence.set(start, words)
        )
      : undefined;
    void transcription?.catch(() => {});
    const identity = lyricSearchIdentity(selected.title, selected.artist);
    const referenceLookup = transcription
      ? lookupRecordingLyrics(
          identity.title,
          identity.artist,
          job.controller.signal
        ).catch(() => [])
      : undefined;
    const { raw, result } = await analysis;
    if (job.cancelled) throw new Error("Cancelled");
    let segments = recoverRecurringChordChanges(
      raw,
      theoryChordDraft(result.segments, result.key ?? null),
      result.duration
    );
    segments = refineGuitarHarmony(raw, segments, result.duration);
    let lyricWords: LyricWord[] | undefined;
    let lyricsError: LocalLyricsError | undefined;
    if ((catalog || resume) && record(raw) && raw.lyricWords !== undefined) {
      try {
        lyricWords = decodeLyricWords(raw.lyricWords, result.duration);
      } catch {
        // The optional catalog text must not invalidate playable tabs.
        lyricsError = "LyricsUnavailable";
      }
    }
    if (transcription) {
      onPhase("transcribing");
      try {
        lyricWords = withoutOpeningMusicCue(await transcription);
        if (!lyricWords.length) lyricsError = "LyricsUnavailable";
        else if (lyricWords.length >= 16) {
          const recordingWords = lyricWords;
          const references = (await referenceLookup) ?? [];
          lyricWords = await completeLyricsFromReferencesAsync(
            lyricWords,
            references,
            result.duration,
            job.controller.signal
          );
          segments = refineChordChangesNearEstimatedWords(
            raw,
            segments,
            lyricWords,
            result.duration
          );
          if (clipFor) {
            const changes = segments.filter(
              (segment, index) =>
                segment.chord !== "N" &&
                segment.chord !== segments[index - 1]?.chord
            );
            const priority = new Map<number, number>();
            const openingClip = openingTimingClipStart(lyricWords);
            if (openingClip !== undefined)
              priority.set(openingClip, Number.POSITIVE_INFINITY);
            const sparseOpening =
              lyricWords.filter(
                (word) =>
                  word.start >= 15 && word.start < 30 && word.timingEstimated
              ).length >= 8 &&
              recordingWords.filter(
                (word) => word.start >= 15 && word.start < 30
              ).length < 7;
            if (
              lyricWords.filter(
                (word) => word.start < 15 && word.timingEstimated
              ).length >= 3
            )
              priority.set(0, Number.POSITIVE_INFINITY);
            if (sparseOpening) priority.set(15, Number.POSITIVE_INFINITY);
            const compressedClip = compressedLyricClipStart(lyricWords);
            if (compressedClip !== undefined)
              priority.set(compressedClip, Number.POSITIVE_INFINITY);
            const stretchedLine = stretchedLineTimingClip(lyricWords);
            if (stretchedLine)
              priority.set(stretchedLine.start, Number.POSITIVE_INFINITY);
            for (const word of lyricWords) {
              if (
                !word.timingEstimated ||
                !changes.some(
                  ({ start }) =>
                    start >= word.start - 0.25 && start <= word.end + 0.25
                )
              )
                continue;
              const start = Math.max(0, Math.floor(word.start / 12) * 12 - 1);
              priority.set(start, (priority.get(start) ?? 0) + 1);
            }
            const windows = [...priority]
              .sort((a, b) => b[1] - a[1])
              .slice(0, 4);
            const changeTimes = changes.map(({ start }) => start);
            for (let index = 0; index < windows.length; index += 2) {
              if (job.cancelled) break;
              const batch = windows.slice(index, index + 2);
              let exported = Promise.resolve();
              // Keep native exports serial while two independent uploads run
              // concurrently. Apply evidence in the original priority order.
              const results = await Promise.allSettled(
                batch.map(([start]) => {
                  const existing = timingEvidence.get(start);
                  if (existing) return Promise.resolve(existing);
                  const clip = exported.then(() => {
                    if (job.cancelled) throw new Error("Cancelled");
                    return clipFor(start);
                  });
                  exported = clip.then(
                    () => {},
                    () => {}
                  );
                  return clip.then((uri) =>
                    transcribeTimingClip(
                      uri,
                      start,
                      result.duration,
                      job.controller.signal,
                      language
                    )
                  );
                })
              );
              if (job.cancelled) break;
              for (const [offset, item] of results.entries()) {
                if (item.status !== "fulfilled") continue;
                const evidence = item.value;
                if (stretchedLine && batch[offset][0] === stretchedLine.start)
                  lyricWords = refineStretchedLineTiming(
                    lyricWords,
                    evidence,
                    stretchedLine.index
                  );
                if (batch[offset][0] === compressedClip)
                  lyricWords = await realignCompressedLyrics(
                    lyricWords,
                    recordingWords,
                    evidence,
                    references,
                    result.duration,
                    compressedClip,
                    job.controller.signal
                  );
                if (batch[offset][0] === openingClip)
                  lyricWords = refineOpeningBoundaryWord(lyricWords, evidence);
                lyricWords = reanchorEstimatedLyricPrefix(
                  lyricWords,
                  evidence,
                  batch[offset][0]
                );
                lyricWords = refineEstimatedLyricTiming(
                  lyricWords,
                  evidence,
                  recordingWords,
                  changeTimes
                );
              }
              // Keep recovered timing and avoid starting another batch when
              // a request fails or the service runs out of quota.
              if (results.some((item) => item.status === "rejected")) {
                break;
              }
            }
          }
        }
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
    const { tablature, accompaniment } = await performanceFromAudio(
      raw,
      result,
      segments,
      () => job.cancelled,
      diagnostic?.trace
    );
    await waitForAnalysisForeground(job.controller.signal);
    if (job.cancelled) throw new Error("Cancelled");
    completed = {
      ...result,
      ...(record(raw) &&
      record(raw.contentSource) &&
      typeof raw.contentSource.name === "string" &&
      typeof raw.contentSource.url === "string" &&
      raw.contentSource.url.startsWith("https://") &&
      typeof raw.contentSource.credit === "string"
        ? {
            contentSource: {
              name: raw.contentSource.name,
              url: raw.contentSource.url,
              credit: raw.contentSource.credit
            }
          }
        : {}),
      tempo:
        record(raw) && raw.stemScore && tablature
          ? tablature.tempo
          : record(raw) && finite(raw.tempo)
            ? raw.tempo
            : undefined,
      lyricWords,
      lyricsError,
      tablature,
      accompaniment,
      segments,
      observedSegments: segments.some((segment) => segment.theoryAdjusted)
        ? result.segments
        : undefined,
      title: identity.title.slice(0, songFieldLimits.title),
      artist: (selected.artist.trim() || identity.artist).slice(
        0,
        songFieldLimits.band_name
      )
    };
  } finally {
    input?.signal.removeEventListener("abort", stopInput);
    try {
      await diagnostic?.finish(
        completed ? "complete" : job.cancelled ? "cancelled" : "failed"
      );
      job.controller.abort();
      try {
        await Promise.all(
          temporaryClips.map((uri) => FileSystem.unlink(uri).catch(() => {}))
        );
        if (typeof selected?.token === "string")
          source?.releaseSong(selected.token);
      } finally {
        await acknowledge?.();
      }
    } finally {
      unsubscribe();
      if (active === job) active = undefined;
    }
  }
  // Cleanup can outlive the caller's abort listener and the last progress event.
  if (job.cancelled || input?.signal.aborted) throw new Error("Cancelled");
  return completed;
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

type MusicalSection = "intro" | "verse" | "chorus" | "interlude" | "outro";

function musicalSections(
  words: readonly LyricWord[],
  duration: number,
  tempo: number
) {
  const lines: LyricWord[][] = [];
  for (const word of words) {
    if (!lines.length || word.lineStart) lines.push([]);
    lines[lines.length - 1].push(word);
  }
  if (lines.length < 4) return [];
  const text = lines.map((line) =>
    line
      .map(({ word }) => word.toLowerCase().replace(/[^\p{L}\p{N}]/gu, ""))
      .join(" ")
  );
  const chorus = new Set<number>();
  const pairs = new Map<string, number[]>();
  for (let i = 0; i + 1 < lines.length; i++) {
    if (lines[i].length + lines[i + 1].length < 7) continue;
    const key = text[i] + "\n" + text[i + 1];
    const matches = pairs.get(key) ?? [];
    matches.push(i);
    pairs.set(key, matches);
  }
  for (const matches of pairs.values()) {
    if (matches.length < 2 || matches.at(-1)! - matches[0] < 3) continue;
    for (const index of matches) {
      chorus.add(index);
      chorus.add(index + 1);
    }
  }
  const gap = Math.max(5, 480 / tempo);
  const sections: { start: number; kind: MusicalSection }[] = [];
  if (!words[0].timingEstimated && words[0].start >= 2)
    sections.push({ start: 0, kind: "intro" });
  for (const [index, line] of lines.entries()) {
    const kind = chorus.has(index) ? "chorus" : "verse";
    const previous = lines[index - 1]?.at(-1);
    const first = line[0];
    if (
      previous &&
      !previous.timingEstimated &&
      !first.timingEstimated &&
      first.start - previous.end >= gap
    )
      sections.push({ start: previous.end, kind: "interlude" });
    if (sections.at(-1)?.kind !== kind)
      sections.push({ start: sections.length ? first.start : 0, kind });
  }
  const last = words.at(-1)!;
  if (!last.timingEstimated && duration - last.end >= gap)
    sections.push({ start: last.end, kind: "outro" });
  return sections;
}

export function localChordDraft(
  result: LocalSongChords,
  fallbackTitle: string,
  partLabel = "Part",
  introLabel = "Intro",
  labels?: Record<Exclude<MusicalSection, "intro">, string>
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
  const accompaniment = result.accompaniment;
  const rhythmSections: SongAccompaniment["sections"] = [];
  for (const section of accompaniment?.sections ?? []) {
    if (!section.preset) continue;
    const previous = rhythmSections.at(-1);
    if (
      previous?.preset === section.preset &&
      Math.abs(previous.end - section.start) < 0.001
    )
      previous.end = section.end;
    else rhythmSections.push({ ...section });
  }
  const tempo =
    result.tempo ??
    accompaniment?.tempo ??
    (result.tablature?.unmetered ? undefined : result.tablature?.tempo);
  const words = withoutOpeningMusicCue(result.lyricWords ?? []);
  const firstChord = segments.find(({ chord }) => chord !== "N");
  const firstWord = words[0];
  const introEnd =
    firstChord &&
    firstWord &&
    !firstWord.timingEstimated &&
    firstWord.start - firstChord.start >= 2
      ? firstWord.start
      : undefined;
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
    return lyricChordContent(segments, words, start, end);
  };
  let content: string;
  let rhythm: FormValues["rhythm"];
  const structure = labels
    ? musicalSections(words, result.duration, tempo ?? 90)
    : [];
  const latestSectionFirst = [...structure].reverse();
  if (structure.length || rhythmSections.length || introEnd !== undefined) {
    if (rhythmSections.length)
      rhythm = {
        strum: "",
        strumMeter: 4,
        strumDivision: 2,
        strumPreset: "",
        rhythmSections: {}
      };
    const rhythmBoundaries = [
      ...new Set([
        0,
        result.duration,
        ...(introEnd === undefined ? [] : [introEnd]),
        ...rhythmSections.flatMap((section) => [section.start, section.end])
      ])
    ].sort((a, b) => a - b);
    const boundaries = structure.length
      ? [
          ...new Set([
            ...structure.map(({ start }) => start),
            ...rhythmBoundaries.filter(
              (time) =>
                latestSectionFirst.find(({ start }) => start <= time)?.kind ===
                "intro"
            ),
            result.duration
          ])
        ].sort((a, b) => a - b)
      : rhythmBoundaries;
    let introPart = 0;
    let vocalPart = 0;
    const counts = new Map<string, number>();
    content = boundaries
      .slice(0, -1)
      .map((start, index) => {
        const end = boundaries[index + 1];
        const kind = latestSectionFirst.find(
          (section) => section.start <= start
        )?.kind;
        const overlaps = new Map<string, number>();
        for (const section of rhythmSections) {
          const overlap =
            Math.min(end, section.end) - Math.max(start, section.start);
          if (overlap > 0)
            overlaps.set(
              section.preset,
              (overlaps.get(section.preset) ?? 0) + overlap
            );
        }
        const best = [...overlaps].sort((a, b) => b[1] - a[1])[0];
        const preset = allRhythms.find(
          (p) => best && best[1] >= (end - start) * 0.25 && p.id === best[0]
        );
        const phaseSource =
          preset &&
          rhythmSections.find(
            (section) =>
              section.preset === preset.id &&
              section.end > start &&
              section.start < end
          );
        const firstSoundingChord = segments.find(
          (segment) =>
            segment.chord !== "N" && segment.end > start && segment.start < end
        );
        let title =
          introEnd !== undefined && start < introEnd
            ? ++introPart === 1
              ? introLabel
              : `${introLabel} ${introPart}`
            : `${partLabel} ${++vocalPart}`;
        if (kind && labels) {
          const label = kind === "intro" ? introLabel : labels[kind];
          const count = (counts.get(label) ?? 0) + 1;
          counts.set(label, count);
          title = count === 1 ? label : `${label} ${count}`;
        }
        if (preset && rhythm)
          rhythm.rhythmSections[
            title.normalize("NFKC").toLowerCase().replace(/\s+/g, " ")
          ] = {
            strum: preset.pattern,
            strumMeter: preset.meter,
            strumDivision: preset.division,
            strumPreset: preset.id,
            ...(phaseSource &&
              firstSoundingChord &&
              tempo && {
                strumPhaseBeats:
                  ((phaseSource.phase -
                    Math.max(start, firstSoundingChord.start)) *
                    tempo) /
                  60
              })
          };
        return (
          `{start_of_${kind === "chorus" ? "chorus" : "verse"}:${title}}\n` +
          contentFor(start, end)
        );
      })
      .join("\n\n");
  } else content = contentFor(0, result.duration);
  if (!content.trim() && result.tablature)
    content = normalizedTablatureText(result.tablature);
  const chordTiming =
    tempo && tempo >= 30 && tempo <= 300 && cues.length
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
    ...(result.contentSource ? { contentSource: result.contentSource } : {}),
    ...(rhythm ? { rhythm } : {}),
    ...(result.tablature ? { tablature: result.tablature } : {}),
    ...(chordTiming
      ? { chordTiming, tempo }
      : result.tablature && tempo
        ? { tempo }
        : {}),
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
    let segments = recoverRecurringChordChanges(
      raw,
      theoryChordDraft(result.segments, result.key ?? null),
      result.duration
    );
    segments = refineGuitarHarmony(raw, segments, result.duration);
    const { tablature, accompaniment } = await performanceFromAudio(
      raw,
      result,
      segments,
      () => job.cancelled
    );
    return {
      ...result,
      tempo: record(raw) && finite(raw.tempo) ? raw.tempo : undefined,
      ...(record(raw) && raw.lyricWords !== undefined
        ? { lyricWords: decodeLyricWords(raw.lyricWords, result.duration) }
        : {}),
      tablature,
      accompaniment,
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
