let mockSettingsFocused = true;
jest.mock("@react-navigation/native", () => ({
  useNavigation: () => ({ isFocused: () => mockSettingsFocused })
}));
jest.mock("../src/locales", () => ({
  t: String,
  langs: ["en", "ru", "pl"],
  languages: require("../src/locales/languages.json"),
  changeLanguage: jest.fn(),
  languageName: String
}));
jest.mock("react-i18next", () => ({
  useTranslation: () => ({ t: String, i18n: { language: "en" } })
}));
jest.mock("react-native-safe-area-context", () => ({
  SafeAreaView: require("react-native").View,
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 })
}));
jest.mock("../src/components/support", () => ({
  useSupport: { setState: jest.fn() }
}));
import React from "react";
import { execFileSync } from "node:child_process";
import Renderer, { act } from "react-test-renderer";
import { Alert } from "react-native";
import Settings from "../src/screens/settings";
import { ValueWheel } from "../src/components/value-wheel";
import { changeLanguage, langs, languages } from "../src/locales";
import { Action, Sheet } from "../src/screens/song/tools";
import { db } from "../src/components/database";
import { getAllItems } from "../src/components/database/crud";
import { FileSystem } from "react-native-file-access";
import ImageResizer from "@bam.tech/react-native-image-resizer";
import {
  saveDocuments,
  pick,
  keepLocalCopy
} from "@react-native-documents/picker";
import {
  exportLibrary,
  readLibraryFile,
  readSongCover,
  readRemoteSongCover,
  parseLibraryBackup,
  parseLibraryBackupAsync,
  restoreLibrary
} from "../src/components/library-files";
import {
  flushPreferences,
  loadPreferences,
  normalizeSongPreferences,
  usePreferences
} from "../src/components/preferences";
import { SQLTransaction } from "react-native-sqlite-2";
import { Tablature } from "../src/components/tablature";
import { defaultTabPractice } from "../src/components/tablature-practice";

jest.mock("../src/components/database", () => ({
  db: { transaction: jest.fn(), readTransaction: jest.fn() }
}));
jest.mock("../src/components/database/crud", () => ({
  getAllItems: jest.fn()
}));

const cover = "data:image/jpeg;base64,/9j/2Q==";
test.each([
  ["MP3UK", "https://artist.mp3uk.net/track/100001.html"],
  ["MiyZvuk", "https://miyzvuk.net/123/"],
  ["MP3UA", "https://mp3ua.net/123-artist-track.html"],
  ["Akkords.pro", "https://akkords.pro/songs/kino/gruppa-krovi/"],
  ["Musicaccord.ru", "https://musicaccord.ru/songs/tnmk-granuli/"],
  ["Chords & Tabs", "https://www.chords-and-tabs.net/song/name/example-song"],
  ["Sonidos", "https://www.sonidos.com.br/example-performer/example-song"],
  ["WeingGuitar", "https://guitar.weingchicken.com/scores/1"],
  ["Akkords.fun", "https://akkords.fun/eng/example-performer/example-song/"],
  [
    "LalaTracker",
    "https://lalatracker.com/chords/example_performer/example-song"
  ]
])("%s attribution survives preference normalization", (name, url) => {
  const contentSource = {
    name,
    url
  };
  expect(normalizeSongPreferences({ contentSource }).contentSource).toEqual(
    contentSource
  );
  expect(
    normalizeSongPreferences({
      contentSource: {
        ...contentSource,
        url: url.replace(
          new URL(url).hostname,
          `${new URL(url).hostname}.example.org`
        )
      }
    }).contentSource
  ).toBeUndefined();
});
const tabPractice = {
  ...defaultTabPractice(),
  metronome: true,
  countInBars: 2 as const,
  trainer: {
    enabled: true,
    startBpm: 60,
    targetBpm: 100,
    stepBpm: 5,
    repeats: 3
  }
};
const tablature: Tablature = {
  version: 2,
  tempo: 92,
  beatsPerBar: 4,
  beatUnit: 4,
  barCount: 1,
  rests: [],
  notes: [
    { string: 0, fret: 0, tick: 0, duration: 24 },
    { string: 5, fret: 7, tick: 24, duration: 24 }
  ]
};

test.each(["resize", "readFile"])(
  "remote cover deadline includes stalled %s processing and cleans late results",
  async (stage) => {
    jest.mocked(FileSystem.fetchManaged).mockReturnValue({
      cancel: jest.fn().mockResolvedValue(undefined),
      result: Promise.resolve({
        ok: true,
        status: 200,
        statusText: "OK",
        headers: {},
        getHeader: () => undefined,
        redirected: false,
        url: "https://example.com/cover.jpg"
      })
    });
    const image = {
      uri: "file:///resized.jpg",
      path: "/resized.jpg",
      name: "resized.jpg",
      size: 100,
      width: 384,
      height: 384
    };
    let finish!: () => void;
    jest.mocked(ImageResizer.createResizedImage).mockImplementation(() =>
      stage === "resize"
        ? new Promise((resolve) => {
            finish = () => resolve(image);
          })
        : Promise.resolve(image)
    );
    jest.mocked(FileSystem.readFile).mockImplementation(() =>
      stage === "readFile"
        ? new Promise((resolve) => {
            finish = () => resolve("/9j/2Q==");
          })
        : Promise.resolve("/9j/2Q==")
    );
    jest.mocked(FileSystem.unlink).mockResolvedValue(undefined);
    let settled = false;
    const result = readRemoteSongCover(
      "https://example.com/cover.jpg",
      new AbortController().signal
    )
      .catch((error) => error)
      .finally(() => {
        settled = true;
      });
    for (let i = 0; i < 15; i++) await Promise.resolve();
    await jest.advanceTimersByTimeAsync(8000);
    try {
      expect(settled).toBe(true);
      expect(jest.getTimerCount()).toBe(0);
    } finally {
      finish();
      await result;
    }
    for (let i = 0; i < 10; i++) await Promise.resolve();
    expect(FileSystem.unlink).toHaveBeenCalledWith(image.uri);
  }
);

test("simultaneous remote covers use independent temporary files", async () => {
  const clock = jest.spyOn(Date, "now").mockReturnValue(123);
  jest.mocked(FileSystem.fetchManaged).mockImplementation(() => ({
    cancel: jest.fn().mockResolvedValue(undefined),
    result: Promise.resolve({
      ok: false,
      status: 404,
      statusText: "Not found",
      headers: {},
      getHeader: () => undefined,
      redirected: false,
      url: ""
    })
  }));
  jest.mocked(FileSystem.unlink).mockResolvedValue(undefined);
  try {
    await Promise.all(
      ["a", "b"].map((name) =>
        readRemoteSongCover(
          `https://example.com/${name}.jpg`,
          new AbortController().signal
        )
      )
    );
    const paths = jest
      .mocked(FileSystem.fetchManaged)
      .mock.calls.map((call) => call[1]!.path);
    expect(new Set(paths).size).toBe(2);
  } finally {
    clock.mockRestore();
  }
});

test.each(["cancel", "timeout"])(
  "remote cover releases a stalled download on %s and removes its late file",
  async (exit) => {
    let finish!: (
      value: Awaited<ReturnType<typeof FileSystem.fetchManaged>["result"]>
    ) => void;
    const cancel = jest.fn().mockResolvedValue(undefined);
    jest.mocked(FileSystem.fetchManaged).mockReturnValue({
      cancel,
      result: new Promise((resolve) => {
        finish = resolve;
      })
    });
    jest.mocked(FileSystem.unlink).mockResolvedValue(undefined);
    const controller = new AbortController();
    let settled = false;
    const result = readRemoteSongCover(
      "https://example.com/cover.jpg",
      controller.signal
    )
      .catch((error) => error)
      .finally(() => {
        settled = true;
      });
    if (exit === "cancel") controller.abort();
    else await jest.advanceTimersByTimeAsync(8000);
    for (let i = 0; i < 15; i++) await Promise.resolve();
    expect(settled).toBe(true);
    expect(cancel).toHaveBeenCalledTimes(1);
    await result;
    const path = jest.mocked(FileSystem.fetchManaged).mock.calls[0][1]!.path!;
    expect(FileSystem.unlink).toHaveBeenCalledWith(path);
    jest.mocked(FileSystem.unlink).mockClear();
    finish({
      ok: true,
      status: 200,
      statusText: "OK",
      headers: {},
      getHeader: () => undefined,
      redirected: false,
      url: "https://example.com/cover.jpg"
    });
    for (let i = 0; i < 10; i++) await Promise.resolve();
    expect(FileSystem.unlink).toHaveBeenCalledWith(path);
    expect(ImageResizer.createResizedImage).not.toHaveBeenCalled();
    expect(jest.getTimerCount()).toBe(0);
  }
);

test.each([[undefined, "play"], ["tuner", "tuner"], ["library", "library"]])(
  "initial tab restores %s or opens Play on a fresh install",
  async (tab, expected) => {
    const value = JSON.stringify({ tab });
    jest.mocked(getAllItems).mockImplementation(async query =>
      tab && query.parameters?.[0] === "experience" ? [{ length: value.length, value }] : []
    );
    await loadPreferences();
    expect(usePreferences.getState().tab).toBe(expected);
  }
);

test.each(["{broken", "null", "[]"])(
  "corrupted global preferences still load healthy song chunks: %s",
  async (value) => {
    jest.mocked(getAllItems).mockImplementation(async (query) => {
      if (query.parameters?.[0] === "experience")
        return [{ length: value.length, value }];
      return [
        { key: "song:9:0", value: JSON.stringify({ tempo: 123, capo: 3 }) }
      ];
    });
    await loadPreferences();
    expect(usePreferences.getState().songs[9]).toMatchObject({
      tempo: 123,
      capo: 3
    });
    expect(usePreferences.getState().saveError).toBe(true);
  }
);

test.each(
  ["legacy", "chunk"].flatMap((kind) => [
    {
      kind,
      field: "tablature",
      value: { ...tablature, notes: [{ tick: 0, string: 0, fret: 99 }] }
    },
    { kind, field: "backupId", value: "invalid id" },
    {
      kind,
      field: "chordTiming",
      value: {
        tempo: 96,
        cues: [{ chord: "Am", beats: 2.5 }, { chord: "F", beats: 0 }]
      }
    }
  ])
)(
  "damaged $field is never silently discarded during $kind load",
  async ({ kind, field, value }) => {
    const damaged = { tempo: 123, [field]: value };
    const legacy = JSON.stringify(
      kind === "legacy" ? { songs: { 17: damaged } } : {}
    );
    jest.mocked(getAllItems).mockImplementation(async (query) => {
      if (query.parameters?.[0] === "experience")
        return [{ length: legacy.length, value: legacy }];
      return kind === "chunk"
        ? [{ key: "song:17:0", value: JSON.stringify(damaged) }]
        : [];
    });
    await expect(loadPreferences()).rejects.toThrow("PreferenceReadFailed");
    expect(usePreferences.getState().songs).toEqual({});
    expect(usePreferences.getState().saveError).toBe(true);
    expect(db.transaction).not.toHaveBeenCalled();
  }
);

test.each(["null", "[]", "123"])(
  "a valid JSON primitive is not accepted as a stored song preference: %s",
  async (value) => {
    jest
      .mocked(getAllItems)
      .mockImplementation(async (query) =>
        query.parameters?.[1] === "song;" ? [{ key: "song:17:0", value }] : []
      );
    await expect(loadPreferences()).rejects.toThrow("PreferenceReadFailed");
    expect(usePreferences.getState().saveError).toBe(true);
    expect(db.transaction).not.toHaveBeenCalled();
  }
);

