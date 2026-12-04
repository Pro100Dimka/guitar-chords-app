import type { ChordSegment } from "./local-song-chords";

export interface LyricWord {
  word: string;
  start: number;
  end: number;
}

/** Untrusted ASR output stays a draft; timestamps do not prove word accuracy. */
export function decodeLyricWords(
  value: unknown,
  duration: number
): LyricWord[] {
  if (
    !Number.isFinite(duration) ||
    duration < 1 ||
    duration > 900 ||
    !Array.isArray(value) ||
    value.length > 18000
  )
    throw new Error("InvalidLyrics");
  return value
    .map((item): LyricWord => {
      if (
        !item ||
        typeof item !== "object" ||
        typeof item.word !== "string" ||
        !item.word.trim() ||
        item.word.length > 200 ||
        typeof item.start !== "number" ||
        !Number.isFinite(item.start) ||
        typeof item.end !== "number" ||
        !Number.isFinite(item.end) ||
        item.start < 0 ||
        item.end < item.start ||
        item.end > duration + 0.05
      )
        throw new Error("InvalidLyrics");
      return {
        word: item.word,
        start: Math.min(duration, item.start),
        end: Math.min(duration, item.end)
      };
    })
    .sort((a, b) => a.start - b.start);
}

// ASR text must not turn into ChordPro chords or section directives on import.
const literalWord = (word: string) =>
  Array.from(word)
    .map((char) =>
      char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127 ? " " : char
    )
    .join("")
    .replace(/[\[\]{}]/g, "")
    .replace(/\s+/g, " ")
    .trim();

/** Join independent chord and word timelines without filling missing lyrics. */
export function lyricChordContent(
  segments: readonly ChordSegment[],
  words: readonly LyricWord[],
  start: number,
  end: number
): string {
  const events = [
    ...segments
      .filter((s) => s.start < end && s.end > start && s.chord !== "N")
      .map((s) => ({
        time: Math.max(start, s.start),
        text: `[${s.chord}]`,
        wordEnd: null as number | null
      })),
    ...words
      .filter((w) => w.start >= start && w.start < end)
      .map((w) => ({
        time: w.start,
        text: literalWord(w.word),
        wordEnd: w.end
      }))
  ].sort(
    (a, b) =>
      a.time - b.time || Number(a.wordEnd !== null) - Number(b.wordEnd !== null)
  );
  const lines: string[] = [];
  let line = "";
  let lastWordEnd: number | undefined;
  const flush = () => {
    if (line) lines.push(line);
    line = "";
  };
  for (const event of events) {
    if (!event.text) continue;
    if (
      line &&
      (line.length + event.text.length > 80 ||
        (lastWordEnd !== undefined && event.time - lastWordEnd > 1.2))
    ) {
      flush();
      lastWordEnd = undefined;
    }
    line += (line && !line.endsWith("]") ? " " : "") + event.text;
    if (event.wordEnd !== null) lastWordEnd = event.wordEnd;
  }
  flush();
  return lines.join("\n");
}
