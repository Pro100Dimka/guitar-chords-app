import { recordedGuitarTablature } from "../src/components/recorded-guitar-tablature";
import { normalizeTablature, type Tablature } from "../src/components/tablature";

// Audio-derived event fixtures, not a score lookup or a recognition preset.
// The pitch decoder is tested independently in Rust. These tests protect the
// boundary between physical attacks, notation, fingering and saved tablature.
const tuning = [40, 45, 50, 55, 59, 64];
function fixture(bpm: number, pitches: number[], pinch = false, shortGhost = false) {
  const beat = 60 / bpm;
  const step = beat / 4;
  const duration = 16 * beat;
  const bars = Array.from({ length: 4 }, (_, bar) => ({
    numerator: 4,
    denominator: 4,
    beats: Array.from({ length: 5 }, (_, q) => (bar * 4 + q) * beat)
  }));
  const noteEvents: Array<{
    start: number; end: number; midi: number;
    noteEvidence: number; onsetEvidence: number; guitarLevel: number;
  }> = [];
  const previous = new Map<number, typeof noteEvents[number]>();
  for (let i = 0; i < 64; i++) {
    const start = i * step + (i === 0 ? 0 : 0.014 * Math.sin(i * 1.37));
    const midi = pitches[i % pitches.length];
    const weak = i % 7 === 5;
    const tail = shortGhost && weak ? 0.24 : [2.2, 1.4, 2.8, 2.4, 1.9, 3.1][i % 6];
    const old = previous.get(midi);
    if (old) old.end = Math.min(old.end, start);
    const event = {
      start,
      end: Math.min(duration, start + step * tail),
      midi,
      noteEvidence: weak ? 0.43 : 0.85,
      onsetEvidence: weak ? 0.55 : 0.9,
      guitarLevel: weak ? 250 : 1000
    };
    noteEvents.push(event);
    previous.set(midi, event);
    if (pinch && i % 8 === 4) {
      noteEvents.push({
        start: start + 0.008,
        end: Math.min(duration, start + 3 * step),
        midi: 64,
        noteEvidence: 0.9,
        onsetEvidence: 0.95,
        guitarLevel: 1050
      });
    }
  }
  noteEvents.sort((a, b) => a.start - b.start || a.midi - b.midi);
  const tab = recordedGuitarTablature(
    { tempo: bpm, rhythmGrid: { bars }, noteEventsVersion: 1, tuning, noteEvents },
    duration
  )!;
  return { tab, noteEvents, step };
}

function observed(tab: Tablature) {
  return tab.notes
    .filter(n => n.attackSeconds !== undefined)
    .map(n => ({
      midi: (tab.tuning ?? tuning)[n.string] + n.fret,
      attack: n.attackSeconds!,
      tick: n.tick,
      value: n.duration,
      tail: n.soundingSeconds,
      velocity: n.velocity,
      ring: n.ringTicks
    }))
    .sort((a, b) => a.attack - b.attack || a.midi - b.midi);
}

test.each([70, 95, 128])(
  "one pluck per sixteenth at %i BPM, including quiet notes with overlapping tails",
  bpm => {
    const { tab, noteEvents, step } = fixture(bpm, [40, 47, 52, 55]);
    expect(tab.barCount).toBe(4);
    expect(tab.tempo).toBe(bpm);
    expect(tab.beatsPerBar).toBe(4);
    expect(tab.beatUnit).toBe(4);
    expect(tab.rests).toEqual([]);
    const attacks = observed(tab);
    expect(attacks.map(n => n.midi)).toEqual(noteEvents.map(n => n.midi));
    expect(attacks.map(n => n.tick)).toEqual(Array.from({ length: 64 }, (_, i) => i * 6));
    expect(attacks.map(n => n.value)).toEqual(Array(64).fill(6));
    expect(attacks.filter(n => n.ring !== undefined && n.ring > 6).length).toBeGreaterThan(50);
    expect(tab.notes.every(n => n.attackKind !== "strum")).toBe(true);
    expect(attacks.filter(n => n.velocity === 48)).toHaveLength(9);
    for (let i = 0; i < attacks.length; i++) {
      expect(attacks[i].attack).toBeCloseTo(noteEvents[i].start, 6);
      expect(attacks[i].tail).toBeCloseTo(noteEvents[i].end - noteEvents[i].start, 6);
    }
    expect(attacks[0].tail).toBeGreaterThan(step);
    const saved = normalizeTablature(JSON.parse(JSON.stringify(tab)))!;
    expect(observed(saved)).toEqual(attacks);
  }
);

test("retains real simultaneous second-string attacks, rather than forcing arpeggios to monophony", () => {
  const { tab, noteEvents } = fixture(70, [40, 47, 52, 55], true);
  const attacks = observed(tab);
  expect(attacks).toHaveLength(72);
  expect(attacks.map(n => n.midi)).toEqual(noteEvents.map(n => n.midi));
  expect(attacks.filter(n => n.midi === 64)).toHaveLength(8);
  expect(new Set(attacks.map(n => n.tick)).size).toBe(64);
});

test("preserves short quiet plucks without extending their physical sustain", () => {
  const { tab, noteEvents, step } = fixture(70, [40, 47, 52, 55], false, true);
  const attacks = observed(tab);
  expect(attacks.map(n => n.midi)).toEqual(noteEvents.map(n => n.midi));
  const quiet = attacks.filter(n => n.velocity === 48);
  expect(quiet).toHaveLength(9);
  expect(quiet.every(n => n.tail! < step / 2 && n.value! < 6 && !n.ring)).toBe(true);
});
