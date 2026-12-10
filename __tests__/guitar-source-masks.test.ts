import {
  guitarSourceMap,
  prepareGuitarSources
} from "../src/components/stereo-guitar-parts";
import { refineGuitarHarmony } from "../src/components/chord-theory";
const packet = (pitches: number[], count = 5) => {
  const noteEvents = Array.from({ length: count }, (_, i) =>
    pitches.map((midi, j) => ({
      start: i * 0.5 + j * 0.004,
      end: i * 0.5 + 0.36,
      midi,
      noteEvidence: 0.8,
      onsetEvidence: 0.84
    }))
  ).flat();
  return {
    noteEvents,
    noteEventsVersion: 1,
    sourceEvidence: { version: 1, masks: noteEvents.map(() => [85, 58, 9, 1]) }
  };
};
const draft = (chord: string) => [
  { start: 0, end: 2.5, chord, confidence: 0.56 }
];
test("misaligned source masks cannot erase a note or change a chord", () => {
  const packet1 = packet([40, 47, 52]);
  packet1.sourceEvidence.masks.pop();
  expect(prepareGuitarSources(packet1, 2.5)).toBe(packet1);
  expect(refineGuitarHarmony(packet1, draft("Em"), 2.5)).toEqual(draft("Em"));
});
test("power chords require repeated independent support, preserving weak color tones", () => {
  const strength = packet([40, 47, 52]);
  expect(refineGuitarHarmony(strength, draft("Em"), 2.5)[0].chord).toBe("E5");
  expect(refineGuitarHarmony(strength, draft("Em7"), 2.5)[0].chord).toBe("Em7");
  const color = packet([40, 47, 52, 55, 62]);
  expect(refineGuitarHarmony(color, draft("Em"), 2.5)[0].chord).toBe("Em7");
  expect(refineGuitarHarmony(color, draft("Em9"), 2.5)[0].chord).toBe("Em9");
});
test("repeated voicings support an inversion but an alternating bass can refute it", () => {
  const inversion = packet([43, 48, 52]);
  expect(refineGuitarHarmony(inversion, draft("C"), 2.5)[0].chord).toBe("C/G");
  inversion.noteEvents[0].midi = 36;
  expect(refineGuitarHarmony(inversion, draft("C"), 2.5)[0].chord).toBe("C");
  expect(
    guitarSourceMap(inversion, 2.5)?.roles.get(inversion.noteEvents[0])
  ).toBe("bass");
});
