import {
  inferSongAccompaniment,
  inferSongAccompanimentAsync
} from "../src/components/song-accompaniment";
import { allRhythms } from "../src/components/accompaniment-patterns";
import { localChordDraft } from "../src/components/local-song-chords";
import { songSections } from "../src/screens/song/chords";
import { normalizeSongPreferences } from "../src/components/preferences";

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

test("dense isolated melody attacks are not evidence of an eight-note fingerpicking pattern", () => {
  const value = evidence();
  value.noteEvents = Array.from({ length: 128 }, (_, i) => ({
    start: 0.05 + i * 0.25,
    end: 0.2 + i * 0.25,
    midi: 64,
    noteEvidence: 0.9,
    onsetEvidence: 0.9
  }));
  const result = inferSongAccompaniment(value, 32)!;
  expect(result.sections.every((s) => s.kind === "strum")).toBe(true);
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
