// @ts-nocheck
// Desktop-only: reuse the app's exact chord shapes and pattern catalogue.
const fs = require("node:fs");
require("./load-app-typescript.cjs");
const { selectedChordShape } = require("../src/components/acoustic-player.ts");
const { allRhythms } = require("../src/components/accompaniment-patterns.ts");
const {
  timedRhythmSlots
} = require("../src/components/timed-accompaniment.ts");
const tuning = [40, 45, 50, 55, 59, 64];
const { tabNoteEnd, tabTickEnd } = require("../src/components/tablature.ts");
function tabPreviewPlan(result, duration) {
  const {
    recordedGuitarTablature
  } = require("../src/components/recorded-guitar-tablature.ts");
  const tab = recordedGuitarTablature(
    result,
    result.duration,
    result.segments,
    result.accompaniment
  );
  if (!tab) throw new Error("No recognized tablature");
  const secondsPerTick = 60 / (tab.tempo * 24);
  const events = new Map();
  const previousByString = new Map();
  for (const note of tab.notes) {
    const previous = previousByString.get(note.string);
    previousByString.set(note.string, note);
    if (previous?.tie && previous.fret === note.fret &&
        tabTickEnd(previous.tick, previous.duration) === note.tick) continue;
    const time = (tab.audioOffset ?? 0) + note.tick * secondsPerTick;
    if (time >= duration) continue;
    if (!events.has(note.tick))
      events.set(note.tick, {
        time,
        chord: "tab",
        hit: note.accent === "dead" ? "X" : "S",
        position: 0,
        pattern: "123456",
        notes: []
      });
    events.get(note.tick).notes.push({
      string: note.string,
      midi: tuning[note.string] + note.fret,
      duration: Math.min(duration - time, (tabNoteEnd(tab, note) - note.tick) * secondsPerTick)
    });
  }
  return { duration, events: [...events.values()] };
}
function previewPlan(result) {
  if (!result.accompaniment?.sections?.length)
    throw new Error("No accompaniment to render");
  const notes = Object.fromEntries(
    [...new Set(result.segments.map((s) => s.chord))].map((chord) => {
      if (chord === "N") return [chord, []];
      const shape = selectedChordShape(chord);
      if (!shape) throw new Error("No app fingering for " + chord);
      return [
        chord,
        shape.frets.flatMap((fret, string) =>
          fret === null ? [] : [{ string, midi: tuning[string] + fret }]
        )
      ];
    })
  );
  const parts = [];
  for (const section of result.accompaniment.sections) {
    const preset = allRhythms.find((p) => p.id === section.preset);
    if (!preset) throw new Error("Unknown pattern");
    const previous = parts.at(-1);
    if (
      previous?.preset === preset.id &&
      Math.abs(previous.end - section.start) < 0.001
    ) {
      previous.end = section.end;
      continue;
    }
    parts.push({
      start: section.start,
      end: section.end,
      phase: section.phase,
      preset: preset.id,
      pattern: preset.pattern,
      meter: preset.meter,
      division: preset.division
    });
  }
  const events = timedRhythmSlots(
    parts,
    result.segments.map(({ start }) => start),
    60 / result.accompaniment.tempo,
    0.08
  ).flatMap(({ time, hit, position, pattern, chordIndex }) => {
    const segment = result.segments[chordIndex];
    if (hit === "-" || !segment || segment.chord === "N") return [];
    return [
      {
        time,
        hit,
        position,
        pattern,
        chord: segment.chord,
        notes: notes[segment.chord]
      }
    ];
  });
  return {
    duration: result.duration,
    tempo: result.accompaniment.tempo,
    sections: result.accompaniment.sections,
    events,
    description:
      "Offline audition of the detected chord draft and suggested accompaniment using app guitar samples"
  };
}
if (require.main === module) {
  const result = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
  const plan =
    process.argv[4] === "--tabs"
      ? tabPreviewPlan(
          result,
          Math.min(result.duration, Number(process.argv[5] ?? result.duration))
        )
      : previewPlan(result);
  fs.writeFileSync(process.argv[3], JSON.stringify(plan), {
    flag: "wx"
  });
}
module.exports = { previewPlan };
