import {
  inferSongAccompaniment,
  inferSongAccompanimentAsync,
  recoverRecurringChordChanges,
  refineChordChangesNearEstimatedWords,
  supplementSongAccompaniment
} from "../src/components/song-accompaniment";
import { allRhythms } from "../src/components/accompaniment-patterns";
import { localChordDraft } from "../src/components/local-song-chords";
import { timedRhythmSlots } from "../src/components/timed-accompaniment";
import { songSections } from "../src/screens/song/chords";
import { normalizeSongPreferences } from "../src/components/preferences";

test("moves a late chord boundary to the low root heard in both stereo views", () => {
  const noteEventsVersion = 1;
  const note = (start: number, midi: number) => ({
    start,
    end: start + 0.12,
    midi,
    noteEvidence: 0.8,
    onsetEvidence: 0.7
  });
  const segments = [
    { start: 0, end: 3, chord: "Em", confidence: 0.5 },
    { start: 3, end: 3.4, chord: "Gsus2", confidence: 0.51 },
    { start: 3.4, end: 4, chord: "A", confidence: 0.8 }
  ];
  const mixed = { noteEventsVersion, noteEvents: [note(0, 40)] };
  const pannedChannelNoteEvidence = {
    noteEventsVersion,
    noteEvents: [note(2.35, 43)]
  };
  const stereoNoteEvidence = {
    noteEventsVersion,
    noteEvents: [note(2.29, 55), note(2.6, 43)]
  };
  expect(
    recoverRecurringChordChanges(
      { ...mixed, pannedChannelNoteEvidence, stereoNoteEvidence },
      segments,
      4
    ).map(({ start, end }) => [start, end])
  ).toEqual([
    [0, 2.29],
    [2.29, 3.4],
    [3.4, 4]
  ]);
  expect(
    recoverRecurringChordChanges(
      { ...mixed, pannedChannelNoteEvidence },
      segments,
      4
    )
  ).toEqual(segments);
});

test("keeps a fixed pulse while allowing chord changes between separate plucks", () => {
  const slots = timedRhythmSlots(
    [
      { start: 0, end: 8, pattern: "B-3-2-1-", meter: 4, division: 2 },
      { start: 8, end: 10, pattern: "DUDUDUDU", meter: 4, division: 2 }
    ],
    [0, 1.1, 2.35, 3.6, 6.1, 8, 8.72],
    1
  ).filter(({ hit }) => hit !== "-");
  expect(slots.slice(0, 8).map(({ chordIndex }) => chordIndex)).toEqual([
    0, 1, 1, 2, 3, 3, 4, 4
  ]);
  expect(
    slots.slice(8).map(({ time, chordIndex }) => [time, chordIndex])
  ).toEqual([
    [8, 5],
    [8.5, 6],
    [9, 6],
    [9.5, 6]
  ]);
});

test("preserves the detected downbeat instead of restarting a syncopated bar at zero", () => {
  const slots = timedRhythmSlots(
    [
      {
        start: 0,
        end: 4.6,
        phase: 0.6,
        pattern: "D---D--U--D-DU--",
        meter: 4,
        division: 4
      }
    ],
    [0, 3.1],
    1
  ).filter(({ hit }) => hit !== "-");
  expect(
    slots.map(({ position, chordIndex }) => [position, chordIndex])
  ).toEqual([
    [0, 0],
    [4, 0],
    [7, 0],
    [10, 1],
    [12, 1],
    [13, 1]
  ]);
  expect(slots[0].time).toBe(0.6);
});

test("uses stereo to recover repeated syncopation supported in the full mix", () => {
  const duration = 32;
  const pattern = allRhythms.find(
    ({ id }) => id === "syncopated-sixteenth"
  )!.pattern;
  const isStroke = (index: number) => pattern[index % pattern.length] !== "-";
  const notes = (stereo: boolean) =>
    Array.from({ length: duration * 8 }, (_, index) =>
      isStroke(index) || (!stereo && index % 2 === 0)
        ? [45, 52, 60].map((midi) => ({
            midi,
            start: index / 8 + 0.02,
            end: index / 8 + 0.1,
            noteEvidence: 0.9,
            onsetEvidence: stereo || index % 2 === 0 ? 0.9 : 0.5
          }))
        : []
    ).flat();
  const mix = {
    tempo: 120,
    noteEventsVersion: 1,
    noteEvents: notes(false),
    segments: [{ start: 0, end: duration, chord: "Am", confidence: 0.9 }]
  };
  const stereoNoteEvidence = { noteEventsVersion: 1, noteEvents: notes(true) };
  const baseline = inferSongAccompaniment(mix, duration);
  expect(baseline?.sections.map(({ preset }) => preset)).toEqual(["eighth"]);
  expect(
    inferSongAccompaniment({ ...mix, stereoNoteEvidence }, duration)?.sections
  ).toEqual([
    expect.objectContaining({
      start: 0,
      end: duration,
      preset: "syncopated-sixteenth"
    })
  ]);
  expect(
    inferSongAccompaniment(
      {
        ...mix,
        stereoNoteEvidence: {
          ...stereoNoteEvidence,
          noteEvents: stereoNoteEvidence.noteEvents.filter(
            ({ start }) => start < 16
          )
        }
      },
      duration
    )
  ).toEqual(baseline);
});

