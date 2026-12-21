const { test, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const build = path.resolve(__dirname, "../../build");
fs.mkdirSync(build, { recursive: true });
const dir = fs.mkdtempSync(path.join(build, "catalog-test-"));
after(() => {
  for (const name of [
    "recording-catalog.js",
    "transliteration.js",
    "discovery.cjs",
    "catalog.cjs"
  ])
    fs.rmSync(path.join(dir, name), { force: true });
  fs.rmdirSync(dir);
});
execFileSync(process.execPath, [
  path.join(__dirname, "compile-catalog.cjs"),
  dir
]);
const { discover, lyrics } = require(path.join(dir, "discovery.cjs"));
const song = { artist: "Band", title: "Song", duration: 200 };
const row = {
  artistName: "Band",
  trackName: "Song",
  duration: 201,
  syncedLyrics: "[00:03.2]First\n[00:05]Second"
};
test("unavailable mirror does not abort the other providers", async () => {
  const hit = await discover(
    song,
    new AbortController().signal,
    async () => "[]",
    async (t) => {
      if (t.url === "bad") throw Error();
      return "data";
    },
    [async () => ({ url: "bad" }), async () => ({ url: "other" })]
  );
  assert.equal(hit.track.url, "other");
});
test("prefer requested album over alternate recordings", async () => {
  const hit = await discover(
    { artist: "Band", title: "Song", album: "Studio" },
    new AbortController().signal,
    async (host) =>
      host === "lrclib.net"
        ? JSON.stringify([
            { ...row, albumName: "Demo", duration: 100 },
            { ...row, albumName: "Studio" }
          ])
        : "[]",
    async () => 1,
    [async (s) => ({ url: "test", duration: s.duration })]
  );
  assert.equal(hit.track.duration, 201);
});
test("lyrics need artist, edition and matching timing", async () => {
  const result = await lyrics(song, async () =>
    JSON.stringify([
      { ...row, artistName: "Other", duration: 200 },
      { ...row, trackName: "Song (Live)", duration: 200 },
      row
    ])
  );
  assert.deepEqual(
    result.lines.map((l) => l.start),
    [3.2, 5]
  );
  assert.ok(
    !(await lyrics(song, async () =>
      JSON.stringify([{ ...row, duration: 350, plainLyrics: "One\nTwo" }])
    ))
  );
});
test("pisni verifies the page identity and keeps line breaks", async () => {
  const result = await lyrics(song, async (host) =>
    host === "pisni.ua"
      ? '<meta property="og:title" content="Band - Song"><div class="desc-full">First<br>Second<script>ad()</script></div>'
      : "[]"
  );
  assert.equal(result.source, "Pisni.ua");
  assert.deepEqual(result.lines, [{ text: "First" }, { text: "Second" }]);
});
test("second text fallback verifies recording metadata and stays on the same host", async () => {
  const result = await lyrics(song, async (host, p) => {
    if (host !== "tekst-pesenok.online") return "[]";
    if (p.startsWith("/?"))
      return '<table><tr><td><a>Band</a><a href="https://example.org/wrong">Song</a></td></tr><tr><td><a>Band</a><a href="/right">Song</a></td></tr></table>';
    assert.equal(p, "/right");
    return (
      '<script type="application/ld+json">' +
      JSON.stringify({
        "@type": "MusicRecording",
        name: "Song",
        byArtist: { name: "Band" },
        recordingOf: { lyrics: { text: "First\nSecond" } }
      }) +
      "</script>"
    );
  });
  assert.equal(result.source, "TekstPesenok");
});

test("truncated display title on a direct page needs both the slug and duration", async (t) => {
  const { findLiveMuzRecording } = require(
    path.join(dir, "recording-catalog.js")
  );
  let track = {
    artist: "Band",
    title: "ng",
    url: "/getlk/band-song.mp3",
    duration: "200"
  };
  t.mock.method(
    globalThis,
    "fetch",
    async (url) =>
      new Response(
        url.includes("/song/")
          ? "<li data-track='" + JSON.stringify(track) + "'></li>"
          : ""
      )
  );
  const find = (identity) =>
    findLiveMuzRecording(identity, new AbortController().signal);
  assert.equal((await find(song))?.duration, 200);
  assert.equal(await find({ ...song, duration: undefined }), undefined);
  track.url = "/getlk/band-song-cover.mp3";
  assert.equal(await find(song), undefined);
});
