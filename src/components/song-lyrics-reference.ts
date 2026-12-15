import { isChordLine, isSectionBoundary } from "../screens/song/chords";
import {
  finishParser,
  finishParserAsync,
  type ParserWork
} from "./cooperative-work";
import type { LyricWord } from "./song-lyrics";

export interface LyricReference {
  content: string;
  duration: number | null;
}

export function lyricSearchIdentity(title: string, artist: string) {
  const combined =
    title.match(/^(.+?)(?:\s+[-–—]\s*|\s*[-–—]\s+)(.+)$/u) ??
    title.match(/^(.+?)-(?=\p{Lu})(.+)$/u);
  if (!combined) return { title, artist };
  const [, prefix, track] = combined;
  const performer = prefix.trim();
  if (!performer || !track.trim()) return { title, artist };
  const tag = artist.trim().toLowerCase();
  if (
    tag &&
    tag !== performer.toLowerCase() &&
    !tag.startsWith(performer.toLowerCase() + " - ")
  )
    return { title, artist };
  return { title: track.trim(), artist: performer };
}

const key = (word: string) =>
  word
    .normalize("NFKC")
    .toLowerCase()
    .replace(/ё/g, "е")
    .replace(/[^\p{L}\p{N}]/gu, "");

export function openingTimingClipStart(words: readonly LyricWord[]) {
  const [first, second] = words;
  if (
    !first ||
    !second ||
    first.start % 30 > 0.04 ||
    first.end - first.start < 2.5 ||
    Math.abs(second.start - first.end) > 0.2
  )
    return;
  return Math.min(885, Math.floor(first.end));
}

/** Confirm that the apparent long boundary word is still present in a
 * shorter window and that the next two word onsets agree across the passes. */
export function refineOpeningBoundaryWord(
  words: LyricWord[],
  evidence: readonly LyricWord[]
): LyricWord[] {
  const start = openingTimingClipStart(words);
  if (
    start === undefined ||
    words.length < 3 ||
    evidence.length < 3 ||
    evidence[0].start < start ||
    evidence[0].start >= words[1].start ||
    Math.abs(evidence[0].end - words[0].end) > 0.15 ||
    words
      .slice(0, 3)
      .some(
        (word, index) =>
          key(word.word) !== key(evidence[index].word) ||
          (index > 0 && Math.abs(word.start - evidence[index].start) > 0.15)
      )
  )
    return words;
  return [
    {
      ...words[0],
      start: evidence[0].start,
      end: Math.min(words[1].start, evidence[0].end)
    },
    ...words.slice(1)
  ];
}

export function compressedLyricClipStart(words: readonly LyricWord[]) {
  let start: number | undefined;
  let longest = 5;
  for (let index = 0; index < words.length; index++) {
    if (!words[index].timingEstimated) continue;
    const first = index;
    while (words[index + 1]?.timingEstimated) index++;
    const count = index - first + 1;
    if (
      count > longest &&
      words[index].end - words[first].start < count * 0.17
    ) {
      longest = count;
      // Leave room before the compressed group to hear which repeat it is.
      start = Math.max(0, Math.min(885, Math.floor(words[index].end) - 10));
    }
  }
  return start;
}

export async function realignCompressedLyrics(
  words: LyricWord[],
  recording: readonly LyricWord[],
  evidence: readonly LyricWord[],
  references: readonly LyricReference[],
  duration: number,
  start: number,
  signal?: AbortSignal
): Promise<LyricWord[]> {
  if (evidence.length < 6) return words;
  const end = start + 15;
  const inside = (word: LyricWord) => word.start >= start && word.start < end;
  const updated = await completeLyricsFromReferencesAsync(
    [...recording.filter((word) => !inside(word)), ...evidence].sort(
      (a, b) => a.start - b.start
    ),
    references,
    duration,
    signal
  );
  if (
    updated.length !== words.length ||
    words.some(
      (word, index) =>
        word.word !== updated[index].word ||
        (!word.timingEstimated &&
          !inside(word) &&
          updated[index].start !== word.start)
    )
  )
    return words;
  const measured = (list: readonly LyricWord[]) =>
    list.filter((word) => inside(word) && !word.timingEstimated).length;
  const cramped = (list: readonly LyricWord[]) =>
    list.filter(
      (word) =>
        inside(word) && word.timingEstimated && word.end - word.start < 0.14
    ).length;
  return measured(updated) > measured(words) &&
    cramped(updated) < cramped(words)
    ? updated
    : words;
}

