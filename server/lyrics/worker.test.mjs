import test from "node:test";
import assert from "node:assert/strict";
import worker, { handle, transcriptionResult } from "./worker.mjs";

const limiter = () => ({ limit: async () => ({ success: true }) });
const environment = () => ({ GROQ_API_KEY: "test-secret", IP_LIMIT: limiter(), SERVICE_LIMIT: limiter() });
const request = (extra = {}, type = "audio/mp4") => {
  const body = new FormData();
  body.append("audio", new File(["test-audio"], "private artist title.m4a", { type }));
  for (const [key, value] of Object.entries(extra)) body.append(key, value);
  return new Request("https://example.invalid/transcribe", { method: "POST", headers: { "cf-connecting-ip": "192.0.2.1" }, body });
};
const result = { language: "russian", words: [{ word: "Привет", start: 1, end: 2 }], segments: [{ no_speech_prob: 0.01, avg_logprob: -0.1 }], text: "not returned twice" };

test("forwards only audio and supported language to the fixed transcription endpoint", async () => {
  let called = 0;
  const response = await handle(request({ language: "ru" }), environment(), async (url, options) => {
    called++;
    assert.equal(url, "https://api.groq.com/openai/v1/audio/transcriptions");
    assert.equal(options.headers.Authorization, "Bearer test-secret");
    assert.equal(options.body.get("file").name, "audio.m4a");
    assert.equal(options.body.get("model"), "whisper-large-v3");
    assert.equal(options.body.get("language"), "ru");
    return Response.json(result);
  });
  assert.equal(called, 1);
  const value = await response.json();
  assert.deepEqual(value.words, result.words);
  assert.equal(value.language, "ru");
  assert.equal(value.text, undefined);
  assert.equal(JSON.stringify(value).includes("test-secret"), false);
});

test("normalizes iOS multipart media types", async () => {
  for (const [alias, mime, name] of [
    ["audio/x-m4a", "audio/mp4", "audio.m4a"],
    ["audio/x-wav", "audio/wav", "audio.wav"]
  ]) {
    const response = await handle(request({}, alias), environment(), async (_, options) => {
      const audio = options.body.get("file");
      assert.equal(audio.name, name);
      assert.equal(audio.type, mime);
      assert.equal(await audio.text(), "test-audio");
      return Response.json(result);
    });
    assert.equal(response.status, 200);
  }
});

test("rejects client URLs, provider/model overrides and invalid languages without forwarding", async () => {
  for (const extra of [{ url: "https://example.com" }, { model: "anything" }, { language: "../../" }, { api_key: "anything" }]) {
    let called = false;
    const response = await handle(request(extra), environment(), async () => { called = true; return Response.json(result); });
    assert.equal(response.status, 400);
    assert.equal(called, false);
  }
});

test("missing configuration fails closed including the real Workers entry signature", async () => {
  const response = await worker.fetch(request(), {}, { waitUntil() {} });
  assert.equal(response.status, 503);
});

test("edge quota rejection makes no provider request", async () => {
  const env = environment(); env.IP_LIMIT = { limit: async () => ({ success: false }) };
  const response = await handle(request(), env, async () => { assert.fail("Must not call provider"); });
  assert.equal(response.status, 429);
});

test("provider quota and failures are redacted with no paid fallback", async () => {
  for (const status of [429, 401, 500]) {
    let calls = 0;
    const response = await handle(request(), environment(), async () => { calls++; return new Response("private upstream diagnostic", { status }); });
    assert.equal(response.status, status === 429 ? 429 : 503);
    assert.equal(calls, 1);
    assert.equal((await response.text()).includes("private"), false);
  }
});

test("oversized and chunked invalid uploads are rejected before provider invocation", async () => {
  const req = request(); req.headers.set("content-length", "25010001");
  assert.equal((await handle(req, environment())).status, 413);
  let remaining = 26;
  const stream = new ReadableStream({ pull(controller) {
    if (remaining-- > 0) controller.enqueue(new Uint8Array(1_000_000));
    else controller.close();
  } });
  const chunked = new Request("https://example.invalid/transcribe", { method: "POST", duplex: "half", headers: { "cf-connecting-ip": "192.0.2.1", "content-type": "multipart/form-data; boundary=bad" }, body: stream });
  assert.equal((await handle(chunked, environment(), () => assert.fail("Unexpected upstream call"))).status, 400);
});

test("invalid timestamps and oversized word lists never become imported lyrics", () => {
  assert.throws(() => transcriptionResult({ words: [{ word: "x", start: 2, end: 1 }] }));
  assert.throws(() => transcriptionResult({ words: Array(18001).fill(result.words[0]) }));
});

test("unknown routes and methods cannot reach the provider", async () => {
  assert.equal((await handle(new Request("https://example.invalid/anything"), environment())).status, 404);
  assert.equal((await handle(new Request("https://example.invalid/transcribe"), environment())).status, 405);
});
