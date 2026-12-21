import type { RecognizedSong } from "./recognition";
import { DomUtils, Parser, parseDocument } from "htmlparser2";
import { transliteration } from "./transliteration";

const origin = "https://archive.org";
export const catalogHeaders = {
  "User-Agent": "FreeTune/1.0 (mobile chord analysis)"
};
export const maxRecordingBytes = 40 * 1024 * 1024;
const normalize = (s: unknown) =>
  typeof s === "string"
    ? s
        .normalize("NFC")
        .toLowerCase()
        .replace(/[^\p{L}\p{N}]+/gu, " ")
        .trim()
    : "";
const record = (x: unknown): x is Record<string, unknown> =>
  !!x && typeof x === "object";
const license = (url: unknown) =>
  typeof url === "string" &&
  /^https?:\/\/creativecommons\.org\/(?:publicdomain\/zero\/1\.0|licenses\/by\/[34]\.0)\/?$/.test(
    url
  )
    ? url.replace(/^http:/, "https:")
    : undefined;

async function read(
  url: string,
  signal: AbortSignal,
  mode: "json" | "text" | "mono" = "json"
): Promise<unknown> {
  if (signal.aborted) throw new Error("Cancelled");
  const controller = new AbortController();
  const abort = () => controller.abort();
  const timer = setTimeout(abort, 12000);
  signal.addEventListener("abort", abort, { once: true });
  try {
    const response = await fetch(url, {
      headers:
        mode === "mono"
          ? { ...catalogHeaders, Range: "bytes=262144-327679" }
          : catalogHeaders,
      signal: controller.signal,
      credentials: "omit"
    });
    if (
      !response.ok ||
      Number(response.headers.get("Content-Length")) > 2_000_000
    )
      throw new Error("MusicUnavailable");
    if (mode === "mono") {
      if (
        response.status !== 206 ||
        (response.url &&
          !/^https:\/\/(?:cdn\.)?livemuz\.com\//.test(response.url))
      )
        return false;
      const data = await response.arrayBuffer();
      return data.byteLength <= 65536 && monoFrames(new Uint8Array(data));
    }
    return mode === "text" ? await response.text() : await response.json();
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", abort);
  }
}

const isAlbum = (id: unknown) =>
  typeof id === "string" && /^jamendo-\d+$/.test(id);

function seconds(value: unknown) {
  if (typeof value === "number") return value;
  if (
    typeof value !== "string" ||
    !/^(?:\d+:[0-5]\d|\d+)(?:\.\d+)?$/.test(value)
  )
    return NaN;
  return value.split(":").reduce((total, part) => 60 * total + Number(part), 0);
}

export async function findArchiveRecording(
  song: RecognizedSong,
  signal: AbortSignal
) {
  const artist = normalize(song.artist),
    title = normalize(song.title);
  if (!artist || !title || artist.length > 180 || title.length > 180) return;
  const q =
    'mediatype:audio AND creator:"' +
    artist +
    '" AND (title:"' +
    title +
    '" OR (collection:jamendo-albums AND description:"' +
    title +
    '")) AND licenseurl:*';
  const search = await read(
    origin +
      "/advancedsearch.php?q=" +
      encodeURIComponent(q) +
      "&fl[]=identifier,creator,title,licenseurl&rows=10&output=json",
    signal
  );
  if (
    !record(search) ||
    !record(search.response) ||
    !Array.isArray(search.response.docs) ||
    Number(search.response.numFound) > 10
  )
    return;
  const matches = search.response.docs.filter(
    (x) =>
      record(x) &&
      normalize(x.creator) === artist &&
      (normalize(x.title) === title || isAlbum(x.identifier)) &&
      license(x.licenseurl)
  );
  if (matches.length !== 1) return;
  const id = matches[0].identifier;
  if (typeof id !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,149}$/.test(id))
    return;
  const item = await read(origin + "/metadata/" + id, signal);
  if (!record(item) || !record(item.metadata) || !Array.isArray(item.files))
    return;
  const meta = item.metadata;
  const rights = license(meta.licenseurl);
  const album =
    isAlbum(id) && [meta.collection].flat().includes("jamendo-albums");
  if (
    !rights ||
    rights !== license(matches[0].licenseurl) ||
    meta.identifier !== id ||
    meta.mediatype !== "audio" ||
    meta["access-restricted-item"] ||
    meta["is_dark"] ||
    normalize(meta.creator) !== artist ||
    (!album && normalize(meta.title) !== title)
  )
    return;
  const files = item.files.filter(
    (file) =>
      record(file) &&
      typeof file.name === "string" &&
      /\.mp3$/i.test(file.name) &&
      !file.private &&
      normalize(file.title) === title &&
      (!album || normalize(file.artist) === artist)
  );
  if (files.length !== 1) return;
  const file = files[0],
    size = Number(file.size),
    duration = seconds(file.length);
  if (
    /[\\/\x00-\x1f]/.test(file.name) ||
    file.name.length > 240 ||
    (file.artist && normalize(file.artist) !== artist) ||
    !Number.isSafeInteger(size) ||
    size <= 0 ||
    size > maxRecordingBytes ||
    !sameDuration(duration, song.duration) ||
    typeof file.sha1 !== "string" ||
    !/^[0-9a-f]{40}$/.test(file.sha1)
  )
    return;
  if (album) {
    const trackNumber = /^(\d+)-\d+-/.exec(file.name)?.[1];
    if (!trackNumber) return;
    const notice = await read(
      origin + "/download/" + id + "/License.txt",
      signal,
      "text"
    );
    if (typeof notice !== "string") return;
    const rows = notice
      .split(/\r?\n/)
      .map((line) => line.split("|").map((part) => part.trim()))
      .filter(([number]) => number === trackNumber);
    if (rows.length !== 1 || license(rows[0][1]) !== rights) return;
  }
  return {
    url: origin + "/download/" + id + "/" + encodeURIComponent(file.name),
    size,
    duration,
    sha1: file.sha1 as string,
    contentSource: {
      name: "Internet Archive",
      url: origin + "/details/" + id,
      credit: song.artist + " — " + song.title + " · " + rights
    }
  };
}