/** Restore a misplaced opening only when a recorded phrase has one match. */
export function reanchorEstimatedLyricPrefix(
  words: LyricWord[],
  evidence: readonly LyricWord[],
  windowStart = 0
): LyricWord[] {
  if (evidence.length < 3) return words;
  const from = Math.max(0, windowStart - 3);
  const to = windowStart <= 15 ? 30 : windowStart + 18;
  const first = words.findIndex((word) => word.end >= from);
  if (first < 0) return words;
  const expected = words
    .slice(first)
    .map(({ word, start }) => (start < to ? key(word) : ""));
  const heard = evidence.map(({ word }) => key(word));
  const fixed = words.slice();
  let nextIndex = first;
  let earliest = from;
  for (let audio = 0; audio + 2 < heard.length; audio++) {
    const localMatch = expected.findIndex(
      (word, index) =>
        word !== "" &&
        word === heard[audio] &&
        expected[index + 1] === heard[audio + 1] &&
        expected[index + 2] === heard[audio + 2]
    );
    const match = localMatch + first;
    if (
      localMatch < 0 ||
      match < nextIndex ||
      expected.some(
        (word, index) =>
          index > localMatch &&
          word === heard[audio] &&
          expected[index + 1] === heard[audio + 1] &&
          expected[index + 2] === heard[audio + 2]
      )
    )
      continue;
    const start = evidence[audio].start;
    const end = evidence[audio + 2].end;
    const phrase = fixed.slice(match, match + 3);
    const aligned = phrase.map((word, offset) => {
      if (!word.timingEstimated) return word;
      const { start, end } = evidence[audio + offset];
      return {
        word: word.word,
        start,
        end,
        ...(word.lineStart && { lineStart: true as const })
      };
    });
    const before = fixed
      .slice(0, match)
      .reverse()
      .find((word) => !word.timingEstimated);
    const after = words.slice(match + 3).find((word) => !word.timingEstimated);
    if (
      start < Math.max(earliest, before?.start ?? 0) ||
      end > (after?.start ?? Infinity) ||
      phrase.some(
        (word, offset) =>
          !word.timingEstimated &&
          Math.abs(word.start - evidence[audio + offset].start) > 0.4
      ) ||
      aligned.some(
        (word, offset) => offset > 0 && word.start < aligned[offset - 1].start
      ) ||
      !phrase.some((word) => word.timingEstimated)
    )
      continue;
    fixed.splice(match, 3, ...aligned);
    nextIndex = match + 3;
    earliest = end;
    audio += 2;
  }
  if (nextIndex === first) return words;
  let left = first - 1;
  while (left >= 0 && fixed[left].timingEstimated) left--;
  const closingAnchor = fixed.findIndex(
    (word, index) => index >= nextIndex && !word.timingEstimated
  );
  const last = closingAnchor < 0 ? nextIndex - 1 : closingAnchor;
  for (let right = left + 1; right <= last; right++) {
    if (fixed[right].timingEstimated) continue;
    const end = fixed[right].start;
    const missing = right - left - 1;
    // A clip can omit the opening words. A later matching phrase gives
    // them an upper time bound without proving a later vocal onset.
    if (left < 0 && missing > 0 && fixed[right - 1].end <= end) {
      left = right;
      continue;
    }
    const start =
      left < 0
        ? Math.min(words[0].start, Math.max(0, end - missing * 0.32))
        : Math.min(fixed[left].end, end);
    const step = (end - start) / Math.max(1, missing);
    for (let index = left + 1; index < right; index++) {
      fixed[index] = {
        ...fixed[index],
        start: start + (index - left - 1) * step,
        end: start + (index - left) * step
      };
    }
    left = right;
  }
  return fixed;
}

