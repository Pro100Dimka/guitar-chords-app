// Pulse-stage benchmark. Reference pitch/time observations simulate an exact
// front end with natural release gaps. Never use the regular-pulse fallback
// to award the native tracker credit for missing tempo or bars.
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
/** @param {number[]} actual @param {number[]} expected */
function match(actual, expected) {
  let j = 0,
    n = 0,
    max = 0;
  for (const t of actual) {
    while (j < expected.length && expected[j] < t - 0.07) j++;
    if (j < expected.length && Math.abs(t - expected[j]) <= 0.07) {
      max = Math.max(max, Math.abs(t - expected[j++]));
      n++;
    }
  }
  return [actual.length, n, (2 * n) / (actual.length + expected.length), max];
}
console.log(
  "bpm,n,d,division,variant,ref_tempo,tempo,tempo_ok,first_n,first_d,meter_accuracy,ref_bars,bars,count_ok,downbeat_matches,downbeat_f1,max_matched_downbeat_error,ref_beats,beats,beat_matches,beat_f1,max_matched_beat_error,ref_notes,duration_matches,duration_recall,all_ok"
);
require("node:readline")
  .createInterface({ input: process.stdin, crlfDelay: Infinity })
  .on(
    "line",
    /** @param {string} line */
    (line) => {
      const x = JSON.parse(line);
      /** @type {{numerator:number,denominator:number,beats:number[],pickup?:boolean}[]} */
      const bars = x.rhythmGrid?.bars ?? [];
      /** @type {[number,number,number,boolean][]} */
      const truth = x.bars;
      const ref = truth.filter((b) => !b[3]).map((b) => b[2]);
      const db = match(
        bars.filter((b) => !b.pickup).map((b) => b.beats[0]),
        ref
      );
      const beats = match(
        bars.flatMap((b) => b.beats.slice(0, -1)),
        x.beats
      );
      let duration = 0;
      for (let j = 0; j < truth.length; j++) {
        const [n, d, at] = truth[j];
        const end = truth[j + 1]?.[2] ?? x.duration;
        for (const b of bars)
          if (b.numerator === n && b.denominator === d)
            duration += Math.max(
              0,
              Math.min(end, b.beats.at(-1) ?? 0) - Math.max(at, b.beats[0])
            );
      }
      const meter = duration / (x.duration - truth[0][2]);
      const tempo = Number(Math.abs((x.tempo ?? 0) / x.bpm - 1) <= 0.02);
      /** @type {[number,number,number,number][]} */
      const notes = x.notes;
      let hits = 0;
      if (bars.length) {
        const noteEvents = notes.map(([start, level, length], i) => ({
          midi: [40, 47, 52, 55][i % 4],
          start,
          end: start + length - Math.min(0.02, length * 0.1),
          noteEvidence: 0.95,
          onsetEvidence: 0.65 + 0.32 * level
        }));
        const tab = recordedGuitarTablature(
          {
            tempo: x.tempo,
            rhythmGrid: x.rhythmGrid,
            noteEventsVersion: 1,
            noteEvents
          },
          x.duration
        );
        if (tab?.grid) {
          let i = 0;
          for (const n of tab.notes) {
            if (!n.soundingSeconds) continue;
            const at = audioTime(tab, n.tick);
            while (i < notes.length && notes[i][0] < at - 0.05) i++;
            if (
              i >= notes.length ||
              Math.abs(notes[i][0] - at) > 0.05 ||
              noteEvents[i].midi !== TAB_TUNING[n.string] + n.fret
            )
              continue;
            if (
              Math.abs((tabNoteEnd(tab, n) - n.tick) / 24 - notes[i][3]) <=
              1 / 48
            )
              hits++;
            i++;
          }
        }
      }
      const count = Number(db[0] === ref.length),
        ok = Number(
          tempo &&
            count &&
            meter >= 0.98 &&
            beats[2] === 1 &&
            db[2] === 1 &&
            hits === notes.length
        );
      console.log(
        [
          ...x.params,
          x.bpm,
          x.tempo ?? "",
          tempo,
          bars[0]?.numerator ?? "",
          bars[0]?.denominator ?? "",
          meter,
          ref.length,
          db[0],
          count,
          ...db.slice(1),
          x.beats.length,
          ...beats,
          notes.length,
          hits,
          hits / notes.length,
          ok
        ]
          .map((v) => (typeof v === "number" ? Math.round(v * 1e6) / 1e6 : v))
          .join(",")
      );
    }
  );