function sameDuration(duration: number, expected?: number) {
  return (
    Number.isFinite(duration) &&
    duration >= 20 &&
    duration <= 900 &&
    (expected === undefined ||
      Math.abs(duration - expected) <= Math.min(7, duration * 0.05))
  );
}

export async function findAudiusRecording(
  song: RecognizedSong,
  signal: AbortSignal
) {
  const base = "https://api.audius.co/v1/tracks/";
  const query = encodeURIComponent(
    song.artist.trim() + " " + song.title.trim()
  );
  const search = await read(
    base + "search?app_name=FreeTune&limit=15&query=" + query,
    signal
  );
  if (!record(search) || !Array.isArray(search.data)) return;
  const matches = search.data.filter(
    (t) =>
      record(t) &&
      record(t.user) &&
      t.user.is_verified === true &&
      normalize(t.user.name) === normalize(song.artist) &&
      normalize(t.title) === normalize(song.title) &&
      t.is_available === true &&
      t.is_downloadable === true &&
      t.is_download_gated === false &&
      t.is_stream_gated === false &&
      t.is_unlisted === false &&
      !t.is_delete &&
      record(t.access) &&
      t.access.download === true &&
      (t.license === null || t.license === "All rights reserved") &&
      !t.license_url &&
      typeof t.duration === "number" &&
      sameDuration(t.duration, song.duration)
  );
  if (matches.length !== 1) return;
  const { id, permalink, duration } = matches[0];
  if (
    typeof id !== "string" ||
    !/^[a-zA-Z0-9]{3,24}$/.test(id) ||
    typeof permalink !== "string" ||
    !/^\/[a-zA-Z0-9_]{1,64}\/[a-zA-Z0-9_-]{1,320}$/.test(permalink)
  )
    return;
  // Use the public download route. Never use preview, stream or signed node URLs from search results.
  const url = base + id + "/download?app_name=FreeTune";
  return {
    url,
    size: undefined,
    duration: duration as number,
    contentSource: {
      name: "Audius",
      url: "https://audius.co" + permalink,
      credit:
        "\u00a9 " +
        song.artist +
        " \u2014 " +
        song.title +
        " \u00b7 Audius Open Music License https://openaudiofoundation.org/open-music-license.pdf"
    }
  };
}

const liveOrigin = "https://livemuz.com";
function liveSlug(value: string) {
  return [...normalize(value)]
    .map((c) => transliteration[c] ?? c)
    .join("")
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .replace(/ +/g, "-");
}

const edition = (s: string) =>
  normalize(s)
    .replace(
      / (?:acc?oustics?|акустика|акустическая версия)(?: version)?$/,
      " acoustic"
    )
    .replace(/ (?:mono|моно)(?: version| mix| версия)?$/, " mono");
const liveKey = (s: string) =>
  liveSlug(edition(s))
    .replace(/ya/g, "ia")
    .replace(/yu/g, "iu")
    .replace(/yi/g, "ii");