test("a strum can be recovered from repeated partial chords across several windows", () => {
  const noteEvents = Array.from({ length: 96 }, (_, index) =>
    [45, 60].map((midi) => ({
      midi,
      start: index * 0.25,
      end: index * 0.25 + 0.1,
      noteEvidence: 0.85,
      onsetEvidence: 0.9
    }))
  ).flat();
  const value = {
    tempo: 120,
    noteEventsVersion: 1,
    noteEvents,
    segments: [{ start: 0, end: 24, chord: "Am", confidence: 0.8 }]
  };
  expect(inferSongAccompaniment(value, 24)?.sections).toEqual([
    expect.objectContaining({ start: 0, end: 24, preset: "eighth" })
  ]);
  expect(
    inferSongAccompaniment(
      { ...value, noteEvents: noteEvents.filter((note) => note.start < 8) },
      24
    )
  ).toBeUndefined();
});

test("restores a recurring chord only when audio confirms the skipped transition", () => {
  const chord = (start: number, end: number, name: string) => ({
    start,
    end,
    chord: name,
    confidence: 0.5
  });
  const segments = [
    chord(0, 1, "Dm"),
    chord(1, 2.2, "Am"),
    ...[3, 6, 9].flatMap((time) => [
      chord(time, time + 1, "Dm"),
      chord(time + 1, time + 2, "E"),
      chord(time + 2, time + 3, "Am")
    ])
  ];
  const note = (start: number, midi: number) => ({
    start,
    end: start + 0.1,
    midi,
    noteEvidence: 0.9,
    onsetEvidence: 0.9
  });
  const evidence = {
    noteEventsVersion: 1,
    noteEvents: [note(1.19, 40), note(1.73, 59), note(2, 45), note(2, 48)]
  };
  expect(
    recoverRecurringChordChanges(evidence, segments, 12).slice(0, 3)
  ).toEqual([
    chord(0, 1.19, "Dm"),
    expect.objectContaining({ start: 1.19, end: 2, chord: "E" }),
    chord(2, 2.2, "Am")
  ]);
  // Both limits are inclusive, even with unsorted input and duplicate pitches.
  const limit = segments[1].end + 0.02;
  const atBoundary = (time: number) =>
    recoverRecurringChordChanges(
      {
        ...evidence,
        noteEvents: [
          note(time, 45), note(time, 48), note(time, 45),
          note(1.73, 59), note(segments[1].start - 0.1, 40)
        ]
      },
      segments,
      12
    );
  expect(atBoundary(limit)[1]).toMatchObject({
    start: 0.9, end: 2.2, chord: "E"
  });
  expect(atBoundary(limit + 0.0001)).toEqual(segments);
  expect(
    recoverRecurringChordChanges(
      {
        ...evidence,
        noteEvents: evidence.noteEvents.filter((n) => n.midi !== 59)
      },
      segments,
      12
    )
  ).toEqual(segments);
});

test("fills a missing power chord only with repeated roots and a sustained fifth", () => {
  const segments = Array.from({ length: 4 }, (_, cycle) =>
    ["A5", cycle === 3 ? "N" : "D5", "Em"].map((chord, index) => ({
      start: cycle * 3 + index,
      end: cycle * 3 + index + 1,
      chord,
      confidence: chord === "N" ? 0 : 0.6
    }))
  ).flat();
  const notes = [10.01, 10.25, 10.5].map((start) => ({
    start,
    end: start + 0.1,
    midi: 38,
    noteEvidence: 0.8,
    onsetEvidence: 0.8
  }));
  const fifth = { ...notes[0], midi: 45, start: 9.9, end: 10.5 };
  const raw = { noteEventsVersion: 1, noteEvents: notes };
  expect(recoverRecurringChordChanges(raw, segments, 12)[10].chord).toBe("N");
  expect(
    recoverRecurringChordChanges(
      { ...raw, noteEvents: [...notes, fifth] },
      segments,
      12
    )[10].chord
  ).toBe("D5");
});

