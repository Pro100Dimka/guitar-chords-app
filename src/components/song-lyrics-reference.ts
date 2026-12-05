import { isChordLine, isSectionBoundary } from "../screens/song/chords";
import type { LyricWord } from "./song-lyrics";

export interface LyricReference {
  content: string;
  duration: number | null;
}

export function lyricSearchIdentity(title: string, artist: string) {
  const combined = title.match(
    /^(.+?)(?:\s+[-–—]\s*|\s*[-–—]\s+|-(?=\p{Lu}))(.+)$/u
  );
  if (!combined) return { title, artist };
  const [, prefix, track] = combined;
  const performer = prefix.trim();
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

/** Restore a misplaced opening only when a recorded phrase has one match. */
export function reanchorEstimatedLyricPrefix(
  words: LyricWord[],
  evidence: readonly LyricWord[]
): LyricWord[] {
  if (evidence.length < 3) return words;
  const opening = words.filter((word) => word.start < 30);
  const expected = opening.map(({ word }) => key(word));
  const heard = evidence.map(({ word }) => key(word));
  const fixed = words.slice();
  let nextIndex = 0;
  let earliest = 0;
  for (let audio = 0; audio + 2 < heard.length; audio++) {
    const match = expected.findIndex(
      (word, index) =>
        word !== "" &&
        word === heard[audio] &&
        expected[index + 1] === heard[audio + 1] &&
        expected[index + 2] === heard[audio + 2]
    );
    if (
      match < nextIndex ||
      expected.some(
        (word, index) =>
          index > match &&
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
  if (!nextIndex) return words;
  let left = -1;
  const closingAnchor = fixed.findIndex(
    (word, index) => index >= nextIndex && !word.timingEstimated
  );
  const last = closingAnchor < 0 ? nextIndex - 1 : closingAnchor;
  for (let right = 0; right <= last; right++) {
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

function reconcileShortVariant(
  keys: string[],
  words: string[],
  transcript: LyricWord[],
  recognized: string[],
  anchors: Map<number, LyricWord>,
  left: number,
  right: number,
  first: number,
  last: number
) {
  const expected = keys.slice(left, right);
  const spoken = recognized.slice(first, last);
  if (
    !expected.length ||
    !spoken.length ||
    expected.length > 3 ||
    spoken.length > 3
  )
    return;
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
  const recognized = transcript.map(({ word }) => key(word));
  if (recognized.length < 16) return transcript;
  const percentWord = recognized.find(
    (word, index) =>
      recognized[index - 1] === "сто" &&
      (word === "відсотків" || word === "процентов")
  );
  let bestScore = 0;
  let best: LyricWord[] = transcript;
  for (const reference of references) {
    if (
      reference.duration !== null &&
      Math.abs(reference.duration - duration) > 8
    )
      continue;
    const referenceTokens = referenceWords(
      reference.content,
      percentWord && `сто ${percentWord}`
    );
    const words = referenceTokens.map(({ word }) => word);
    const width = recognized.length + 1;
    if (words.length < 16 || (words.length + 1) * width > 2_000_000) continue;
    const keys = words.map(key);
    const lengths = new Uint16Array((words.length + 1) * width);
    for (let i = words.length - 1; i >= 0; i--) {
      for (let j = recognized.length - 1; j >= 0; j--) {
        const cell = i * width + j;
        lengths[cell] =
          keys[i] === recognized[j]
            ? 1 + lengths[cell + width + 1]
            : Math.max(lengths[cell + width], lengths[cell + 1]);
      }
    }
    const matches = lengths[0];
    const score = (2 * matches) / (words.length + recognized.length);
    if (
      matches < 16 ||
      matches < words.length * 0.58 ||
      matches < recognized.length * 0.68 ||
      score <= bestScore
    )
      continue;
    const anchors = new Map<number, LyricWord>();
    let previousReference = -1;
    let previousAudio = -1;
    for (let i = 0, j = 0; i < words.length && j < recognized.length; ) {
      if (keys[i] === recognized[j]) {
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
            j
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
      } else if (lengths[i * width + j + 1] >= lengths[(i + 1) * width + j])
        j++;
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
      duration,
      prefixStart
    );
    bestScore = score;
  }
  return best;
}

function timeReference(
  words: string[],
  lines: number[],
  anchors: Map<number, LyricWord>,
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
      missing &&
      previous &&
      next &&
      end - start > Math.max(2, missing * 0.6)
    ) {
      const followsPreviousLine = lines[previousIndex] === lines[nextIndex - 1];
      const leadsIntoNextLine = lines[previousIndex + 1] === lines[nextIndex];
      // A line break can contain a long instrumental gap. Keep the
      // reconstructed words in the phrase to which they belong.
      if (followsPreviousLine && !leadsIntoNextLine)
        end = Math.min(end, start + nominalSpan);
      else if (leadsIntoNextLine && !followsPreviousLine)
        start = Math.max(start, end - nominalSpan);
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
  return timed.map<LyricWord>((word, index) =>
    index > 0 && lines[index] !== lines[index - 1]
      ? { ...word, lineStart: true }
      : word
  );
}
