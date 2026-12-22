import { FileSystem } from "react-native-file-access";
import {
  AppState,
  Alert,
  DeviceEventEmitter,
  NativeModules,
  Platform
} from "react-native";
import {
  clearCloudResults,
  pendingAnalysis,
  modalAnalysis
} from "../src/components/modal-analysis";
import {
  localChordDraft,
  recognizeCatalogSong,
  recognizeLocalSong,
  cancelLocalSong
} from "../src/components/local-song-chords";
import { usePreferences } from "../src/components/preferences";

jest.mock("react-native-file-access", () => ({
  Dirs: { CacheDir: "/cache" },
  FileSystem: {
    readFile: jest.fn(),
    writeFile: jest.fn(),
    unlink: jest.fn(),
    fetchManaged: jest.fn(),
    readFileChunk: jest.fn(),
    stat: jest.fn(),
    hash: jest.fn()
  }
}));

const originalFetch = global.fetch;

const send = jest.fn();
const job = "1".repeat(64);
const uri = "file:///song.mp3";
const request = jest.fn();
const local = jest.fn();
const response = (status: number, value: unknown = {}) => ({
  status,
  ok: status >= 200 && status < 300,
  json: async () => value
});
const score = {
  engine: "chroma-v2",
  duration: 4,
  tempo: 120,
  segments: [{ start: 0, end: 4, chord: "Am", confidence: 0 }],
  stemScore: {
    version: 3,
    tempo: 120,
    beatsPerBar: 4,
    beatUnit: 4,
    barCount: 1,
    grid: [
      { tick: 0, numerator: 4, denominator: 4, beats: [0, 0.5, 1, 1.5, 2] }
    ],
    notes: [{ tick: 0, duration: 24, string: 1, fret: 2 }],
    chords: [{ tick: 0, name: "Am" }]
  }
};

beforeEach(() => {
  jest.useFakeTimers();
  clearCloudResults();
  send.mockReset().mockResolvedValue(response(204));
  request
    .mockReset()
    .mockResolvedValue(response(204))
    .mockResolvedValueOnce(
      response(200, {
        maxBytes: 10000000,
        upload: "e".repeat(64),
        partBytes: 65536
      })
    );
  (FileSystem.readFileChunk as jest.Mock).mockImplementation(
    async (_uri, _offset, length) => Buffer.alloc(length).toString("base64")
  );
  (FileSystem.fetchManaged as jest.Mock).mockImplementation(
    (_url, options) => ({ result: send(options), cancel: jest.fn() })
  );
  global.fetch = jest.fn((url, options) => {
    if (options?.method === "PUT") return send(options);
    if (options?.method === "POST")
      return Promise.resolve(response(202, { job }));
    return request(url, options);
  }) as typeof fetch;
  usePreferences.setState({
    modalAnalysis: "cloud",
    modalInstall: "a".repeat(32)
  });
  (FileSystem.stat as jest.Mock).mockResolvedValue({ size: 12345 });
  (FileSystem.hash as jest.Mock).mockResolvedValue("b".repeat(64));
  NativeModules.OfflineChordAnalysis = {
    analyzeFile: local.mockReset().mockResolvedValue(score),
    cancel: jest.fn()
  };
  NativeModules.LocalMusicPicker = {
    pickSong: jest
      .fn()
      .mockResolvedValue({ uri, title: "Track", artist: "", token: "1" }),
    releaseSong: jest.fn(),
    cancelSelection: jest.fn()
  };
});
afterEach(() => {
  delete NativeModules.ModalUpload;
  global.fetch = originalFetch;

  jest.restoreAllMocks();
  jest.useRealTimers();
  clearCloudResults();
});

test.each(["ios", "android"] as const)("a new microphone match on %s always asks before using the catalog", async os => {
  jest.replaceProperty(Platform, "OS", os);
  const dialog = jest.spyOn(Alert, "alert").mockImplementation((_title, _message, buttons) => {
    buttons?.[0].onPress?.();
  });
  for (const title of ["First", "Second"]) {
    await expect(recognizeCatalogSong({ artist: "Artist", title }, jest.fn(), new AbortController().signal)).resolves.toBeNull();
  }
  expect(dialog).toHaveBeenCalledTimes(2);
  expect(global.fetch).not.toHaveBeenCalled();
});