/** Retiming requires a unique phrase match in the independent audio window. */
export function refineEstimatedLyricTiming(
  words: LyricWord[],
  evidence: readonly LyricWord[],
  corroboration: readonly LyricWord[] = [],
  changeTimes: readonly number[] = []
): LyricWord[] {
  if (evidence.length < 3) return words;
  const expected = words.map((word) => key(word.word));
  const heard = evidence.map((word) => key(word.word));
  const corroborated = corroboration.map((word) => key(word.word));
  const refined = words.slice();
  const refineWord = (index: number) => {
    const word = refined[index];
    if (!word.timingEstimated) return;
    const earliest = refined[index - 1]?.start ?? 0;
    const latest = refined[index + 1]?.start ?? Infinity;
    const candidates = evidence.filter((candidate, audioIndex) => {
      if (
        heard[audioIndex] !== expected[index] ||
        candidate.start < earliest ||
        candidate.start > latest ||
        Math.abs(candidate.start - word.start) > 1.5
      )
        return false;
      const same = (offset: number, audioOffset = offset) =>
        Boolean(expected[index + offset]) &&
        expected[index + offset] === heard[audioIndex + audioOffset];
      if (
        (same(-1) && same(1)) ||
        (same(-2) && same(-1)) ||
        (same(1) && same(2))
      )
        return true;
      if (
        expected[index].length >= 3 &&
        (same(-1) || same(1)) &&
        corroboration.some(
          (other, otherIndex) =>
            corroborated[otherIndex] === heard[audioIndex] &&
            Math.abs(other.start - candidate.start) <= 0.18 &&
            Math.abs(other.end - candidate.end) <= 0.25
        )
      )
        return true;
      // A substituted or omitted neighbor may interrupt a longer phrase.
      // Use the surrounding words only for a small timing change.
      return (
        expected[index].length >= 4 &&
        Math.abs(candidate.start - word.start) <= 0.65 &&
        ((same(-1) && (same(2) || same(-3))) ||
          (same(1) && (same(-2) || same(3))) ||
          (same(-1) && same(2, 1)) ||
          (same(1) && same(-2, -1)) ||
          (same(2, 1) && same(3, 2)) ||
          (same(-2, -1) && same(-3, -2)))
      );
    });
    if (candidates.length !== 1) return;
    const [{ start, end }] = candidates;
    const competingStarts = corroboration
      .filter(
        (other, otherIndex) =>
          corroborated[otherIndex] === expected[index] &&
          Math.abs(other.start - start) <= 0.22
      )
      .map((other) => other.start);
    if (
      changeTimes.some(
        (time) =>
          (Math.abs(time - start) <= 0.06 &&
            !competingStarts.some(
              (otherStart) => Math.abs(otherStart - start) <= 0.1
            )) ||
          competingStarts.some(
            (otherStart) =>
              Math.abs(time - otherStart) <= 0.06 ||
              Math.sign(otherStart - time) !== Math.sign(start - time)
          )
      )
    )
      return;
    refined[index] = {
      word: word.word,
      start,
      end,
      ...(word.lineStart && { lineStart: true as const })
    };
  };
  // An estimated neighbor can hold back a whole phrase that started later
  // than the interpolation. Resolve the rightmost words first in that case.
  for (let index = 0; index < words.length; index++) refineWord(index);
  for (let index = words.length - 1; index >= 0; index--) refineWord(index);
  return refined;
}

function referenceWords(content: string, hundredPercent?: string) {
  return content.split(/\r?\n/).flatMap((line, lineIndex) => {
    if (isSectionBoundary(line)) return [];
    const clean = line
      .replace(/\[[^\]\n]*\]:?|\{[^}\n]*\}/g, "")
      .replace(
        /^\s*(?:куплет|припев|приспів|проигрыш|вступление|verse|chorus|bridge|outro|intro)\s*\d*(?:\s+[^:]+)?\s*:\s*/iu,
        ""
      )
      .replace(/\s*[}\])]?\s*[xх×]\s*\d+\s*$/iu, "")
      .trim();
    if (isChordLine(clean)) return [];
    return (
      hundredPercent ? clean.replace(/(?<!\d)100\s*%/g, hundredPercent) : clean
    )
      .split(/\s+/)
      .filter((word) => word.length <= 200 && key(word))
      .map((word) => ({ word, lineIndex }));
  });
}

function sameWordWithOneSubstitution(expected: string, spoken: string) {
  if (expected.length < 5 || expected.length !== spoken.length) return false;
  return (
    Array.from(expected).filter((letter, i) => letter !== spoken[i]).length ===
    1
  );
}

const cyrillicSounds: Record<string, string> = {
  б: "b",
  в: "v",
  г: "g",
  ґ: "g",
  д: "d",
  ж: "zh",
  з: "z",
  к: "k",
  л: "l",
  м: "m",
  н: "n",
  п: "p",
  р: "r",
  с: "s",
  т: "t",
  ф: "f",
  х: "h",
  ц: "ts",
  ч: "ch",
  ш: "sh",
  щ: "sh",
  ь: "",
  ъ: ""
};

