import { mobile } from "./build-languages.mjs";
import { readFileSync, writeFileSync, cpSync, mkdirSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { inflateRawSync } from "node:zlib";
const read = (path) => readFileSync("../" + path, "utf8");
const native = "src/screens/tuner/";
const src = (name) => read(native + name + ".ts");
const typescript = (code) => stripTypeScriptTypes(code, { mode: "strip" });
const json = (path) => JSON.parse(read(path));
const moduleFrom = (code) =>
  import(
    "data:text/javascript;base64," +
      Buffer.from(typescript(code)).toString("base64")
  );

// Only the platform adapters differ. Use the app's geometry, presets and
// gesture/signal math directly, without shipping React Native to browsers.
export async function buildTuner() {
  mkdirSync("dist/tuner-assets", { recursive: true });
  const write = (file, data) =>
    writeFileSync("dist/tuner-assets/" + file, data);
  for (const name of [
    "guitar-layout",
    "chromatic-layout",
    "tunings",
    "chromatic-signal",
    "../play/string-touch",
  ]) {
    const code = src(name)
      .replace('import { INote } from "@/@interfaces";', "")
      .replace('from "./tunings"', 'from "./tunings.js"');
    write(name.split("/").pop() + ".js", typescript(code));
  }
  const config = await moduleFrom(
    src("config/guitar-classic")
      .replace(/^import .*$/gm, "")
      .replace("Icon: GuitarIcon,", ""),
  );
  const { default: palette } = await moduleFrom(read("src/theme/palette.ts"));
  const dial = read(native + "note-indicator/current-note.tsx");
  const wave = JSON.parse(dial.match(/const waveHeights = (\[[^\]]+\])/)[1]);
  const refs = json("assets/guitar-samples/references.json");
  write(
    "instrument.js",
    "export default " +
      JSON.stringify({
        strings: config.default.stringNotes,
        wave,
        refs,
        panel: palette.playPanel,
        ink: palette.gold.ink,
        tuned: palette.guitarDial.tuned,
        label: palette.finish.highlight,
        muted: palette.chromatic.muted,
      }),
  );
  for (const [file, source] of Object.entries({
    "guitar.webp":
      "assets/images/screen-background/tuner-grand-auditorium.webp",
    "success.flac": "android/app/src/main/res/raw/tuner_success.flac",
    "roboto.ttf": "assets/fonts/Roboto/Roboto-Regular.ttf",
  }))
    cpSync("../" + source, "dist/tuner-assets/" + file);
  // Reuse the lossless PCM decoder and onset trimming from the mobile player.
  // Extract only these self-contained functions; don't load the native audio engine.
  const codec = read("src/components/audio-asset-codec.ts").match(
    /^function\* unpack\([\s\S]*?^}/m,
  )[0];
  const trim = read("src/components/guitar-audio.ts").match(
    /^function trimGuitarLeadIn\([\s\S]*?^}/m,
  )[0];
  const { unpack, trimGuitarLeadIn } = await moduleFrom(
    "export " + codec + "\nexport " + trim,
  );
  for (const [index, ref] of refs.entries()) {
    const blocks = json("assets/guitar-samples/" + index + ".json").map(
      (block) => {
        if (!block.startsWith("z:"))
          throw Error("Unexpected guitar bank format");
        const iter = unpack(
          inflateRawSync(Buffer.from(block.slice(2), "base64")),
        );
        let next = iter.next();
        while (!next.done) next = iter.next();
        return next.value;
      },
    );
    const data = Buffer.concat(blocks);
    if (data.length !== ref.frames * 2)
      throw Error("Incomplete string " + index);
    const pcm = new Int16Array(data.buffer, data.byteOffset, ref.frames);
    const start =
      pcm.length -
      trimGuitarLeadIn(Float32Array.from(pcm, (x) => x / 32768)).length;
    // Only publish the attack and sustain required for the 3.1 s preview.
    write(index + ".pcm", data.subarray(start * 2, (start + 22050 * 5) * 2));
  }
  for (const name of ["tuner.js", "dial.js", "tuner.css"])
    cpSync("src/" + name, "dist/" + name);
}
export function tunerMarkup(lang, web) {
  const locale = mobile(lang);
  const keys =
    "guitar chromatic mode Auto Manual Tuning GuitarTuning AlternateTuningHint TuningSoundOn TuningSoundOff CustomTuning CustomTuningHint StringNumber UseTuning SearchTunings TunerStringLabel TunerDisplay TunerSpectrum TunerWave TunerReference TunerCalibration ReferenceFrequency ApplyCalibration ChooseOctave OctaveButton TabPlay Pause Close".split(
      " ",
    );
  const labels = {
    mic: web.mic,
    input:
      {
        en: [
          "Microphone",
          "Waiting for access…",
          "No signal. Check the microphone",
          "Listening · Play one string",
          "Resume microphone",
          "Microphone disconnected",
          "Reference tone",
        ],
        ru: [
          "Микрофон",
          "Жду разрешения…",
          "Нет сигнала. Проверь микрофон",
          "Слушаю · Сыграй одну струну",
          "Возобновить микрофон",
          "Микрофон отключён",
          "Эталонный звук",
        ],
        uk: [
          "Мікрофон",
          "Чекаю на дозвіл…",
          "Немає сигналу. Перевір мікрофон",
          "Слухаю · Зіграй одну струну",
          "Відновити мікрофон",
          "Мікрофон відключено",
          "Еталонний звук",
        ],
      }[lang] ?? web.input,
  };
  for (const key of keys) {
    if (!locale[key]) throw Error(lang + " missing " + key);
    labels[key] = locale[key];
  }
  return `<div class="instrument" data-strings='${JSON.stringify(labels).replaceAll("'", "&#39;").replaceAll("& ", "&amp; ")}'>
 <div class="stage">
 <picture><source media="(max-width: 480px)" srcset="/fast/guitar-small.webp"><img class="wood" src="/fast/guitar.webp" alt="" fetchpriority="high"></picture>
 <canvas aria-hidden="true"></canvas>
 <div class="switches">
 <div class="modes"><button id="guitar"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14 9l5-5 1-2 3 2-2 3-2 1-4 4c1 4-2 4-3 6-2 7-13 2-10-4 1-2 4-2 5-5 1-2 4-2 7 0Z"/><circle fill="currentColor" cx="10" cy="14" r="2"/></svg>${labels.guitar}</button>
 <button id="chromatic"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M1 12Q6 -3 12 12T23 12"/></svg>${labels.chromatic}</button></div>
 <div class="tuner-actions"></div></div>
 <div id="frets"></div><div id="references" hidden></div>
 </div>
 <div class="micbar"><button class="primary" id="mic">${web.mic[0]}</button><span role="status" aria-live="polite">${web.mic[2]}</span><div id="inputs" hidden><meter min="0" max="1" aria-label="${labels.input[0]}"></meter><select aria-label="${labels.input[0]}" hidden></select></div></div>
 <dialog aria-labelledby="sheet-title"><header><b id="sheet-title"></b><button aria-label="${labels.Close}" id="dismiss">×</button></header><div id="options"></div></dialog>
 </div>`;
}
