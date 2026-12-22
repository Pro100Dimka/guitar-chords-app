import { NativeModules } from "react-native";
import { FileSystem } from "react-native-file-access";
import {
  lyricsServiceURL,
  songLyricsLanguageHint,
  transcribeSelectedSong,
  transcribeTimingClip
} from "../src/components/song-lyrics-service";

jest.mock("react-native-file-access", () => ({
  FileSystem: { stat: jest.fn() }
}));
const source = NativeModules.SourceCode;
beforeEach(() => {
  NativeModules.SourceCode = {
    scriptURL: "http://192.168.0.234:8081/index.bundle"
  };
  (FileSystem.stat as jest.Mock).mockResolvedValue({ size: 1234 });
});
afterEach(() => {
  NativeModules.SourceCode = source;
  jest.restoreAllMocks();
});

test("uploads only the selected audio with no provider key, title or artist", async () => {
  const request = jest.spyOn(globalThis, "fetch").mockResolvedValue({
    ok: true,
    json: async () => ({ words: [{ word: "Test", start: 1, end: 2 }] })
  } as Response);
  const words = await transcribeSelectedSong(
    "file:///cache/song.m4a",
    4,
    new AbortController().signal
  );
  expect(words[0].word).toBe("Test");
  expect(request).toHaveBeenCalledWith(
    "https://freetune-lyrics.pro100dimka-and.workers.dev/transcribe",
    expect.objectContaining({ credentials: "omit", method: "POST" })
  );
  expect(request.mock.calls[0][1]).not.toHaveProperty("headers");
});
test("does not upload oversized files", async () => {
  (FileSystem.stat as jest.Mock).mockResolvedValue({ size: 25_000_001 });
  const request = jest.spyOn(globalThis, "fetch");
  await expect(
    transcribeSelectedSong(
      "file:///cache/song.m4a",
      4,
      new AbortController().signal
    )
  ).rejects.toThrow("LyricsFileTooLarge");
  expect(request).not.toHaveBeenCalled();
});

test("uses reliable clip words on the song timeline and clips at the end", async () => {
  const payload = {
    words: [
      { word: "слово", start: 1, end: 2 },
      { word: "лишнее", start: 2, end: 2.5 }
    ],
    segments: [{ no_speech_prob: 0.1, avg_logprob: -0.2 }]
  };
  const fetch = jest.spyOn(globalThis, "fetch").mockResolvedValue({
    ok: true,
    json: async () => payload
  } as Response);
  const signal = new AbortController().signal;
  await expect(
    transcribeTimingClip("file:///cache/clip.wav", 12, 13.5, signal)
  ).resolves.toEqual([{ word: "слово", start: 13, end: 13.5 }]);
  payload.segments[0].no_speech_prob = 0.9;
  await expect(
    transcribeTimingClip("file:///cache/clip.wav", 12, 13.5, signal)
  ).resolves.toEqual([]);
  expect(fetch).toHaveBeenCalledTimes(2);
});
test("reports free quota exhaustion without retrying", async () => {
  const request = jest
    .spyOn(globalThis, "fetch")
    .mockResolvedValue({ ok: false, status: 429 } as Response);
  await expect(
    transcribeSelectedSong(
      "file:///cache/song.m4a",
      4,
      new AbortController().signal
    )
  ).rejects.toThrow("LyricsQuota");
  expect(request).toHaveBeenCalledTimes(1);
});
test("production never uses a developer PC as its upload endpoint", () => {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, "__DEV__")!;
  Object.defineProperty(globalThis, "__DEV__", { ...descriptor, value: false });
  try {
    expect(lyricsServiceURL()).toBe(
      "https://freetune-lyrics.pro100dimka-and.workers.dev/transcribe"
    );
  } finally {
    Object.defineProperty(globalThis, "__DEV__", descriptor);
  }
});
test("cancellation aborts the upload", async () => {
  const cancel = new AbortController();
  const request = jest
    .spyOn(globalThis, "fetch")
    .mockImplementation(async (_url, options) => {
      cancel.abort();
      expect(options?.signal?.aborted).toBe(true);
      throw new Error("aborted");
    });
  await expect(
    transcribeSelectedSong("file:///cache/song.m4a", 4, cancel.signal)
  ).rejects.toThrow("aborted");
  expect(request).toHaveBeenCalledTimes(1);
});