function phoneticSpellingMatch(latin: string, cyrillic: string) {
  if (
    !/^[a-z]{3,}$/.test(latin) ||
    !/^[\p{Script=Cyrillic}]{3,}$/u.test(cyrillic)
  )
    return false;
  const collapse = (word: string) => word.replace(/(.)\1+/g, "$1");
  const latinSounds = collapse(
    latin
      .replace(/ph/g, "f")
      .replace(/c(?=[aou])/g, "k")
      .replace(/[aeiouy]+/g, "_")
  );
  const heardSounds = collapse(
    Array.from(
      cyrillic,
      (letter) =>
        cyrillicSounds[letter] ??
        (/[аеєиіїйоуыэюя]/u.test(letter) ? "_" : letter)
    ).join("")
  );
  return (
    latinSounds === heardSounds && latinSounds.replace(/_/g, "").length >= 2
  );
}

export function stretchedLineTimingClip(words: readonly LyricWord[]) {
  const index = words.findIndex(
    (word, index) =>
      index > 0 &&
      word.lineStart &&
      !word.timingEstimated &&
      word.end - word.start >= 3.2 &&
      Math.abs((words[index + 1]?.start ?? Infinity) - word.end) <= 0.2
  );
  if (index < 0) return;
  return { index, start: Math.min(885, Math.floor(words[index].end) - 1) };
}

export function refineStretchedLineTiming(
  words: LyricWord[],
  evidence: readonly LyricWord[],
  index: number
) {
  const word = words[index];
  if (!word?.lineStart || word.end - word.start < 3.2) return words;
  const next = words[index + 1];
  if (!next) return words;
  const matches = evidence.filter(
    (candidate, position) =>
      key(candidate.word) === key(word.word) &&
      candidate.start > word.start &&
      candidate.start < next.start &&
      candidate.end - candidate.start <= 1.8 &&
      Math.abs(candidate.end - word.end) <= 0.2 &&
      words.slice(index + 1, index + 5).filter((anchor, offset) => {
        const heard = evidence[position + offset + 1];
        if (
          !heard ||
          anchor.timingEstimated ||
          Math.abs(heard.start - anchor.start) > 0.18
        )
          return false;
        const expected = key(anchor.word);
        const recognized = key(heard.word);
        return (
          expected === recognized || phoneticSpellingMatch(expected, recognized)
        );
      }).length >= 2
  );
  if (matches.length !== 1) return words;
  const [{ start, end }] = matches;
  const refined = words.slice();
  refined[index] = { ...word, start, end: Math.min(end, next.start) };
  return refined;
}

