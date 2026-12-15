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

test("a later panned melody needs independent overlapping guitar attacks", () => {
  const raw = packet([40, 47, 52], 10);
  const lead = packet([69], 8).noteEvents.map((n) => ({
    ...n,
    start: n.start + 1.17,
    end: n.end + 1.1
  }));
  const all = [...raw.noteEvents, ...lead];
  const mix = {
    ...raw,
    noteEvents: all,
    rhythmGrid: {},
    sourceEvidence: { version: 1, masks: all.map(() => [70, 56, 10, 2]) },
    separation: {
      route: 3,
      version: 1,
      events: all.map((n) => [5, 0, 0, 74, 3, 18, n.midi === 69 ? 55 : -43])
    }
  };
  const parts = prepareGuitarSources(mix, 5).guitarParts as {
    noteEvents: typeof all;
  }[];
  expect(parts.map((p) => p.noteEvents.length)).toEqual([30, 8]);
  expect(parts[1].noteEvents[0].start).toBe(1.17);
  expect(new Set(parts.flatMap((p) => p.noteEvents)).size).toBe(all.length);
  for (const m of mix.separation.events) m[6] = 0;
  expect(prepareGuitarSources(mix, 5).guitarParts).toBeUndefined();
  mix.separation.events.pop();
  expect(prepareGuitarSources(mix, 5).guitarParts).toBeUndefined();
});

test("vocal and keyboard filtering never depends on a distant bass entrance", () => {
  const intro = packet([57, 65, 69], 4);
  const reference = intro.noteEvents.filter((n) => n.midi === 65);
  for (const count of [0, 4, 5, 6, 14]) {
    const bass = packet([36], count).noteEvents.map((n) => ({
      ...n,
      start: n.start + 15,
      end: n.end + 15
    }));
    const noteEvents = [...intro.noteEvents, ...bass].map((n) => ({
      ...n,
      end: n.start + 0.7
    }));
    const raw = {
      noteEvents,
      noteEventsVersion: 1,
      sourceEvidence: {
        version: 1,
        masks: noteEvents.map((n) => [
          75,
          n.midi === 65 ? 50 : 10,
          n.midi === 57 ? 64 : 0,
          0
        ])
      },
      separation: {
        version: 1,
        route: 3,
        events: noteEvents.map((n) =>
          n.midi === 57
            ? [76, 2, 1, 15, 4, 2, 0]
            : n.midi === 69
              ? [1, 1, 1, 5, 90, 2, 0]
              : [0, 0, 0, 95, 2, 3, 0]
        )
      }
    };
    const clean = prepareGuitarSources(raw, 24).noteEvents as typeof noteEvents;
    expect(clean.filter((n) => n.start < 10).map((n) => n.start)).toEqual(
      reference.map((n) => n.start)
    );
  }
});

test("a strongly plucked bend and a distant weak note are not a singer's continuation", () => {
  const raw = packet([62], 3);
  raw.noteEvents[2].start += 4;
  raw.noteEvents[2].end += 4;
  const input = {
    ...raw,
    sourceEvidence: {
      version: 1,
      masks: [
        [80, 16, 40, 0],
        [75, 71, 42, 0],
        [75, 18, 0, 0]
      ]
    },
    separation: {
      version: 1,
      route: 3,
      events: raw.noteEvents.map(() => [68, 1, 0, 19, 0, 12, 0])
    }
  };
  expect(prepareGuitarSources(input, 6).noteEvents).toEqual(
    raw.noteEvents.slice(1)
  );
});

test("recurring keyboard evidence can outweigh a sharp attack, isolated plucks survive", () => {
  const raw = packet([75], 3);
  raw.noteEvents[2].start += 4;
  raw.noteEvents[2].end += 4;
  const input = {
    ...raw,
    sourceEvidence: {
      version: 1,
      masks: raw.noteEvents.map(() => [81, 74, 7, 0])
    },
    separation: {
      version: 1,
      route: 3,
      events: raw.noteEvents.map(() => [1, 0, 0, 17, 79, 3, 0])
    }
  };
  expect(prepareGuitarSources(input, 6).noteEvents).toEqual(
    raw.noteEvents.slice(2)
  );
});

test("an isolated ambiguous bend cannot erase nearby real plucks", () => {
  const raw = packet([51], 3);
  const input = {
    ...raw,
    sourceEvidence: {
      version: 1,
      masks: [
        [80, 15, 3, 0],
        [75, 23, 32, 0],
        [75, 30, 0, 0]
      ]
    },
    separation: {
      version: 1,
      route: 3,
      events: raw.noteEvents.map(() => [57, 1, 0, 24, 0, 18, 0])
    }
  };
  expect(prepareGuitarSources(input, 2).noteEvents).toEqual(raw.noteEvents);
});

test("a fresh short pluck survives a same-pitch masked vocal tail", () => {
  const raw = packet([65], 3);
  raw.noteEvents[0].end = 0.49;
  raw.noteEvents[1].end = 0.63;
  raw.noteEvents[2].start = 0.64;
  raw.noteEvents[2].end = 0.71;
  const input = {
    ...raw,
    sourceEvidence: {
      version: 1,
      masks: [
        [72, 12, 47, 0],
        [70, 1, 0, 0],
        [80, 63, 0, 0]
      ]
    },
    separation: {
      version: 1,
      route: 3,
      events: [
        [84, 0, 0, 4, 0, 12, 0],
        [25, 0, 0, 43, 0, 32, 0],
        [1, 1, 0, 85, 1, 12, 0]
      ]
    }
  };
  expect(prepareGuitarSources(input, 2).noteEvents).toEqual(
    raw.noteEvents.slice(2)
  );
});

test("independent picked voices can cross without chords, a delayed copy cannot", () => {
  const mixed = (kind: "duet" | "delay" | "octave" | "center" | "voice") => {
    const left = packet([48], 12).noteEvents.map((n, i) => ({
      ...n,
      midi: n.midi + (i % 4),
      start: n.start + 0.18
    }));
    const right = left.map((n, i) => {
      const shift = kind === "delay" || i % 2 === 0 ? 0.1 : -0.1;
      return {
        ...n,
        start: n.start + shift,
        end: n.end + shift,
        midi:
          kind === "octave"
            ? n.midi + 12
            : kind === "delay"
              ? n.midi
              : 67 - (i % 5)
      };
    });
    const noteEvents = [...left, ...right];
    return {
      noteEvents,
      noteEventsVersion: 1,
      rhythmGrid: {},
      sourceEvidence: {
        version: 1,
        masks: noteEvents.map(() => [70, 56, 5, 0])
      },
      separation: {
        version: 1,
        route: 3,
        events: noteEvents.map((n, i) =>
          i >= left.length && kind === "voice"
            ? [76, 0, 2, 12, 5, 5, 42]
            : [
                3,
                1,
                0,
                85,
                7,
                4,
                kind === "center" ? 0 : i >= left.length ? 42 : -58
              ]
        )
      }
    };
  };
  const duet = mixed("duet");
  const parts = prepareGuitarSources(duet, 6).guitarParts as {
    noteEvents: typeof duet.noteEvents;
  }[];
  expect(parts.map((p) => p.noteEvents.length)).toEqual([12, 12]);
  expect(new Set(parts.flatMap((p) => p.noteEvents))).toEqual(
    new Set(duet.noteEvents)
  );
  for (const kind of ["delay", "octave", "center", "voice"] as const)
    expect(prepareGuitarSources(mixed(kind), 6).guitarParts).toBeUndefined();
});