// Ukrainian catalog spellings and Latin artist credits often use
// different romanizations. Only use phonetic alternatives across scripts.
const cyrillic = /[а-яіїєґё]/i;
function artistKeys(value: string) {
  const slug = liveSlug(value);
  const keys = new Set([slug, liveKey(value)]);
  if (cyrillic.test(value)) {
    keys.add(liveKey(value.toLowerCase().replace(/й/g, "i")));
  } else {
    keys.add(slug.replace(/oo/g, "u").replace(/x/g, "ks"));
    keys.add(slug.replace(/y(?![au])/g, "i"));
    keys.add(liveKey(value).replace(/y/g, "i"));
  }
  return [...keys].filter((key) => /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(key));
}
export function sameArtist(a: string, b: string) {
  return (
    normalize(a) === normalize(b) ||
    (cyrillic.test(a) !== cyrillic.test(b) &&
      artistKeys(a).some((key) => artistKeys(b).includes(key)))
  );
}
export function sameTitle(a: string, b: string) {
  return (
    edition(a) === edition(b) ||
    (cyrillic.test(a + b) && liveKey(a) === liveKey(b))
  );
}
const liveId = (s: string) =>
  s
    .replace(/-acc?oustics?$/, "-acoustic")
    .replace(/-akustika$/, "-acoustic")
    .replace(/-mono-version$/, "-mono");

// LiveMuz can label mono editions as ordinary stereo MP3s. Check a bounded
// range away from the ID3 tag. For MPEG-1 Layer III each granule has 59 bits
// of channel side information. Require identical coding on non-silent frames.
export function monoFrames(bytes: Uint8Array) {
  let frames = 0;
  for (let i = 0; i + 36 <= bytes.length; ) {
    const rate = [44100, 48000, 32000][(bytes[i + 2] >> 2) & 3];
    const kbps = [
      0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320
    ][bytes[i + 2] >> 4];
    if (bytes[i] !== 255 || (bytes[i + 1] & 254) !== 250 || !rate || !kbps) {
      if (frames) return false;
      i++;
      continue;
    }
    const length =
      Math.floor((144000 * kbps) / rate) + ((bytes[i + 2] >> 1) & 1);
    if (i + length + 2 > bytes.length) break;
    if (bytes[i + length] !== 255 || (bytes[i + length + 1] & 254) !== 250) {
      i++;
      continue;
    }
    const mode = bytes[i + 3] >> 6;
    const start = i + 4 + (bytes[i + 1] & 1 ? 0 : 2);
    const bit = (n: number) => (bytes[start + (n >> 3)] >> (7 - (n & 7))) & 1;
    let sound = false;
    if (mode === 3) sound = true;
    else {
      if (mode !== 0) return false;
      for (const offset of [20, 138]) {
        for (let b = 0; b < 59; b++) {
          if (bit(offset + b) !== bit(offset + 59 + b)) return false;
          if (b < 12 && bit(offset + b)) sound = true;
        }
      }
    }
    if (sound) frames++;
    i += length;
  }
  return frames >= 8;
}

const checkMono = (url: string, signal: AbortSignal) =>
  read(url, signal, "mono");

