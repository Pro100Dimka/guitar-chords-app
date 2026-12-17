import { FileSystem } from "react-native-file-access";
import { Alert, NativeModules, Platform } from "react-native";
import {
  clearCloudResults,
  modalAnalysis
} from "../src/components/modal-analysis";
import {
  recognizeLocalSong,
  cancelLocalSong
} from "../src/components/local-song-chords";
import { usePreferences } from "../src/components/preferences";

jest.mock("react-native-file-access", () => ({
  FileSystem: { stat: jest.fn(), hash: jest.fn() }
}));

const originalFetch = global.fetch;
const originalXHR = global.XMLHttpRequest;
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
  send.mockReset();
  request
    .mockReset()
    .mockResolvedValueOnce(response(200, { maxBytes: 10000000 }));
  global.fetch = request;
  global.XMLHttpRequest = class {
    upload = {};
    open() {}
    setRequestHeader() {}
    status = 202;
    responseText = JSON.stringify({ job });
    onload = jest.fn();
    onloadend = jest.fn();
    send(body: FormData) {
      send(body);
      this.onload();
      this.onloadend();
    }
  } as unknown as typeof XMLHttpRequest;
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
  global.fetch = originalFetch;
  global.XMLHttpRequest = originalXHR;
  jest.restoreAllMocks();
  jest.useRealTimers();
  clearCloudResults();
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
    request
      .mockResolvedValueOnce(response(202))
      .mockResolvedValueOnce(response(200, score));
    const source = platform === "ios" ? uri : "content://audio/23";
    const phase = jest.fn();
    const task = analyze(source, phase);
    await jest.advanceTimersByTimeAsync(4500);
    expect((await task).tablature?.notes[0].fret).toBe(2);
    expect(phase).toHaveBeenCalledWith("cloud");
    expect((await analyze(source)).duration).toBe(4);
    expect(send).toHaveBeenCalledTimes(1);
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
