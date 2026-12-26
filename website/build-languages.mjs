import { readFileSync, writeFileSync } from "node:fs";
const read = (f) => readFileSync(f, "utf8");
const appDir = "../src/locales/";
const load = (code) => JSON.parse(read(appDir + code + ".json"));
export const primary = ["uk", "en", "ru"];
export const langs = [
  ...primary,
  ...Array.from(
    read(appDir + "extra.ts").matchAll(/require\("\.\/([\w-]+)\.json"\)/g),
    (m) => m[1],
  ),
];
const en = load("en");
const names = load("languages");
export const rtl = (lang) => ["ar", "fa", "he", "ur", "dv"].includes(lang);
const nativeName = (lang) => {
  const native = names.find((n) => n.code === lang)?.native;
  if (
    native &&
    (!/[а-я]/i.test(native) ||
      ["ru", "be", "bg", "kk", "sr", "ba", "cv"].includes(lang))
  )
    return native;
  return new Intl.DisplayNames([lang], { type: "language" }).of(lang);
};
const dict = new Map();
export function mobile(lang) {
  if (!dict.has(lang)) {
    const raw = load(lang === "uk" ? "ua" : lang);
    // Match mobile fallbackLng. Prefer an equivalent local label over a missing new key.
    const l = { ...en, ...raw };
    const aliases = {
      MetronomeAccentShort: "TabAccent",
      MetronomeAccent: "TabAccent",
      MetronomeStart: "TabPlay",
      MetronomeMeter: "TabMeterShort",
      MetronomeVolume: "TabMetronomeVolume",
      MetronomeGroove: "Rhythm",
      MetronomeDrums: "TabDrums",
      MetronomeSlower: "Slower",
      MetronomeFaster: "Faster",
      PlayTabs: "TabTitle",
    };
    for (const [key, alt] of Object.entries(aliases))
      if (!raw[key] && raw[alt]) l[key] = raw[alt];
    dict.set(lang, l);
  }
  return dict.get(lang);
}
export function web(lang) {
  if (primary.includes(lang))
    return JSON.parse(read("locales/" + lang + ".json"));
  const l = mobile(lang),
    g = l.GuideArticles,
    a = g.guitar,
    v = g.virtualGuitar;
  const nav = [l.tuner, l.Metronome, l.TabScoreChords, l.PlayTabs];
  const desc = [
    a.summary,
    [l.TabTempoShort, l.MetronomeMeter, l.MetronomeAccentShort].join(" · "),
    v.summary,
    l.TabEditHint,
  ];
  const intro = [l.guitar, l.TabScoreChords, l.PlayTabs].join(" · ");
  const help = [
    [a.title, a.steps[1], a.steps[2]],
    [
      l.Metronome,
      l.MetronomeTap + " · 30–300 BPM",
      l.MetronomeMeter + " · 2/4, 3/4, 4/4, 5/4, 6/8, 7/8, 9/8, 12/8",
    ],
    [g.chords.title, v.summary, l.ChordReorderHint],
    [l.TabTitle, l.TabEditHint, l.TabStandardTuning],
  ];
  return {
    name: nativeName(lang),
    menu: l.language,
    get: "iOS / Android",
    badge: "iOS · Android",
    hero: ["FreeTune", l.guitar],
    intro,
    stores: ["iOS", "Android"],
    tools: l.GuideExplore,
    online: "FreeTune",
    app: "FreeTune · iOS / Android",
    more: l.GuideWelcome,
    footer: intro,
    support: l.ContactDeveloper,
    privacy: l.PrivacyPolicy,
    demo: l.PlayTabs,
    play: l.TabPlay,
    stop: l.MetronomeStop,
    listen: l.TabPlay,
    nav,
    title: [intro, ...nav].map((n) => n + " | FreeTune"),
    heads: nav,
    desc,
    mic: [
      l.tuner + " ▶",
      l.MetronomeStop,
      l.PlayOneString,
      l.TunerTuneUp,
      l.TunerTuneDown,
      l.TunerInTune,
      l.ErrorMicAccess,
      l.PlayReferenceNote,
      l.standard,
    ],
    input: [
      "🎙",
      l.AutofillListening,
      l.TunerCaptureUnavailable,
      l.TunerListening,
      l.tuner + " ▶",
      l.TunerCaptureUnavailable,
      l.TunerReference,
    ],
    chord: [
      l.TabFret,
      l.TabString,
      l.OpenPosition,
      l.TabMutedShort,
      l.FingeringHint,
    ],
    edit: l.TabEditHint,
    guide: l.GuideTitle,
    help,
    screen: "FreeTune · " + l.PlayGuitar,
    steps: [g.audioFile, g.chords, g.practice].map((x) => [x.title, x.summary]),
    faq: [],
  };
}
export function buildRouting(pages) {
  const paths = pages.flatMap((p) => (p ? ["/" + p, "/" + p + "/"] : ["/"]));
  writeFileSync(
    "dist/_routes.json",
    JSON.stringify({ version: 1, include: paths, exclude: [] }),
  );
  writeFileSync(
    "dist/_worker.js",
    read("src/locale-router.js").replaceAll("export function", "function") +
      "\nconst supported=" +
      JSON.stringify(langs) +
      ";\nexport default {fetch(request,env){return route(request,env,supported)}};\n",
  );
}