test("saved rhythms keep the first 128 valid section names and independent defaults", () => {
  const rhythmSections = Object.fromEntries([
    ["", {}],
    ["x".repeat(101), {}],
    ["__proto__", { strumMeter: "3", strumDivision: "3" }],
    ...Array.from({ length: 128 }, (_, i) => [`verse${i}`, null])
  ]);
  const song = normalizeSongPreferences({ rhythmSections });
  const sections = song.rhythmSections;
  expect(Object.keys(sections)).toHaveLength(128);
  expect(Object.getPrototypeOf(sections)).toBe(Object.prototype);
  expect(sections["__proto__"]).toMatchObject({
    strumMeter: 4,
    strumDivision: 3
  });
  expect(sections.verse126).toMatchObject({ strumMeter: 4, strumDivision: 2 });
  expect(sections.verse127).toBeUndefined();
  expect(sections.verse0).not.toBe(sections.verse1);
});

test("malformed rhythm division in a saved song cannot block the library", async () => {
  const invalid = { toString: null, valueOf: null };
  const raw = {
    tempo: 123,
    strumDivision: invalid,
    rhythmSections: { verse: { strumDivision: [invalid] } }
  };
  jest
    .mocked(getAllItems)
    .mockImplementation(async (query) =>
      query.parameters?.[1] === "song;"
        ? [{ key: "song:17:0", value: JSON.stringify(raw) }]
        : []
    );
  await loadPreferences();
  expect(usePreferences.getState().songs[17]).toMatchObject({
    tempo: 123,
    strumDivision: 2,
    rhythmSections: { verse: { strumDivision: 2 } }
  });
  expect(normalizeSongPreferences({ strumDivision: "3" }).strumDivision).toBe(
    3
  );
});

test("a valid 38-cover library exports completely in individually restorable parts", async () => {
  const image =
    "data:image/jpeg;base64," +
    require("node:fs")
      .readFileSync(
        require("node:path").resolve("__tests__/fixtures/cover-384.jpg")
      )
      .toString("base64");
  expect(image.length).toBeLessThan(300000);
  const songs = Array.from({ length: 38 }, (_, i) => ({
    id: i + 1,
    title: `Song ${i}`,
    content: "Am\nWords",
    band_name: "Artist",
    youtube_music: "",
    youtobe_lesson: ""
  }));
  usePreferences.setState({ songs: {} });
  for (const song of songs)
    usePreferences
      .getState()
      .updateSong(song.id, { cover: image, capo: 2, shapes: { Am: 1 } });
  jest.mocked(getAllItems).mockResolvedValue(songs);
  const files = new Map<string, string>();
  jest.mocked(FileSystem.writeFile).mockImplementation(async (path, text) => {
    files.set(path, text);
  });
  jest.mocked(FileSystem.stat).mockImplementation(
    async (path) =>
      ({
        size: require("node:buffer").Buffer.byteLength(files.get(path)!, "utf8")
      }) as Awaited<ReturnType<typeof FileSystem.stat>>
  );
  jest.mocked(FileSystem.unlink).mockResolvedValue(undefined);
  jest
    .mocked(saveDocuments)
    .mockResolvedValue([
      { uri: "content://backup/part.json", name: "part.json", error: null }
    ]);
  const exporting = exportLibrary();
  await jest.advanceTimersByTimeAsync(1000);
  await exporting;
  expect(jest.mocked(saveDocuments).mock.calls.length).toBeGreaterThan(1);
  const restored = [...files.values()].flatMap((text) => {
    expect(
      require("node:buffer").Buffer.byteLength(text, "utf8")
    ).toBeLessThanOrEqual(5 * 1024 * 1024);
    return parseLibraryBackup(text);
  });
  expect(restored.map((song) => song.title)).toEqual(
    songs.map((song) => song.title)
  );
  expect(
    restored.every(
      (song) => song.preferences.cover === image && song.preferences.capo === 2
    )
  ).toBe(true);
  expect(FileSystem.unlink).toHaveBeenCalledTimes(files.size);
});
beforeEach(() => {
  jest.useFakeTimers();
  jest.mocked(db.transaction).mockImplementation((body, _error, success) => {
    body({ executeSql: jest.fn() });
    success?.();
  });
  usePreferences.setState({ songs: {}, saveError: false });
});
afterEach(() => {
  jest.clearAllTimers();
  jest.useRealTimers();
  jest.resetAllMocks();
});

test.each([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY])(
  "invalid song IDs never create preferences or schedule persistence: %s",
  (id) => {
    const previous = usePreferences.getState().songs;
    usePreferences.getState().updateSong(id, { favorite: true });
    expect(usePreferences.getState().songs).toBe(previous);
    expect(jest.getTimerCount()).toBe(0);
  }
);

test("song preferences and cover survive serialization and reload; failed commits remain visible", async () => {
  const saved = new Map<string, string>();
  let fail = true;
  jest.mocked(db.transaction).mockImplementation((body, error, success) => {
    body({
      executeSql: (_sql, args) => {
        if (args?.[1]) saved.set(String(args[0]), String(args[1]));
      }
    });
    if (fail) error?.(Object.assign(new Error("disk full"), { code: 1 }));
    else success?.();
  });
  usePreferences.getState().updateSong(17, {
    tablature,
    tabPractice,
    cover,
    favorite: true,
    position: 125,
    shapes: { F: 3 },
    tempo: 92
  });
  flushPreferences();
  expect(usePreferences.getState().saveError).toBe(true);
  fail = false;
  flushPreferences();
  expect(usePreferences.getState().saveError).toBe(false);
  usePreferences.setState({ songs: {} });
  jest.mocked(getAllItems).mockImplementation(async (query) => {
    const value = saved.get("experience")!;
    if (query.fields?.startsWith("length")) return [{ length: value.length, value }];
    return [...saved.entries()]
      .filter(([key]) => key.startsWith("song:"))
      .map(([key, value]) => ({ key, value }));
  });
  await loadPreferences();
  expect(usePreferences.getState().songs[17]).toMatchObject({
    tablature,
    tabPractice,
    cover,
    favorite: true,
    position: 125,
    shapes: { F: 3 },
    tempo: 92
  });
});

test.each([
  [undefined, 1],
  ["large", 1],
  [0.2, 1],
  [9, 1.5],
  [1.27, 1.27]
])(
  "saved guitar zoom %s loads as the bounded value %s",
  async (savedZoom, expected) => {
    const text = JSON.stringify({ playGuitarZoom: savedZoom });
    jest.mocked(getAllItems).mockImplementation(async (query) => {
      if (query.fields?.startsWith("length")) return [{ length: text.length, value: text }];
      return [];
    });
    await loadPreferences();
    expect(usePreferences.getState().playGuitarZoom).toBe(expected);
  }
);

test("a settled guitar size is serialized and restored", async () => {
  let text = "";
  jest.mocked(db.transaction).mockImplementation((body, _error, success) => {
    body({
      executeSql: (_sql, args) => {
        if (args?.[0] === "experience") text = String(args[1]);
      }
    });
    success?.();
  });
  usePreferences.getState().update({ playGuitarZoom: 1.31 });
  await flushPreferences();
  expect(JSON.parse(text).playGuitarZoom).toBe(1.31);
  usePreferences.setState({ playGuitarZoom: 1 });
  jest.mocked(getAllItems).mockImplementation(async (query) => {
    if (query.fields?.startsWith("length")) return [{ length: text.length, value: text }];
    return [];
  });
  await loadPreferences();
  expect(usePreferences.getState().playGuitarZoom).toBe(1.31);
});

test("exported backup retains artist, lyrics, cover and chord shapes", async () => {
  const chordTiming = {
    tempo: 112.5,
    cues: [{ chord: "Am", beats: 1.5 }, { chord: "C", beats: 2.5 }]
  };
  const contentSource = {
    name: "GuitareTab",
    url: "https://www.guitaretab.com/e/eagles/286856.html"
  };
  usePreferences.getState().updateSong(17, {
    cover,
    shapes: { Am: 2 },
    chordTiming,
    contentSource,
    tablature,
    tabPractice
  });
  jest.mocked(getAllItems).mockResolvedValue([
    {
      id: 17,
      title: "Song",
      band_name: "Artist",
      content: "Am C\nWords",
      youtube_music: null,
      youtobe_lesson: null
    },
    {
      id: 18,
      title: "Song without settings",
      band_name: "",
      content: "Words",
      youtube_music: null,
      youtobe_lesson: null
    }
  ]);
  jest.mocked(FileSystem.writeFile).mockResolvedValue(undefined);
  jest
    .mocked(FileSystem.stat)
    .mockResolvedValue({ size: 1000 } as Awaited<
      ReturnType<typeof FileSystem.stat>
    >);
  jest.mocked(FileSystem.unlink).mockResolvedValue(undefined);
  jest.mocked(saveDocuments).mockResolvedValue([
    {
      uri: "content://backup/library.json",
      name: "library.json",
      error: null
    }
  ]);
  await exportLibrary();
  const [, text] = jest.mocked(FileSystem.writeFile).mock.calls[0];
  const restored = parseLibraryBackup(text);
  expect(restored[0]).toMatchObject({
    title: "Song",
    band_name: "Artist",
    content: "Am C\nWords",
    preferences: {
      cover,
      shapes: { Am: 2 },
      chordTiming,
      contentSource,
      tablature,
      tabPractice
    }
  });
  expect(usePreferences.getState().songs[18]).toEqual(restored[1].preferences);
  expect(FileSystem.unlink).toHaveBeenCalledTimes(1);
  expect(() => parseLibraryBackup('{"format":"broken"}')).toThrow(
    "BackupInvalid"
  );
});

test("backup restores expressive score settings and short note values", () => {
  const score = {
    ...tablature,
    version: 3,
    notes: [
      {
        string: 5,
        fret: 5,
        tick: 0.75,
        duration: 1.5,
        velocity: 82,
        techniques: ["bend", "vibrato"],
        bend: 1.5,
        voice: 2
      }
    ]
  };
  const restored = parseLibraryBackup(
    JSON.stringify({
      format: "freetune-library",
      version: 2,
      songs: [
        {
          title: "Riff",
          content: "Saved tab",
          band_name: "",
          youtube_music: "",
          youtobe_lesson: "",
          preferences: { tablature: score }
        }
      ]
    })
  );
  expect(restored[0].preferences?.tablature).toEqual(score);
});

test.each([
  null,
  { ...tablature, version: 4 },
  { ...tablature, notes: [{ string: 6, fret: 0, tick: 0 }] },
  { ...tablature, notes: [{ string: 0, fret: 0, tick: -1 }] }
])(
  "backup rejects explicit malformed tablature instead of dropping it: %j",
  (invalid) => {
    expect(() =>
      parseLibraryBackup(
        JSON.stringify({
          format: "freetune-library",
          version: 2,
          songs: [
            {
              title: "Riff",
              content: "Saved tab",
              band_name: "",
              youtube_music: "",
              youtobe_lesson: "",
              preferences: { tablature: invalid }
            }
          ]
        })
      )
    ).toThrow("BackupInvalid");
  }
);

