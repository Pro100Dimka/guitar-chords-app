/* global __DEV__ */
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
  mode: "json" | "text" = "json"
): Promise<unknown> {
  if (signal.aborted) throw new Error("Cancelled");
  const controller = new AbortController();
  const abort = () => controller.abort();
  const timer = setTimeout(abort, 12000);
  signal.addEventListener("abort", abort, { once: true });
  try {
    const response = await fetch(url, {
      headers: catalogHeaders,
      signal: controller.signal,
      credentials: "omit"
    });
    if (
      !response.ok ||
      Number(response.headers.get("Content-Length")) > 2_000_000
    )
      throw new Error("MusicUnavailable");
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

async function findAudiusRecording(song: RecognizedSong, signal: AbortSignal) {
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
      t.license === null &&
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

async function findLiveMuzRecording(song: RecognizedSong, signal: AbortSignal) {
  const slug = liveSlug(song.artist) + "-" + liveSlug(song.title);
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)+$/.test(slug) || slug.length > 320) return;
  const page = await read(liveOrigin + "/song/" + slug + "/", signal, "text");
  if (typeof page !== "string" || page.length > 2_000_000) return;
  const matches = new Map<string, number>();
  const parser = new Parser({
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
        normalize(t.artist) !== normalize(song.artist) ||
        normalize(t.title) !== normalize(song.title) ||
        typeof t.url !== "string"
      )
        return;
      const path = /^\/getlk\/([a-z0-9-]{1,320})\.mp3$/.exec(t.url);
      const duration = seconds(t.duration);
      if (
        !path ||
        !sameDuration(duration, song.duration) ||
        (song.duration === undefined && duration < 90)
      )
        return;
      matches.set(path[1], duration);
    }
  });
  parser.end(page);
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
}

const uaOrigin = "https://ua-zvuk.net";

async function findUaZvukRecording(song: RecognizedSong, signal: AbortSignal) {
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
        normalize(attribs["data-title"]) === normalize(song.title),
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
  // A public web player alone does not authorize a third-party download.
  if (!__DEV__) return;
  const live = await findLiveMuzRecording(song, signal).catch(() => undefined);
  if (signal.aborted) throw new Error("Cancelled");
  if (live) return live;
  const ua = await findUaZvukRecording(song, signal).catch(() => undefined);
  if (signal.aborted) throw new Error("Cancelled");
  return ua;
}
