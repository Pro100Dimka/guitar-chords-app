import { recordedGuitarScore } from "../src/components/recorded-guitar-tablature";
import { TAB_TUNING, type TabNote } from "../src/components/tablature";
import {
  prepareGuitarSources,
  stereoGuitarParts
} from "../src/components/stereo-guitar-parts";

const note = (start: number, midi: number, length = 0.46) => ({
  start,
  midi,
  end: start + length,
  noteEvidence: 0.82,
  onsetEvidence: 0.84
});
type Note = ReturnType<typeof note>;
const attacks = (pitches: number[], offset: number, count = 10) =>
  Array.from({ length: count }, (_, i) =>
    pitches.map((p, j) => note(i * 0.5 + offset + j * 0.009, p + (i % 2)))
  ).flat();
const packet = (noteEvents: Note[]) => ({
  noteEvents,
  noteEventsVersion: 1,
  noteEventsTruncated: false
});
const primary = attacks([40, 47, 52], 0);
const spatial = attacks([55, 59, 62], 0.23);
const stereo = (main = primary, side = spatial) => ({
  ...packet([...side, ...main]),
  stereoNoteEvidence: packet(side),
  filteredStereoNoteEvidence: packet(
    side.map(({ start, midi }) => note(start + 0.018, midi))
  )
});

test("partitions mix events once, retaining ambiguous events, timing and dynamics", () => {
  const extra = [note(0.03, 32), note(0.17, 70), note(5.3, 45)];
  const input = stereo([...primary, ...extra]);
  input.stereoNoteEvidence = packet([...spatial, extra[1], note(5.1, 88)]);
  const before = JSON.stringify(input);
  const result = stereoGuitarParts(input, 6);
  expect(result).toHaveLength(2);
  const [first, second] = result!.map((part) => part.noteEvents as Note[]);
  expect(first).toEqual(expect.arrayContaining([...primary, ...extra]));
  expect(second).toEqual(spatial);
  expect(new Set([...first, ...second]).size).toBe(input.noteEvents.length);
  expect(first.length + second.length).toBe(input.noteEvents.length);
  expect(JSON.stringify(input)).toBe(before);
});

test("an independent panned channel can identify one of two off-center parts", () => {
  const raw = {
    ...packet([...primary, ...spatial]),
    stereoNoteEvidence: packet([...primary, ...spatial]),
    pannedChannelNoteEvidence: packet(spatial)
  };
  expect(stereoGuitarParts(raw, 6)?.map((p) => p.noteEvents)).toEqual([
    primary,
    spatial
  ]);
  // Filtering the same side signal does not provide pan direction.
  expect(
    stereoGuitarParts(
      {
        ...raw,
        pannedChannelNoteEvidence: undefined,
        filteredStereoNoteEvidence: packet(spatial)
      },
      6
    )
  ).toBeUndefined();
});

test("a confirmed pitch-rise pluck is assigned to its lateral guitar rather than the centre", () => {
  const weak = {
    ...spatial[0],
    onsetEvidence: 0.42,
    onsetRiseEvidence: 0.44
  };
  const side = [weak, ...spatial.slice(1)];
  const split = stereoGuitarParts(
    {
      ...packet([...primary, ...side]),
      stereoNoteEvidence: packet(side),
      pannedChannelNoteEvidence: packet(side)
    },
    6
  );
  expect(split).toHaveLength(2);
  expect(split![1].noteEvents).toContain(weak);

  const unsupported = { ...weak, onsetRiseEvidence: undefined };
  const withoutEvidence = [unsupported, ...spatial.slice(1)];
  const legacy = stereoGuitarParts(
    {
      ...packet([...primary, ...withoutEvidence]),
      stereoNoteEvidence: packet(withoutEvidence),
      pannedChannelNoteEvidence: packet(withoutEvidence)
    },
    6
  );
  expect(legacy).toHaveLength(2);
  expect(legacy![0].noteEvents).toContain(unsupported);
  expect(legacy![1].noteEvents).not.toContain(unsupported);
});

test("rejects vocals, octave doubles, one instrument and nonoverlapping sections", () => {
  for (const input of [
    stereo(attacks([65], 0)),
    stereo(attacks([52, 64], 0)),
    stereo(primary, attacks([53, 65], 0.18)),
    stereo([], spatial),
    stereo(primary, attacks([53, 57, 60], 0)),
    stereo(primary, attacks([53, 57, 60], 6)),
    stereo(primary, attacks([53, 57, 60], 0.1, 2))
  ])
    expect(stereoGuitarParts(input, 12)).toBeUndefined();
});

