// @ts-nocheck
// Supply decoded evidence through the same interface as the mobile module.
const fs = require("node:fs");
const Module = require("node:module");
const { performance } = require("node:perf_hooks");
require("./load-app-typescript.cjs");
require.extensions[".tsx"] = require.extensions[".ts"];

const raw = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
const nativeModules = {
  LocalMusicPicker: {
    pickSong: async () => ({ token: "audit", uri: "file:///audit", title: "", artist: "" }),
    releaseSong() {}
  },
  OfflineChordAnalysis: { analyzeFile: async () => raw }
};
const originalLoad = Module._load;
Module._load = function (id, parent, ...args) {
  if (id === "react-native") return { Platform: { OS: "ios" }, NativeModules: nativeModules };
  if (id === "react-native-file-access" || id === "@react-native-documents/picker") return {};
  if (id === "./song-autofill/lyrics" && parent.filename.endsWith("local-song-chords.ts")) return {};
  return originalLoad.call(this, id, parent, ...args);
};
const { recognizeLocalSong } = require("../src/components/local-song-chords.ts");
Module._load = originalLoad;
const { TAB_TUNING, TAB_TICKS_PER_BEAT } = require("../src/components/tablature.ts");

async function main() {
  const start = performance.now();
  const result = await recognizeLocalSong(() => {});
  const elapsedSeconds = (performance.now() - start) / 1000;
  const events = new Map();
  const tab = result.tablature;
  if (tab) {
    const secondsPerTick = 60 / (tab.tempo * TAB_TICKS_PER_BEAT);
    for (const note of tab.notes) {
      const time = note.tick * secondsPerTick;
      if (time >= result.duration) continue;
      if (!events.has(note.tick)) {
        events.set(note.tick, { time, hit: "S", chord: "tab", pattern: "123456", position: 0, notes: [] });
      }
      events.get(note.tick).notes.push({
        string: note.string,
        fret: note.fret,
        midi: TAB_TUNING[note.string] + note.fret,
        duration: Math.min(result.duration - time, note.duration * secondsPerTick)
      });
    }
  }
  fs.writeFileSync(process.argv[3], JSON.stringify({
    ...result, elapsedSeconds, events: [...events.values()]
  }), { flag: "wx" });
}
main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
