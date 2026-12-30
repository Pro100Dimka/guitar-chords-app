import { icon } from "./src/icons.js";
import { mobile } from "./build-languages.mjs";
import { readFileSync, writeFileSync, cpSync } from "node:fs";
import { stripTypeScriptTypes as strip } from "node:module";
const read = (name) => readFileSync("../src/" + name, "utf8");
function between(code, from, to) {
  const a = code.indexOf(from),
    b = code.indexOf(to, a + 1);
  if (a < 0 || b < 0) throw Error("Mobile source changed: " + from);
  return code.slice(a, b);
}
export function buildChords() {
  const song = read("screens/song/chords.ts"),
    play = read("screens/play/index.tsx"),
    player = read("components/acoustic-player.ts");
  // Leave native modules and the song editor out of the browser bundle.
  const model = [
    between(song, "const sharpNotes", "export function chordLineParts"),
    between(song, "type ShapeOption", "export function easiestShape"),
    between(player, "export const recordedChordFrets", "const recordedAudio"),
    ...["chord-measures", "chord-order", "controls-layout"].map((n) =>
      read("screens/play/" + n + ".ts"),
    ),
    between(play, "const chordFamilies", "const chordPickerColumnWidth"),
    "export {chordCatalog,scaleModeLabels};",
    "export const initial=" +
      between(play, "const [progression, setProgression]", ");").split(
        "useState<string[][]>(",
      )[1] +
      ";",
    "export function geometry(frets:number[],compact=true,width=114,maxHeight=102){" +
      between(
        read("screens/song/tools.tsx").split("export function Diagram(")[1],
        "const positive",
        "const stroke =",
      ) +
      "return {start,fretCount,bottom,viewLeft,viewTop,viewWidth,viewHeight,height}}",
    read("theme/palette.ts"),
  ].join("\n");
  writeFileSync("dist/chord-model.js", strip(model));
  for (const ext of ["js", "css"])
    cpSync("src/chords." + ext, "dist/chords." + ext);
}
export function chordMarkup(lang, web, tabs) {
  const locale = mobile(lang);
  const labels = { listen: web.listen, strings: web.chord };
  for (const key of "PlayPreviousShape PlayNextShape Fingering FingeringHint AddChord SplitChordMeasure ChangeChord Delete PlayChooseScale PlayClearScale PlayScaleMajor PlayScaleNaturalMinor PlayScaleHarmonicMinor PlayScaleMelodicMinor Metronome AutoChords Pause PlayTabs GuitarZoom PlayRecordAudio MetronomeStop MetronomeSlower MetronomeFaster MetronomeMeter Close PlayExpandChords PlayCollapseChords".split(
    " ",
  )) {
    if (!locale[key]) throw Error(key);
    labels[key] = locale[key];
  }
  return `<div class="chords" data-labels='${JSON.stringify(labels).replaceAll("'", "&#39;")}'>
 <div class="guitar"><picture><source media="(max-width: 480px)" srcset="/fast/guitar-small.webp"><img fetchpriority="high" src="/fast/guitar.webp" alt="" draggable="false"></picture><canvas></canvas><div id="strings"></div>
 <div class="dock"><div class="rail"><div id="measures"></div><button id="add" aria-label="${labels.AddChord}">${icon("plus")}</button><button id="expand" hidden>${icon("down")}</button></div>
 <div class="row2"><div class="badge"><button id="back" aria-label="${labels.PlayPreviousShape}">${icon("prev")}</button><button id="shape" aria-label="${labels.Fingering}"></button><button id="forward" aria-label="${labels.PlayNextShape}">${icon("next")}</button></div>
 <div class="transportC"><div class="tempo"><button id="clicker" aria-label="${labels.Metronome}">${icon("metro")}</button><button id="slower" aria-label="${labels.MetronomeSlower}">${icon("minus")}</button><label><input aria-label="BPM" type="number" min="30" max="300" value="80">BPM</label><button id="faster" aria-label="${labels.MetronomeFaster}">${icon("plus")}</button></div>
 <div class="round"><button id="auto">${icon("play")}</button><button id="take" aria-label="${labels.PlayRecordAudio}">${icon("record")}</button><select id="timeSig" aria-label="${labels.MetronomeMeter}"></select></div></div></div></div>
 <a class="side" href="${tabs}">${icon("tabs")}<small>${labels.PlayTabs}</small></a><button class="side zoom" aria-label="${labels.GuitarZoom}"><svg viewBox="0 0 24 24"><circle cx="9" cy="9" r="6"/><path d="M14 14L21 21M6 9H12M9 6V12"/></svg><small>100%</small></button><input id="zoom" aria-label="${labels.GuitarZoom}" type="range" min="1" step=".01" max="1.5" value="1" hidden>
 </div><button id="listen">${icon("note")} ${web.listen}</button><audio controls hidden></audio>
 <dialog><form method="dialog"><strong></strong><button aria-label="${labels.Close}">${icon("close")}</button></form><div id="picker"></div></dialog></div>`;
}