test.each([
  { tablature: { ...tablature, version: 4 } as unknown as Tablature },
  { chordTiming: { tempo: 90, cues: [{ chord: "Am", beats: 0 }] } }
])("export refuses invalid musical data before reporting a successful backup %#", async (patch) => {
  usePreferences.getState().updateSong(17, patch);
  jest.mocked(getAllItems).mockResolvedValue([
    {
      id: 17,
      title: "Invalid riff",
      content: "Saved tab",
      band_name: "",
      youtube_music: "",
      youtobe_lesson: ""
    }
  ]);
  await expect(exportLibrary()).rejects.toThrow("BackupInvalid");
  expect(FileSystem.writeFile).not.toHaveBeenCalled();
});

test.each([false, true])(
  "restoration publishes imported preferences only after a successful commit (failure: %s)",
  async (fail) => {
    usePreferences.getState().updateSong(9, { favorite: true, tempo: 92 });
    const original = { ...usePreferences.getState().songs };
    flushPreferences();
    const songs = parseLibraryBackup(
      JSON.stringify({
        format: "freetune-library",
        version: 1,
        songs: [
          {
            title: "Imported",
            content: "Am C\nWords",
            band_name: "",
            youtube_music: "",
            youtobe_lesson: "",
            preferences: { cover, favorite: true, shapes: { Am: 2 } }
          }
        ]
      })
    );
    const executeSql: SQLTransaction["executeSql"] = jest.fn(
      (sql, args, success) => {
        success?.(
          { executeSql },
          {
            insertId: 42,
            rowsAffected: 1,
            rows: { length: 0, item: () => undefined }
          }
        );
      }
    );
    jest.mocked(db.transaction).mockImplementation((body) => {
      body({ executeSql });
    });
    const pending = restoreLibrary(songs);
    expect(usePreferences.getState().songs).toEqual(original);
    const commit = jest.mocked(db.transaction).mock.calls.at(-1)!;
    const write = jest
      .mocked(executeSql)
      .mock.calls.filter(([sql]) => sql.startsWith("INSERT OR REPLACE"))
      .at(-1)!;
    expect(JSON.parse(String(write[1]?.[1]))).toMatchObject({
      cover,
      favorite: true,
      shapes: { Am: 2 }
    });
    if (fail) {
      const error = Object.assign(new Error("disk full"), { code: 1 });
      commit[1]?.(error);
      await expect(pending).rejects.toBe(error);
      expect(usePreferences.getState().songs).toEqual(original);
    } else {
      commit[2]?.();
      await expect(pending).resolves.toEqual({ added: 1, skipped: 0 });
      expect(usePreferences.getState().songs[42]).toMatchObject({
        cover,
        favorite: true,
        shapes: { Am: 2 }
      });
    }
  }
);

test("restoring a backup preserves song settings changed while its commit is pending", async () => {
  usePreferences.getState().updateSong(42, { tempo: 80, favorite: false });
  await flushPreferences();
  const songs = parseLibraryBackup(
    JSON.stringify({
      format: "freetune-library",
      version: 2,
      songs: [
        {
          title: "Song",
          content: "Am\nWords",
          band_name: "",
          youtube_music: "",
          youtobe_lesson: "",
          preferences: { tempo: 90, favorite: false, capo: 2 }
        }
      ]
    })
  );
  const writes: string[] = [];
  const executeSql: SQLTransaction["executeSql"] = (sql, args, success) => {
    if (args?.[0] === "song:42:0") writes.push(String(args[1]));
    const rows = sql.startsWith("SELECT songs.id") ? [{ id: 42 }] : [];
    success?.(
      { executeSql },
      {
        rows: { length: rows.length, item: (i) => rows[i] },
        rowsAffected: 1,
        insertId: 42
      }
    );
  };
  let finish!: () => void;
  jest.mocked(db.transaction).mockImplementation((body, _error, success) => {
    body({ executeSql });
    success?.();
  });
  jest
    .mocked(db.transaction)
    .mockImplementationOnce((body, _error, success) => {
      body({ executeSql });
      finish = () => success?.();
    });
  const restore = restoreLibrary(songs);
  usePreferences.getState().updateSong(42, { tempo: 125, favorite: true });
  finish();
  await expect(restore).resolves.toEqual({ added: 0, skipped: 1 });
  expect(usePreferences.getState().songs[42]).toMatchObject({
    tempo: 125,
    favorite: true,
    capo: 2
  });
  await flushPreferences();
  expect(JSON.parse(writes.at(-1)!)).toMatchObject({
    tempo: 125,
    favorite: true,
    capo: 2
  });
});

test("many covers never create a single oversized settings row", () => {
  const writes: string[] = [];
  jest.mocked(db.transaction).mockImplementation((body, _error, success) => {
    body({
      executeSql: (_sql, args) => {
        if (args?.[1]) writes.push(String(args[1]));
      }
    });
    success?.();
  });
  for (let id = 1; id <= 144; id++)
    usePreferences
      .getState()
      .updateSong(id, { cover: "data:image/jpeg;base64," + "a".repeat(15000) });
  flushPreferences();
  expect(Math.max(...writes.map((x) => x.length))).toBeLessThan(400000);
  expect(writes.filter((x) => x.includes("data:image/jpeg"))).toHaveLength(144);
});

test("existing oversized backup fields remain exportable and restorable", async () => {
  jest.mocked(getAllItems).mockResolvedValue([
    {
      id: 1,
      title: "a".repeat(1001),
      content: "Am\nWords",
      band_name: "",
      youtube_music: "",
      youtobe_lesson: ""
    }
  ]);
  jest
    .mocked(FileSystem.stat)
    .mockResolvedValue({ size: 2000 } as Awaited<
      ReturnType<typeof FileSystem.stat>
    >);
  jest.mocked(FileSystem.unlink).mockResolvedValue(undefined);
  jest
    .mocked(saveDocuments)
    .mockResolvedValue([
      { uri: "content://backup", name: "backup.json", error: null }
    ]);
  await exportLibrary();
  expect(
    parseLibraryBackup(jest.mocked(FileSystem.writeFile).mock.calls[0][1])[0]
      .title
  ).toHaveLength(1001);
});

test.each([false, true])(
  "large legacy preferences migrate in bounded reads and publish only on commit (failure: %s)",
  async (fail) => {
    const legacy = JSON.stringify({
      instrument: "chromatic",
      songs: Object.fromEntries(
        Array.from({ length: 144 }, (_, i) => [
          i + 1,
          {
            cover: "data:image/jpeg;base64," + "a".repeat(15000),
            favorite: true,
            capo: 2
          }
        ])
      )
    });
    expect(legacy.length).toBeGreaterThan(2 * 1024 * 1024);
    jest.mocked(getAllItems).mockImplementation(async (query) => {
      if (query.fields === "length(value) AS length, substr(value, 1, 65536) AS value")
        return [{ length: legacy.length, value: legacy.slice(0, 65536) }];
      const match = query.fields?.match(
        /^substr\(value, (\d+), 65536\) AS value$/
      );
      if (match)
        return [
          {
            value: legacy.slice(
              Number(match[1]) - 1,
              Number(match[1]) - 1 + 65536
            )
          }
        ];
      if (query.parameters?.[1] === "song;") return [];
      throw new Error("Oversized CursorWindow read");
    });
    const writes: unknown[][] = [];
    jest.mocked(db.transaction).mockImplementation((body, error, success) => {
      body({
        executeSql: (_sql, args) => {
          if (args) writes.push(args);
        }
      });
      if (fail) error?.(Object.assign(new Error("disk full"), { code: 1 }));
      else success?.();
    });
    const loading = loadPreferences();
    const checked = fail
      ? expect(loading).rejects.toThrow("disk full")
      : expect(loading).resolves.toBeUndefined();
    await jest.advanceTimersByTimeAsync(1000);
    await checked;
    if (fail) {
      expect(usePreferences.getState().songs).toEqual({});
    } else {
      expect(Object.keys(usePreferences.getState().songs)).toHaveLength(144);
      expect(usePreferences.getState().songs[144]).toMatchObject({
        favorite: true,
        capo: 2
      });
      expect(
        writes.filter((args) => /^song:\d+:\d+$/.test(String(args[0])))
      ).toHaveLength(144);
      expect(
        String(writes.find((args) => args[0] === "experience")?.[1])
      ).not.toContain("data:image");
    }
  }
);

test("backup rejects a single text row too large for bounded SQLite reads", () => {
  expect(() =>
    parseLibraryBackup(
      JSON.stringify({
        format: "freetune-library",
        version: 1,
        songs: [
          {
            title: "Title",
            content: "a".repeat(400001),
            band_name: "",
            youtube_music: "",
            youtobe_lesson: "",
            preferences: {}
          }
        ]
      })
    )
  ).toThrow("BackupInvalid");
});

test("song chunks load even when the global experience row is absent", async () => {
  jest
    .mocked(getAllItems)
    .mockImplementation(async (query) =>
      query.parameters?.[1] === "song;"
        ? [{ key: "song:17:0", value: JSON.stringify({ tempo: 123, capo: 3 }) }]
        : []
    );
  await loadPreferences();
  expect(usePreferences.getState().songs[17]).toMatchObject({
    tempo: 123,
    capo: 3
  });
});

test("startup reads song preferences in bounded pages and joins split documents", async () => {
  const rows = [
    { key: "experience", value: '{"instrument":"chromatic"}' },
    { key: "SONG:999:0", value: "invalid" },
    { key: "song;999:0", value: "invalid" },
    ...Array.from({ length: 31 }, (_, index) => ({
      key: `song:${100 + index}:0`,
      value: "{}"
    })),
    { key: "song:200:0", value: '{"tempo":' },
    { key: "song:200:1", value: '123}' }
  ];
  const { default: readItems } = jest.requireActual(
    "../src/components/database/crud/get-all-items"
  );
  jest.mocked(getAllItems).mockImplementation(readItems);
  const executeSql: SQLTransaction["executeSql"] = jest.fn(
    (sql, parameters, success) => {
      const result = JSON.parse(
        execFileSync(
          process.execPath,
          [
            "--disable-warning=ExperimentalWarning",
            "-e",
            `const { DatabaseSync } = require('node:sqlite');
            const db = new DatabaseSync(':memory:');
            db.exec('CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT)');
            const insert = db.prepare('INSERT INTO settings VALUES (?, ?)');
            const [rows, sql, parameters] = JSON.parse(process.argv[1]);
            for (const row of rows) insert.run(row.key, row.value);
            process.stdout.write(JSON.stringify(db.prepare(sql).all(...parameters)));`,
            JSON.stringify([rows, sql, parameters])
          ],
          { encoding: "utf8" }
        )
      );
      success?.(tx, {
        rows: { length: result.length, item: (index) => result[index] },
        rowsAffected: 0,
        insertId: 0
      });
    }
  );
  const tx: SQLTransaction = { executeSql };
  const runFixture: typeof db.readTransaction = (body, _, success) => {
    body(tx);
    success?.();
  };
  jest.mocked(db.transaction).mockImplementation(runFixture);
  jest.mocked(db.readTransaction).mockImplementation(runFixture);
  await loadPreferences();
  expect(
    jest.mocked(executeSql).mock.calls.filter(([, args]) => args?.[0] === "experience")
  ).toHaveLength(1);
  expect(
    jest.mocked(executeSql).mock.calls
      .filter(([, parameters]) => parameters?.[1] === "song;")
      .map(([sql, parameters]) => [
        sql.endsWith("LIMIT 32 OFFSET 0"),
        parameters
      ])
  ).toEqual([
    [true, ["song:", "song;"]],
    [true, ["song:200:0", "song;"]]
  ]);
  expect(usePreferences.getState().instrument).toBe("chromatic");
  expect(Object.keys(usePreferences.getState().songs)).toHaveLength(32);
  expect(usePreferences.getState().songs[200].tempo).toBe(123);
});

