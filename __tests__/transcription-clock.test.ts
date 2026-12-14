import { transcriptionClock } from "../src/components/transcription-grid";

test("a detected clock cannot clip an earlier acoustic pickup", () => {
  const notes = [0.2, 0.7, 1.2].map((start, i) => ({
    start,
    end: start + 0.1,
    midi: 52 + i,
    onset: 0.8
  }));
  const raw = {
    tempo: 120,
    rhythmGrid: {
      confidence: 0.95,
      bars: [{ numerator: 4, denominator: 4, beats: [0.5, 1, 1.5, 2, 2.5] }]
    }
  };
  expect(transcriptionClock(raw, notes, 2.5)).toBeUndefined();
  // A valid grid with padding before the first attack is still usable.
  expect(transcriptionClock(raw, notes.slice(1), 2.5)?.audioOffset).toBe(0.5);
});