const evidence = () => {
  const noteEvents = [];
  for (let start = 0.05, index = 0; start < 16; start += 0.5, index++)
    noteEvents.push({
      start,
      end: start + 0.15,
      midi: [45, 57, 60, 64][index % 4],
      noteEvidence: 0.9,
      onsetEvidence: 0.9
    });
  for (let index = 0; index < 64; index++) {
    if ("D-DU-UDU"[index % 8] === "-") continue;
    const start = 16.05 + index * 0.25;
    for (const midi of [45, 52, 57, 60, 64])
      noteEvents.push({
        start,
        end: start + 0.15,
        midi,
        noteEvidence: 0.9,
        onsetEvidence: 0.9
      });
  }
  return {
    segments: [{ start: 0, end: 32, chord: "Am", confidence: 0.9 }],
    tempo: 120,
    noteEventsVersion: 1,
    noteEventsTruncated: false,
    noteEvents
  };
};

test("secondary harmony fills gaps without changing confirmed sections or adding unfamiliar patterns", () => {
  const eighth = {
    start: 0,
    end: 8,
    preset: "eighth",
    kind: "strum" as const,
    fit: 0.6,
    phase: 0
  };
  const picking = {
    ...eighth,
    start: 16,
    end: 20,
    preset: "pick-four",
    kind: "picking" as const
  };
  const primary = { tempo: 120, sections: [eighth, picking] };
  const secondary = {
    tempo: 120,
    sections: [
      { ...eighth, start: 4, end: 24, phase: 4.1 },
      { ...eighth, start: 24, end: 32, preset: "six" }
    ]
  };
  expect(supplementSongAccompaniment(primary, secondary).sections).toEqual([
    eighth,
    { ...eighth, start: 8, end: 16, phase: 4.1 },
    picking,
    { ...eighth, start: 20, end: 24, phase: 4.1 }
  ]);
});

test("moves a coarse chord change to a distinct incoming bass and chord attack", () => {
  const segments = [
    { start: 0, end: 2, chord: "G#", confidence: 0.8 },
    { start: 2, end: 4, chord: "Fm", confidence: 0.8 }
  ];
  const words = [
    { word: "вокал", start: 1.98, end: 2.3, timingEstimated: true as const }
  ];
  const attack = (midi: number) => ({
    start: 2.28,
    end: 2.6,
    midi,
    onsetEvidence: 0.8,
    noteEvidence: 0.8
  });
  const raw = { noteEventsVersion: 1, noteEvents: [attack(53), attack(56)] };
  expect(refineChordChangesNearEstimatedWords(raw, segments, words, 4)).toEqual(
    [
      { ...segments[0], end: 2.28 },
      { ...segments[1], start: 2.28 }
    ]
  );
  expect(
    refineChordChangesNearEstimatedWords(
      { ...raw, noteEvents: [attack(53)] },
      segments,
      words,
      4
    )
  ).toEqual(segments);
  expect(refineChordChangesNearEstimatedWords(raw, segments, [], 4)).toBe(
    segments
  );
});

test("preserves the scored quarter, dotted eighth, sixteenth and rests instead of filling them with even eighths", () => {
  const tempo = 88;
  const duration = (8 * 4 * 60) / tempo;
  const pattern = allRhythms.find((p) => p.id === "syncopated-sixteenth")!;
  expect(
    [...pattern.pattern].flatMap((symbol, i) => (symbol === "-" ? [] : [i]))
  ).toEqual([0, 4, 7, 10, 12, 13]);
  const noteEvents = [];
  for (let slot = 0; slot < 128; slot++) {
    if (pattern.pattern[slot % 16] === "-") continue;
    const start = 0.03 + (slot * 60) / tempo / 4;
    for (const midi of [48, 55, 60, 63, 67])
      noteEvents.push({
        start,
        end: start + 0.06,
        midi,
        onsetEvidence: 0.9,
        noteEvidence: 0.9
      });
  }
  const result = inferSongAccompaniment(
    {
      tempo,
      noteEventsVersion: 1,
      noteEvents,
      segments: [{ start: 0, end: duration, chord: "Cm", confidence: 0.9 }]
    },
    duration
  )!;
  expect(result.sections.map((s) => s.preset)).toEqual([
    "syncopated-sixteenth"
  ]);
});

