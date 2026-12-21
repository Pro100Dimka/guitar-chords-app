import { FileSystem } from "react-native-file-access";
import { decodeLyricWords, type LyricWord } from "./song-lyrics";

// The provider credential is a Worker secret, never part of the mobile bundle.
const productionEndpoint =
  "https://freetune-lyrics.pro100dimka-and.workers.dev/transcribe";
export const LYRICS_CONSENT_VERSION = 1;

export function lyricsServiceURL(): string | null {
  return productionEndpoint;
}

export function songLyricsLanguageHint(title: string, artist: string) {
  const ukrainian = /[іїєґ]/iu;
  const russian = /[ыэъё]/iu;
  const hints = new Set<"ru" | "uk">();
  for (const label of [title, artist]) {
    const uk = ukrainian.test(label.normalize("NFC"));
    const ru = russian.test(label.normalize("NFC"));
    if (uk && ru) return undefined;
    if (uk || ru) hints.add(uk ? "uk" : "ru");
  }
  return hints.size === 1 ? [...hints][0] : undefined;
}

/** Called only after explicit audio-upload consent in the import screen. */
export async function transcribeSelectedSong(
  uri: string,
  duration: number | Promise<number>,
  signal: AbortSignal,
  leadingClip?: (start: number) => Promise<string>,
  fileName?: string,
  languageHint?: "ru" | "uk",
  onTimingEvidence?: (start: number, words: LyricWord[]) => void
) {
  if (
    typeof duration === "number" &&
    (!Number.isFinite(duration) || duration < 1 || duration > 900)
  )
    throw new Error("InvalidLyrics");
  const full = await transcribeFile(
    uri,
    duration,
    signal,
    languageHint,
    fileName
  );
  duration = await duration;
  if (signal.aborted) throw new Error("Cancelled");
  if (!leadingClip || duration < 30) return full.words;
  const windows: { start: number; from: number; to: number }[] = [];
  if (full.words.filter((word) => word.start < 15).length < 7)
    windows.push({ start: 0, from: 0, to: 15 });
  if (
    full.words.filter((word) => word.start >= 15 && word.start < 30).length < 7
  )
    windows.push({ start: 15, from: 15, to: 30 });
  let coveredUntil = 0;
  const gaps: { from: number; to: number }[] = [];
  for (const word of full.words) {
    const from = Math.max(30, coveredUntil);
    if (coveredUntil >= 15 && word.start - from >= 9)
      gaps.push({ from, to: word.start });
    coveredUntil = Math.max(coveredUntil, word.end);
  }
  if (coveredUntil >= 30 && duration - coveredUntil >= 16)
    gaps.push({ from: coveredUntil, to: duration });
  for (const gap of gaps.sort((a, b) => b.to - b.from - (a.to - a.from))) {
    for (
      let start = Math.floor(gap.from);
      start + 4 < gap.to && windows.length < 5;
      start += 15
    )
      windows.push({ start: Math.min(start, 885), ...gap });
  }
  let words = full.words.slice();
  type Retry = Awaited<ReturnType<typeof transcribeFile>>;
  let pending: Promise<PromiseSettledResult<Retry>[]> | undefined;
  let quotaReached = false;
  for (let index = 0; index < windows.length; index++) {
    const { start, from, to } = windows[index];
    const offset = index % 2;
    if (offset === 0) {
      if (quotaReached) break;
      // The native picker exports one clip at a time. Upload the first clip
      // during the second export, then apply both results in timeline order.
      let exported = Promise.resolve();
      pending = Promise.allSettled(
        windows.slice(index, index + 2).map((window) => {
          const clip = exported.then(() => {
            if (signal.aborted) throw new Error("Cancelled");
            return leadingClip(window.start);
          });
          exported = clip.then(
            () => {},
            () => {}
          );
          // Whisper's last word can extend slightly past the PCM window.
          return clip.then((uri) =>
            transcribeFile(uri, 15.5, signal, languageHint ?? full.language)
          );
        })
      );
    }
    const settled = (await pending!)[offset];
    if (signal.aborted) throw new Error("Cancelled");
    try {
      if (settled.status === "rejected") throw settled.reason;
      const retry = settled.value;
      if (!retry.reliable) continue;
      const clipWords = absoluteClipWords(retry.words, start, duration);
      onTimingEvidence?.(start, clipWords);
      if (
        to <= 30 &&
        retry.words.length === 1 &&
        /^(?:music|музыка|музика)[.!]?$/iu.test(retry.words[0].word.trim())
      ) {
        const isolated = words.filter(
          (word) => word.start >= from && word.end <= to
        );
        const [word] = isolated;
        const position = word ? words.indexOf(word) : -1;
        if (
          isolated.length === 1 &&
          word.end - word.start <= 2.5 &&
          (position === 0 || word.start - words[position - 1].end >= 3) &&
          (position + 1 === words.length ||
            words[position + 1].start - word.end >= 3)
        )
          words = words.filter((item) => item !== word);
        continue;
      }
      const candidates = clipWords.filter(
        (word) => word.start >= from && word.start < to
      );
      const original = words.filter(
        (word) =>
          word.start >= start &&
          word.start < start + 15 &&
          word.start >= from &&
          word.start < to
      );
      if (candidates.length < Math.max(7, original.length + 4)) continue;
      // A sparse prefix may contain a single erroneous full-pass timestamp.
      // Inside the song only fill uncovered time and retain established words.
      if (to <= 30)
        words = words.filter((word) => word.start < from || word.start >= to);
      words.push(
        ...candidates.filter(
          (word) =>
            !words.some(
              (existing) =>
                existing.start < word.end && word.start < existing.end
            )
        )
      );
    } catch (error) {
      if (error instanceof Error && error.message === "LyricsQuota")
        quotaReached = true;
    }
  }
  return words.sort((a, b) => a.start - b.start);
}

function absoluteClipWords(
  words: readonly LyricWord[],
  start: number,
  duration: number
) {
  return words
    .filter((word) => word.start < 15 && start + word.start < duration)
    .map((word) => ({
      ...word,
      start: start + word.start,
      end: Math.min(duration, start + 15, start + word.end)
    }));
}

export async function transcribeTimingClip(
  uri: string,
  start: number,
  duration: number,
  signal: AbortSignal,
  language?: "ru" | "uk"
): Promise<LyricWord[]> {
  const result = await transcribeFile(
    uri,
    15.5,
    signal,
    language,
    undefined,
    20000
  );
  if (signal.aborted) throw new Error("Cancelled");
  if (!result.reliable) return [];
  return absoluteClipWords(result.words, start, duration);
}

async function transcribeFile(
  uri: string,
  duration: number | Promise<number>,
  signal: AbortSignal,
  language?: string,
  fileName?: string,
  timeoutMs = 125000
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
  const timeout = setTimeout(cancel, timeoutMs);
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
      words: decodeLyricWords(value.words, await duration),
      language,
      reliable
    };
  } finally {
    clearTimeout(timeout);
    signal.removeEventListener("abort", cancel);
  }
}