function reconcileShortVariant(
  keys: string[],
  words: string[],
  transcript: LyricWord[],
  recognized: string[],
  anchors: Map<number, LyricWord>,
  left: number,
  right: number,
  first: number,
  last: number,
  startsLine: boolean
) {
  const expected = keys.slice(left, right);
  const spoken = recognized.slice(first, last);
  if (
    !expected.length ||
    !spoken.length ||
    expected.length > 4 ||
    spoken.length > 4
  )
    return;
  if (
    expected.length > spoken.length &&
    spoken.every(Boolean) &&
    expected.every(Boolean) &&
    expected.join("") === spoken.join("") &&
    transcript[last - 1].end - transcript[first].start <= 2.8 &&
    transcript
      .slice(first, last)
      .every(
        (token, index) =>
          index === 0 || token.start - transcript[first + index - 1].end <= 0.12
      )
  ) {
    // Recover word boundaries even if recognition grouped the same sounds
    // differently. Only original token onsets count as measured.
    let token = 0;
    let offset = 0;
    const at = () => {
      const { start, end } = transcript[first + token];
      return start + ((end - start) * offset) / spoken[token].length;
    };
    expected.forEach((word, index) => {
      if (offset === spoken[token].length) {
        token++;
        offset = 0;
      }
      const start = at();
      const timingEstimated = offset !== 0;
      offset += word.length;
      while (offset > spoken[token].length) {
        offset -= spoken[token].length;
        token++;
      }
      anchors.set(left + index, {
        word: words[left + index],
        start,
        end: at(),
        ...(timingEstimated && { timingEstimated: true })
      });
    });
    return;
  }
  if (expected.length > 3) return;
  const lineWord = expected.at(-1)!;
  if (startsLine && lineWord.length >= 4) {
    const phraseStart = Math.max(first, last - 2);
    const begin =
      transcript[last - 1].start - transcript[phraseStart].end > 0.25
        ? last - 1
        : phraseStart;
    const candidate = transcript[begin];
    const end = transcript[last - 1].end;
    const previous = transcript[begin - 1];
    const next = transcript[last];
    const following = keys.slice(right, right + 3);
    const phrase = recognized.slice(begin, last);
    const heard = phrase.join("");
    const similarPrefix =
      heard.startsWith(lineWord.slice(0, 4)) &&
      Math.abs(heard.length - lineWord.length) <= 2;
    const repeats =
      phrase.length === 2 &&
      recognized.some(
        (_, index) =>
          index !== begin &&
          [...phrase, ...following].every(
            (word, offset) => recognized[index + offset] === word
          )
      );
    if (
      previous &&
      next &&
      candidate.start - previous.end >= 0.3 &&
      end - candidate.start <= 0.8 &&
      Math.abs(end - next.start) <= 0.12 &&
      following.length === 3 &&
      following.every(
        (word, index) =>
          word === recognized[last + index] ||
          (index === 2 &&
            sameWordWithOneSubstitution(word, recognized[last + index] ?? ""))
      ) &&
      (similarPrefix || repeats)
    ) {
      anchors.set(right - 1, { ...candidate, end, timingEstimated: true });
      return;
    }
  }
  if (spoken.length > 3) return;
  const foreignSuffix = expected.slice(-2);
  if (
    foreignSuffix.length === 2 &&
    spoken.length >= 2 &&
    foreignSuffix.every((word, index) =>
      phoneticSpellingMatch(word, recognized[last - 2 + index])
    ) &&
    transcript[last - 1].end - transcript[last - 2].start <= 2
  ) {
    // Preserve the reference spelling when the recognizer writes an entire
    // foreign phrase phonetically between two matched words.
    foreignSuffix.forEach((_, index) =>
      anchors.set(right - 2 + index, transcript[last - 2 + index])
    );
    return;
  }
  if (expected.length === 2 && spoken.length === 1) {
    const candidate = transcript[first];
    const previous = transcript[first - 1];
    const next = transcript[last];
    const overlap = new Set(
      Array.from(expected[0]).filter((letter) => spoken[0].includes(letter))
    ).size;
    if (
      previous &&
      next &&
      candidate.start - previous.end >= 0.45 &&
      Math.abs(candidate.end - next.start) <= 0.15 &&
      candidate.end - candidate.start >= 0.4 &&
      candidate.end - candidate.start <= 1.2 &&
      expected[0].length >= 3 &&
      Math.abs(expected[0].length - spoken[0].length) <= 1 &&
      overlap >= Math.max(2, expected[0].length - 1)
    ) {
      // Keep a measured pause when one recognition token covers two words.
      anchors.set(left, {
        ...candidate,
        end: (candidate.start + next.start) / 2,
        timingEstimated: true
      });
    }
    return;
  }
  if (
    expected.length === spoken.length &&
    expected.every((word, index) =>
      sameWordWithOneSubstitution(word, spoken[index])
    )
  ) {
    expected.forEach((_, index) => {
      const original = transcript[first + index];
      words[left + index] = words[left + index].replace(
        /[\p{L}\p{N}]+/u,
        original.word.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "")
      );
      anchors.set(left + index, original);
    });
  }
}

/** Keep the audio anchors. Only infer timing for words supplied by a matching reference. */
export function completeLyricsFromReferences(
  transcript: LyricWord[],
  references: readonly LyricReference[],
  duration: number
): LyricWord[] {
  return finishParser(alignLyrics(transcript, references, duration));
}

export function completeLyricsFromReferencesAsync(
  transcript: LyricWord[],
  references: readonly LyricReference[],
  duration: number,
  signal?: AbortSignal
): Promise<LyricWord[]> {
  return finishParserAsync(
    alignLyrics(transcript, references, duration),
    signal,
    false
  );
}

