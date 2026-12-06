import { recordedChordFrets } from "./acoustic-player";

export type StrokeDirection = "down" | "up";
export type StrokeMotion = {
  pointer: number;
  started: number;
  direction: StrokeDirection;
  millisecondsPerString: number;
};
type Recording = Record<StrokeDirection, string>;

const recordings: Record<string, () => Recording> = {
  A: () => require("../../assets/guitar-live-strokes/A.json"),
  Am: () => require("../../assets/guitar-live-strokes/Am.json"),
  "A#": () => require("../../assets/guitar-live-strokes/Asharp.json"),
  "A#m": () => require("../../assets/guitar-live-strokes/Asharpm.json"),
  B: () => require("../../assets/guitar-live-strokes/B.json"),
  Bm: () => require("../../assets/guitar-live-strokes/Bm.json"),
  C: () => require("../../assets/guitar-live-strokes/C.json"),
  Cm: () => require("../../assets/guitar-live-strokes/Cm.json"),
  "C#": () => require("../../assets/guitar-live-strokes/Csharp.json"),
  "C#m": () => require("../../assets/guitar-live-strokes/Csharpm.json"),
  D: () => require("../../assets/guitar-live-strokes/D.json"),
  Dm: () => require("../../assets/guitar-live-strokes/Dm.json"),
  "D#": () => require("../../assets/guitar-live-strokes/Dsharp.json"),
  "D#m": () => require("../../assets/guitar-live-strokes/Dsharpm.json"),
  E: () => require("../../assets/guitar-live-strokes/E.json"),
  Em: () => require("../../assets/guitar-live-strokes/Em.json"),
  F: () => require("../../assets/guitar-live-strokes/F.json"),
  Fm: () => require("../../assets/guitar-live-strokes/Fm.json"),
  "F#": () => require("../../assets/guitar-live-strokes/Fsharp.json"),
  "F#m": () => require("../../assets/guitar-live-strokes/Fsharpm.json"),
  G: () => require("../../assets/guitar-live-strokes/G.json"),
  Gm: () => require("../../assets/guitar-live-strokes/Gm.json"),
  "G#": () => require("../../assets/guitar-live-strokes/Gsharp.json"),
  "G#m": () => require("../../assets/guitar-live-strokes/Gsharpm.json")
};

export function liveStrokeChord(
  chord: string,
  frets: readonly (number | null)[]
) {
  const recorded = recordedChordFrets[chord];
  return recorded &&
    recorded.length === frets.length &&
    recorded.every((fret, index) => fret === frets[index])
    ? chord
    : undefined;
}

export function readLiveStrokes(chord: string) {
  return recordings[chord]?.();
}

export function matchesStrokePrefix(
  attacks: readonly { index: number }[],
  expected: readonly number[]
) {
  return (
    attacks.length <= expected.length &&
    attacks.every(({ index }, position) => index === expected[position])
  );
}
