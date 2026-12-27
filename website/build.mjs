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
const icons = [
  "M3 10v4m4-8v12m5-16v20m5-16v12m4-8v4",
  "M5 21 10 3h4l5 18ZM12 17l8-13M8 17h8",
  "M4 5h16M4 12h16M4 19h16M7 3v18m5-18v18m5-18v18M7 9h.1M12 16h.1",
  "M3 6h18M3 12h6m6 0h6M3 18h18M11 9h2v6",
];
const svg = (shape) =>
  `<svg viewBox="0 0 24 24" aria-hidden="true">${shape}</svg>`;
const icon = (i) =>
  svg(
    `<path stroke="currentColor" stroke-width="1.6" stroke-linecap="round" fill="none" d="${icons[i]}"/>`,
  );
rmSync("dist", { recursive: true, force: true });
cpSync("public", "dist", { recursive: true });
for (const file of ["app.js", "style.css", "pitch.js"])
  cpSync("src/" + file, "dist/" + file);
await buildTuner();
await buildMetronome();
buildChords();
await buildTabs();
buildRouting();
const map = [];
for (const lang of langs)
  for (const [index, page] of pages.entries()) {
    const t = translations[lang],
      i = index - 1,
      url = path(lang, page),
      canonical = base + url;
    const desc = index ? t.desc[i] : t.intro;
    const alternate = [...primary, "x-default"].map((l) => [
      l,
      base + path(l === "x-default" ? "" : l, page),
    ]);
    const brand = `<a class="brand" href="${path(lang, "")}"><img width="42" height="42" src="/fast/icon.webp" alt="">FreeTune</a>`;
    const badges = `<div class="stores">${campaigns.map((href, k) => `<a href="${href.replaceAll("&", "&amp;")}" data-store="${k ? "android" : "ios"}">${svg(logos[k])}<span><small>${t.stores[k]}</small>${k ? "Google Play" : "App Store"}</span></a>`).join("")}</div>`;
    const play = `<button class="primary" id="play" data-play="${t.play}" data-stop="${t.stop}">▶ ${t.play}</button>`;
    const tabs = `<div class="panel tab"><div class="row"><strong>${icon(0)} ${t.demo}</strong><span>Am · 80 BPM</span></div><div id="grid"></div><div class="row">${play}<a href="${path(lang, "tabs")}">${t.nav[3]} ↗</a></div></div>`;
    const tools = [
      i === 0 ? tunerMarkup(lang, t) : "",
      i === 1 ? metroMarkup(lang) : "",
      i === 2 ? chordMarkup(lang, t, path(lang, "tabs")) : "",
      i === 3 ? tabsMarkup(lang, path(lang, "chords")) : "",
    ];
    const schema = {
      "@context": "https://schema.org",
      "@type": index ? "WebApplication" : "MobileApplication",
      name: index ? t.heads[i] + " | FreeTune" : "FreeTune",
      description: desc,
      url: canonical,
      inLanguage: lang,
      operatingSystem: index ? "Web" : "Android, iOS",
      applicationCategory: "MultimediaApplication",
      ...(!index ? { downloadUrl: stores } : {}),
    };
    const html = `<!doctype html>
<html lang="${lang}" dir="${rtl(lang) ? "rtl" : "ltr"}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${t.title[index]}</title><meta name="description" content="${desc}">
${live && primary.includes(lang) ? "" : '<meta name="robots" content="noindex">'}
${env.GOOGLE_SITE_VERIFICATION?.match(/^[\w-]+$/) ? `<meta name="google-site-verification" content="${env.GOOGLE_SITE_VERIFICATION}">` : ""}
<link rel="canonical" href="${canonical}">
${alternate.map(([l, h]) => `<link rel="alternate" hreflang="${l}" href="${h}">`).join("\n")}
<meta property="og:type" content="website"><meta property="og:title" content="${t.title[index]}"><meta property="og:description" content="${desc}"><meta property="og:url" content="${canonical}"><meta property="og:image" content="${base}/icon.png">
<link rel="preload" as="font" type="font/woff2" crossorigin href="/fast/body.woff2">
${i === 1 ? '<link rel="preload" as="image" href="/fast/cabinet-rock-decals.webp">' : ""}
${i === 0 || i === 2 ? '<link rel="preload" as="image" href="/fast/guitar.webp"><link rel="preload" as="font" type="font/woff2" crossorigin href="/fast/roboto.woff2">' : ""}
<link rel="icon" href="/fast/icon.webp"><link rel="stylesheet" href="/style.css">
${i === 0 ? '<link rel="stylesheet" href="/tuner.css"><script type="module" src="/tuner.js"></script>' : ""}
${i === 1 ? '<link rel="stylesheet" href="/metro/metronome.css"><script type="module" src="/metro/metronome.js"></script>' : ""}
${i === 2 ? '<link rel="stylesheet" href="/chords.css"><script type="module" src="/chords.js"></script>' : ""}
${i === 3 ? '<link rel="stylesheet" href="/score/tabs.css"><script type="module" src="/score/tabs.js"></script>' : ""}
<script type="application/ld+json">${JSON.stringify(schema)}</script><script type="module" src="/app.js?v=metrics2"></script></head>
<body data-page="${page}"><header class="wrap">${brand}<nav>${t.nav.map((n, j) => `<a ${i === j ? 'aria-current="page"' : ""} href="${path(lang, pages[j + 1])}">${n}</a>`).join("")}</nav>
<details class="language"><summary aria-label="${t.menu}">${lang.toUpperCase()} ⌄</summary><div><input type="search" placeholder="${mobile(lang).LanguageSearch}" aria-label="${t.menu}">${langs.map((l) => `<a dir="auto" lang="${l}" ${l === lang ? 'aria-current="true"' : ""} href="${path(l, page)}">${translations[l].name} <small>${l}</small></a>`).join("")}</div></details><a class="get" href="#download">${t.get} ↓</a></header>
<main><section class="hero wrap ${page ? "inner" : ""}"><div><div class="tag">${icon(i < 0 ? 0 : i)} ${index ? t.online : t.badge}</div>
<h1>${index ? t.heads[i] : t.hero[0] + "<br><em>" + t.hero[1] + "</em>"}</h1><p>${desc}</p>${index ? "" : badges}</div>
${index ? tools[i] : tabs}</section>
${index ? `<section class="wrap guide"><div class="tag">${t.guide}</div><h2>${t.help[i][0]}</h2><p>${t.help[i][1]}</p><p>${t.help[i][2]}</p>${i === 0 ? "<p>" + t.mic[7] + "</p>" : ""}</section>` : ""}
<section class="wrap shelf"><div class="tag">${t.online}</div><h2>${t.tools}</h2><div class="cards">${t.nav.map((n, j) => `<a href="${path(lang, pages[j + 1])}">${icon(j)}<span>↗</span><h3>${n}</h3><p>${t.desc[j]}</p></a>`).join("")}</div></section>
<section class="wrap story"><div class="feature"><figure><img src="/play.webp" loading="lazy" width="540" height="1105" alt="${t.screen}"><figcaption>${t.screen}</figcaption></figure><div><div class="tag">${t.app}</div><h2>${t.more}</h2><div class="steps">${t.steps.map(([h, p], k) => `<article><b>0${k + 1}</b><h3>${h}</h3><p>${p}</p></article>`).join("")}</div></div></div>
${(index && t.toolFaq ? [t.toolFaq[i], ...t.faq] : t.faq).map(([q, a]) => `<details><summary>${q}</summary><p>${a}</p></details>`).join("")}</section>
<section class="wrap" id="download"><img src="/fast/icon.webp" alt="" width="72" height="72"><h2>FreeTune</h2><p>${t.footer}</p>${badges}</section></main>
<footer class="wrap">${brand}<a href="https://pro100dimka.github.io/guitar-chords-app/support.html#${lang}">${t.support}</a><a href="https://pro100dimka.github.io/guitar-chords-app/privacy.html#${lang === "uk" ? "ua" : lang}">${t.privacy}</a></footer></body></html>`;
    mkdirSync("dist" + url, { recursive: true });
    writeFileSync("dist" + url + "index.html", html);
    if (lang === "uk") {
      const entry = "dist" + path("", page);
      mkdirSync(entry, { recursive: true });
      writeFileSync(entry + "index.html", html);
    }
    if (primary.includes(lang))
      map.push(
        `<url><loc>${canonical}</loc>${alternate.map(([l, h]) => `<xhtml:link rel="alternate" hreflang="${l}" href="${h}"/>`).join("")}</url>`,
      );
  }
writeFileSync(
  "dist/sitemap.xml",
  `<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">${map.join("\n")}</urlset>`,
);
writeFileSync(
  "dist/robots.txt",
  "User-agent: *\nAllow: /\nSitemap: " + base + "/sitemap.xml\n",
);
writeFileSync(
  "dist/404.html",
  '<!doctype html><meta charset="utf-8"><title>404 | FreeTune</title><link rel="stylesheet" href="/style.css"><main class="wrap"><h1>404</h1><a href="/">English</a> · <a href="/uk/">Українська</a> · <a href="/ru/">Русский</a></main>',
);
