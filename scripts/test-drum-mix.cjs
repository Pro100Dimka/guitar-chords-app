// Run with node scripts/test-drum-mix.cjs (Windows: Developer Command Prompt).
// Exercise the actual native request, then let the JS fallback render the reference.
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const ts = require("typescript");

const root = path.resolve(__dirname, "..");
const windows = process.platform === "win32";
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "freetune-drum-"));
const exe = path.join(dir, windows ? "mix.exe" : "mix");
const driver = `
#include "DrumMix.h"
#include <stdio.h>
#ifdef _WIN32
#include <io.h>
#include <fcntl.h>
#endif
int main(void) {
#ifdef _WIN32
    _setmode(_fileno(stdin), _O_BINARY);
    _setmode(_fileno(stdout), _O_BINARY);
#endif
    int frames, rate, count, n;
    if (scanf("%d %d %d %d", &frames, &rate, &count, &n) != 4) return 1;
    FTDrumHit *hits = calloc(n, sizeof(*hits));
    FTDrumSample *samples = calloc(count, sizeof(*samples));
    int16_t *out = malloc(frames * sizeof(*out));
    if (!hits || !samples || !out) return 2;
    for (int i = 0; i < n; i++) {
        FTDrumHit *h = &hits[i];
        if (scanf("%d %d %d %lf", &h->sample, &h->start, &h->close, &h->gain) != 4) return 3;
    }
    for (int i = 0; i < count; i++) {
        int length;
        if (scanf("%d %d", &length, &samples[i].rate) != 2 || getchar() != '\\n') return 4;
        int16_t *pcm = malloc(length * sizeof(*pcm));
        if (!pcm || fread(pcm, sizeof(*pcm), length, stdin) != (size_t)length) return 5;
        samples[i].pcm = pcm;
        samples[i].count = length;
    }
    if (!FTDrumMix(samples, count, hits, n, frames, rate, out, NULL, NULL)) return 6;
    if (fwrite(out, sizeof(*out), frames, stdout) != (size_t)frames) return 7;
    for (int i = 0; i < count; i++) free((void *)samples[i].pcm);
    free(hits);
    free(samples);
    free(out);
    return 0;
}`;

function compile() {
  fs.writeFileSync(path.join(dir, "mix.c"), driver);
  const cc = process.env.CC || (windows ? "cl" : "cc");
  const include = path.join(root, "ios");
  const flags = /^(cl|clang-cl)(\.exe)?$/i.test(path.basename(cc))
    ? ["/nologo", "/std:c11", "/O2", "/fp:precise", "/I" + include, "mix.c"]
    : [
        "-std=c11",
        "-O2",
        "-ffp-contract=off",
        "-I",
        include,
        "mix.c",
        "-lm",
        "-o",
        exe
      ];
  execFileSync(cc, flags, { cwd: dir, stdio: "inherit" });
}

/** @param {NodeModule} mod @param {string} file */
require.extensions[".ts"] = (mod, file) => {
  if (!file.startsWith(path.join(root, "src") + path.sep)) throw Error(file);
  /** @type {NodeModule & {_compile(text:string, filename:string):void}} */ (
    mod
  )._compile(
    ts.transpileModule(fs.readFileSync(file, "utf8"), {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
        esModuleInterop: true
      }
    }).outputText,
    file
  );
};

/** @typedef {{frames:number,rate:number,events:number[][],samples:{data:string,rate:number}[]}} Plan */
/** @type {Plan[]} */
const requests = [];
const bridge = require.resolve("../src/components/performance-audio.ts");
const mock = new (require("node:module").Module)(bridge);
mock.loaded = true;
mock.exports = {
  performanceAudio: {
    /** @param {Plan} plan */
    mixDrums: async (plan) => {
      requests.push(plan);
    }
  }
};
require.cache[bridge] = mock;

async function main() {
  assert.equal(os.endianness(), "LE");
  compile();
  const {
    prepareYamahaGrooveWave
  } = require("../src/components/yamaha-groove");
  const { drumGrooves } = require("../src/components/metronome-settings");
  const { decodeAudioAsset } = require("../src/components/audio-asset-codec");
  const signal = new AbortController().signal;
  for (const [meter, ms] of /** @type {const} */ ([
    ["4/4", 750],
    ["6/8", 501],
    ["12/8", 902]
  ])) {
    for (const groove of drumGrooves) {
      const wave = await prepareYamahaGrooveWave(
        signal,
        groove,
        ms,
        false,
        undefined,
        meter
      );
      const expected = Buffer.from(wave, "base64").subarray(44);
      assert.equal(requests.length, 1);
      const request = requests.pop();
      assert.ok(request);
      const { frames, rate, samples, events } = request;
      const input = [
        Buffer.from(
          [frames, rate, samples.length, events.length, ...events.flat()].join(
            " "
          ) + "\n"
        )
      ];
      for (const sample of samples) {
        const pcm = decodeAudioAsset("f:" + sample.data);
        input.push(
          Buffer.from(`${pcm.length / 2} ${sample.rate}\n`),
          Buffer.from(pcm)
        );
      }
      const actual = execFileSync(exe, {
        input: Buffer.concat(input),
        maxBuffer: expected.length + 4096
      });
      const label = `${meter} ${ms} ms groove ${groove}`;
      assert.equal(actual.length, expected.length, label);
      const mismatch = actual.findIndex((byte, i) => byte !== expected[i]);
      assert.equal(mismatch, -1, `${label} mismatch at frame ${mismatch >> 1}`);
      console.log(label, frames, "frames OK");
    }
  }
}

main().finally(() => {
  for (const file of [exe, path.join(dir, "mix.c"), path.join(dir, "mix.obj")])
    fs.rmSync(file, { force: true });
  fs.rmdirSync(dir);
});
