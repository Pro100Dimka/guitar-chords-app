// Run the mobile import function unchanged on native analyzer JSON. The only
// platform substitutes here expose the file picker and the decoded analysis.
const path = require("node:path");
const root = path.resolve(process.argv[2]);
require(root + "/scripts/load-app-typescript.cjs");
require.extensions[".tsx"] = require.extensions[".ts"];
globalThis.fetch = async () => {
  throw Error("Network disabled in recognition benchmark");
};
/** @type {unknown} */
let evidence;
const native = {
  LocalMusicPicker: {
    pickSong: async () => ({
      token: "local",
      uri: "file:///local",
      artist: "",
      title: ""
    }),
    releaseSong() {}
  },
  OfflineChordAnalysis: { analyzeFile: async () => evidence }
};
/** @type {{_load: (id:string, parent:NodeModule, ...args:unknown[])=>unknown}} */
const loader = /** @type {any} */ (require("node:module"));
const original = loader._load;
loader._load = function (id, parent, ...args) {
  if (id === "react-native")
    return { Platform: { OS: "ios" }, NativeModules: native };
  if (
    id === "react-native-file-access" ||
    id === "@react-native-documents/picker"
  )
    return {};
  if (
    id === "./song-autofill/lyrics" &&
    parent.filename.endsWith("local-song-chords.ts")
  )
    return {};
  return original.call(this, id, parent, ...args);
};
const { recognizeLocalSong } = require(
  root + "/src/components/local-song-chords.ts"
);
loader._load = original;
async function run() {
  const lines = require("node:readline").createInterface({
    input: process.stdin,
    crlfDelay: Infinity
  });
  for await (const line of lines) {
    evidence = JSON.parse(line);
    const result = await recognizeLocalSong(() => {}, false);
    console.log(
      JSON.stringify({
        tab: result.tablature ?? null,
        segments: result.segments,
        accompaniment: result.accompaniment ?? null
      })
    );
  }
}
run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