test("selects different existing patterns for isolated intro attacks and a six-strum passage", () => {
  const result = inferSongAccompaniment(evidence(), 32)!;
  expect(result.tempo).toBe(120);
  expect(result.sections[0].kind).toBe("picking");
  expect(result.sections[0].end).toBe(16);
  expect(result.sections[1].preset).toBe("six");
  expect(result.sections[1].kind).toBe("strum");
  expect(result.sections[1].end).toBe(32);
  expect(
    result.sections.every((s) => allRhythms.some((p) => p.id === s.preset))
  ).toBe(true);
});

test("dense isolated melody attacks do not invent strumming or a fingerpicking pattern", () => {
  const value = evidence();
  value.noteEvents = Array.from({ length: 128 }, (_, i) => ({
    start: 0.05 + i * 0.25,
    end: 0.2 + i * 0.25,
    midi: 64,
    noteEvidence: 0.9,
    onsetEvidence: 0.9
  }));
  expect(inferSongAccompaniment(value, 32)).toBeUndefined();
});

test("recognizes repeated power-chord attacks and rejects octave-only hits", () => {
  const template = evidence();
  template.segments = [{ start: 0, end: 32, chord: "E5", confidence: 0.9 }];
  const attacks = (pitches: number[]) =>
    Array.from({ length: 128 }, (_, index) => {
      const start = 0.03 + index * 0.25;
      return pitches.map((midi) => ({
        start,
        end: start + 0.08,
        midi,
        noteEvidence: 0.85,
        onsetEvidence: 0.9
      }));
    }).flat();
  expect(
    inferSongAccompaniment(
      {
        ...template,
        noteEvents: attacks([40, 47, 52])
      },
      32
    )?.sections
  ).toEqual([expect.objectContaining({ kind: "strum", preset: "eighth" })]);
  expect(
    inferSongAccompaniment(
      {
        ...template,
        noteEvents: attacks([40, 52, 64])
      },
      32
    )
  ).toBeUndefined();
});

test("catalogue order does not decide ties between indistinguishable rhythm templates", () => {
  const before = inferSongAccompaniment(evidence(), 32);
  allRhythms.reverse();
  try {
    expect(inferSongAccompaniment(evidence(), 32)).toEqual(before);
  } finally {
    allRhythms.reverse();
  }
});

test.each(["pick-eight", "pick-inside", "pick-travis", "pick-rise"])(
  "uses bass/string pitch order to distinguish %s from equally dense patterns",
  (id) => {
    const pattern = allRhythms.find((p) => p.id === id)!;
    const strings = [null, 45, 52, 57, 60, 64];
    const value = evidence();
    value.noteEvents = Array.from({ length: 128 }, (_, index) => {
      const hit = pattern.pattern[index % pattern.pattern.length];
      const midi =
        hit === "B" ? 45 : hit === "A" ? 52 : strings[6 - Number(hit)]!;
      return {
        start: 0.05 + index * 0.25,
        end: 0.2 + index * 0.25,
        midi,
        noteEvidence: 0.9,
        onsetEvidence: 0.9
      };
    });
    expect(
      inferSongAccompaniment(value, 32)!.sections.map((s) => s.preset)
    ).toEqual([id]);
  }
);

test.each([
  {},
  { ...evidence(), tempo: NaN },
  { ...evidence(), noteEvents: [] },
  { ...evidence(), noteEventsTruncated: true },
  { ...evidence(), noteEventsVersion: 2 },
  {
    ...evidence(),
    noteEvents: [
      { start: 0, end: 3, midi: 500, onsetEvidence: 1, noteEvidence: 1 }
    ]
  }
])("does not invent accompaniment without usable evidence %#", (value) => {
  expect(inferSongAccompaniment(value, 32)).toBeUndefined();
});

test("extends a repeatable stock strum across moderate-evidence passages", () => {
  const tempo = 120;
  const duration = 32;
  const value = evidence();
  value.segments = [{ start: 0, end: duration, chord: "Am", confidence: 0.8 }];
  value.noteEvents = Array.from({ length: 128 }, (_, index) => {
    const start = 0.02 + index * 0.25;
    return [45, 52, 57, 60, 64].map((midi) => ({
      start,
      end: start + 0.08,
      midi,
      noteEvidence: 0.85,
      onsetEvidence: 0.38
    }));
  }).flat();
  const result = inferSongAccompaniment({ ...value, tempo }, duration);
  expect(result?.sections).toEqual([
    expect.objectContaining({
      start: 0,
      end: duration,
      preset: "eighth",
      kind: "strum"
    })
  ]);
});

test("sustained activity without confirmed attacks does not create a rhythm", () => {
  const value = evidence();
  value.noteEvents = value.noteEvents.map((note) => ({
    ...note,
    onsetEvidence: 0
  }));
  expect(inferSongAccompaniment(value, 32)).toBeUndefined();
});

