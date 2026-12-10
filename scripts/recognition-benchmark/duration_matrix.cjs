// Development diagnostic only. The app sees jittered pitch events and an
// ideal beat grid. The known score is used exclusively for evaluation.
// Run: node scripts/recognition-benchmark/duration_matrix.cjs /path/to/checkout
const root = require("node:path").resolve(
  process.argv[2] || __dirname + "/../.."
);
require(root + "/scripts/load-app-typescript.cjs");
const { recordedGuitarTablature } = require(
  root + "/src/components/recorded-guitar-tablature.ts"
);
const { tabNoteEnd, TAB_TUNING } = require(
  root + "/src/components/tablature.ts"
);
const { audioTime } = require(root + "/src/components/score-grid.ts");

/** @type {[string, number[], number, number, number][]} */
const cases = [
  // Inter-onset spacings in ticks, physical gate fraction, strings per attack,
  // intended written gate. Detached and overlapping voices are both included.
  ["ring", [12], 1.26, 1, 1],
  ["damped", [12], 0.62, 3, 1],
  ["mixed", [18, 6, 12, 12], 0.85, 1, 1],
  ["brush", [6, 6, 12, 12, 12], 0.82, 4, 1],
  ["triplets", [8, 8, 8], 0.92, 1, 1],
  ["unequal-triplets", [16, 8], 0.87, 2, 1],
  ["dotted", [18, 6], 0.8, 2, 1],
  ["fast", [3, 3, 6], 0.91, 1, 1],
  ["rests", [6, 18], 0.54, 1, 0.5],
  ["long", [12], 1.97, 1, 2]
];
/**
 * @param {number} tempo
 * @param {number[]} sequence
 * @param {number} gate
 * @param {number} count
 * @param {number} written
 */
function makeEvents(tempo, sequence, gate, count, written) {
  let seed = 9843 + tempo;
  const jitter = () =>
    ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
  const rate = (tempo * 24) / 60;
  const duration = 0.2 + 384 / rate;
  const bars = Array.from({ length: 4 }, (_, i) => ({
    numerator: 4,
    denominator: 4,
    beats: [0, 1, 2, 3, 4].map((j) => 0.2 + ((i * 4 + j) * 24) / rate)
  }));
  const noteEvents = [],
    truth = [];
  for (let i = 0, tick = 0; tick < 384; i++) {
    const gap = sequence[i % sequence.length];
    const onset = 0.2 + tick / rate + 0.007 * jitter();
    const stop = 0.2 + (tick + gap * (gate + 0.047 * jitter())) / rate;
    for (let j = 0; j < count; j++) {
      const start = onset + j * 0.005;
      const end = Math.min(stop + 0.004 * jitter(), duration);
      const midi = count === 1 ? [40, 55, 45, 59][i % 4] : [45, 52, 57, 60][j];
      if (start >= end) throw Error("Invalid fixture");
      noteEvents.push({
        start,
        end,
        midi,
        noteEvidence: 0.88,
        onsetEvidence: 0.9
      });
      truth.push({ start, midi, ticks: Math.min(gap * written, 384 - tick) });
    }
    tick += gap;
  }
  return {
    raw: { tempo, rhythmGrid: { bars }, noteEventsVersion: 1, noteEvents },
    duration,
    truth
  };
}

console.log(
  "case,tempo,expected,exact_duration,missing,extra,shift_over_30_ms"
);
for (const [name, sequence, gate, count, written] of cases) {
  for (const tempo of [68, 85, 101, 115, 127, 152, 171, 194, 222]) {
    const { raw, duration, truth } = makeEvents(
      tempo,
      sequence,
      gate,
      count,
      written
    );
    /** @type {import("../../src/components/tablature").Tablature | undefined} */
    const tab = recordedGuitarTablature(raw, duration);
    const attacks = (tab?.notes ?? []).filter((n) => n.attackSeconds != null);
    let exact = 0,
      missing = 0,
      shifted = 0;
    for (const { start, midi, ticks } of truth) {
      // attackSeconds is the unmodified detector timestamp. Match this
      // exact event once and merge tied continuations through tabNoteEnd.
      const index = attacks.findIndex(
        (n) =>
          n.attackSeconds === start && TAB_TUNING[n.string] + n.fret === midi
      );
      if (index < 0) {
        missing++;
        continue;
      }
      const [n] = attacks.splice(index, 1);
      if (Math.abs(audioTime(tab, n.tick) - start) > 0.03) shifted++;
      if (Math.abs(tabNoteEnd(tab, n) - n.tick - ticks) < 0.005) exact++;
    }
    console.log(
      [name, tempo, truth.length, exact, missing, attacks.length, shifted].join(
        ","
      )
    );
  }
}
