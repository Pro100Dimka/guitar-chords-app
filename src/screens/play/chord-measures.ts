export const scaleRoots = [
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
export const playScaleModes = {
  major: [0, 2, 4, 5, 7, 9, 11],
  naturalMinor: [0, 2, 3, 5, 7, 8, 10],
  harmonicMinor: [0, 2, 3, 5, 7, 8, 11],
  melodicMinor: [0, 2, 3, 5, 7, 9, 11]
} as const;
export type PlayScaleMode = keyof typeof playScaleModes;
export type PlayScale = { root: string; mode: PlayScaleMode };
const intervals: Record<string, number[]> = {
  "": [0, 4, 7],
  m: [0, 3, 7],
  "7": [0, 4, 7, 10],
  m7: [0, 3, 7, 10],
  maj7: [0, 4, 7, 11],
  sus2: [0, 2, 7],
  sus4: [0, 5, 7],
  "5": [0, 7]
};
function chordParts(name: string) {
  const [, root = "", quality = ""] = /^([A-G]#?)(.*)$/.exec(name) ?? [];
  return { root, quality };
}

export function chordRoot(name: string) {
  return chordParts(name).root;
}

function tones(name: string) {
  const { root, quality } = chordParts(name);
  const pitch = scaleRoots.indexOf(root);
  return (intervals[quality] ?? []).map((step) => (pitch + step) % 12);
}

export function scaleChordChoices(scale: PlayScale | null, chords: string[]) {
  if (!scale) return chords;
  const tonic = scaleRoots.indexOf(scale.root);
  const notes = playScaleModes[scale.mode].map((step) => (tonic + step) % 12);
  return chords.filter((name) => {
    const chordNotes = tones(name);
    return (
      chordNotes.length > 0 && chordNotes.every((note) => notes.includes(note))
    );
  });
}

export function fitMeasuresToScale(measures: string[][], chords: string[]) {
  if (!chords.length) return measures;
  const candidates = chords.map((name) => ({
    name,
    ...chordParts(name),
    notes: tones(name)
  }));
  const replacements = new Map(chords.map((name) => [name, name]));
  return measures.map((measure) =>
    measure.map((name) => {
      const known = replacements.get(name);
      if (known) return known;
      const { root, quality } = chordParts(name);
      const notes = tones(name);
      const score = (candidate: (typeof candidates)[number]) => {
        const distance = Math.abs(
          scaleRoots.indexOf(root) - scaleRoots.indexOf(candidate.root)
        );
        return (
          (candidate.root === root ? 24 : 0) +
          (candidate.quality === quality ? 6 : 0) +
          (candidate.notes.length === notes.length ? 8 : 0) +
          candidate.notes.filter((note) => notes.includes(note)).length * 2 -
          Math.min(distance, 12 - distance) * 4
        );
      };
      const best = candidates.reduce((previous, candidate) =>
        score(candidate) > score(previous) ? candidate : previous
      );
      replacements.set(name, best.name);
      return best.name;
    })
  );
}

/** Every card occupies one measure, independently of its number of chords. */
export function measurePosition(
  measures: readonly (readonly unknown[])[],
  start: number,
  beat: number,
  beats: number
) {
  "worklet";
  const index = (start + Math.floor(beat / beats)) % measures.length;
  const part = Math.min(
    measures[index].length - 1,
    Math.floor(((beat % beats) / beats) * measures[index].length)
  );
  return { index, part };
}