test.each(["ios", "android"] as const)(
  "catalog on %s accepts a cached result without sending audio",
  async (os) => {
    jest.replaceProperty(Platform, "OS", os);
    jest.spyOn(Alert, "alert").mockImplementation((_title, _message, buttons) => buttons?.[1].onPress?.());
    const lyricWords = [{ word: "hello", start: 0.1, end: 0.4, lineStart: true, timingEstimated: true }];
    const contentSource = {
      name: "LiveMuz",
      url: "https://livemuz.com/song/test/",
      credit: "Test"
    };
    jest
      .mocked(global.fetch)
      .mockResolvedValueOnce(
        response(200, { ...score, contentSource, lyricWords }) as Response
      );
    const identity = {
      artist: "Artist",
      title: "Track",
      album: "Album",
      duration: 180,
      cover: "private"
    };
    const result = await recognizeCatalogSong(
      identity,
      jest.fn(),
      new AbortController().signal
    );
    expect(result?.lyricWords).toEqual(lyricWords);
    expect(result?.contentSource).toEqual(contentSource);
    expect(result?.tablature?.notes).toHaveLength(1);
    expect(global.fetch).toHaveBeenCalledTimes(1);
    expect(global.fetch).toHaveBeenCalledWith(
      expect.stringMatching(/\/v1\/catalog$/),
      expect.objectContaining({
        body: JSON.stringify({
          artist: "Artist",
          title: "Track",
          album: "Album",
          duration: 180
        })
      })
    );
    expect(local).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  }
);

test("catalog job uses normal cloud progress and acknowledgement", async () => {
  jest
    .mocked(global.fetch)
    .mockResolvedValueOnce(
      response(202, { job, hash: "b".repeat(64) }) as Response
    );
  request.mockReset().mockResolvedValue(response(200, score));
  jest.spyOn(Alert, "alert").mockImplementation((_title, _message, buttons) => buttons?.[1].onPress?.());
  const phase = jest.fn();
  const task = recognizeCatalogSong(
    { artist: "Artist", title: "Track" },
    phase,
    new AbortController().signal
  );
  await jest.advanceTimersByTimeAsync(2200);
  expect((await task)?.segments[0].chord).toBe("Am");
  expect(phase.mock.calls.flat()).toEqual(["searching", "cloud"]);
  expect(global.fetch).toHaveBeenCalledWith(
    expect.any(String),
    expect.objectContaining({ method: "DELETE" })
  );
  expect(local).not.toHaveBeenCalled();
});

test.each([1, 2, 3])("a chunk short by %i bytes is rejected before PUT", async missing => {
  jest.replaceProperty(Platform, "OS", "ios");
  send.mockResolvedValueOnce(response(413));
  jest.mocked(FileSystem.readFileChunk).mockResolvedValueOnce(
    Buffer.alloc(12345 - missing).toString("base64")
  );
  const phase = jest.fn();
  await modalAnalysis(uri, new AbortController().signal, phase, () => true);
  expect(send).not.toHaveBeenCalled();
  expect(phase).not.toHaveBeenCalledWith("verifying");
  expect(request).toHaveBeenLastCalledWith(
    expect.stringMatching(/\/part$/),
    expect.objectContaining({ method: "DELETE", headers: { "X-Upload": "e".repeat(64) } })
  );
});

test("Android sends binary parts using the platform transport", async () => {
  jest.replaceProperty(Platform, "OS", "android");
  NativeModules.ModalUpload = {
    send: jest.fn().mockResolvedValue(204),
    cancel: jest.fn()
  };
  request.mockResolvedValueOnce(response(200, score));
  const task = analyze(uri);
  await jest.advanceTimersByTimeAsync(2200);
  await task;
  expect(NativeModules.ModalUpload.send).toHaveBeenCalledWith(
    expect.any(String),
    "e".repeat(64),
    0,
    expect.any(String)
  );
  expect(send).not.toHaveBeenCalled();
});

function analyze(source: string, phase = jest.fn()) {
  return recognizeLocalSong(phase, {
    song: { uri: source, token: "1", title: "Track", artist: "" },
    signal: new AbortController().signal
  });
}
test.each(["ios", "android"] as const)(
  "receives a mobile score and reuses it on %s",
  async (platform) => {
    jest.replaceProperty(Platform, "OS", platform);
    const progress = jest.spyOn(DeviceEventEmitter, "emit");
    request
      .mockResolvedValueOnce({ ...response(202), headers: { get: () => "70" } })
      .mockResolvedValueOnce(response(200, score));
    const source = platform === "ios" ? uri : "content://audio/23";
    const phase = jest.fn();
    const task = analyze(source, phase);
    await jest.advanceTimersByTimeAsync(4500);
    expect((await task).tablature?.notes[0].fret).toBe(2);
    expect(phase).toHaveBeenCalledWith("cloud");
    expect((await analyze(source)).duration).toBe(4);
    expect(send).toHaveBeenCalledTimes(1);
    expect(
      progress.mock.calls
        .filter(([name]) => name === "FreeTuneCloudProgress")
        .map(([, value]) => value)
    ).toEqual([70, 100]);
    expect(local).not.toHaveBeenCalled();
  }
);
test.each([429, 503])(
  "quota or busy (%i) waits for consent before local analysis",
  async (status) => {
    request.mockReset().mockResolvedValue(response(status));
    const dialog = jest.spyOn(Alert, "alert").mockImplementation(() => {});
    const task = analyze(uri);
    await jest.advanceTimersByTimeAsync(50);
    expect(local).not.toHaveBeenCalled();
    dialog.mock.calls[0][2]![1].onPress!();
    await task;
    expect(usePreferences.getState().modalAnalysis).toBe("cloud");
    expect(local).toHaveBeenCalledWith(uri);
    expect(send).not.toHaveBeenCalled();
  }
);
test("choosing device only overrides prior permission", async () => {
  jest.replaceProperty(Platform, "OS", "ios");
  await recognizeLocalSong(jest.fn());
  expect(request).not.toHaveBeenCalled();
  expect(local).toHaveBeenCalledWith(uri);
});
test("Premium sends an upload identity for server lyrics, not a second audio file", async () => {
  request.mockResolvedValueOnce(response(200, score));
  const task = recognizeLocalSong(jest.fn(), {
    song: { uri, token: "1", title: "Группа — Трек", artist: "" },
    signal: new AbortController().signal
  });
  await jest.advanceTimersByTimeAsync(2200);
  await task;
  const post = (global.fetch as jest.Mock).mock.calls.map(([, options]) => options).find(o => o?.method === "POST" && o.headers?.["X-Upload"]);
  expect(post.headers["X-Lyrics"]).toBe("1");
  expect(JSON.parse(decodeURIComponent(post.headers["X-Track"]))).toEqual({artist:"Группа", title:"Трек"});
});