test("local saves compare only edited songs and a replaced library still reconciles all rows", async () => {
  const { updateSong, removeSong } = usePreferences.getState();
  for (const id of [1, 2, 3]) updateSong(id, { tempo: 90 });
  await flushPreferences();
  const baseline = usePreferences.getState().songs;
  updateSong(1, { tempo: 100 });
  removeSong(2);
  updateSong(4, { tempo: 120 });
  const current = usePreferences.getState().songs;
  const executeSql = jest.fn();
  jest.mocked(db.transaction).mockImplementation((body, _error, success) => {
    body({ executeSql });
    success?.();
  });
  const keys = jest.spyOn(Object, "keys");
  const entries = jest.spyOn(Object, "entries");
  try {
    await flushPreferences();
    for (const spy of [keys, entries])
      expect(spy.mock.calls.some(([obj]) => obj === baseline || obj === current)).toBe(false);
  } finally {
    entries.mockRestore();
    keys.mockRestore();
  }
  const rows = () => executeSql.mock.calls.map(([, args]) => args[0]);
  expect(rows()).toEqual(expect.arrayContaining(["song:1:0", "song:2:%", "song:4:0"]));
  expect(rows()).not.toContain("song:3:0");
  executeSql.mockClear();
  usePreferences.setState({ songs: { 3: baseline[3] } });
  updateSong(3, { tempo: 130 });
  await flushPreferences();
  expect(rows()).toEqual(expect.arrayContaining(["song:1:%", "song:3:0", "song:4:%"]));
});

test.each(["song", "settings", "replacement"])(
  "a pending %s save tracks later local edits and detects library replacement",
  async (kind) => {
    const { updateSong, removeSong, update } = usePreferences.getState();
    for (const id of [11, 12, 13]) updateSong(id, { tempo: 90 });
    await flushPreferences();
    const commits: (() => void)[] = [];
    const writes: string[][] = [];
    jest.mocked(db.transaction).mockImplementation((body, _error, success) => {
      const keys: string[] = [];
      writes.push(keys);
      body({ executeSql: (_sql, args) => keys.push(String(args?.[0])) });
      commits.push(() => success?.());
    });
    if (kind === "settings") update({ tunerSound: !usePreferences.getState().tunerSound });
    else updateSong(11, { position: 10 });
    const pending = flushPreferences();
    const first = usePreferences.getState().songs;
    if (kind === "replacement") usePreferences.setState({ songs: { 11: first[11] } });
    updateSong(11, { position: 20 });
    removeSong(12);
    updateSong(14, { tempo: 110 });
    const latest = usePreferences.getState().songs;
    const keys = jest.spyOn(Object, "keys");
    let scans;
    try {
      commits[0]();
      commits[1]();
      await pending;
      scans = keys.mock.calls.filter(([obj]) => obj === first || obj === latest).length;
    } finally {
      keys.mockRestore();
    }
    expect(writes[1]).toEqual(expect.arrayContaining(["song:11:0", "song:12:%", "song:14:0"]));
    if (kind === "replacement") expect(writes[1]).toContain("song:13:%");
    else expect(scans).toBe(0);
  }
);

test("preference flushes serialize pending transactions and save the latest revision", () => {
  const commits: (() => void)[] = [];
  jest.mocked(db.transaction).mockImplementation((body, _error, success) => {
    body({ executeSql: jest.fn() });
    commits.push(() => success?.());
  });
  usePreferences.getState().updateSong(17, { tempo: 90 });
  flushPreferences();
  usePreferences.getState().updateSong(17, { tempo: 120 });
  flushPreferences();
  expect(commits).toHaveLength(1);
  commits[0]();
  expect(commits).toHaveLength(2);
  commits[1]();
  flushPreferences();
  expect(commits).toHaveLength(2);
  expect(usePreferences.getState().songs[17].tempo).toBe(120);
});

test("modern backups enforce each field limit and legacy oversized records remain recoverable", () => {
  const song = {
    title: "Title",
    content: "Am\nWords",
    band_name: "Artist",
    youtube_music: "",
    youtobe_lesson: "",
    preferences: {}
  };
  const encode = (version: number, patch: object) =>
    JSON.stringify({
      format: "freetune-library",
      version,
      songs: [{ ...song, ...patch }]
    });
  expect(parseLibraryBackup(encode(2, {}))).toHaveLength(1);
  for (const [key, length] of Object.entries({
    title: 1001,
    band_name: 1001,
    content: 200001,
    youtube_music: 4001,
    youtobe_lesson: 4001
  }))
    expect(() =>
      parseLibraryBackup(encode(2, { [key]: "x".repeat(length) }))
    ).toThrow("BackupInvalid");
  expect(
    parseLibraryBackup(encode(1, { band_name: "x".repeat(1001) }))[0].band_name
  ).toHaveLength(1001);
});

test("repeated position saves replace only the known row for a short song", async () => {
  const executeSql = jest.fn();
  jest.mocked(db.transaction).mockImplementation((body, _error, success) => {
    body({ executeSql });
    success?.();
  });
  const { updateSong } = usePreferences.getState();
  updateSong(711, { position: 1 });
  await flushPreferences();
  executeSql.mockClear();
  updateSong(711, { position: 2 });
  await flushPreferences();
  const writes = executeSql.mock.calls.filter(([, args]) => args[0].startsWith("song:711:"));
  expect(writes.map(([, args]) => args[0])).toEqual(["song:711:0"]);
  expect(JSON.parse(writes[0][1][1]).position).toBe(2);
});

test.each([false, true])(
  "preview recovery uses only surviving imports after merging IDs (legacy: %s)",
  async (legacy) => {
    const imported = { tablature: { ...tablature, sourceText: "e|--0--|" } };
    const document = JSON.stringify({
      songs: { 12: imported, 13: imported }
    });
    const rows = ["0010", "0011", "010", "11", "12", "14", "9007199254740992"].map(
      (id) => ({
        key: `song:${id}:0`,
        value: JSON.stringify(id === "11" || id === "12" ? {} : imported)
      })
    );
    const requests: number[][] = [];
    jest.mocked(getAllItems).mockImplementation(async (query) => {
      if (query.parameters?.[0] === "experience" && legacy)
        return [{ length: document.length, value: document }];
      if (query.parameters?.[1] === "song;") return rows;
      if (query.tableName === "songs") requests.push(query.ids ?? []);
      return [];
    });
    jest.mocked(db.transaction).mockImplementation((body, _error, success) => {
      body({ executeSql: jest.fn() });
      success?.();
    });
    await loadPreferences();
    expect(requests).toHaveLength(1);
    expect(requests[0].sort()).toEqual(legacy ? [10, 13, 14] : [10, 14]);
  }
);

test("position saves reuse loaded notes and keep separate score chunks when switching songs", async () => {
  const rows = [631, 632].map((id, index) => ({
    key: `song:${id}:0`,
    value: JSON.stringify({
      tablature: { ...tablature, tempo: 90 + index, sourceText: "a".repeat(70000) }
    })
  }));
  jest.mocked(getAllItems).mockImplementation(async (query) =>
    query.parameters?.[1] === "song;" ? rows : []
  );
  await loadPreferences();
  const store = usePreferences.getState();
  const serialized: Tablature[] = [];
  const stringify = JSON.stringify;
  const spy = jest.spyOn(JSON, "stringify").mockImplementation((value) => {
    if (value?.notes) serialized.push(value);
    return stringify(value);
  });
  try {
    for (const position of [1, 2, 3]) {
      for (const id of [631, 632]) {
        store.updateSong(id, { position });
        await flushPreferences();
      }
    }
    store.updateSong(631, { tablature: { ...tablature, tempo: 140 } });
    await flushPreferences();
  } finally {
    spy.mockRestore();
  }
  expect(serialized.map((score) => score.tempo)).toEqual([90, 91, 140]);
  expect(serialized[0].notes).toBe(store.songs[631].tablature?.notes);
  expect(serialized[1].notes).toBe(store.songs[632].tablature?.notes);
});

test("position saves reuse complete score chunks across Unicode boundaries", async () => {
  const chunks = new Map<string, string>();
  jest.mocked(db.transaction).mockImplementation((body, _error, success) => {
    body({
      executeSql: (_sql, args) => {
        if (String(args?.[0]).startsWith("song:630:") && args?.[1])
          chunks.set(String(args[0]), String(args[1]));
      }
    });
    success?.();
  });
  const sourceText = "🎸".repeat(70000);
  usePreferences.getState().updateSong(630, {
    tablature: { ...tablature, sourceText }
  });
  await flushPreferences();
  expect(chunks.size).toBe(3);
  const slice = String.prototype.slice;
  let fullDocumentSlices = 0;
  const spy = jest.spyOn(String.prototype, "slice").mockImplementation(function (
    this: string, start, end
  ) {
    if (this.length > 65536) fullDocumentSlices++;
    return slice.call(this, start, end);
  });
  try {
    usePreferences.getState().updateSong(630, { position: 123 });
    await flushPreferences();
  } finally {
    spy.mockRestore();
  }
  expect(fullDocumentSlices).toBe(0);
  for (const part of chunks.values()) {
    expect(part.length).toBeLessThanOrEqual(65536);
    expect(part).not.toMatch(/[\uD800-\uDBFF]$/);
  }
  expect(JSON.parse([...chunks.values()].join(""))).toMatchObject({
    position: 123, tablature: { sourceText }
  });
});

test("saving the reading position rewrites only the changed chunk of a long score", async () => {
  const executeSql = jest.fn();
  let rejectWrite = false;
  jest.mocked(db.transaction).mockImplementation((body, error, success) => {
    body({ executeSql });
    if (rejectWrite)
      error?.(Object.assign(new Error("disk full"), { code: 1 }));
    else success?.();
  });
  const score: Tablature = {
    ...tablature,
    barCount: 256,
    notes: Array.from({ length: 8192 }, (_, index) => ({
      tick: index * 3,
      string: index % 6,
      fret: index % 20,
      duration: 3
    }))
  };
  const writes = () =>
    executeSql.mock.calls
      .filter(
        ([sql, args]) =>
          sql.startsWith("INSERT") && String(args[0]).startsWith("song:629:")
      )
      .map(([, args]) => args as [string, string]);
  usePreferences.getState().updateSong(629, { tablature: score });
  await flushPreferences();
  const original = writes();
  expect(original.length).toBeGreaterThan(4);
  executeSql.mockClear();
  usePreferences.getState().updateSong(629, { position: 240 });
  await flushPreferences();
  expect(writes()).toHaveLength(1);
  expect(executeSql.mock.calls.some(([sql]) => sql.startsWith("DELETE"))).toBe(
    false
  );
  const result = new Map(original);
  for (const [key, text] of writes()) result.set(key, text);
  expect(JSON.parse([...result.values()].join(""))).toMatchObject({
    position: 240,
    tablature: { notes: score.notes }
  });
  executeSql.mockClear();
  rejectWrite = true;
  usePreferences.getState().updateSong(629, { position: 555 });
  await flushPreferences();
  expect(usePreferences.getState().saveError).toBe(true);
  executeSql.mockClear();
  rejectWrite = false;
  await flushPreferences();
  expect(writes()).toHaveLength(1);
  expect(writes()[0][1]).toContain('"position":555');

  executeSql.mockClear();
  usePreferences.getState().updateSong(629, { tablature });
  await flushPreferences();
  expect(writes()).toHaveLength(1);
  const deleted = executeSql.mock.calls
    .filter(([sql]) => sql === "DELETE FROM settings WHERE key = ?")
    .map(([, args]) => args[0]);
  expect(deleted).toEqual(original.slice(1).map(([key]) => key));
});

