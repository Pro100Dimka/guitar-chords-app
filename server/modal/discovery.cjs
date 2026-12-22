// FreeTune server counterpart of A&D Voice catalogue discovery.
// Provider URLs are built here. No caller-supplied media or lyric URLs.
const catalog = require("./recording-catalog");
const { transliteration } = require("./transliteration");
const { DomUtils, parseDocument } = require("htmlparser2");
const clean = (s) => s.replace(/\s+/g, " ").trim();
const key = (s) =>
  [...s.toLowerCase()]
    .map((c) => transliteration[c] ?? c)
    .join("")
    .replace(/[^\p{L}\p{N}]/gu, "");
const base = (s) => clean(s.replace(/[(\[][^)\]]*[)\]]/g, " "));
const credit = (s) =>
  [
    ...new Set(
      s
        .split(/\s*(?:[,;&/]|(?:\bfeat\.?|\bft\.?|\bvs\.?|\bx)\s+)/i)
        .map(key)
        .filter(Boolean)
    )
  ]
    .sort()
    .join("/");
const artistMatch = (a, b) =>
  !!key(a) && !!key(b) && (catalog.sameArtist(a, b) || credit(a) === credit(b));
const simple = (s) =>
  clean(
    s.replace(
      /\s*[(\[](?:(?:feat|ft)\.?\s+[^)\]]+|official (?:audio|video)|(?:\d{4} )?remaster(?:ed)?(?: \d{4})?)[)\]]/gi,
      " "
    )
  );
const titleMatch = (a, b) =>
  !!key(a) &&
  !!key(b) &&
  (catalog.sameTitle(a, b) || catalog.sameTitle(simple(a), simple(b)));
const within = (a, b) =>
  Number.isFinite(b) &&
  b >= 20 &&
  b <= 900 &&
  (!a || Math.abs(a - b) <= Math.max(3, a * 0.025));
async function aliases(song, query) {
  const term = song.artist + " " + song.title;
  const providers = [
    [
      "lrclib.net",
      "/api/search?" +
        new URLSearchParams({
          track_name: song.title,
          artist_name: song.artist
        }),
      (rows) =>
        rows
          .slice(0, 50)
          .map((t) => [t.artistName, t.trackName, t.duration, t.albumName])
    ],
    [
      "itunes.apple.com",
      "/search?" + new URLSearchParams({ term, entity: "song", limit: 20 }),
      (x) =>
        x.results?.map((t) => [
          t.artistName,
          t.trackName,
          t.trackTimeMillis / 1000,
          t.collectionName
        ])
    ],
    [
      "api.deezer.com",
      "/search?" + new URLSearchParams({ q: term, limit: 20 }),
      (x) =>
        x.data?.map((t) => [
          t.artist?.name,
          t.title,
          t.duration,
          t.album?.title
        ])
    ]
  ];
  const results = await Promise.all(
    providers.map(async ([host, path, parse]) => {
      try {
        return parse(JSON.parse(await query(host, path))) ?? [];
      } catch {
        return [];
      }
    })
  );
  const seen = new Set();
  const out = [];
  for (const [artist, title, duration, album] of results.flat()) {
    if (
      typeof artist !== "string" ||
      typeof title !== "string" ||
      artist.length > 180 ||
      title.length > 180 ||
      !within(song.duration, duration) ||
      !artistMatch(artist, song.artist) ||
      !titleMatch(title, song.title)
    )
      continue;
    const id = JSON.stringify([artist, title, album, duration]);
    if (seen.has(id)) continue;
    seen.add(id);
    out.push({
      ...song,
      artist,
      title,
      album: typeof album === "string" ? album : undefined,
      duration: song.duration || duration
    });
  }
  const preferred = song.album
    ? out.filter((x) => x.album && key(x.album) === key(song.album))
    : [];
  return preferred.length ? preferred : out;
}