test("a malformed remote score is discarded", async () => {
  request.mockResolvedValueOnce(response(200, { ...score, stemScore: {} }));
  const dialog = jest.spyOn(Alert, "alert").mockImplementation(() => {});
  const task = expect(analyze(uri)).rejects.toThrow("Cancelled");
  await jest.advanceTimersByTimeAsync(2200);
  dialog.mock.calls[0][2]![0].onPress!();
  await task;
  expect(local).not.toHaveBeenCalled();
});
test.each(["button", "signal", "permission"])(
  "cancel via %s during checkpoint removal prevents publishing the result",
  async (method) => {
    let finish!: () => void;
    const cleanup = new Promise<void>((resolve) => {
      finish = resolve;
    });
    jest.mocked(FileSystem.unlink).mockClear().mockReturnValueOnce(cleanup);
    request.mockResolvedValueOnce(response(200, score));
    const controller = new AbortController();
    const task = recognizeLocalSong(jest.fn(), {
      song: { uri, token: "1", title: "Track", artist: "" },
      signal: controller.signal
    });
    await jest.advanceTimersByTimeAsync(4500);
    expect(FileSystem.unlink).toHaveBeenCalledWith(
      "/cache/freetune-analysis-v1.json"
    );
    await expect(analyze(uri)).rejects.toThrow("Busy");
    if (method === "button") await cancelLocalSong();
    else if (method === "signal") controller.abort();
    else {
      clearCloudResults();
      usePreferences.setState({ modalAnalysis: "device", lyricsCloudConsent: 0 });
    }
    finish();
    await expect(task).rejects.toThrow("Cancelled");
    expect(request).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ method: "DELETE", headers: { "X-Job": job } })
    );
    await expect(analyze(uri)).resolves.toMatchObject({ duration: 4 });
    if (method === "permission") expect(local).toHaveBeenCalledTimes(1);
  }
);

test("cancel a pending job without starting fallback", async () => {
  request.mockResolvedValue(response(204));
  const task = expect(analyze(uri)).rejects.toThrow("Cancelled");
  await jest.advanceTimersByTimeAsync(100);
  await cancelLocalSong();
  await task;
  expect(request).toHaveBeenCalledWith(
    expect.any(String),
    expect.objectContaining({ method: "DELETE", headers: { "X-Job": job } })
  );
  expect(local).not.toHaveBeenCalled();
});
test.each([204, 410])(
  "unconfirmed POST cleans up the upload before the reserved job (DELETE %i)",
  async (status) => {
    const upload = "e".repeat(64);
    request
      .mockReset()
      .mockResolvedValueOnce(
        response(200, {
          maxBytes: 10000000,
          upload,
          partBytes: 65536,
          job
        })
      )
      .mockImplementation(async (url, options) => {
        if (options.method === "DELETE" && url.endsWith("/part"))
          return response(status);
        return response(404);
      });
    const original = global.fetch;
    global.fetch = jest.fn((url, options) => {
      if (options?.method === "POST") return Promise.resolve(response(503));
      return original(url, options);
    }) as typeof fetch;
    const task = modalAnalysis(
      uri,
      new AbortController().signal,
      jest.fn(),
      () => true
    );
    await jest.advanceTimersByTimeAsync(7000);
    await expect(task).resolves.toBeUndefined();
    expect(send).toHaveBeenCalledTimes(1);
    const deletes = request.mock.calls.filter(
      ([, options]) => options.method === "DELETE"
    );
    expect(
      deletes.map(([url, options]) => [url.endsWith("/part"), options.headers])
    ).toEqual([
      [true, { "X-Upload": upload }],
      ...(status === 410 ? [[false, { "X-Job": job }]] : [])
    ]);
  }
);