test("a failed preference write immediately drains a newer revision and remains retryable", async () => {
  const calls: Parameters<typeof db.transaction>[] = [];
  jest.mocked(db.transaction).mockImplementation((...args) => {
    calls.push(args);
  });
  usePreferences.getState().updateSong(17, { tempo: 90 });
  const first = flushPreferences();
  usePreferences.getState().updateSong(17, { tempo: 123 });
  flushPreferences();
  expect(calls).toHaveLength(1);
  calls[0][1]?.(Object.assign(new Error("disk full"), { code: 1 }));
  expect(calls).toHaveLength(2);
  expect(usePreferences.getState().saveError).toBe(true);
  calls[1][1]?.(Object.assign(new Error("disk full"), { code: 1 }));
  await first;
  expect(calls).toHaveLength(2);
  const retry = flushPreferences();
  const writes: string[] = [];
  calls[2][0]({
    executeSql: (_sql, args) => {
      if (args?.[1]) writes.push(String(args[1]));
    }
  });
  expect(writes.some((text) => text.includes('"tempo":123'))).toBe(true);
  calls[2][2]?.();
  await retry;
  expect(usePreferences.getState().saveError).toBe(false);
});

test("a synchronous database failure releases the preference save lock", async () => {
  jest.mocked(db.transaction).mockImplementationOnce(() => {
    throw new Error("Database closed");
  });
  usePreferences.getState().updateSong(17, { tempo: 119 });
  await expect(flushPreferences()).resolves.toBeUndefined();
  expect(usePreferences.getState().saveError).toBe(true);
  usePreferences.getState().updateSong(17, { tempo: 120 });
  await expect(flushPreferences()).resolves.toBeUndefined();
  expect(db.transaction).toHaveBeenCalledTimes(2);
  expect(usePreferences.getState().saveError).toBe(false);
});

const fileMetadata = {
  error: null,
  type: null,
  nativeType: null,
  isVirtual: false,
  convertibleToMimeTypes: null,
  hasRequestedType: true
};

test("exported Unicode backup survives real file reading and restoration", async () => {
  const content = "[Am]Hello � world 🎵\nПривіт 世界";
  const files = new Map<string, string>();
  const inserted: unknown[][] = [];
  jest.mocked(getAllItems).mockResolvedValue([
    {
      id: 1,
      title: "Unicode",
      content,
      band_name: "",
      youtube_music: "",
      youtobe_lesson: ""
    }
  ]);
  jest.mocked(FileSystem.writeFile).mockImplementation(async (path, text) => {
    files.set(path, text);
  });
  jest
    .mocked(FileSystem.stat)
    .mockResolvedValue({ size: 1000 } as Awaited<
      ReturnType<typeof FileSystem.stat>
    >);
  jest.mocked(FileSystem.unlink).mockResolvedValue(undefined);
  jest.mocked(saveDocuments).mockResolvedValue([
    {
      ...fileMetadata,
      uri: "content://backup.json",
      name: "backup.json",
      error: null
    }
  ]);
  await exportLibrary();
  const text = [...files.values()][0];
  jest.mocked(pick).mockResolvedValue([
    {
      ...fileMetadata,
      uri: "content://backup.json",
      name: "backup.json",
      size: 1000
    }
  ]);
  jest.mocked(keepLocalCopy).mockResolvedValue([
    {
      status: "success",
      localUri: "file:///backup.json",
      sourceUri: "content://backup.json"
    }
  ]);
  jest
    .mocked(FileSystem.readFile)
    .mockImplementation(async (_path, encoding) =>
      encoding === "base64"
        ? require("node:buffer").Buffer.from(text, "utf8").toString("base64")
        : text
    );
  const read = await readLibraryFile("backup");
  const songs = parseLibraryBackup(read.text);
  jest.mocked(db.transaction).mockImplementation((body, _error, success) => {
    const tx: SQLTransaction = {
      executeSql: (sql, args, done) => {
        if (sql.startsWith("INSERT INTO songs")) inserted.push(args ?? []);
        done?.(tx, {
          insertId: 10,
          rowsAffected: 1,
          rows: { length: 0, item: jest.fn() }
        });
      }
    };
    body(tx);
    success?.();
  });
  await expect(restoreLibrary(songs)).resolves.toMatchObject({ added: 1 });
  expect(inserted[0]).toContain(content);
});

test.each(["close", "back", "timeout"])(
  "cloud backup reading can end safely through %s",
  async (exit) => {
    const alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
    jest.spyOn(console, "error").mockImplementation(() => {});
    let finish!: (value: Awaited<ReturnType<typeof keepLocalCopy>>) => void;
    jest.mocked(pick).mockResolvedValue([
      {
        ...fileMetadata,
        uri: "content://backup.json",
        name: "backup.json",
        size: 1000
      }
    ]);
    jest.mocked(keepLocalCopy).mockReturnValue(
      new Promise((resolve) => {
        finish = resolve;
      })
    );
    jest.mocked(FileSystem.unlink).mockResolvedValue(undefined);
    jest
      .mocked(FileSystem.stat)
      .mockResolvedValue({ size: 1000 } as Awaited<
        ReturnType<typeof FileSystem.stat>
      >);
    jest
      .mocked(FileSystem.readFile)
      .mockResolvedValue(
        JSON.stringify({ format: "freetune-library", version: 2, songs: [] })
      );
    let screen!: Renderer.ReactTestRenderer;
    await act(async () => {
      screen = Renderer.create(React.createElement(Settings));
    });
    try {
      const open = async () =>
        act(async () =>
          screen.root
            .findAll(
              (node) =>
                typeof node.props.onPress === "function" &&
                node.findAll(
                  (child) => child.props.children === "LibraryBackup"
                ).length > 0
            )[0]
            .props.onPress()
        );
      await open();
      await act(async () => {
        screen.root
          .findAllByType(Action)
          .find((node) => node.props.label === "RestoreLibrary")!
          .props.onPress();
      });
      if (exit === "timeout") {
        await act(async () => {
          await jest.advanceTimersByTimeAsync(60000);
        });
        expect(
          screen.root
            .findAllByType(Action)
            .filter((node) =>
              ["RestoreLibrary", "ExportLibrary"].includes(node.props.label)
            )
            .every((node) => !node.props.disabled)
        ).toBe(true);
      } else {
        await act(async () => {
          if (exit === "back")
            screen.root
              .findAll(
                (node) => typeof node.props.onRequestClose === "function"
              )[0]
              .props.onRequestClose();
          else
            screen.root
              .findAllByType(Action)
              .find((node) => node.props.label === "Close")!
              .props.onPress();
        });
        expect(screen.root.findAllByType(Sheet)).toHaveLength(0);
        await open();
      }
      jest.mocked(db.transaction).mockClear();
      await act(async () =>
        finish([
          {
            status: "success",
            sourceUri: "content://backup.json",
            localUri: "file:///late-backup.json"
          }
        ])
      );
      expect(db.transaction).not.toHaveBeenCalled();
      expect(
        screen.root
          .findAllByType(Action)
          .some((node) => node.props.label === "RestoreConfirm")
      ).toBe(false);
      expect(FileSystem.unlink).toHaveBeenCalledWith(
        "file:///late-backup.json"
      );
      if (exit !== "timeout") expect(alert).not.toHaveBeenCalled();
    } finally {
      await act(async () => screen.unmount());
      jest.restoreAllMocks();
    }
  }
);

test.each([
  [0x80],
  [0xc0, 0xaf],
  [0xc2],
  [0xc2, 0x41],
  [0xe0, 0x80, 0x80],
  [0xed, 0xa0, 0x80],
  [0xe2, 0x82],
  [0xf0, 0x80, 0x80, 0x80],
  [0xf4, 0x90, 0x80, 0x80],
  [0xf5, 0x80, 0x80, 0x80]
])("text import rejects malformed UTF-8 bytes: %j", async (...bytes) => {
  const data = require("node:buffer").Buffer.from(bytes);
  jest.mocked(pick).mockResolvedValue([
    {
      ...fileMetadata,
      uri: "content://bad.txt",
      name: "bad.txt",
      size: data.length
    }
  ]);
  jest.mocked(keepLocalCopy).mockResolvedValue([
    {
      status: "success",
      sourceUri: "content://bad.txt",
      localUri: "file:///bad.txt"
    }
  ]);
  jest
    .mocked(FileSystem.stat)
    .mockResolvedValue({ size: data.length } as Awaited<
      ReturnType<typeof FileSystem.stat>
    >);
  jest
    .mocked(FileSystem.readFile)
    .mockImplementation(async (_path, encoding) => data.toString(encoding));
  jest.mocked(FileSystem.unlink).mockResolvedValue(undefined);
  await expect(readLibraryFile("song")).rejects.toThrow("FileEncodingError");
  expect(FileSystem.unlink).toHaveBeenCalledWith("file:///bad.txt");
});

test("already-cancelled file reading never opens the picker", async () => {
  const controller = new AbortController();
  controller.abort();
  await expect(
    readLibraryFile("backup", controller.signal)
  ).rejects.toMatchObject({ code: "cancelled" });
  expect(pick).not.toHaveBeenCalled();
});

test.each(["cancel", "timeout"])(
  "cover processing releases a pending resize after %s and removes its late result",
  async (exit) => {
    let finish!: (
      image: Awaited<ReturnType<typeof ImageResizer.createResizedImage>>
    ) => void;
    jest.mocked(ImageResizer.createResizedImage).mockReturnValue(
      new Promise((resolve) => {
        finish = resolve;
      })
    );
    jest.mocked(FileSystem.unlink).mockResolvedValue(undefined);
    const controller = new AbortController();
    const result = readSongCover(
      "file:///original.jpg",
      false,
      controller.signal
    ).catch((error) => error);
    if (exit === "cancel") controller.abort();
    else await jest.advanceTimersByTimeAsync(30000);
    expect(await result).toMatchObject(
      exit === "cancel" ? { code: "cancelled" } : { message: "FileReadError" }
    );
    finish({
      uri: "file:///late-resized.jpg",
      path: "/late-resized.jpg",
      name: "late-resized.jpg",
      size: 100,
      width: 384,
      height: 384
    });
    for (let i = 0; i < 5; i++) await Promise.resolve();
    expect(FileSystem.unlink).toHaveBeenCalledWith("file:///late-resized.jpg");
    expect(FileSystem.unlink).not.toHaveBeenCalledWith("file:///original.jpg");
    expect(FileSystem.readFile).not.toHaveBeenCalled();
    expect(jest.getTimerCount()).toBe(0);
  }
);

