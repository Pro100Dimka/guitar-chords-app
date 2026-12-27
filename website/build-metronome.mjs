import { mobile } from "./build-languages.mjs";
import { readFileSync, writeFileSync, cpSync, mkdirSync } from "node:fs";
import { stripTypeScriptTypes as strip } from "node:module";
import { inflateRawSync } from "node:zlib";
const read = (f) => readFileSync("../src/" + f, "utf8"),
  screen = (f) => read("screens/metronome/" + f),
  component = (f) => read("components/" + f + ".ts");
const asset = (f) => "../assets/metronome/" + f;
const moduleFrom = (code) =>
  import(
    "data:text/javascript;base64," + Buffer.from(strip(code)).toString("base64")
  );
function extract(code, name) {
  const block = code.match(
    new RegExp("^function\\*? " + name + "\\([\\s\\S]*?^}", "m"),
  );
  if (!block) throw Error("Missing app function " + name);
  return block[0];
}
const native = screen("index.tsx");
const settings = component("metronome-settings"),
  audio = component("metronome-audio"),
  groove = component("yamaha-groove");
const model =
  settings +
  "\n" +
  screen("pendulum-scale.ts").replace(/^import[^;]*;/, "") +
  "\nexport " +
  extract(audio, "clickPulse");
const { tempoMarks, meters, sounds, drumGrooves } = await moduleFrom(model);
const labels = await moduleFrom(
  native
    .match(
      /const soundLabel = [\s\S]*?const grooveLabels = [\s\S]*?as const;/,
    )[0]
    .replace(/^const /gm, "export const "),
);
const { pads } = await moduleFrom(
  "export " + screen("drum-kit.tsx").match(/const pads = [\s\S]*?as const;/)[0],
);
export async function buildMetronome() {
  const dir = "dist/metro/";
  mkdirSync(dir, { recursive: true });
  const write = (file, data) => writeFileSync(dir + file, data);
  for (const file of [
    "cabinet-rock-decals.png",
    "cabinet-knob.png",
    "drum-kit.png",
  ])
    cpSync(asset(file), dir + file);
  for (const file of ["metronome.js", "metronome.css"])
    cpSync("src/" + file, dir + file);
  const patterns = readFileSync(asset("yamaha-groove-events.json"), "utf8");
  const rhythm = groove.slice(
    groove.indexOf("const meterAccents"),
    groove.indexOf("function monoHit"),
  );
  write(
    "model.js",
    strip(
      model +
        "\nconst patterns=" +
        patterns +
        ";\n" +
        rhythm +
        groove.slice(groove.indexOf("export function yamahaHitMask")),
    ),
  );
  const { unpack, woodSample, kitRate } = await moduleFrom(
    "export " +
      extract(component("audio-asset-codec"), "unpack") +
      "\n" +
      audio.slice(
        audio.indexOf("const woodKeys"),
        audio.indexOf("export type MetronomeVoice"),
      ) +
      "\nconst performanceAudio={sampleRate:44100},encodeAudioBase64=bytes=>bytes;\nexport " +
      extract(audio, "woodSample") +
      "\n" +
      groove.match(/const isCymbal = [\s\S]*?;/)[0] +
      "\nexport " +
      groove.match(/const kitRate = [\s\S]*?;/)[0],
  );
  for (const kind of [1, 2])
    for (const name of ["wood", "click"])
      write(name + kind + ".wav", woodSample(kind, name === "click").wave);
  const rates = {};
  for (const bank of ["recorded-electric", "yamaha-kit-hits"]) {
    for (const [key, block] of Object.entries(
      JSON.parse(readFileSync(asset(bank + ".json"))),
    )) {
      if (!block.startsWith("z:")) throw Error("Unknown sample " + key);
      const iter = unpack(
        inflateRawSync(Buffer.from(block.slice(2), "base64")),
      );
      let step;
      do {
        step = iter.next();
      } while (!step.done);
      if (bank === "recorded-electric")
        write("electric" + { accent: 2, beat: 1 }[key] + ".wav", step.value);
      else {
        rates[key] = kitRate(key);
        write(key + ".pcm", step.value);
      }
    }
  }
  write("rates.js", "export default " + JSON.stringify(rates));
}
// Keep the three brass illustrations tied to the mobile JSX at build time.
const vectors = [...native.matchAll(/<Defs>[\s\S]*?<\/Svg>/g)]
  .map((m) => m[0])
  .filter((x) => /scale-brass|pendulum-brass|weight-bevel/.test(x));