test("bad optional views, duplicate source events and inconsistent timebases cannot force a split", () => {
  const raw = stereo();
  const side = raw.stereoNoteEvidence;
  for (const stereoNoteEvidence of [
    undefined,
    null,
    { ...side, duration: 8 },
    { ...side, noteEventsVersion: 2 },
    { ...side, noteEventsTruncated: true },
    packet([...spatial, note(NaN, 44)]),
    packet([...spatial, note(5.9, 42)]),
    packet([...spatial, { ...note(5.3, 60), onsetEvidence: 1.3 }])
  ])
    expect(
      stereoGuitarParts({ ...raw, stereoNoteEvidence }, 6)
    ).toBeUndefined();
  expect(
    stereoGuitarParts(
      { ...raw, noteEvents: [...raw.noteEvents, primary[0]] },
      6
    )
  ).toBeUndefined();
  expect(
    stereoGuitarParts({ ...raw, filteredStereoNoteEvidence: undefined }, 6)
  ).toBeUndefined();
  expect(stereoGuitarParts(raw, NaN)).toBeUndefined();
});

test("uses an available lower open string and respects the capo", () => {
  const dropD = stereo(primary, attacks([38, 45], 0.2));
  // Avoid a shared pitch between the two streams in this control.
  const tuning = [38, 45, 50, 55, 59, 64];
  expect(stereoGuitarParts(dropD, 6)).toBeUndefined();
  expect(stereoGuitarParts({ ...dropD, tuning }, 6)).toHaveLength(2);
  expect(stereoGuitarParts({ ...dropD, tuning, capo: 2 }, 6)).toBeUndefined();
});

test("stereo import keeps separate pitch ranges on the full-mix 3/4 clock", () => {
  const bars = Array.from({ length: 4 }, (_, i) => ({
    numerator: 3,
    denominator: 4,
    beats: [0, 0.5, 1, 1.5].map((beat) => i * 1.5 + beat)
  }));
  const raw = { ...stereo(), duration: 6, tempo: 120, rhythmGrid: { bars } };
  const score = recordedGuitarScore(raw, 6, []);
  expect(score?.tracks).toHaveLength(1);
  const other = score!.tracks![0];
  expect(score!.grid).toHaveLength(4);
  expect(other.grid).toEqual(score!.grid);
  expect(other.beatsPerBar).toBe(3);
  const midi = (n: TabNote) => TAB_TUNING[n.string] + n.fret;
  expect(score!.notes.map(midi)).toEqual(expect.arrayContaining([40, 47, 52]));
  expect(other.notes.map(midi)).toEqual(expect.arrayContaining([55, 59, 62]));
  expect(score!.notes.every((n) => midi(n) < 55)).toBe(true);
  expect(other.notes.every((n) => midi(n) >= 55)).toBe(true);
  expect(score!.notes[0].tick).toBe(0);
  expect(other.notes[0].tick).toBeGreaterThan(0);
});

function ensemble(channels: number[], echo = false, sequential = false) {
  const parts = channels
    .flatMap((pan, j) =>
      Array.from({ length: 18 }, (_, i) => {
        const start = i * 0.8 + j * 0.14 + (sequential ? j * 18 : 0);
        return {
          event: note(start, 41 + (i % 5) + (echo ? 0 : j * 7), 0.78),
          pan
        };
      })
    )
    .sort((a, b) => a.event.start - b.event.start);
  const raw = {
    ...packet(parts.map((x) => x.event)),
    rhythmGrid: {},
    sourceEvidence: { version: 1, masks: parts.map(() => [80, 50, 0, 0]) },
    separation: {
      version: 1,
      route: 3,
      events: parts.map((x) => [4, 2, 2, 85, 3, 4, x.pan])
    }
  };
  return { raw, parts };
}

test.each(
  [
    [0, 78],
    [-88, 0],
    [-88, 78],
    [-88, 0, 78],
    [-90, -34, 25, 84],
    [-90, -45, 0, 45, 90]
  ].map((channels) => ({ channels }))
)("partitions each attack once across $channels", ({ channels }) => {
  const { raw } = ensemble(channels);
  const parts = prepareGuitarSources(raw, 60).guitarParts as {
    noteEvents: Note[];
  }[];
  expect(parts).toHaveLength(channels.length);
  expect(new Set(parts.flatMap((p) => p.noteEvents))).toEqual(
    new Set(raw.noteEvents)
  );
  expect(parts.every((x) => x.noteEvents.length === 18)).toBe(true);
});
test("delays and sequential pan automation do not make an ensemble", () => {
  for (const { raw } of [
    ensemble([0, 78], true),
    ensemble([0, 78], false, true),
    ensemble([-90, 0, 90], true),
    ensemble([-90, 0, 90], false, true),
    ensemble([-90, -45, 0, 45, 90], true),
    ensemble([-90, -45, 0, 45, 90], false, true)
  ])
    expect(prepareGuitarSources(raw, 60).guitarParts).toBeUndefined();
});

