import type { TheoryChord } from "./chord-theory";
import { guitarSourceMap, type GuitarSourceMap } from "./stereo-guitar-parts";

const names = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
const intervals: Record<string, number[]> = {
  "": [0, 4, 7],
  m: [0, 3, 7],
  "5": [0, 7],
  sus2: [0, 2, 7],
  sus4: [0, 5, 7],
  dim: [0, 3, 6],
  aug: [0, 4, 8],
  "6": [0, 4, 7, 9],
  m6: [0, 3, 7, 9],
  "7": [0, 4, 7, 10],
  m7: [0, 3, 7, 10],
  maj7: [0, 4, 7, 11],
  add9: [0, 2, 4, 7],
  madd9: [0, 2, 3, 7],
  dim7: [0, 3, 6, 9],
  m7b5: [0, 3, 6, 10],
  mMaj7: [0, 3, 7, 11],
  "7sus4": [0, 5, 7, 10],
  "7b5": [0, 4, 6, 10],
  "7#5": [0, 4, 8, 10],
  "9": [0, 2, 4, 7, 10],
  m9: [0, 2, 3, 7, 10],
  maj9: [0, 2, 4, 7, 11],
  "7b9": [0, 1, 4, 7, 10],
  "7#9": [0, 3, 4, 7, 10]
};
const chordIndex = names.flatMap((name, root) =>
  Object.entries(intervals).map(([suffix, steps]) => {
    const pcs = steps.map((i) => (root + i) % 12);
    return {
      label: name + suffix,
      root,
      pcs,
      mask: pcs.reduce((m, p) => m | (1 << p), 0)
    };
  })
);
type Candidate = (typeof chordIndex)[number];
const byLabel = new Map(chordIndex.map((c) => [c.label, c]));
type Stroke = { time: number; bass: number; pcs: number[]; weight: number };

function attacks(map: GuitarSourceMap) {
  const strokes: Stroke[] = [];
  let i = 0;
  while (i < map.notes.length) {
    const start = map.notes[i].start;
    let bass = Infinity,
      weight = 0;
    const tones = new Set<number>();
    while (i < map.notes.length && map.notes[i].start - start <= 0.055) {
      const n = map.notes[i++];
      const role = map.roles.get(n);
      if (
        (role !== "guitar" && role !== "bass") ||
        n.noteEvidence < 0.42 ||
        n.onsetEvidence < 0.49 ||
        n.end - n.start < 0.055
      )
        continue;
      const [tone, pluck] = map.masks.get(n)!;
      if (
        role === "bass" &&
        (n.midi < 28 || n.noteEvidence < 0.5 || n.end - n.start < 0.1)
      )
        continue;
      bass = Math.min(bass, n.midi);
      if (role !== "bass") tones.add(n.midi % 12);
      weight = Math.max(
        weight,
        n.noteEvidence * 0.55 +
          n.onsetEvidence * 0.35 +
          tone * 0.0006 +
          pluck * 0.0004
      );
    }
    if (tones.size > 0)
      strokes.push({ time: start, bass, pcs: [...tones], weight });
  }
  return strokes;
}

