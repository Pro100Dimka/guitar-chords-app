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
    const contentSource = {
      name: "LiveMuz",
      url: "https://livemuz.com/song/test/",
      credit: "Test"
    };
    jest
      .mocked(global.fetch)
      .mockResolvedValueOnce(
        response(200, { ...score, contentSource }) as Response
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
  return recognizeLocalSong(phase, false, {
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
  await recognizeLocalSong(jest.fn(), false);
  expect(request).not.toHaveBeenCalled();
  expect(local).toHaveBeenCalledWith(uri);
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
    request
      .mockReset()
      .mockResolvedValueOnce(response(200, score))
      .mockResolvedValue(response(204));
    const task = recognizeLocalSong(jest.fn(), false, undefined, true, pending);
    await jest.advanceTimersByTimeAsync(2100);
    expect((await task).tablature?.notes[0].fret).toBe(2);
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
