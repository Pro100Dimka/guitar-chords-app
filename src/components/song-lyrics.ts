import type { ChordSegment } from "./local-song-chords";

export interface LyricWord {
  word: string;
  start: number;
  end: number;
}

const cyrillic = /[\u0400-\u052f]/u;
const misdecoded = /[ÐÑÒРСТ][^\x00-\x7f]/u;
const legacyBytes = new Map<string, Map<string, number>>();

function cleanTranscriptWord(word: string): string {
  // Recover only a complete, reversible UTF-8 word. Plain Cyrillic, Latin
  // interjections and mixed-language lyrics must survive as entered.
  if (misdecoded.test(word) && !word.includes("\ufffd")) {
    const { TextDecoder } = require("@sinonjs/text-encoding");
    for (const encoding of ["windows-1251", "windows-1252", "latin1-bytes"]) {
      let reverse = legacyBytes.get(encoding);
      if (!reverse) {
        reverse = new Map();
        const decoder =
          encoding === "latin1-bytes" ? null : new TextDecoder(encoding);
        for (let byte = 0; byte < 256; byte++) {
          const char = decoder
            ? decoder.decode(Uint8Array.of(byte))
            : String.fromCharCode(byte);
          if (char.length === 1 && char !== "\ufffd") reverse.set(char, byte);
        }
        legacyBytes.set(encoding, reverse);
      }
      const bytes = Array.from(word, (char) => reverse!.get(char));
      if (bytes.some((byte) => byte === undefined)) continue;
      try {
        const restored: string = new TextDecoder("utf-8", {
          fatal: true
        }).decode(Uint8Array.from(bytes as number[]));
        if (
          restored !== word &&
          cyrillic.test(restored) &&
          !/\p{Cc}/u.test(restored)
        )
          return restored.normalize("NFC");
      } catch {
        // Another legacy mapping may fit; invalid UTF-8 is never substituted.
      }
    }
  }
  return word.normalize("NFC");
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
  return (
    value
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
          word: cleanTranscriptWord(item.word),
          start: Math.min(duration, item.start),
          end: Math.min(duration, item.end)
        };
      })
      // A replacement symbol means the original bytes are gone. Treat the word
      // as missing so the existing short-window recovery can try it again.
      .filter((item) => !item.word.includes("\ufffd"))
      .sort((a, b) => a.start - b.start)
  );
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
  const sectionWords = words.filter(
    (word) => word.start >= start && word.start < end
  );
  let wordIndex = 0;
  const events = [
    ...segments
      .filter((s) => s.start < end && s.end > start && s.chord !== "N")
      .map((s) => {
        const time = Math.max(start, s.start);
        while (
          wordIndex < sectionWords.length &&
          sectionWords[wordIndex].start < time
        )
          wordIndex++;
        const previous = sectionWords[wordIndex - 1];
        // A small detection lag should leave the chord on the syllable
        // already beginning rather than moving it to the next word.
        const anchor =
          previous && time <= previous.end && time - previous.start <= 0.13
            ? previous.start
            : time;
        return {
          time: anchor,
          text: `[${s.chord}]`,
          wordEnd: null as number | null
        };
      }),
    ...sectionWords.map((w) => ({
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