test.each(["stat", "readFile"] as const)(
  "backup cancellation interrupts a pending %s and cleans its local copy",
  async (stage) => {
    jest.mocked(pick).mockResolvedValue([
      {
        ...fileMetadata,
        uri: "content://backup.json",
        name: "backup.json",
        size: 1000
      }
    ]);
    jest.mocked(keepLocalCopy).mockResolvedValue([
      {
        status: "success",
        localUri: "file:///pending.json",
        sourceUri: "content://backup.json"
      }
    ]);
    jest
      .mocked(FileSystem.stat)
      .mockResolvedValue({ size: 1000 } as Awaited<
        ReturnType<typeof FileSystem.stat>
      >);
    jest.mocked(FileSystem.readFile).mockReturnValue(new Promise(() => {}));
    if (stage === "stat")
      jest.mocked(FileSystem.stat).mockReturnValue(new Promise(() => {}));
    jest.mocked(FileSystem.unlink).mockResolvedValue(undefined);
    const controller = new AbortController();
    const result = readLibraryFile("backup", controller.signal).catch(
      (error) => error
    );
    for (let i = 0; i < 10; i++) await Promise.resolve();
    expect(FileSystem[stage]).toHaveBeenCalled();
    controller.abort();
    expect(await result).toMatchObject({ code: "cancelled" });
    expect(FileSystem.unlink).toHaveBeenCalledWith("file:///pending.json");
  }
);

test("valid UTF-8 boundaries, BOM, Unicode and line endings remain readable", async () => {
  const words =
    "�" +
    String.fromCodePoint(
      0x7f,
      0x80,
      0x7ff,
      0x800,
      0xd7ff,
      0xe000,
      0xffff,
      0x10000,
      0x10ffff
    );
  const source = "\uFEFF[Am]" + words + "\r\nNext\rLine";
  const bytes = require("node:buffer").Buffer.from(source, "utf8");
  jest.mocked(pick).mockResolvedValue([
    {
      ...fileMetadata,
      uri: "content://valid.txt",
      name: "valid.txt",
      size: bytes.length
    }
  ]);
  jest.mocked(keepLocalCopy).mockResolvedValue([
    {
      status: "success",
      localUri: "file:///valid.txt",
      sourceUri: "content://valid.txt"
    }
  ]);
  jest
    .mocked(FileSystem.stat)
    .mockResolvedValue({ size: bytes.length } as Awaited<
      ReturnType<typeof FileSystem.stat>
    >);
  jest
    .mocked(FileSystem.readFile)
    .mockImplementation(async (_path, encoding) => bytes.toString(encoding));
  jest.mocked(FileSystem.unlink).mockResolvedValue(undefined);
  await expect(readLibraryFile("song")).resolves.toEqual({
    name: "valid.txt",
    text: "[Am]" + words + "\nNext\nLine"
  });
});

test("each guitar adjustment updates its own wheel without rebuilding the settings screen", async () => {
  const previous = usePreferences.getState();
  let screen!: Renderer.ReactTestRenderer;
  try {
    usePreferences.setState({ guitarTension: 1 });
    await act(async () => {
      screen = Renderer.create(React.createElement(Settings));
    });
    const wheels = () => screen.root.findAllByType(ValueWheel).map(node => node.props);
    const before = wheels();
    const changes = [0, 0, 0];
    let last = before;
    for (const value of [0.75, 0.5, 0.25, 0]) {
      await act(async () => usePreferences.setState({ guitarTension: value }));
      const next = wheels();
      expect(next[1].value).toBe(value * 100);
      next.forEach((props, i) => { if (props !== last[i]) changes[i]++; });
      last = next;
    }
    expect(changes).toEqual([0, 4, 0]);
    const update = jest.fn();
    await act(async () => usePreferences.setState({ update }));
    wheels()[2].onChange(65);
    expect(update).toHaveBeenCalledWith({ guitarSensitivity: 0.65 });
  } finally {
    if (screen) await act(async () => screen.unmount());
    usePreferences.setState(previous);
  }
});

test("language picker mounts a limited window and finds entries beyond it", async () => {
  const original = langs.slice();
  const supported = ["en", "ru", "ua", ...Object.keys(
    jest.requireActual("../src/locales/extra").extraLocales
  )];
  langs.splice(0, langs.length, ...supported);
  let screen!: Renderer.ReactTestRenderer;
  try {
    await act(async () => {
      screen = Renderer.create(React.createElement(Settings));
    });
    const press = (prefix: string) => screen.root.findAll(node =>
      typeof node.props.onPress === "function" &&
      node.props.accessibilityLabel?.startsWith(prefix)
    )[0].props.onPress;
    await act(async () => press("language,")());
    const rows = () => new Set(screen.root.findByType(Sheet).findAll(node =>
      typeof node.props.accessibilityState?.selected === "boolean" &&
      node.props.accessibilityLabel?.includes(", ")
    ).map(node => node.props.accessibilityLabel));
    expect(rows().size).toBeGreaterThan(0);
    expect(rows().size).toBeLessThan(24);
    const search = (query: string) => screen.root.findAllByProps({
      accessibilityLabel: "LanguageSearch"
    })[0].props.onChangeText(query);
    const planned = languages.find(item => !supported.includes(item.code))!;
    await act(async () => search(planned.names.en));
    const pending = screen.root.findAll(node =>
      node.props.accessibilityLabel?.startsWith(planned.native + ",") &&
      typeof node.props.onPress === "function"
    )[0];
    expect(pending.props.disabled).toBe(true);
    await act(async () => pending.props.onPress());
    expect(changeLanguage).not.toHaveBeenCalled();
    await act(async () => search("no-language-found"));
    expect(rows().size).toBe(0);
    const last = languages.filter(item => supported.includes(item.code)).at(-1)!;
    await act(async () => search(last.names.en));
    await act(async () => press(last.native + ",")());
    expect(changeLanguage).toHaveBeenCalledWith(last.code);
  } finally {
    langs.splice(0, langs.length, ...original);
    if (screen) await act(async () => screen.unmount());
  }
});

test.each(["PrivacyPolicy", "LocalChordsLicenses", "LibraryBackup", "language"])(
  "a queued %s press cannot open a sheet over another tab",
  async (label) => {
    let screen!: Renderer.ReactTestRenderer;
    await act(async () => {
      screen = Renderer.create(React.createElement(Settings));
    });
    try {
      const press = screen.root.findAll(
        (node) =>
          typeof node.props.onPress === "function" &&
          node.props.accessibilityLabel?.split(",")[0] === label
      )[0].props.onPress;
      mockSettingsFocused = false;
      await act(async () => press());
      expect(screen.root.findAllByType(Sheet)).toHaveLength(0);
      mockSettingsFocused = true;
      await act(async () => press());
      expect(screen.root.findAllByType(Sheet)).toHaveLength(1);
    } finally {
      mockSettingsFocused = true;
      await act(async () => screen.unmount());
    }
  }
);

test.each(["closed", "reopened", "unmounted"])(
  "a late language tap from a %s sheet cannot persist a selection",
  async (scenario) => {
    let screen!: Renderer.ReactTestRenderer;
    await act(async () => {
      screen = Renderer.create(React.createElement(Settings));
    });
    const press = (label: string) =>
      screen.root.findAll(node =>
        typeof node.props.onPress === "function" &&
        node.props.accessibilityLabel?.startsWith(label)
      )[0].props.onPress;
    try {
      await act(async () => press("language,")());
      const late = press("русский,");
      if (scenario === "unmounted") await act(async () => screen.unmount());
      else await act(async () => screen.root.findByType(Sheet).props.onClose());
      if (scenario === "reopened") await act(async () => press("language,")());
      await act(async () => late());
      expect(changeLanguage).not.toHaveBeenCalled();
      if (scenario === "reopened") {
        await act(async () => press("polski,")());
        expect(changeLanguage).toHaveBeenCalledWith("pl");
      }
    } finally {
      if (scenario !== "unmounted") await act(async () => screen.unmount());
    }
  }
);

test.each(["double tap", "reopen", "retry"])(
  "a pending language selection belongs to its own sheet (%s)",
  async (action) => {
    let finish!: () => void;
    jest.mocked(changeLanguage).mockReturnValue(
      new Promise<void>((resolve) => {
        finish = resolve;
      })
    );
    let screen!: Renderer.ReactTestRenderer;
    await act(async () => {
      screen = Renderer.create(React.createElement(Settings));
    });
    const press = (label: string) =>
      screen.root.findAll(
        (node) =>
          typeof node.props.onPress === "function" &&
          node.props.accessibilityLabel?.startsWith(label)
      )[0].props.onPress;
    const alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
    try {
      await act(async () => press("language,")());
      const russian = press("русский,");
      const polish = press("polski,");
      if (action === "retry") {
        jest.mocked(changeLanguage).mockRejectedValueOnce(new Error("disk full"));
        await act(async () => polish());
        expect(alert).toHaveBeenCalledWith("ErrorSavingItem");
        expect(screen.root.findAllByType(Sheet)).toHaveLength(1);
        expect(changeLanguage).toHaveBeenCalledWith("pl");
        jest.mocked(changeLanguage).mockClear();
      }
      await act(async () => {
        void russian();
        if (action === "double tap") void polish();
      });
      expect(changeLanguage).toHaveBeenCalledTimes(1);
      expect(changeLanguage).toHaveBeenCalledWith("ru");
      if (action === "reopen") {
        await act(async () => screen.root.findByType(Sheet).props.onClose());
        await act(async () => press("language,")());
      }
      await act(async () => finish());
      expect(screen.root.findAllByType(Sheet)).toHaveLength(
        action === "reopen" ? 1 : 0
      );
      if (action === "reopen") {
        await act(async () => press("polski,")());
        expect(changeLanguage).toHaveBeenLastCalledWith("pl");
        expect(screen.root.findAllByType(Sheet)).toHaveLength(0);
      }
    } finally {
      alert.mockRestore();
      await act(async () => screen.unmount());
    }
  }
);