async function discover(
  song,
  signal,
  query,
  download,
  lookups = [
    catalog.findArchiveRecording,
    catalog.findAudiusRecording,
    catalog.findLiveMuzRecording,
    catalog.findUaZvukRecording,
    catalog.findOpenRecording
  ],
  extra = []
) {
  const seen = new Set();
  let attempts = 0;
  async function round(identity, providers = lookups) {
    const child = new AbortController();
    const stop = AbortSignal.any([
      signal,
      child.signal,
      AbortSignal.timeout(providers === lookups ? 14500 : 6000)
    ]);
    try {
      const pending = new Map(
        providers.map((find) => [
          find,
          (async () => {
            try {
              return { find, track: await find(identity, stop) };
            } catch {
              return { find };
            }
          })()
        ])
      );
      while (pending.size && !signal.aborted && attempts < 4) {
        const { find, track } = await Promise.race(pending.values());
        pending.delete(find);
        if (!track || seen.has(track.url)) continue;
        seen.add(track.url);
        attempts++;
        try {
          const data = await download(
            track,
            AbortSignal.any([
              signal,
              AbortSignal.timeout(track.source ? 8000 : 12000)
            ])
          );
          return { track, data };
        } catch {
          /* A bad mirror must not discard the other matches. */
        }
      }
    } finally {
      child.abort();
    }
  }
  const candidates = song.duration ? [] : await aliases(song, query);
  // Use a strong duration cluster when catalogs contain alternative takes.
  const support = (t) =>
    candidates.filter((c) => within(t.duration, c.duration)).length;
  const reference = [...candidates].sort((a, b) => support(b) - support(a))[0];
  const agreed = reference && support(reference) > (candidates.length * 2) / 3;
  const primary =
    !song.duration && agreed ? { ...song, duration: reference.duration } : song;
  const direct = await round(primary);
  if (direct) return direct;
  for (let i = 0; i < extra.length && !signal.aborted && attempts < 4; i += 5) {
    const hit = await round(primary, extra.slice(i, i + 5));
    if (hit) return hit;
  }
  const short = simple(song.title);
  if (!signal.aborted && attempts < 4) {
    if (song.duration) candidates.push(...(await aliases(song, query)));
    const unique = new Map();
    for (const item of candidates) {
      if (item.title === primary.title && item.artist === primary.artist)
        continue;
      if (!primary.duration || !within(primary.duration, item.duration))
        continue;
      unique.set(JSON.stringify([item.artist, item.title]), {
        ...primary,
        title: item.title,
        artist: item.artist
      });
    }
    const variants = [...unique.values()].slice(0, 2);
    if (
      short &&
      short !== song.title &&
      !variants.some((x) => x.title === short && x.artist === song.artist)
    )
      variants.unshift({ ...primary, title: short });
    for (const v of variants) {
      if (signal.aborted || attempts >= 4) break;
      const match = await round(v);
      if (match) return match;
    }
  }
  throw Error("No matching recording");
}

const tags = (doc, tag) =>
  DomUtils.findAll((e) => e.name === tag, doc.children);
const nodeText = (node) => DomUtils.innerText(node).trim();
const lines = (text) =>
  text
    .split(/\r?\n/)
    .map(clean)
    .filter(
      (s) =>
        /[\p{L}\p{N}]/u.test(s) &&
        !/^(\[.*\]|(?:chorus|verse|куплет|приспів|припев)\s*\d*:?)$/i.test(s)
    );
