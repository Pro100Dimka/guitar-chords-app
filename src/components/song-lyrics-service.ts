import { FileSystem } from "react-native-file-access";
import { decodeLyricWords } from "./song-lyrics";

// The provider credential is a Worker secret, never part of the mobile bundle.
const productionEndpoint =
  "https://freetune-lyrics.pro100dimka-and.workers.dev/transcribe";
export const LYRICS_CONSENT_VERSION = 1;

export function lyricsServiceURL(): string | null {
  return productionEndpoint;
}

/** Called only after explicit audio-upload consent in the import screen. */
export async function transcribeSelectedSong(
  uri: string,
  duration: number,
  signal: AbortSignal,
  leadingClip?: (start: number) => Promise<string>,
  fileName?: string
) {
  if (!Number.isFinite(duration) || duration < 1 || duration > 900)
    throw new Error("InvalidLyrics");
  const full = await transcribeFile(uri, duration, signal, undefined, fileName);
  if (
    !leadingClip ||
    duration < 30 ||
    full.words.filter((w) => w.start < 30).length >= 3
  )
    return full.words;
  let words = full.words;
  for (const start of [0, 15]) {
    try {
      if (signal.aborted) throw new Error("Cancelled");
      const clip = await leadingClip(start);
      const retry = await transcribeFile(clip, 15, signal, full.language);
      if (retry.words.length < 7 || !retry.reliable) continue;
      words = words.filter((w) => w.start < start || w.start >= start + 15);
      words.push(
        ...retry.words.map((w) => ({
          ...w,
          start: start + w.start,
          end: Math.min(start + 15, start + w.end)
        }))
      );
    } catch {
      if (signal.aborted) throw new Error("Cancelled");
      break;
    }
  }
  return words.sort((a, b) => a.start - b.start);
}

async function transcribeFile(
  uri: string,
  duration: number,
  signal: AbortSignal,
  language?: string,
  fileName?: string
) {
  const endpoint = lyricsServiceURL();
  if (!endpoint || !/^(file|content):\/\//.test(uri))
    throw new Error("LyricsUnavailable");
  const stat = await FileSystem.stat(uri);
  if (!Number.isFinite(stat.size) || stat.size < 1 || stat.size > 25_000_000)
    throw new Error("LyricsFileTooLarge");
  if (signal.aborted) throw new Error("Cancelled");
  const form = new FormData();
  const formats = {
    wav: "audio/wav",
    m4a: "audio/mp4",
    mp4: "audio/mp4",
    mp3: "audio/mpeg",
    flac: "audio/flac",
    ogg: "audio/ogg",
    opus: "audio/ogg"
  };
  const extension = (fileName ?? uri).split(".").pop()?.toLowerCase();
  const format =
    extension && Object.prototype.hasOwnProperty.call(formats, extension)
      ? (extension as keyof typeof formats)
      : uri.startsWith("file://") && !fileName
        ? "m4a"
        : undefined;
  if (!format) throw new Error("LyricsUnavailable");
  form.append("audio", { uri, type: formats[format], name: "audio." + format });
  if (language) form.append("language", language);
  const controller = new AbortController();
  const cancel = () => controller.abort();
  signal.addEventListener("abort", cancel);
  const timeout = setTimeout(cancel, 125000);
  try {
    const response = await fetch(endpoint, {
      method: "POST",
      body: form,
      credentials: "omit",
      signal: controller.signal
    });
    if (!response.ok)
      throw new Error(
        response.status === 429 ? "LyricsQuota" : "LyricsUnavailable"
      );
    const value: unknown = await response.json();
    if (!value || typeof value !== "object" || !("words" in value))
      throw new Error("LyricsUnavailable");
    const metadata = value as { language?: unknown; segments?: unknown };
    const language =
      typeof metadata.language === "string" &&
      /^[a-z]{2,3}$/.test(metadata.language)
        ? metadata.language
        : undefined;
    const reliable =
      Array.isArray(metadata.segments) &&
      metadata.segments.length > 0 &&
      metadata.segments.every(
        (s) =>
          s &&
          typeof s === "object" &&
          typeof s.no_speech_prob === "number" &&
          s.no_speech_prob <= 0.5 &&
          typeof s.avg_logprob === "number" &&
          s.avg_logprob >= -0.6
      );
    return {
      words: decodeLyricWords(value.words, duration),
      language,
      reliable
    };
  } finally {
    clearTimeout(timeout);
    signal.removeEventListener("abort", cancel);
  }
}
