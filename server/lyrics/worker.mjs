const MAX_AUDIO = 25_000_000;
/** @param {number} status @param {unknown} value */
const json = (status, value) => new Response(JSON.stringify(value), {
  status, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }
});
/** @type {Record<string,string>} */
const languages = { english: "en", russian: "ru", ukrainian: "uk", spanish: "es", french: "fr", german: "de", italian: "it", portuguese: "pt", polish: "pl", japanese: "ja", korean: "ko", chinese: "zh", arabic: "ar", turkish: "tr" };
/** @param {unknown} value */
const languageCode = value => typeof value === "string"
  ? languages[value.toLowerCase()] || (/^[a-z]{2,3}$/.test(value) ? value : null) : null;

/** @param {unknown} value */
export function transcriptionResult(value) {
  if (!value || typeof value !== "object" || !("words" in value) || !Array.isArray(value.words) || value.words.length > 18000)
    throw Error("Invalid upstream response");
  const words = value.words.map(w => {
    if (typeof w.word !== "string" || w.word.length > 200 || !w.word.trim() ||
        !Number.isFinite(w.start) || !Number.isFinite(w.end) ||
        w.start < 0 || w.end < w.start || w.end > 901) throw Error("Invalid word");
    return { word: w.word, start: w.start, end: w.end };
  });
  const segments = "segments" in value && Array.isArray(value.segments) ? value.segments.slice(0, 2000).map(s => ({
    no_speech_prob: Number.isFinite(s.no_speech_prob) ? s.no_speech_prob : 1,
    avg_logprob: Number.isFinite(s.avg_logprob) ? s.avg_logprob : -10
  })) : [];
  return { words, segments, language: languageCode("language" in value ? value.language : null), reviewRequired: true };
}

/**
 * No audio storage, arbitrary upstream URLs, client credentials, or paid fallback.
 * @typedef {{limit: (options: {key: string}) => Promise<{success: boolean}>}} Limiter
 * @param {Request} request
 * @param {{GROQ_API_KEY?: string, IP_LIMIT?: Limiter, SERVICE_LIMIT?: Limiter}} env
 * @param {typeof fetch} upstream
 */
export async function handle(request, env, upstream = fetch) {
  const path = new URL(request.url).pathname;
  const ready = !!(env.GROQ_API_KEY && env.IP_LIMIT && env.SERVICE_LIMIT);
  if (path === "/health" && request.method === "GET") return json(ready ? 200 : 503, { ready });
  if (path !== "/transcribe") return json(404, { code: "NotFound" });
  if (request.method !== "POST") return json(405, { code: "MethodNotAllowed" });
  if (!env.GROQ_API_KEY || !env.IP_LIMIT || !env.SERVICE_LIMIT) return json(503, { code: "LyricsUnavailable" });
  const type = request.headers.get("content-type") || "";
  const length = Number(request.headers.get("content-length") || 0);
  if (!request.body || !type.startsWith("multipart/form-data;") || length > MAX_AUDIO + 10000)
    return json(413, { code: "LyricsFileTooLarge" });
  try {
    // Provider free-tier limits remain the strict overall ceiling. These edge
    // limits reduce bursts; they are deliberately not presented as authentication.
    const ip = request.headers.get("cf-connecting-ip");
    if (!ip) return json(400, { code: "InvalidRequest" });
    if (!(await env.IP_LIMIT.limit({ key: ip })).success ||
        !(await env.SERVICE_LIMIT.limit({ key: "transcribe" })).success)
      return json(429, { code: "LyricsQuota" });
    let bytes = 0;
    const bounded = request.body.pipeThrough(new TransformStream({ transform(chunk, controller) {
      bytes += chunk.byteLength;
      if (bytes > MAX_AUDIO + 10000) throw Error("Upload too large");
      controller.enqueue(chunk);
    } }));
    let fields;
    try { fields = await new Response(bounded, { headers: { "content-type": type } }).formData(); }
    catch { return json(400, { code: "InvalidAudio" }); }
    const audio = fields.get("audio"), language = fields.get("language");
    if ([...fields.keys()].some(k => !["audio", "language"].includes(k)) ||
        fields.getAll("audio").length !== 1 || fields.getAll("language").length > 1 ||
        !audio || typeof audio === "string" || audio.size < 1 || audio.size > MAX_AUDIO ||
        (language !== null && (typeof language !== "string" || !/^[a-z]{2,3}$/.test(language))))
      return json(400, { code: "InvalidAudio" });
    /** @type {Record<string,string>} */
    const extensions = { "audio/mp4": "m4a", "audio/m4a": "m4a", "audio/wav": "wav", "audio/mpeg": "mp3", "audio/flac": "flac", "audio/ogg": "ogg" };
    // React Native's iOS file handler can replace the supplied MIME with
    // the extension's system MIME when it creates the multipart upload.
    const mime = audio.type === "audio/x-m4a" ? "audio/mp4"
      : audio.type === "audio/x-wav" ? "audio/wav" : audio.type;
    const extension = extensions[mime];
    if (!extension) return json(400, { code: "InvalidAudio" });
    const form = new FormData();
    form.set("file", audio.type === mime ? audio : audio.slice(0, audio.size, mime), "audio." + extension);
    form.set("model", "whisper-large-v3");
    form.set("response_format", "verbose_json");
    form.append("timestamp_granularities[]", "word");
    form.append("timestamp_granularities[]", "segment");
    form.set("temperature", "0");
    if (language) form.set("language", language);
    const response = await upstream("https://api.groq.com/openai/v1/audio/transcriptions", {
      method: "POST", headers: { Authorization: "Bearer " + env.GROQ_API_KEY, "User-Agent": "FreeTune/1.0.1 (https://github.com/Pro100Dimka/guitar-chords-app)" },
      body: form, signal: AbortSignal.any([request.signal, AbortSignal.timeout(120000)])
    });
    if (!response.ok) return json(response.status === 429 ? 429 : 503,
      { code: response.status === 429 ? "LyricsQuota" : "LyricsUnavailable" });
    const text = await response.text();
    if (text.length > 2_000_000) throw Error("Upstream response too large");
    return json(200, transcriptionResult(JSON.parse(text)));
  } catch { return json(503, { code: "LyricsUnavailable" }); }
}
export default { fetch: handleRequest };
/** @param {Request} request @param {Parameters<typeof handle>[1]} env */
function handleRequest(request, env) { return handle(request, env); }