test("a rejected part cancels in-flight parts without reporting late progress", async () => {
  jest.replaceProperty(Platform, "OS", "android");
  (FileSystem.stat as jest.Mock).mockResolvedValue({ size: 6 * 65536 });
  const progress = jest.spyOn(DeviceEventEmitter, "emit");
  let finish!: (status: number) => void;
  const pending = new Promise<number>((resolve) => {
    finish = resolve;
  });
  const put = jest.fn().mockResolvedValueOnce(413).mockReturnValue(pending);
  const cancel = jest.fn();
  NativeModules.ModalUpload = { send: put, cancel };
  const task = modalAnalysis(
    uri,
    new AbortController().signal,
    jest.fn(),
    () => true
  );
  await jest.advanceTimersByTimeAsync(50);
  await expect(task).resolves.toBeUndefined();
  expect(cancel.mock.calls.map(([id]) => id)).toEqual(
    put.mock.calls.slice(1).map(([id]) => id)
  );
  finish(204);
  await jest.advanceTimersByTimeAsync(50);
  expect(put).toHaveBeenCalledTimes(5);
  expect(progress).not.toHaveBeenCalledWith(
    "FreeTuneUploadProgress",
    expect.any(Number)
  );
  expect(request.mock.calls.at(-1)?.[1]).toMatchObject({
    method: "DELETE",
    headers: { "X-Upload": "e".repeat(64) }
  });
});

test.each([204, 410])("cancel during POST when upload deletion returns %i", async status => {
  const upload = "e".repeat(64);
  const controller = new AbortController();
  request.mockReset()
    .mockResolvedValueOnce(response(200, {
      maxBytes: 10000000, upload, partBytes: 65536, job
    }))
    .mockResolvedValueOnce(response(status))
    .mockResolvedValue(response(204));
  const original = global.fetch;
  global.fetch = jest.fn((url, options) => {
    if (options?.method === "POST") {
      controller.abort();
      return Promise.reject(new Error("Aborted"));
    }
    return original(url, options);
  }) as typeof fetch;
  await modalAnalysis(uri, controller.signal, jest.fn(), () => true);
  expect(request.mock.calls.slice(1).map(([url, options]) => [
    url.endsWith("/part"), options.method, options.headers
  ])).toEqual([
    [true, "DELETE", { "X-Upload": upload }],
    ...(status === 410 ? [[false, "DELETE", { "X-Job": job }]] : [])
  ]);
});

test.each(["POST", "checkpoint", "poll"])(
  "cancellation during %s prevents late progress and checkpoint writes",
  async (stage) => {
    const controller = new AbortController();
    const phase = jest.fn();
    const progress = jest.spyOn(DeviceEventEmitter, "emit");
    const writes = jest.mocked(FileSystem.writeFile).mockClear();
    let finish!: () => void;
    const delay = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const blocked = jest.fn(() => delay);
    if (stage === "POST") {
      const original = global.fetch;
      global.fetch = jest.fn(async (url, options) => {
        if (options?.method === "POST") await blocked();
        return original(url, options);
      }) as typeof fetch;
    } else if (stage === "checkpoint") {
      writes.mockImplementationOnce(blocked);
    } else {
      request.mockImplementationOnce(async () => {
        await blocked();
        return { ...response(202), headers: { get: () => "70" } };
      });
    }
    const task = modalAnalysis(uri, controller.signal, phase, () => true);
    await jest.advanceTimersByTimeAsync(2500);
    expect(blocked).toHaveBeenCalledTimes(1);
    controller.abort();
    phase.mockClear();
    writes.mockClear();
    finish();
    await jest.advanceTimersByTimeAsync(2500);
    await expect(task).resolves.toBeUndefined();
    expect(request).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ method: "DELETE", headers: { "X-Job": job } })
    );
    expect(writes).not.toHaveBeenCalled();
    expect(phase).not.toHaveBeenCalled();
    expect(progress).not.toHaveBeenCalledWith("FreeTuneCloudProgress", 70);
  }
);

