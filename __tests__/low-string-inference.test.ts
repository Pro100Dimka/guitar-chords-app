import {
  recordedGuitarScore,
  recordedGuitarTablature
} from "../src/components/recorded-guitar-tablature";
import { normalizeTablature } from "../src/components/tablature";
import { tablatureMusicXml } from "../src/components/tablature-score";

const sequence = (bottom: number, shifted = 0, bass = 4) => {
  const noteEvents = Array.from({ length: 8 }, (_, i) =>
    [bottom, bottom + 7, bottom + 12].map((midi, j) => ({
      start: i * 0.5 + (j === 0 ? shifted : j * 0.01),
      end: i * 0.5 + 0.41,
      midi,
      noteEvidence: 0.86,
      onsetEvidence: 0.9
    }))
  ).flat();
  return {
    tempo: 120,
    noteEventsVersion: 1,
    noteEvents,
    separation: {
      version: 1,
      route: 3,
      events: noteEvents.map(() => [3, 1, bass, 78, 2, 5, 0])
    },
    sourceEvidence: { version: 1, masks: noteEvents.map(() => [85, 60, 4, 2]) }
  };
};
test("repeated plucked lows in a single guitar voicing permit a dropped sixth string", () => {
  const tab = recordedGuitarTablature(sequence(38), 4)!;
  expect(tab.tuning).toEqual([38, 45, 50, 55, 59, 64]);
  expect(tab.notes.filter((n) => n.string === 0 && n.fret === 0)).toHaveLength(
    8
  );
});
test("a bass line, an explicit tuning and ambiguous capo placement take precedence", () => {
  for (const raw of [
    sequence(38, 0.13),
    sequence(38, 0, 88),
    sequence(40),
    { ...sequence(38), separation: undefined }
  ])
    expect(recordedGuitarTablature(raw, 4)!.tuning).toBeUndefined();
  const explicit = [37, 45, 50, 55, 59, 64];
  expect(
    recordedGuitarTablature({ ...sequence(38), tuning: explicit }, 4)!.tuning
  ).toEqual(explicit);
});

function throughImport(stereo: boolean) {
  const raw = sequence(38);
  const view = {
    duration: 12,
    noteEventsVersion: 1,
    noteEvents: raw.noteEvents.map((n) => ({ ...n }))
  };
  return {
    ...raw,
    duration: 12,
    rhythmGrid: {
      bars: Array.from({ length: 6 }, (_, i) => ({
        numerator: 4,
        denominator: 4,
        beats: [0, 0.5, 1, 1.5, 2].map((t) => 2 * i + t)
      }))
    },
    ...(stereo
      ? { stereoNoteEvidence: view, filteredStereoNoteEvidence: view }
      : {})
  };
}

test.each([false, true])(
  "a distant bass, voice or keyboard cannot erase a dropped-string intro (stereo %s)",
  (stereo) => {
    const original = recordedGuitarScore(throughImport(stereo), 12, [])!;
    expect(original.notes).toHaveLength(24);
    for (const [pitch, stem, mask] of [
      [28, [0, 0, 90, 5, 0, 5, 0], [85, 60, 4, 2]],
      [38, [0, 0, 90, 5, 0, 5, 0], [85, 60, 4, 2]],
      [65, [95, 0, 0, 5, 0, 0, 0], [70, 0, 50, 1]],
      [62, [1, 0, 0, 3, 94, 2, 0], [70, 2, 1, 0]]
    ] as [number, number[], number[]][]) {
      const raw = throughImport(stereo);
      raw.noteEvents.push({
        start: 10,
        end: 10.7,
        midi: pitch,
        noteEvidence: 0.95,
        onsetEvidence: 0.96
      });
      raw.separation.events.push(stem);
      raw.sourceEvidence.masks.push(mask);
      const before = JSON.stringify(raw);
      const score = recordedGuitarScore(raw, 12, [])!;
      expect(score.tuning).toEqual([38, 45, 50, 55, 59, 64]);
      expect(score.notes).toEqual(original.notes);
      expect(score.tracks).toBeUndefined();
      expect(JSON.stringify(raw)).toBe(before);
    }
  }
);
test("inferred tuning cannot override a caller's capo or tuning on import", () => {
  const raw = throughImport(true);
  expect(recordedGuitarScore({ ...raw, capo: 2 }, 12, [])?.tuning).toEqual([
    42, 47, 52, 57, 61, 66
  ]);
  const tuning = [37, 45, 50, 55, 59, 64];
  expect(recordedGuitarScore({ ...raw, tuning }, 12, [])?.tuning).toEqual(
    tuning
  );
});

test("a saved capo changes the sounding note once and leaves the physical string tuning intact", () => {
  const tab = recordedGuitarScore(
    { ...throughImport(false), tuning: [36, 43, 48, 53, 57, 62], capo: 2 },
    12,
    []
  )!;
  const restored = normalizeTablature(JSON.parse(JSON.stringify(tab)))!;
  expect(restored.capo).toBe(2);
  expect(restored.tuning).toEqual([38, 45, 50, 55, 59, 64]);
  expect(restored.notes[0]).toMatchObject({ string: 0, fret: 0 });
  const xml = tablatureMusicXml(restored, "Test", true);
  expect(xml).toContain('<staff-tuning line="1"><tuning-step>C</tuning-step>');
  expect(xml).toContain("<capo>2</capo></staff-details>");
  expect(xml).toContain("<pitch><step>D</step><octave>2</octave></pitch>");
  expect(normalizeTablature({ ...tab, capo: 1.5 })).toBeUndefined();
});