function plain(text, source) {
  if (typeof text !== "string" || text.length > 40000) return;
  const rows = lines(text);
  if (rows.length < 2 || rows.length > 600 || rows.some((x) => x.length > 600))
    return;
  return { source, lines: rows.map((text) => ({ text })) };
}
function synced(text, duration) {
  if (typeof text !== "string" || text.length > 50000) return;
  const rows = [];
  for (const line of text.split(/\r?\n/)) {
    const times = [...line.matchAll(/\[(\d{1,3}):([0-5]\d(?:[.,]\d+)?)\]/g)];
    const words = lines(line.replace(/\[[^\]]*\]/g, ""))[0];
    if (!words || words.length > 600) continue;
    for (const [, m, s] of times) {
      const start = Number(m) * 60 + Number(s.replace(",", "."));
      if (start >= duration) return;
      rows.push({ text: words, start });
    }
  }
  rows.sort((a, b) => a.start - b.start);
  if (
    rows.length < 2 ||
    rows.length > 600 ||
    rows.some((x, i) => i && x.start <= rows[i - 1].start)
  )
    return;
  return { source: "LRCLIB", lines: rows };
}
async function lrc(song, query) {
  const title = base(song.title) || song.title;
  const artists = [
    ...new Set([
      song.artist,
      base(song.artist).split(/\s+(?:ft|feat)\.?\s+/i)[0]
    ])
  ].filter(Boolean);
  const searches = artists.map((artist_name) => ({
    track_name: title,
    artist_name
  }));
  searches.push({ track_name: title });
  const fetchRows = async (params) => {
    try {
      const rows = JSON.parse(
        await query("lrclib.net", "/api/search?" + new URLSearchParams(params))
      );
      return Array.isArray(rows) ? rows.slice(0, 50) : [];
    } catch {
      return [];
    }
  };
  function select(rows) {
    const choices = [];
    for (const r of rows) {
      if (
        !r ||
        r.instrumental ||
        typeof r.artistName !== "string" ||
        typeof r.trackName !== "string" ||
        !artistMatch(song.artist, r.artistName)
      )
        continue;
      const diff = Math.abs(r.duration - song.duration);
      const exact = titleMatch(song.title, r.trackName);
      if (!exact && (!key(title) || key(base(r.trackName)) !== key(title)))
        continue;
      const timed = exact && diff <= 3 && synced(r.syncedLyrics, song.duration);
      const words = timed || plain(r.plainLyrics, "LRCLIB");
      if (words && diff <= Math.max(8, song.duration * 0.1))
        choices.push({ words, diff, exact, timed: !!timed });
    }
    return choices.sort(
      (a, b) =>
        b.exact - a.exact ||
        b.timed - a.timed ||
        a.diff - b.diff ||
        b.words.lines.length - a.words.lines.length
    )[0]?.words;
  }
  return (
    select((await Promise.all(searches.map(fetchRows))).flat()) ||
    select(await fetchRows({ q: song.artist + " " + title }))
  );
}
function bodyText(node) {
  for (const el of DomUtils.findAll(
    (e) => ["script", "style", "noscript"].includes(e.name),
    node.children
  ))
    DomUtils.removeElement(el);
  return DomUtils.getText(node);
}
async function pisni(song, query) {
  const slug = [song.artist, song.title]
    .map((s) =>
      base(s)
        .toLowerCase()
        .split(/\s+/)
        .map((s) =>
          key(
            s
              .replace(/х/g, "kh")
              .replace(/ї/g, "yi")
              .replace(/й/g, "y")
              .replace(/є/g, "ye")
          )
        )
        .filter(Boolean)
        .join("-")
    )
    .join("-");
  const doc = parseDocument(await query("pisni.ua", "/" + slug));
  const title = tags(doc, "meta").find((m) => m.attribs.property === "og:title")
    ?.attribs.content;
  const body = DomUtils.findOne(
    (n) => n.attribs.class?.split(/\s+/).includes("desc-full"),
    doc.children
  );
  if (!title || !body) return;
  const [artist, ...rest] = title.split(/\s+[-–—]\s+/);
  if (
    artistMatch(artist, song.artist) &&
    titleMatch(rest.join(" - "), song.title)
  )
    return plain(bodyText(body), "Pisni.ua");
}
async function tekst(song, query) {
  const host = "tekst-pesenok.online";
  const seen = new Set();
  for (const q of [song.artist + " " + base(song.title), base(song.title)]) {
    const doc = parseDocument(
      await query(host, "/?" + new URLSearchParams({ s: q }))
    );
    for (const tr of tags(doc, "tr")) {
      const [a, t] = tags(tr, "a");
      if (
        !t?.attribs.href ||
        !artistMatch(nodeText(a), song.artist) ||
        !titleMatch(nodeText(t), song.title)
      )
        continue;
      const url = new URL(t.attribs.href, "https://" + host);
      if (url.origin !== "https://" + host || seen.has(url.pathname)) continue;
      if (seen.size >= 3) return;
      seen.add(url.pathname);
      const page = parseDocument(await query(host, url.pathname));
      for (const el of tags(page, "script")) {
        if (el.attribs.type !== "application/ld+json") continue;
        let item;
        try {
          item = JSON.parse(DomUtils.textContent(el));
        } catch {
          continue;
        }
        if (
          item?.["@type"] !== "MusicRecording" ||
          typeof item.name !== "string" ||
          typeof item.byArtist?.name !== "string" ||
          !artistMatch(item.byArtist.name, song.artist) ||
          !titleMatch(item.name, song.title)
        )
          continue;
        const div = DomUtils.findOne(
          (n) => n.attribs.id === "tp-lyrics-original",
          page.children
        );
        const body = div && tags(div, "div")[0];
        const result = plain(
          body ? bodyText(body) : item.recordingOf?.lyrics?.text,
          "TekstPesenok"
        );
        if (result) return result;
      }
    }
  }
}
async function lyrics(song, query) {
  const first = await lrc(song, query);
  if (first) return first;
  return (
    (await pisni(song, query).catch(() => null)) ||
    (await tekst(song, query).catch(() => null))
  );
}
module.exports = { discover, lyrics };
