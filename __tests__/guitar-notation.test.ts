import { writeMeasures } from "../src/components/transcription-grid";
import { recordedGuitarTablature } from "../src/components/recorded-guitar-tablature";
import {
  normalizeTablature,
  tabPlaybackEnd,
  tabNoteEnd
} from "../src/components/tablature";
import { audioTime } from "../src/components/score-grid";
import { tablatureMusicXml } from "../src/components/tablature-score";
import { localSongFragment } from "../src/components/local-song-fragment";

const ringing = {
  version: 3,
  tempo: 120,
  beatsPerBar: 4,
  grid: [{ numerator: 4, denominator: 4, beats: [0, 0.5, 1, 1.5, 2] }],
  notes: [
    {
      string: 0,
      fret: 0,
      tick: 0,
      duration: 6,
      ringTicks: 20.25,
      techniques: ["letRing"]
    },
    { string: 3, fret: 2, tick: 6, duration: 6, techniques: ["palmMute"] },
    { string: 1, fret: 0, tick: 36, duration: 6 },
    { string: 0, fret: 3, tick: 48, duration: 12 }
  ]
};

test("measured resonance ends before a distant reattack and survives serialization", () => {
  const tab = normalizeTablature(ringing)!;
  const restored = normalizeTablature(JSON.parse(JSON.stringify(tab)))!;
  expect(restored).toEqual(tab);
  const note = restored.notes[0];
  expect(note.duration).toBe(6);
  expect(tabNoteEnd(restored, note)).toBe(20.25);
  note.ringTicks = 70;
  expect(tabNoteEnd(restored, note)).toBe(48);
  restored.rests = [{ tick: 12, duration: 18 }];
  expect(tabNoteEnd(restored, note)).toBe(12);
});

test("an excerpt ending within a beat rebases the measured sustain on its shortened clock", () => {
  const tab = normalizeTablature(ringing)!;
  const cut = localSongFragment(
    { artist: "", title: "", duration: 2, segments: [], tablature: tab },
    { start: 0, end: 0.46 }
  ).tablature!;
  expect(audioTime(cut, tabNoteEnd(cut, cut.notes[0]))).toBeCloseTo(
    20.25 / 48,
    4
  );
});

test.each([false, true])(
  "MusicXML emits a let-ring indication without creating a new attack, asTab=%s",
  (asTab) => {
    const xml = tablatureMusicXml(
      normalizeTablature(ringing)!,
      "Sustain",
      asTab
    );
    expect(xml).toContain('<tied type="let-ring"/>');
    expect(xml).toContain("<other-technical>P.M.</other-technical>");
    expect(xml).toContain("<type>16th</type>");
    expect(xml).not.toContain('<tie type="start"/>');
    expect(xml.match(/<pitch>/g)).toHaveLength(4);
  }
);

const note = (start: number, end: number, midi: number) => ({
  start,
  end,
  midi,
  onsetEvidence: 0.78,
  noteEvidence: 0.91
});

const passage = (notes: ReturnType<typeof note>[]) =>
  recordedGuitarTablature(
    {
      tempo: 72,
      noteEventsVersion: 1,
      rhythmGrid: {
        bars: [0, 1].map((bar) => ({
          numerator: 4,
          denominator: 4,
          beats: [0, 1, 2, 3, 4].map((beat) => ((bar * 4 + beat) * 60) / 72)
        }))
      },
      noteEvents: notes
    },
    (8 * 60) / 72
  )!;

test.each([
  [6, 0],
  [8, 8]
])(
  "three or more overlapping plucks keep %i-tick writing across a barline",
  (step, denominator) => {
    const ticksPerSecond = (72 * 24) / 60;
    const pitches = [45, 52, 55, 59, 64, 55];
    const tab = passage(
      Array.from({ length: 192 / step }, (_, i) =>
        note(
          (i * step) / ticksPerSecond,
          Math.min(192, (i + 3.6) * step) / ticksPerSecond,
          pitches[i % pitches.length]
        )
      )
    );
    expect(tab.notes).toHaveLength(192 / step);
    for (const n of tab.notes) {
      expect(n.duration).toBe(step);
      expect(n.tuplet?.denominator ?? 0).toBe(denominator);
      expect(n.tie).toBeUndefined();
    }
    const crossing = tab.notes.find((n) => n.tick === 96 - step)!;
    expect(crossing.techniques).toContain("letRing");
    expect(tabNoteEnd(tab, crossing)).toBeGreaterThan(96);
    expect(tab.rests).toEqual([]);
  }
);