export async function findLiveMuzRecording(
  song: RecognizedSong,
  signal: AbortSignal
) {
  const title = edition(song.title);
  const mono = title.endsWith(" mono");
  const base = title.replace(/ (mono|acoustic)$/, "");
  const slug = liveSlug(song.artist) + "-" + liveSlug(song.title);
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)+$/.test(slug) || slug.length > 320) return;
  const parse = async (page: unknown, search: boolean, albumMatch = false) => {
    if (typeof page !== "string" || page.length > 2000000) return;
    const matches = new Map<string, number>();
    new Parser({
      onopentag(_, attrs) {
        const raw = attrs["data-track"];
        if (!raw || raw.length > 4096) return;
        let t: unknown;
        try {
          t = JSON.parse(raw);
        } catch {
          return;
        }
        if (
          !record(t) ||
          typeof t.artist !== "string" ||
          !sameArtist(t.artist, song.artist) ||
          (normalize(t.artist) !== normalize(song.artist) &&
            !albumMatch &&
            song.duration === undefined &&
            !cyrillic.test(title)) ||
          typeof t.url !== "string" ||
          typeof t.title !== "string"
        )
          return;
        const id = /^\/getlk\/([a-z0-9-]{1,320})\.mp3$/.exec(t.url)?.[1];
        const duration = seconds(t.duration);
        if (
          !id ||
          !sameDuration(duration, song.duration) ||
          (song.duration === undefined && duration < 90)
        )
          return;
        if (!sameTitle(t.title, title)) {
          const expected =
            liveKey(t.artist) + "-" + liveKey(mono ? base : title);
          // The direct page can lose the same letters as the search results.
          // On that page require both an exact URL slug and verified duration.
          if (!search && (song.duration === undefined || id !== slug)) return;
          // The catalog sometimes drops Latin letters in display titles.
          // Reject extra words in the display title even if the URL matches.
          const display = normalize(t.title).replace(/ /g, "");
          if (!display) return;
          const full =
            title.replace(/ /g, "") + (title.endsWith(" acoustic") ? "s" : "");
          let cursor = 0;
          for (const c of display) {
            const next = full.indexOf(c, cursor);
            if (next < 0) return;
            cursor = next + 1;
          }
          const key = liveId(id);
          // Require the complete artist and edition in the file name. Never
          // remove a live, cover, remix or acoustic qualifier to force a match.
          if (
            key !== expected &&
            !(mono && key === expected + "-mono") &&
            !(
              (mono || song.duration !== undefined) &&
              !/\d$/.test(expected) &&
              key.startsWith(expected) &&
              /^\d{1,2}$/.test(key.slice(expected.length))
            )
          )
            return;
          if (
            /\b(live|cover|remix|karaoke|snippet|demo|минус|кавер|сниппет)\b/i.test(
              t.title
            )
          )
            return;
        }
        matches.set(id, duration);
      }
    }).end(page);
    if (matches.size > 6) return;
    if (mono) {
      await Promise.all(
        [...matches.keys()].map(async (id) => {
          if (
            !(await checkMono(
              liveOrigin + "/getlk/" + id + ".mp3",
              signal
            ).catch(() => false))
          )
            matches.delete(id);
        })
      );
    }
    if (matches.size !== 1) return;
    const [[id, duration]] = matches;
    return {
      url: liveOrigin + "/getlk/" + id + ".mp3",
      duration,
      size: undefined,
      contentSource: {
        name: "LiveMuz",
        url: liveOrigin + "/song/" + id + "/",
        credit: song.artist + " — " + song.title + " · LiveMuz"
      }
    };
  };
  const page = (path: string) =>
    read(liveOrigin + path, signal, "text").catch(() => undefined);
  const direct = await parse(await page("/song/" + slug + "/"), false);
  if (direct || signal.aborted) return direct;
  const result = await parse(
    await page("/search/?q=" + encodeURIComponent(song.artist + " " + base)),
    true
  );
  if (result || signal.aborted) return result;

  const album = song.album ? liveKey(song.album) : "";
  const keys = artistKeys(song.artist).filter(
    (key) =>
      album ||
      cyrillic.test(song.artist + title) ||
      key !== liveSlug(song.artist)
  );
  const alternatives = await Promise.all(
    keys.map(async (key) => {
      const html = await page("/artist/" + key + "/");
      if (typeof html !== "string" || html.length > 2000000) return;
      if (album) {
        const links = new Set<string>();
        new Parser({
          onopentag(name, { href }) {
            if (
              name === "a" &&
              /^\/album\/[a-z0-9-]+\/$/.test(href ?? "") &&
              (href === "/album/" + key + "-" + album + "/" ||
                href.replace(/-\d{4}\/$/, "/") ===
                  "/album/" + key + "-" + album + "/")
            )
              links.add(href);
          }
        }).end(html);
        if (links.size === 1) {
          const onAlbum = await parse(await page([...links][0]), true, true);
          if (onAlbum) return onAlbum;
        }
      }
      return parse(html, true);
    })
  );
  const unique = new Map(
    alternatives.filter((t) => !!t).map((t) => [t.url, t])
  );
  if (unique.size === 1) return [...unique.values()][0];
}

