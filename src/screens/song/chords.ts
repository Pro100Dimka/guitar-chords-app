import {
  backgroundTurn,
  finishParser,
  finishParserAsync,
  type ParserWork
} from "../../components/cooperative-work";
import { tablatureLength, type Tablature } from "../../components/tablature";

// Code point offsets already match string offsets unless a surrogate pair occurs.
const surrogatePair = /[\uD800-\uDBFF][\uDC00-\uDFFF]/;
function* lettersOf(text: string): ParserWork<string[] | string> {
  if (text.length < 4096 && !surrogatePair.test(text)) return text;
  if (text.length < 4096) return [...text];
  const letters: string[] = [];
  for (const letter of text) {
    letters.push(letter);
    if (letters.length % 4096 === 0) yield;
  }
  return letters;
}
function letterSlice(letters: string[] | string, start: number, end?: number) {
  return typeof letters === "string"
    ? letters.slice(start, end)
    : letters.slice(start, end).join("");
}
function* letterCount(text: string): ParserWork<number> {
  if (text.length < 4096)
    return surrogatePair.test(text) ? [...text].length : text.length;
  let length = 0;
  for (const _ of text) {
    if (++length % 4096 === 0) yield;
  }
  return length;
}

const sharpNotes = [
  "C",
  "C#",
  "D",
  "D#",
  "E",
  "F",
  "F#",
  "G",
  "G#",
  "A",
  "A#",
  "B"
];
const flatNotes = [
  "C",
  "Db",
  "D",
  "Eb",
  "E",
  "F",
  "Gb",
  "G",
  "Ab",
  "A",
  "Bb",
  "B"
];
const roots: Record<string, number> = {
  C: 0,
  D: 2,
  E: 4,
  F: 5,
  G: 7,
  A: 9,
  B: 11
};
const accidentals: Record<string, number> = { "#": 1, b: -1 };
export const chordNotationPattern =
  /^(?=.{1,64}$)([A-G])([#b]?)((?:(?:maj|Maj|min|dim|aug|sus|add|omit|no|m|M|Δ|ø|°|\+|-|[\d#b])|\((?:maj\d+|M\d+|[\d#b,+-]+)\))*(?:\/\d+)*)(?:\/([A-G])([#b]?))?$/;
export function transposeChord(chord: string, semitones: number) {
  chord = normalizeChord(chord);
  if (semitones === 0) return chord;
  const parsed = chord.match(chordNotationPattern);
  if (!parsed) return chord;
  const notes = [parsed[2], parsed[5]].includes("b") ? flatNotes : sharpNotes;
  return chord.replace(
    /(^|\/)([A-G])([#b]?)/g,
    (_, prefix: string, root: string, accidental: string) => {
      const pitch = roots[root] + (accidentals[accidental] ?? 0);
      return prefix + notes[(((pitch + semitones) % 12) + 12) % 12];
    }
  );
}
export type Frets = (number | null)[];
const openShapes: Record<string, Frets> = {
  C: [null, 3, 2, 0, 1, 0],
  Cmaj7: [null, 3, 2, 0, 0, 0],
  Cadd9: [null, 3, 2, 0, 3, 3],
  D: [null, null, 0, 2, 3, 2],
  Dm: [null, null, 0, 2, 3, 1],
  D7: [null, null, 0, 2, 1, 2],
  Dsus2: [null, null, 0, 2, 3, 0],
  Dsus4: [null, null, 0, 2, 3, 3],
  G: [3, 2, 0, 0, 0, 3],
  G7: [3, 2, 0, 0, 0, 1],
  Am: [null, 0, 2, 2, 1, 0],
  Em: [0, 2, 2, 0, 0, 0]
};
const movable: Record<string, { root: number; frets: Frets }[]> = {
  "": [
    { root: 4, frets: [0, 2, 2, 1, 0, 0] },
    { root: 9, frets: [null, 0, 2, 2, 2, 0] }
  ],
  m: [
    { root: 4, frets: [0, 2, 2, 0, 0, 0] },
    { root: 9, frets: [null, 0, 2, 2, 1, 0] }
  ],
  "7": [
    { root: 4, frets: [0, 2, 0, 1, 0, 0] },
    { root: 9, frets: [null, 0, 2, 0, 2, 0] }
  ],
  m7: [
    { root: 4, frets: [0, 2, 0, 0, 0, 0] },
    { root: 9, frets: [null, 0, 2, 0, 1, 0] }
  ],
  maj7: [
    { root: 4, frets: [0, 2, 1, 1, 0, 0] },
    { root: 9, frets: [null, 0, 2, 1, 2, 0] }
  ],
  sus2: [{ root: 9, frets: [null, 0, 2, 2, 0, 0] }],
  sus4: [
    { root: 4, frets: [0, 2, 2, 2, 0, 0] },
    { root: 9, frets: [null, 0, 2, 2, 3, 0] }
  ],
  "5": [
    { root: 4, frets: [0, 2, 2, null, null, null] },
    { root: 9, frets: [null, 0, 2, 2, null, null] }
  ]
};
// Compact movable voicings. String order is E A D G B e.
const extensions: typeof movable = {
  "6": [
    { root: 9, frets: [null, 0, 2, 2, 2, 2] },
    { root: 4, frets: [0, null, 2, 1, 2, 0] }
  ],
  m6: [
    { root: 9, frets: [null, 0, 2, 2, 1, 2] },
    { root: 4, frets: [0, null, 2, 0, 2, 0] }
  ],
  add9: [{ root: 0, frets: [null, 3, 2, 0, 3, 0] }],
  madd9: [{ root: 9, frets: [null, 0, 2, 4, 1, 0] }],
  dim: [{ root: 9, frets: [null, 0, 1, 2, 1, null] }],
  dim7: [
    { root: 9, frets: [null, 0, 1, 2, 1, 2] },
    { root: 4, frets: [0, null, 2, 3, 2, 3] }
  ],
  m7b5: [
    { root: 9, frets: [null, 0, 1, 0, 1, null] },
    { root: 4, frets: [0, 1, 0, 0, 3, null] }
  ],
  aug: [{ root: 9, frets: [null, 0, 3, 2, 2, 1] }],
  "9": [{ root: 0, frets: [null, 3, 2, 3, 3, 3] }],
  m9: [{ root: 9, frets: [null, 0, 2, 4, 1, 3] }],
  maj9: [{ root: 0, frets: [null, 3, 2, 4, 3, null] }],
  mMaj7: [{ root: 9, frets: [null, 0, 2, 1, 1, 0] }],
  "7sus4": [{ root: 9, frets: [null, 0, 2, 0, 3, 0] }],
  "7b5": [{ root: 0, frets: [null, 3, 4, 3, 5, null] }],
  "7#5": [{ root: 9, frets: [null, 0, 3, 0, 2, 1] }],
  "7b9": [{ root: 0, frets: [null, 3, 2, 3, 2, null] }],
  "7#9": [{ root: 4, frets: [null, 7, 6, 7, 8, null] }],
  "13": [{ root: 5, frets: [1, null, 1, 2, 3, 3] }],
  m11: [{ root: 9, frets: [null, 0, 0, 0, 1, 0] }]
};
const extraOpenShapes: Record<string, Frets[]> = {
  A: [[null, 0, 2, 2, 2, 0]],
  A7: [[null, 0, 2, 0, 2, 0]],
  Am7: [[null, 0, 2, 0, 1, 0]],
  C7: [[null, 3, 2, 3, 1, 0]],
  Dmaj7: [[null, null, 0, 2, 2, 2]],
  Dm7: [[null, null, 0, 2, 1, 1]],
  E: [[0, 2, 2, 1, 0, 0]],
  E7: [[0, 2, 0, 1, 0, 0]],
  Em7: [[0, 2, 2, 0, 3, 0]],
  F: [[null, null, 3, 2, 1, 1]],
  Fmaj7: [[null, null, 3, 2, 1, 0]],
  G: [[3, 2, 0, 0, 3, 3]],
  Gmaj7: [[3, 2, 0, 0, 0, 2]],
  Asus2: [[null, 0, 2, 2, 0, 0]],
  Asus4: [[null, 0, 2, 2, 3, 0]]
};
const inversions: Record<string, Frets[]> = {
  "C/G": [[3, 3, 2, 0, 1, 0]],
  "C/E": [[0, 3, 2, 0, 1, 0]],
  "D/F#": [[2, 0, 0, 2, 3, 2]],
  "D/A": [[null, 0, 0, 2, 3, 2]],
  "Dm/F": [[1, 0, 0, 2, 3, 1]],
  "G/B": [[null, 2, 0, 0, 0, 3]],
  "Am/G": [[3, 0, 2, 2, 1, 0]],
  "Am/C": [[null, 3, 2, 2, 1, 0]],
  "E/G#": [[4, 2, 2, 1, 0, 0]],
  "Em/G": [[3, 2, 2, 0, 0, 0]],
  "F/C": [[null, 3, 3, 2, 1, 1]],
  "G/D": [[null, null, 0, 0, 0, 3]]
};
const aliases: Record<string, string> = {
  "5(9)": "sus2",
  min: "m",
  maj: "",
  M: "",
  M7: "maj7",
  M9: "maj9",
  min7: "m7",
  min9: "m9",
  "m(maj7)": "mMaj7",
  ø7: "m7b5",
  "°": "dim",
  "°7": "dim7",
  "+": "aug"
};
const voicings = { ...movable, ...extensions };
const suffixes = [...Object.keys(voicings), ...Object.keys(aliases)]
  .sort((a, b) => b.length - a.length)
  .map((key) => key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
export const chordPattern = new RegExp(
  `^([A-G])([#b]?)(${suffixes.join("|")})(?:/([A-G])([#b]?))?$`
);

const chordIntervals: Record<string, number[]> = {
  "": [0, 4, 7],
  m: [0, 3, 7],
  "5": [0, 7],
  "7": [0, 4, 7, 10],
  m7: [0, 3, 7, 10],
  maj7: [0, 4, 7, 11],
  sus2: [0, 2, 7],
  sus4: [0, 5, 7],
  "6": [0, 4, 7, 9],
  m6: [0, 3, 7, 9],
  add9: [0, 2, 4, 7],
  madd9: [0, 2, 3, 7],
  dim: [0, 3, 6],
  dim7: [0, 3, 6, 9],
  m7b5: [0, 3, 6, 10],
  aug: [0, 4, 8],
  "9": [0, 2, 4, 7, 10],
  m9: [0, 2, 3, 7, 10],
  maj9: [0, 2, 4, 7, 11],
  mMaj7: [0, 3, 7, 11],
  "7sus4": [0, 5, 7, 10],
  "7b5": [0, 4, 6, 10],
  "7#5": [0, 4, 8, 10],
  "7b9": [0, 1, 4, 7, 10],
  "7#9": [0, 3, 4, 7, 10],
  "13": [0, 2, 4, 7, 9, 10],
  m11: [0, 2, 3, 5, 7, 10]
};
const shapeCache = new Map<string, Frets[]>();
export const guitarMidi = [40, 45, 50, 55, 59, 64];
// One base-32 digit per string. Zero is muted, one is open.
function shapeKey(frets: Frets) {
  let key = 0;
  for (const fret of frets) key = key * 32 + (fret === null ? 0 : fret + 1);
  return key;
}

function additionalShapes(
  root: number,
  quality: string,
  bass: number | undefined
): Frets[] {
  const tones = (chordIntervals[quality] ?? []).map(
    (interval) => (root + interval) % 12
  );
  if (!tones.length) return [];
  const bassBit = bass === undefined ? 0 : 1 << bass;
  const allowed = tones.reduce((mask, tone) => mask | (1 << tone), bassBit);
  // Extended chords can omit the fifth unless it is the requested bass.
  const optional = tones.length > 4 ? 1 << ((root + 7) % 12) : 0;
  const required = (allowed & ~optional) | bassBit;
  let count = 0;
  for (let bits = required; bits; bits &= bits - 1) count++;
  const windows = Array.from({ length: 12 }, (_, index) =>
    guitarMidi.map((open) => {
      const choices: number[] = [];
      if (allowed & (1 << (open % 12))) choices.push(0);
      for (let fret = index + 1; fret <= index + 4; fret++) {
        if (allowed & (1 << ((open + fret) % 12))) choices.push(fret);
      }
      return choices;
    })
  );
  const result: Frets[] = [];
  const seen = new Set<number>();
  const perPosition = new Uint8Array(16);
  const frets: Frets = Array(6).fill(null);
  // Saved choices use these indices. Keep the stable order of wider voicings
  // first, then fret window, starting string, and ascending frets.
  for (let strings = 6; strings >= Math.max(3, count); strings--) {
    for (const window of windows) {
      for (let first = 0; first + strings <= 6; first++) {
        const end = first + strings;
        const visit = (
          string: number,
          missing: number,
          needed: number,
          lowest: number,
          highestFret: number
        ) => {
          if (string < end) {
            // A later string cannot sound below its open pitch.
            if (
              bass !== undefined &&
              lowest <= guitarMidi[string] &&
              lowest % 12 !== bass
            )
              return;
            for (const fret of window[string]) {
              const pitch = guitarMidi[string] + fret;
              const added = missing & (1 << (pitch % 12));
              // With no strings to spare, each must add a missing tone.
              if (!added && needed === end - string) continue;
              frets[string] = fret;
              visit(
                string + 1,
                missing ^ added,
                added ? needed - 1 : needed,
                Math.min(lowest, pitch),
                Math.max(highestFret, fret)
              );
            }
            frets[string] = null;
            return;
          }
          if (
            (bass !== undefined && lowest % 12 !== bass) ||
            perPosition[highestFret] >= 8
          )
            return;

          let pressed = 0;
          let minimum = Infinity;
          for (let i = first; i < end; i++) {
            const fret = frets[i]!;
            if (fret > 0) {
              pressed++;
              minimum = Math.min(minimum, fret);
            }
          }
          if (pressed > 4) {
            const from = frets.indexOf(minimum);
            const to = frets.lastIndexOf(minimum);
            let barreNotes = 0;
            for (let i = from; i <= to; i++) {
              if (frets[i] === 0) return;
              if (frets[i] === minimum) barreNotes++;
            }
            if (pressed - barreNotes + 1 > 4) return;
          }
          const key = shapeKey(frets);
          if (seen.has(key)) return;
          seen.add(key);
          perPosition[highestFret]++;
          result.push([...frets]);
        };
        visit(first, required, count, Infinity, 0);
      }
    }
  }
  return result;
}

export function chordShapes(chord: string): Frets[] {
  const cached = shapeCache.get(chord);
  if (cached) return cached;
  const match = chord.match(chordPattern);
  if (!match) return [];
  const pitch = (roots[match[1]] + (accidentals[match[2]] ?? 0) + 12) % 12;
  const quality = aliases[match[3]] ?? match[3];
  const canonical = sharpNotes[pitch] + quality;
  let shapes = (voicings[quality] ?? []).map(({ root, frets }) => {
    const offset = (((pitch - root) % 12) + 12) % 12;
    return frets.map((fret) => (fret === null ? null : fret + offset));
  });
  // Keep existing indices stable for saved per-song choices.
  if (openShapes[chord]) shapes.unshift(openShapes[chord]);
  shapes.push(...(extraOpenShapes[canonical] ?? []));
  if (match[4]) {
    const bass = (roots[match[4]] + (accidentals[match[5]] ?? 0) + 12) % 12;
    const key = `${canonical}/${sharpNotes[bass]}`;
    shapes = [
      ...(inversions[key] ?? []),
      ...shapes.filter((frets) => {
        const index = frets.findIndex((fret) => fret !== null);
        return (
          index >= 0 &&
          ([4, 9, 2, 7, 11, 4][index] + (frets[index] ?? 0)) % 12 === bass
        );
      })
    ];
  }
  const bass = match[4]
    ? (roots[match[4]] + (accidentals[match[5]] ?? 0) + 12) % 12
    : undefined;
  shapes.push(...additionalShapes(pitch, quality, bass));
  const seen = new Set<number>();
  const result = shapes.filter((shape) => {
    const key = shapeKey(shape);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  if (shapeCache.size >= 256)
    shapeCache.delete(shapeCache.keys().next().value!);
  shapeCache.set(chord, result);
  return result;
}

export function normalizeChord(chord: string) {
  if (chord.length < 2 || chord[0] < "A" || chord[0] > "G") return chord;
  return chord.replace(
    /^([A-G][#b]?)(4|2|7\(4\)|7\(9\)|m7\(b5\))(?=\/|$)/,
    (_, root: string, quality: string) =>
      root +
      ({
        "4": "sus4",
        "2": "sus2",
        "7(4)": "7sus4",
        "7(9)": "9",
        "m7(b5)": "m7b5"
      }[quality] ?? quality)
  );
}
export function chordLineParts(line: string, semitones = 0) {
  return finishParser(chordLinePartsWork(line, semitones));
}
function* chordLinePartsWork(
  line: string,
  semitones = 0
): ParserWork<string[]> {
  const parts: string[] = [];
  let units = 0;
  for (const part of line.split(/(\s+|[|:]+)/)) {
    if (part) parts.push(transposeChord(part, semitones));
    if (++units % 64 === 0) yield;
  }
  return parts;
}
function expandTabs(content: string) {
  return finishParser(expandTabsWork(content));
}
function* expandTabsWork(content: string): ParserWork<string> {
  if (!content.includes("\t")) return content;
  let column = 0;
  let units = 0;
  const parts: string[] = [];
  for (const match of content.matchAll(/\[[^\[\]\n]+\]|[^\t\n\[]+|\t|\n|./gu)) {
    const part = match[0];
    if (part === "\n") {
      column = 0;
      parts.push(part);
    } else if (part === "\t") {
      const width = 8 - (column % 8);
      column += width;
      parts.push(" ".repeat(width));
    } else {
      if (
        !part.startsWith("[") ||
        !chordNotationPattern.test(normalizeChord(part.slice(1, -1)))
      )
        column += yield* letterCount(part);
      parts.push(part);
    }
    if (++units % 64 === 0) yield;
  }
  const expanded = parts.join("");
  return expanded.length > 200000 ? content : expanded;
}
function* reflowChordPairsWork(
  content: string,
  semitones: number
): ParserWork<string> {
  const lines = content.split("\n");
  const output: string[] = [];
  // Reuse a repeated accompaniment without retaining every match in the song.
  let lastRow: string | undefined;
  let anchors: RegExpExecArray[] = [];
  const shifted = new Map<string, string>();
  for (let i = 0; i < lines.length; i++) {
    yield;
    const line = lines[i],
      lyrics = lines[i + 1];
    if (line !== lastRow) {
      if (!(yield* isChordLineWork(line))) {
        output.push(line);
        continue;
      }
      lastRow = line;
      anchors = yield* collectChordAnchors(line);
    }
    if (
      !lyrics?.trim() ||
      isSectionBoundary(lyrics) ||
      (yield* isChordLineWork(lyrics)) ||
      line.includes("\t") ||
      lyrics.includes("\t")
    ) {
      output.push((yield* chordLinePartsWork(line, semitones)).join(""));
      continue;
    }
    const words = yield* lettersOf(lyrics);
    let chords = line.slice(0, anchors[0].index);
    let text =
      letterSlice(words, 0, anchors[0].index) +
      " ".repeat(Math.max(0, anchors[0].index - words.length));
    for (let j = 0; j < anchors.length; j++) {
      if (j % 64 === 0) yield;
      const current = anchors[j],
        next = anchors[j + 1];
      let chord = shifted.get(current[0]);
      if (chord === undefined) {
        chord = transposeChord(current[0], semitones);
        shifted.set(current[0], chord);
      }
      const part = letterSlice(words, current.index, next?.index);
      if (!next) {
        chords += chord + line.slice(current.index + current[0].length);
        text += part;
        continue;
      }
      const originalGap = line.slice(
        current.index + current[0].length,
        next.index
      );
      const gap = originalGap.trim() ? originalGap.replace(/ +/g, " ") : " ";
      const phrase = part.replace(/\s+$/, " ");
      const phraseLength = yield* letterCount(phrase);
      const width = Math.max(phraseLength, chord.length + gap.length);
      chords += (chord + gap).padEnd(width);
      text += phrase + " ".repeat(width - phraseLength);
    }
    output.push(chords.trimEnd(), text.trimEnd());
    i++;
  }
  return output.join("\n");
}

const sectionNames =
  "intro|verse|chorus|bridge|outro|solo|interlude|instrumental|pre-chorus|post-chorus|refrain|coda|verso|estrofe|refrão|refrao|ponte|final|приспів|куплет|припев|вступ|вступление|бридж|брідж|програш|проигрыш|інтро|интро|аутро|соло|кода|рефрен|предприпев|передприспів";
const sectionPattern = new RegExp(`\\[(?:${sectionNames})[^\\[\\]]*\\]`, "gi");
const sectionHeading = new RegExp(
  `^((?:${sectionNames})(?:\\s+(?:\\d+|[ivx]+))?(?:\\s*\\([^()\\n]{0,70}\\))?)(?:\\s*:\\s*(.*)|\\s*)$`,
  "i"
);
const chordProSectionTitles: Record<string, string | undefined> = {
  start_of_verse: "Verse",
  sov: "Verse",
  start_of_chorus: "Chorus",
  soc: "Chorus",
  start_of_bridge: "Bridge",
  sob: "Bridge"
};
export function isSectionBoundary(line: string) {
  return (
    sectionHeading.test(line.trim()) ||
    !!line.match(sectionPattern) ||
    /^\s*\{[^{}]*\}\s*$/.test(line)
  );
}
// Classifying a lyric only needs the first non-chord. Collect names only
// for callers that need the entire sequence for playback.
function* isChordLineWork(line: string, names?: string[]): ParserWork<boolean> {
  const text = line.includes("[") ? line.replace(sectionPattern, " ") : line;
  let found = false;
  let units = 0;
  for (const match of text.matchAll(/[^\s|:]+/g)) {
    if (++units % 64 === 0) yield;
    const token = normalizeChord(match[0]);
    if (/^(?:[-()[\]]+|\(?[xх×]\d+\)?|\(?\d+[xх×]\)?)$/i.test(token)) continue;
    if (!chordNotationPattern.test(token)) return false;
    found = true;
    names?.push(token);
  }
  return found;
}
function* sectionChordRowsWork(content: string): ParserWork<string[]> {
  const rows: string[] = [];
  for (const line of content.split(/\r?\n/)) {
    const sections = line.match(sectionPattern);
    if (sections && (yield* isChordLineWork(line)))
      rows.push(...sections, line.replace(sectionPattern, "").trimStart());
    else rows.push(line);
    yield;
  }
  return rows;
}

function chordRowAnchors(line: string, chordsOnly = false) {
  return finishParser(chordRowAnchorsWork(line, chordsOnly));
}
function* chordRowAnchorsWork(
  line: string,
  chordsOnly = false
): ParserWork<RegExpExecArray[] | undefined> {
  if (!(yield* isChordLineWork(line))) return undefined;
  let units = 0;
  if (chordsOnly)
    for (const part of yield* chordLinePartsWork(line)) {
      if (part.trim() && !chordNotationPattern.test(part)) return undefined;
      if (++units % 64 === 0) yield;
    }
  return yield* collectChordAnchors(line);
}
function* collectChordAnchors(line: string): ParserWork<RegExpExecArray[]> {
  let units = 0;
  const anchors: RegExpExecArray[] = [];
  for (const match of line.matchAll(/[^\s|:]+/g)) {
    if (chordNotationPattern.test(normalizeChord(match[0])))
      anchors.push(match);
    if (++units % 64 === 0) yield;
  }
  return anchors;
}

type AnchoredLine = {
  lyrics: string;
  anchors: { chord: string; column: number }[];
};
function inlineChordLine(line: string): AnchoredLine | undefined {
  return finishParser(inlineChordLineWork(line));
}
function* inlineChordLineWork(
  line: string
): ParserWork<AnchoredLine | undefined> {
  if (!line.includes("[")) return undefined;
  let lyrics = "",
    previous = 0,
    column = 0;
  const anchors: AnchoredLine["anchors"] = [];
  let units = 0;
  for (const match of line.matchAll(/\[([^\[\]]+)\]/g)) {
    if (++units % 64 === 0) yield;
    const chord = normalizeChord(match[1]);
    if (!chordNotationPattern.test(chord)) continue;
    const part = line.slice(previous, match.index);
    lyrics += part;
    column += yield* letterCount(part);
    anchors.push({ chord, column });
    previous = match.index + match[0].length;
  }
  return anchors.length
    ? { lyrics: lyrics + line.slice(previous), anchors }
    : undefined;
}
function* hasInternalChordWork({
  lyrics,
  anchors
}: AnchoredLine): ParserWork<boolean> {
  const letters = yield* lettersOf(lyrics);
  let units = 0;
  for (const { column } of anchors) {
    if (
      column > 0 &&
      column < letters.length &&
      !/\s/.test(letters[column - 1]) &&
      !/\s/.test(letters[column])
    )
      return true;
    if (++units % 64 === 0) yield;
  }
  return false;
}
function anchoredContent({ lyrics, anchors }: AnchoredLine, semitones = 0) {
  return finishParser(anchoredContentWork({ lyrics, anchors }, semitones));
}
function* anchoredContentWork(
  { lyrics, anchors }: AnchoredLine,
  semitones = 0
): ParserWork<string> {
  const letters = yield* lettersOf(lyrics);
  let result = "",
    previous = 0,
    units = 0;
  for (const { chord, column } of anchors) {
    if (++units % 64 === 0) yield;
    const position = Math.min(column, letters.length);
    result +=
      letterSlice(letters, previous, position) +
      `[${transposeChord(chord, semitones)}]`;
    previous = position;
  }
  return result + letterSlice(letters, previous);
}
function* anchoredRowsWork(parsed: AnchoredLine): ParserWork<string[]> {
  const { lyrics, anchors } = parsed;
  const rows: string[] = [];
  let cursor = 0,
    previousColumn = -1,
    size = lyrics.length,
    units = 0;
  for (const { chord, column } of anchors) {
    if (++units % 64 === 0) yield;
    if (column !== previousColumn) cursor = 0;
    previousColumn = column;
    while (cursor < rows.length && rows[cursor].length + 1 > column) {
      cursor++;
      if (cursor % 256 === 0) yield;
    }
    const previous = rows[cursor] ?? "";
    size += column + chord.length - previous.length;
    if (size > 200000) return [yield* anchoredContentWork(parsed)];
    rows[cursor] = previous.padEnd(column) + chord;
    cursor++;
  }
  return [...rows, lyrics];
}

type SongEditorState = {
  text: string;
  groups: { start: number; end: number }[];
  sectionMarkers?: { start: number; end: number; source: string }[];
};
type EditorCache = {
  folded: Map<string, string | null>;
  inline: Map<string, string | null>;
  rows: Map<string, NonNullable<ReturnType<typeof chordRowAnchors>> | null>;
  normal: Map<
    string,
    { displayLength: number; content: string; endsWithChord: boolean }
  >;
};
// Keep only the current document's reusable work, for the editor's lifetime.
const editorCaches = new WeakMap<SongEditorState, EditorCache>();

// Only rows expanded by the editor may be folded back into inline chord anchors.
export function createSongEditorState(
  content: string,
  readableSections = false
): SongEditorState {
  const normalized = expandTabs(content);
  if (normalized.includes("\t")) return { text: content, groups: [] };
  let text = "";
  const groups: SongEditorState["groups"] = [];
  const expandedRows = new Map<string, string>();
  const sectionMarkers: NonNullable<SongEditorState["sectionMarkers"]> = [];
  for (const line of normalized.split("\n")) {
    const heading = readableSections ? chordProSectionHeading(line) : undefined;
    if (heading !== undefined) {
      const display = heading === null ? "" : `[${heading}]`;
      sectionMarkers.push({
        start: text.length,
        end: text.length + display.length,
        source: line
      });
      text += display + "\n";
      continue;
    }
    // A single row without brackets has no inline anchors, section labels
    // or following lyric to reflow. Only chord aliases can change its text.
    let expanded = expandedRows.get(line);
    if (expanded === undefined) {
      if (line.includes("[")) expanded = chordsAboveLyrics(line);
      else if (isChordLine(line)) expanded = chordLineParts(line).join("");
      if (expanded !== undefined) expandedRows.set(line, expanded);
      else expanded = line;
    }
    const display = expanded.length > 200000 ? line : expanded;
    if (text.length + display.length > 200000)
      return { text: content, groups: [] };
    if (display.includes("\n") && inlineChordLine(line))
      groups.push({
        start: text.length,
        end: text.length + display.lastIndexOf("\n") + 1
      });
    text += display + "\n";
  }
  return {
    text: text.slice(0, -1),
    groups,
    ...(sectionMarkers.length ? { sectionMarkers } : {})
  };
}

export function songContentFromEditor(
  previous: string,
  edited: string,
  state = createSongEditorState(previous)
) {
  let prefix = 0,
    suffix = 0;
  const sharedLength = Math.min(state.text.length, edited.length);
  // Appending or backspacing at the end is common in the editor. The native
  // prefix check avoids a JavaScript iteration for every unchanged character.
  if (
    state.text.length <= edited.length
      ? edited.startsWith(state.text)
      : state.text.startsWith(edited)
  )
    prefix = sharedLength;
  else
    while (prefix < sharedLength && state.text[prefix] === edited[prefix])
      prefix++;
  while (
    suffix < sharedLength - prefix &&
    state.text[state.text.length - suffix - 1] ===
      edited[edited.length - suffix - 1]
  )
    suffix++;
  const oldEnd = state.text.length - suffix,
    newEnd = edited.length - suffix;
  const delta = edited.length - state.text.length;
  const inserted = edited.slice(prefix, newEnd);
  const rowDelta =
    inserted.split("\n").length -
    state.text.slice(prefix, oldEnd).split("\n").length;
  const groups: SongEditorState["groups"] = [];
  for (const group of state.groups) {
    const { start, end } = group;
    if (oldEnd <= start && (prefix < start || inserted.includes("\n")))
      groups.push({ start: start + delta, end: end + delta });
    else if (prefix >= end) groups.push(group);
    else if (prefix >= start && oldEnd <= end && rowDelta === 0)
      groups.push({ start, end: end + delta });
  }
  state.sectionMarkers = state.sectionMarkers?.flatMap((marker) => {
    if (
      oldEnd <= marker.start &&
      (prefix < marker.start || inserted.includes("\n"))
    )
      return [
        { ...marker, start: marker.start + delta, end: marker.end + delta }
      ];
    if (
      prefix > marker.end ||
      (prefix === marker.end && inserted.startsWith("\n"))
    )
      return [marker];
    return [];
  });
  state.groups = groups;
  state.text = edited;
  const nextCache: EditorCache | undefined =
    edited.length <= 200000
      ? {
          folded: new Map(),
          inline: new Map(),
          rows: new Map(),
          normal: new Map()
        }
      : undefined;
  const cache = nextCache ? editorCaches.get(state) : undefined;
  const rowAnchors = new Map<string, AnchoredLine["anchors"] | null>();
  const parts: string[] = [];
  const markers = state.sectionMarkers ?? [];
  let nextMarker = 0;
  const originalSlice = (start: number, end: number, includeEnd = false) => {
    let text = "";
    while (nextMarker < markers.length) {
      const marker = markers[nextMarker];
      if (marker.start > end || (!includeEnd && marker.start === end)) break;
      nextMarker++;
      if (marker.start < start || marker.end > end) continue;
      text += edited.slice(start, marker.start) + marker.source;
      start = marker.end;
    }
    return text + edited.slice(start, end);
  };
  let previousEnd = 0;
  for (const { start, end } of state.groups) {
    if ((start > 0 && edited[start - 1] !== "\n") || edited[end - 1] !== "\n")
      continue;
    const newline = edited.indexOf("\n", end);
    const lyricEnd = newline < 0 ? edited.length : newline;
    const group = edited.slice(start, lyricEnd);
    let folded = cache?.folded.get(group);
    if (folded === undefined) {
      const rows = edited.slice(start, end).split("\n").slice(0, -1);
      const tokens = rows.map((row) => {
        let anchors = rowAnchors.get(row);
        if (anchors === undefined) {
          const parsed = row.trim() ? chordRowAnchors(row, true) : [];
          anchors =
            parsed?.map((match) => ({
              chord: normalizeChord(match[0]),
              column: match.index
            })) ?? null;
          rowAnchors.set(row, anchors);
        }
        return anchors;
      });
      if (tokens.some((row) => !row)) folded = null;
      else {
        const lyrics = edited.slice(end, lyricEnd);
        const inline = inlineChordLine(lyrics);
        const anchors = tokens.flatMap((row) => row!);
        anchors.push(...(inline?.anchors ?? []));
        anchors.sort((a, b) => a.column - b.column);
        folded = anchoredContent({
          lyrics: inline?.lyrics ?? lyrics,
          anchors
        });
        // These anchors are already normalized. Plain lyrics cannot introduce
        // another bracket chord or a tab expansion during the final pass.
        if (anchors.length && !/[\[\]\t]/.test(inline?.lyrics ?? lyrics))
          nextCache?.inline.set(folded, folded);
      }
    }
    nextCache?.folded.set(group, folded);
    if (folded === null) continue;
    parts.push(originalSlice(previousEnd, start), folded);
    previousEnd = lyricEnd;
  }
  parts.push(originalSlice(previousEnd, edited.length, true));
  const content = transposeContent(parts.join(""), 0, cache, nextCache);
  if (nextCache) editorCaches.set(state, nextCache);
  else editorCaches.delete(state);
  return content;
}

export function chordsAboveLyrics(content: string) {
  return finishParser(chordsAboveLyricsWork(content));
}
function* chordsAboveLyricsWork(content: string): ParserWork<string> {
  const normalized = yield* expandTabsWork(content);
  if (normalized.includes("\t")) return content;
  content = normalized;
  const result: string[] = [],
    normal: string[] = [];
  let size = 0;
  const append = (text: string) => {
    size += text.length + (result.length ? 1 : 0);
    result.push(text);
  };
  const flush = function* (): ParserWork<void> {
    if (normal.length)
      append(yield* reflowChordPairsWork(normal.join("\n"), 0));
    normal.length = 0;
  };
  let previousChordRow: string | undefined;
  let normalizedRow = "";
  for (const line of yield* sectionChordRowsWork(content)) {
    yield;
    if (size > 200000) return content;
    if (line === previousChordRow) {
      normal.push(normalizedRow);
      continue;
    }
    if (yield* isChordLineWork(line)) {
      previousChordRow = line;
      normalizedRow = (yield* chordLinePartsWork(line)).join("");
      normal.push(normalizedRow);
      continue;
    }
    const parsed = line.includes("[")
      ? yield* inlineChordLineWork(line)
      : undefined;
    if (!parsed) {
      normal.push(line);
      continue;
    }
    yield* flush();
    if (yield* hasInternalChordWork(parsed)) {
      append((yield* anchoredRowsWork(parsed)).join("\n"));
      continue;
    }
    let lyrics = "",
      chords = "",
      column = 0,
      previous = 0,
      units = 0;
    for (const match of line.matchAll(/\[([^\[\]]+)\]/g)) {
      if (++units % 64 === 0) yield;
      const chord = normalizeChord(match[1]);
      if (!chordNotationPattern.test(chord)) continue;
      const segment = line.slice(previous, match.index);
      column += yield* letterCount(segment);
      const target = Math.max(column, chords.length ? chords.length + 1 : 0);
      if (
        size +
          lyrics.length +
          segment.length +
          target -
          column +
          target +
          chord.length +
          1 >
        200000
      )
        return content;
      lyrics += segment + " ".repeat(target - column);
      column = target;
      chords = chords.padEnd(target) + chord;
      previous = match.index + match[0].length;
    }
    lyrics += line.slice(previous);
    append(lyrics.trim() ? `${chords}\n${lyrics.trimEnd()}` : chords);
  }
  yield* flush();
  return size > 200000 ? content : result.join("\n");
}

export function isChordLine(line: string) {
  return finishParser(isChordLineWork(line));
}
function fullLineChords(line: string) {
  const names: string[] = [];
  return finishParser(isChordLineWork(line, names)) ? names : undefined;
}

function inlineChordNames(line: string) {
  const names: string[] = [];
  for (const match of line.matchAll(/\[([^\[\]]+)\]/g)) {
    const token = normalizeChord(match[1]);
    if (chordNotationPattern.test(token)) names.push(token);
  }
  return names;
}

export function firstSongChord(content: string): string | undefined {
  // Stop before splitting the rest of the song for the fingering preview.
  for (let start = 0; start < content.length; ) {
    const end = content.indexOf("\n", start);
    const line = content.slice(start, end < 0 ? undefined : end);
    const chord = lineChordSequence(line)[0];
    if (chord || end < 0) return chord;
    start = end + 1;
  }
}

export function songChordSequence(content: string) {
  if (!content.includes("\n")) return lineChordSequence(content);
  const names: string[] = [];
  let previous: string | undefined;
  let repeated: string[] = [];
  for (const line of content.split("\n")) {
    const chords = line === previous ? repeated : lineChordSequence(line);
    if (chords.length) {
      previous = line;
      repeated = chords;
      for (const chord of chords) names.push(chord);
    }
  }
  return names;
}

function lineChordSequence(line: string) {
  return (
    fullLineChords(line) ?? (line.includes("[") ? inlineChordNames(line) : [])
  );
}

export function songPlaybackLines(text: string) {
  return playbackTargets(text.split(/\r?\n/));
}

export function songReadingLines(text: string) {
  const lines = text.split(/\r?\n/);
  const chordRows = new Set<number>();
  const playbackLines = playbackTargets(lines, chordRows);
  return { lines, chordRows, playbackLines };
}

// The same tokenization determines both the lyric targets and whether
// the score still matches the text. Keep repeated chord rows local to this pass.
function playbackTargets(
  lines: string[],
  chordRows?: Set<number>,
  cues?: Tablature["chords"]
) {
  const targets: number[] = [];
  const rows = new Map<string, string[]>();
  let pending = 0;
  for (let index = 0; index <= lines.length; index++) {
    const line = lines[index];
    let chords = rows.get(line);
    if (line !== undefined && !chords) {
      chords = fullLineChords(line);
      if (chords) rows.set(line, chords);
    }
    const names =
      chords ?? (line?.includes("[") ? inlineChordNames(line) : undefined);
    if (cues && names) {
      const first = targets.length + pending;
      for (let i = 0; i < names.length; i++)
        if (names[i] !== cues[first + i]?.name) return [];
    }
    if (chords) {
      chordRows?.add(index);
      pending += chords.length;
      continue;
    }
    if (pending) {
      const target =
        line?.trim() && !isSectionBoundary(line) ? index : index - 1;
      for (let i = 0; i < pending; i++) targets.push(target);
      pending = 0;
    }
    if (names) for (let i = 0; i < names.length; i++) targets.push(index);
  }
  return targets;
}

export function songPlaybackChunks(chunks: readonly (readonly string[])[]) {
  // Wrapping changes the layout. Playback still reads each source row in order.
  const targets: number[] = [];
  const rows = chunks[0]?.length ?? 0;
  for (let row = 0; row < rows; row++) {
    for (let chunk = 0; chunk < chunks.length; chunk++) {
      const line = chunks[chunk][row];
      if (!line) continue;
      const count = songChordSequence(line).length;
      for (let i = 0; i < count; i++) targets.push(chunk);
    }
  }
  return targets;
}

/** Place chord labels at the same relative time as their score cues. */
export function timedSongContent(content: string, score?: Tablature) {
  const cues = score?.chords;
  if (!score || !cues?.length) return content;
  const display = createSongEditorState(content).text;
  const chordRows = new Set<number>();
  const lines = display.split(/\r?\n/);
  const targets = playbackTargets(lines, chordRows, cues);
  if (targets.length !== cues.length) return content;
  const replacements = new Map<number, string>();
  const removed = new Set<number>();
  for (let first = 0; first < cues.length; ) {
    const line = targets[first];
    let next = first + 1;
    while (next < cues.length && targets[next] === line) next++;
    let row = line;
    while (row > 0 && chordRows.has(row - 1)) row--;
    const start = cues[first].tick;
    const end = cues[next]?.tick ?? tablatureLength(score);
    if (row < line && end > start && !chordRows.has(line)) {
      const length = [...lines[line]].length;
      replacements.set(
        row,
        anchoredContent({
          lyrics: lines[line],
          anchors: cues.slice(first, next).map((cue) => ({
            chord: cue.name,
            column: Math.round((length * (cue.tick - start)) / (end - start))
          }))
        })
      );
      for (let index = row + 1; index <= line; index++) removed.add(index);
    }
    first = next;
  }
  return lines
    .flatMap((line, index) =>
      removed.has(index) ? [] : [replacements.get(index) ?? line]
    )
    .join("\n");
}

export function chordProSectionHeading(
  line: string
): string | null | undefined {
  if (/^\s*\{(?:end_of_(?:verse|chorus|bridge)|eov|eoc|eob)\}\s*$/i.test(line))
    return null;
  const directive =
    /^\{(start_of_verse|start_of_chorus|start_of_bridge|sov|soc|sob)(?::\s*([^{}]+))?\}$/i.exec(
      line.trim()
    );
  if (directive)
    return (
      directive[2]?.trim() || chordProSectionTitles[directive[1].toLowerCase()]
    );
}

export function songSections(content: string) {
  const sections = [{ id: "", title: "", content: "" }];
  for (const line of content.split(/\r?\n/)) {
    const directive = chordProSectionHeading(line);
    if (directive === null) {
      sections.push({ id: "", title: "", content: "" });
      continue;
    }
    const bracket = line.match(sectionPattern)?.[0];
    const plain = sectionHeading.exec(line.trim());
    const heading =
      directive ??
      (bracket && line.trimStart().startsWith(bracket) ? bracket : plain?.[1]);
    if (heading && heading.length <= 100) {
      const title = heading.replace(/^[\[{]|[\]}:]$/g, "").trim();
      sections.push({
        id: title.normalize("NFKC").toLowerCase().replace(/\s+/g, " "),
        title,
        content:
          (bracket
            ? line.trimStart().slice(bracket.length)
            : (plain?.[2] ?? "")) + "\n"
      });
    } else sections[sections.length - 1].content += line + "\n";
  }
  return sections;
}

function transposeContent(
  content: string,
  semitones: number,
  cache?: EditorCache,
  nextCache?: EditorCache
) {
  return finishParser(
    transposeContentWork(content, semitones, cache, nextCache)
  );
}
function* transposeContentWork(
  content: string,
  semitones: number,
  cache?: EditorCache,
  nextCache?: EditorCache
): ParserWork<string> {
  const lines = yield* sectionChordRowsWork(yield* expandTabsWork(content));
  const result: string[] = [],
    normal: string[] = [];
  const rowAnchors = function* (
    line: string
  ): ParserWork<NonNullable<ReturnType<typeof chordRowAnchors>> | null> {
    let tokens = nextCache?.rows.get(line);
    if (tokens === undefined) tokens = cache?.rows.get(line);
    if (tokens === undefined)
      tokens = (yield* chordRowAnchorsWork(line)) ?? null;
    nextCache?.rows.set(line, tokens);
    return tokens;
  };
  const flush = function* (): ParserWork<void> {
    if (normal.length) {
      let normalized: string | undefined;
      if (nextCache && !normal.some((line) => /[\t\r]/.test(line))) {
        const blocks: string[] = [];
        let start = 0,
          displayLength = 0,
          compatible = true;
        for (let end = 1; end <= normal.length; end++) {
          yield;
          // Normal rows have no inline chords and already have their section
          // headings expanded. End each block after a lyric or blank row so
          // the two reflow passes cannot pair chords across its boundary.
          if (end < normal.length && (yield* rowAnchors(normal[end - 1])))
            continue;
          const rows = normal.slice(start, end);
          const source = rows.join("\n");
          let block = nextCache.normal.get(source) ?? cache?.normal.get(source);
          if (!block) {
            const normalizedRows: string[] = [];
            for (const line of rows)
              normalizedRows.push(
                (yield* rowAnchors(line))
                  ? (yield* chordLinePartsWork(line)).join("")
                  : line
              );
            const display = yield* reflowChordPairsWork(
              normalizedRows.join("\n"),
              0
            );
            block = {
              displayLength: display.length,
              content:
                display.length > 200000
                  ? ""
                  : yield* reflowChordPairsWork(display, semitones),
              endsWithChord:
                display.length <= 200000 &&
                !!(yield* rowAnchors(
                  display.slice(display.lastIndexOf("\n") + 1)
                ))
            };
          }
          nextCache.normal.set(source, block);
          displayLength += block.displayLength + (blocks.length ? 1 : 0);
          if (
            displayLength > 200000 ||
            (end < normal.length && block.endsWithChord)
          ) {
            compatible = false;
            break;
          }
          blocks.push(block.content);
          start = end;
        }
        if (compatible) normalized = blocks.join("\n");
      }
      result.push(
        normalized ??
          (yield* reflowChordPairsWork(
            yield* chordsAboveLyricsWork(normal.join("\n")),
            semitones
          ))
      );
      normal.length = 0;
    }
  };
  for (let i = 0; i < lines.length; i++) {
    yield;
    let cached = nextCache?.inline.get(lines[i]);
    if (cached === undefined) cached = cache?.inline.get(lines[i]);
    const parsed =
      cached === undefined && lines[i].includes("[")
        ? yield* inlineChordLineWork(lines[i])
        : undefined;
    if ((cached !== undefined && cached !== null) || parsed) {
      yield* flush();
      const inline = cached ?? (yield* anchoredContentWork(parsed!, semitones));
      nextCache?.inline.set(lines[i], inline);
      result.push(inline);
      continue;
    }
    nextCache?.inline.set(lines[i], null);
    const tokens = yield* rowAnchors(lines[i]);
    if (tokens) {
      let end = i + 1;
      while (end < lines.length && (yield* rowAnchors(lines[end]))) end++;
      if (end > i + 1) {
        for (; i < end; i++) normal.push(lines[i]);
        i--;
        continue;
      }
      const lyrics = lines[i + 1];
      if (
        lyrics?.trim() &&
        !isSectionBoundary(lyrics) &&
        !(yield* rowAnchors(lyrics)) &&
        (!lyrics.includes("[") || !(yield* inlineChordLineWork(lyrics))) &&
        !lines[i].includes("\t") &&
        !lyrics.includes("\t")
      ) {
        const pair = {
          lyrics,
          anchors: tokens.map((match) => ({
            chord: normalizeChord(match[0]),
            column: match.index
          }))
        };
        if (
          (yield* hasInternalChordWork(pair)) &&
          (yield* chordRowAnchorsWork(lines[i], true))
        ) {
          yield* flush();
          result.push(yield* anchoredContentWork(pair, semitones));
          i++;
          continue;
        }
      }
    }
    normal.push(lines[i]);
  }
  yield* flush();
  const transposed = result.join("\n");
  return semitones === 0 &&
    content.length <= 200000 &&
    transposed.length > 200000
    ? content
    : transposed;
}

export function transposeSong(content: string, semitones: number) {
  return transposeContent(content, semitones);
}

/** Use the same normalization passes while allowing loading UI and cancellation. */
export function transposeSongAsync(
  content: string,
  semitones: number,
  signal?: AbortSignal
): Promise<string> {
  return finishParserAsync(transposeContentWork(content, semitones), signal);
}

type PlayingInstruction = "tempo" | "rhythm";

// This is lyric validation only, not a second rhythm/tempo importer. Keep its
// label vocabulary aligned with sourceRhythm without importing rhythms.ts,
// which already depends on this module for section parsing.
function playingInstruction(line: string, previous?: PlayingInstruction) {
  let text = line.replace(/[BБ]₂/gi, "A").normalize("NFKC").trim();
  if (/^(?:\{[^{}]*\}|\[[^\[\]]*\])$/.test(text))
    text = text
      .slice(1, -1)
      .trim()
      .replace(/^meta:\s*/i, "");
  if (!text)
    return { metadata: false, next: line.trim() ? undefined : previous };
  const tempoValue = (value: string) =>
    /^(?:♩\s*=\s*)?\d+(?:[.,]\d+)?\s*(?:bpm|уд(?:аров)?\.?\s*(?:\/|в)\s*мин(?:уту)?\.?)?$/iu.test(
      value
    );
  const rhythmValue = (value: string) => {
    const normalized = value
      .toLowerCase()
      .replace(/ё/g, "е")
      .replace(/\s*\([^()\n]{1,80}\)\s*$/, "")
      .trim();
    return (
      /^[duxabб1-6↓↑×·|\s-]+$/iu.test(normalized) ||
      /^(?:шестерка(?: с глушением| 6\/8)?|шістка(?: з (?:глушінням|глушкою|приглушенням)| 6\/8)?|четверка|четвірка|восьмерка|вісімка|пятерка|п['’]ятірка|девятка|дев['’]ятка|four|five|six(?: notes 6\/8)?|eight|nine|вальс|waltz|[45689]|[34]\/4|6\/8)$/iu.test(
        normalized
      )
    );
  };
  const tempo = text.match(
    /^(?:tempo|bpm|темп|andamento)(?=\s|[:=–—-]|$)\s*([:=–—-])?\s*(.*)$/iu
  );
  const rhythm = text.match(
    /^(?:(?:рекомендуемый|рекомендую)\s+)?(?:бой|бій|strumming(?: pattern)?|strum(?: pattern)?|batida|ritmo|перебор|арпеджіо|арпеджио|fingerpicking(?: pattern)?|picking(?: pattern)?|arpeggio)(?=\s|[:=–—-]|$)\s*([:=–—-])?\s*(.*)$/iu
  );
  const instruction = tempo ?? rhythm;
  if (instruction) {
    const value = instruction[2].trim();
    if (
      !value ||
      instruction[1] ||
      (tempo ? tempoValue(value) : rhythmValue(value)) ||
      /^(?:рекомендуемый|рекомендую)\s/iu.test(text)
    )
      return {
        metadata: true,
        next: !value
          ? ((tempo ? "tempo" : "rhythm") as PlayingInstruction)
          : undefined
      };
  }
  return {
    metadata:
      (previous === "tempo" &&
        (tempoValue(text) || /^(?:♩\s*=\s*)?[+\-−]?\d/u.test(text))) ||
      (previous === "rhythm" && rhythmValue(text)) ||
      /^\d+(?:[.,]\d+)?\s*[-–—]\s*\d+(?:[.,]\d+)?\s*bpm$/iu.test(text) ||
      (/(?:bpm|уд(?:аров)?\.?\s*(?:\/|в)\s*мин(?:уту)?\.?)$/iu.test(text) &&
        tempoValue(text)) ||
      (/^♩\s*=/.test(text) && tempoValue(text)),
    next: undefined
  };
}

function* hasSongChordsWork(
  content: string,
  requireLyrics: boolean
): ParserWork<boolean> {
  let chords = false,
    lyrics = !requireLyrics;
  let instruction: PlayingInstruction | undefined;
  for (const line of content.split("\n")) {
    yield;
    if (yield* isChordLineWork(line)) {
      chords = true;
      instruction = undefined;
    } else {
      const inline = yield* inlineChordLineWork(line);
      if (inline?.anchors.length) chords = true;
      if (requireLyrics && !lyrics) {
        const text = (inline?.lyrics ?? line)
          .replace(sectionPattern, "")
          .trim();
        const heading = sectionHeading.exec(text);
        const words = heading ? (heading[2] ?? "") : text;
        const playing = playingInstruction(words, instruction);
        instruction = !words && line.trim() ? undefined : playing.next;
        if (
          !playing.metadata &&
          !/^(?:intro|outro|solo|interlude|instrumental|вступ|вступление|програш|проигрыш|інтро|интро|аутро|соло)(?:\s|$)/i.test(
            heading?.[1] ?? ""
          ) &&
          !/^\{[^{}]*\}$/.test(words) &&
          !/^(?:see\s+(?:tabs?|notation)|см\.|див\.)\s/iu.test(words) &&
          !/^(?:capo|капо(?:дастр)?|tempo|bpm|темп|tuning|строй)\s*[:\d]/iu.test(
            words
          ) &&
          !/^(?:song|title|artist|album)(?:\s*[:=]|\s+[-–—]\s)/iu.test(words) &&
          !/^(?:tabbed|transcribed|arranged)\s+by(?:\s|[:=–—-])/iu.test(
            words
          ) &&
          !/^[eBGDAE]\s*[|:][\d\s|/\\().~xXhpb\-]+$/.test(words) &&
          /\p{L}{2}/u.test(words)
        )
          lyrics = true;
      }
    }
    if (chords && lyrics) return true;
  }
  return false;
}

export function hasSongChordsAsync(
  content: string,
  signal?: AbortSignal,
  requireLyrics = false
): Promise<boolean> {
  return finishParserAsync(
    hasSongChordsWork(content, requireLyrics),
    signal,
    // Early rejection of a lyric row can skip all word-level yields.
    // Give cancellation a turn before scanning a large inline text.
    content.length >= 4096
  );
}

export function songChords(content: string) {
  return [...new Set(songChordSequence(content))];
}

type ShapeOption = {
  frets: Frets;
  index: number;
  position: number;
  label: string;
};
const defaultOptions = new WeakMap<Frets[], ShapeOption[]>();

function shapeBass(frets: Frets) {
  let lowest = Infinity;
  for (let i = 0; i < frets.length; i++) {
    const fret = frets[i];
    if (fret !== null) lowest = Math.min(lowest, guitarMidi[i] + fret);
  }
  return lowest % 12;
}

function shapeMetrics(frets: Frets) {
  let pressed = 0,
    low = Infinity,
    high = 0,
    open = false;
  for (const fret of frets) {
    if (fret === 0) open = true;
    else if (fret !== null && fret > 0) {
      pressed++;
      low = Math.min(low, fret);
      high = Math.max(high, fret);
    }
  }
  return { pressed, low: pressed ? low : 0, high, open };
}

function shapeOption(frets: Frets, index: number, label: string): ShapeOption {
  const { low, high, open } = shapeMetrics(frets);
  const position = open && high <= 4 ? 0 : low;
  return { frets, index, position, label };
}

function orderShapes(options: ShapeOption[]) {
  options.sort((a, b) => a.position - b.position || a.index - b.index);
  const first: ShapeOption[] = [],
    rest: ShapeOption[] = [];
  for (const option of options) {
    if (first.at(-1)?.position === option.position) rest.push(option);
    else first.push(option);
  }
  return first.concat(rest);
}

function ordinaryShapes(chord: string, shapes: Frets[]) {
  if (!shapes.length) return [];
  const cached = defaultOptions.get(shapes);
  if (cached) return cached;
  const match = chord.match(chordPattern);
  if (!match) return [];
  const root = (roots[match[1]] + (accidentals[match[2]] ?? 0) + 12) % 12;
  const groups = new Map<string, { index: number; bass: number }>();
  shapes.forEach((frets, index) => {
    const bass = shapeBass(frets);
    if (!match[4] && bass !== root) return;
    // Open and muted strings do not change the fretting-hand shape.
    const key = frets.map((fret) => fret ?? 0).join(",");
    const previous = groups.get(key);
    if (!previous || (previous.bass !== root && bass === root))
      groups.set(key, { index, bass });
  });
  const ordered = orderShapes(
    Array.from(groups.values(), ({ index }) =>
      shapeOption(shapes[index], index, chord)
    )
  );
  defaultOptions.set(shapes, ordered);
  return ordered;
}

// Playback already knows the saved or recorded index. It doesn't need
// the menu's grouping, sorting or copies of the other options.
export function chordShapeAt(chord: string, index: number) {
  const shapes = chordShapes(chord);
  if (Number.isInteger(index) && shapes[index]) {
    const frets = shapes[index];
    const match = chord.match(chordPattern)!;
    const root = (roots[match[1]] + (accidentals[match[2]] ?? 0) + 12) % 12;
    const bass = shapeBass(frets);
    const label =
      !match[4] && bass !== root ? `${chord}/${sharpNotes[bass]}` : chord;
    return shapeOption(frets, index, label);
  }
  const first = ordinaryShapes(chord, shapes)[0];
  return first && { ...first };
}

export function chordShapeOptions(chord: string, selected?: number) {
  const shapes = chordShapes(chord);
  const options = ordinaryShapes(chord, shapes).map((option) => ({
    ...option
  }));
  if (
    selected === undefined ||
    !Number.isInteger(selected) ||
    !shapes[selected] ||
    options.some((option) => option.index === selected)
  )
    return options;
  // A saved inversion replaces only its own group. Never mutate the defaults.
  const chosen = chordShapeAt(chord, selected);
  const same = options.findIndex(({ frets }) =>
    frets.every((fret, i) => (fret ?? 0) === (chosen.frets[i] ?? 0))
  );
  if (same < 0) options.push(chosen);
  else options[same] = chosen;
  return orderShapes(options);
}

export function easiestShape(chord: string) {
  let best: { frets: Frets; index: number; score: number } | undefined;
  for (const { frets, index } of ordinaryShapes(chord, chordShapes(chord))) {
    const { pressed, low, high, open } = shapeMetrics(frets);
    const score = pressed + (high - low) * 2 + low * 0.4 + (open ? 0 : 4);
    if (!best || score < best.score) best = { frets, index, score };
  }
  return best;
}

type CapoPosition = {
  capo: number;
  chords: string[];
  shapes: Record<string, number>;
  score: number;
};

function* capoPositions(
  chords: string[],
  transpose: number,
  currentCapo: number
): ParserWork<CapoPosition[]> {
  if (!chords.length || chords.length > 100) return [];
  const positions: CapoPosition[] = [];
  const byChord = new Map<string, ReturnType<typeof easiestShape>>();
  for (const capo of new Set([currentCapo, 0, 1, 2, 3, 4, 5, 6, 7])) {
    const displayed = chords.map((chord) =>
      transposeChord(chord, transpose - capo)
    );
    const shapes: Record<string, number> = {};
    let score = 0;
    for (const chord of displayed) {
      if (!byChord.has(chord)) {
        yield;
        byChord.set(chord, easiestShape(chord));
      }
      const shape = byChord.get(chord);
      score += shape?.score ?? Infinity;
      if (shape) shapes[chord] = shape.index;
    }
    positions.push({ capo, chords: displayed, shapes, score });
  }
  const current = positions.find((position) => position.capo === currentCapo)!;
  return positions
    .filter(
      (position) =>
        Number.isFinite(position.score) &&
        position.capo !== currentCapo &&
        position.score < current.score
    )
    .sort((a, b) => a.score - b.score || a.capo - b.capo)
    .slice(0, 3);
}

export function easierPositions(
  chords: string[],
  transpose: number,
  currentCapo: number
) {
  return finishParser(capoPositions(chords, transpose, currentCapo));
}

export function easierPositionsAsync(
  chords: string[],
  transpose: number,
  currentCapo: number,
  signal: AbortSignal
) {
  return finishParserAsync(
    capoPositions(chords, transpose, currentCapo),
    signal,
    true,
    backgroundTurn
  );
}
