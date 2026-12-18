const fs = require("node:fs");
const crypto = require("node:crypto");
const catalog = require("./recording-catalog");
const fetchRemote = globalThis.fetch;

// Only the bundled catalog can construct URLs. Validate every redirect before
// connecting, including redirects to media servers.
async function read(input, options, limit) {
  let url = new URL(input);
  for (let redirects = 0; redirects <= 4; redirects++) {
    if (
      url.protocol !== "https:" ||
      url.username ||
      url.password ||
      url.port ||
      !/^(?:(?:[a-z0-9-]+\.)*(?:archive\.org|audius\.co)|(?:cdn\.)?livemuz\.com|ua-zvuk\.net|api\.openverse\.org|upload\.wikimedia\.org|prod-\d+\.storage\.jamendo\.com)$/.test(
        url.hostname
      )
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

async function main() {
  const song = JSON.parse(fs.readFileSync(0, "utf8"));
  const signal = AbortSignal.timeout(32000);
  const lookups = [
    catalog.findArchiveRecording,
    catalog.findAudiusRecording,
    catalog.findLiveMuzRecording,
    catalog.findUaZvukRecording
  ];
  const candidates = lookups.map(async (find) => {
    const track = await find(song, signal);
    if (!track) throw Error("No match");
    return track;
  });
  // Fetch only one audio file. No URL supplied by the caller is ever used.
  const track = await Promise.any(candidates).catch(() =>
    catalog.findOpenRecording(song, signal)
  );
  if (!track) throw Error("No matching version");
  const data = await read(
    track.url,
    { signal, headers: catalog.catalogHeaders },
    catalog.maxRecordingBytes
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
  const meta = JSON.stringify({
    duration: track.duration,
    contentSource: track.contentSource
  });
  process.stdout.write(meta + "\n");
  process.stdout.write(data, () => process.exit(0));
}
main().catch(() => process.exit(1));