test("picking windows do not bury a recurring quiet strum or fill silent gaps", () => {
  const value = evidence();
  const duration = 88;
  value.segments[0].end = duration;
  const intro = value.noteEvents.filter((note) => note.start < 16);
  value.noteEvents = [0, 16, 32].flatMap((offset) =>
    intro.map((note) => ({
      ...note,
      start: note.start + offset,
      end: note.end + offset
    }))
  );
  for (const offset of [48, 64, 80]) {
    for (let step = 0; step < 32; step++) {
      const start = offset + 0.02 + step * 0.25;
      for (const midi of [45, 52, 60])
        value.noteEvents.push({
          start,
          end: start + 0.08,
          midi,
          noteEvidence: 0.85,
          onsetEvidence: 0.38
        });
    }
  }
  expect(
    inferSongAccompaniment(value, duration)?.sections.filter(
      ({ kind }) => kind === "strum"
    )
  ).toEqual(
    [48, 64, 80].map((start) =>
      expect.objectContaining({ start, end: start + 8, preset: "eighth" })
    )
  );
});

test("partial chord attacks can confirm a recurring strum across a short passage", () => {
  const value = evidence();
  const duration = 40;
  value.segments[0].end = duration;
  const notes = (offset: number, count: number, pitches: number[]) =>
    Array.from({ length: count }, (_, index) => {
      const start = offset + 0.02 + index * 0.25;
      return pitches.map((midi) => ({
        start,
        end: start + 0.08,
        midi,
        noteEvidence: 0.85,
        onsetEvidence: 0.38
      }));
    }).flat();
  const partial = notes(24, 16, [45, 60]);
  expect(
    inferSongAccompaniment({ ...value, noteEvents: partial }, duration)
  ).toBeUndefined();
  value.noteEvents = [...notes(0, 96, [45, 52, 60]), ...partial];
  expect(inferSongAccompaniment(value, duration)?.sections).toEqual([
    expect.objectContaining({ start: 0, end: 28, preset: "eighth" })
  ]);
});

test("saves section patterns through the existing editable song preferences without losing chord coverage", () => {
  const accompaniment = inferSongAccompaniment(evidence(), 32)!;
  const draft = localChordDraft(
    {
      title: "Demo",
      artist: "",
      duration: 32,
      segments: [{ start: 0, end: 32, chord: "Am", confidence: 0.8 }],
      accompaniment
    },
    "Untitled",
    "Часть"
  );
  const sections = songSections(draft.content!);
  expect(draft.content!.match(/\[Am\]/g)).toHaveLength(2);
  expect(draft.tempo).toBe(120);
  for (const section of sections.filter((s) => s.id))
    expect(draft.rhythm!.rhythmSections[section.id]).toBeDefined();
  const saved = normalizeSongPreferences({
    ...draft.rhythm,
    tempo: draft.tempo
  });
  expect(saved.rhythmSections[sections[2].id].strumPreset).toBe("six");
  const changed = normalizeSongPreferences({
    ...saved,
    rhythmSections: {
      ...saved.rhythmSections,
      [sections[2].id]: {
        strum: "D-D-D-D-",
        strumMeter: 4,
        strumDivision: 2,
        strumPreset: "quarter"
      }
    }
  });
  expect(changed.rhythmSections[sections[2].id].strumPreset).toBe("quarter");
});

test("immediate cancellation skips note sorting and the first scoring window", async () => {
  const raw = evidence();
  const first = raw.noteEvents[0];
  const read = jest.fn(() => first);
  Object.defineProperty(raw.noteEvents, 0, { get: read });
  let cancelled = false;
  const pending = inferSongAccompanimentAsync(
    raw,
    32,
    () => cancelled
  );
  cancelled = true;
  await expect(pending).rejects.toThrow("Cancelled");
  expect(read).not.toHaveBeenCalled();
});

test("async phone analysis matches the desktop and honours cancellation between windows", async () => {
  expect(
    await inferSongAccompanimentAsync(evidence(), 32, () => false)
  ).toEqual(inferSongAccompaniment(evidence(), 32));
  await expect(
    inferSongAccompanimentAsync(evidence(), 32, () => true)
  ).rejects.toThrow("Cancelled");
  let interrupted = false;
  const pending = inferSongAccompanimentAsync(
    evidence(),
    32,
    () => interrupted
  );
  setTimeout(() => {
    interrupted = true;
  }, 0);
  await expect(pending).rejects.toThrow("Cancelled");
});
