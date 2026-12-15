// Local Metro only. Disabled unless a developer explicitly configures yt-dlp.
/** @typedef {{ title: string, artist: string, duration?: number }} Identity */
/** @typedef {{ id: string, title?: string, duration: number, live_status?: string, channel?: string, uploader?: string, artist?: string, track?: string }} Recording */
/** @typedef {import("node:http").IncomingMessage} IncomingMessage */
/** @typedef {import("node:http").ServerResponse} ServerResponse */
const { execFile } = require("node:child_process");
const { createReadStream } = require("node:fs");
const { mkdtemp, rm, stat } = require("node:fs/promises");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { pipeline } = require("node:stream/promises");
const { promisify } = require("node:util");

const run = promisify(execFile);
const prefix = "/__freetune_chords/online-audio";
const limit = 40 * 1024 * 1024;
const extractorOptions = ["--ignore-config", "--no-cache-dir", "--no-playlist"];
let busy = false;

/** @param {unknown} value */
const normalized = (value) =>
  String(value ?? "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

/** @param {Recording[]} entries @param {Identity} identity */
function matchRecording(entries, { title, artist, duration }) {
  const exactTitle = normalized(title);
  const exactArtist = normalized(artist);
  const allowedTitles = new Set([
    exactTitle,
    exactArtist + " " + exactTitle,
    exactTitle + " " + exactArtist
  ]);
  const candidates = entries.filter((entry) => {
    if (!/^[\w-]{11}$/.test(entry?.id) || entry.live_status === "is_live")
      return false;
    if (
      !Number.isFinite(entry.duration) ||
      entry.duration < 20 ||
      entry.duration > 900
    )
      return false;
    if (typeof duration === "number" && Math.abs(entry.duration - duration) > 7)
      return false;
    const channel = String(entry.channel || entry.uploader || "");
    const credited = normalized(channel.replace(/\s+-\s+Topic$/i, ""));
    const name = normalized(
      String(entry.title ?? "").replace(
        /\s*[([]\s*official\s+(?:music\s+)?(?:video|audio)\s*[)\]]\s*$/i,
        ""
      )
    );
    return (
      (credited === exactArtist || normalized(entry.artist) === exactArtist) &&
      (allowedTitles.has(name) || normalized(entry.track) === exactTitle)
    );
  });
  return candidates.sort((a, b) => {
    /** @param {Recording} entry */
    const topic = (entry) =>
      /\s+-\s+Topic$/i.test(entry.channel || entry.uploader || "");
    return (
      Number(topic(b)) - Number(topic(a)) ||
      (typeof duration === "number"
        ? Math.abs(a.duration - duration) - Math.abs(b.duration - duration)
        : 0)
    );
  })[0];
}

/** @param {Identity | null} song */
function validIdentity(song) {
  return (
    song &&
    [song.title, song.artist].every(
      (value) =>
        typeof value === "string" &&
        value.length <= 180 &&
        normalized(value).length > 0
    ) &&
    (song.duration === undefined ||
      (Number.isFinite(song.duration) &&
        song.duration >= 20 &&
        song.duration <= 900))
  );
}

/** @param {ServerResponse} res @param {number} status */
function reply(res, status) {
  if (res.destroyed || res.headersSent) return;
  res.writeHead(status, { "Cache-Control": "no-store" });
  res.end();
}

/** @param {IncomingMessage} req @param {ServerResponse} res @param {string} downloader */
async function receiveAudio(req, res, downloader) {
  if (busy) return reply(res, 429);
  if (
    req.headers.origin ||
    req.headers["transfer-encoding"] ||
    !/^application\/json\b/i.test(req.headers["content-type"] ?? "")
  )
    return reply(res, 400);
  const length = Number(req.headers["content-length"]);
  if (!Number.isInteger(length) || length <= 0 || length > 4096)
    return reply(res, 400);

  busy = true;
  const controller = new AbortController();
  res.on("close", () => controller.abort());
  let directory;
  try {
    let song;
    try {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      song = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    } catch {
      return reply(res, 400);
    }
    if (!validIdentity(song)) return reply(res, 400);

    const { stdout } = await run(
      downloader,
      [
        ...extractorOptions,
        "--no-warnings",
        "--flat-playlist",
        "--dump-single-json",
        `ytsearch12:${song.artist.trim()} ${song.title.trim()}`
      ],
      { timeout: 35_000, signal: controller.signal }
    );
    const match = matchRecording(JSON.parse(stdout).entries ?? [], song);
    if (!match) return reply(res, 404);

    directory = await mkdtemp(join(tmpdir(), "freetune-online-audio-"));
    const audio = join(directory, "audio.m4a");
    await run(
      downloader,
      [
        ...extractorOptions,
        "--no-warnings",
        "--no-progress",
        "--max-filesize",
        String(limit),
        "-f",
        "bestaudio[ext=m4a]",
        "-o",
        audio,
        `https://www.youtube.com/watch?v=${match.id}`
      ],
      { timeout: 120_000, signal: controller.signal }
    );
    const { size } = await stat(audio);
    if (!size || size > limit) return reply(res, 502);
    res.writeHead(200, {
      "Content-Type": "audio/mp4",
      "Content-Length": size,
      "Cache-Control": "no-store"
    });
    await pipeline(createReadStream(audio), res, { signal: controller.signal });
  } catch {
    if (!controller.signal.aborted) reply(res, 502);
  } finally {
    busy = false;
    if (directory)
      await rm(directory, {
        recursive: true,
        force: true,
        maxRetries: 3
      }).catch(() => {});
  }
}

/** @param {IncomingMessage} req @param {ServerResponse} res @param {() => void} next */
function onlineSongMiddleware(req, res, next) {
  const path = req.url?.split("?")[0];
  const downloader = process.env.FREETUNE_DEV_AUDIO_YTDLP;
  if (path === prefix + "/status")
    return reply(res, downloader && req.method === "GET" ? 204 : 404);
  if (path !== prefix) return next();
  if (!downloader || req.method !== "POST") return reply(res, 404);
  void receiveAudio(req, res, downloader);
}

module.exports = { onlineSongMiddleware, matchRecording };