test.each(["hash", "poll"])(
  "withdrawing cloud permission during %s invalidates the running analysis",
  async (stage) => {
    let resume!: () => void;
    const delay = new Promise<void>((resolve) => {
      resume = resolve;
    });
    const blocked = jest.fn(() => delay);
    if (stage === "hash") {
      jest.mocked(FileSystem.hash).mockImplementationOnce(async () => {
        await blocked();
        return "b".repeat(64);
      });
    } else {
      request.mockImplementationOnce(async () => {
        await blocked();
        return response(200, score);
      });
    }
    const task = analyze(uri).then(
      () => "published",
      (error: Error) => error.message
    );
    await jest.advanceTimersByTimeAsync(2500);
    expect(blocked).toHaveBeenCalledTimes(1);
    clearCloudResults();
    usePreferences.setState({ modalAnalysis: "device", lyricsCloudConsent: 0 });
    resume();
    await jest.advanceTimersByTimeAsync(2500);
    if (stage === "hash") expect(request).not.toHaveBeenCalled();
    expect(await task).toBe("Cancelled");
    expect(local).not.toHaveBeenCalled();
    usePreferences.setState({ modalAnalysis: "cloud" });
    request
      .mockReset()
      .mockResolvedValueOnce(
        response(200, {
          maxBytes: 10000000,
          upload: "e".repeat(64),
          partBytes: 65536
        })
      )
      .mockResolvedValueOnce(response(200, score))
      .mockResolvedValue(response(204));
    const next = analyze(uri);
    await jest.advanceTimersByTimeAsync(2500);
    expect((await next).duration).toBe(4);
    expect(send).toHaveBeenCalledTimes(stage === "hash" ? 1 : 2);
  }
);

test("no network on a local-only installation", async () => {
  usePreferences.setState({ modalAnalysis: "device" });
  await modalAnalysis(uri, new AbortController().signal, jest.fn(), () => true);
  expect(request).not.toHaveBeenCalled();
});

test("confirm an ambiguous native PUT and retry only a lost result", async () => {
  jest.replaceProperty(Platform, "OS", "android");
  NativeModules.ModalUpload = {
    send: jest.fn().mockResolvedValue(NaN),
    cancel: jest.fn()
  };
  request
    .mockResolvedValueOnce(response(204))
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce(response(200, score));
  const task = analyze(uri);
  await jest.advanceTimersByTimeAsync(4500);
  expect((await task).duration).toBe(4);
  expect(NativeModules.ModalUpload.send).toHaveBeenCalledTimes(1);
  expect(
    request.mock.calls.filter(([, opt]) => opt.headers["X-Wait"] === "20")
  ).toHaveLength(2);
  expect(request.mock.calls.at(-1)?.[1].method).toBe("DELETE");
});

test.each([
  ["PartFailed", 204, 1],
  ["PartFailed", 404, 2],
  ["PartFailed", 410, 1],
  ["no status", 204, 1],
  ["no status", 404, 2]
] as const)("Android PUT %s checks the part before retrying (GET %i)", async (failure, ack, puts) => {
  jest.replaceProperty(Platform, "OS", "android");
  const put = jest.fn().mockResolvedValue(204);
  if (failure === "PartFailed")
    put.mockRejectedValueOnce(Object.assign(new Error("Upload interrupted"), { code: failure }));
  else put.mockResolvedValueOnce(-1);
  NativeModules.ModalUpload = { send: put, cancel: jest.fn() };
  request.mockImplementation(async (url: string, options: RequestInit) =>
    options.method === "DELETE" ? response(204)
      : url.endsWith("/part") ? response(ack) : response(200, score)
  );
  const progress = jest.spyOn(DeviceEventEmitter, "emit");
  const task = modalAnalysis(uri, new AbortController().signal, jest.fn(), () => true);
  await jest.advanceTimersByTimeAsync(2500);
  const result = await task;
  expect(put).toHaveBeenCalledTimes(puts);
  expect(request).toHaveBeenNthCalledWith(
    2,
    expect.stringMatching(/\/part$/),
    expect.objectContaining({
      headers: expect.objectContaining({ "X-Upload": "e".repeat(64), "X-Index": "0" })
    })
  );
  expect(request.mock.calls[1][1].method).toBeUndefined();
  expect(result).toEqual(ack === 410 ? undefined : score);
  expect(progress.mock.calls.filter(([name]) => name === "FreeTuneUploadProgress"))
    .toEqual(ack === 410 ? [] : [["FreeTuneUploadProgress", 100]]);
});

test.each(["success", "cancel"])("lost final Android PUT response: %s during confirmation", async outcome => {
  jest.replaceProperty(Platform, "OS", "android");
  const controller = new AbortController();
  const put = jest.fn().mockResolvedValueOnce(503).mockRejectedValueOnce(
    Object.assign(new Error("Upload interrupted"), { code: "PartFailed" })
  );
  NativeModules.ModalUpload = { send: put, cancel: jest.fn() };
  request.mockImplementationOnce(async () => {
    if (outcome === "cancel") controller.abort();
    return response(204);
  }).mockResolvedValueOnce(response(200, score));
  const progress = jest.spyOn(DeviceEventEmitter, "emit");
  const task = modalAnalysis(uri, controller.signal, jest.fn(), () => true);
  await jest.advanceTimersByTimeAsync(2500);
  const result = await task;
  expect(put).toHaveBeenCalledTimes(2);
  expect(request.mock.calls[1][1].headers["X-Index"]).toBe("0");
  if (outcome === "cancel") {
    expect(result).toBeUndefined();
    expect(progress).not.toHaveBeenCalledWith("FreeTuneUploadProgress", expect.any(Number));
    expect(request).toHaveBeenLastCalledWith(
      expect.stringMatching(/\/part$/),
      expect.objectContaining({ method: "DELETE" })
    );
  } else {
    expect(result).toEqual(score);
    expect(progress).toHaveBeenCalledWith("FreeTuneUploadProgress", 100);
  }
});

