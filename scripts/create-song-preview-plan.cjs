// @ts-nocheck
// Desktop-only: reuse the app's exact chord shapes and pattern catalogue.
const fs = require("node:fs");
require("./load-app-typescript.cjs");
const { selectedChordShape } = require("../src/components/acoustic-player.ts");
const { allRhythms } = require("../src/components/accompaniment-patterns.ts");
const tuning = [40, 45, 50, 55, 59, 64];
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
  const events = [];
  for (const section of result.accompaniment.sections) {
    const preset = allRhythms.find((p) => p.id === section.preset);
    if (!preset) throw new Error("Unknown pattern");
    const measure = preset.meter * preset.division;
    const pattern = preset.pattern.padEnd(
      Math.ceil(preset.pattern.length / measure) * measure,
      "-"
    );
    const step = 60 / result.accompaniment.tempo / preset.division;
    for (let index = 0; section.phase + index * step < section.end; index++) {
      const time = section.phase + index * step;
      const position = index % pattern.length;
      const hit = pattern[position];
      if (time < section.start || hit === "-") continue;
      const segment = result.segments.find(
        (s) => s.start <= time && s.end > time
      );
      if (!segment || segment.chord === "N") continue;
      events.push({
        time,
        hit,
        position,
        pattern,
        chord: segment.chord,
        notes: notes[segment.chord]
      });
    }
  }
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
  fs.writeFileSync(process.argv[3], JSON.stringify(previewPlan(result)), {
    flag: "wx"
  });
}
module.exports = { previewPlan };
