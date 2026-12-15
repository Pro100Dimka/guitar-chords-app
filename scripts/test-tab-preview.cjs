// @ts-nocheck
// Desktop-only test, executed outside the React Native TypeScript runtime.
// Run with node --test scripts/test-tab-preview.cjs.
const assert = require("node:assert/strict");
const test = require("node:test");
const { tabPreviewPlan } = require("./create-song-preview-plan.cjs");

test("tab preview uses measured endpoints, tied notes and each track's tuning", () => {
  const tab = {
    version: 3,
    tempo: 119.6,
    beatsPerBar: 4,
    beatUnit: 4,
    grid: [
      { numerator: 4, denominator: 4, pickup: true, beats: [0.25, 0.75] },
      { numerator: 3, denominator: 4, beats: [0.75, 1.5, 2, 2.6] }
    ],
    notes: [
      { tick: 0, duration: 24, string: 0, fret: 3, tie: true },
      { tick: 24, duration: 24, string: 0, fret: 3 },
      { tick: 48, duration: 24, string: 0, fret: 1 }
    ],
    tracks: [{
      version: 3,
      tuning: [38, 45, 50, 55, 59, 64],
      notes: [{ tick: 24, duration: 48, string: 0, fret: 3 }]
    }]
  };
  const plan = tabPreviewPlan({ tablature: tab }, 1.875);
  assert.deepEqual(plan.events.map(({ time, track, notes: [note] }) =>
    [time, track, note.midi, note.duration]), [
    [0.25, 0, 43, 1.25],
    [0.75, 1, 41, 1.125],
    [1.5, 0, 41, 0.375]
  ]);
});

test("legacy tab preview keeps constant tempo and absolute delay", () => {
  const tab = {
    version: 2,
    tempo: 120,
    beatsPerBar: 4,
    audioOffset: 0.25,
    notes: [{ tick: 24, duration: 12, string: 0, fret: 0 }]
  };
  const { events } = tabPreviewPlan({ tablature: tab }, 2);
  assert.equal(events[0].time, 0.75);
  assert.equal(events[0].notes[0].duration, 0.25);
});
