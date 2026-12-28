import initialValues from "../src/screens/create-song-chords/formik/initial-values";
import { NativeModules, Platform } from "react-native";
import { db } from "../src/components/database";
import { getAllItems } from "../src/components/database/crud";
import {
  localChordDraft,
  recognizeLocalSong
} from "../src/components/local-song-chords";
import { loadPreferences, usePreferences } from "../src/components/preferences";
import { performanceAudio } from "../src/components/performance-audio";
import { TablatureTransport } from "../src/screens/play/use-tablature";
import submit from "../src/screens/create-song-chords/formik/on-sabmit";
import type { SQLTransaction } from "react-native-sqlite-2";
jest.mock("../src/components/database", () => ({
  db: { transaction: jest.fn() }
}));
jest.mock("../src/components/database/crud", () => ({
  getAllItems: jest.fn()
}));
jest.mock("../src/locales", () => ({ t: String }));
jest.mock("../src/components/guitar-audio", () => ({
  ...jest.requireActual("../src/components/guitar-audio"),
  warmGuitar: jest.fn().mockResolvedValue(undefined)
}));
jest.mock("../src/components/performance-audio", () => ({
  performanceAudio: {
    guitarString: jest.fn(),
    stopGuitarString: jest.fn(),
    stopMetronomeBeats: jest.fn(),
    cancelScoreNotes: jest.fn(),
    prepareGuitar: jest.fn(),
    releaseScoreString: jest.fn(),
    prepareGuitarHaptics: jest.fn()
  }
}));
test("unmetered audio survives submit, teardown, load and actual transport scheduling", async () => {
  const starts = [0.25, 2.375, 4, 5.125];
  const raw = {
    engine: "chroma-v2",
    duration: 7,
    tempo: null,
    segments: [],
    noteEventsVersion: 1,
    noteEvents: starts.map((start, i) => ({
      start,
      end: start + 0.3,
      midi: 45 + i,
      noteEvidence: 0.9,
      onsetEvidence: 0.92
    }))
  };
  jest.replaceProperty(Platform, "OS", "ios");
  NativeModules.LocalMusicPicker = {
    pickSong: async () => ({
      token: "owned",
      uri: "file:///local",
      artist: "",
      title: "Untitled"
    }),
    releaseSong: jest.fn()
  };
  NativeModules.OfflineChordAnalysis = { analyzeFile: async () => raw };
  const rows: { key: string; value: string }[] = [];
  jest.mocked(db.transaction).mockImplementation((body, _error, done) => {
    const tx: SQLTransaction = {
      executeSql: (sql, args, cb) => {
        if (
          sql.includes("INSERT OR REPLACE INTO settings") &&
          args?.[0]?.toString().startsWith("song:")
        )
          rows.push({ key: String(args[0]), value: String(args[1]) });
        cb?.(tx, {
          insertId: 7,
          rowsAffected: 1,
          rows: { length: 0, item: jest.fn() }
        });
      }
    };
    body(tx);
    done?.();
  });
  jest
    .mocked(getAllItems)
    .mockImplementation(async ({ filters, parameters, limit }) =>
      filters === "key > ? AND key < ?"
        ? rows
            .filter(({ key }) => key > String(parameters?.[0]) && key < String(parameters?.[1]))
            .slice(0, limit)
        : []
    );
  const result = await recognizeLocalSong(() => {});
  expect(result.tempo).toBeUndefined();
  expect(result.tablature?.unmetered).toBe(true);
  const draft = { ...initialValues, ...localChordDraft(result, "Untitled") };
  expect(
    await submit({} as Parameters<typeof submit>[0], draft, {
      replace: jest.fn()
    })
  ).toBe(true);
  expect(rows).toHaveLength(1);
  usePreferences.setState({ songs: {} });
  await loadPreferences();
  const saved = usePreferences.getState().songs[7];
  expect(saved.tablature).toEqual(result.tablature);
  jest.useFakeTimers();
  const transport = new TablatureTransport(jest.fn());
  try {
    transport.setActive(true);
    expect(
      transport.replaceTab({ ...saved.tablature!, tempo: saved.tempo })
    ).toBe(true);
    const times: number[] = [],
      begin = performance.now();
    jest.mocked(performanceAudio.guitarString).mockImplementation(() => {
      times.push(performance.now() - begin);
    });
    await transport.play();
    await jest.advanceTimersByTimeAsync(7100);
    expect(times).toHaveLength(starts.length);
    expect(times.map((t) => Math.round(t))).toEqual(
      starts.map((s) => s * 1000)
    );
  } finally {
    transport.setActive(false);
    jest.useRealTimers();
    jest.restoreAllMocks();
    delete NativeModules.LocalMusicPicker;
    delete NativeModules.OfflineChordAnalysis;
  }
});

test("legacy song defaults cannot override a clock, while an explicit tab edit survives", () => {
  const { normalizeSongPreferences } = require("../src/components/preferences");
  const { songPlaybackTab } = require("../src/components/tablature");
  const tab = {
    version: 3,
    tempo: 60,
    unmetered: true,
    beatsPerBar: 4,
    barCount: 2,
    notes: []
  };
  const legacy = normalizeSongPreferences({ tablature: tab, tempo: 80 });
  expect(legacy.tempo).toBe(60);
  expect(songPlaybackTab(legacy.tablature, 80).tempo).toBe(60);
  expect(
    normalizeSongPreferences({ tablature: { ...tab, tempo: 92 }, tempo: 92 })
      .tempo
  ).toBe(92);
  expect(songPlaybackTab({ ...tab, unmetered: false }, 80).tempo).toBe(80);
});
