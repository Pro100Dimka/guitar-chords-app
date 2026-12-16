import { Dirs, FileSystem } from "react-native-file-access";
import { recognizeLocalSong, type LocalSongChords } from "../local-song-chords";
import type { RecognizedSong } from "./recognition";

const origin = "https://archive.org";
const headers = { "User-Agent": "FreeTune/1.0 (mobile chord analysis)" };
const limit = 40 * 1024 * 1024;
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
  /^https?:\/\/creativecommons\.org\/(?:publicdomain\/zero\/1\.0|licenses\/by\/4\.0)\/?$/.test(
    url
  )
    ? url.replace(/^http:/, "https:")
    : undefined;

async function json(url: string, signal: AbortSignal): Promise<unknown> {
  if (signal.aborted) throw new Error("Cancelled");
  const controller = new AbortController();
  const abort = () => controller.abort();
  const timer = setTimeout(abort, 12000);
  signal.addEventListener("abort", abort, { once: true });
  try {
    const response = await fetch(url, {
      headers,
      signal: controller.signal,
      credentials: "omit"
    });
    if (
      !response.ok ||
      Number(response.headers.get("Content-Length")) > 2_000_000
    )
      throw new Error("MusicUnavailable");
    return await response.json();
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", abort);
  }
}

function seconds(value: unknown) {
  if (typeof value === "number") return value;
  if (typeof value !== "string" || !/^(?:\d+:[0-5])?\d+(?:\.\d+)?$/.test(value))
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
    '" AND title:"' +
    title +
    '" AND licenseurl:*';
  const search = await json(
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
      normalize(x.title) === title &&
      license(x.licenseurl)
  );
  if (matches.length !== 1) return;
  const id = matches[0].identifier;
  if (typeof id !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,149}$/.test(id))
    return;
  const item = await json(origin + "/metadata/" + id, signal);
  if (!record(item) || !record(item.metadata) || !Array.isArray(item.files))
    return;
  const meta = item.metadata;
  const rights = license(meta.licenseurl);
  if (
    !rights ||
    rights !== license(matches[0].licenseurl) ||
    meta.identifier !== id ||
    meta.mediatype !== "audio" ||
    meta["access-restricted-item"] ||
    meta["is_dark"] ||
    normalize(meta.creator) !== artist ||
    normalize(meta.title) !== title
  )
    return;
  const files = item.files.filter(
    (file) =>
      record(file) &&
      typeof file.name === "string" &&
      /\.mp3$/i.test(file.name) &&
      !file.private
  );
  if (files.length !== 1) return;
  const file = files[0],
    size = Number(file.size),
    duration = seconds(file.length);
  if (
    /[\\/\x00-\x1f]/.test(file.name) ||
    file.name.length > 240 ||
    normalize(file.title) !== title ||
    (file.artist && normalize(file.artist) !== artist) ||
    !Number.isSafeInteger(size) ||
    size <= 0 ||
    size > limit ||
    !Number.isFinite(duration) ||
    duration < 20 ||
    duration > 900 ||
    (song.duration !== undefined &&
      Math.abs(duration - song.duration) > Math.min(7, duration * 0.05)) ||
    typeof file.sha1 !== "string" ||
    !/^[0-9a-f]{40}$/.test(file.sha1)
  )
    return;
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

export async function analyzeArchiveRecording(
  song: RecognizedSong,
  onPhase: Parameters<typeof recognizeLocalSong>[0],
  signal: AbortSignal
): Promise<LocalSongChords | null> {
  const track = await findArchiveRecording(song, signal);
  if (!track || signal.aborted) return null;
  const path =
    Dirs.CacheDir +
    "/freetune-archive-" +
    Date.now() +
    "-" +
    Math.random().toString(36).slice(2) +
    ".mp3";
  try {
    const cancel = () => void request.cancel().catch(() => {});
    const request = FileSystem.fetchManaged(
      track.url,
      { path, headers },
      (bytes) => {
        if (bytes > track.size) cancel();
      }
    );
    signal.addEventListener("abort", cancel, { once: true });
    const timer = setTimeout(cancel, 90000);
    try {
      const response = await request.result;
      if (
        signal.aborted ||
        response.status !== 200 ||
        !/^audio\/(?:mpeg|mp3)(?:;|$)/i.test(
          response.getHeader("Content-Type") ?? ""
        )
      )
        return null;
    } finally {
      clearTimeout(timer);
      signal.removeEventListener("abort", cancel);
    }
    // Verify the complete file against the archive manifest before decoding.
    if (
      (await FileSystem.stat(path)).size !== track.size ||
      (await FileSystem.hash(path, "SHA-1")).toLowerCase() !== track.sha1 ||
      signal.aborted
    )
      return null;
    const analysis = await recognizeLocalSong(onPhase, false, {
      song: {
        title: song.title,
        artist: song.artist,
        uri: "file://" + path,
        token: path
      },
      signal
    });
    if (Math.abs(analysis.duration - track.duration) > 2) return null;
    return { ...analysis, contentSource: track.contentSource };
  } finally {
    await FileSystem.unlink(path).catch(() => {});
  }
}
