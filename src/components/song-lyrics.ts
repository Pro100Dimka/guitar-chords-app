import type { ChordSegment } from "./local-song-chords";

export interface LyricWord {
  word: string;
  start: number;
  end: number;
  timingEstimated?: true;
  lineStart?: true;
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
          ...(item.lineStart === true ? { lineStart: true } : {}),
          ...(item.timingEstimated === true ? { timingEstimated: true } : {}),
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
  word
    .replace(/[\x00-\x1f\x7f]/g, " ")
    .replace(/[\[\]{}]/g, "")
    .replace(/\s+/g, " ")
    .trim();

export function orderedLyricWords(words: readonly LyricWord[]) {
  let previousStart = -Infinity;
  let corrected: LyricWord[] | undefined;
  for (let i = 0; i < words.length; i++) {
    const word = words[i];
    // Recognition windows can overlap and stamp the next printed word
    // before the previous one. Keep the lyric's order when placing chords.
    const onset =
      word.start < previousStart ? previousStart + 0.001 : word.start;
    previousStart = onset;
    if (onset !== word.start) {
      corrected ??= words.slice();
      corrected[i] = { ...word, start: onset, end: Math.max(onset, word.end) };
    }
  }
  return corrected ?? words;
}

/** Join independent chord and word timelines without filling missing lyrics. */
export function lyricChordContent(
  segments: readonly ChordSegment[],
  words: readonly LyricWord[],
  start: number,
  end: number
): string {
  const sectionWords = orderedLyricWords(words).filter(
    (word) => word.start >= start && word.start < end
  );
  const lineStarts = sectionWords
    .filter((word) => word.lineStart)
    .map((word) => word.start);
  const wordChords = new Map<number, { time: number; chord: string }[]>();
  const onsetTolerance = 0.04;
  let wordIndex = 0;
  const events = [
    ...segments
      .filter((s) => s.start < end && s.end > start && s.chord !== "N")
      .flatMap((s, chordIndex) => {
        const time = Math.max(start, s.start);
        while (
          wordIndex < sectionWords.length &&
          sectionWords[wordIndex].start < time
        )
          wordIndex++;
        const previous = sectionWords[wordIndex - 1];
        const elapsed = previous ? time - previous.start : 0;
        // The recognizer can pin a long first word to the file boundary.
        // Avoid splitting that word for the chord already sounding at launch.
        if (
          chordIndex === 0 &&
          start === 0 &&
          wordIndex === 1 &&
          previous.start === 0 &&
          previous.end >= 1 &&
          time <= 0.2
        )
          return [{ time: 0, text: `[${s.chord}]`, wordEnd: null }];
        if (
          previous &&
          time < previous.end &&
          (elapsed > onsetTolerance || previous.timingEstimated) &&
          (!previous.timingEstimated ||
            (sectionWords[wordIndex]?.lineStart &&
              previous.end - previous.start <= 1.2)) &&
          Array.from(literalWord(previous.word)).length > 1
        ) {
          const index = wordIndex - 1;
          const chords = wordChords.get(index) ?? [];
          chords.push({ time, chord: s.chord });
          wordChords.set(index, chords);
          return [];
        }
        // A small detection lag should leave the chord on the syllable
        // already beginning rather than moving it to the next word.
        const anchor =
          previous &&
          !previous.timingEstimated &&
          time <= previous.end &&
          elapsed <= onsetTolerance
            ? previous.start
            : time;
        return [
          {
            time: anchor,
            text: `[${s.chord}]`,
            wordEnd: null as number | null
          }
        ];
      }),
    ...sectionWords.map((w, index) => {
      const text = literalWord(w.word);
      const chords = wordChords.get(index);
      if (!chords) return { time: w.start, text, wordEnd: w.end };
      const letters = Array.from(text);
      let position = 0;
      let annotated = "";
      for (const { time, chord } of chords) {
        // Keep an original word together and render the change at the
        // nearest character position within its measured vocal interval.
        const offset = w.timingEstimated
          ? 0
          : Math.min(
              letters.length - 1,
              Math.max(
                1,
                Math.round(
                  ((time - w.start) / (w.end - w.start)) * letters.length
                )
              )
            );
        annotated += letters.slice(position, offset).join("") + `[${chord}]`;
        position = offset;
      }
      return {
        time: w.start,
        text: annotated + letters.slice(position).join(""),
        wordEnd: w.end
      };
    })
  ].sort(
    (a, b) =>
      a.time - b.time || Number(a.wordEnd !== null) - Number(b.wordEnd !== null)
  );
  const lines: string[] = [];
  let line = "";
  let lyricLength = 0;
  let lastWordEnd: number | undefined;
  let trailingChordTime: number | undefined;
  const flush = () => {
    if (line) lines.push(line);
    line = "";
    lyricLength = 0;
    trailingChordTime = undefined;
  };
  let nextLine = 0;
  for (const event of events) {
    if (!event.text) continue;
    const beginsLine = lineStarts[nextLine] <= event.time;
    while (lineStarts[nextLine] <= event.time) nextLine++;
    const wordLength =
      event.wordEnd === null ? 0 : event.text.replace(/\[[^\]]*\]/g, "").length;
    const spaceLength = line.endsWith("]") ? 0 : 1;
    const wrapsWord =
      wordLength > 0 &&
      lyricLength > 0 &&
      lyricLength + spaceLength + wordLength > 80;
    if (
      line &&
      (beginsLine ||
        (lineStarts.length === 0 &&
          ((sectionWords.length === 0 &&
            line.length + event.text.length > 80) ||
            wrapsWord ||
            (lastWordEnd !== undefined && event.time - lastWordEnd > 1.2))))
    ) {
      // A chord in the short breath before a reference line belongs with
      // the incoming phrase. Leave instrumental changes before longer gaps.
      const leadsReferenceLine =
        beginsLine &&
        event.wordEnd !== null &&
        lastWordEnd !== undefined &&
        trailingChordTime !== undefined &&
        trailingChordTime >= lastWordEnd &&
        event.time - trailingChordTime <= 0.5;
      const leadingChords =
        wrapsWord || leadsReferenceLine
          ? line.match(/(?:\[[^\]]+\])+$/)?.[0]
          : "";
      if (leadingChords) line = line.slice(0, -leadingChords.length).trimEnd();
      flush();
      line = leadingChords ?? "";
      lastWordEnd = undefined;
    }
    if (line) {
      const space = line.endsWith("]") ? "" : " ";
      line += space;
      lyricLength += space.length;
    }
    line += event.text;
    lyricLength += wordLength;
    if (event.wordEnd === null) trailingChordTime ??= event.time;
    else {
      lastWordEnd = event.wordEnd;
      trailingChordTime = undefined;
    }
  }
  flush();
  return lines.join("\n");
}
