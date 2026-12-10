import { recordedGuitarScore } from "../src/components/recorded-guitar-tablature";
import { normalizeTablature, TAB_TUNING } from "../src/components/tablature";

const shapes = [
  [0, 0, 2, 2, 0, 0],
  [0, 2, 2, 0, 3, 0],
  [3, 2, 0, 0, 3, 3],
  [null, 0, 2, 2, 0, 0],
  [null, 3, 2, 0, 1, 0],
  [0, 2, 2, 1, 0, 0]
];

function part(open: readonly number[], picking: boolean, grips = shapes) {
  const noteEvents = Array.from({ length: 12 }, (_, i) =>
    grips[i % grips.length].flatMap((fret, string) =>
      fret === null
        ? []
        : [
            {
              midi: open[string] + fret,
              start: i + string * (picking ? 0.125 : 0.004),
              end: i + 0.91,
              noteEvidence: 0.86,
              onsetEvidence: 0.93
            }
          ]
    )
  ).flat();
  return { duration: 12, noteEventsVersion: 1, noteEvents };
}
const clock = {
  tempo: 120,
  rhythmGrid: {
    bars: Array.from({ length: 6 }, (_, i) => ({
      numerator: 4,
      denominator: 4,
      beats: [0, 0.5, 1, 1.5, 2].map((t) => t + i * 2)
    }))
  }
};
const packet = (input: ReturnType<typeof part>) => ({
  ...input,
  ...clock,
  separation: {
    version: 1,
    route: 3,
    events: input.noteEvents.map(() => [4, 1, 3, 85, 4, 3, 0])
  },
  sourceEvidence: {
    version: 1,
    masks: input.noteEvents.map(() => [90, 65, 1, 1])
  }
});

test.each([
  [0, 0],
  [-1, 0],
  [-2, 0],
  [-3, 0],
  [-4, 0],
  [0, 2],
  [-1, 2],
  [-2, 2],
  [-3, 2],
  [2, 0],
  [5, 0],
  [9, 0]
])(
  "infers full transposition %i and extra sixth-string drop %i from independent grips",
  (shift, drop) => {
    const open = TAB_TUNING.map((n, i) => n + shift - (i === 0 ? drop : 0));
    for (const picking of [true, false]) {
      const raw = packet(part(open, picking));
      const before = JSON.stringify(raw);
      const tab = recordedGuitarScore(raw, 12, [])!;
      const saved = normalizeTablature(JSON.parse(JSON.stringify(tab)))!;
      expect(saved.tuning ?? TAB_TUNING).toEqual(open);
      expect(saved.capo ?? 0).toBe(Math.max(0, shift));
      expect(
        saved.notes.filter((n) => n.attackSeconds !== undefined)
      ).toHaveLength(raw.noteEvents.length);
      expect(JSON.stringify(raw)).toEqual(before);
    }
  }
);

test("each isolated guitar uses its own tuning on the shared grid", () => {
  const lower = TAB_TUNING.map((m) => m - 2);
  const higher = TAB_TUNING.map((m) => m + 3);
  const score = recordedGuitarScore(
    {
      ...clock,
      guitarParts: [part(lower, true), part(higher, false)]
    },
    12,
    []
  )!;
  expect(score.tuning).toEqual(lower);
  expect(score.capo).toBeUndefined();
  expect(score.tracks?.[0].tuning).toEqual(higher);
  expect(score.tracks?.[0].capo).toBe(3);
});

test("a measured solo can move up the neck and retain the same shape after retuning", () => {
  const pitches = [58, 60, 62, 64, 65, 67, 65, 64, 62, 60, 58, 57];
  const render = (shift: number) => {
    const input = {
      ...clock,
      noteEventsVersion: 1,
      noteEvents: pitches.map((midi, i) => ({
        midi: midi + shift,
        start: i * 0.25,
        end: i * 0.25 + 0.22,
        noteEvidence: 0.9,
        onsetEvidence: 0.97
      })),
      tuning: TAB_TUNING.map((n) => n + Math.min(0, shift)),
      capo: Math.max(0, shift)
    };
    const score = recordedGuitarScore(input, 12, [])!;
    expect(score.notes.map((n) => score.tuning![n.string] + n.fret)).toEqual(
      pitches.map((p) => p + shift)
    );
    return score.notes.map(({ string, fret }) => ({ string, fret }));
  };
  const solo = render(0);
  expect(solo.some(({ fret }) => fret >= 5)).toBe(true);
  expect(render(-2)).toEqual(solo);
  expect(render(3)).toEqual(solo);
});