function* alignLyrics(
  transcript: LyricWord[],
  references: readonly LyricReference[],
  duration: number
): ParserWork<LyricWord[]> {
  if (!references.length || transcript.length < 16) return transcript;
  const recognized = transcript.map(({ word }) => key(word));
  const percentWord = recognized.find(
    (word, index) =>
      recognized[index - 1] === "сто" &&
      (word === "відсотків" || word === "процентов")
  );
  const vocabulary = new Map<string, number>();
  const audioIds = Uint32Array.from(recognized, (word) => {
    const known = vocabulary.get(word);
    if (known !== undefined) return known;
    const id = vocabulary.size + 1;
    vocabulary.set(word, id);
    return id;
  });
  const audioCounts = new Uint32Array(vocabulary.size + 1);
  for (const id of audioIds) audioCounts[id]++;
  let bestScore = 0;
  let best: LyricWord[] = transcript;
  for (const reference of references) {
    if (
      reference.duration !== null &&
      Math.abs(reference.duration - duration) > 8
    )
      continue;
    yield;
    const referenceTokens = referenceWords(
      reference.content,
      percentWord && `сто ${percentWord}`
    );
    const words = referenceTokens.map(({ word }) => word);
    const width = recognized.length + 1;
    if (words.length < 16 || (words.length + 1) * width > 2_000_000) continue;
    const keys = words.map(key);
    const referenceIds = Uint32Array.from(
      keys,
      (word) => vocabulary.get(word) ?? 0
    );
    // Even with perfect timing, each recognized occurrence can match only once.
    const available = audioCounts.slice();
    let possible = 0;
    for (const id of referenceIds) {
      if (available[id]) {
        available[id]--;
        possible++;
      }
    }
    const accepts = (matches: number) =>
      matches >= 16 &&
      matches >= words.length * 0.58 &&
      matches >= recognized.length * 0.68 &&
      (2 * matches) / (words.length + recognized.length) > bestScore;
    if (!accepts(possible)) continue;
    // Preserve the longest match as the primary criterion. Break ties with
    // neighboring words, so a repeated short phrase stays with its context.
    const unit = 4 * Math.min(words.length, recognized.length) + 1;
    // Scores and first anchors only depend on the next row. Traceback needs
    // one direction per cell, including its distinct tie rule for repeated words.
    const scores = new Uint32Array(width);
    const firstMatch = new Uint32Array(width);
    const directions = new Uint8Array(words.length * width);
    const skipAudio = 1;
    const takeMatch = 2;
    const matchValue = (i: number, j: number) =>
      unit +
      Number(i > 0 && referenceIds[i - 1] === audioIds[j - 1]) +
      Number(i > 1 && referenceIds[i - 2] === audioIds[j - 2]) +
      Number(i + 1 < keys.length && referenceIds[i + 1] === audioIds[j + 1]) +
      Number(i + 2 < keys.length && referenceIds[i + 2] === audioIds[j + 2]);
    const canPrecede = (i: number, j: number, next: number) => {
      if (next < 0) return true;
      const nextWord = Math.floor(next / width);
      const nextAudio = next % width;
      // Fast syllables can be measured directly. A reconstructed gap needs
      // enough time for its missing words before the next measured onset.
      return (
        transcript[j].start <= 3 ||
        nextWord <= i + 1 ||
        transcript[nextAudio].start - transcript[j].start >= (nextWord - i) / 7
      );
    };
    const rowsPerSlice = Math.max(1, Math.floor(4096 / width));
    for (let i = words.length - 1; i >= 0; i--) {
      if (i % rowsPerSlice === 0) yield;
      let diagonalScore = 0;
      let diagonalAnchor = 0;
      const row = i * width;
      const word = referenceIds[i];
      for (let j = recognized.length - 1; j >= 0; j--) {
        const below = scores[j];
        const belowAnchor = firstMatch[j];
        const right = scores[j + 1];
        const score =
          word === audioIds[j] && canPrecede(i, j, diagonalAnchor - 1)
            ? matchValue(i, j) + diagonalScore
            : 0;
        if (score > 0 && score >= below && score >= right) {
          scores[j] = score;
          firstMatch[j] = row + j + 1;
          directions[row + j] = takeMatch;
        } else {
          if (right > below) {
            scores[j] = right;
            firstMatch[j] = firstMatch[j + 1];
          }
          if (right >= below) directions[row + j] = skipAudio;
        }
        diagonalScore = below;
        diagonalAnchor = belowAnchor;
      }
    }
    const matches = Math.floor(scores[0] / unit);
    const score = (2 * matches) / (words.length + recognized.length);
    if (!accepts(matches)) continue;
    const anchors = new Map<number, LyricWord>();
    let previousReference = -1;
    let previousAudio = -1;
    for (let i = 0, j = 0; i < words.length && j < recognized.length; ) {
      const direction = directions[i * width + j];
      if (direction === takeMatch) {
        if (previousReference >= 0)
          reconcileShortVariant(
            keys,
            words,
            transcript,
            recognized,
            anchors,
            previousReference + 1,
            i,
            previousAudio + 1,
            j,
            referenceTokens[i - 1].lineIndex !==
              referenceTokens[i - 2]?.lineIndex
          );
        // A short sung word can be mistranscribed immediately before a
        // clearly recognized phrase. Keep the published spelling and borrow
        // the vocal interval only when the following three words agree.
        if (
          i - 1 > previousReference &&
          j - 1 > previousAudio &&
          i + 2 < keys.length &&
          referenceTokens[i - 1].lineIndex === referenceTokens[i].lineIndex &&
          keys[i + 1] === recognized[j + 1] &&
          keys[i + 2] === recognized[j + 2] &&
          !anchors.has(i - 1)
        ) {
          const expected = keys[i - 1];
          const heard = recognized[j - 1];
          const candidate = transcript[j - 1];
          const next = transcript[j];
          const matchingLetters = new Set(
            Array.from(expected).filter((letter) => heard.includes(letter))
          );
          if (
            expected.length >= 3 &&
            expected.length <= 5 &&
            Math.abs(expected.length - heard.length) <= 1 &&
            matchingLetters.size >= expected.length - 2 &&
            candidate.end >= next.start - 0.16 &&
            candidate.end <= next.start + 0.1 &&
            next.start - candidate.start <= 0.85
          )
            anchors.set(i - 1, { ...candidate, timingEstimated: true });
        }
        previousReference = i;
        previousAudio = j;
        anchors.set(i++, transcript[j++]);
      } else if (direction === skipAudio) j++;
      else i++;
    }
    // A lone repeated word near the start can align to a much later line.
    // It cannot anchor the prefix if that would require over 12 words/sec
    // and the next real anchor is separated by a long gap.
    let previousAnchor: [number, LyricWord] | undefined;
    let prefixStart: number | undefined;
    const recorded = [...anchors];
    for (const [offset, entry] of recorded.entries()) {
      const [index, anchor] = entry;
      if (anchor.start > 3) break;
      const next = recorded[offset + 1]?.[1];
      const missing = index - (previousAnchor?.[0] ?? -1) - 1;
      const span = anchor.start - (previousAnchor?.[1].end ?? 0);
      if (
        missing >= 5 &&
        span < missing / 12 &&
        next &&
        next.start - anchor.end >= 2
      ) {
        anchors.delete(index);
        if (!previousAnchor) prefixStart = anchor.start;
      } else {
        previousAnchor = entry;
      }
    }
    best = timeReference(
      words,
      referenceTokens.map(({ lineIndex }) => lineIndex),
      anchors,
      transcript,
      duration,
      prefixStart
    );
    bestScore = score;
    if (score === 1) break;
  }
  return best;
}

