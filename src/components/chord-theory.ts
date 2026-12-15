export const chordPattern =
  /^(?:N|[A-G](?:#|b)?(?:m|5|sus2|sus4|6|m6|7|maj7|m7|dim|aug|add9|madd9|7sus4|dim7|m7b5|mMaj7|9|m9|maj9|7b5|7#5|7b9|7#9)?(?:\/[A-G](?:#|b)?)?)$/;

/** A tonal accompaniment draft. Contextual suggestions preserve their source labels. */
export interface TheoryChord {
  start: number;
  end: number;
  chord: string;
  confidence: number;
  observedChord?: string;
  theoryAdjusted?: boolean;
}
const names = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
const major = new Set(["", "6", "7", "maj7", "add9"]);
const minor = new Set(["m", "m6", "m7", "madd9"]);
const ambiguous = new Set(["5", "sus2", "sus4"]);
const parse = (chord: string) => {
  const match = /^([A-G]#?)(.*)$/.exec(chord);
  return match && names.includes(match[1])
    ? { root: names.indexOf(match[1]), quality: match[2] }
    : null;
};

export function diatonicTriads(key: string | null): Map<number, string> {
  if (!key || !/^[A-G]#?m?$/.test(key)) return new Map();
  const isMinor = key.endsWith("m");
  const tonic = names.indexOf(isMinor ? key.slice(0, -1) : key);
  if (tonic < 0) return new Map();
  const scale = (isMinor ? [0, 2, 3, 5, 7, 8, 10] : [0, 2, 4, 5, 7, 9, 11]).map(
    (step) => (tonic + step) % 12
  );
  const triads = new Map<number, string>();
  scale.forEach((root, degree) => {
    const third = (scale[(degree + 2) % 7] - root + 12) % 12;
    const fifth = (scale[(degree + 4) % 7] - root + 12) % 12;
    if (fifth === 7 && (third === 3 || third === 4))
      triads.set(root, names[root] + (third === 3 ? "m" : ""));
  });
  return triads;
}

export function theoryChordDraft(
  segments: TheoryChord[],
  key: string | null
): TheoryChord[] {
  const triads = diatonicTriads(key);
  if (!triads.size) return segments;
  const votes = new Map<
    number,
    Map<string, { weight: number; count: number }>
  >();
  for (const segment of segments) {
    const chord = parse(segment.chord);
    if (!chord) continue;
    const family = major.has(chord.quality)
      ? names[chord.root]
      : minor.has(chord.quality)
        ? names[chord.root] + "m"
        : null;
    if (!family) continue;
    const rootVotes = votes.get(chord.root) ?? new Map();
    const vote = rootVotes.get(family) ?? { weight: 0, count: 0 };
    vote.weight += (segment.end - segment.start) * segment.confidence;
    vote.count++;
    rootVotes.set(family, vote);
    votes.set(chord.root, rootVotes);
  }
  return segments.map((segment) => {
    // Strong local evidence, borrowed harmonies and modulations stay intact.
    if (segment.confidence >= 0.6) return segment;
    const chord = parse(segment.chord);
    if (!chord) return segment;
    const expected = triads.get(chord.root);
    if (!expected) return segment;
    const rootVotes = votes.get(chord.root);
    const vote = rootVotes?.get(expected);
    const total = [...(rootVotes?.values() ?? [])].reduce(
      (sum, item) => sum + item.weight,
      0
    );
    const corroborated =
      !!vote && total > 0 && vote.weight / total >= 0.8 && vote.count >= 2;
    // A compatible third gives no evidence that a seventh or ninth is absent.
    const weakAlteration =
      (chord.quality === "dim" || chord.quality === "aug") &&
      segment.confidence < 0.35;
    const infer =
      (ambiguous.has(chord.quality) || weakAlteration) && corroborated;
    if (!infer) return segment;
    return {
      ...segment,
      chord: expected,
      observedChord: segment.chord,
      theoryAdjusted: true,
      confidence: Math.min(segment.confidence, 0.45)
    };
  });
}

export { refineGuitarHarmony } from "./harmonic-events";