test("two interleaved strings with overestimated tails keep their independent reattacks", () => {
  const unit = 60 / 72 / 4;
  const tab = passage(
    Array.from({ length: 32 }, (_, i) =>
      note(i * unit, Math.min(32, i + 4) * unit, i % 2 ? 64 : 40)
    )
  );
  const attacks = tab.notes.filter((n) => n.attackSeconds !== undefined);
  expect(attacks).toHaveLength(32);
  expect(tab.notes.filter((n) => n.tie)).toHaveLength(1);
  expect(tab.notes.some((n) => n.techniques?.includes("letRing"))).toBe(false);
  expect(
    attacks.slice(0, -1).every((n) => tabNoteEnd(tab, n) - n.tick === 12)
  ).toBe(true);
});

test("a regular picked phrase keeps pinches and timing variation without writing detector tails", () => {
  const unit = 60 / 72 / 4;
  const events = Array.from({ length: 32 }, (_, i) => {
    const start = i * unit + (i === 7 ? 0.035 : 0);
    const end = Math.min(32, i + 3.6) * unit;
    const pitches = [45, 52, 59, 64];
    return [
      note(start, end, pitches[i % 4]),
      ...(i >= 8 && i % 4 === 1 ? [note(start, end, 64)] : [])
    ];
  }).flat();
  const tab = passage(events);
  const restored = normalizeTablature(JSON.parse(JSON.stringify(tab)))!;
  const attacks = restored.notes.filter((n) => n.attackSeconds !== undefined);
  expect(attacks).toHaveLength(events.length);
  expect(attacks.find((n) => n.attackSeconds === events[7].start)?.tick).toBe(
    42
  );
  expect(
    attacks
      .filter((n) => n.tick >= 48 && n.tick < 144)
      .every((n) => n.duration === 6)
  ).toBe(true);
  expect(attacks.some((n) => n.ringTicks && n.ringTicks > n.duration!)).toBe(
    true
  );
  expect(attacks.map((n) => n.attackSeconds).sort((a, b) => a! - b!)).toEqual(
    events.map((n) => n.start).sort((a, b) => a - b)
  );
});

test("a picked line needs pairwise resonance, while a sustained pedal bass keeps its voice", () => {
  const unit = 60 / 72 / 4;
  const plucks = Array.from({ length: 32 }, (_, i) =>
    note(i * unit, Math.min(32, i + 1.8) * unit, [52, 55, 59][i % 3])
  );
  const picked = passage(plucks);
  expect(
    picked.notes.filter((n) => n.tick < 168).every((n) => n.duration === 6)
  ).toBe(true);
  const polyphonic = passage([note(0, 32 * unit, 40), ...plucks]);
  const bass = polyphonic.notes.find(
    (n) => n.attackSeconds === 0 && n.string === 0
  )!;
  expect(bass.soundingSeconds).toBeCloseTo(32 * unit);
  expect(bass.duration).toBe(96);
  expect(bass.tie).toBe(true);
});

test("a short arpeggio establishes written spacing before a rest without requiring long detector tails", () => {
  const unit = 60 / 72 / 4;
  const tab = passage(
    Array.from({ length: 8 }, (_, i) =>
      note(i * unit, (i + 1.8) * unit, [52, 55, 59][i % 3])
    )
  );
  expect(
    tab.notes.filter((n) => n.tick < 36).every((n) => n.duration === 6)
  ).toBe(true);
  expect(tab.notes.some((n) => n.ringTicks && n.ringTicks > n.duration!)).toBe(
    true
  );
});