test("a timing clip cannot return words after cancellation during decoding", async () => {
  const controller = new AbortController();
  jest.spyOn(globalThis, "fetch").mockResolvedValue({
    ok: true,
    json: async () => {
      controller.abort();
      return {
        words: [{ word: "late", start: 1, end: 2 }],
        segments: [{ no_speech_prob: 0.1, avg_logprob: -0.2 }]
      };
    }
  } as Response);
  await expect(
    transcribeTimingClip("file:///clip.wav", 10, 30, controller.signal)
  ).rejects.toThrow("Cancelled");
});

test("cancellation while waiting for the duration discards uploaded words", async () => {
  const controller = new AbortController();
  let finish!: (seconds: number) => void;
  const duration = new Promise<number>((resolve) => {
    finish = resolve;
  });
  const parsed = new Promise<void>((resolve) => {
    jest.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true,
      json: async () => {
        resolve();
        return { words: [{ word: "late", start: 1, end: 2 }] };
      }
    } as Response);
  });
  const task = transcribeSelectedSong(
    "file:///song.m4a",
    duration,
    controller.signal
  );
  await parsed;
  await Promise.resolve();
  controller.abort();
  finish(4);
  await expect(task).rejects.toThrow("Cancelled");
});

test("cancellation of a clip batch suppresses already completed timing evidence", async () => {
  const controller = new AbortController();
  const evidence = jest.fn();
  const response = {
    ok: true,
    json: async () => ({
      words: [{ word: "clip", start: 1, end: 2 }],
      segments: [{ no_speech_prob: 0.1, avg_logprob: -0.2 }]
    })
  } as Response;
  const upload = jest
    .spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(response)
    .mockResolvedValueOnce(response)
    .mockImplementationOnce(async () => {
      controller.abort();
      throw new Error("aborted");
    });
  const task = transcribeSelectedSong(
    "file:///song.m4a",
    30,
    controller.signal,
    async (start) => `file:///clip-${start}.wav`,
    undefined,
    undefined,
    evidence
  );
  await expect(task).rejects.toThrow("Cancelled");
  expect(upload).toHaveBeenCalledTimes(3);
  expect(evidence).not.toHaveBeenCalled();
});

test("automatically repairs a sparse beginning from original PCM clips using the detected language", async () => {
  const seven = Array.from({ length: 7 }, (_, i) => ({
    word: `word${i}`,
    start: i,
    end: i + 0.5
  }));
  const quality = [{ no_speech_prob: 0.1, avg_logprob: -0.2 }];
  const append = jest.spyOn(FormData.prototype, "append");
  const response = (value: unknown) =>
    ({ ok: true, json: async () => value }) as Response;
  let secondUploadStarted!: () => void;
  const secondUpload = new Promise<void>((resolve) => {
    secondUploadStarted = resolve;
  });
  const upload = jest
    .spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(
      response({
        words: [{ word: "later", start: 40, end: 41 }],
        language: "ru"
      })
    )
    .mockImplementationOnce(async () => {
      await secondUpload;
      return response({ words: seven, segments: quality });
    })
    .mockImplementationOnce(async () => {
      secondUploadStarted();
      return response({
        words: [...seven, { word: "edge", start: 14.9, end: 15.24 }],
        segments: quality
      });
    });
  const clip = jest.fn(
    async (start: number) => `file:///cache/prefix-${start}.wav`
  );
  const onTimingEvidence = jest.fn();
  const words = await transcribeSelectedSong(
    "file:///cache/song.m4a",
    50,
    new AbortController().signal,
    clip,
    undefined,
    undefined,
    onTimingEvidence
  );
  expect(clip.mock.calls.map(([start]) => start)).toEqual([0, 15]);
  expect(onTimingEvidence.mock.calls.map(([start]) => start)).toEqual([0, 15]);
  expect(onTimingEvidence.mock.calls[1][1]).toContainEqual({
    word: "edge",
    start: 29.9,
    end: 30
  });
  expect(words).toHaveLength(16);
  expect(words).toContainEqual({ word: "edge", start: 29.9, end: 30 });
  expect(words[7]).toMatchObject({ start: 15, end: 15.5 });
  expect(append.mock.calls).toEqual(
    expect.arrayContaining([
      [
        "audio",
        expect.objectContaining({ type: "audio/wav", name: "audio.wav" })
      ],
      ["language", "ru"]
    ])
  );
});