test.each([
  "Close", "Cancel", "RestoreConfirm", "disk full",
  "Close first", "Cancel first", "unmount first"
])("only an active backup preview can start a restore and closing stays blocked during it (%s)", async queued => {
  const alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
  jest.spyOn(console, "error").mockImplementation(() => {});
  const text = JSON.stringify({
    format: "freetune-library",
    version: 2,
    songs: [
      {
        title: "Imported",
        content: "[Am]Words",
        band_name: "",
        youtube_music: "",
        youtobe_lesson: ""
      }
    ]
  });
  jest.mocked(pick).mockResolvedValue([
    {
      ...fileMetadata,
      uri: "content://backup.json",
      name: "backup.json",
      size: 1000
    }
  ]);
  jest.mocked(keepLocalCopy).mockResolvedValue([
    {
      status: "success",
      localUri: "file:///backup.json",
      sourceUri: "content://backup.json"
    }
  ]);
  jest
    .mocked(FileSystem.stat)
    .mockResolvedValue({ size: 1000 } as Awaited<
      ReturnType<typeof FileSystem.stat>
    >);
  jest
    .mocked(FileSystem.readFile)
    .mockImplementation(async (_path, encoding) =>
      encoding === "base64"
        ? require("node:buffer").Buffer.from(text).toString("base64")
        : text
    );
  jest.mocked(FileSystem.unlink).mockResolvedValue(undefined);
  let screen!: Renderer.ReactTestRenderer;
  await act(async () => {
    screen = Renderer.create(React.createElement(Settings));
  });
  try {
    await act(async () =>
      screen.root
        .findAll(
          (node) =>
            typeof node.props.onPress === "function" &&
            node.findAll((child) => child.props.children === "LibraryBackup")
              .length > 0
        )[0]
        .props.onPress()
    );
    await act(async () => {
      screen.root
        .findAllByType(Action)
        .find((node) => node.props.label === "RestoreLibrary")!
        .props.onPress();
    });
    await act(async () => jest.advanceTimersByTimeAsync(50));
    let commit!: () => void;
    let rollback!: () => void;
    jest.mocked(db.transaction).mockImplementation((body, error, success) => {
      const tx: SQLTransaction = {
        executeSql: (_sql, _args, done) =>
          done?.(tx, {
            insertId: 1,
            rowsAffected: 1,
            rows: { length: 0, item: jest.fn() }
          })
      };
      body(tx);
      commit = () => success?.();
      rollback = () => error?.(Object.assign(new Error("disk full"), { code: 1 }));
    });
    const action = (label: string) => screen.root.findAllByType(Action)
      .find(node => node.props.label === label)!.props.onPress;
    const confirm = action("RestoreConfirm");
    if (queued.endsWith(" first")) {
      const transactions = jest.mocked(db.transaction).mock.calls.length;
      const dismiss = queued === "unmount first"
        ? () => screen.unmount()
        : action(queued.split(" ")[0]);
      await act(async () => { dismiss(); });
      await act(async () => { confirm(); commit?.(); });
      expect(db.transaction).toHaveBeenCalledTimes(transactions);
      expect(alert).not.toHaveBeenCalled();
      return;
    }
    const next = action(queued === "disk full" ? "Cancel" : queued);
    const transactions = jest.mocked(db.transaction).mock.calls.length;
    await act(async () => {
      confirm();
      next();
    });
    expect(db.transaction).toHaveBeenCalledTimes(transactions + 1);
    expect(screen.root.findAllByType(Sheet)).toHaveLength(1);
    expect(screen.root.findAllByType(Action).some(node => node.props.label === "Cancel")).toBe(true);
    await act(async () =>
      screen.root
        .findAllByType(Action)
        .find((node) => node.props.label === "Close")!
        .props.onPress()
    );
    expect(screen.root.findAllByType(Sheet)).toHaveLength(1);
    expect(alert).not.toHaveBeenCalled();
    if (queued === "disk full") {
      await act(async () => { rollback(); });
      expect(alert).toHaveBeenCalledWith("LibraryFileError", "LibraryFileErrorHint");
      expect(usePreferences.getState().songs).toEqual({});
      await act(async () => action("RestoreConfirm")());
      expect(db.transaction).toHaveBeenCalledTimes(transactions + 2);
    }
    await act(async () => commit());
    expect(alert).toHaveBeenCalledWith("RestoreDone", "RestoreResult");
    const completed = jest.mocked(db.transaction).mock.calls.length;
    await act(async () => { confirm(); });
    expect(db.transaction).toHaveBeenCalledTimes(completed);
    await act(async () =>
      screen.root
        .findAllByType(Action)
        .find((node) => node.props.label === "Close")!
        .props.onPress()
    );
    expect(screen.root.findAllByType(Sheet)).toHaveLength(0);
  } finally {
    await act(async () => screen.unmount());
    jest.restoreAllMocks();
  }
});

test("reopening an interrupted backup waits for the old temp file before exporting again", async () => {
  jest.mocked(getAllItems).mockResolvedValue([]);
  jest.mocked(FileSystem.unlink).mockResolvedValue(undefined);
  jest.mocked(FileSystem.stat).mockResolvedValue({
    size: 1000
  } as Awaited<ReturnType<typeof FileSystem.stat>>);
  jest.mocked(saveDocuments).mockResolvedValue([
    { uri: "content://backup/library.json", name: "library.json", error: null }
  ]);
  let finishWrite!: () => void;
  jest
    .mocked(FileSystem.writeFile)
    .mockResolvedValue(undefined)
    .mockReturnValueOnce(
      new Promise((resolve) => {
        finishWrite = resolve;
      })
    );
  const alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
  let screen!: Renderer.ReactTestRenderer;
  await act(async () => {
    screen = Renderer.create(React.createElement(Settings));
  });
  const open = () =>
    screen.root.findAll(
      (node) =>
        typeof node.props.onPress === "function" &&
        node.findAll((child) => child.props.children === "LibraryBackup").length > 0
    )[0].props.onPress();
  const action = (name: string) =>
    screen.root.findAllByType(Action).find((node) => node.props.label === name)!;
  try {
    await act(async () => open());
    await act(async () => action("ExportLibrary").props.onPress());
    expect(FileSystem.writeFile).toHaveBeenCalledTimes(1);
    await act(async () => action("Close").props.onPress());
    expect(screen.root.findAllByType(Sheet)).toHaveLength(0);
    await act(async () => open());
    const busy = action("FileLoading");
    expect(busy.props.disabled).toBe(true);
    await act(async () => busy.props.onPress());
    expect(FileSystem.writeFile).toHaveBeenCalledTimes(1);

    await act(async () => finishWrite());
    expect(saveDocuments).not.toHaveBeenCalled();
    expect(alert).not.toHaveBeenCalled();
    await act(async () => action("ExportLibrary").props.onPress());
    expect(FileSystem.writeFile).toHaveBeenCalledTimes(2);
    expect(saveDocuments).toHaveBeenCalledTimes(1);
    expect(alert).toHaveBeenCalledWith("BackupSaved");
  } finally {
    finishWrite?.();
    await act(async () => screen.unmount());
    alert.mockRestore();
  }
});

test("unchanged preferences do not notify screens or rewrite stored songs", async () => {
  const state = usePreferences.getState();
  state.updateSong(17, { tempo: 92, position: 125 });
  await flushPreferences();
  jest.mocked(db.transaction).mockClear();
  const snapshot = usePreferences.getState();
  const notify = jest.fn();
  const unsubscribe = usePreferences.subscribe(notify);
  try {
    snapshot.update({ tab: snapshot.tab, tuning: snapshot.tuning });
    snapshot.updateSong(17, { tempo: 92, position: 125 });
    snapshot.removeSong(99999);
    jest.runOnlyPendingTimers();
    await flushPreferences();
    expect(usePreferences.getState()).toBe(snapshot);
    expect(notify).not.toHaveBeenCalled();
    expect(db.transaction).not.toHaveBeenCalled();
  } finally {
    unsubscribe();
  }
});

function mockImportBytes(bytes: Uint8Array) {
  const data = require("node:buffer").Buffer.from(bytes);
  jest.mocked(pick).mockResolvedValue([
    {
      ...fileMetadata,
      uri: "content://large.txt",
      name: "large.txt",
      size: data.length
    }
  ]);
  jest.mocked(keepLocalCopy).mockResolvedValue([
    {
      status: "success",
      sourceUri: "content://large.txt",
      localUri: "file:///large.txt"
    }
  ]);
  jest.mocked(FileSystem.stat).mockResolvedValue({
    size: data.length
  } as Awaited<ReturnType<typeof FileSystem.stat>>);
  jest
    .mocked(FileSystem.readFile)
    .mockImplementation(async (_path, encoding) => data.toString(encoding));
  jest.mocked(FileSystem.unlink).mockResolvedValue(undefined);
}

test.each(["é", "€", "🎵"])(
  "UTF-8 validation preserves %s split across decode chunks",
  async (character) => {
    const source = "a".repeat(49151) + character + "\r\nПривіт";
    mockImportBytes(require("node:buffer").Buffer.from(source, "utf8"));
    const reading = readLibraryFile("song");
    await jest.advanceTimersByTimeAsync(50);
    await expect(reading).resolves.toEqual({
      text: source.replace("\r\n", "\n"),
      name: "large.txt"
    });
    expect(jest.getTimerCount()).toBe(0);
  }
);

test.each([
  [0xc2],
  [0xc2, 0x41],
  [0xe0, 0x80, 0x80],
  [0xed, 0xa0, 0x80],
  [0xf0, 0x80, 0x80, 0x80],
  [0xf4, 0x90, 0x80, 0x80]
])("invalid UTF-8 spanning decode chunks is rejected: %j", async (...tail) => {
  const bytes = require("node:buffer").Buffer.concat([
    require("node:buffer").Buffer.alloc(49151, 0x61),
    require("node:buffer").Buffer.from(tail)
  ]);
  mockImportBytes(bytes);
  const checked = expect(readLibraryFile("song")).rejects.toThrow(
    "FileEncodingError"
  );
  await jest.advanceTimersByTimeAsync(50);
  await checked;
  expect(FileSystem.unlink).toHaveBeenCalledWith("file:///large.txt");
  expect(
    jest.mocked(FileSystem.readFile).mock.calls.map((call) => call[1])
  ).toEqual(["base64"]);
});

test("cancellation interrupts CPU validation before the next file chunk", async () => {
  mockImportBytes(
    require("node:buffer").Buffer.from("a".repeat(200000), "utf8")
  );
  const controller = new AbortController();
  const reading = readLibraryFile("song", controller.signal).catch(
    (error) => error
  );
  for (let index = 0; index < 30; index++) await Promise.resolve();
  expect(jest.getTimerCount()).toBe(2);
  controller.abort();
  expect(await reading).toMatchObject({ code: "cancelled" });
  expect(
    jest.mocked(FileSystem.readFile).mock.calls.map((call) => call[1])
  ).toEqual(["base64"]);
  expect(FileSystem.unlink).toHaveBeenCalledWith("file:///large.txt");
  expect(jest.getTimerCount()).toBe(0);
});

test("startup reassembles out-of-order chunks and rejects a missing part without replacing the store", async () => {
  const rows = [
    { key: "song:12:0", value: '{"tempo":97}' },
    { key: "song:9:0", value: '{"tempo":' },
    ...Array.from({ length: 10 }, (_, i) => ({
      key: `song:9:${i + 1}`,
      value: i === 0 ? "134" : " "
    })),
    { key: "song:9:11", value: ',"favorite":true}' }
  ].sort((a, b) => (a.key < b.key ? -1 : 1));
  jest
    .mocked(getAllItems)
    .mockImplementation(async (query) =>
      query.parameters?.[1] === "song;" ? rows : []
    );
  await loadPreferences();
  const songs = usePreferences.getState().songs;
  expect(songs[9]).toMatchObject({ tempo: 134, favorite: true });
  expect(songs[12].tempo).toBe(97);
  rows.splice(rows.findIndex(({ key }) => key === "song:9:1"), 1);
  await expect(loadPreferences()).rejects.toThrow("PreferenceReadFailed");
  expect(usePreferences.getState().songs).toBe(songs);
  expect(usePreferences.getState().saveError).toBe(true);
});

test("waiting on SQLite does not cost an extra timer turn per page", async () => {
  let offset = 0;
  jest.mocked(getAllItems).mockImplementation(async (query) => {
    if (query.parameters?.[1] !== "song;") return [];
    jest.setSystemTime(Date.now() + 8);
    if (offset === 96) return [];
    return Array.from({ length: 32 }, () => ({
      key: `song:${100 + offset++}:0`,
      value: "{}"
    }));
  });
  await loadPreferences();
  expect(Object.keys(usePreferences.getState().songs)).toHaveLength(96);
});

