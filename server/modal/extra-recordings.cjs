const { DomUtils: d, parseDocument } = require("htmlparser2");
const {
  sameArtist,
  sameTitle,
  catalogHeaders
} = require("./recording-catalog");
const has = (e, c) => e.attribs.class?.split(/\s+/).includes(c);
const first = (n, c) => d.findOne((e) => has(e, c), n.children);
const label = (n, c) => {
  const e = first(n, c);
  return e ? d.innerText(e).trim() : "";
};
const link = (n) =>
  d.findOne((e) => e.name === "a" && e.attribs.href?.includes("/"), n.children)
    ?.attribs.href;
const search = "/index.php?do=search&subaction=search&story=";
const sources = [
  ["MP3UK", "mp3uk.net", null, "/search/?q="],
  ["MP3UA", "mp3ua.net"],
  ["MiyZvuk", "miyzvuk.net", null, search, "trc"],
  [
    "DriveMusic",
    "drivemusic.club",
    /^cdn\d+\.drivemusic\.club$/,
    search.replace("index.php", ""),
    "popular-play"
  ],
  ["MP3xa", "mp3xa.me", /^cdn\.mp3xa\.me$/, "/search/?story=", "plyr-item"],
  ["UAFon", "uafon.net", /^fss\.uafon\.net$/],
  ["UkrTone", "ukrtone.com", /^dlapi\.ukrtone\.com$/],
  ["ZvukUA", "zvukua.com", /^fs\d+\.zvukua\.com$/, search, "ring-audio-item"],
  ["MuzRecord", "muzrecord.com", /^s\.muzrecord\.com$/],
  ["MP3.asia", "mp3.asia", /^cs\d+\.mp3\.asia$/, "/?q=", "cplayer-sound-item"]
];
function allowed(source, url, media) {
  const [, host, cdn] = source;
  return (
    url.protocol === "https:" &&
    !url.port &&
    !url.username &&
    !url.password &&
    (url.hostname === host ||
      (host === "mp3uk.net" && /^[a-z0-9-]+\.mp3uk\.net$/.test(url.hostname)) ||
      (media
        ? cdn?.test(url.hostname)
        : host === "mp3.asia" &&
          /^s-[a-z0-9-]+\.mp3\.asia$/.test(url.hostname)))
  );
}
function rows(source, html, song, pageUrl) {
  const [name, host, , , cls] = source;
  const nodes = d.findAll(
    (e) => (cls ? has(e, cls) : !!e.attribs["data-track"]),
    parseDocument(html).children
  );
  const found = new Map();
  for (const node of nodes.slice(0, 100)) {
    const a = node.attribs;
    let artist = a["data-artist"],
      title = a["data-title"],
      audio = a["data-track"],
      page = link(node),
      clock = a["data-duration"],
      box = node;
    switch (name) {
      case "DriveMusic":
        box = node.parent;
        artist = label(node, "popular-play-composition");
        title = label(node, "popular-play-author");
        audio = first(node, "popular-play__item")?.attribs["data-url"];
        break;
      case "MP3xa":
        artist = label(node, "name");
        title = label(node, "song_name");
        audio = first(node, "play")?.attribs["data-url"];
        page = first(node, "download_btn")?.attribs.href;
        break;
      case "MP3.asia":
        artist = label(node, "cplayer-data-sound-author");
        title = label(node, "cplayer-data-sound-title");
        audio = a["data-sound-url"];
        page = a["data-share-url"];
        break;
      case "MiyZvuk":
        artist = a["data-subtitle"];
        audio = a["data-src"];
        page = a["data-link"];
        break;
      case "ZvukUA":
        audio = a["data-ring-audio"];
        break;
      case "MP3UA": {
        const pair = label(node, "play-left").split(/\s+[-–—]\s+/);
        artist = pair.shift();
        title = pair.join(" - ");
        break;
      }
    }
    if (
      !artist ||
      !title ||
      !audio ||
      !page ||
      !sameArtist(artist, song.artist) ||
      !sameTitle(title, song.title)
    )
      continue;
    const match = (clock || d.innerText(box)).match(
      /(?:^|\D)(\d{1,2}):([0-5]\d)(?!\d)/
    );
    const duration = match ? +match[1] * 60 + +match[2] : Number(clock);
    if (
      !Number.isFinite(duration) ||
      duration > 900 ||
      duration < (song.duration ? 20 : 90) ||
      (song.duration &&
        Math.abs(duration - song.duration) > Math.min(6, duration * 0.04))
    )
      continue;
    try {
      const base = pageUrl || "https://" + host;
      const url = new URL(audio, base),
        ref = new URL(page, base);
      if (
        !allowed(source, url, true) ||
        ref.protocol !== "https:" ||
        ref.username ||
        ref.password ||
        ref.port ||
        ref.search ||
        ref.hash ||
        ref.pathname === "/" ||
        ref.pathname.endsWith(".mp3")
      )
        continue;
      if (
        !allowed(source, ref, false) &&
        !(
          host === "mp3.asia" &&
          /^\d+-[a-z0-9-]+\.mp3\.asia$/.test(ref.hostname)
        )
      )
        continue;
      found.set(url.href, {
        url: url.href,
        duration,
        source,
        contentSource: {
          name,
          url: ref.href,
          credit: artist + " — " + title + " · " + name
        }
      });
    } catch {
      continue;
    }
  }
  const hits = [...found.values()].sort(
    (a, b) =>
      Math.abs(a.duration - song.duration) -
      Math.abs(b.duration - song.duration)
  );
  if (
    !song.duration &&
    hits.some((t) => Math.abs(t.duration - hits[0].duration) > 2)
  )
    return;
  return hits[0];
}
function extraLookups(read) {
  return sources.map((source) => async (song, signal) => {
    const [, host, , path = search] = source;
    const combined = song.artist + " " + song.title;
    const terms =
      path === search ? [song.title, song.artist] : [combined, song.artist];
    for (const term of new Set(terms)) {
      if (signal.aborted) return;
      const page = "https://" + host + path + encodeURIComponent(term);
      try {
        let resolved = page;
        const body = await read(
          page,
          {
            signal: AbortSignal.any([signal, AbortSignal.timeout(3300)]),
            headers: catalogHeaders
          },
          2000000,
          (url) => {
            resolved = url.href;
            return allowed(source, url, false);
          }
        );
        const track = rows(source, body.toString("utf8"), song, resolved);
        if (track) return { ...track, referer: resolved };
      } catch {
        return;
      }
    }
  });
}
module.exports = { extraLookups, allowed, rows, sources };