// Estimate a voicing from independent attacks. Count each pitch class once
// per stroke so doubling a fifth cannot overpower a quiet third or seventh.
function identify(current: TheoryChord, group: Stroke[]): string | undefined {
  const decoded = byLabel.get(current.chord.split("/")[0]);
  if (!decoded || !group.length) return;
  const weights = Array(12).fill(0) as number[],
    bass = Array(12).fill(0) as number[];
  let total = 0,
    poly = 0,
    multi = 0;
  for (const stroke of group) {
    const w = stroke.weight * (stroke.pcs.length >= 2 ? 1 : 0.28);
    total += w;
    for (const pc of stroke.pcs) weights[pc] += w;
    if (stroke.pcs.length >= 2) {
      bass[stroke.bass % 12] += w;
      poly += w;
      multi++;
    }
  }
  if (poly < 0.5 * total) return;
  const support = weights.map((v) => v / total);
  const bottom = group.reduce((a, b) => Math.min(a, b.bass), Infinity);
  const low = bass.findIndex((w, pc) => w / poly > 0.6 && pc === bottom % 12);
  const lowestRoot = group.some(
    (s) => s.bass === bottom && bottom % 12 === decoded.root
  );
  const stable = support.reduce((m, w, p) => (w >= 0.42 ? m | (1 << p) : m), 0);
  let best: Candidate = decoded;
  const exact = chordIndex.filter((c) => c.mask === stable);
  if (exact.length) {
    const preferred =
      exact.find((c) => c.root === low) ??
      exact.find((c) => c.root === decoded.root);
    if (
      preferred &&
      (preferred.root === decoded.root ||
        (multi >= 2 && low === preferred.root))
    )
      best = preferred;
  }
  // Absence of one string is weak evidence for removing a color tone.
  // Only a repeated, unambiguous power chord may suppress an inferred third.
  if (
    best.pcs.length < decoded.pcs.length &&
    !(
      multi >= 3 &&
      decoded.pcs.length === 3 &&
      best.pcs.length === 2 &&
      low === best.root &&
      decoded.pcs.every((pc) => best.pcs.includes(pc) || support[pc] < 0.1)
    )
  )
    best = decoded;
  if (best.pcs.length === 2 && (multi < 2 || low !== best.root)) best = decoded;
  const slash =
    low >= 0 &&
    low !== best.root &&
    best.pcs.includes(low) &&
    multi >= 2 &&
    support[best.root] > 0.45;
  if (slash) return best.label + "/" + names[low];
  if (best !== decoded || (multi >= 2 && lowestRoot)) return best.label;
}

// Spectral context straddles a change. Move a shared edge to the first
// local stroke that actually introduces the next harmony. In particular,
// don't quantize a syncopated change to the nearest beat or move a rest.
function alignChanges(segments: TheoryChord[], strokes: Stroke[]) {
  let first = 0;
  for (let i = 1; i < segments.length; i++) {
    const a = segments[i - 1],
      b = segments[i];
    const left = byLabel.get(a.chord.split("/")[0]);
    const right = byLabel.get(b.chord.split("/")[0]);
    if (
      !left ||
      !right ||
      Math.abs(a.end - b.start) > 0.0001 ||
      left.mask === right.mask
    )
      continue;
    const radius = Math.min(
      0.32,
      (a.end - a.start) * 0.33,
      (b.end - b.start) * 0.33
    );
    while (first < strokes.length && strokes[first].time < b.start - 0.32)
      first++;
    for (let j = first; j < strokes.length; j++) {
      const { time, pcs, bass, weight } = strokes[j];
      if (time > b.start + radius) break;
      if (time < b.start - radius || weight < 0.55 || pcs.length < 2) continue;
      if (
        !pcs.every((p) => right.pcs.includes(p)) ||
        !pcs.some((p) => !left.pcs.includes(p))
      )
        continue;
      if (bass % 12 !== right.root && !pcs.includes(right.root)) continue;
      a.end = b.start = time;
      break;
    }
  }
}

export function refineGuitarHarmony(
  raw: unknown,
  segments: TheoryChord[],
  duration: number
): TheoryChord[] {
  if (!raw || typeof raw !== "object") return segments;
  const sources = guitarSourceMap(raw as Record<string, unknown>, duration);
  if (!sources) return segments;
  const strokes = attacks(sources);
  if (strokes.length < 3) return segments;
  const output: TheoryChord[] = [];
  let start = 0;
  for (const [i, s] of segments.entries()) {
    const prev = output.at(-1);
    while (start < strokes.length && strokes[start].time < s.start - 0.065)
      start++;
    let end = start;
    while (end < strokes.length && strokes[end].time < s.end - 0.065) end++;
    // Unsupported brief movements inside one stable harmony are frequently
    // interference from an independently moving vocal or a decaying note.
    if (
      prev &&
      prev.chord !== "N" &&
      prev.chord === segments[i + 1]?.chord &&
      s.end - s.start < 0.28 &&
      s.confidence < 0.45 &&
      start === end
    ) {
      prev.end = s.end;
      continue;
    }
    const chord = identify(s, strokes.slice(start, end)) ?? s.chord;
    if (prev && prev.chord === chord && Math.abs(prev.end - s.start) < 0.0001)
      prev.end = s.end;
    else
      output.push(
        chord === s.chord
          ? { ...s }
          : {
              ...s,
              chord,
              observedChord: s.observedChord ?? s.chord,
              theoryAdjusted: true
            }
      );
  }
  alignChanges(output, strokes);
  return output;
}
