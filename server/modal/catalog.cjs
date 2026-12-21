const fs = require("node:fs");
const crypto = require("node:crypto");
const catalog = require("./recording-catalog");
const { discover, lyrics } = require("./discovery.cjs");
const { allowed, extraLookups } = require("./extra-recordings.cjs");
const fetchRemote = globalThis.fetch;

// Only the bundled catalog can construct URLs. Validate every redirect before
// connecting, including redirects to media servers.
async function read(input, options, limit, fixedHost) {
  let url = new URL(input);
  for (let redirects = 0; redirects <= 4; redirects++) {
    if (
      url.protocol !== "https:" ||
      url.username ||
      url.password ||
      url.port ||
      (fixedHost
        ? typeof fixedHost === "function"
          ? !fixedHost(url)
          : url.hostname !== fixedHost
        : !/^(?:(?:[a-z0-9-]+\.)*(?:archive\.org|audius\.co)|(?:cdn\.)?livemuz\.com|ua-zvuk\.net|api\.openverse\.org|upload\.wikimedia\.org|prod-\d+\.storage\.jamendo\.com)$/.test(
            url.hostname
          ))
    )
      throw Error("Invalid origin");
    const response = await fetchRemote(url, { ...options, redirect: "manual" });
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      await response.body?.cancel();
      if (url.hostname === "ua-zvuk.net" || !response.headers.get("location"))
        break;
      url = new URL(response.headers.get("location"), url);
      continue;
    }
    if (
      response.status !== (options.headers?.Range ? 206 : 200) ||
      Number(response.headers.get("content-length")) > limit
    ) {
      await response.body?.cancel();
      break;
    }
    let size = 0;
    const chunks = [];
    for await (const chunk of response.body) {
      size += chunk.length;
      if (size > limit) throw Error("Response too large");
      chunks.push(chunk);
    }
    return Buffer.concat(chunks);
  }
  throw Error("Unavailable");
}
globalThis.fetch = async (url, options) =>
  new Response(
    await read(url, options, options.headers?.Range ? 65536 : 2000000),
    {
      status: options.headers?.Range ? 206 : 200
    }
  );

async function download(track, signal) {
  const data = await read(
    track.url,
    {
      signal,
      headers: track.source
        ? { ...catalog.catalogHeaders, Referer: track.referer }
        : catalog.catalogHeaders
    },
    catalog.maxRecordingBytes,
    track.source ? (url) => allowed(track.source, url, true) : undefined
  );
  if (
    data.length < 4096 ||
    (track.size && track.size !== data.length) ||
    (track.sha1 &&
      crypto.createHash("sha1").update(data).digest("hex") !== track.sha1) ||
    (data.toString("ascii", 0, 3) !== "ID3" &&
      !(data[0] === 255 && data[1] >= 224))
  )
    throw Error("Invalid recording");
  if (track.source) {
    // Use the same decoder as catalog.py before accepting a mirror. The audio
    // stays in memory; only a duration comes back across the pipe.
    const length = Number(
      require("node:child_process").execFileSync(
        "python",
        [
          "-c",
          "import sys,io; from mutagen.mp3 import MP3; print(MP3(io.BytesIO(sys.stdin.buffer.read())).info.length)"
        ],
        { input: data, timeout: 2500, stdio: ["pipe", "pipe", "ignore"] }
      )
    );
    if (!Number.isFinite(length) || Math.abs(length - track.duration) > 2)
      throw Error("Wrong duration");
  }
  return data;
}

async function main() {
  const song = JSON.parse(fs.readFileSync(0, "utf8"));
  const signal = AbortSignal.timeout(32000);
  const lookup = async (host, path) => {
    const data = await read(
      "https://" + host + path,
      {
        signal: AbortSignal.any([signal, AbortSignal.timeout(3500)]),
        headers: catalog.catalogHeaders
      },
      2000000,
      host
    );
    return data.toString("utf8");
  };
  const requests = new Map();
  function query(host, path) {
    const id = host + path;
    if (!requests.has(id)) requests.set(id, lookup(host, path));
    return requests.get(id);
  }
  if (process.argv.includes("--lyrics-only")) {
    const text = await lyrics(song, query);
    process.stdout.write(JSON.stringify(text || null), () => process.exit(0));
    return;
  }
  const { track, data } = await discover(
    song,
    signal,
    query,
    download,
    undefined,
    extraLookups(read)
  );
  const words = await Promise.race([
    lyrics({ ...song, duration: track.duration }, query).catch(() => null),
    new Promise((resolve) => setTimeout(resolve, 5500, null))
  ]);
  const meta = JSON.stringify({
    ...(words ? { catalogLyrics: words } : {}),
    duration: track.duration,
    contentSource: track.contentSource
  });
  process.stdout.write(meta + "\n");
  process.stdout.write(data, () => process.exit(0));
}
main().catch(() => process.exit(1));
