import test, { after } from "node:test";
after(() => execFileSync(process.execPath, ["build.mjs"]));
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { pitch, stringCents } from "../src/pitch.js";

test("guitar tuning ignores pitches closer to another octave", () => {
  for (const ref of [65.41, 82.407, 110, 196, 329.628, 440]) {
    for (const cents of [-2400, -1200, -650, 650, 1200, 2400])
      assert.equal(stringCents(ref * 2 ** (cents / 1200), ref), null);
    for (const cents of [-300, -35, 0, 35, 300])
      assert.ok(Math.abs(stringCents(ref * 2 ** (cents / 1200), ref) - cents) < 1e-6);
  }
});

test("standard tuning with harmonics and detuning", () => {
  for (const rate of [44100, 48000, 96000])
    for (const freq of [82.407, 110, 146.832, 196, 246.942, 329.628])
      for (const cents of [-35, 0, 35]) {
        const target = freq * 2 ** (cents / 1200);
        const input = Float32Array.from({ length: 4096 }, (_, n) => {
          const phase = (2 * Math.PI * n * target) / rate;
          return (
            0.5 * Math.sin(phase) +
            0.2 * Math.sin(2 * phase) +
            0.1 * Math.sin(3 * phase)
          );
        });
        assert.ok(Math.abs(1200 * Math.log2(pitch(input, rate) / target)) < 1);
      }
  assert.equal(pitch(new Float32Array(4096), 48000), null);
});
test("all translated static pages and internal links", () => {
  execFileSync(process.execPath, ["build.mjs"], {
    env: {
      ...process.env,
      SITE_URL: "https://example.org",
      CF_PAGES_BRANCH: "",
    },
  });
  assert.equal(readFileSync("dist/robots.txt", "utf8"),
    "User-agent: *\nAllow: /\nDisallow: /_metrics/\nSitemap: https://example.org/sitemap.xml\n");
  const sitemap = readFileSync("dist/sitemap.xml", "utf8");
  const entries = [...sitemap.matchAll(/<loc>(.*?)<\/loc>/g)].map(m => m[1]);
  assert.equal(entries.length, langs.length * 5 + 90);
  assert.equal(new Set(entries).size, entries.length);
  assert.deepEqual(readFileSync("dist/sitemap.txt", "utf8").trim().split("\n"), entries);
  const titles = new Set();
  for (const language of ["en", "uk", "ru"])
    for (const slug of ["", "tuner/", "metronome/", "chords/", "tabs/"]) {
      const route = "/" + (language + "/") + slug;
      const page = readFileSync("dist" + route + "index.html", "utf8");
      titles.add(page.match(/<title>(.*?)<\/title>/)[1]);
      assert.ok(page.includes('lang="' + language + '"'));
      assert.ok(
        page.includes(
          'rel="canonical" href="https://example.org' + route + '"',
        ),
      );
      assert.equal(page.match(/hreflang=/g).length, langs.length + 1);
      assert.ok(
        sitemap.includes("<loc>https://example.org" + route + "</loc>"),
      );
      assert.doesNotMatch(page, /undefined|noindex/);
      JSON.parse(page.match(/application\/ld\+json">(.*?)<\/script>/)[1]);
      for (const [, file] of page.matchAll(/(?:href|src)="(\/[^"]*)"/g))
        assert.ok(existsSync("dist" + new URL(file, "https://example.org").pathname));
    }
  assert.equal(titles.size, 15);
});

test("tool controls use scalable icons and localized names", () => {
  for (const language of ["uk", "ru", "en", "de", "ar", "ja"]) {
    for (const slug of ["", "tuner/", "metronome/", "chords/", "tabs/"]) {
      const html = readFileSync(`dist/${language}/${slug}index.html`, "utf8");
      const nav = html.match(/<nav>(.*?)<\/nav>/)[1];
      assert.equal(nav.match(/<svg class="ico"/g)?.length, 4);
      assert.equal(nav.match(/class="tool-link"/g)?.length, 4);
      assert.doesNotMatch(html, /class="wrap shelf"/);
      assert.match(html, /type="search"[^>]*><span role="status" hidden>[^<]+<\/span>/);
      if (slug === "tabs/") {
        const label = nav.match(/href="[^"]+\/chords\/">.*?<span>([^<]+)<\/span>/)?.[1];
        assert.ok(label && html.includes(`class="sheetHead"><a href="/${language}/chords/" aria-label="${label}"`));
      }
      assert.equal(html.includes('class="feature"'), slug === "");
      if (!slug) {
        assert.equal(html.match(/role="tab"/g)?.length, 4);
        assert.equal(html.match(/data-src="\//g)?.length, 3);
        assert.ok(html.includes('loading="lazy" src="/recognize.jpg"'));
        assert.equal(html.match(/class="stores"/g)?.length, 2);
        assert.equal(html.match(/role="tabpanel"/g)?.length, 4);
        assert.equal(html.match(/aria-selected="true"/g)?.length, 1);
        for (const screen of ["recognize", "play", "rhythm", "tabs"]) {
          assert.ok(html.includes(`aria-controls="view-${screen}"`));
          assert.ok(html.includes(`aria-labelledby="show-${screen}"`));
        }
      }
      assert.equal(html.match(/id="download"/g)?.length, 1);
      if (["uk", "ru", "en"].includes(language)) {
        const main = html.match(/<main>([\s\S]+)<\/main>/)[1];
        assert.equal(main.match(/<details>/g)?.length, 2);
        assert.equal(main.includes('class="wrap guide tool-help"'), Boolean(slug));
        assert.equal(main.includes('<footer class="wrap">'), Boolean(slug));
        assert.match(main, /<h1>.*<em>.+<\/em><\/h1>/);
      }
      const install = html.match(/<details class="install">(.*?)<\/details>/)[1];
      assert.match(install, /data-store="ios"/);
      assert.match(install, /data-store="android"/);
      assert.equal(nav.match(/aria-current="page"/g)?.length ?? 0, slug ? 1 : 0);
      assert.doesNotMatch(html, /<button[^>]*>\s*[▶◀■♫🔴⊙Ⅱ⌄↗⋮]/u);
      assert.doesNotMatch(html, /undefined|🎙/u);
      for (const [svg] of html.matchAll(/<svg class="ico"[^>]*>/g)) {
        assert.match(svg, /viewBox="0 0 24 24"/);
        assert.match(svg, /aria-hidden="true"/);
      }
    }
  }
});

test("mobile tunings, bridge alignment and recorded strings", async () => {
  const { guitarTunings } = await import("../dist/tuner-assets/tunings.js");
  const { guitarLayout, guitarStringSpan } = await import(
    "../dist/tuner-assets/guitar-layout.js"
  );
  const { default: instrument } = await import(
    "../dist/tuner-assets/instrument.js"
  );
  assert.equal(Object.keys(guitarTunings).length, 33);
  for (const [w, h] of [
    [320, 595],
    [390, 680],
    [420, 836],
    [390, 844],
    [500, 805],
  ]) {
    const frame = guitarLayout(w, h);
    const span = guitarStringSpan(frame, frame.stringBottom);
    assert.ok(
      Math.abs(
        frame.stringBottom -
          frame.artwork.top -
          (frame.artwork.height * 1748) / 1846,
      ) < 1e-6,
    );
    assert.ok(span.left > 20 && span.left + span.width < w - 20);
  }
  for (const { notes } of Object.values(guitarTunings)) {
    assert.equal(notes.length, 6);
    for (const midi of notes) {
      const f = 440 * 2 ** ((midi - 69) / 12);
      const samples = Float32Array.from({ length: 2048 }, (_, i) =>
        Math.sin((i * 2 * Math.PI * f) / 24000),
      );
      assert.ok(Math.abs(1200 * Math.log2(pitch(samples, 24000) / f)) < 1);
    }
  }
  for (const [index, ref] of instrument.refs.entries()) {
    const pcm = readFileSync("dist/tuner-assets/" + index + ".pcm");
    const sample = Float32Array.from(
      new Int16Array(pcm.buffer, pcm.byteOffset + 20480, 2048),
      (v) => v / 32768,
    );
    assert.ok(
      Math.abs(1200 * Math.log2(pitch(sample, 22050) / ref.frequency)) < 6,
    );
  }
  for (const lang of ["en/", "uk/", "ru/"]) {
    const page = readFileSync("dist/" + lang + "tuner/index.html", "utf8");
    const locale = JSON.parse(
      readFileSync(
        "../src/locales/" +
          (lang === "uk/" ? "ua" : lang === "ru/" ? "ru" : "en") +
          ".json",
      ),
    );
    assert.ok(page.includes(locale.GuitarTuning));
    assert.ok(page.includes('src="/fast/guitar.webp"'));
    assert.match(page, /src="\/tuner\.js\?v=[0-9a-f]{12}"/);
  }
});
test("quiet input and all mobile metronome settings", async () => {
  const wave = Float32Array.from(
    { length: 2048 },
    (_, i) => 0.001 * Math.sin((2 * Math.PI * 110 * i) / 24000),
  );
  assert.ok(Math.abs(pitch(wave, 24000) - 110) < 0.1);
  const m = await import("../dist/metro/model.js");
  const { default: rates } = await import("../dist/metro/rates.js");
  for (let bpm = 30; bpm <= 300; bpm++)
    assert.equal(m.tempoAtWeight(m.weightPosition(bpm)), bpm);
  for (const meter of m.meters)
    for (const groove of m.drumGrooves) {
      const p = m.yamahaPattern(groove, meter);
      assert.ok(p.hits.length);
      for (const [pos, name] of p.hits)
        assert.ok(pos >= 0 && pos < p.beats && rates[name], name + " " + pos);
    }
  for (const name of Object.keys(rates))
    assert.ok(readFileSync("dist/metro/" + name + ".pcm").length > 1000);
  for (const sound of ["wood", "click", "electric"])
    for (const kind of [1, 2])
      assert.equal(
        readFileSync("dist/metro/" + sound + kind + ".wav").toString(
          "ascii",
          0,
          4,
        ),
        "RIFF",
      );
  for (const meter of m.meters) {
    const beats = parseInt(meter, 10);
    const settings = { ...m.defaultMetronome, meter, accent: true, accentBeats: [beats] };
    for (let pulse = 0; pulse < 2 * beats; pulse++) {
      assert.equal(m.clickPulse(settings, pulse, beats).kind === 2, pulse % beats === beats - 1);
    }
  }
  assert.equal(m.metronomeBeatMs(m.defaultMetronome), 750);
});
test("app chord catalog, fingerings and split measures", async () => {
  const m = await import("../dist/chord-model.js");
  assert.equal(new Set(m.chordCatalog).size, 96);
  assert.deepEqual(m.selectedChordShape("Am").frets, [null, 0, 2, 2, 1, 0]);
  for (const chord of m.chordCatalog) {
    const shape = m.selectedChordShape(chord),
      options = m.chordShapeOptions(chord, shape.index);
    assert.ok(options.some((o) => o.index === shape.index));
    for (const { frets } of options) {
      const { start, fretCount } = m.geometry(frets);
      assert.equal(frets.length, 6);
      assert.ok(
        frets.every(
          (n) => n === null || n === 0 || (n >= start && n < start + fretCount),
        ),
      );
    }
  }
  assert.deepEqual(m.measurePosition([["Am", "C"], ["G"]], 0, 2, 4), {
    index: 0,
    part: 1,
  });
  assert.deepEqual(m.measurePosition(m.initial, 3, 4, 4), {
    index: 0,
    part: 0,
  });
});
import { langs } from "../build-languages.mjs";
import { route } from "../src/locale-router.js";
test("entry routing, language priority and direct links", () => {
  const entry = (country, accept, cookie = "", path = "/tuner/?code=a") => {
    const request = new Request("https://example.org" + path, {
      headers: { "Accept-Language": accept, Cookie: cookie },
    });
    request.cf = { country };
    const result = route(request, { ASSETS: { fetch: () => null } }, langs);
    return result?.headers.get("Location");
  };
  assert.equal(entry("UA", "ru,en"), "https://example.org/uk/tuner/?code=a");
  assert.equal(
    entry("UA", "en", "a=1; ft_lang=pl"),
    "https://example.org/pl/tuner/?code=a",
  );
  assert.equal(
    entry("US", "ru;q=0,fr;q=.5,de-AT;q=.9", "", "/"),
    "https://example.org/de/",
  );
  assert.equal(
    entry("FR", "zh-TW", "", "/tabs"),
    "https://example.org/zh-Hant/tabs/",
  );
  assert.equal(
    entry("UA", "ru", "ft_lang=bad", "/chords/"),
    "https://example.org/uk/chords/",
  );
  assert.equal(entry("US", "xx"), "https://example.org/en/tuner/?code=a");
  assert.equal(entry(undefined, "ru"), "https://example.org/uk/tuner/?code=a");
  assert.equal(entry("UA", "uk", "ft_lang=fr", "/en/"), undefined);
});
test("every app locale has all five pages, valid tool data and a language menu", () => {
  assert.equal(langs.length, 80);
  const urls = new Set(readFileSync("dist/sitemap.txt", "utf8").trim().split("\n"));
  for (const lang of langs)
    for (const slug of ["", "chords/", "metronome/", "tuner/", "tabs/"]) {
      const html = readFileSync(
        "dist/" + lang + "/" + slug + "index.html",
        "utf8",
      );
      assert.ok(html.includes('<html lang="' + lang + '"'));
      const url = "https://example.org/" + lang + "/" + slug;
      assert.ok(urls.has(url), url);
      assert.doesNotMatch(html, /name="robots" content="noindex"/);
      assert.ok(html.includes(`rel="canonical" href="${url}"`), url);
      assert.ok(html.includes(`hreflang="${lang}" href="${url}"`), url);
      assert.equal(html.match(/<a dir="auto" lang=/g).length, langs.length);
      assert.ok(!/undefined|\[object Object\]/.test(html), lang + slug);
      for (const match of html.matchAll(/data-(?:labels|strings)='([^']*)'/g))
        JSON.parse(match[1].replaceAll("&#39;", "'"));
    }
});
test("home preview, guitar clip and starter tab use the same note timeline", async () => {
  const { example } = await import("../build-demo.mjs");
  const { emptyTablature, normalizeTablature, TAB_TICKS_PER_BEAT } =
    await import("../dist/score/tablature.js");
  const home = readFileSync("dist/ru/index.html", "utf8");
  const sheet = readFileSync("dist/ru/tabs/index.html", "utf8");
  const labels = JSON.parse(sheet.match(/data-words='([^']+)'/)[1].replaceAll("&#39;", "'").replaceAll("&amp;", "&"));
  assert.deepEqual(labels.example, example);
  const score = normalizeTablature({ ...emptyTablature(), ...example });
  assert.equal(score.notes.length, example.notes.length);
  assert.equal(score.barCount, example.barCount);
  const cells = [...home.matchAll(/grid-column:(\d+);grid-row:(\d+)">(\d+)<\/span>/g)];
  assert.equal(cells.length, score.notes.length);
  const clip = readFileSync("dist/example.wav");
  const version = createHash("sha256").update(clip).digest("hex").slice(0, 12);
  assert.ok(home.includes(`<audio preload="none" src="/example.wav?v=${version}">`));
  const framesPerTick = clip.readUInt32LE(24) * 60 / score.tempo / TAB_TICKS_PER_BEAT;
  const samples = new Int16Array(clip.buffer, clip.byteOffset + 44, (clip.length - 44) / 2);
  assert.equal(samples.length, Math.round(score.barCount * score.beatsPerBar * TAB_TICKS_PER_BEAT * framesPerTick));
  score.notes.forEach(({ string, fret, tick, duration }, i) => {
    assert.deepEqual(cells[i].slice(1).map(Number), [1 + i % 4, 7 - string, fret]);
    assert.equal(tick, i * duration);
    assert.ok(samples.subarray(tick * framesPerTick, (tick + duration) * framesPerTick).some(x => Math.abs(x) > 1000));
  });
});

test("mobile tablature editor and score rendering", async () => {
  const { importMusicXml } = await import("../dist/score/tablature-musicxml-import.js");
  assert.throws(() => importMusicXml("<!ENTITY", "tab.xml"), /TabXmlInvalid/);
  const m = await import("../dist/score/tablature.js"),
    e = await import("../dist/score/tablature-editor.js"),
    layout = await import("../dist/score/layout.js"),
    staff = await import("../dist/score/staff.js"),
    xml = await import("../dist/score/tablature-score.js");
  let tab = m.emptyTablature();
  for (let i = 0; i < 8; i++)
    tab = e.putTabNote(tab, {
      string: i % 6,
      fret: i,
      tick: 12 * i,
      duration: 12,
    }).tab;
  assert.equal(e.tabBarCoverage(tab, 0).covered, 96);
  assert.equal(e.putTabNote(tab, tab.notes[0]).error, "TabNoteCollision");
  assert.equal(
    layout.enterDigit(
      { tick: 0, string: 1, fret: 2, time: 100 },
      { tick: 0, string: 1 },
      4,
      500,
    ),
    24,
  );
  const doubled = e.insertTabBar(
    tab,
    1,
    e.copyTabBar(tab, 0),
    undefined,
    "duplicate",
  ).tab;
  assert.equal(doubled.notes.length, 16);
  assert.equal(e.deleteTabBar(doubled, 0).tab.notes.length, 8);
  for (const mode of layout.scoreModes) {
    const { html } = staff.system(
      tab,
      0,
      mode.key,
      12,
      { tick: 0, string: 0 },
      360,
    );
    assert.doesNotMatch(html, /undefined|NaN/);
    if (mode.key !== "tabs") {
      // Eight eighth notes in 4/4 form two beamed groups without extra flags.
      assert.equal(html.match(/stroke-width="2\.5"/g)?.length, 6);
      // The horizontal coverage indicator also has width 1.5.
      const strokes = [...html.matchAll(/stroke-width="1\.5" d="M\S+ (\S+)L\S+ ([^"]+)"/g)];
      assert.equal(strokes.filter(([, y1, y2]) => y1 !== y2).length, 0);
    }
    assert.equal(
      html.match(/<ellipse/g)?.length || 0,
      mode.key === "tabs" ? 0 : 8,
    );
    assert.equal(
      html.match(/data-tick=/g)?.length || 0,
      mode.key === "notes" ? 0 : 8,
    );
  }
  assert.match(xml.tablatureMusicXml(tab, "FreeTune", true), /<fret>7<\/fret>/);
  const { langs } = await import("../build-languages.mjs");
  for (const lang of langs) {
    const html = readFileSync("dist/" + lang + "/tabs/index.html", "utf8");
    const labels = JSON.parse(
      html
        .match(/data-words='([^']+)'/)[1]
        .replaceAll("&#39;", "'")
        .replaceAll("&amp;", "&"),
    );
    for (const k of [
      "TabTitle",
      "TabShowKeypad",
      "TabViewNotes",
      "TabPlay",
      "TabExportScore",
      "TabUndo",
      "TabImportXml",
    ])
      assert.ok(labels[k], lang + k);
  }
});
test("old production hostname redirects to the custom domain", () => {
  for (const path of [
    "/",
    "/uk/tabs/?ref=home",
    "/ru/tuner/",
    "/sitemap.xml",
  ]) {
    const r = route(
      new Request("https://freetune-guitar.pages.dev" + path),
      {},
      langs,
    );
    assert.equal(r.status, 301);
    assert.equal(r.headers.get("location"), "https://freetune.pp.ua" + path);
  }
});

test("tool modules reference the current dependency versions", () => {
  for (const [entry, dependency] of [
    ["tuner.js", "pitch.js"],
    ["app.js", "icons.js"],
    ["chords.js", "dial.js"],
    ["metro/metronome.js", "metro/model.js"],
    ["score/tabs.js", "score/tablature-musicxml-import.js"],
    ["score/tablature-musicxml-import.js", "score/tablature.js"],
  ]) {
    const hash = createHash("sha256").update(readFileSync("dist/" + dependency)).digest("hex");
    const code = readFileSync("dist/" + entry, "utf8");
    assert.ok(code.includes("/" + dependency.split("/").at(-1) + "?v=" + hash.slice(0, 12)), entry);
  }
});

test("campaign links lead to FreeTune in both stores for every language and tool", () => {
  const worker = readFileSync("dist/_worker.js", "utf8");
  const languages = JSON.parse(worker.match(/const supported=(\[.*?\]);/)[1]);
  assert.ok(languages.length >= 80);
  for (const lang of languages) for (const slug of ["", "tuner/", "metronome/", "chords/", "tabs/"]) {
    const html = readFileSync("dist/" + lang + "/" + slug + "index.html", "utf8");
    assert.equal((html.match(/<meta name="apple-itunes-app" content="app-id=6842575466">/g) ?? []).length, 1);
    const links = [...html.matchAll(/href="([^"]+)" data-store="(ios|android)"/g)];
    if (slug) assert.equal(links.length, 2, lang + "/" + slug);
    assert.equal(new Set(links.map(m => m[2])).size, 2);
    for (const [, href, platform] of links) {
      const url = new URL(href.replaceAll("&amp;", "&"));
      if (platform === "ios") {
        assert.equal(url.hostname, "apps.apple.com");
        assert.ok(url.pathname.endsWith("/id6842575466"));
        assert.equal(url.searchParams.get("ct"), "freetune_web");
        assert.ok(url.searchParams.has("pt"));
      } else {
        assert.equal(url.hostname, "play.google.com");
        assert.equal(url.searchParams.get("id"), "com.freetune");
        assert.equal(new URLSearchParams(url.searchParams.get("referrer")).get("utm_campaign"), "freetune_web");
      }
    }
  }
});

test("topic pages match the live app, link back to their tool and have distinct metadata", async () => {
  const { practice } = await import("../build-practice.mjs");
  const sitemap = readFileSync("dist/sitemap.xml","utf8");
  const titles = new Set();
  for (const lang of ["uk","en","ru"]) for (const page of ["tuner","chords"]) {
    const parent = readFileSync("dist/"+lang+"/"+page+"/index.html","utf8");
    const presets = practice(lang, page);
    assert.doesNotMatch(parent, /class="wrap guide practice"|class="preview"/);
    const choices = parent.match(/<div class="choices">(.*?)<\/div>/)[1];
    assert.equal(choices.match(/<a href=/g).length, presets.length);
    for (const item of presets) {
      const url = "/" + lang + "/" + item.route + "/";
      const html = readFileSync("dist"+url+"index.html","utf8");
      assert.equal(html.match(/hreflang=/g).length, 4);
      assert.ok(!html.includes(`<h2>${item.group}</h2>`));
      assert.ok(choices.includes('href="'+url+'"'));
      assert.ok(html.includes('href="'+url+'" aria-current="true"'));
      assert.ok(html.includes('data-preset="'+item.key+'"'));
      assert.ok(html.includes(item.pattern));
      assert.ok(html.includes('href="/'+lang+'/'+page+'/"'));
      assert.ok(sitemap.includes(url+"</loc>"));
      assert.ok(!/undefined|\[object Object\]/.test(html));
      titles.add(html.match(/<title>(.*?)<\/title>/)[1]);
    }
  }
  assert.equal(titles.size,90);
});

test("fast images and fonts stay within their delivery budgets", () => {
  for (const [name,kb] of Object.entries({"guitar-small.webp":165,"cabinet-small.webp":125,"body.woff2":36,"italic.woff2":96,"roboto.woff2":70})) {
    const bytes = readFileSync("dist/fast/"+name);
    assert.ok(bytes.length < kb*1024,name);
    assert.equal(bytes.toString("ascii",0,4),name.endsWith(".woff2")?"wOF2":"RIFF");
  }
});

test("practice links stay in the same language and point to canonical pages", () => {
  const xml = readFileSync("dist/sitemap.xml", "utf8");
  const entries = [...xml.matchAll(/<url><loc>([^<]+)<\/loc>(?:<lastmod>([^<]+)<\/lastmod>)?<\/url>/g)];
  const paths = new Set(entries.map(([, url]) => new URL(url).pathname));
  assert.equal(paths.size, langs.length * 5 + 90);
  for (const [, url, date] of entries) {
    const path = new URL(url).pathname;
    const lang = path.split("/")[1];
    if (!["uk","ru","en"].includes(lang)) continue;
    assert.match(date, /^\d{4}-\d{2}-\d{2}$/);
    const main = readFileSync("dist"+path+"index.html","utf8").split("<main>")[1].split("</main>")[0];
    const section = main.match(/<p class="example">([\s\S]*?)<\/p>/)?.[1] ??
      main.match(/<section class="wrap guide practice">([\s\S]*?)<\/section>/)?.[1];
    assert.ok(section, path);
    const targets = [...section.matchAll(/<a href="([^"]+)"/g)].map(m => m[1]);
    assert.ok(targets.length, path);
    for (const target of targets) {
      assert.ok(target.startsWith("/"+lang+"/") && paths.has(target), path+" to "+target);
      assert.notEqual(target, path);
    }
    if (path.endsWith("/tuner/drop-d/")) assert.ok(section.includes("6 · E2 → D2"));
  }
});