test("legacy migration lets input run between slow serializations before its single transaction", async () => {
  const value = JSON.stringify({ songs: { 1: { capo: 2 }, 2: { capo: 3 } } });
  jest.mocked(getAllItems).mockImplementation(async (query) =>
    query.parameters?.[0] === "experience" ? [{ length: value.length, value }] : []
  );
  const scheduler = require("scheduler");
  const stringify = JSON.stringify;
  const events: string[] = [];
  const spy = jest.spyOn(JSON, "stringify").mockImplementation((song) => {
    if (song?.capo === 2) {
      events.push("first");
      scheduler.unstable_scheduleCallback(scheduler.unstable_UserBlockingPriority, () => {
        events.push("input");
      });
      jest.setSystemTime(Date.now() + 5);
    }
    if (song?.capo === 3) events.push("second");
    return stringify(song);
  });
  try {
    const reading = loadPreferences();
    await jest.advanceTimersByTimeAsync(50);
    await reading;
  } finally {
    spy.mockRestore();
  }
  expect(events).toEqual(["first", "input", "second"]);
  expect(db.transaction).toHaveBeenCalledTimes(1);
});

test("large startup preference loads yield without publishing a partial library", async () => {
  usePreferences.getState().updateSong(999, { tempo: 123 });
  await flushPreferences();
  const before = usePreferences.getState().songs;
  const rows = Array.from({ length: 64 }, (_, index) => ({
    key: `song:${index + 1}:0`,
    get value() {
      // Simulate an expensive row within a page, independent of query latency.
      if (index === 0) jest.setSystemTime(Date.now() + 5);
      return JSON.stringify({ tempo: 92, capo: index % 12 });
    }
  })).sort((a, b) => (a.key < b.key ? -1 : 1));
  jest
    .mocked(getAllItems)
    .mockImplementation(async (query) =>
      query.parameters?.[1] === "song;"
        ? rows
            .filter(({ key }) => key > String(query.parameters?.[0] ?? ""))
            .slice(0, query.limit)
        : []
    );
  const changed = jest.fn();
  const unsubscribe = usePreferences.subscribe(changed);
  let done = false;
  const reading = loadPreferences().then(() => {
    done = true;
  });
  try {
    for (let index = 0; index < 20; index++) await Promise.resolve();
    expect(done).toBe(false);
    expect(usePreferences.getState().songs).toBe(before);
    expect(changed).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(50);
    await reading;
    expect(Object.keys(usePreferences.getState().songs)).toHaveLength(64);
    expect(usePreferences.getState().songs[64]).toMatchObject({
      tempo: 92,
      capo: 3
    });
    expect(changed).toHaveBeenCalledTimes(1);
  } finally {
    unsubscribe();
  }
});

test("cancelling an export during a pending file write cleans up before opening a picker", async () => {
  const controller = new AbortController();
  let finishWrite!: () => void;
  jest.mocked(getAllItems).mockResolvedValue([]);
  jest.mocked(FileSystem.unlink).mockResolvedValue(undefined);
  jest.mocked(FileSystem.writeFile).mockReturnValueOnce(
    new Promise((resolve) => {
      finishWrite = resolve;
    })
  );
  const exporting = exportLibrary(controller.signal).catch((error) => error);
  await Promise.resolve();
  const path = jest.mocked(FileSystem.writeFile).mock.calls.at(-1)![0];
  controller.abort();
  finishWrite();
  expect(await exporting).toMatchObject({ code: "cancelled" });
  expect(saveDocuments).not.toHaveBeenCalled();
  expect(FileSystem.unlink).toHaveBeenCalledWith(path);
});

test("export normalizes stable preferences once and captures edits made while yielding", async () => {
  const songs = Array.from({ length: 32 }, (_, index) => ({
    id: index + 1,
    title: `Song ${index + 1} 🎵 Привіт`,
    content: "[Am]Words 世界",
    band_name: "Artist",
    youtube_music: "",
    youtobe_lesson: ""
  }));
  for (const song of songs)
    usePreferences
      .getState()
      .updateSong(song.id, { backupId: `song:${song.id}` });
  await flushPreferences();
  jest.mocked(db.transaction).mockClear();
  jest.mocked(getAllItems).mockResolvedValue(songs);
  jest.mocked(FileSystem.writeFile).mockResolvedValue(undefined);
  jest.mocked(FileSystem.stat).mockResolvedValue({
    size: 1000
  } as Awaited<ReturnType<typeof FileSystem.stat>>);
  jest.mocked(FileSystem.unlink).mockResolvedValue(undefined);
  jest.mocked(saveDocuments).mockResolvedValue([
    {
      uri: "content://backup/library.json",
      name: "library.json",
      error: null
    }
  ]);
  const normalize = jest.spyOn(
    require("../src/components/preferences"),
    "normalizeSongPreferences"
  );
  try {
    const exporting = exportLibrary();
    for (let index = 0; index < 20; index++) await Promise.resolve();
    expect(FileSystem.writeFile).not.toHaveBeenCalled();
    usePreferences.getState().updateSong(1, { tempo: 137 });
    await jest.advanceTimersByTimeAsync(50);
    await exporting;
    expect(normalize).toHaveBeenCalledTimes(33);
    const text = jest.mocked(FileSystem.writeFile).mock.calls[0][1];
    const exported = parseLibraryBackup(text);
    expect(exported).toHaveLength(32);
    expect(exported[0].preferences).toMatchObject({
      tempo: 137,
      backupId: "song:1"
    });
    expect(exported.map((song) => song.title)).toEqual(
      songs.map((song) => song.title)
    );
    expect(usePreferences.getState().songs[1].tempo).toBe(137);
    expect(db.transaction).not.toHaveBeenCalled();
  } finally {
    normalize.mockRestore();
  }
});

function largeBackup(version = 2) {
  return {
    format: "freetune-library",
    version,
    songs: Array.from({ length: 64 }, (_, index) => ({
      title: `Song ${index} Привіт 🎵`,
      content: "[Am]Words 世界",
      band_name: "Artist",
      youtube_music: "",
      youtobe_lesson: "",
      preferences: { tablature, cover, capo: index % 12 }
    }))
  };
}

test.each([1, 2])(
  "backup version %s rejects escaped lone surrogates before native text conversion",
  async (version) => {
    const source = largeBackup(version);
    source.songs.length = 1;
    const song = source.songs[0];
    for (const field of ["title", "content", "band_name", "youtube_music", "youtobe_lesson"] as const) {
      const original = song[field];
      for (const broken of ["\ud800", "\udfff"]) {
        song[field] = original + broken;
        const text = JSON.stringify(source);
        const reading = expect(parseLibraryBackupAsync(text)).rejects.toThrow("BackupInvalid");
        await jest.advanceTimersByTimeAsync(100);
        await reading;
        expect(() => parseLibraryBackup(text)).toThrow("BackupInvalid");
      }
      song[field] = original;
    }
    const escaped = JSON.stringify(source).replace("🎵", "\\ud83c\\udfb5");
    expect(parseLibraryBackup(escaped)[0].title).toBe(song.title);
  }
);

test.each([1, 2])(
  "cooperative backup validation preserves all version %s songs",
  async (version) => {
    const source = largeBackup(version);
    if (version === 1) source.songs[0].title = "Legacy ".repeat(200);
    const text = JSON.stringify(source);
    const expected = parseLibraryBackup(text);
    let completed = false;
    const reading = parseLibraryBackupAsync(text).then((songs) => {
      completed = true;
      return songs;
    });
    await Promise.resolve();
    expect(completed).toBe(false);
    await jest.advanceTimersByTimeAsync(100);
    await expect(reading).resolves.toEqual(expected);
    expect(jest.getTimerCount()).toBe(0);
  }
);

test("backup cancellation stops normalization before the remaining songs", async () => {
  const normalize = jest.spyOn(
    require("../src/components/preferences"),
    "normalizeSongPreferences"
  );
  const controller = new AbortController();
  const reading = parseLibraryBackupAsync(
    JSON.stringify(largeBackup()),
    controller.signal
  ).catch((error) => error);
  try {
    await jest.advanceTimersByTimeAsync(0);
    const count = normalize.mock.calls.length;
    expect(count).toBeGreaterThan(0);
    expect(count).toBeLessThan(64);
    controller.abort();
    expect(await reading).toMatchObject({ code: "cancelled" });
    expect(normalize).toHaveBeenCalledTimes(count);
    expect(jest.getTimerCount()).toBe(0);
    expect(db.transaction).not.toHaveBeenCalled();
  } finally {
    normalize.mockRestore();
  }
});

test("an invalid late backup song rejects the whole result after yielding", async () => {
  const source = largeBackup();
  source.songs[63].content = "";
  const reading = expect(
    parseLibraryBackupAsync(JSON.stringify(source))
  ).rejects.toThrow("BackupInvalid");
  await jest.advanceTimersByTimeAsync(100);
  await reading;
  expect(db.transaction).not.toHaveBeenCalled();
  expect(jest.getTimerCount()).toBe(0);
});

test("export serializes each song without a second whole-library JSON pass", async () => {
  const songs = largeBackup().songs.map((song, index) => ({
    ...song,
    id: index + 1
  }));
  for (const song of songs)
    usePreferences.getState().updateSong(song.id, {
      ...song.preferences,
      backupId: `song:${song.id}`
    });
  await flushPreferences();
  jest.mocked(getAllItems).mockResolvedValue(songs);
  jest.mocked(FileSystem.writeFile).mockResolvedValue(undefined);
  jest.mocked(FileSystem.stat).mockResolvedValue({
    size: 1000
  } as Awaited<ReturnType<typeof FileSystem.stat>>);
  jest.mocked(FileSystem.unlink).mockResolvedValue(undefined);
  jest
    .mocked(saveDocuments)
    .mockResolvedValue([
      { uri: "content://backup.json", name: "backup.json", error: null }
    ]);
  const stringify = jest.spyOn(JSON, "stringify");
  try {
    const exporting = exportLibrary();
    await jest.advanceTimersByTimeAsync(100);
    await exporting;
    expect(
      stringify.mock.calls.some(
        ([value]) => Array.isArray(value?.songs) && value.songs.length > 1
      )
    ).toBe(false);
    const text = jest.mocked(FileSystem.writeFile).mock.calls[0][1];
    const restored = parseLibraryBackup(text);
    expect(restored.map((song) => song.title)).toEqual(
      songs.map((song) => song.title)
    );
    expect(restored.every((song) => song.preferences.cover === cover)).toBe(
      true
    );
    expect(restored[63].preferences.tablature).toMatchObject(tablature);
    expect(text).toBe(JSON.stringify(JSON.parse(text)));
  } finally {
    stringify.mockRestore();
  }
});

test.each([
  ["D--UD--U-U-UDUD-", 2, "nine"],
  ["D-------D-----U---U-D---D---D-DU", 4, "nine-alt"]
])(
  "preserves the selected nine-stroke variant when loading %s",
  (strum, division, id) => {
    const loaded = normalizeSongPreferences({
      strum,
      strumDivision: division,
      strumPreset: "nine"
    });
    expect(loaded).toMatchObject({
      strum,
      strumDivision: division,
      strumPreset: id
    });
  }
);

test("a saved recognition draft retains fractional tempo and a slash bass", () => {
  const timing = { tempo: 207.25, cues: [{ chord: "D/F#", beats: 2 }] };
  const saved = normalizeSongPreferences({
    tempo: timing.tempo,
    chordTiming: timing
  });
  expect(saved.tempo).toBe(timing.tempo);
  expect(saved.chordTiming).toEqual(timing);
});
