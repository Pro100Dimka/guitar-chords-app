const root = require("node:path").resolve(
  process.argv[2] || __dirname + "/app",
);
require(root + "/scripts/load-app-typescript.cjs");
/** @param {string} name */
const read = (name) => require(root + "/src/components/" + name + ".ts");
const { theoryChordDraft } = read("chord-theory");
const { recoverRecurringChordChanges, inferSongAccompaniment } =
  read("song-accompaniment");
const { recordedGuitarScore } = read("recorded-guitar-tablature");
const lines = require("node:readline").createInterface({
  input: process.stdin,
  crlfDelay: Infinity,
});
lines.on("line", (line) => {
  const raw = JSON.parse(line);
  const segments = recoverRecurringChordChanges(
    raw,
    theoryChordDraft(raw.segments, raw.key ?? null),
    raw.duration,
  );
  const accompaniment =
    inferSongAccompaniment({ ...raw, segments }, raw.duration) ?? null;
  const tab =
    recordedGuitarScore(
      raw,
      raw.duration,
      segments,
      accompaniment ?? undefined,
    ) ?? null;
  console.log(JSON.stringify({ tab, segments, accompaniment }));
});
