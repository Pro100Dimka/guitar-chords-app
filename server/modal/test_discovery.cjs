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
    "extra-recordings.cjs",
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
const { rows, sources, allowed } = require(
  path.join(dir, "extra-recordings.cjs")
);
test("reserve providers run only when needed, then stop before the next batch", async () => {
  const signal = new AbortController().signal;
  const ok = async () => ({ url: "safe" });
  let count = 0;
  const reserve = async () => {
    count++;
    return { url: "backup" };
  };
  const run = (first) =>
    discover(
      song,
      signal,
      async () => "[]",
      async (t) => t.url,
      [first],
      [
        reserve,
        async () => {},
        async () => {},
        async () => {},
        async () => {},
        async () => {
          count++;
        }
      ]
    );
  assert.equal((await run(ok)).data, "safe");
  assert.equal(count, 0);
  assert.equal((await run(async () => undefined)).data, "backup");
  assert.equal(count, 1);
});
test("each mirror has a separate origin allowlist", () => {
  for (const source of sources) {
    for (const url of [
      "http://" + source[1],
      "https://" + source[1] + ".example.org/",
      "https://user@" + source[1],
      "https://" + source[1] + ":9090/",
      "https://127.0.0.1/"
    ])
      assert.ok(!allowed(source, new URL(url), true));
  }
});
test("relative audio urls retain search host, only the public song link is credited", () => {
  const source = sources.find(([name]) => name === "MP3UK");
  const row = (title, time, artist = "Band", url = "/load/1.mp3") =>
    '<div data-track="' +
    url +
    '" data-title="' +
    title +
    '" data-artist="' +
    artist +
    '"><a href="/track/1.html">Song</a> ' +
    time +
    "</div>";
  const page = "https://band.mp3uk.net/";
  for (const invalid of [
    row("Song (Live)", "03:20"),
    row("Song", "03:20", "Other"),
    row("Song", "00:30"),
    row("Song", "03:20", "Band", "https://other.com/1.mp3")
  ])
    assert.equal(rows(source, invalid, song, page), undefined);
  const hit = rows(source, row("Song", "03:20"), song, page);
  assert.equal(hit.url, page + "load/1.mp3");
  assert.equal(hit.contentSource.url, page + "track/1.html");
});
test("all reserve parsers preserve artist, title, runtime and public credit", () => {
  const details = {
    DriveMusic:
      '<div class="popular-play"><button class="popular-play__item" data-url="https://cdn1.drivemusic.club/file.mp3"></button><a class="popular-play-author" href="/music/track.html">Song</a><a class="popular-play-composition">Band</a></div>',
    MP3xa:
      '<div class="plyr-item"><span class="name">Band</span><span class="song_name">Song</span><a class="download_btn" href="/hits/track.html"></a><a class="play" data-url="https://cdn.mp3xa.me/file.mp3"></a>03:20</div>',
    "MP3.asia":
      '<div class="cplayer-sound-item" data-share-url="https://12-band.mp3.asia/song/1-song/" data-duration="200" data-sound-url="//cs2.mp3.asia/song.mp3"><i class="cplayer-data-sound-author">Band</i><b class="cplayer-data-sound-title">Song</b></div>',
    MP3UA:
      '<div data-track="/file.mp3"><a class="play-left" href="/1-song.html">Band - Song</a> 03:20</div>',
    MiyZvuk:
      '<div class="trc" data-src="/file.mp3" data-link="/1/" data-title="Song" data-subtitle="Band" data-duration="03:20"></div>',
    ZvukUA:
      '<div class="ring-audio-item" data-ring-audio="/file.mp3" data-artist="Band" data-title="Song"><a href="/1-song/">Song</a> 03:20</div>'
  };
  for (const source of sources) {
    const name = source[0];
    const row =
      details[name] ||
      '<div data-track="/file.mp3" data-artist="Band" data-title="Song"><a href="/1-song/">Song</a> 03:20</div>';
    const html = "<section>" + row + " 03:20</section>";
    const parsed = rows(source, html, song);
    assert.equal(parsed?.duration, 200, name);
    assert.equal(parsed.contentSource.name, name);
    assert.ok(!parsed.contentSource.url.endsWith(".mp3"));
    assert.equal(
      rows(source, html, { ...song, title: "Song (Live)" }),
      undefined,
      name
    );
  }
});