export async function findOpenRecording(
  song: RecognizedSong,
  signal: AbortSignal
) {
  const data = await read(
    "https://api.openverse.org/v1/audio/?source=jamendo,wikimedia_audio&license=by,cc0&page_size=20&q=" +
      encodeURIComponent(song.artist + " " + song.title),
    signal
  );
  if (!record(data) || !Array.isArray(data.results)) return;
  const matches = data.results.flatMap((row: unknown) => {
    if (
      !record(row) ||
      typeof row.title !== "string" ||
      edition(row.title) !== edition(song.title) ||
      normalize(row.creator) !== normalize(song.artist) ||
      typeof row.duration !== "number" ||
      typeof row.url !== "string" ||
      typeof row.foreign_landing_url !== "string"
    )
      return [];
    const duration = row.duration / 1000;
    const rights = license(row.license_url);
    if (
      !rights ||
      !sameDuration(duration, song.duration) ||
      (!song.duration && duration < 90)
    )
      return [];
    const url = row.url,
      page = row.foreign_landing_url;
    const jam =
      /^https:\/\/prod-\d+\.storage\.jamendo\.com\/\?trackid=(\d+)&format=mp32$/.exec(
        url
      );
    let name: string;
    if (
      row.source === "jamendo" &&
      jam &&
      page === "https://www.jamendo.com/track/" + jam[1]
    )
      name = "Jamendo";
    else if (
      row.source === "wikimedia_audio" &&
      /^https:\/\/upload\.wikimedia\.org\/wikipedia\/commons\/[\da-f]\/[\da-f]{2}\/[^/?#]+\.mp3$/i.test(
        url
      ) &&
      /^https:\/\/commons\.wikimedia\.org\/w\/index\.php\?curid=\d+$/.test(page)
    )
      name = "Wikimedia Commons";
    else return [];
    return [
      {
        url,
        duration,
        size: undefined,
        contentSource: {
          name,
          url: page,
          credit: song.artist + " — " + song.title + " · " + rights
        }
      }
    ];
  });
  return matches.length === 1 ? matches[0] : undefined;
}

const uaOrigin = "https://ua-zvuk.net";

export async function findUaZvukRecording(
  song: RecognizedSong,
  signal: AbortSignal
) {
  const slug = liveSlug(song.artist.replace(/[.’']/g, ""));
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug) || slug.length > 180) return;
  const artistUrl = uaOrigin + "/ukrainian-artists/" + slug + "/";
  const matches = new Map<string, { duration: number; page: string }>();
  let url = artistUrl;
  for (let page = 1; page <= 4; page++) {
    const html = await read(url, signal, "text");
    if (typeof html !== "string" || html.length > 2_000_000) return;
    const doc = parseDocument(html);
    const rows = DomUtils.findAll(
      ({ attribs }) =>
        !!attribs["data-track"] &&
        normalize(attribs["data-artist"]) === normalize(song.artist) &&
        !!attribs["data-title"] &&
        sameTitle(attribs["data-title"], song.title),
      doc.children
    );
    for (const row of rows) {
      const track = row.attribs["data-track"];
      if (!/^\/uploads\/files\/\d{4}-\d{2}\/[\w-]{1,320}\.mp3$/.test(track))
        continue;
      const time = DomUtils.findOne(
        (el) => el.attribs.class?.split(/\s+/).includes("track-time") ?? false,
        row.children
      );
      const link = DomUtils.findOne(
        (el) =>
          el.name === "a" &&
          /^https:\/\/ua-zvuk\.net\/\d+-[a-z0-9-]+\/$/.test(
            el.attribs.href ?? ""
          ),
        row.children
      );
      if (!time || !link) continue;
      const duration = seconds(DomUtils.textContent(time).trim());
      if (
        !sameDuration(duration, song.duration) ||
        (song.duration === undefined && duration < 90)
      )
        continue;
      matches.set(track, { duration, page: link.attribs.href });
    }
    if (matches.size > 1) return;
    const next = artistUrl + "page/" + (page + 1) + "/";
    if (
      !DomUtils.findOne(
        (el) => el.name === "a" && el.attribs.href === next,
        doc.children
      )
    )
      break;
    url = next;
  }
  if (matches.size !== 1) return;
  const [[track, match]] = matches;
  return {
    url: uaOrigin + track,
    size: undefined,
    duration: match.duration,
    contentSource: {
      name: "UA-Zvuk",
      url: match.page,
      credit: song.artist + " — " + song.title + " · UA-Zvuk"
    }
  };
}

export async function findOnlineRecording(
  song: RecognizedSong,
  signal: AbortSignal
) {
  if (
    !normalize(song.artist) ||
    !normalize(song.title) ||
    song.title.length > 180 ||
    song.artist.length > 180
  )
    return;
  const archive = await findArchiveRecording(song, signal).catch(
    () => undefined
  );
  if (signal.aborted) throw new Error("Cancelled");
  if (archive) return archive;
  const audius = await findAudiusRecording(song, signal).catch(() => undefined);
  if (signal.aborted) throw new Error("Cancelled");
  if (audius) return audius;
  const live = await findLiveMuzRecording(song, signal).catch(() => undefined);
  if (signal.aborted) throw new Error("Cancelled");
  if (live) return live;
  const ua = await findUaZvukRecording(song, signal).catch(() => undefined);
  if (signal.aborted) throw new Error("Cancelled");
  if (ua) return ua;
  return findOpenRecording(song, signal).catch(() => undefined);
}