function svg(index, box) {
  const ticks = tempoMarks
    .map(([b, p], i) => {
      const y = 30 + p,
        next = tempoMarks[i + 1];
      return `<path d="M9 ${y}H46 M66 ${y}H81" stroke="#513018" stroke-width="1.4"/>${next ? ' <path d="M25 ' + (30 + (p + next[1]) / 2) + 'H46" stroke="#87623A"/>' : ""}<text x="83" y="${y + 5}" font-size="14" font-weight="700" fill="#181408">${b}</text>`;
    })
    .join("");
  const body = vectors[index]
    .split("{tempoMarks.map")[0]
    .replace("</Svg>", "")
    .replaceAll("{colors.dark}", '"#181408"')
    .replace(/\{([\d.]+)\}/g, '"$1"')
    .replace(
      /(<\/?)(Defs|LinearGradient|Stop|Rect|Line|SvgText|Path)\b/g,
      (_, prefix, name) =>
        prefix +
        (name === "SvgText" ? "text" : name[0].toLowerCase() + name.slice(1)),
    )
    .replace(/strokeWidth|stopColor|fontSize|fontWeight|textAnchor/g, (s) =>
      s.replace(/[A-Z]/g, (c) => "-" + c.toLowerCase()),
    )
    .replace(/\s+/g, " ");
  if (body.includes("{")) throw Error("Unconverted SVG " + index);
  return `<svg aria-hidden="true" viewBox="0 0 ${box}">${body}${index === 0 ? ticks : ""}</svg>`;
}
export function metroMarkup(lang) {
  const l = mobile(lang);
  const t = (k) => l["Metronome" + k];
  const select = (id, keys, map) =>
    `<select id="${id}" aria-label="${t(id[0].toUpperCase() + id.slice(1))}">${keys.map((k) => `<option value="${k}">${map ? l[map[k]] : k}</option>`).join("")}</select>`;
  return `<div class="metro">
 <div class="case"><div class="face"><i id="lamp"></i><div class="scale">${svg(0, "112 414")}</div>
 <div id="rod">${svg(1, "120 393")}<div id="weight" tabindex="0" role="slider" aria-orientation="vertical" aria-label="${t("Weight")}" aria-valuemin="30" aria-valuemax="300">${svg(2, "64 46")}<output></output></div></div></div>
 <div class="kit"><svg viewBox="0 0 768 512">${Object.values(pads)
   .map((p) => `<ellipse cx="${p.cx}" cy="${p.cy}" rx="${p.rx}" ry="${p.ry}"/>`)
   .join("")}</svg></div>
 <div class="transport"><label><input type="number" min="30" max="300" aria-label="BPM"> BPM</label><button id="run" data-start="${t("Start")}" data-stop="${t("Stop")}"></button></div>
 <div class="mc">
 <div>${select("meter", meters)}<button id="accent" aria-label="${t("Accent")}">${t("AccentShort")} <b></b></button></div>
 <div class="division">${t("AccentShort")}<div id="segments"></div></div>
 <div class="grooves">${select("groove", drumGrooves, labels.grooveLabels)}<svg viewBox="0 0 320 30"></svg></div>
 <div>${select("sound", sounds, labels.soundLabel)}<svg width="22" viewBox="0 0 24 24" fill="currentColor"><path d="M2 9H6L12 4V20L6 15H2Z"/><path d="M15 8Q19 12 15 16M18 5Q25 12 18 19" fill="none" stroke="currentColor" stroke-width="2"/></svg><input type="range" min="0" max="100" aria-label="${t("Volume")}"><button id="vibrate" aria-label="${t("Vibration")}"><svg width="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="7" y="3" width="10" height="18" rx="2"/><path d="M4 7V17M20 7V17M1 10V14M23 10V14"/></svg></button></div>
 </div></div>
 <button id="tap">${t("Tap")}</button><span role="alert" hidden>${{ ru: "Не удалось воспроизвести звук. Попробуй ещё раз.", en: "Playback failed. Please try again.", uk: "Не вдалося відтворити звук. Спробуй ще раз." }[lang] ?? l.RhythmAudioError}</span></div>`;
}
