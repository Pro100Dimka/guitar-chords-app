// @ts-nocheck
// Desktop Node tool; the application tsconfig targets React Native.
// PC evaluation using the same word/chord joining code as the app.
require("./load-app-typescript.cjs");
const fs = require("node:fs");
const crypto = require("node:crypto");
const {
  decodeLyricWords,
  lyricChordContent
} = require("../src/components/song-lyrics.ts");
const [audioPath, chordsPath, lyricsPath, outputPath] = process.argv.slice(2);
if (!outputPath)
  throw new Error(
    "Usage: node preview-song-lyrics.cjs AUDIO CHORDS_JSON LYRICS_JSON OUTPUT_TXT"
  );
const chords = JSON.parse(fs.readFileSync(chordsPath, "utf8"));
const lyrics = JSON.parse(fs.readFileSync(lyricsPath, "utf8"));
const hash = crypto
  .createHash("sha256")
  .update(fs.readFileSync(audioPath))
  .digest("hex");
if (
  lyrics.audioSha256 !== hash ||
  Math.abs(lyrics.duration - chords.duration) > 0.1
)
  throw new Error("Lyrics do not belong to this audio");
const words = decodeLyricWords(lyrics.words, chords.duration);
const content = lyricChordContent(chords.segments, words, 0, chords.duration);
fs.writeFileSync(
  outputPath,
  "ASR draft — review required; lyrics and chord timing may contain errors.\n\n" +
    content,
  { flag: "wx" }
);
console.log(JSON.stringify({ words: words.length, output: outputPath }));