test.each([false, true])(
  "a sustained sweep reserves later strings before the initial open-string choice (reversed %s)",
  (reversed) => {
    const pitches = [45, 50, 55, 59, 64, 69];
    if (reversed) pitches.reverse();
    const noteEvents = pitches.map((midi, i) => ({
      midi,
      start: i / 8,
      end: 0.96,
      noteEvidence: 0.88,
      onsetEvidence: 0.81
    }));
    const tab = recordedGuitarScore(
      { ...clock, noteEventsVersion: 1, noteEvents },
      12,
      []
    )!;
    expect(tab.notes.map((n) => n.string)).toEqual(
      reversed ? [5, 4, 3, 2, 1, 0] : [0, 1, 2, 3, 4, 5]
    );
    expect(tab.notes.map((n) => TAB_TUNING[n.string] + n.fret)).toEqual(
      pitches
    );
  }
);

test("a single grip, a narrow phrase and a contradictory low note do not imply a capo", () => {
  const shifted = TAB_TUNING.map((m) => m + 3);
  for (const grips of [
    [shapes[0]],
    shapes.map((grip) => [null, null, ...grip.slice(2)])
  ]) {
    expect(
      recordedGuitarScore(packet(part(shifted, false, grips)), 12, [])!.tuning
    ).toBeUndefined();
  }
  const input = part(shifted, false);
  input.noteEvents.push({
    ...input.noteEvents[0],
    start: 11.91,
    end: 12,
    midi: 40
  });
  const score = recordedGuitarScore(packet(input), 12, [])!;
  expect(score.tuning).toBeUndefined();
  expect(score.notes.at(-1)).toMatchObject({ string: 0, fret: 0 });
});

test("different five-string barres cannot establish a capo from one full grip", () => {
  const shifted = TAB_TUNING.map((m) => m + 2);
  const raw = packet(
    part(shifted, false, [
      [0, 2, 2, 0, 0, 0],
      [null, 0, 2, 2, 1, 0],
      [null, 3, 2, 0, 1, 0],
      [3, 2, 0, 0, null, 3]
    ])
  );
  const tab = recordedGuitarScore(raw, 12, [])!;
  expect(tab.capo).toBeUndefined();
  expect(tab.tuning).toBeUndefined();
});

test("a bass doubling under varied grips cannot alone justify retuning the sixth string", () => {
  const open = [38, ...TAB_TUNING.slice(1)];
  const raw = packet(part(open, false));
  raw.noteEvents.forEach(({ midi }, i) => {
    if (midi < TAB_TUNING[0]) {
      // Plausible guitar energy without a distinct pluck on the low note.
      raw.separation.events[i] = [8, 5, 28, 36, 16, 7, 0];
      raw.sourceEvidence.masks[i] = [85, 22, 1, 1];
    }
  });
  const score = recordedGuitarScore(raw, 12, [])!;
  expect(score.tuning).toBeUndefined();
  expect(score.notes).toHaveLength(
    raw.noteEvents.filter(({ midi }) => midi >= TAB_TUNING[0]).length
  );
  const picked = recordedGuitarScore(packet(part(open, true)), 12, [])!;
  expect(picked.tuning).toEqual(open);
  expect(picked.notes).toHaveLength(raw.noteEvents.length);
});

test("guitar source confidence and explicit settings take priority over an easier fingering", () => {
  const lower = part(
    TAB_TUNING.map((m) => m - 3),
    false
  );
  const raw = packet(lower);
  raw.noteEvents.forEach(({ midi }, i) => {
    if (midi < 40) raw.separation.events[i] = [0, 0, 92, 6, 0, 2, 0];
  });
  expect(recordedGuitarScore(raw, 12, [])!.tuning).toBeUndefined();
  const up = packet(
    part(
      TAB_TUNING.map((m) => m + 4),
      false
    )
  );
  expect(recordedGuitarScore({ ...up, capo: 0 }, 12, [])!.capo).toBeUndefined();
  expect(
    recordedGuitarScore({ ...up, tuning: TAB_TUNING }, 12, [])!.tuning
  ).toEqual(TAB_TUNING);
  expect(
    recordedGuitarScore({ ...up, sourceEvidence: undefined }, 12, [])!.tuning
  ).toBeUndefined();
});
