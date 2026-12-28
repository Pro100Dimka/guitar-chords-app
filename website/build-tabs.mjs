import { readFileSync, writeFileSync, cpSync, mkdirSync } from "node:fs";
import { stripTypeScriptTypes as strip } from "node:module";
import { inflateRawSync } from "node:zlib";
import { mobile } from "./build-languages.mjs";
const read = (file) => readFileSync("../" + file, "utf8").replaceAll("\r\n", "\n");
const play = (file) => read("src/screens/play/tablature-" + file);
const components = (name) => read("src/components/" + name + ".ts");
const dir = "dist/score/";
function section(code, a, b) {
  const i = code.indexOf(a),
    j = code.indexOf(b, i + 1);
  if (i < 0 || j < 0) throw Error("Missing mobile section " + a);
  return code.slice(i, j);
}
export async function buildTabs() {
  mkdirSync(dir, { recursive: true });
  for (const name of [
    "xml.js",
    "tabs.js",
    "tabs.css",
    "staff.js",
    "tab-audio.js",
  ])
    cpSync("src/" + name, dir + name);
  cpSync(
    "../assets/notation-symbols.LICENSE.txt",
    dir + "notation-symbols.LICENSE.txt",
  );
  const write = (file, data) => writeFileSync(dir + file, data);
  write(
    "cooperative-work.js",
    strip(section(components("cooperative-work"), "export function finishParser<", "const parserAborted")),
  );
  // Use the application modules directly. Type-only imports disappear before the browser loads them.
  for (const name of [
    "tablature",
    "score-grid",
    "tablature-editor",
    "tablature-rows",
    "tablature-tracks",
    "tablature-drums",
    "tablature-score",
    "note-values",
    "tablature-musicxml-import",
  ]) {
    let code =
      name === "tablature-editor" || name === "tablature-rows"
        ? play(name.slice(10) + ".ts")
        : components(name);
    if (name === "tablature-musicxml-import") {
      // The browser uses DOMParser and the synchronous score reader.
      code = code
        .replace(
          section(code, "import { DomHandler", "import type { Element"),
          'import {DomUtils,parseDocument} from "./xml.js";\n' +
            'import {finishParser} from "./cooperative-work";\n',
        )
        .replace(
          'import { readTabSnapshot } from "./tablature-xml-snapshot";',
          ""
        )
        .replace(
          section(
            code,
            "export function importMusicXmlAsync",
            "  const roots = document.children"
          ),
          "function* parseMusicXml(xml,fileName){\n  const document = parseDocument(xml);\n  const snapshot = undefined;\n"
        );
    }
    code = code
      .replace(
        'import { songFieldLimits } from "../@interfaces";',
        read("src/@interfaces.ts").match(
          /export const songFieldLimits = \{[^}]+\};/,
        )[0],
      )
      .replace(/from "(?:\.\.\/\.\.\/components\/|\.\/)([\w-]+)"/g, (_, n) =>
        n === "acoustic-player"
          ? 'from "../chord-model.js"'
          : 'from "./' + n + '.js"',
      )
      .replace(/import {[^}]*} from/g, (s) =>
        s.replace(/^(  )(TabNote|TabRest|Tablature)(,?)$/gm, "$1type $2$3"),
      )
      // Browser export is standard MusicXML, without the native compressed project attachment.
      .replace(/import \{ tabSnapshotWork \}.*$/m, "")
      .replace(
        "return asTab ? yield* tabSnapshotWork(score, tab) : score;",
        "return score;",
      );
    write(name + ".js", strip(code));
  }
  const panel = play("panel.tsx"),
    neck = play("fretboard.tsx"),
    pad = play("keypad.tsx");
  const model = [
    'import {TAB_TUNING} from "./tablature.js";import {beatAt,barStart} from "./score-grid.js";import {staffNotes,staffRests,staffScore} from "./tablature-rows.js";import {scorePitch} from "./tablature-score.js";',
    section(panel, "const lineTechniques", "const instrumentLabel"),
    section(panel, "const guitarOrder", "const meterChoices"),
    section(panel, "const scoreModes", "const musicGlyphs"),
    section(panel, "const writtenPitch", "type NoteHead"),
    'import {tabTickEnd,tabEventOffset} from "./tablature.js";',
    "export " +
      section(panel, "function notationPitchOffsets", "const restMetrics"),
    // The web editor positions notes on its own fixed grid.
    "export function alignBeams(items,notation,start,beatTicks,eighthGroupTicks,rests){const scale=1,rhythmOnly=false,staffHeight=0,spacing=undefined;" +
      section(panel, "const beams: {", "const heads = items.flatMap") +
      "return beams}",
    section(neck, "const boardLeft", "export const TablatureFretboard"),
    "export function board(notes:TabNote[]){" +
      section(neck, "const fretted =", "const fretboardGrid") +
      "return {first,last,step}}",
    "export function enterDigit(previous,cursor,digit,time){" +
      section(
        panel,
        "const combined =\n      previous",
        "return { ...(selected ?? insertSettings)",
      ) +
      "return fret}",
    section(pad, "const keys =", "const pitches ="),
    "export {writtenPitch,boardLeft,boardWidth,stringY,keys,scoreModes,stringNames,guitarOrder,bassOrder,bassClef};",
  ].join("\n");
  write("layout.js", strip(model));
  const glyphs = JSON.parse(read("assets/notation-symbols.json")).glyphs;
  write("glyphs.js", "export default " + JSON.stringify(glyphs));
  const unpackCode = components("audio-asset-codec").match(
    /^function\* unpack\([\s\S]*?^}/m,
  )[0];
  const { unpack } = await import(
    "data:text/javascript;base64," +
      Buffer.from(strip("export " + unpackCode)).toString("base64")
  );
  const frets = JSON.parse(
    components("bass-audio").match(/const frets = (\[.*?\]);/)[1],
  );
  write("bass.js", "export default " + JSON.stringify(frets));
  for (let i = 0; i < 4; i++) {
    const blocks = JSON.parse(read("assets/bass/finger-" + i + ".json"));
    for (const [index, s] of blocks.entries()) {
      const it = unpack(inflateRawSync(Buffer.from(s.slice(2), "base64")));
      let next;
      do {
        next = it.next();
      } while (!next.done);
      write("bass-" + i + "-" + index + ".pcm", next.value);
    }
  }
}
export function tabsMarkup(lang, back) {
  const l = mobile(lang),
    keys =
      "TabTitle TabLoopRange TabRangeFrom TabRangeTo TabInvalidRange TabImportXml TabXmlTooLarge TabXmlInvalid TabXmlReadFailed TabPreviousPosition TabPick_up TabPick_down TabUndo TabRedo TabActionsMenu TabViewTabs TabViewNotes TabViewCombined TabKeypadFrets TabKeypadMarks TabShowKeypad TabHideKeypad TabFret TabString TabNextPosition TabDeleteNote TabRewind TabLastPosition TabPlay Pause TabLoopShort TabTempoShort TabBars TabInsertBar TabAppendBar TabDeleteBar TabDuplicateBar TabCopyBar TabPasteBar TabBarCopied TabMeter TabAddRest TabDurationChoice TabDotted TabTriplet TabDynamics TabNew TabSave TabSaved TabOpen TabSaveFailed TabExportScore TabAddTrack TabBass TabMuteTrack TabSoloTrack TabMetronome TabSoundOn TabSoundOffShort TabScoreChords TabGrid TabEditHint TabPracticeLarger TabPracticeSmaller TabEditLimit TabNoteCollision TabRestCollision TabClipboardMeter TabRepeatOverlap TabKeySignature TabPreviousBar TabNextBar TabFullView TabPracticeClose TabNewTitle TabNoSaved TabSaveAsNew guitar MetronomeDrums MetronomeStop Delete Close RhythmAudioError".split(
        " ",
      );
  const labels = Object.fromEntries(
    [
      ...keys,
      ...Object.keys(l).filter((k) => /^Tab(Technique_|Drum)/.test(k)),
    ].map((k) => [k, l[k] || mobile("en")[k]]),
  );
  return `<div class="sheet" data-words='${JSON.stringify(labels).replaceAll("&", "&amp;").replaceAll("'", "&#39;")}'>
 <div class="sheetHead"><a href="${back}" aria-label="${l.Close}">←</a><strong>${l.TabTitle}</strong><button id="undo">↶</button><button id="redo">↷</button><button id="full">↗</button><button id="actions">⋮</button></div>
 <div class="modesTab"></div><div id="neck"></div>
 <div class="workspace"><div id="paper" tabindex="0"></div><button id="padToggle"></button><aside hidden></aside></div>
 <div class="toolsTab"></div><div class="playerTab"><button id="first">|◀</button><button id="startTab">▶</button><button id="last">▶|</button><label><input type="number" min="40" max="200" value="80" aria-label="BPM"> BPM</label><button id="loop">↻</button><button id="tracks">♫ 1</button></div>
 <div class="notice" role="status"></div><dialog><form method="dialog"><strong></strong><button aria-label="${l.Close}">×</button></form><div id="menuTab"></div></dialog></div>`;
}