test("sustained pan lobes without independent plucks do not establish two guitars", () => {
  const { raw } = ensemble([0, 78]);
  raw.sourceEvidence.masks = raw.sourceEvidence.masks.map(() => [80, 3, 0, 0]);
  expect(prepareGuitarSources(raw, 60).guitarParts).toBeUndefined();
});

test("correlated side decay fragments do not create a new attack over a held primary tone", () => {
  const background = Array.from({ length: 24 }, (_, i) =>
    note(i * 0.25, 48 + (i % 5), 0.18)
  );
  const before = note(0.8, 65, 0.4);
  const tail = {
    ...note(1.2, 65, 0.4),
    noteEvidence: 0.55,
    onsetEvidence: 0.6
  };
  const held = { ...note(0.94, 65, 0.66), onsetEvidence: 0.55 };
  const sorted = (row: Note[]) => [...row].sort((a, b) => a.start - b.start);
  const input = (
    kind: "split" | "primaryPluck" | "earlyPrimary" | "heldCheck" | "strongSide"
  ) => {
    const main = sorted([
      ...background.filter((_, i) => i % 4 !== 1),
      held,
      ...(kind === "primaryPluck" ? [note(1.2, 65, 0.4)] : []),
      ...(kind === "earlyPrimary" ? [note(1.11, 65, 0.49)] : [])
    ]);
    return {
      ...packet(main),
      tempo: 120,
      rhythmGrid: {},
      sourceEvidence: {
        version: 1,
        masks: main.map((n) => [80, n === held ? 0 : 50, 0, 0])
      },
      separation: {
        version: 1,
        route: 3,
        events: main.map(() => [4, 2, 2, 85, 3, 4, 70])
      },
      stereoNoteEvidence: packet(
        sorted([
          ...background,
          before,
          kind === "strongSide" ? { ...tail, onsetEvidence: 0.9 } : tail
        ])
      ),
      filteredStereoNoteEvidence: packet(
        sorted([
          ...background,
          ...(kind === "heldCheck"
            ? [{ ...before, end: tail.end }]
            : [before, { ...tail, onsetEvidence: 0.55 }])
        ])
      )
    };
  };
  const raw = input("split");
  const snapshot = JSON.stringify(raw);
  let observed: unknown;
  const result = prepareGuitarSources(raw, 6, (map) => {
    observed = map;
  }).noteEvents as Note[];
  expect(result).toContainEqual({ ...before, end: tail.end });
  expect(observed).toMatchObject({
    decayFragments: [
      { before, fragment: tail, merged: { ...before, end: tail.end } }
    ]
  });
  expect(
    result.some((n) => n.midi === tail.midi && n.start === tail.start)
  ).toBe(false);
  expect(JSON.stringify(raw)).toBe(snapshot);
  for (const kind of [
    "primaryPluck",
    "earlyPrimary",
    "heldCheck",
    "strongSide"
  ] as const) {
    const kept = prepareGuitarSources(input(kind), 6).noteEvents as Note[];
    expect(
      kept.some((n) => n.midi === tail.midi && n.start === tail.start)
    ).toBe(true);
  }
});

test("recovers missing lateral plucks once and keeps an independent centre attack", () => {
  const side = Array.from({ length: 24 }, (_, i) =>
    note(i * 0.25, 48 + (i % 5), 0.18)
  );
  const center = note(3.12, 63, 0.38);
  const plucks = [...side.filter((_, i) => i % 4 !== 1), center].sort(
    (a, b) => a.start - b.start
  );
  const raw = {
    ...packet(plucks),
    tempo: 120,
    rhythmGrid: {},
    sourceEvidence: { version: 1, masks: plucks.map(() => [80, 50, 0, 0]) },
    separation: {
      version: 1,
      route: 3,
      events: plucks.map((n) => [4, 2, 2, 85, 3, 4, n === center ? 0 : 70])
    }
  };
  const view = {
    stereoNoteEvidence: packet(side),
    filteredStereoNoteEvidence: packet(
      side.map((n) => note(n.start + 0.012, n.midi, 0.18))
    )
  };
  const result = prepareGuitarSources({ ...raw, ...view }, 6);
  expect(result.noteEvents).toEqual(
    [...side, center].sort((a, b) => a.start - b.start)
  );
  expect(prepareGuitarSources(raw, 6).noteEvents).toEqual(plucks);
  const voice = packet(side.map((n) => note(n.start, n.midi + 20, 0.18)));
  expect(
    prepareGuitarSources(
      { ...raw, stereoNoteEvidence: voice, filteredStereoNoteEvidence: voice },
      6
    ).noteEvents
  ).toEqual(plucks);
});

