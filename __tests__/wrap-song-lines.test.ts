import { wrapSongLines } from "../src/components/wrap-song-lines";
import {
  songPlaybackChunks,
  songPlaybackLines
} from "../src/screens/song/chords";

test("stacked chords keep cursor chunks in left-to-right order", () => {
  const chunks = wrapSongLines(
    ["Am          C", "F", "A long lyric that wraps"],
    11
  );
  expect(songPlaybackChunks(chunks)).toEqual([0, 0, 1]);
});

test("wraps lyrics and chord rows at matching columns without losing words", () => {
  const source = ["Am          F#m       C", "A long lyric that has to wrap"];
  const chunks = wrapSongLines(source, 14);
  expect(chunks.length).toBeGreaterThan(1);
  expect(
    chunks.flatMap((chunk) => chunk[0].trim().split(/\s+/)).filter(Boolean)
  ).toEqual(["Am", "F#m", "C"]);
  expect(
    chunks
      .map((chunk) => chunk[1])
      .join(" ")
      .replace(/\s+/g, " ")
      .trim()
  ).toBe(source[1]);
});
test("long words also fit without requiring horizontal scrolling", () => {
  const word = "Оченьдлинноесловобезпробелов";
  const chunks = wrapSongLines(["", word], 10);
  expect(chunks.every((chunk) => chunk[1].length <= 10)).toBe(true);
  expect(chunks.map((chunk) => chunk[1]).join("")).toBe(word);
});

test("consecutive chord rows target their lyric or the last chord before a boundary", () => {
  const text = "Am G\r\nF\r\nwords [D] here\r\nC\r\nE G\r\n[Chorus]\r\nG\r\nF";
  expect(songPlaybackLines(text)).toEqual([2, 2, 2, 2, 4, 4, 4, 7, 7]);
});
