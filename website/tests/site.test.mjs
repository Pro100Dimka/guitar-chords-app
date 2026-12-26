import test, { after } from "node:test";
after(() => execFileSync(process.execPath, ["build.mjs"]));
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { pitch } from "../src/pitch.js";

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
  const sitemap = readFileSync("dist/sitemap.xml", "utf8");
  assert.equal(sitemap.match(/<loc>/g).length, 15);
  const titles = new Set();
  for (const language of ["en", "uk", "ru"])
    for (const slug of ["", "tuner/", "metronome/", "chords/", "tabs/"]) {
      const route = "/" + (language === "en" ? "" : language + "/") + slug;
      const page = readFileSync("dist" + route + "index.html", "utf8");
      titles.add(page.match(/<title>(.*?)<\/title>/)[1]);
      assert.ok(page.includes('lang="' + language + '"'));
      assert.ok(
        page.includes(
          'rel="canonical" href="https://example.org' + route + '"',
        ),
      );
      assert.equal(page.match(/hreflang=/g).length, 4);
      assert.ok(
        sitemap.includes("<loc>https://example.org" + route + "</loc>"),
      );
      assert.doesNotMatch(page, /undefined|noindex/);
      JSON.parse(page.match(/application\/ld\+json">(.*?)<\/script>/)[1]);
      for (const [, file] of page.matchAll(/(?:href|src)="(\/[^"]*)"/g))
        assert.ok(existsSync("dist" + file));
    }
  assert.equal(titles.size, 15);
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
  for (const lang of ["", "uk/", "ru/"]) {
    const page = readFileSync("dist/" + lang + "tuner/index.html", "utf8");
    const locale = JSON.parse(
      readFileSync(
        "../src/locales/" +
          (lang === "uk/" ? "ua" : lang === "ru/" ? "ru" : "en") +
          ".json",
      ),
    );
    assert.ok(page.includes(locale.GuitarTuning));
    assert.ok(page.includes('src="/tuner-assets/guitar.webp"'));
    assert.ok(page.includes('src="/tuner.js"'));
  }
});