test("progress counts only acknowledged parts, including after a retry", async () => {
  (FileSystem.stat as jest.Mock).mockResolvedValue({ size: 131072 });
  const progress = jest.spyOn(DeviceEventEmitter, "emit");
  send.mockResolvedValueOnce(response(503));
  request.mockResolvedValueOnce(response(200, score));
  const phase = jest.fn();
  const task = analyze(uri, phase);
  await jest.advanceTimersByTimeAsync(2200);
  await task;
  expect(send).toHaveBeenCalledTimes(3);
  expect(
    progress.mock.calls
      .filter(([name]) => name === "FreeTuneUploadProgress")
      .map(([, value]) => value)
  ).toEqual([50, 100]);
  expect(phase.mock.calls.map(([value]) => value)).toEqual([
    "uploading",
    "verifying",
    "cloud"
  ]);
});

test.each(["ios", "android"] as const)(
  "resumes the same job after reload without selecting or uploading on %s",
  async (platform) => {
    jest.replaceProperty(Platform, "OS", platform);
    const saved = {
      job,
      hash: "b".repeat(64),
      title: "Track",
      artist: "Band",
      percent: 70,
      expires: Date.now() + 600000
    };
    (FileSystem.readFile as jest.Mock).mockResolvedValue(JSON.stringify(saved));
    const progress = jest.spyOn(DeviceEventEmitter, "emit");
    const pending = await pendingAnalysis();
    expect(pending).toEqual(saved);
    const contentSource = {
      name: "UA-Zvuk",
      url: "https://ua-zvuk.net/123-artist-track/",
      credit: "Artist — Track"
    };
    request
      .mockReset()
      .mockResolvedValueOnce(response(200, { ...score, contentSource }))
      .mockResolvedValue(response(204));
    const task = recognizeLocalSong(jest.fn(), undefined, true, pending);
    await jest.advanceTimersByTimeAsync(2100);
    const result = await task;
    expect(result.tablature?.notes[0].fret).toBe(2);
    expect(result.contentSource).toEqual(contentSource);
    expect(localChordDraft(result, "Untitled").contentSource).toEqual(contentSource);
    expect(progress).toHaveBeenCalledWith("FreeTuneCloudProgress", 70);
    expect(send).not.toHaveBeenCalled();
    expect(local).not.toHaveBeenCalled();
    expect(NativeModules.LocalMusicPicker.pickSong).not.toHaveBeenCalled();
    expect(request).toHaveBeenCalledTimes(2);
    expect(request.mock.calls[0][1].headers["X-Job"]).toBe(job);
    expect(request.mock.calls[1][1].method).toBe("DELETE");
    expect(FileSystem.unlink).toHaveBeenCalledWith(
      "/cache/freetune-analysis-v1.json"
    );
  }
);
test.each([[1, 0], [1999, 0], [2000, 0], [2001, 0], [2001, 2100]])(
  "a ready job can be restored with %i ms left and %i ms disk latency",
  async (remaining, latency) => {
    const expires = Date.now() + remaining;
    jest.mocked(FileSystem.readFile).mockResolvedValueOnce(
      JSON.stringify({ job, hash: job, title: "Track", artist: "", percent: 70, expires })
    );
    const saved = await pendingAnalysis();
    expect(saved).toBeDefined();
    const writes = jest.mocked(FileSystem.writeFile).mockClear();
    if (latency) writes.mockImplementationOnce(
      () => new Promise<void>(resolve => setTimeout(resolve, latency))
    );
    const polls: number[] = [];
    request.mockReset().mockImplementation(async (_url, options) => {
      if (options.method === "DELETE") return response(204);
      polls.push(Date.now());
      return Date.now() < expires ? response(200, score) : response(404);
    });
    try {
      const task = recognizeLocalSong(jest.fn(), undefined, true, saved);
      await Promise.all([
        expect(task).resolves.toMatchObject({ duration: 4 }),
        jest.advanceTimersByTimeAsync(2100 + latency)
      ]);
      expect(writes).not.toHaveBeenCalled();
    } finally {
      writes.mockReset();
    }
    expect(polls).toHaveLength(1);
    expect(polls[0]).toBeLessThan(expires);
    expect(request.mock.calls.map(([, options]) => options.method ?? "GET"))
      .toEqual(["GET", "DELETE"]);
    expect(send).not.toHaveBeenCalled();
  }
);