function restoreRepeatedLineOnset(
  timed: LyricWord[],
  lines: number[],
  keys: string[]
) {
  for (let index = 1; index + 2 < timed.length; index++) {
    const [word, second, anchor] = timed.slice(index, index + 3);
    const previous = timed[index - 1];
    if (
      lines[index] === lines[index - 1] ||
      lines[index] !== lines[index + 2] ||
      previous.timingEstimated ||
      !word.timingEstimated ||
      !second.timingEstimated ||
      anchor.timingEstimated ||
      word.start - previous.end < 0.6
    )
      continue;
    const examples = timed.flatMap((sample, position) => {
      const prior = timed[position - 1];
      const next = timed[position + 1];
      const right = timed[position + 2];
      if (
        !prior ||
        !next ||
        !right ||
        lines[position] === lines[position - 1] ||
        lines[position] !== lines[position + 2] ||
        sample.timingEstimated ||
        prior.timingEstimated ||
        Math.abs(sample.start - prior.end) > 0.1 ||
        (keys[index - 1] !== keys[position - 1] &&
          !sameWordWithOneSubstitution(keys[index - 1], keys[position - 1])) ||
        keys[position] !== keys[index] ||
        keys[position + 1] !== keys[index + 1] ||
        keys[position + 2] !== keys[index + 2]
      )
        return [];
      return [
        { span: right.start - sample.start, split: next.start - sample.start }
      ];
    });
    const span = anchor.start - previous.end;
    if (
      examples.length < 2 ||
      !examples.some((example) => Math.abs(example.span - span) <= 0.18) ||
      examples.some((example) => Math.abs(example.span - span) > 0.65)
    )
      continue;
    const closest = examples.reduce((best, example) =>
      Math.abs(example.span - span) < Math.abs(best.span - span)
        ? example
        : best
    );
    const split = previous.end + closest.split;
    if (split <= previous.end || split >= anchor.start) continue;
    timed[index] = { ...word, start: previous.end, end: split };
    timed[index + 1] = { ...second, start: split, end: anchor.start };
  }
}