test("a trusted lateral phrase does not admit an uncorroborated extra onset", () => {
  const side = Array.from({ length: 24 }, (_, i) =>
    note(i * 0.25, 48 + (i % 5), 0.18)
  );
  const main = side.filter((_, i) => i % 4 !== 1);
  const extra = note(1.06, 73, 0.18);
  const raw = {
    ...packet(main),
    tempo: 120,
    rhythmGrid: {},
    sourceEvidence: { version: 1, masks: main.map(() => [80, 50, 0, 0]) },
    separation: {
      version: 1,
      route: 3,
      events: main.map(() => [4, 2, 2, 85, 3, 4, 70])
    },
    stereoNoteEvidence: packet(
      [...side, extra].sort((a, b) => a.start - b.start)
    ),
    filteredStereoNoteEvidence: packet(
      [...side, { ...extra, onsetEvidence: 0 }].sort(
        (a, b) => a.start - b.start
      )
    )
  };
  const result = prepareGuitarSources(raw, 6);
  expect(result.noteEvents).not.toContainEqual(extra);
  expect(result.noteEvents).toEqual(side);
  // Missing the pitch altogether is not negative onset evidence: preserve
  // a quiet guitar pluck that only the unmasked side analyzer can hear.
  expect(
    prepareGuitarSources(
      {
        ...raw,
        filteredStereoNoteEvidence: packet(side)
      },
      6
    ).noteEvents
  ).toContainEqual(extra);
});

test("a restored fundamental rechecks weak harmonic heads without deleting an independent upper voice", () => {
  for (const octave of [12, 24]) {
    for (const [delay, length, strength, expected] of [
      [0.01, 0.3, 0.45, 1],
      [0.06, 0.3, 0.45, 2],
      [0.01, 1.2, 0.45, 2],
      [0.01, 0.3, 0.76, 2]
    ]) {
      const low = {
        ...note(1, 45, 0.8),
        noteEvidence: 0.85,
        onsetEvidence: 0.86
      };
      const high = {
        ...note(1 + delay, 45 + octave, length),
        noteEvidence: strength,
        onsetEvidence: 0.8
      };
      const events = [low, high];
      const raw = {
        ...packet(events),
        sourceEvidence: { version: 1, masks: events.map(() => [85, 65, 0, 0]) },
        separation: {
          version: 1,
          route: 3,
          events: events.map(() => [0, 0, 0, 95, 0, 5, 0])
        }
      };
      expect((prepareGuitarSources(raw, 4).noteEvents as Note[]).length).toBe(
        expected
      );
    }
  }
});

test("a lateral phrase preserves a corroborated quiet centre repluck, not an onset-free tail or dominant voice", () => {
  for (const [pluck, onset, voice, heldInCheck, retained] of [
    [12, 0.85, 40, true, true],
    [0, 0.85, 40, true, false],
    [12, 0.6, 40, true, false],
    [12, 0.85, 80, true, false],
    [12, 0.85, 40, false, false]
  ] as const) {
    const side = Array.from({ length: 24 }, (_, i) =>
      note(i * 0.25, 48 + (i % 5), 0.18)
    );
    const held = {
      ...note(2.5, 63, 1.5),
      noteEvidence: 0.75,
      onsetEvidence: 0.75
    };
    const centre = {
      ...note(3.12, 63, 0.38),
      noteEvidence: 0.85,
      onsetEvidence: onset
    };
    const main = [...side.filter((_, i) => i % 4 !== 1), centre].sort(
      (a, b) => a.start - b.start
    );
    const raw = {
      ...packet(main),
      tempo: 120,
      rhythmGrid: {},
      sourceEvidence: {
        version: 1,
        masks: main.map((n) =>
          n === centre ? [95, pluck, 20, 0] : [80, 50, 0, 0]
        )
      },
      separation: {
        version: 1,
        route: 3,
        events: main.map((n) =>
          n === centre ? [voice, 0, 0, 30, 5, 5, 0] : [4, 2, 2, 85, 3, 4, 70]
        )
      },
      stereoNoteEvidence: packet(
        [...side, held].sort((a, b) => a.start - b.start)
      ),
      filteredStereoNoteEvidence: packet(
        [...side, ...(heldInCheck ? [held] : [])].sort(
          (a, b) => a.start - b.start
        )
      )
    };
    expect(
      (prepareGuitarSources(raw, 6).noteEvents as Note[]).some(
        (n) => n.start === centre.start && n.midi === centre.midi
      )
    ).toBe(retained);
  }
});
