import { createHash } from "node:crypto";
import { posix } from "node:path";
import { readFileSync } from "node:fs";
import { buildDemo, example } from "./build-demo.mjs";
import { icon } from "./src/icons.js";
import { buildTabs, tabsMarkup } from "./build-tabs.mjs";
import {
  langs,
  primary,
  web,
  buildRouting,
  rtl,
  mobile,
} from "./build-languages.mjs";
import { buildChords, chordMarkup } from "./build-chords.mjs";
import { buildMetronome, metroMarkup } from "./build-metronome.mjs";
import { buildTuner, tunerMarkup } from "./build-tuner.mjs";
import { cpSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
const env = process.env;
const configured = new URL(
  env.SITE_URL || env.CF_PAGES_URL || "http://localhost:8080",
).origin;
const base =
  configured === "https://freetune-guitar.pages.dev"
    ? "https://freetune.pp.ua"
    : configured;
const live =
  base.startsWith("https://") &&
  Boolean(env.SITE_URL) &&
  (!env.CF_PAGES_BRANCH ||
    env.CF_PAGES_BRANCH ===
      (env.PRODUCTION_BRANCH || "feature/freetune-website"));
const translations = Object.fromEntries(langs.map((l) => [l, web(l)]));
const pages = ["", "tuner", "metronome", "chords", "tabs"];
const path = (l, p) => "/" + (l ? l + "/" : "") + (p ? p + "/" : "");
const stores = [
  "https://apps.apple.com/app/id6842575466",
  "https://play.google.com/store/apps/details?id=com.freetune",
];
// Campaigns belong on the actual buttons, not in the structured download URLs.
const campaigns = [
  "https://apps.apple.com/app/apple-store/id6842575466?pt=129923938&ct=freetune_web&mt=8",
  stores[1] + "&" + new URLSearchParams({
    utm_source: "freetune.pp.ua", utm_medium: "referral", utm_campaign: "freetune_web",
    referrer: "utm_source=freetune.pp.ua&utm_medium=referral&utm_campaign=freetune_web",
  }),
];
const logos = [
  '<path d="M17 1c.1 2.6-2.1 5.1-4.6 5.1C12.3 3.8 14.3 1.3 17 1ZM21 8.3c-4.1 2.6-3.2 7.7.6 9.1-1 2.6-2.9 5.6-5 5.6-1.4 0-2.3-1-4.2-1s-2.8 1-4.1 1C5 23 1 15.4 2.8 10.4 4.3 6.5 7.5 5.6 10 6.6l2.4.9c1.6 0 5.3-3.1 8.6.8Z"/>',
  '<path fill="#45b9ff" d="M2 1v22l11-11Z"/><path fill="#32ce83" d="M2 1 16 9l-3 3Z"/><path fill="#ff5255" d="M2 23 16 15l-3-3Z"/><path fill="#ffcb39" d="m16 9 5 2q2 1 0 2l-5 2-3-3Z"/>',
];
const toolIcon = i => icon(["tuner", "metro", "chords", "tabs"][i]);
const svg = (shape) =>
  `<svg viewBox="0 0 24 24" aria-hidden="true">${shape}</svg>`;
rmSync("dist", { recursive: true, force: true });
cpSync("public", "dist", { recursive: true });
for (const file of ["app.js", "icons.js", "style.css", "pitch.js"])
  cpSync("src/" + file, "dist/" + file);
// Original mobile guide captures and the store's framed Android tab editor.
const screens = [
  ["recognize", "wave", "../assets/images/guide/recognize.jpg", "/recognize.jpg"],
  ["play", "pick", null, "/play.webp"],
  ["rhythm", "metro", "../assets/images/guide/rhythm.webp", "/rhythm.webp"],
  ["tabs", "tabs", "../docs/store-assets/2026-12-04/ru/05-tabs.png", "/editor.png"],
];
for (const [, , source, url] of screens)
  if (source) cpSync(source, "dist" + url);
await buildTuner();
const demoTrack = buildDemo();
await buildMetronome();
buildChords();
await buildTabs();
buildRouting();
// A cached stylesheet or controller must match the HTML that uses it.
const assets = new Map();
const building = new Set();
function asset(path) {
  if (!assets.has(path)) {
    if (building.has(path)) throw new Error("Circular module import " + path);
    building.add(path);
    const file = "dist" + path;
    let content = readFileSync(file, "utf8");
    if (path.endsWith(".js")) {
      // Version dependencies first so a changed import also invalidates its parent.
      const versioned = content.replace(
        /(\bfrom\s+|\bimport\s*\(\s*|\bimport\s+)(["'])(\.{0,2}\/[^"'\s]+\.js)\2/g,
        (_, prefix, quote, specifier) => {
          const target = posix.resolve(posix.dirname(path), specifier);
          return prefix + quote + specifier + asset(target).slice(target.length) + quote;
        },
      );
      if (versioned !== content) writeFileSync(file, versioned);
      content = versioned;
    }
    const hash = createHash("sha256").update(content).digest("hex");
    assets.set(path, path + "?v=" + hash.slice(0, 12));
    building.delete(path);
  }
  return assets.get(path);
}
const { practice, practiceExample, tuningComparison } = await import("./build-practice.mjs");
const toolAssets = ["tuner", "metro/metronome", "chords", "score/tabs"].map(name =>
  `<link rel="stylesheet" href="${asset("/"+name+".css")}"><script type="module" src="${asset("/"+name+".js")}"></script>`);
function showcase(t) {
  const buttons = screens.map(([name, glyph], i) => {
    const [title, description] = t.features[i];
    return `<button role="tab" id="show-${name}" aria-controls="view-${name}" aria-selected="${!i}" tabindex="${i ? -1 : 0}">
      ${icon(glyph)}<span>${title}<small>${description}</small></span>${icon("next")}
    </button>`;
  });
  const views = screens.map(([name, , , url], i) => {
    const [title, description] = t.features[i];
    return `<div role="tabpanel" id="view-${name}" aria-labelledby="show-${name}" aria-hidden="${!!i}">
      <p>${description}</p><div class="phone"><img ${i ? "data-src" : 'loading="lazy" src'}="${url}" alt="${title}" decoding="async"></div>
    </div>`;
  });
  return `<section class="feature" aria-labelledby="feature-title">
    <h2 id="feature-title">${t.more} <em>FreeTune</em></h2>
    <div role="tablist" aria-labelledby="feature-title" aria-orientation="vertical">${buttons.join("")}</div>
    <div class="screens">${views.join("")}</div>
  </section>`;
}
const map = [];
// Only record substantial content edits. Never use the deployment clock.
const modified = new Map();
for (const lang of langs)
  for (const [index, page] of pages.entries()) {
    const collection = practice(lang, page);
    for (const detail of [null, ...collection]) {
      const slug = detail?.route ?? page;
      const t = translations[lang],
        i = index - 1,
        url = path(lang, slug),
        canonical = base + url;
      const desc = detail ? detail.pattern + ". " + detail.tip : index ? t.desc[i] : t.intro;
      const alternate = [...(detail ? primary : langs), "x-default"].map((l) => [
        l,
        base + path(l === "x-default" ? "uk" : l, slug),
      ]);
      const title = detail?.title ?? t.title[index];
      const heading = detail?.heading ?? t.heads[i];
      const exampleLinks = detail ? "" : practiceExample(lang, page);
      const disclosure = ([q, a], position) => `<details><summary>${q}${icon("plus")}</summary><p>${a}</p>${position === 0 ? exampleLinks : ""}</details>`;
      const tip = index && t.toolFaq ? disclosure(t.toolFaq[i]) : "";
      const inlineFooter = Boolean(index);
      const progression = detail?.sequence.map(key => {
        const target = collection.find(item => item.key === key);
        if (!target || target === detail) return key;
        return `<a href="${path(lang,target.route)}" aria-label="${target.heading}">${key}</a>`;
      }).join(icon("right"));
      const exercise = detail ? `<section class="wrap guide practice">
        <h2>${detail.instruction}</h2><p>${detail.caption}</p><strong dir="ltr">${detail.pattern}</strong>
        ${detail.sequence.length ? `<p>${detail.exercise}</p><strong dir="ltr">${progression}</strong><p><a href="${path(lang,"metronome")}">${detail.metro} ${icon("arrow")}</a></p>` : ""}
        ${page === "tuner" ? disclosure(tuningComparison(lang, detail.key)) : ""}${tip}
      </section>` : "";
      const guide = !index || detail ? "" : `<section class="wrap guide tool-help">
        ${page === "tuner" ? `<div class="privacy-note">${icon("shield")}${t.mic[7]}</div>` : ""}
        <details><summary>${t.help[i][0]}${icon("plus")}</summary><p>${t.help[i][1]}</p><p>${t.help[i][2]}</p>${exampleLinks}</details>${tip}
      </section>`;
      const navigation = t.nav.map((name, j) => {
        const href = path(lang, pages[j + 1]);
        const label = toolIcon(j) + "<span>" + name + "</span>";
        if (j !== i || !collection.length)
          return `<a class="tool-link" ${i === j ? 'aria-current="page"' : ""} href="${href}">${label}</a>`;
        const choices = collection.map(d =>
          `<a href="${path(lang,d.route)}"${d === detail ? ' aria-current="true"' : ""}>${d.label}</a>`).join("");
        return `<details class="presets"><summary class="tool-link" aria-current="page">${label}</summary><div class="popover"><strong>${collection[0].group}</strong><div class="choices">${choices}</div><a class="overview" href="${href}">${t.heads[i]}</a></div></details>`;
      }).join("");
      const brand = `<a class="brand" href="${path(lang, "")}"><img width="42" height="42" src="/fast/icon.webp" alt="">FreeTune</a>`;
      const toolHome = inlineFooter && !detail;
      const headline = toolHome && primary.includes(lang)
        ? heading.replace(/ (\S+)$/, " <em>$1</em>") : heading;
      const footer = `<footer class="wrap"><span>© FreeTune</span><a href="https://pro100dimka.github.io/guitar-chords-app/support.html#${lang}">${t.support}</a><a href="https://pro100dimka.github.io/guitar-chords-app/privacy.html#${lang === "uk" ? "ua" : lang}">${t.privacy}</a></footer>`;
      const badges = `<div class="stores">${campaigns.map((href, k) => `<a href="${href.replaceAll("&", "&amp;")}" data-store="${k ? "android" : "ios"}">${svg(logos[k])}<span><small>${t.stores[k]}</small>${k ? "Google Play" : "App Store"}</span></a>`).join("")}</div>`;
      const play = `<button class="primary" id="play" data-play="${t.play}" data-stop="${t.stop}">${icon("play")} ${t.play}</button>`;
      const tabs = `<div class="panel tab">
        <div class="row"><strong>${icon("wave")} ${t.demo}</strong><span>${icon("metro")} ${example.tempo} BPM</span></div>
        ${demoTrack}
        <div class="row">${play}<a href="${path(lang, "tabs")}">${t.editor ?? t.nav[3]} ${icon("arrow")}</a></div>
        <span role="alert" hidden>${mobile(lang).RhythmAudioError || mobile("en").RhythmAudioError}</span>
      </div>`;
      const tools = [
        i === 0 ? tunerMarkup(lang, t) : "",
        i === 1 ? metroMarkup(lang) : "",
        i === 2 ? chordMarkup(lang, t, path(lang, "tabs")) : "",
        i === 3 ? tabsMarkup(lang, path(lang, "chords"), t.nav[2]) : "",
      ];
      const schema = {
        "@context": "https://schema.org",
        "@type": index ? "WebApplication" : "MobileApplication",
        name: index ? heading + " | FreeTune" : "FreeTune",
        description: desc,
        url: canonical,
        inLanguage: lang,
        operatingSystem: index ? "Web" : "Android, iOS",
        applicationCategory: "MultimediaApplication",
        ...(!index ? { downloadUrl: stores } : {}),
      };
      const html = `<!doctype html>
<html lang="${lang}" dir="${rtl(lang) ? "rtl" : "ltr"}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title}</title><meta name="description" content="${desc}">
${live ? "" : '<meta name="robots" content="noindex">'}
${env.GOOGLE_SITE_VERIFICATION?.match(/^[\w-]+$/) ? `<meta name="google-site-verification" content="${env.GOOGLE_SITE_VERIFICATION}">` : ""}
<meta name="apple-itunes-app" content="app-id=6842575466">
<link rel="canonical" href="${canonical}">
${alternate.map(([l, h]) => `<link rel="alternate" hreflang="${l}" href="${h}">`).join("\n")}
<meta property="og:type" content="website"><meta property="og:title" content="${title}"><meta property="og:description" content="${desc}"><meta property="og:url" content="${canonical}"><meta property="og:image" content="${base}/icon.png">
<link rel="preload" as="font" type="font/woff2" crossorigin href="/fast/body.woff2">
${i === 1 ? '<link rel="preload" as="image" media="(max-width: 480px)" href="/fast/cabinet-small.webp"><link rel="preload" as="image" media="(width > 480px)" href="/fast/cabinet-rock-decals.webp">' : ""}
${i === 0 || i === 2 ? '<link rel="preload" as="image" media="(max-width: 480px)" href="/fast/guitar-small.webp"><link rel="preload" as="image" media="(width > 480px)" href="/fast/guitar.webp"><link rel="preload" as="font" type="font/woff2" crossorigin href="/fast/roboto.woff2">' : ""}
<link rel="icon" href="/fast/icon.webp"><link rel="modulepreload" href="${asset("/icons.js")}"><link rel="stylesheet" href="${asset("/style.css")}">
${toolAssets[i] ?? ""}
<script type="application/ld+json">${JSON.stringify(schema)}</script><script type="module" src="${asset("/app.js")}"></script></head>
<body data-page="${page}" data-metric="${slug.replace("/", "-")}" data-preset="${detail?.key ?? ""}" data-exercise="${detail?.sequence.join(" ") ?? ""}"><header class="wrap">${brand}<nav>${navigation}</nav>
<details class="language"><summary aria-label="${t.menu}">${icon("globe")}${lang.toUpperCase()}${icon("down")}</summary><div><input type="search" placeholder="${mobile(lang).LanguageSearch}" aria-label="${t.menu}"><span role="status" hidden>${mobile(lang).LanguageNoResults}</span>${langs.map((l) => `<a dir="auto" lang="${l}" ${l === lang ? 'aria-current="true"' : ""} href="${path(l,detail && primary.includes(l) ? slug : page)}">${translations[l].name} <small>${l}</small></a>`).join("")}</div></details><details class="install"><summary class="get"${index ? ' id="download"' : ""}>${icon("download")}<span>${t.get}</span></summary><div class="popover">${badges}</div></details></header>
<main><section class="hero wrap ${page ? "inner" : ""}"><div>${toolHome ? "" : `<div class="tag">${i < 0 ? icon("wave") : toolIcon(i)} ${detail ? `<a href="${path(lang,page)}">${t.heads[i]}</a>` : index ? t.online : t.badge}</div>`}
<h1>${index ? headline : t.hero[0] + "<br><em>" + t.hero[1] + "</em>"}</h1><p>${detail?.tip ?? desc}</p>${index ? "" : badges}</div>
${index ? tools[i] : tabs}
${exercise || guide}
${inlineFooter ? footer : ""}</section>

${index ? "" : `<section class="wrap story" id="download">${showcase(t)}
     ${t.faq.map(disclosure).join("")}</section>`}
</main>
${inlineFooter ? "" : footer}</body></html>`;
      mkdirSync("dist" + url, { recursive: true });
      writeFileSync("dist" + url + "index.html", html);
      if (lang === "uk" && !detail) {
        const entry = "dist" + path("", page);
        mkdirSync(entry, { recursive: true });
        writeFileSync(entry + "index.html", html);
      }
      map.push(canonical);
      if (exampleLinks || detail) modified.set(canonical, "2026-12-31");
    }
  }
if (new Set(map).size !== map.length) throw Error("Duplicate sitemap URL");
// Keep hreflang in the HTML. Both discovery formats share one canonical list.
writeFileSync(
  "dist/sitemap.xml",
  '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' +
    map.map(url => '<url><loc>' + url.replaceAll('&', '&amp;') + '</loc>' +
      (modified.has(url) ? '<lastmod>' + modified.get(url) + '</lastmod>' : '') +
      '</url>').join('\n') +
    '\n</urlset>\n',
);
writeFileSync("dist/sitemap.txt", map.join("\n") + "\n");
writeFileSync(
  "dist/robots.txt",
  "User-agent: *\nAllow: /\nDisallow: /_metrics/\nSitemap: " + base + "/sitemap.xml\n",
);
writeFileSync(
  "dist/404.html",
  '<!doctype html><meta charset="utf-8"><title>404 | FreeTune</title><link rel="stylesheet" href="/style.css"><main class="wrap"><h1>404</h1><a href="/">English</a> · <a href="/uk/">Українська</a> · <a href="/ru/">Русский</a></main>',
);