function timeReference(
  words: string[],
  lines: number[],
  anchors: Map<number, LyricWord>,
  transcript: readonly LyricWord[],
  duration: number,
  prefixStart?: number
) {
  const timed: LyricWord[] = [];
  let previousIndex = -1;
  let previous: LyricWord | undefined;
  for (const nextIndex of [...anchors.keys(), words.length]) {
    const next = anchors.get(nextIndex);
    const missing = nextIndex - previousIndex - 1;
    const nominalSpan = missing * 0.32;
    let start = previous
      ? Math.min(previous.end, next?.start ?? duration)
      : (prefixStart ?? Math.max(0, (next?.start ?? duration) - nominalSpan));
    let end = next?.start ?? Math.min(duration, start + nominalSpan);
    if (
      missing >= 2 &&
      previous &&
      next &&
      lines[previousIndex] !== lines[previousIndex + 1] &&
      lines[previousIndex + 1] === lines[nextIndex]
    ) {
      const between = transcript.filter(
        (word) => word.start >= start + 0.04 && word.end <= end + 0.04
      );
      const first = between[0];
      if (
        between.length >= 2 &&
        first.start - start >= (missing === 2 ? 0.35 : 0.45) &&
        end - first.start >= missing * 0.13 &&
        end - first.start <= missing * 0.55 &&
        between.at(-1)!.end >= end - 0.09 &&
        between.every(
          (word, index) =>
            index === 0 || word.start <= between[index - 1].end + 0.12
        )
      ) {
        // Unmatched syllables before an anchor still bound the vocal phrase.
        start = first.start;
      }
    }
    if (
      missing &&
      previous &&
      next &&
      end - start > Math.max(2, missing * 0.6)
    ) {
      const followsPreviousLine = lines[previousIndex] === lines[nextIndex - 1];
      const leadsIntoNextLine = lines[previousIndex + 1] === lines[nextIndex];
      const unmatched = transcript.filter(
        (word) => word.start >= start - 0.04 && word.end <= end + 0.04
      );
      const hasRecordedPhrase =
        unmatched.length >= missing &&
        unmatched[0].start <= start + 0.2 &&
        unmatched[unmatched.length - 1].end >= end - 0.2 &&
        unmatched.every(
          (word, index) =>
            index === 0 || word.start <= unmatched[index - 1].end + 0.35
        );
      // A line break can contain an instrumental gap, but unaligned
      // recognition tokens can also mark continuous singing across it.
      if (!hasRecordedPhrase) {
        if (followsPreviousLine && !leadsIntoNextLine)
          end = Math.min(end, start + nominalSpan);
        else if (leadsIntoNextLine && !followsPreviousLine)
          start = Math.max(start, end - nominalSpan);
      }
    }
    const step = missing ? (end - start) / missing : 0;
    for (let offset = 0; offset < missing; offset++)
      timed.push({
        word: words[previousIndex + offset + 1],
        start: Math.min(duration - 0.0001, start + step * offset),
        end: start + step * (offset + 1),
        timingEstimated: true
      });
    if (next) timed.push({ ...next, word: words[nextIndex] });
    previous = next;
    previousIndex = nextIndex;
  }
  const keys = words.map(key);
  restoreRepeatedLineOnset(timed, lines, keys);
  return timed.map<LyricWord>((word, index) => {
    const startsLine = index > 0 && lines[index] !== lines[index - 1];
    const phrase = timed.slice(index + 1, index + 4);
    if (
      startsLine &&
      word.timingEstimated &&
      phrase.length === 3 &&
      phrase.every((next) => !next.timingEstimated) &&
      phrase[0].start - word.start >= 0.78
    ) {
      const durations = timed
        .flatMap((candidate, position) => {
          const next = timed[position + 1];
          if (
            candidate.timingEstimated ||
            !next ||
            Math.abs(next.start - candidate.end) > 0.1 ||
            keys[position] !== keys[index] ||
            !phrase.every((anchor, offset) => {
              const other = timed[position + offset + 1];
              return (
                other &&
                keys[position + offset + 1] === keys[index + offset + 1] &&
                Math.abs(
                  other.start - next.start - (anchor.start - phrase[0].start)
                ) <= 0.24
              );
            })
          )
            return [];
          return [candidate.end - candidate.start];
        })
        .sort((a, b) => a - b);
      const measured = durations[0];
      if (
        durations.length >= 2 &&
        measured >= 0.14 &&
        durations.at(-1)! - measured <= 0.12 &&
        phrase[0].start - word.start - measured >= 0.3
      ) {
        const start =
          phrase[0].start - durations[Math.floor(durations.length / 2)];
        return {
          ...word,
          start,
          end: Math.max(start, word.end),
          lineStart: true
        };
      }
    }
    return startsLine ? { ...word, lineStart: true } : word;
  });
}