test.each([999, 1000])("restore rechecks expiry after %i ms in background", async elapsed => {
  const previous = AppState.currentState;
  let wake!: (state: "active") => void;
  const remove = jest.fn();
  jest.spyOn(AppState, "addEventListener").mockImplementation((_, listener) => {
    wake = listener;
    return { remove };
  });
  const resume = {
    job, hash: job, title: "Track", artist: "", percent: 20, expires: Date.now() + 1000
  };
  request.mockReset().mockImplementation(async (_url, options) =>
    options.method === "DELETE" ? response(204) : response(200, score)
  );
  try {
    AppState.currentState = "background";
    const task = modalAnalysis("", new AbortController().signal, jest.fn(), () => true, {
      ...resume, resume, deferAck: ack => { void ack(); }
    });
    await jest.advanceTimersByTimeAsync(elapsed);
    expect(request).not.toHaveBeenCalled();
    AppState.currentState = "active";
    wake("active");
    await jest.advanceTimersByTimeAsync(0);
    expect(await task).toEqual(elapsed < 1000 ? score : undefined);
    expect(request.mock.calls.map(([, options]) => options.method ?? "GET"))
      .toEqual(elapsed < 1000 ? ["GET", "DELETE"] : ["DELETE"]);
    expect(remove).toHaveBeenCalledTimes(1);
  } finally {
    AppState.currentState = previous;
  }
});

test("restored progress advances without changing the caller's checkpoint", async () => {
  const saved = Object.freeze({
    job, hash: job, title: "Track", artist: "", percent: 40, expires: Date.now() + 60000
  });
  const writes = jest.mocked(FileSystem.writeFile).mockClear();
  const progress = jest.spyOn(DeviceEventEmitter, "emit");
  request.mockReset()
    .mockResolvedValueOnce({ ...response(202), headers: { get: () => "75" } })
    .mockResolvedValueOnce(response(200, score))
    .mockResolvedValue(response(204));
  const task = recognizeLocalSong(jest.fn(), undefined, true, saved);
  await jest.advanceTimersByTimeAsync(4500);
  expect((await task).duration).toBe(4);
  expect(progress.mock.calls.filter(([event]) => event === "FreeTuneCloudProgress")
    .map(([, value]) => value)).toEqual([40, 75, 100]);
  expect(writes).toHaveBeenCalledTimes(1);
  expect(writes).toHaveBeenLastCalledWith(
    "/cache/freetune-analysis-v1.json", JSON.stringify({ ...saved, percent: 75 })
  );
});

test("a lock during submission recovers the pre-issued job without a second upload", async () => {
  const previous = AppState.currentState;
  let wake!: (state: "active") => void;
  jest.spyOn(AppState, "addEventListener").mockImplementation((_, listener) => {
    wake = listener;
    return { remove: jest.fn() };
  });
  request.mockReset()
    .mockResolvedValueOnce(response(200, {
      maxBytes: 10000000, upload: "e".repeat(64), partBytes: 65536, job
    }))
    .mockResolvedValueOnce(response(200, score))
    .mockResolvedValue(response(204));
  const original = global.fetch;
  let saved;
  global.fetch = jest.fn((url, options) => {
    if (options?.method === "POST") {
      saved = JSON.parse((FileSystem.writeFile as jest.Mock).mock.calls.at(-1)[1]);
      AppState.currentState = "background";
      return Promise.reject(new Error("Network request failed"));
    }
    return original(url, options);
  }) as typeof fetch;
  try {
    const task = analyze(uri);
    await jest.advanceTimersByTimeAsync(60000);
    expect(saved).toMatchObject({ job, title: "Track" });
    expect(request).toHaveBeenCalledTimes(1);
    AppState.currentState = "active";
    wake("active");
    await jest.advanceTimersByTimeAsync(2200);
    expect((await task).duration).toBe(4);
    expect(send).toHaveBeenCalledTimes(1);
    expect(request.mock.calls[1][1].headers["X-Job"]).toBe(job);
    expect(
      request.mock.calls
        .slice(2)
        .map(([, options]) => [options.method, options.headers])
    ).toEqual([["DELETE", { "X-Job": job }]]);
  } finally {
    global.fetch = original;
    AppState.currentState = previous;
  }
});

