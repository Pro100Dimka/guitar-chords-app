// Synthetic component check. Run from a checkout with
// node scripts/recognition-benchmark/tuning_matrix.cjs /path/to/checkout
// The scorer sees perfect pitch activity and an ideal clock, with instrument
// confidence but no open string metadata, reference positions or titles.
// This is not audio-to-tab accuracy.
const root = require("node:path").resolve(
  process.argv[2] || __dirname + "/../.."
);
require(root + "/scripts/load-app-typescript.cjs");
const { recordedGuitarScore } = require(
  root + "/src/components/recorded-guitar-tablature.ts"
);
/** @type {typeof import("../../src/components/tablature")} */
const { normalizeTablature, TAB_TUNING } = require(
  root + "/src/components/tablature.ts"
);
const { performance } = require("node:perf_hooks");
/** @type {[string, number, number][]} */
const cases = [
  ["E", 0, 0],
  ["Eb", -1, 0],
  ["D", -2, 0],
  ["C#", -3, 0],
  ["C", -4, 0],
  ["Drop D", 0, 2],
  ["Drop C#", -1, 2],
  ["Drop C", -2, 2],
  ["Drop B", -3, 2],
  ["Capo 1", 1, 0],
  ["Capo 2", 2, 0],
  ["Capo 4", 4, 0],
  ["Capo 7", 7, 0],
  ["Capo 12", 12, 0]
];
/**
 * @param {number} shift
 * @param {number} drop
 * @param {boolean} picked
 */
function fixture(shift, drop, picked) {
  const tuning = TAB_TUNING.map((v, i) => v + shift - (i === 0 ? drop : 0));
  const shapes = [
    [0, 2, 2, 0, 0, 0],
    [3, 2, 0, 0, 0, 3],
    [null, 3, 2, 0, 1, 0],
    [null, 0, 2, 2, 1, 0],
    [0, 2, 2, 1, 0, 0],
    [null, null, 0, 2, 3, 2]
  ];
  const dropped = [
    [0, 0, 0, 2, 3, 2],
    [null, 0, 2, 2, 2, 0],
    [5, 5, 5, 0, 0, 3],
    [0, 0, 0, 2, 3, 1],
    [0, 2, 2, 0, 0, 0],
    [3, 3, 3, 2, 1, 1]
  ];
  const notes = [],
    truth = [];
  const bars = Array.from({ length: 12 }, (_, i) => ({
    numerator: 4,
    denominator: 4,
    beats: [0, 0.5, 1, 1.5, 2].map((t) => 2 * i + t)
  }));
  const duration = bars.length * 2;
  for (let i = 0; i < bars.length; i++) {
    const shape = (drop ? dropped : shapes)[i % 6];
    const voices = shape.flatMap((fret, string) =>
      fret === null ? [] : [{ midi: tuning[string] + fret, string, fret }]
    );
    for (let j = 0; j < (picked ? 1 : 4); j++) {
      const at = 2 * i + 0.5 * j;
      const order = i % 2 ? voices.slice().reverse() : voices;
      for (let k = 0; k < order.length; k++) {
        const { midi, string, fret } = order[k];
        const start = at + (picked ? 0.25 : 0.004) * k;
        const end = at + (picked ? 1.88 : 0.43);
        notes.push({
          midi,
          start,
          end,
          noteEvidence: 0.9,
          onsetEvidence: 0.89
        });
        truth.push({ midi, start, string, fret });
      }
    }
  }
  const raw = {
    tempo: 120,
    rhythmGrid: { bars },
    noteEventsVersion: 1,
    noteEvents: notes,
    sourceEvidence: { version: 1, masks: notes.map(() => [85, 67, 8, 5]) },
    separation: {
      version: 1,
      route: 3,
      events: notes.map(() => [6, 4, 7, 75, 5, 3, 0])
    }
  };
  return { raw, truth, tuning, duration };
}
console.log(
  "case,style,expected,reported,correct_tuning,expected_notes,matched,correct_string_and_fret,milliseconds"
);
for (const [label, shift, drop] of cases)
  for (const picked of [false, true]) {
    const { raw, truth, tuning, duration } = fixture(shift, drop, picked);
    const started = performance.now();
    /** @type {import("../../src/components/tablature").Tablature | undefined} */
    const score = normalizeTablature(
      JSON.parse(JSON.stringify(recordedGuitarScore(raw, duration, []) ?? null))
    );
    const elapsed = performance.now() - started;
    const estimated = score?.tuning;
    let num = 0,
      pos = 0;
    const used = new Set();
    for (const { start, midi, string, fret } of truth) {
      const match = score?.notes.find(
        (n) =>
          !used.has(n) &&
          (estimated ?? TAB_TUNING)[n.string] + n.fret === midi &&
          n.attackSeconds === start
      );
      if (match) {
        num++;
        used.add(match);
      }
      if (match && match.string === string && match.fret === fret) pos++;
    }
    console.log(
      [
        label,
        picked ? "picking" : "strum",
        tuning.join("/"),
        score ? (estimated ?? TAB_TUNING).join("/") : "missing",
        Number(!!score && String(tuning) === String(estimated ?? TAB_TUNING)),
        truth.length,
        num,
        pos,
        elapsed.toFixed(3)
      ].join(",")
    );
  }