test("the duration decoder follows a transition to detached notes, then a damped brush", () => {
  const unit = 60 / 72 / 4;
  const picked = Array.from({ length: 16 }, (_, i) =>
    note(i * unit, Math.min(16, i + 3.5) * unit, [40, 52, 55, 59][i % 4])
  );
  const detached = Array.from({ length: 4 }, (_, i) =>
    note((16 + i * 2) * unit, (17 + i * 2) * unit, 64)
  );
  const brush = [40, 52, 55, 59].map((midi, i) =>
    note(24 * unit + i * 0.004, 24 * unit + 0.065, midi)
  );
  brush.push(note(28 * unit, 32 * unit, 40));
  const tab = passage([...picked, ...detached, ...brush]);
  expect(tab.notes).toHaveLength(25);
  expect(tab.notes.slice(0, 20).every((n) => n.duration === 6)).toBe(true);
  expect(
    tab.notes.slice(-5, -1).every((n) => n.techniques?.includes("palmMute"))
  ).toBe(true);
  expect(tab.rests?.slice(0, 4)).toEqual(
    [102, 114, 126, 138].map((tick) => ({ tick, duration: 6 }))
  );
});

test("a damped phrase keeps the full written values and the common release through save and trim", () => {
  const span = 30 / 72;
  const tab = passage(
    Array.from({ length: 16 }, (_, i) =>
      [40, 47, 52].map((midi, k) =>
        note(i * span + k * 0.009, (i + 0.63) * span, midi)
      )
    ).flat()
  );
  const restored = normalizeTablature(JSON.parse(JSON.stringify(tab)))!;
  expect(restored.rests).toHaveLength(0);
  expect(restored.notes).toHaveLength(48);
  expect(
    restored.notes.every((n) => n.duration === 12 && n.gateRatio === 0.63)
  ).toBe(true);
  const cut = localSongFragment(
    {
      artist: "",
      title: "",
      duration: 16 * span,
      segments: [],
      tablature: restored
    },
    { start: 0.8 * span, end: 3 * span }
  ).tablature!;
  expect(cut.notes).toHaveLength(6);
  expect(audioTime(cut, cut.notes[0].tick)).toBeCloseTo(0.2 * span, 4);
});

test("a connected picked gesture can stop before its written beat", () => {
  const unit = 30 / 72;
  const tab = passage(
    Array.from({ length: 16 }, (_, i) =>
      note(i * unit, (i + 0.78) * unit, [40, 47, 55][i % 3])
    )
  );
  expect(tab.rests).toEqual([]);
  for (const n of tab.notes) {
    expect(n.duration).toBe(12);
    expect(tabNoteEnd(tab, n)).toBe(n.tick + 12);
    expect(audioTime(tab, tabPlaybackEnd(tab, n))).toBeCloseTo(
      n.attackSeconds! + n.soundingSeconds!,
      4
    );
  }
});

test("a triplet across the bar keeps both tied values and a following triplet rest", () => {
  const layout = { tempo: 125, beatsPerBar: 4, barCount: 2 };
  const score = writeMeasures(
    [
      {
        tick: 88,
        duration: 16,
        string: 0,
        fret: 0,
        tuplet: { actual: 3, normal: 2, denominator: 4 },
        attackSeconds: 1.76
      },
      {
        tick: 112,
        duration: 8,
        string: 1,
        fret: 0,
        tuplet: { actual: 3, normal: 2, denominator: 8 },
        attackSeconds: 2.24
      }
    ],
    layout,
    []
  );
  expect(score.notes.map((n) => n.tuplet?.denominator)).toEqual([8, 8, 8]);
  expect(score.notes[1].attackSeconds).toBeUndefined();
  const tab = normalizeTablature({ version: 3, ...layout, ...score })!;
  expect(tabNoteEnd(tab, tab.notes[0])).toBe(104);
  const xml = tablatureMusicXml(tab, "Triplets");
  expect(xml).toContain(
    "<rest/><duration>7680</duration><voice>1</voice><type>eighth</type><time-modification><actual-notes>3</actual-notes>"
  );
  expect(xml).toContain('<tie type="start"/>');
  expect(xml).toContain('<tie type="stop"/>');
});