test("does not replace an instrumental intro with low-confidence hallucinated words", async () => {
  const seven = Array.from({ length: 7 }, (_, i) => ({
    word: `word${i}`,
    start: i,
    end: i + 0.5
  }));
  const original = [{ word: "later", start: 40, end: 41 }];
  jest
    .spyOn(globalThis, "fetch")
    .mockResolvedValueOnce({
      ok: true,
      json: async () => ({ words: original })
    } as Response)
    .mockResolvedValue({
      ok: true,
      json: async () => ({
        words: seven,
        segments: [{ no_speech_prob: 0.9, avg_logprob: -1 }]
      })
    } as Response);
  expect(
    await transcribeSelectedSong(
      "file:///cache/song.m4a",
      50,
      new AbortController().signal,
      async () => "file:///cache/prefix.wav"
    )
  ).toEqual(original);
});

test("drops an isolated false intro word when a focused retry reports only music", async () => {
  const vocal = { word: "later", start: 39, end: 39.4 };
  jest
    .spyOn(globalThis, "fetch")
    .mockResolvedValueOnce({
      ok: true,
      json: async () => ({ words: [{ word: "stray", start: 21, end: 23 }, vocal] })
    } as Response)
    .mockResolvedValue({
      ok: true,
      json: async () => ({
        words: [{ word: "Музыка", start: 0, end: 1 }],
        segments: [{ no_speech_prob: 0.15, avg_logprob: -0.2 }]
      })
    } as Response);
  await expect(
    transcribeSelectedSong(
      "file:///cache/song.m4a", 50, new AbortController().signal,
      async () => "file:///cache/intro.wav"
    )
  ).resolves.toEqual([vocal]);
});

test("a quota error during a leading retry preserves the usable full pass", async () => {
  const original = [{ word: "later", start: 40, end: 41 }];
  const upload = jest
    .spyOn(globalThis, "fetch")
    .mockResolvedValueOnce({
      ok: true,
      json: async () => ({ words: original })
    } as Response)
    .mockResolvedValue({ ok: false, status: 429 } as Response);
  expect(
    await transcribeSelectedSong(
      "file:///cache/song.m4a",
      80,
      new AbortController().signal,
      async () => "file:///cache/prefix.wav"
    )
  ).toEqual(original);
  expect(upload).toHaveBeenCalledTimes(3);
});

test("fills a missed middle passage without replacing nearby verified words", async () => {
  const original = Array.from({ length: 31 }, (_, index) => ({
    word: `known${index}`,
    start: index,
    end: index + 0.5
  }));
  original.push({ word: "after", start: 48, end: 48.5 });
  const recovered = Array.from({ length: 10 }, (_, index) => ({
    word: `recovered${index}`,
    start: index + 0.1,
    end: index + 0.4
  }));
  const response = (value: unknown) =>
    ({ ok: true, json: async () => value }) as Response;
  jest
    .spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(response({ words: original, language: "ru" }))
    .mockResolvedValueOnce(
      response({
        words: recovered,
        segments: [{ no_speech_prob: 0.1, avg_logprob: -0.2 }]
      })
    );
  const clip = jest.fn(async () => "file:///cache/middle.wav");
  const words = await transcribeSelectedSong(
    "file:///cache/song.m4a",
    55,
    new AbortController().signal,
    clip
  );
  expect(clip).toHaveBeenCalledWith(30);
  expect(words).toEqual(expect.arrayContaining(original));
  expect(words).toContainEqual({ word: "recovered1", start: 31.1, end: 31.4 });
  expect(words).not.toContainEqual(
    expect.objectContaining({ word: "recovered0" })
  );
});

test.each([
  ["Моя Леди", "Нервы", "ru"],
  ["Твій на 100%", "Бумбокс", "uk"],
  ["Моя песня", "Band", undefined],
  ["Її весна", "Нервы", undefined]
])(
  "derives a language hint only from unambiguous track metadata",
  (title, artist, language) => {
    expect(songLyricsLanguageHint(title, artist)).toBe(language);
  }
);

test("passes an inferred Ukrainian hint on the first transcription request", async () => {
  const append = jest.spyOn(FormData.prototype, "append");
  jest.spyOn(globalThis, "fetch").mockResolvedValue({
    ok: true,
    json: async () => ({ words: [{ word: "Привіт", start: 0, end: 1 }] })
  } as Response);
  await transcribeSelectedSong(
    "file:///cache/song.m4a",
    4,
    new AbortController().signal,
    undefined,
    undefined,
    "uk"
  );
  expect(append).toHaveBeenCalledWith("language", "uk");
});