test("a locked phone stops polling without deleting the accepted job", async () => {
  const previous = AppState.currentState;
  let wake!: (state: "active") => void;
  jest.spyOn(AppState, "addEventListener").mockImplementation((_, listener) => {
    wake = listener;
    return { remove: jest.fn() };
  });
  try {
    request.mockResolvedValueOnce(response(200, score));
    const task = analyze(uri);
    await jest.advanceTimersByTimeAsync(100);
    AppState.currentState = "background";
    await jest.advanceTimersByTimeAsync(300000);
    expect(request).toHaveBeenCalledTimes(1);
    expect(
      JSON.parse((FileSystem.writeFile as jest.Mock).mock.calls.at(-1)[1])
    ).toMatchObject({ job, title: "Track" });
    AppState.currentState = "active";
    wake("active");
    await jest.advanceTimersByTimeAsync(10);
    expect((await task).duration).toBe(4);
    expect(send).toHaveBeenCalledTimes(1);
  } finally {
    AppState.currentState = previous;
  }
});
test.each(["expired", "valid"] as const)(
  "a late read of the %s checkpoint cannot replace or erase a new job",
  async (state) => {
    let finish!: (value: string) => void;
    jest.mocked(FileSystem.readFile).mockReturnValueOnce(
      new Promise<string>((resolve) => {
        finish = resolve;
      })
    );
    const restore = pendingAnalysis();
    await jest.advanceTimersByTimeAsync(0);
    jest.mocked(FileSystem.unlink).mockClear();
    jest.mocked(FileSystem.writeFile).mockClear();
    request.mockResolvedValueOnce(response(200, score));
    const task = analyze(uri);
    await jest.advanceTimersByTimeAsync(100);
    const saved = jest.mocked(FileSystem.writeFile).mock.calls.at(-1)?.[1];
    finish(
      JSON.stringify({
        job: "2".repeat(64),
        hash: job,
        title: "Previous",
        artist: "",
        percent: 10,
        expires: Date.now() + (state === "valid" ? 60000 : -1)
      })
    );
    const stale = await restore;
    const removals = jest.mocked(FileSystem.unlink).mock.calls.length;
    await jest.advanceTimersByTimeAsync(2200);
    await task;
    expect(saved).toContain(job);
    expect(stale).toBeUndefined();
    expect(removals).toBe(0);
  }
);

test("delayed cache clearing cannot erase the next checkpoint", async () => {
  await jest.advanceTimersByTimeAsync(0);
  let finish!: () => void;
  let disk: string | undefined;
  jest.mocked(FileSystem.unlink).mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        finish = () => {
          disk = undefined;
          resolve();
        };
      })
  );
  jest.mocked(FileSystem.writeFile).mockImplementationOnce(async (_, data) => {
    disk = data;
  });
  clearCloudResults();
  request.mockResolvedValueOnce(response(200, score));
  const task = analyze(uri);
  await jest.advanceTimersByTimeAsync(100);
  finish();
  await jest.advanceTimersByTimeAsync(100);
  const saved = disk;
  await jest.advanceTimersByTimeAsync(2200);
  await task;
  expect(saved).toContain(job);
});

test("a failed checkpoint write does not block progress or cleanup", async () => {
  await jest.advanceTimersByTimeAsync(0);
  jest.mocked(FileSystem.unlink).mockClear();
  jest
    .mocked(FileSystem.writeFile)
    .mockClear()
    .mockRejectedValueOnce(new Error("Full"));
  request
    .mockResolvedValueOnce({ ...response(202), headers: { get: () => "70" } })
    .mockResolvedValueOnce(response(200, score));
  const task = analyze(uri);
  await jest.advanceTimersByTimeAsync(4500);
  await expect(task).resolves.toMatchObject({ duration: 4 });
  expect(FileSystem.writeFile).toHaveBeenLastCalledWith(
    "/cache/freetune-analysis-v1.json",
    expect.stringContaining('"percent":70')
  );
  expect(FileSystem.unlink).toHaveBeenCalledTimes(1);
});

test("only deletes damaged checkpoints after a successful read", async () => {
  await jest.advanceTimersByTimeAsync(0);
  jest.mocked(FileSystem.unlink).mockClear();
  jest
    .mocked(FileSystem.readFile)
    .mockRejectedValueOnce(new Error("Unavailable"))
    .mockResolvedValueOnce('{"job":');
  expect(await pendingAnalysis()).toBeUndefined();
  expect(FileSystem.unlink).not.toHaveBeenCalled();
  expect(await pendingAnalysis()).toBeUndefined();
  expect(FileSystem.unlink).toHaveBeenCalledTimes(1);
});

test("expired checkpoints cannot restart analysis", async () => {
  (FileSystem.readFile as jest.Mock).mockResolvedValue(
    JSON.stringify({
      job,
      hash: job,
      title: "Track",
      artist: "",
      percent: 70,
      expires: Date.now() - 1
    })
  );
  expect(await pendingAnalysis()).toBeUndefined();
  expect(request).not.toHaveBeenCalled();
});

test("cancel while suspended releases the job without waiting for unlock", async () => {
  const previous = AppState.currentState;
  try {
    const task = analyze(uri);
    const cancelled = expect(task).rejects.toThrow("Cancelled");
    await jest.advanceTimersByTimeAsync(100);
    AppState.currentState = "background";
    await jest.advanceTimersByTimeAsync(3000);
    await cancelLocalSong();
    await cancelled;
    expect(request.mock.calls.at(-1)[1]).toMatchObject({
      method: "DELETE",
      headers: { "X-Job": job }
    });
    expect(local).not.toHaveBeenCalled();
  } finally {
    AppState.currentState = previous;
  }
});
