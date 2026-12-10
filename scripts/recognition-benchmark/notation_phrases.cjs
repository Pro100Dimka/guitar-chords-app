// Development-only duration diagnostic with performed events and a beat clock.
// No reference durations, strings, voices or techniques enter the recognizer.
// Run with a baseline checkout as argv[2] to compare the same event packets.
const root = require("node:path").resolve(
  process.argv[2] || __dirname + "/../.."
);
require(root + "/scripts/load-app-typescript.cjs");
const { recordedGuitarTablature } = require(
  root + "/src/components/recorded-guitar-tablature.ts"
);
const { TAB_TUNING, tabNoteEnd, tabPlaybackEnd = tabNoteEnd } = require(
  root + "/src/components/tablature.ts"
);
const { audioTime } = require(root + "/src/components/score-grid.ts");

// Performed quarter has 24 score ticks. Vary pulse over the phrase;
// neither the intervals nor the release envelope are perfectly regular.
/**
 * @param {number} tempo
 * @param {string} kind
 */
function packet(tempo, kind) {
  let seed = Math.round(tempo * 71);
  const noise = () =>
    ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
  const t = [0.1];
  for (let beat = 1; beat <= 16; beat++)
    t.push(t[beat - 1] + (60 / tempo) * (1 + noise() * 0.055));
  /** @param {number} tick */
  const time = (tick) => {
    if (tick >= 384) return t[t.length - 1];
    const i = Math.floor(tick / 24);
    return t[i] + (t[i + 1] - t[i]) * (tick / 24 - i);
  };
  const bars = [0, 4, 8, 12].map((i) => ({
    numerator: 4,
    denominator: 4,
    beats: t.slice(i, i + 5)
  }));
  /** @typedef {{start:number, end:number, midi:number}} PerformedNote */
  /** @type {(PerformedNote & {noteEvidence:number, onsetEvidence:number})[]} */
  const noteEvents = [];
  /** @type {(PerformedNote & {ticks:number})[]} */
  const expected = [];
  /**
   * @param {number} tick
   * @param {number} ticks
   * @param {number} midi
   * @param {number} release
   * @param {number} [jitter]
   */
  const add = (tick, ticks, midi, release, jitter = 0.011 * noise()) => {
    const start = time(tick) + jitter;
    const end = Math.min(time(384), time(release) + noise() * 0.008);
    if (end <= start) throw Error("Invalid event");
    noteEvents.push({
      start,
      end,
      midi,
      noteEvidence: 0.9,
      onsetEvidence: 0.8
    });
    expected.push({ start, end, midi, ticks });
  };
  const picking = [40, 52, 55, 59, 64, 59, 55, 52];
  for (let base = 0; base < 384; base += 96) {
    if (kind === "bass") {
      // A separate sustained bass under a regularly picked melody.
      add(base, 48, 40, base + 48);
      add(base + 48, 48, 45, base + 96);
      for (let k = 0; k < 16; k++)
        add(base + k * 6, 6, [55, 59, 64][k % 3], base + k * 6 + 5.4);
    } else if (kind === "repeat") {
      for (let k = 0; k < 16; k++) add(base + k * 6, 6, 50, base + k * 6 + 5.2);
    } else if (kind === "stops") {
      for (let k = 0; k < 8; k++) {
        const tick = base + k * 12;
        add(tick, 6, [45, 52, 59][k % 3], tick + 6 + noise() * 0.6);
      }
    } else if (kind === "brush") {
      for (let k = 0; k < 8; k++) {
        const tick = base + k * 12,
          jitter = noise() * 0.009;
        const release = tick + 12 * (0.72 + 0.09 * noise());
        [40, 47, 52, 55, 59].forEach((p, j) =>
          add(tick, 12, p, release, jitter + j * 0.005)
        );
      }
    } else {
      const steps =
        kind === "triplet" ? [8, 8, 8] : kind === "dotted" ? [18, 6] : [6];
      const count = (96 / steps.reduce((a, b) => a + b)) * steps.length;
      const starts = [base];
      for (let k = 0; k < count; k++)
        starts.push(starts[k] + steps[k % steps.length]);
      for (let k = 0; k < count; k++) {
        const tick = starts[k],
          pitch = picking[k % picking.length];
        let next = k + 1;
        while (next < count && picking[next % picking.length] !== pitch) next++;
        const release = Math.min(
          starts[next],
          tick + (starts[k + 1] - tick) * (3.9 + 1.45 * noise())
        );
        add(tick, starts[k + 1] - tick, pitch, release);
      }
    }
  }
  return {
    raw: { tempo, rhythmGrid: { bars }, noteEventsVersion: 1, noteEvents },
    duration: time(384),
    expected
  };
}

console.log(
  "kind,tempo,expected,exact_written,missing,extra,playback_offsets,let_ring,transport_offsets"
);
for (const kind of [
  "sixteenths",
  "triplet",
  "dotted",
  "bass",
  "repeat",
  "stops",
  "brush"
]) {
  for (const tempo of [47.2, 61.3, 75.7, 102, 114.4, 131.6, 145]) {
    const { raw, duration, expected } = packet(tempo, kind);
    const tab = recordedGuitarTablature(raw, duration);
    const notes = [],
      ties = new Map();
    for (const n of tab?.notes ?? []) {
      const prev = ties.get(n.string);
      ties.delete(n.string);
      const current =
        prev &&
        prev.first.tick + prev.ticks === n.tick &&
        prev.first.fret === n.fret
          ? prev
          : { first: n, ticks: 0 };
      if (current !== prev) notes.push(current);
      current.ticks += n.duration;
      if (n.tie) ties.set(n.string, current);
    }
    let exact = 0,
      missing = 0,
      playback = 0,
      transport = 0,
      ring = 0;
    for (const { start, end, midi, ticks } of expected) {
      const k = notes.findIndex(
        ({ first: n }) =>
          n.attackSeconds === start &&
          (tab.tuning ?? TAB_TUNING)[n.string] + n.fret === midi
      );
      if (k < 0) {
        missing++;
        continue;
      }
      const [{ first: n, ticks: written }] = notes.splice(k, 1);
      if (Math.abs(written - ticks) < 0.005) exact++;
      if (
        Math.abs(audioTime(tab, tabNoteEnd(tab, n)) - end) <=
        Math.max(0.05, (end - start) * 0.2)
      )
        playback++;
      // Preserve the original tabNoteEnd diagnostic above. The transport
      // additionally applies the measured gate for a damped attack.
      if (
        Math.abs(audioTime(tab, tabPlaybackEnd(tab, n)) - end) <=
        Math.max(0.05, (end - start) * 0.2)
      )
        transport++;
      if (n.techniques?.includes("letRing")) ring++;
    }
    console.log(
      [
        kind,
        tempo,
        expected.length,
        exact,
        missing,
        notes.length,
        playback,
        ring,
        transport
      ].join(",")
    );
  }
}
