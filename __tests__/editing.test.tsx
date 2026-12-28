import { db } from "../src/components/database";
import type { SQLTransaction } from "react-native-sqlite-2";
import React from "react";
import Renderer, { act } from "react-test-renderer";
import {
  TextInput,
  TouchableOpacity,
  FlatList,
  VirtualizedList,
  ScrollView,
  Text,
  AppState,
  NativeModules,
  PixelRatio,
  Alert,
  Platform,
  StyleSheet,
  type AppStateStatus
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import Song from "../src/screens/song";
import { sourceSong } from "../src/components/song-autofill/source-metadata";
import * as songLyrics from "../src/components/song-autofill/lyrics";
import { TablatureBar } from "../src/screens/play/tablature-panel";
import {
  emptyTablature,
  isTablaturePreview,
  tabBarTicks,
  type Tablature,
  tablatureText
} from "../src/components/tablature";
import Editor from "../src/screens/create-song-chords";
import Menu from "../src/screens/song/header-modal";
import SongRecorder from "../src/screens/song/recorder";
import SongTabStrip from "../src/screens/song/tab-strip";
import {
  Action,
  Sheet,
  SongTools,
  RhythmGrid,
  SongPlayback,
  ChordSheet
} from "../src/screens/song/tools";
import {
  defaultSongPreferences,
  usePreferences
} from "../src/components/preferences";
import { WebView } from "react-native-webview";
import { rhythms } from "../src/screens/song/rhythms";
jest.mock("react-native/Libraries/Components/Switch/Switch", () => ({
  __esModule: true,
  default: "Switch"
}));
import {
  performanceAudio,
  PerformanceEvent
} from "../src/components/performance-audio";
import * as crud from "../src/components/database/crud";
import * as acousticPlayer from "../src/components/acoustic-player";
import * as acousticInstrument from "../src/components/acoustic-instrument";
import { chordsAboveLyrics } from "../src/screens/song/chords";
import { Formik, FormikProps } from "formik";
import onSubmit from "../src/screens/create-song-chords/formik/on-sabmit";
import initialSong from "../src/screens/create-song-chords/formik/initial-values";
jest.mock("../src/screens/tuner", () => () => null);
jest.mock("../src/screens/tuner/MicrophoneStream", () => ({
  setKeepAwake: jest.fn()
}));
jest.mock("../src/components/database", () => ({
  db: { transaction: jest.fn() }
}));
jest.mock("../src/components/database/crud", () => ({
  getAllItems: jest.fn(),
  createItem: jest.fn(),
  updateItem: jest.fn()
}));
jest.mock("react-i18next", () => ({
  useTranslation: () => ({ t: String, i18n: { language: "en" } })
}));
jest.mock("../src/locales", () => ({ t: String }));
let mockSongFocused = true;
const mockOpenTabs = jest.fn();
jest.mock("@react-navigation/native", () => ({
  useNavigation: () => ({
    setParams: jest.fn(),
    replace: jest.fn(),
    popTo: mockOpenTabs
  }),
  usePreventRemove: jest.fn(),
  useIsFocused: () => mockSongFocused,
  useRoute: () => ({ params: { id: "1" } }),
  useFocusEffect: (callback: () => void) =>
    require("react").useEffect(callback, [callback])
}));
jest.mock("react-native-safe-area-context", () => ({
  SafeAreaProvider: require("react-native").View,
  SafeAreaView: require("react-native").View,
  useSafeAreaInsets: jest.fn(() => ({ top: 0, bottom: 0, left: 0, right: 0 }))
}));
jest.mock("../src/screens/create-song-chords", () => () => null);
jest.mock("../src/screens/song/header-modal", () => () => null);
jest.mock(
  "../src/components/header",
  () =>
    ({ children }: { children: React.ReactNode }) =>
      children
);
test("song field validation preserves Yup errors without traversing the imported score", async () => {
  const {
    songFormValidator,
    validationSchema
  } = require("../src/screens/create-song-chords/formik/validation-schema");
  const form = { ...initialSong, title: "Title", content: "[Am]Words" };
  const validate = songFormValidator(String, form);
  const { validateYupSchema, yupToFormErrors } = require("formik");
  const original = validationSchema(String, form);
  for (const fields of [
    form,
    {
      ...form,
      title: " ",
      content: "",
      fk_band: { ...form.fk_band, name: "a".repeat(1001) }
    },
    { ...form, youtube_music: "wrong", youtobe_lesson: "invalid" }
  ]) {
    const expected = await validateYupSchema(fields, original).then(
      () => ({}),
      yupToFormErrors
    );
    const arranged = {
      ...fields,
      get tablature(): never {
        throw new Error("Score walked during field validation");
      }
    };
    expect(await validate(arranged)).toEqual(expected);
  }
});

function mockSongSave(id: number) {
  const writes: string[] = [];
  jest.mocked(db.transaction).mockImplementation((body, _error, success) => {
    const tx: SQLTransaction = {
      executeSql: (sql, _args, done) => {
        writes.push(String(sql));
        done?.(tx, {
          insertId: id,
          rowsAffected: 1,
          rows: { length: 0, item: jest.fn() }
        });
      }
    };
    body(tx);
    success?.();
  });
  return writes;
}
let screen: Renderer.ReactTestRenderer | undefined;
function textContent(children: React.ReactNode): string {
  return React.Children.toArray(children)
    .map((child) =>
      React.isValidElement<{ children?: React.ReactNode }>(child)
        ? textContent(child.props.children)
        : String(child)
    )
    .join("");
}

test("song read failure offers retry and preserves the saved song preferences", async () => {
  const {
    usePreferences,
    flushPreferences
  } = require("../src/components/preferences");
  mockSongSave(1);
  const saved = { ...defaultSongPreferences, favorite: true, tempo: 120 };
  usePreferences.setState({ songs: { 1: saved } });
  jest.spyOn(console, "error").mockImplementation(() => {});
  jest
    .mocked(crud.getAllItems)
    .mockRejectedValueOnce(new Error("database busy"))
    .mockResolvedValueOnce([
      { id: 1, title: "Saved song", content: "[Am]Words" }
    ]);
  await act(async () => {
    screen = Renderer.create(<Song />);
  });
  expect(usePreferences.getState().songs[1]).toEqual(saved);
  const retry = screen!.root
    .findAllByType(Action)
    .find((node) => node.props.label === "Retry");
  expect(retry).toBeDefined();
  await act(async () => retry!.props.onPress());
  expect(crud.getAllItems).toHaveBeenCalledTimes(2);
  expect(screen!.root.findAllByType(Menu)[0].props.disabled).toBe(false);
  expect(usePreferences.getState().songs[1]).toMatchObject({
    favorite: true,
    tempo: 120
  });
  await flushPreferences();
});

test.each([1, 160])(
  "song reading clears both landscape cutouts with %i rows",
  async (rows) => {
    jest
      .mocked(useSafeAreaInsets)
      .mockReturnValue({ top: 0, bottom: 21, left: 44, right: 44 });
    mockSongSave(1);
    jest.mocked(crud.getAllItems).mockResolvedValue([
      {
        id: 1,
        title: "Landscape",
        content: "[Am]Original words\n".repeat(rows)
      }
    ]);
    await act(async () => {
      screen = Renderer.create(<Song />);
    });
    const reader =
      screen!.root.findAllByType(FlatList)[0] ??
      screen!.root
        .findAllByType(ScrollView)
        .find((node) => node.props.contentContainerStyle);
    const style = StyleSheet.flatten(reader!.props.contentContainerStyle);
    expect(style.paddingLeft).toBeGreaterThanOrEqual(64);
    expect(style.paddingRight).toBeGreaterThanOrEqual(64);
  }
);

test("a missing song is distinguished from a failed read", async () => {
  jest.mocked(crud.getAllItems).mockResolvedValue([]);
  await act(async () => {
    screen = Renderer.create(<Song />);
  });
  expect(
    screen!.root
      .findAllByType(Text)
      .some((node) => node.props.children === "SongNotFound")
  ).toBe(true);
  expect(
    screen!.root
      .findAllByType(Action)
      .some((node) => node.props.label === "Retry")
  ).toBe(false);
});

test.each([
  ["Words only", "NoSongChords"],
  ["Am C6/9 G\nWords", "NoFingering"]
])("unplayable accompaniment releases the song controls for %s", async (content, reason) => {
  jest.useFakeTimers();
  mockSongSave(1);
  const alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
  usePreferences.setState({
    songs: { 1: { ...defaultSongPreferences, strum: "D-D-D-D-" } }
  });
  jest.mocked(crud.getAllItems).mockResolvedValue([{ id: 1, title: "Song", content }]);
  await act(async () => { screen = Renderer.create(<Song />); });
  const action = () => screen!.root.findAllByType(Action)
    .find(node => node.props.label === "SongAccompaniment")!;
  for (let i = 1; i <= 2; i++) {
    await act(async () => action().props.onPress());
    expect(screen!.root.findAllByType(WebView)).toHaveLength(0);
    expect(action().props.accessibilityLabel).toBe("SongAccompaniment");
    expect(screen!.root.findAllByType(SongPlayback)).toHaveLength(0);
    expect(alert).toHaveBeenCalledTimes(i);
    expect(alert.mock.lastCall?.[0]).toContain(reason);
    if (reason === "NoFingering") expect(alert.mock.lastCall?.join(" ")).toContain("C6/9");
  }
});

test("disabled line autoplay selects a position and the note button starts there", async () => {
  jest.useFakeTimers();
  const { usePreferences } = require("../src/components/preferences");
  mockSongSave(1);
  usePreferences.setState({
    songs: {
      1: {
        ...defaultSongPreferences,
        playOnLineSelect: false,
        strum: "D-D-D-D-"
      }
    }
  });
  jest.mocked(crud.getAllItems).mockResolvedValue([
    {
      id: 1,
      title: "Selection",
      content: "[Am]First line\n\n\n[C]Second line"
    }
  ]);
  await act(async () => {
    screen = Renderer.create(<Song />);
  });
  const rows = screen!.root
    .findAllByType(Text)
    .filter(
      (node) =>
        node.props.testID === "song-lyric-row" &&
        node.props.accessibilityHint === "SongSelectPlaybackLine"
    );
  await act(async () => rows[1].props.onPress());
  expect(screen!.root.findAllByType(SongPlayback)).toHaveLength(0);
  expect(
    screen!.root
      .findByProps({ testID: "song-playback-cursor" })
      .parent?.findAll((node) => node.children.includes("Second line")).length
  ).toBeGreaterThan(0);
  await act(async () =>
    screen!.root
      .findAllByType(Action)
      .find((node) => node.props.accessibilityLabel === "SongAccompaniment")!
      .props.onPress()
  );
  expect(screen!.root.findByType(SongPlayback).props.startIndex).toBe(1);
});

test.each([false, true])(
  "stored source tabs load as accompaniment and preserve custom score=%s",
  async (custom) => {
    jest.useFakeTimers();
    const {
      usePreferences,
      flushPreferences
    } = require("../src/components/preferences");
    mockSongSave(1);
    const {
      sourceSong
    } = require("../src/components/song-autofill/source-metadata");
    const content = [
      "E|---------0-",
      "B|-------0---",
      "G|-----0-----",
      "D|---2-------",
      "A|--2--------",
      "E|-0---------",
      "[Em]Example words for this song"
    ].join("\n");
    const original = sourceSong(content).tablature;
    const edited = {
      ...original,
      notes: original.notes.map((note: { fret: number }) => ({
        ...note,
        fret: 7
      }))
    };
    usePreferences.setState({
      songs: {
        1: {
          ...defaultSongPreferences,
          ...(custom ? { tablature: edited } : {})
        }
      }
    });
    jest
      .mocked(crud.getAllItems)
      .mockResolvedValue([{ id: 1, title: "Imported", content }]);
    await act(async () => {
      screen = Renderer.create(<Song />);
    });
    expect(JSON.stringify(screen!.toJSON()).includes("E|-")).toBe(false);
    expect(usePreferences.getState().songs[1].tablature).toEqual(
      custom ? edited : original
    );
    expect(
      screen!.root
        .findAllByType(Action)
        .some((node) => node.props.label === "TabEditSongScore")
    ).toBe(false);
    await act(async () =>
      screen!.root
        .findAllByType(Action)
        .find((node) => node.props.accessibilityLabel === "SongTools")!
        .props.onPress()
    );
    await act(async () =>
      screen!.root
        .findAll(
          (node) =>
            node.props.accessibilityRole === "tab" &&
            node
              .findAllByType(Text)
              .some(
                (text) => text.props.children === "SongAccompanimentSettings"
              )
        )[0]
        .props.onPress()
    );
    expect(
      screen!.root
        .findAllByType(Action)
        .some((node) => node.props.label === "TabEditSongScore")
    ).toBe(true);
    await flushPreferences();
  }
);

const sourceChart = [
  "E|-[Em]--------0-",
  "B|-------0---",
  "G|-----0-----",
  "D|---2-------",
  "A|--2--------",
  "E|-0---------",
  "[Verse]",
  "[Em]Example words [A]for this song"
].join("\n");
test.each([
  ["raw", "tempo"],
  ["cleaned", "tempo"],
  ["raw", "tuning"],
  ["cleaned", "chords"],
  ["raw", "unchanged"],
  ["cleaned", "unchanged"],
  ["raw", "no source marker"]
] as const)(
  "opening a song with %s text only upgrades unedited tabs (%s)",
  async (kind, change) => {
    jest.useFakeTimers();
    const writes = mockSongSave(1);
    const original = sourceSong(sourceChart, 80, false);
    expect(original.tablature?.notes.length).toBeGreaterThan(0);
    const expanded = sourceSong(sourceChart, 80).tablature!;
    expect(expanded.chords?.length).toBeGreaterThan(0);
    const edited: Tablature = { ...original.tablature! };
    if (change === "tempo") edited.tempo = 117;
    if (change === "tuning") edited.tuning = [38, 45, 50, 55, 59, 64];
    if (change === "chords") edited.chords = [{ name: "C", tick: 0 }];
    if (change === "no source marker") delete edited.sourceText;
    usePreferences.setState({
      songs: { 1: { ...defaultSongPreferences, tempo: 80, tablature: edited } }
    });
    jest.mocked(crud.getAllItems).mockResolvedValue([
      {
        id: 1,
        title: "Imported",
        content: kind === "raw" ? sourceChart : original.content
      }
    ]);
    await act(async () => {
      screen = Renderer.create(<Song />);
    });
    const upgrade = change === "unchanged" || change === "no source marker";
    expect(usePreferences.getState().songs[1].tablature).toEqual(
      upgrade ? expanded : edited
    );
    if (!upgrade)
      expect(writes.some((sql) => sql.startsWith("UPDATE songs"))).toBe(false);
  }
);

test.each([
  "[Em]Example [A]words for this song",
  "[Em]Example words\n[A]for this song",
  "\n[Em]Example words [A]for this song"
])(
  "automatic arrangement refresh preserves manual lyric layout: %s",
  async (line) => {
    jest.useFakeTimers();
    const writes = mockSongSave(1);
    const original = sourceSong(sourceChart, 80, false);
    const content = original.content.replace(
      "[Em]Example words [A]for this song",
      line
    );
    expect(content).not.toBe(original.content);
    usePreferences.setState({
      songs: { 1: { ...defaultSongPreferences, tablature: original.tablature } }
    });
    jest
      .mocked(crud.getAllItems)
      .mockResolvedValue([{ id: 1, title: "Imported", content }]);
    await act(async () => {
      screen = Renderer.create(<Song />);
    });
    expect(writes.some((sql) => sql.startsWith("UPDATE songs"))).toBe(false);
    expect(usePreferences.getState().songs[1].tablature).toEqual(
      original.tablature
    );
  }
);

test.each(["unchanged", "edit", "unmount"])(
  "a delayed provider response only upgrades the original open score (%s)",
  async (action) => {
    jest.useFakeTimers();
    jest.replaceProperty(Platform, "OS", "android");
    const writes = mockSongSave(1);
    const original = sourceSong(sourceChart, 80, false);
    const tab: Tablature = { ...original.tablature! };
    delete tab.sourceText;
    const url = "https://www.guitaretab.com/a/artist/123.html";
    usePreferences.setState({
      songs: {
        1: {
          ...defaultSongPreferences,
          tablature: tab,
          contentSource: { name: "GuitareTab", url }
        }
      }
    });
    jest.mocked(crud.getAllItems).mockResolvedValue([
      {
        id: 1,
        title: "Imported",
        content: original.content.replace(/\n/g, "\r\n")
      }
    ]);
    let finish!: (options: songLyrics.LyricsOption[]) => void;
    const lookup = jest
      .spyOn(songLyrics, "lookupChordPage")
      .mockReturnValueOnce(
        new Promise((resolve) => {
          finish = resolve;
        })
      );
    await act(async () => {
      screen = Renderer.create(<Song />);
    });
    expect(lookup).toHaveBeenCalledTimes(1);
    if (action === "edit")
      await act(async () =>
        usePreferences.getState().updateSong(1, {
          tablature: { ...tab, tempo: 117 }
        })
      );
    if (action === "unmount") {
      await act(async () => screen!.unmount());
      screen = undefined;
      expect(lookup.mock.calls[0][3]?.aborted).toBe(true);
    }
    await act(async () =>
      finish([
        {
          id: 1,
          title: "Imported",
          artist: "Artist",
          album: "",
          duration: null,
          source: "GuitareTab",
          url,
          content: sourceChart
        }
      ])
    );
    expect(writes.some((sql) => sql.startsWith("UPDATE songs"))).toBe(
      action === "unchanged"
    );
    expect(usePreferences.getState().songs[1].tablature).toEqual(
      action === "unchanged"
        ? sourceSong(sourceChart, 80).tablature
        : action === "edit"
          ? { ...tab, tempo: 117 }
          : tab
    );
  }
);

test.each([400000, 400001])(
  "automatic arrangement refresh keeps legacy songs exportable (expanded size %i)",
  async (size) => {
    jest.useFakeTimers();
    const writes = mockSongSave(1);
    const original = sourceSong(sourceChart, 80, false);
    const expanded = sourceSong(sourceChart, 80);
    expect(expanded.content.length).toBeGreaterThan(original.content.length);
    const title = "Imported";
    const row = {
      id: 1,
      title,
      content: original.content,
      band_name: "",
      youtube_music: "x".repeat(size - title.length - expanded.content.length),
      youtobe_lesson: ""
    };
    const { parseLibraryBackup } = require("../src/components/library-files");
    const parse = (content: string) =>
      parseLibraryBackup(
        JSON.stringify({
          format: "freetune-library",
          version: 1,
          songs: [{ ...row, content }]
        })
      );
    expect(parse(row.content)).toHaveLength(1);
    if (size > 400000)
      expect(() => parse(expanded.content)).toThrow("BackupInvalid");
    else expect(parse(expanded.content)).toHaveLength(1);
    usePreferences.setState({
      songs: { 1: { ...defaultSongPreferences, tablature: original.tablature } }
    });
    jest.mocked(crud.getAllItems).mockResolvedValue([row]);
    await act(async () => {
      screen = Renderer.create(<Song />);
    });
    expect(writes.some((sql) => sql.startsWith("UPDATE songs"))).toBe(
      size <= 400000
    );
    expect(usePreferences.getState().songs[1].tablature).toEqual(
      size <= 400000 ? expanded.tablature : original.tablature
    );
  }
);

test.each(["edit", "unmount"])(
  "a source refresh commits text and score together during %s",
  async (action) => {
    jest.useFakeTimers();
    const writes = mockSongSave(1);
    const transaction = jest.mocked(db.transaction).getMockImplementation()!;
    let commit: (() => void) | undefined;
    let refresh: string[] = [];
    jest.mocked(db.transaction).mockImplementation((body, failure, success) => {
      const start = writes.length;
      transaction(body, failure, () => {
        const batch = writes.slice(start);
        if (batch.some((sql) => sql.startsWith("UPDATE songs"))) {
          refresh = batch;
          commit = success;
        } else success?.();
      });
    });
    const original = sourceSong(sourceChart, 80, false);
    usePreferences.setState({
      songs: { 1: { ...defaultSongPreferences, tablature: original.tablature } }
    });
    jest
      .mocked(crud.getAllItems)
      .mockResolvedValue([
        { id: 1, title: "Imported", content: original.content }
      ]);
    await act(async () => {
      screen = Renderer.create(<Song />);
    });
    expect(commit).toBeDefined();
    const edited = { ...original.tablature!, tempo: 117 };
    await act(async () => {
      if (action === "edit")
        usePreferences.getState().updateSong(1, { tablature: edited });
      else {
        screen!.unmount();
        screen = undefined;
      }
    });
    await act(async () => {
      commit!();
    });
    expect(usePreferences.getState().songs[1].tablature).toEqual(
      action === "edit" ? edited : sourceSong(sourceChart, 80).tablature
    );
    expect(refresh.some((sql) => sql.includes("INTO settings"))).toBe(true);
  }
);

test("a preference edit after the song SQL write wins over stale recognition metadata", async () => {
  const {
    usePreferences,
    flushPreferences
  } = require("../src/components/preferences");
  jest.spyOn(Alert, "alert").mockImplementation(() => {});
  usePreferences.setState({
    songs: { 17: { ...defaultSongPreferences, tempo: 80 } }
  });
  let commit: (() => void) | undefined;
  jest.mocked(db.transaction).mockImplementation((body, _error, success) => {
    const tx: SQLTransaction = {
      executeSql: (sql, args, done) =>
        done?.(tx, {
          insertId: 17,
          rowsAffected: 1,
          rows: { length: 0, item: jest.fn() }
        })
    };
    body(tx);
    commit = success;
  });
  const pending = onSubmit(
    {} as FormikProps<typeof initialSong>,
    {
      ...initialSong,
      id: 17,
      title: "Title",
      content: "Am\nWords",
      tempo: 100
    },
    { replace: jest.fn() }
  );
  for (let i = 0; i < 15; i++) await Promise.resolve();
  usePreferences.getState().updateSong(17, { tempo: 140 });
  commit?.();
  expect(await pending).toBe(true);
  expect(usePreferences.getState().songs[17].tempo).toBe(140);
  commit?.();
  await flushPreferences();
});

test.each(["title", "content"] as const)(
  "raw %s whitespace counts toward the storage limit",
  async (key) => {
    const {
      validationSchema
    } = require("../src/screens/create-song-chords/formik/validation-schema");
    const { songFieldLimits } = require("../src/@interfaces");
    const values = {
      ...initialSong,
      title: "Title",
      content: "  Am\n  Words\n",
      [key]: "\n".repeat(songFieldLimits[key]) + "Words"
    };
    expect(await validationSchema(String).isValid(values)).toBe(false);
  }
);

test("padded oversized content is rejected before opening a save transaction", async () => {
  const writes = mockSongSave(91);
  const error = jest.spyOn(console, "error").mockImplementation(() => {});
  const values = {
    ...initialSong,
    title: "Padded",
    content: "\n".repeat(2100000) + "Words"
  };
  try {
    const saved = await onSubmit(
      {} as FormikProps<typeof initialSong>,
      values,
      { replace: jest.fn() }
    );
    expect(saved).toBe(false);
    expect(writes.length).toBe(0);
  } finally {
    error.mockRestore();
  }
});

test("legacy field compatibility does not bypass the raw aggregate budget", async () => {
  const {
    validationSchema
  } = require("../src/screens/create-song-chords/formik/validation-schema");
  const original = {
    ...initialSong,
    id: 1,
    title: " ".repeat(270000) + "Title",
    content: "Words"
  };
  expect(await validationSchema(String, original).isValid(original)).toBe(true);
  expect(
    await validationSchema(String, original).isValid({
      ...original,
      content: "\n".repeat(150000) + "Words"
    })
  ).toBe(false);
});

test("an early edit action cannot strand a pending song load", async () => {
  let finish!: (rows: { id: number; title: string; content: string }[]) => void;
  jest.mocked(crud.getAllItems).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      })
  );
  await act(async () => {
    screen = Renderer.create(<Song />);
  });
  await act(async () => screen!.root.findByType(Menu).props.setIsEdit(true));
  await act(async () =>
    finish([{ id: 1, title: "Loaded", content: "Am\nWords" }])
  );
  expect(JSON.stringify(screen!.toJSON()).includes("LoadingSong")).toBe(false);
  await act(async () => screen!.root.findByType(Menu).props.setIsEdit(true));
  expect(screen!.root.findAllByType(Editor).length).toBe(1);
});

test("plain lyrics outside playback skip layout tracking and keep blank lines", async () => {
  jest.mocked(crud.getAllItems).mockResolvedValue([
    { id: 1, title: "Reading", content: "Opening words\n\nNext line" }
  ]);
  await act(async () => {
    screen = Renderer.create(<Song />);
  });
  const rows = screen!.root.findAllByType(Text)
    .filter(row => row.props.testID === "song-lyric-row");
  expect(rows.map(row => textContent(row.props.children))).toEqual([
    "Opening words", " ", "Next line"
  ]);
  expect(rows.every(row => !row.props.onLayout && !row.props.onPress)).toBe(true);
});

test("multi-screen lyrics keep the full text without mounting every line", async () => {
  const lines = Array.from({ length: 180 }, (_, i) => `Reading line ${i}`);
  jest.mocked(crud.getAllItems).mockResolvedValue([
    { id: 1, title: "Reading", content: lines.join("\n") }
  ]);
  await act(async () => {
    screen = Renderer.create(<Song />);
  });
  const list = screen!.root.findByType(FlatList);
  expect(list.props.data.map(([row]: [{ line: string }]) => row.line)).toEqual(lines);
  expect(list.props.initialNumToRender).toBeLessThan(lines.length);
});

test("independent chord runs produce bounded virtualized items", async () => {
  jest.useFakeTimers();
  require("../src/components/preferences")
    .usePreferences.getState()
    .updateSong(1, { transpose: 0, capo: 0 });
  jest.mocked(crud.getAllItems).mockResolvedValue([
    {
      id: 1,
      title: "Many chords",
      content: "C\n".repeat(3000) + "Final words"
    }
  ]);
  await act(async () => {
    screen = Renderer.create(<Song />);
  });
  const blocks: { line: string; onlyChords: boolean }[][] =
    screen!.root.findByType(FlatList).props.data;
  expect(Math.max(...blocks.map((block) => block.length))).toBeLessThanOrEqual(
    9
  );
  expect(
    blocks.flatMap((block) => block).filter((row) => row.line === "C").length
  ).toBe(3000);
  const ending = blocks.find((block) =>
    block.some((row) => row.line === "Final words")
  )!;
  expect(ending[ending.length - 2].line).toBe("C");
});

test.each(["title", "content", "band_name"] as const)(
  "legacy %s is accepted unchanged but an oversized replacement is rejected",
  async (key) => {
    const {
      validationSchema
    } = require("../src/screens/create-song-chords/formik/validation-schema");
    const { songFieldLimits } = require("../src/@interfaces");
    const value = "x".repeat(songFieldLimits[key] + 1);
    const original = {
      ...initialSong,
      id: 1,
      title: "Title",
      content: "Am\nWords",
      ...(key === "band_name"
        ? { fk_band: { ...initialSong.fk_band, name: value } }
        : { [key]: value })
    };
    const changed =
      key === "band_name"
        ? { ...original, fk_band: { ...original.fk_band, name: value + "y" } }
        : { ...original, [key]: value + "y" };
    expect(await validationSchema(String, original).isValid(original)).toBe(
      true
    );
    expect(await validationSchema(String, original).isValid(changed)).toBe(
      false
    );
    expect(await validationSchema(String).isValid(original)).toBe(false);
  }
);

test("virtualization keeps a dense chord group and its words in the same horizontal block", async () => {
  jest.useFakeTimers();
  require("../src/components/preferences")
    .usePreferences.getState()
    .updateSong(1, { transpose: 0, capo: 0 });
  jest.mocked(crud.getAllItems).mockResolvedValue([
    {
      id: 1,
      title: "Dense",
      content:
        "Long introduction text [Cmaj7]a[Am7]b[Dm7]c[Fmaj7]d words at the end of the long line\n" +
        "Plain line\n".repeat(201)
    }
  ]);
  await act(async () => {
    screen = Renderer.create(<Song />);
  });
  const blocks: { line: string; onlyChords: boolean }[][] =
    screen!.root.findByType(FlatList).props.data;
  const chordBlock = blocks.find((block) =>
    block.some((row) => row.onlyChords)
  )!;
  expect(chordBlock.some((row) => row.line.includes("words at the end"))).toBe(
    true
  );
  expect(chordBlock.length).toBeGreaterThan(4);
});

test("long chord labels keep subsequent chords aligned with their lyric words", () => {
  const output = chordsAboveLyrics("[Cmaj7]I [D]go");
  const [chords, words] = output.split("\n");
  expect(chords.indexOf("D")).toBe(words.indexOf("go"));
  expect(words.replace(/ +/g, " ")).toBe("I go");
  expect(chordsAboveLyrics(output)).toBe(output);
});

test("pending native fingering cannot resume after a background and foreground cycle", async () => {
  jest.replaceProperty(performanceAudio, "preparedFingeringSupported", true);
  const previous = AppState.currentState;
  AppState.currentState = "active";
  const listeners = new Set<(state: AppStateStatus) => void>();
  jest
    .mocked(AppState.addEventListener)
    .mockImplementation((_event, listener) => {
      listeners.add(listener);
      return { remove: () => listeners.delete(listener) };
    });
  let finish!: (ready: boolean) => void;
  const prepared = new Promise<boolean>((resolve) => {
    finish = resolve;
  });
  jest
    .mocked(performanceAudio.prepareFingering)
    .mockImplementation((_key, wave) =>
      wave ? prepared : Promise.resolve(false)
    );
  try {
    await act(async () => {
      screen = Renderer.create(
        <ChordSheet chord="Am" onChange={() => {}} onClose={() => {}} />
      );
    });
    const card = screen!.root.findAll(
      (node) =>
        typeof node.props.onPressIn === "function" &&
        String(node.props.accessibilityLabel).startsWith("Fingering ")
    )[0];
    await act(async () => card.props.onPressIn());
    const key = jest
      .mocked(performanceAudio.prepareFingering)
      .mock.calls.at(-1)![0];
    await act(async () =>
      screen!.root.findByType(WebView).props.onMessage({
        nativeEvent: {
          data: JSON.stringify({ type: "fingering", key, wave: "AAAA" })
        }
      })
    );
    for (const state of ["background", "active"] as const)
      await act(async () => {
        AppState.currentState = state;
        [...listeners].forEach((listener) => listener(state));
      });
    await act(async () => finish(true));
    expect(performanceAudio.playPreparedGuitar).not.toHaveBeenCalled();
    await act(async () => card.props.onPressIn());
    expect(performanceAudio.playPreparedGuitar).toHaveBeenCalledTimes(1);
  } finally {
    AppState.currentState = previous;
  }
});

test("late preparation of an earlier fingering cannot replace the latest tap", async () => {
  jest.replaceProperty(performanceAudio, "preparedFingeringSupported", true);
  jest
    .mocked(performanceAudio.prepareFingering)
    .mockImplementation(async (_key, wave) => !!wave);
  await act(async () => {
    screen = Renderer.create(
      <ChordSheet chord="Am" onChange={() => {}} onClose={() => {}} />
    );
  });
  const cards = screen!.root.findAll(
    (node) =>
      typeof node.props.onPressIn === "function" &&
      String(node.props.accessibilityLabel).startsWith("Fingering ")
  );
  expect(cards.length).toBeGreaterThanOrEqual(2);
  const key = (index: number) =>
    "fingering:" +
    JSON.stringify([
      0,
      ...String(cards[index].props.accessibilityLabel)
        .split(": ")[1]
        .split(", ")
        .map((fret) => (fret === "×" ? null : Number(fret)))
    ]);
  const first = key(0),
    second = key(1);
  expect(first).not.toBe(second);
  await act(async () =>
    jest
      .mocked(AppState.addEventListener)
      .mock.calls.forEach(([, listener]) => listener("active"))
  );
  await act(async () => {
    cards[0].props.onPressIn();
    cards[1].props.onPressIn();
  });
  const web = screen!.root.findByType(WebView);
  await act(async () =>
    web.props.onMessage({
      nativeEvent: {
        data: JSON.stringify({ type: "fingering", key: first, wave: "AAAA" })
      }
    })
  );
  expect(performanceAudio.playPreparedGuitar).not.toHaveBeenCalled();
  await act(async () =>
    web.props.onMessage({
      nativeEvent: {
        data: JSON.stringify({ type: "fingering", key: second, wave: "AAAA" })
      }
    })
  );
  expect(performanceAudio.playPreparedGuitar).toHaveBeenCalledTimes(1);
  expect(performanceAudio.playPreparedGuitar).toHaveBeenCalledWith(second);
});

test("saving an imported draft replaces the form route instead of retaining a reusable new-song draft", async () => {
  const writes = mockSongSave(73);
  const alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
  const navigation = { navigate: jest.fn(), replace: jest.fn() };
  let form!: FormikProps<typeof initialSong>;
  await act(async () => {
    screen = Renderer.create(
      <Formik
        initialValues={{
          ...initialSong,
          title: "Imported",
          content: "Am\nWords"
        }}
        onSubmit={(values, actions) => onSubmit(actions, values, navigation)}
      >
        {(value) => {
          form = value;
          return null;
        }}
      </Formik>
    );
  });
  await act(async () => {
    await form.submitForm();
  });
  expect(navigation.replace).toHaveBeenCalledWith("Song", { id: "73" });
  expect(alert).not.toHaveBeenCalled();
  expect(navigation.navigate).not.toHaveBeenCalled();
  expect(
    writes.filter((sql) => sql.startsWith("INSERT INTO songs"))
  ).toHaveLength(1);
});

test("simultaneous song editor submissions share one database insert", async () => {
  const ActualEditor = jest.requireActual(
    "../src/screens/create-song-chords"
  ).default;
  const writes = mockSongSave(73);
  await act(async () => {
    screen = Renderer.create(<ActualEditor />);
  });
  const submit = screen!.root.findByType(Formik).props.onSubmit;
  const draft = { ...initialSong, title: "Manual", content: "Am\nWords" };
  const actions = { setSubmitting: jest.fn() };
  await act(async () => {
    const first = submit(draft, actions);
    const second = submit(draft, actions);
    expect(second).toBe(first);
    await first;
    await submit(draft, actions);
  });
  expect(
    writes.filter((sql) => sql.startsWith("INSERT INTO songs"))
  ).toHaveLength(1);
});

test("a failed save releases the editor so the same draft can be retried", async () => {
  const ActualEditor = jest.requireActual(
    "../src/screens/create-song-chords"
  ).default;
  const writes = mockSongSave(74);
  jest.mocked(db.transaction).mockImplementationOnce((_body, failure) => {
    failure?.({ code: 5, message: "Temporary write failure" });
  });
  const error = jest.spyOn(console, "error").mockImplementation(() => {});
  try {
    await act(async () => {
      screen = Renderer.create(<ActualEditor />);
    });
    const submit = screen!.root.findByType(Formik).props.onSubmit;
    const draft = { ...initialSong, title: "Retry", content: "Am\nWords" };
    const actions = { setSubmitting: jest.fn() };
    await act(async () => {
      await expect(submit(draft, actions)).resolves.toBe(false);
    });
    expect(writes).toHaveLength(0);
    expect(actions.setSubmitting).toHaveBeenLastCalledWith(false);
    await act(async () => {
      await expect(submit(draft, actions)).resolves.toBe(true);
    });
    expect(
      writes.filter((sql) => sql.startsWith("INSERT INTO songs"))
    ).toHaveLength(1);
  } finally {
    error.mockRestore();
  }
});

test("recording list hides empty interrupted takes while retaining active processing", async () => {
  const previous = NativeModules.PerformanceAudio;
  const saved = { path: "saved.m4a", date: 3, bytes: 2048 };
  const processing = {
    path: "processing.m4a",
    date: 2,
    bytes: 0,
    processing: true
  };
  NativeModules.PerformanceAudio = {
    addListener: jest.fn(),
    removeListeners: jest.fn(),
    listTakes: jest
      .fn()
      .mockResolvedValue([
        saved,
        processing,
        { path: "interrupted.m4a", date: 1, bytes: 0, processing: false }
      ])
  };
  try {
    const { performanceAudio: actual } = jest.requireActual<
      typeof import("../src/components/performance-audio")
    >("../src/components/performance-audio");
    await expect(actual.list(1)).resolves.toEqual([saved, processing]);
  } finally {
    NativeModules.PerformanceAudio = previous;
  }
});

beforeEach(() => {
  jest
    .mocked(useSafeAreaInsets)
    .mockReturnValue({ top: 0, bottom: 0, left: 0, right: 0 });
  jest
    .spyOn(AppState, "addEventListener")
    .mockImplementation(() => ({ remove: jest.fn() }));
});

test("starting a recording enables lyric scrolling and allows an independent pause", async () => {
  jest.useFakeTimers();
  jest
    .mocked(crud.getAllItems)
    .mockResolvedValue([{ id: 1, title: "Song", content: "Am\nWords" }]);
  await act(async () => {
    screen = Renderer.create(<Song />);
  });
  const recorder = screen!.root.findByType(SongRecorder);
  expect(
    screen!.root
      .findAllByType(Action)
      .some((node) => node.props.label === "Rhythm")
  ).toBe(false);
  await act(async () => recorder.props.onStart());
  const scrollButton = () =>
    screen!.root
      .findAllByType(Action)
      .find((node) => node.props.label === "ScrollLyrics")!;
  expect(scrollButton().props.selected).toBe(true);
  await act(async () => scrollButton().props.onPress());
  expect(scrollButton().props.selected).toBe(false);
  expect(screen!.root.findByType(SongRecorder).props.active).toBe(true);
});

test.each(["recording", "manual", "resumed"] as const)(
  "stopping the recording respects scrolling started by %s",
  async (startedBy) => {
    jest.useFakeTimers();
    jest
      .mocked(crud.getAllItems)
      .mockResolvedValue([{ id: 1, title: "Song", content: "Am\nWords" }]);
    await act(async () => {
      screen = Renderer.create(<Song />);
    });
    const scrollButton = () =>
      screen!.root
        .findAllByType(Action)
        .find((node) => node.props.label === "ScrollLyrics")!;
    if (startedBy === "manual")
      await act(async () => scrollButton().props.onPress());
    const recorder = screen!.root.findByType(SongRecorder);
    await act(async () => recorder.props.onStart());
    if (startedBy === "resumed") {
      await act(async () => scrollButton().props.onPress());
      await act(async () => scrollButton().props.onPress());
    }
    expect(scrollButton().props.selected).toBe(true);
    await act(async () => recorder.props.onRecordingChange?.(false));
    expect(scrollButton().props.selected).toBe(startedBy !== "recording");
  }
);

test.each([
  { position: 300, expected: 300 },
  { position: 1200, expected: 0 }
])(
  "recording resumes scrolling from $expected when saved at $position",
  async ({ position, expected }) => {
    jest.useFakeTimers();
    jest
      .mocked(crud.getAllItems)
      .mockResolvedValue([
        { id: 1, title: "Song", content: "Am\nOriginal words" }
      ]);
    await act(async () => {
      screen = Renderer.create(<Song />);
    });
    const scroll = screen!.root.findByType(ScrollView);
    const scrollTo = jest.spyOn(scroll.instance, "scrollTo");
    await act(async () => {
      scroll.props.onLayout({ nativeEvent: { layout: { height: 400 } } });
      scroll.props.onContentSizeChange(360, 1600);
      scroll.props.onScroll({
        nativeEvent: { contentOffset: { y: position } }
      });
    });
    scrollTo.mockClear();
    await act(async () =>
      screen!.root.findByType(SongRecorder).props.onStart()
    );
    await act(async () => jest.advanceTimersByTime(32));
    expect(scrollTo).toHaveBeenCalledWith({ y: expected, animated: false });
    expect(
      screen!.root
        .findAllByType(Action)
        .find((button) => button.props.label === "ScrollLyrics")!.props.selected
    ).toBe(true);
  }
);
afterEach(async () => {
  if (screen) await act(async () => screen!.unmount());
  screen = undefined;
  jest.resetAllMocks();
  jest.restoreAllMocks();
  jest.useRealTimers();
});

test("song reading saves the final native offset even when the last scroll event was throttled", async () => {
  const { usePreferences } = require("../src/components/preferences");
  jest
    .mocked(crud.getAllItems)
    .mockResolvedValue([{ id: 1, title: "Song", content: "Am\nWords" }]);
  await act(async () => {
    screen = Renderer.create(<Song />);
  });
  const scroll = screen!.root.findByType(ScrollView);
  const linePress = () =>
    screen!.root
      .findAllByType(Text)
      .find((node) => node.props.testID === "song-chord-row")!.props.onPress;
  const initialPress = linePress();
  const initialScroll = scroll.props.onScroll;
  expect(initialPress).toEqual(expect.any(Function));
  await act(async () => {
    scroll.props.onScrollBeginDrag();
    scroll.props.onScroll({ nativeEvent: { contentOffset: { y: 200 } } });
    scroll.props.onScrollEndDrag({
      nativeEvent: { contentOffset: { y: 260 } }
    });
  });
  expect(usePreferences.getState().songs[1].position).toBe(260);
  expect(linePress()).toBe(initialPress);
  await act(async () =>
    scroll.props.onMomentumScrollEnd({
      nativeEvent: { contentOffset: { y: 410 } }
    })
  );
  expect(usePreferences.getState().songs[1].position).toBe(410);
  expect(scroll.props.onScroll).toBe(initialScroll);
});

test("accompaniment offers published patterns without starting playback", async () => {
  await act(async () => {
    screen = Renderer.create(
      <SongTools
        content={"Am\nWords"}
        value={defaultSongPreferences}
        onChange={() => {}}
        onClose={() => {}}
      />
    );
  });
  await act(async () =>
    screen!.root
      .findAll(
        (node) =>
          node.props.accessibilityRole === "tab" &&
          typeof node.props.onPress === "function" &&
          node
            .findAllByType(Text)
            .some((text) => text.props.children === "SongAccompanimentSettings")
      )[0]
      .props.onPress()
  );
  expect(performanceAudio.guitar).not.toHaveBeenCalled();
  expect(screen!.root.findAllByType(RhythmGrid)).toHaveLength(rhythms.length);
});

test("an empty tablature plays the saved strumming pattern", async () => {
  const previous = AppState.currentState;
  AppState.currentState = "active";
  const onStopped = jest.fn();
  try {
    await act(async () => {
      screen = Renderer.create(
        <SongPlayback
          content="[Am]Words"
          value={{
            ...defaultSongPreferences,
            tablature: emptyTablature(),
            strum: "D-D-D-D-"
          }}
          onPosition={jest.fn()}
          onStopped={onStopped}
        />
      );
    });
    expect(screen!.root.findAllByType(WebView)).toHaveLength(1);
    expect(onStopped).not.toHaveBeenCalled();
  } finally {
    AppState.currentState = previous;
  }
});

test("a song can start accompaniment from a second guitar part alone", async () => {
  const previous = performanceAudio.multiTrackScoreSupported;
  performanceAudio.multiTrackScoreSupported = true;
  const first = emptyTablature();
  const notes = [{ string: 3, fret: 5, tick: 0, duration: 24 }];
  usePreferences.getState().updateSong(1, {
    tablature: { ...first, tracks: [{ ...first, notes }] }
  });
  jest.mocked(crud.getAllItems).mockResolvedValue([
    { id: 1, title: "Song", content: "[Am]Words" }
  ]);
  try {
    await act(async () => {
      screen = Renderer.create(<Song />);
    });
    await act(async () =>
      screen!.root
        .findAllByType(Action)
        .find((action) => action.props.accessibilityLabel === "SongAccompaniment")!
        .props.onPress()
    );
    expect(screen!.root.findAllByType(SongPlayback)).toHaveLength(1);
    expect(screen!.root.findByType(TablatureBar).props.tab.notes).toEqual(notes);
  } finally {
    performanceAudio.multiTrackScoreSupported = previous;
  }
});

test("changing tempo during song playback resumes from the live position", async () => {
  jest.useFakeTimers();
  const score = {
    ...emptyTablature(),
    barCount: 8,
    notes: [
      { string: 0, tick: 0, duration: 24, fret: 3 },
      { string: 0, tick: 720, duration: 24, fret: 5 }
    ]
  };
  const onPosition = jest.fn();
  const onStopped = jest.fn();
  const player = (tempo: number) => (
    <SongPlayback
      content="Am"
      value={{
        ...defaultSongPreferences,
        tempo,
        tablature: { ...score, tempo }
      }}
      onPosition={onPosition}
      onStopped={onStopped}
    />
  );
  await act(async () => {
    screen = Renderer.create(player(80));
  });
  await act(async () => jest.advanceTimersByTimeAsync(2200));
  const previous = onPosition.mock.lastCall![0];
  expect(previous).toBeGreaterThan(0.25);
  onPosition.mockClear();
  await act(async () => screen!.update(player(100)));
  await act(async () => jest.advanceTimersByTimeAsync(700));
  expect(onPosition.mock.calls.length).toBeGreaterThan(0);
  expect(
    Math.min(...onPosition.mock.calls.map(([position]) => position))
  ).toBeGreaterThanOrEqual(previous);
  expect(onStopped).not.toHaveBeenCalled();
});

test("changing song preview tempo keeps the selected playback position", async () => {
  const score = {
    ...emptyTablature(),
    barCount: 3,
    notes: [{ string: 0, tick: 0, duration: 24, fret: 3 }]
  };
  const tools = (tempo: number) => (
    <SongTools
      content="Am"
      value={{
        ...defaultSongPreferences,
        tempo,
        tablature: { ...score, tempo }
      }}
      onChange={() => {}}
      onClose={() => {}}
    />
  );
  await act(async () => {
    screen = Renderer.create(tools(80));
  });
  const accompaniment = screen!.root.findAll(
    (node) =>
      node.props.accessibilityRole === "tab" &&
      typeof node.props.onPress === "function" &&
      node
        .findAllByType(Text)
        .some((text) => text.props.children === "SongAccompanimentSettings")
  )[0];
  await act(async () => accompaniment.props.onPress());
  const next = screen!.root
    .findAllByType(Action)
    .find((node) => node.props.label === "TabNextBar")!;
  await act(async () => next.props.onPress());
  const staff = () => screen!.root.findByType(TablatureBar);
  expect(staff().props.positionSource.getSnapshot()).toBe(96);
  await act(async () => screen!.update(tools(100)));
  expect(staff().props.tab.tempo).toBe(100);
  expect(staff().props.positionSource.getSnapshot()).toBe(96);
});

test("opening song tools mounts the controls before preparing the audio bank", async () => {
  jest.useFakeTimers();
  const previous = AppState.currentState;
  AppState.currentState = "active";
  const bank = jest.spyOn(acousticPlayer, "acousticBank");
  await act(async () => {
    screen = Renderer.create(
      <SongTools
        initialTab="rhythm"
        content="Am\nOriginal words"
        value={defaultSongPreferences}
        onChange={() => {}}
        onClose={() => {}}
      />
    );
  });
  expect(screen!.root.findAllByType(RhythmGrid)).toHaveLength(rhythms.length);
  expect(bank).not.toHaveBeenCalled();
  await act(async () => jest.runAllTimersAsync());
  expect(bank).toHaveBeenCalledTimes(1);
  AppState.currentState = previous;
});
test("each rhythm can be selected once through its full pattern and applied", async () => {
  jest.useFakeTimers();
  const transfers = jest.spyOn(acousticInstrument, "transferAcousticInstrument");
  const change = jest.fn();
  const injectJavaScript = jest.fn();

  await act(async () => {
    screen = Renderer.create(
      <SongTools
        initialTab="rhythm"
        content="E\nWords"
        value={defaultSongPreferences}
        onChange={change}
        onClose={() => {}}
      />,
      { createNodeMock: () => ({ injectJavaScript }) }
    );
  });
  const activatePreview = async () => {
    const calls = jest.mocked(AppState.addEventListener).mock.calls;
    await act(async () => calls[calls.length - 1][1]("active"));
  };
  const cards = () =>
    screen!.root.findAll(
      (node) =>
        typeof node.props.onPress === "function" &&
        rhythms.some((item) => item.title === node.props.accessibilityLabel) &&
        node.props.accessibilityState?.selected !== undefined
    );
  const previews = () =>
    screen!.root
      .findAllByType(Action)
      .filter((node) => ["play", "pause"].includes(node.props.icon));
  expect(previews()).toHaveLength(rhythms.length);
  for (let index = 0; index < rhythms.length; index++) {
    await act(async () => previews()[index].props.onPress());
    await activatePreview();
    await act(async () =>
      screen!.root
        .findByType(WebView)
        .props.onMessage({ nativeEvent: { data: "ready" } })
    );
    expect(previews().some((node) => node.props.icon === "pause")).toBe(false);
    await act(async () =>
      screen!.root
        .findByType(WebView)
        .props.onMessage({ nativeEvent: { data: "started" } })
    );
    expect(change).not.toHaveBeenCalled();
    const configuration = injectJavaScript.mock.calls
      .filter(([script]) => script.startsWith("window.configurePlayer("))
      .at(-1)![0];
    expect(configuration).toContain(
      `"pattern":${JSON.stringify(rhythms[index].pattern.padEnd(Math.ceil(rhythms[index].pattern.length / (rhythms[index].meter * rhythms[index].division)) * rhythms[index].meter * rhythms[index].division, "-"))}`
    );
    expect(configuration).toContain('"requested":true');
    expect(
      previews().filter((node) => node.props.icon === "pause")
    ).toHaveLength(1);
  }
  await act(async () => jest.runAllTimersAsync());
  await act(async () => jest.runAllTimersAsync());
  // Scheduler callbacks run independently of the fake timer queue. Wait for
  // the player to receive the bank before selecting a card closes the panel.
  await Promise.all(transfers.mock.results.map((result) => result.value));
  const html = screen!.root.findByType(WebView).props.source.html;
  for (let index = 0; index < rhythms.length; index++) {
    expect(cards()[index].findAllByType(RhythmGrid)).toHaveLength(1);
    await act(async () => cards()[index].props.onPress());
    expect(change).toHaveBeenLastCalledWith({
      strum: rhythms[index].pattern,
      strumMeter: rhythms[index].meter,
      strumDivision: rhythms[index].division,
      strumPreset: rhythms[index].id
    });
    if (index < rhythms.length - 1)
      await act(async () =>
        screen!.root
          .findAllByType(Action)
          .find((node) => node.props.label === "ChooseRhythm")!
          .props.onPress()
      );
  }
  expect(
    screen!.root
      .findAllByType(Action)
      .some((node) => node.props.label === "UseRhythm")
  ).toBe(false);
  expect(change).toHaveBeenCalledWith({
    strum: rhythms[7].pattern,
    strumMeter: rhythms[7].meter,
    strumDivision: rhythms[7].division,
    strumPreset: rhythms[7].id
  });
  await act(async () => jest.runAllTimersAsync());
  await Promise.all(transfers.mock.results.map((result) => result.value));
  const source = html.match(/<script>([\s\S]*?)<\/script>/)[1];
  const sources: any[] = [];
  const audioSession = { type: "auto" };
  const outputSessions: string[] = [];
  let clock = 0;
  const parameter = () => ({
    value: 0,
    setValueAtTime: jest.fn(),
    linearRampToValueAtTime: jest.fn(),
    exponentialRampToValueAtTime: jest.fn(),
    cancelAndHoldAtTime: jest.fn()
  });
  const connect = () => ({ connect() {}, disconnect() {} });
  const decoded: object[] = [];
  const suspend = jest.fn().mockResolvedValue(undefined);
  const AudioContext = jest.fn(() => ({
    get currentTime() {
      return clock;
    },
    destination: {},
    resume: () => Promise.resolve(),
    suspend,
    createBuffer: (_channels: number, length: number) => ({
      getChannelData: () => new Float32Array(length)
    }),
    decodeAudioData: () => {
      const buffer = { duration: 4, id: decoded.length };
      decoded.push(buffer);
      return Promise.resolve(buffer);
    },
    createGain: () => ({ ...connect(), gain: parameter() }),
    createConvolver: () => ({ ...connect(), normalize: true, buffer: null }),
    createDynamicsCompressor: () => ({
      ...connect(),
      ...Object.fromEntries(
        ["threshold", "knee", "ratio", "attack", "release"].map((key) => [
          key,
          parameter()
        ])
      )
    }),
    createBufferSource: () => {
      const voice = {
        ...connect(),
        buffer: null,
        playbackRate: { value: 1 },
        start: jest.fn(() => outputSessions.push(audioSession.type)),
        stop: jest.fn()
      };
      sources.push(voice);
      return voice;
    }
  }));
  let schedule = () => {};
  const window: any = {
    AudioContext,
    navigator: { audioSession },
    ReactNativeWebView: { postMessage: jest.fn() },
    addEventListener() {}
  };
  require("node:vm").runInNewContext(source, {
    window,
    document: {
      hidden: false,
      getElementById: () => ({ setAttribute() {} }),
      addEventListener() {}
    },
    atob: (value: string) =>
      require("node:buffer").Buffer.from(value, "base64").toString("binary"),
    setTimeout: (callback: () => void) => {
      schedule = callback;
    },
    clearTimeout() {}
  });
  for (let i = 0; i < 20; i++) await Promise.resolve();
  expect(window.ReactNativeWebView.postMessage).toHaveBeenCalledWith("ready");
  const initialization = injectJavaScript.mock.calls
    .map(([script]) => script as string)
    .filter((script) =>
      /^window\.(beginInstrument|appendInstrument|finishInstrument)\(/.test(
        script
      )
    )
    .join("\n");
  expect(initialization).toContain("window.finishInstrument(");
  const load = window.loadInstrument;
  window.loadInstrument = (data: any) => {
    data.bank.recordings = [];
    return load(data);
  };
  require("node:vm").runInNewContext(initialization, { window });
  for (let i = 0; i < 20; i++) await Promise.resolve();
  window.configurePlayer({
    stroke: null,
    activeFingering: 0,
    pattern: "DU",
    meter: 4,
    tempo: 120,
    requested: true,
    practice: false
  });
  for (let i = 0; i < 10; i++) await Promise.resolve();
  clock = 1;
  schedule();
  const sampleCount = decoded.length / 2;
  expect(sampleCount).toBeGreaterThanOrEqual(4);
  const down = sources.slice(0, sampleCount);
  const up = sources.slice(sampleCount, sampleCount + 3);
  const medium = decoded.filter((_, index) => index % 2 === 1);
  const soft = decoded.filter((_, index) => index % 2 === 0);
  expect(down.map((voice) => voice.buffer)).toEqual(medium);
  expect(up.map((voice) => voice.buffer)).toEqual(
    [...soft].reverse().slice(0, 3)
  );
  for (const stroke of [down, up]) {
    const times = stroke.map((voice) => voice.start.mock.calls[0][0]);
    expect(times.every(Number.isFinite)).toBe(true);
    expect(times).toEqual([...times].sort((a, b) => a - b));
    expect(times.at(-1) - times[0]).toBeLessThan(0.09);
  }
  expect(new Set(outputSessions)).toEqual(new Set(["playback"]));
  const decodeCount = decoded.length;
  const previous = sources.slice();
  window.configurePlayer({
    stroke: null,
    activeFingering: 0,
    pattern: "U-D-",
    meter: 4,
    tempo: 80,
    requested: true,
    practice: false
  });
  for (let i = 0; i < 10; i++) await Promise.resolve();
  expect(AudioContext).toHaveBeenCalledTimes(1);
  expect(decoded).toHaveLength(decodeCount);
  expect(previous.every((voice) => voice.stop.mock.calls.length)).toBe(true);
  expect(sources[previous.length].buffer).toBe(soft.at(-1));
  const beforeStop = sources.slice();
  window.stopPlayer();
  expect(suspend).toHaveBeenCalledTimes(1);
  expect(beforeStop.every((voice) => voice.stop.mock.calls.length)).toBe(true);
  clock = 2;
  schedule();
  expect(sources).toHaveLength(beforeStop.length);
});
test.each(["saved", "interrupted", "error"] as const)(
  "processing recordings reflect the native list after %s",
  async (state) => {
    jest.spyOn(Alert, "alert").mockImplementation(() => {});
    let listener!: (event: PerformanceEvent) => void;
    const subscription = performanceAudio.listen(() => {});
    jest.spyOn(performanceAudio, "listen").mockImplementation((callback) => {
      listener = callback;
      return subscription;
    });
    const take = {
      path: "/performances/song-1-123.m4a",
      date: 123,
      bytes: 1000,
      processing: true
    };
    jest.mocked(performanceAudio.list).mockResolvedValue([take]);
    await act(async () => {
      screen = Renderer.create(
        <SongRecorder songId={1} active onStart={() => {}} />
      );
    });
    await act(async () =>
      screen!.root
        .findAllByType(Action)
        .find((node) => node.props.label === "RecordPerformance")!
        .props.onPress()
    );
    const controls = () =>
      screen!.root
        .findAllByType(Action)
        .filter((node) =>
          ["ListenTake", "SaveRecordingFile", "DeleteTake"].includes(
            node.props.accessibilityLabel
          )
        );
    expect(controls()).toHaveLength(3);
    expect(controls().every((node) => node.props.disabled)).toBe(true);
    if (state === "error") {
      // Android can stop before the microphone starts and discard the file.
      jest.mocked(performanceAudio.list).mockResolvedValue([]);
      await act(async () => listener({ state, uri: take.path }));
      expect(controls()).toHaveLength(0);
      return;
    }
    jest
      .mocked(performanceAudio.list)
      .mockResolvedValue([
        { ...take, processing: false, interrupted: state === "interrupted" }
      ]);
    await act(async () => listener({ state, uri: take.path }));
    expect(controls()).toHaveLength(3);
    expect(controls().every((node) => !node.props.disabled)).toBe(true);
    if (state === "interrupted") {
      expect(Alert.alert).toHaveBeenCalledWith("RecordingInterrupted");
      expect(
        screen!.root
          .findAllByType(Text)
          .some((node) => node.props.children === "RecordingInterrupted")
      ).toBe(true);
    }
  }
);
test("closing the song editor reloads the persisted content", async () => {
  jest
    .mocked(crud.getAllItems)
    .mockResolvedValueOnce([
      {
        id: 1,
        title: "Title",
        content: "Old content",
        band_name: "Band",
        band_id: 3
      }
    ])
    .mockResolvedValueOnce([
      {
        id: 1,
        title: "Title",
        content: "New content",
        band_name: "Band",
        band_id: 3
      }
    ]);
  jest.mocked(crud.updateItem).mockResolvedValue(undefined);
  await act(async () => {
    screen = Renderer.create(React.createElement(Song));
  });
  await act(async () => screen!.root.findByType(Menu).props.setIsEdit(true));
  const endEdit = screen!.root.findByType(Editor).props.setIsEdit;
  await act(async () => endEdit(false));
  expect(crud.getAllItems).toHaveBeenCalledTimes(2);
  expect(
    screen!.root
      .findAllByType(Text)
      .some((node) => textContent(node.props.children) === "New content")
  ).toBe(true);
});

test.each([
  "Em7 G D4 A7(4)",
  "[Intro] Em7 G Dsus4 A7sus4",
  "Em7 G Dsus4 A7sus4 2x"
])("provider chord line participates in musical tools: %s", (line) => {
  const {
    songChordSequence,
    transposeChord
  } = require("../src/screens/song/chords");
  const normalized = chordsAboveLyrics(line);
  expect(songChordSequence(normalized)).toEqual([
    "Em7",
    "G",
    "Dsus4",
    "A7sus4"
  ]);
  expect(transposeChord("D4", 2)).toBe("Esus4");
});

test.each([
  ["title", 1001],
  ["content", 200001]
])("editor rejects oversized %s before storage", async (key, length) => {
  const {
    validationSchema
  } = require("../src/screens/create-song-chords/formik/validation-schema");
  expect(
    await validationSchema(String).isValid({
      title: "Title",
      content: "Am\nWords",
      [key]: "a".repeat(length)
    })
  ).toBe(false);
});

test("legacy video fields do not affect song validation", async () => {
  const {
    validationSchema
  } = require("../src/screens/create-song-chords/formik/validation-schema");
  expect(
    await validationSchema(String).isValid({
      ...initialSong,
      title: "Title",
      content: "Am\nWords",
      youtube_music: "old broken link",
      youtobe_lesson: "old broken link"
    })
  ).toBe(true);
});

test("saving an imported capo arrangement preserves sounding pitch and playable shapes", async () => {
  const { importedSong } = require("../src/components/library-files");
  const {
    songChordSequence,
    transposeChord
  } = require("../src/screens/song/chords");
  const { usePreferences } = require("../src/components/preferences");
  const imported = importedSong(
    "{title: Example}\n{capo: 2}\n{tuning: E A D G B E}\n[Em]Example words",
    "sample.cho"
  );
  expect(songChordSequence(imported.content)).toEqual(["F#m"]);
  mockSongSave(888);
  const navigation = { replace: jest.fn() };
  await act(async () => {
    screen = Renderer.create(
      <Formik
        initialValues={{ ...initialSong, ...imported }}
        onSubmit={(values, actions) => onSubmit(actions, values, navigation)}
      >
        {({ submitForm }) => <Text onPress={submitForm}>Save</Text>}
      </Formik>
    );
  });
  await act(async () => screen!.root.findByType(Text).props.onPress());
  const preferences = usePreferences.getState().songs[888];
  expect(preferences).toMatchObject({
    capo: 2,
    transpose: 0,
    sourceTuning: "E A D G B E"
  });
  expect(
    transposeChord(
      songChordSequence(imported.content)[0],
      preferences.transpose - preferences.capo
    )
  ).toBe("Em");
});

test("artist length uses the same contract as song backup fields", async () => {
  const {
    validationSchema
  } = require("../src/screens/create-song-chords/formik/validation-schema");
  expect(
    await validationSchema(String).isValid({
      ...initialSong,
      title: "Title",
      content: "Am\nWords",
      fk_band: { id: "", name: "a".repeat(1001), search_text_lower: "" }
    })
  ).toBe(false);
});

test.each(["|Am | F | C | G|", "|:Am|F|C|G:|"])(
  "bar-delimited chord text stays consistent across transposition, import and practice: %s",
  (line) => {
    const {
      transposeSong,
      songChordSequence
    } = require("../src/screens/song/chords");
    const { importedSong } = require("../src/components/library-files");
    expect(songChordSequence(transposeSong(line, 2))).toEqual([
      "Bm",
      "G",
      "D",
      "A"
    ]);
    expect(transposeSong(line, 2).replace(/[A-G][#b]?(?:m)?/g, "_")).toBe(
      line.replace(/[A-G][#b]?(?:m)?/g, "_")
    );
    const imported = importedSong(
      `{title: Example}\n{capo:2}\n${line}\nWords`,
      "example.cho"
    );
    expect(songChordSequence(imported.content)).toEqual(["Bm", "G", "D", "A"]);
  }
);

test("bar-delimited edge chords remain clickable in the displayed key", async () => {
  const { usePreferences } = require("../src/components/preferences");
  usePreferences.getState().updateSong(1, { transpose: 2, capo: 0 });
  jest
    .mocked(crud.getAllItems)
    .mockResolvedValue([
      { id: 1, title: "Song", content: "|Am | F | C | G|\nWords" }
    ]);
  await act(async () => {
    screen = Renderer.create(<Song />);
  });
  const chords = screen!.root
    .findAllByType(Text)
    .filter(
      (node) =>
        typeof node.props.onPress === "function" &&
        node.props.accessibilityRole === "button" &&
        ["Bm", "G", "D", "A"].includes(node.props.children)
    );
  expect(chords.map((node) => node.props.children)).toEqual([
    "Bm",
    "G",
    "D",
    "A"
  ]);
});

test("the song screen renders compact saved tab text as notation", async () => {
  const { usePreferences } = require("../src/components/preferences");
  const tablature = {
    ...emptyTablature(),
    barCount: 2,
    notes: [{ string: 5, fret: 1, tick: 0, duration: 24 }]
  };
  usePreferences.getState().updateSong(1, { tablature });
  jest.mocked(crud.getAllItems).mockResolvedValue([
    {
      id: 1,
      title: "Tabs",
      content: "TAB · 80 BPM · 4/4\n\n1\n♪ e1@1=1/4\n\n2"
    }
  ]);
  await act(async () => {
    screen = Renderer.create(<Song />);
  });
  expect(screen!.root.findByType(TablatureBar).props).toMatchObject({
    barCount: 2,
    notation: true,
    readOnly: true
  });
  expect(
    screen!.root.findAllByProps({ testID: "song-lyric-row" })
  ).toHaveLength(0);
});

test("tapping a saved tab bar seeks its exact score tick even after the last chord cue", async () => {
  const { usePreferences } = require("../src/components/preferences");
  const tab = emptyTablature();
  const secondBar = tabBarTicks(tab);
  const tablature = {
    ...tab,
    barCount: 2,
    chords: [{ tick: 0, name: "C" }],
    notes: [
      { string: 5, fret: 1, tick: 0, duration: 24 },
      { string: 5, fret: 3, tick: secondBar, duration: 24 }
    ]
  };
  usePreferences
    .getState()
    .updateSong(1, { tablature, playOnLineSelect: false });
  jest
    .mocked(crud.getAllItems)
    .mockResolvedValue([
      { id: 1, title: "Saved score", content: tablatureText(tablature) }
    ]);
  await act(async () => {
    screen = Renderer.create(<Song />);
  });
  await act(async () =>
    screen!.root.findAllByType(TablatureBar)[0].props.onSeek(secondBar)
  );
  expect(screen!.root.findAllByType(TablatureBar)[0].props.tick).toBe(
    secondBar
  );
  expect(screen!.root.findAllByType(SongPlayback)).toHaveLength(0);
  await act(async () =>
    screen!.root
      .findAllByType(Action)
      .find(
        (action) => action.props.accessibilityLabel === "SongAccompaniment"
      )!
      .props.onPress()
  );
  expect(screen!.root.findByType(SongPlayback).props).toMatchObject({
    startIndex: 0,
    startTick: secondBar
  });
});

test.each(["drag", "blur"] as const)(
  "large scores follow playback beyond the first screen and cancel scrolling on %s",
  async (interrupt) => {
    jest.useFakeTimers();
    const { usePreferences } = require("../src/components/preferences");
    const tab = emptyTablature();
    const lastBar = tabBarTicks(tab) * 119;
    const tablature = {
      ...tab,
      barCount: 120,
      notes: [
        { string: 5, fret: 1, tick: 0, duration: 24 },
        { string: 5, fret: 3, tick: lastBar, duration: 24 }
      ]
    };
    usePreferences.getState().updateSong(1, { tablature });
    jest
      .mocked(crud.getAllItems)
      .mockResolvedValue([
        { id: 1, title: "Long score", content: tablatureText(tablature) }
      ]);
    expect(isTablaturePreview(tablatureText(tablature), tablature)).toBe(true);
    const parser = jest.spyOn(
      require("../src/screens/song/chords"),
      "createSongEditorState"
    );
    const scroll = jest
      .spyOn(VirtualizedList.prototype, "scrollToIndex")
      .mockImplementation(() => {});
    const offset = jest
      .spyOn(VirtualizedList.prototype, "scrollToOffset")
      .mockImplementation(() => {});
    await act(async () => {
      screen = Renderer.create(<Song />);
    });
    const preview = tablatureText(tablature);
    const parsedPreview = parser.mock.calls.some(([text]) => text === preview);
    parser.mockRestore();
    expect(parsedPreview).toBe(false);
    const list = screen!.root.findByType(VirtualizedList);
    const rows = list.props.data;
    expect(Array.isArray(rows)).toBe(false);
    expect(rows.get(rows.atTick(lastBar))).toMatchObject({
      end: lastBar + tabBarTicks(tab)
    });
    await act(async () =>
      screen!.root
        .findAllByType(Action)
        .find(
          (action) => action.props.accessibilityLabel === "SongAccompaniment"
        )!
        .props.onPress()
    );
    await act(async () => jest.advanceTimersByTimeAsync(700));
    expect(screen!.root.findByType(SongPlayback).props.scoreOnly).toBe(true);
    let position = 0;
    const listeners = new Set<() => void>();
    const seek = async (tick: number) => {
      position = tick;
      await act(async () => {
        listeners.forEach((listener) => listener());
      });
    };
    await act(async () =>
      screen!.root.findByType(SongPlayback).props.onTabPlayback({
        subscribe: (listener: () => void) => {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
        getSnapshot: () => position
      })
    );
    const renderers = new Set([list.props.renderItem]);
    scroll.mockClear();
    for (const row of [1, 2, 3, 2, 1]) {
      await seek(rows.get(row).start);
      await seek(rows.get(row).start + 1);
      renderers.add(list.props.renderItem);
    }
    expect(scroll.mock.calls.map(([jump]) => jump.index)).toEqual([
      1, 2, 3, 2, 1
    ]);
    expect(renderers.size).toBe(1);
    await seek(lastBar);
    expect(scroll).toHaveBeenLastCalledWith({
      index: rows.atTick(lastBar),
      viewPosition: 0.3,
      animated: true
    });
    const index = rows.atTick(lastBar);
    await act(async () =>
      list.props.onScrollToIndexFailed({
        index,
        highestMeasuredFrameIndex: 4,
        averageItemLength: 120
      })
    );
    expect(offset).toHaveBeenLastCalledWith({
      offset: index * 120,
      animated: false
    });
    await act(async () => jest.advanceTimersByTimeAsync(180));
    expect(
      scroll.mock.calls.filter(([options]) => options.index === index)
    ).toHaveLength(2);
    await act(async () =>
      list.props.onScrollToIndexFailed({
        index,
        highestMeasuredFrameIndex: 5,
        averageItemLength: 120
      })
    );
    try {
      if (interrupt === "blur") {
        mockSongFocused = false;
        await act(async () => screen!.update(<Song />));
      } else {
        await act(async () => list.props.onScrollBeginDrag());
      }
      const beforeSeek = scroll.mock.calls.length;
      await seek(rows.get(2).start);
      await act(async () => jest.advanceTimersByTimeAsync(400));
      expect(scroll).toHaveBeenCalledTimes(beforeSeek);
      expect(
        scroll.mock.calls.filter(([options]) => options.index === index)
      ).toHaveLength(2);
      if (interrupt === "drag") {
        await act(async () =>
          list.props.onScrollEndDrag({ nativeEvent: { contentOffset: { y: 100 } } })
        );
        await seek(rows.get(4).start);
        await act(async () => jest.advanceTimersByTimeAsync(749));
        expect(scroll).toHaveBeenCalledTimes(beforeSeek);
        await act(async () => jest.advanceTimersByTimeAsync(1));
        expect(scroll.mock.lastCall![0].index).toBe(4);
      }
    } finally {
      mockSongFocused = true;
    }
  }
);

test("a saved score restores to the target after its virtualized content grows", async () => {
  const { usePreferences } = require("../src/components/preferences");
  const tablature = {
    ...emptyTablature(),
    barCount: 5,
    notes: [{ string: 0, fret: 1, tick: 0, duration: 24 }]
  };
  usePreferences.getState().updateSong(1, { tablature, position: 950 });
  jest
    .mocked(crud.getAllItems)
    .mockResolvedValue([
      { id: 1, title: "Score", content: tablatureText(tablature) }
    ]);
  const scroll = jest
    .spyOn(VirtualizedList.prototype, "scrollToOffset")
    .mockImplementation(() => {});
  await act(async () => {
    screen = Renderer.create(<Song />);
  });
  const list = screen!.root.findByType(VirtualizedList);
  await act(async () => {
    list.props.onLayout({ nativeEvent: { layout: { height: 400 } } });
    list.props.onContentSizeChange(360, 600);
  });
  expect(scroll).toHaveBeenLastCalledWith({ offset: 200, animated: false });
  await act(async () => list.props.onContentSizeChange(360, 1600));
  expect(scroll).toHaveBeenLastCalledWith({ offset: 950, animated: false });
});

test("autoscroll starts when a shortened score is already visible before layout", async () => {
  jest.useFakeTimers();
  const { usePreferences } = require("../src/components/preferences");
  const tablature = {
    ...emptyTablature(),
    notes: [{ string: 0, fret: 1, tick: 0, duration: 24 }]
  };
  usePreferences.getState().updateSong(1, { tablature, position: 950 });
  jest
    .mocked(crud.getAllItems)
    .mockResolvedValue([
      { id: 1, title: "Short score", content: tablatureText(tablature) }
    ]);
  await act(async () => {
    screen = Renderer.create(<Song />);
  });
  const list = screen!.root.findByType(VirtualizedList);
  await act(async () => {
    list.props.onViewableItemsChanged({
      viewableItems: [{ index: 0, isViewable: true }]
    });
    list.props.onLayout({ nativeEvent: { layout: { height: 400 } } });
    list.props.onContentSizeChange(360, 300);
    screen!.root
      .findAllByType(Action)
      .find((node) => node.props.label === "ScrollLyrics")!
      .props.onPress();
  });
  await act(async () => jest.advanceTimersByTime(5000));
  expect(usePreferences.getState().songs[1].position).toBe(0);
});

test("the lyric cursor follows wrapped runs in both directions", async () => {
  jest.useFakeTimers();
  const previous = AppState.currentState;
  AppState.currentState = "active";
  try {
    usePreferences.getState().updateSong(1, {
      fontSize: 16,
      accompaniment: "pattern",
      strum: "D-D-D-D-"
    });
    jest.mocked(crud.getAllItems).mockResolvedValue([{
      id: 1,
      title: "Wrapped",
      content: "[Am]One [C]two " + "middle ".repeat(30) + "[G]ending"
    }]);
    await act(async () => {
      screen = Renderer.create(<Song />);
    });
    await act(async () =>
      screen!.root.findAllByType(Action)
        .find((action) => action.props.accessibilityLabel === "SongAccompaniment")!
        .props.onPress()
    );
    const player = screen!.root.findByType(SongPlayback);
    const layouts = new Set();
    for (const position of [0, 1, 2, 1, 0]) {
      await act(async () => player.props.onPosition(position));
      const active = screen!.root.findAllByType(Text).filter(
        (node) => node.props.testID === "song-lyric-row" && node.props.onTextLayout
      );
      expect(active).toHaveLength(1);
      expect(textContent(active[0].props.children)).toContain(
        position === 2 ? "ending" : "One"
      );
      layouts.add(active[0].props.onTextLayout);
    }
    expect(layouts.size).toBe(3);
  } finally {
    AppState.currentState = previous;
  }
});

test("lyric highlighting reuses the player and closed chord sheet across chord changes", async () => {
  jest.useFakeTimers();
  const previous = AppState.currentState;
  AppState.currentState = "active";
  try {
    usePreferences.getState().updateSong(1, {
      accompaniment: "pattern",
      playOnLineSelect: true,
      strum: "D-D-D-D-"
    });
    jest.mocked(crud.getAllItems).mockResolvedValue([
      {
        id: 1,
        title: "Reading",
        content: Array.from(
          { length: 12 },
          (_, i) => `[Am]Line ${i} [C]words`
        ).join("\n")
      }
    ]);
    await act(async () => {
      screen = Renderer.create(<Song />);
    });
    await act(async () =>
      screen!.root
        .findAllByType(Action)
        .find(
          (action) => action.props.accessibilityLabel === "SongAccompaniment"
        )!
        .props.onPress()
    );
    const player = screen!.root.findByType(SongPlayback);
    const handlers = new Set();
    const sheets = new Set();
    const controls = new Set();
    const activeRows = new Set();
    const toolsButton = screen!.root
      .findAllByType(Action)
      .find((action) => action.props.accessibilityLabel === "SongTools")!;
    for (const position of [
      ...Array.from({ length: 24 }, (_, i) => i),
      0,
      7,
      23
    ]) {
      await act(async () => player.props.onPosition(position));
      handlers.add(player.findByType(WebView).props.onMessage);
      sheets.add(screen!.root.findByType(ChordSheet).props);
      controls.add(toolsButton.props);
      const rows = screen!.root
        .findAllByType(Text)
        .filter((node) => node.props.testID === "song-lyric-row");
      const highlighted = rows.filter((node) => node.props.onTextLayout);
      expect(highlighted).toHaveLength(1);
      expect(rows.indexOf(highlighted[0])).toBe(Math.floor(position / 2));
      activeRows.add(highlighted[0].props.onTextLayout);
    }
    expect([handlers.size, sheets.size, controls.size]).toEqual([1, 1, 1]);
    // One layout handler per line plus the three jumps back and forth.
    expect(activeRows.size).toBe(12 + 3);
    const row = screen!.root
      .findAllByType(Text)
      .find(
        (node) =>
          node.props.testID === "song-lyric-row" && node.props.onTextLayout
      )!;
    await act(async () =>
      row.props.onTextLayout({
        nativeEvent: {
          lines: [
            { text: "abc", x: 4, y: 0, width: 60, height: 24 },
            { text: "def", x: 8, y: 24, width: 30, height: 24 }
          ]
        }
      })
    );
    const cursor = screen!.root.findByProps({ testID: "song-playback-cursor" });
    const transform = StyleSheet.flatten(cursor.props.style).transform;
    const moveX = jest.spyOn(transform[0].translateX, "setValue");
    const moveY = jest.spyOn(transform[1].translateY, "setValue");
    await act(async () => {
      for (const progress of [0.25, 0.25, 0.5, 0.75, 0.75, 0.25])
        player.props.onPosition(23, progress);
    });
    expect(moveX.mock.calls.flat()).toEqual([34, 8, 23, 34]);
    expect(moveY.mock.calls.flat()).toEqual([0, 24, 0]);
    await act(async () => player.props.onPosition(0, 0.1));
    moveX.mockClear();
    moveY.mockClear();
    await act(async () => player.props.onPosition(0, 0.8));
    expect(moveX).not.toHaveBeenCalled();
    expect(moveY).not.toHaveBeenCalled();
    await act(async () => {
      usePreferences.getState().updateSong(1, { tempo: 107 });
    });
    expect(player.props.value.tempo).toBe(107);
    await act(async () => player.props.onStopped());
    expect(screen!.root.findAllByType(SongPlayback)).toHaveLength(0);
    expect(
      screen!.root.findAllByProps({ testID: "song-playback-cursor" })
    ).toHaveLength(0);
  } finally {
    AppState.currentState = previous;
  }
});

test("virtualized lyrics recover from an unmeasured playback row", async () => {
  jest.useFakeTimers();
  const { usePreferences } = require("../src/components/preferences");
  usePreferences
    .getState()
    .updateSong(1, { accompaniment: "pattern", strum: "D-D-D-D-" });
  jest.mocked(crud.getAllItems).mockResolvedValue([
    {
      id: 1,
      title: "Long lyrics",
      content: Array.from(
        { length: 240 },
        (_, index) => `[Am]Words for line ${index + 1}`
      ).join("\n")
    }
  ]);
  const scroll = jest
    .spyOn(FlatList.prototype, "scrollToIndex")
    .mockImplementation(() => {});
  const offset = jest
    .spyOn(FlatList.prototype, "scrollToOffset")
    .mockImplementation(() => {});
  await act(async () => {
    screen = Renderer.create(<Song />);
  });
  const list = screen!.root.findByType(FlatList);
  await act(async () =>
    screen!.root
      .findAllByType(Action)
      .find(
        (action) => action.props.accessibilityLabel === "SongAccompaniment"
      )!
      .props.onPress()
  );
  await act(async () =>
    screen!.root.findByType(SongPlayback).props.onPosition(200)
  );
  const jump = scroll.mock.lastCall![0];
  expect(jump.index).toBe(200);
  await act(async () =>
    list.props.onScrollToIndexFailed({
      index: jump.index,
      highestMeasuredFrameIndex: 4,
      averageItemLength: 60
    })
  );
  expect(offset).toHaveBeenLastCalledWith({ offset: 12000, animated: false });
  await act(async () => jest.advanceTimersByTimeAsync(100));
  expect(
    scroll.mock.calls.filter(([options]) => options.index === 200)
  ).toHaveLength(2);
  scroll.mockClear();
  await act(async () => list.props.onScrollBeginDrag());
  await act(async () =>
    screen!.root.findByType(SongPlayback).props.onPosition(201)
  );
  expect(scroll).not.toHaveBeenCalled();
  await act(async () =>
    list.props.onScrollEndDrag({ nativeEvent: { contentOffset: { y: 0 } } })
  );
  await act(async () => jest.advanceTimersByTimeAsync(749));
  expect(scroll).not.toHaveBeenCalled();
  await act(async () => jest.advanceTimersByTimeAsync(1));
  expect(scroll).toHaveBeenLastCalledWith({
    index: 201,
    viewPosition: 0.3,
    animated: true
  });
  await act(async () =>
    screen!.root.findByType(SongPlayback).props.onPosition(202)
  );
  expect(scroll).toHaveBeenLastCalledWith({
    index: 202,
    viewPosition: 0.3,
    animated: true
  });
  scroll.mockClear();
  const finalOffset = { nativeEvent: { contentOffset: { y: 960 } } };
  await act(async () => {
    list.props.onScrollBeginDrag();
    list.props.onScrollEndDrag(finalOffset);
    list.props.onMomentumScrollBegin();
    screen!.root.findByType(SongPlayback).props.onPosition(203);
  });
  await act(async () => jest.advanceTimersByTimeAsync(1000));
  expect(scroll).not.toHaveBeenCalled();
  await act(async () => list.props.onMomentumScrollEnd(finalOffset));
  await act(async () => jest.advanceTimersByTimeAsync(1));
  expect(scroll).toHaveBeenLastCalledWith({
    index: 203,
    viewPosition: 0.3,
    animated: true
  });
});

test.each([279, 280, 281, 360])("tab strip keeps the open action in one row at width %i", async (width) => {
  const openTabs = jest.fn();
  await act(async () => {
    screen = Renderer.create(
      <SongTabStrip
        tab={emptyTablature()}
        width={width}
        paddingLeft={12}
        paddingRight={12}
        selectedIndex={0}
        onOpenTabs={openTabs}
      />
    );
  });
  const open = screen!.root.findAllByProps({ testID: "song-tab-strip-open" })[0];
  expect(open.parent!.props.style.height).toBe(44);
  const labels = open.findAllByType(Text).filter((item) => item.props.children === "TabOpen");
  expect(labels).toHaveLength(width >= 280 ? 1 : 0);
  await act(async () => open.props.onPress());
  expect(openTabs).toHaveBeenCalledTimes(1);
});

test("the song reader's tab strip starts open and can be collapsed", async () => {
  const { usePreferences } = require("../src/components/preferences");
  const tab = emptyTablature();
  usePreferences.getState().updateSong(1, {
    tablature: {
      ...tab,
      barCount: 2,
      notes: [
        { string: 5, fret: 1, tick: 0, duration: 24 },
        { string: 5, fret: 3, tick: tabBarTicks(tab), duration: 24 }
      ]
    }
  });
  jest
    .mocked(crud.getAllItems)
    .mockResolvedValue([
      { id: 1, title: "Song", content: "[C]First line\n[G]Second line" }
    ]);
  await act(async () => {
    screen = Renderer.create(<Song />);
  });
  const toggle = () =>
    screen!.root.findAllByProps({ testID: "song-tab-strip-toggle" })[0];
  expect(screen!.root.findByType(TablatureBar).props).toMatchObject({
    bar: 0,
    readOnly: true,
    plainPreview: true
  });
  expect(
    screen!.root.findAllByProps({ accessibilityLabel: "TabNextBar" })
  ).toHaveLength(0);
  await act(async () => toggle().props.onPress());
  expect(screen!.root.findAllByType(TablatureBar)).toHaveLength(0);
  const open = screen!.root.findAllByProps({ testID: "song-tab-strip-open" })[0];
  expect(open.props.accessibilityLabel).toBe("TabOpenInPlay");
  await act(async () => open.props.onPress());
  expect(mockOpenTabs).toHaveBeenCalledWith("Tabs", {
    screen: "play",
    params: { tablatureSongId: 1, tablatureRequest: expect.any(Number) }
  });
  expect(screen!.root.findAllByType(TablatureBar)).toHaveLength(0);
  await act(async () => toggle().props.onPress());
  expect(screen!.root.findByType(TablatureBar).props.bar).toBe(0);
});

test("slow song autoscroll accumulates fractional motion without sending a native command each frame", async () => {
  jest.useFakeTimers();
  const frames = jest.spyOn(global, "requestAnimationFrame").mockImplementation(
    callback => setTimeout(() => callback(Date.now()), 16) as unknown as number
  );
  jest.spyOn(PixelRatio, "get").mockReturnValue(1);
  usePreferences.setState({
    songs: { 1: { ...defaultSongPreferences, speed: 4, position: 0 } }
  });
  jest
    .mocked(crud.getAllItems)
    .mockResolvedValue([{ id: 1, title: "Song", content: "Am\nWords" }]);
  await act(async () => {
    screen = Renderer.create(<Song />);
  });
  const view = screen!.root.findByType(ScrollView);
  const scroll = jest.spyOn(view.instance, "scrollTo");
  await act(async () => {
    view.props.onLayout({ nativeEvent: { layout: { height: 400 } } });
    view.props.onContentSizeChange(360, 1600);
    screen!.root
      .findAllByType(Action)
      .find((node) => node.props.label === "ScrollLyrics")!
      .props.onPress();
  });
  scroll.mockClear();
  frames.mockClear();
  await act(async () => jest.advanceTimersByTime(1000));
  expect(frames.mock.calls.length).toBeLessThanOrEqual(20);
  frames.mockRestore();
  expect(scroll.mock.calls.length).toBeLessThanOrEqual(5);
  expect(scroll.mock.lastCall?.[0]).toMatchObject({
    y: expect.any(Number),
    animated: false
  });
  expect((scroll.mock.lastCall?.[0] as { y: number }).y).toBeGreaterThanOrEqual(
    3
  );
});

test("silent autoscroll starts the tab cursor at the current reading offset", async () => {
  jest.useFakeTimers();
  const { usePreferences } = require("../src/components/preferences");
  const tab = {
    ...emptyTablature(),
    barCount: 4,
    notes: [{ string: 5, fret: 1, tick: 0, duration: 24 }]
  };
  usePreferences.getState().updateSong(1, { tablature: tab });
  jest
    .mocked(crud.getAllItems)
    .mockResolvedValue([
      { id: 1, title: "Song", content: "[C]First line\n[G]Second line" }
    ]);
  await act(async () => {
    screen = Renderer.create(<Song />);
  });
  const scroll = screen!.root
    .findAllByType(ScrollView)
    .find((node) => node.props.onContentSizeChange)!;
  await act(async () => {
    scroll.props.onLayout({ nativeEvent: { layout: { height: 400 } } });
    scroll.props.onContentSizeChange(360, 1200);
    scroll.props.onScroll({ nativeEvent: { contentOffset: { y: 400 } } });
    screen!.root
      .findAllByType(Action)
      .find((node) => node.props.label === "ScrollLyrics")!
      .props.onPress();
  });
  expect(
    screen!.root.findByType(TablatureBar).props.positionSource.getSnapshot()
  ).toBe(192);
  expect(screen!.root.findAllByType(SongPlayback)).toHaveLength(0);
});

test("silent autoscroll starts from the selected note when the whole score fits", async () => {
  jest.useFakeTimers();
  const tab = emptyTablature();
  const selectedTick = tabBarTicks(tab);
  const tablature = {
    ...tab,
    barCount: 2,
    notes: [
      { string: 5, fret: 1, tick: 0, duration: 24 },
      { string: 5, fret: 3, tick: selectedTick, duration: 24 }
    ]
  };
  usePreferences
    .getState()
    .updateSong(1, { tablature, playOnLineSelect: false });
  jest
    .mocked(crud.getAllItems)
    .mockResolvedValue([
      { id: 1, title: "Short score", content: tablatureText(tablature) }
    ]);
  await act(async () => {
    screen = Renderer.create(<Song />);
  });
  const list = screen!.root.findByType(VirtualizedList);
  const staff = () => screen!.root.findAllByType(TablatureBar)[0].props;
  const toggle = () =>
    screen!.root
      .findAllByType(Action)
      .find((action) => action.props.label === "ScrollLyrics")!
      .props.onPress();
  await act(async () => {
    list.props.onLayout({ nativeEvent: { layout: { height: 400 } } });
    list.props.onContentSizeChange(360, 300);
    list.props.onViewableItemsChanged({
      viewableItems: [{ index: 0, isViewable: true }]
    });
    staff().onSeek(selectedTick);
  });
  await act(async () => toggle());
  expect(staff().positionSource.getSnapshot()).toBe(selectedTick);
  await act(async () => jest.advanceTimersByTime(400));
  const movedTick = staff().positionSource.getSnapshot();
  expect(movedTick).toBeGreaterThan(selectedTick);
  await act(async () => toggle());
  await act(async () => jest.advanceTimersByTime(400));
  expect(staff().positionSource.getSnapshot()).toBe(movedTick);
  await act(async () => toggle());
  expect(staff().positionSource.getSnapshot()).toBe(movedTick);
  expect(screen!.root.findAllByType(SongPlayback)).toHaveLength(0);
});

test.each([
  [400, "button"],
  [440, "navigation"],
  [440, "drag"],
  [440, "quick drag"]
] as const)(
  "song autoscroll silently moves through tabs at height %s and stops through %s",
  async (height, stop) => {
    jest.useFakeTimers();
    const { usePreferences } = require("../src/components/preferences");
    const tab = emptyTablature();
    usePreferences.getState().updateSong(1, {
      speed: 18,
      position: 0,
      tablature: {
        ...tab,
        barCount: 2,
        notes: [
          { string: 5, fret: 1, tick: 0, duration: 24 },
          { string: 5, fret: 3, tick: tabBarTicks(tab), duration: 24 }
        ]
      }
    });
    jest
      .mocked(crud.getAllItems)
      .mockResolvedValue([
        { id: 1, title: "Song", content: "[C]First line\n[G]Second line" }
      ]);
    await act(async () => {
      screen = Renderer.create(<Song />);
    });
    const scroll = screen!.root
      .findAllByType(ScrollView)
      .find((node) => node.props.onContentSizeChange)!;
    const autoScroll = () =>
      screen!.root
        .findAllByType(Action)
        .find((node) => node.props.label === "ScrollLyrics")!;
    const cursor = () =>
      screen!.root.findByType(TablatureBar).props.positionSource.getSnapshot();
    await act(async () => {
      scroll.props.onLayout({ nativeEvent: { layout: { height: 400 } } });
      scroll.props.onContentSizeChange(360, height);
      autoScroll().props.onPress();
    });
    expect(cursor()).toBe(0);
    await act(async () => jest.advanceTimersByTime(800));
    const position = cursor();
    expect(position).toBeGreaterThan(0);
    expect(screen!.root.findAllByType(SongPlayback)).toHaveLength(0);
    if (stop === "navigation") {
      try {
        mockSongFocused = false;
        await act(async () => screen!.update(<Song />));
      } finally {
        mockSongFocused = true;
      }
      await act(async () => screen!.update(<Song />));
    } else if (stop === "drag" || stop === "quick drag") {
      await act(async () => {
        scroll.props.onScrollBeginDrag();
        if (stop === "quick drag") {
          scroll.props.onScrollEndDrag({
            nativeEvent: { contentOffset: { y: 20 } }
          });
        }
        jest.advanceTimersByTime(100);
      });
    } else {
      await act(async () => autoScroll().props.onPress());
    }
    await act(async () => jest.advanceTimersByTime(500));
    expect(cursor()).toBe(position);
    if (stop === "quick drag") {
      await act(async () => autoScroll().props.onPress());
      expect(cursor()).toBe(tabBarTicks(tab));
      await act(async () => jest.advanceTimersByTime(500));
      expect(cursor()).toBeGreaterThan(tabBarTicks(tab));
      expect(screen!.root.findAllByType(SongPlayback)).toHaveLength(0);
    }
  }
);

test("the song tab strip releases its playhead subscriptions when collapsed and resumes at the current bar", async () => {
  const tab = { ...emptyTablature(), barCount: 3 };
  let tick = 0;
  const listeners = new Set<() => void>();
  const source = {
    getSnapshot: () => tick,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    }
  };
  await act(async () => {
    screen = Renderer.create(
      <SongTabStrip
        tab={tab}
        width={320}
        paddingLeft={12}
        paddingRight={12}
        selectedIndex={0}
        positionSource={source}
      />
    );
  });
  expect(screen!.root.findByType(TablatureBar).props).toMatchObject({
    bar: 0,
    positionSource: source,
    smoothPlayback: true
  });
  await act(async () => {
    tick = tabBarTicks(tab);
    listeners.forEach((listener) => listener());
  });
  expect(screen!.root.findByType(TablatureBar).props.bar).toBe(1);
  const toggle = () =>
    screen!.root
      .findByProps({ testID: "song-tab-strip-toggle" })
      .props.onPress();
  expect(listeners.size).toBeGreaterThan(0);
  await act(async () => toggle());
  expect(listeners.size).toBe(0);
  expect(screen!.root.findAllByType(TablatureBar)).toHaveLength(0);
  tick = 2 * tabBarTicks(tab) + 0.5;
  await act(async () => toggle());
  expect(screen!.root.findByType(TablatureBar).props.bar).toBe(2);
  expect(listeners.size).toBeGreaterThan(0);
});

test("the song tab strip lets a horizontal drag override playback until the next bar", async () => {
  const tab = { ...emptyTablature(), barCount: 2 };
  let tick = 0;
  const listeners = new Set<() => void>();
  const source = {
    getSnapshot: () => tick,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    }
  };
  const scroll = jest
    .spyOn(ScrollView.prototype, "scrollTo")
    .mockImplementation(() => {});
  await act(async () => {
    screen = Renderer.create(
      <SongTabStrip
        tab={tab}
        width={60}
        paddingLeft={0}
        paddingRight={0}
        selectedIndex={0}
        positionSource={source}
      />
    );
  });
  const staff = () => screen!.root.findByType(TablatureBar);
  const strip = () => screen!.root.findByType(ScrollView);
  await act(async () => strip().props.onScrollBeginDrag?.());
  scroll.mockClear();
  await act(async () => staff().props.onPlayheadPosition(200));
  expect(scroll).not.toHaveBeenCalled();
  await act(async () => {
    tick = tabBarTicks(tab);
    listeners.forEach((listener) => listener());
  });
  scroll.mockClear();
  await act(async () => staff().props.onPlayheadPosition(200));
  expect(scroll).toHaveBeenCalledWith(
    expect.objectContaining({ animated: false })
  );
  scroll.mockClear();
  await act(async () => {
    strip().props.onLayout?.();
    staff().props.onPlayheadPosition(200);
  });
  expect(scroll).not.toHaveBeenCalled();
});

test("the song screen transposes chord and lyric rows together", async () => {
  const { usePreferences } = require("../src/components/preferences");
  usePreferences.getState().updateSong(1, { transpose: 1, capo: 0 });
  jest
    .mocked(crud.getAllItems)
    .mockResolvedValue([{ id: 1, title: "Alignment", content: "C G\na b" }]);
  await act(async () => {
    screen = Renderer.create(<Song />);
  });
  const rows = screen!.root
    .findAllByType(Text)
    .filter((node) =>
      ["song-chord-row", "song-lyric-row"].includes(node.props.testID)
    )
    .map((node) => textContent(node.props.children));
  expect(rows).toEqual(["C# G#", "a  b"]);
});

test("song settings do not end an active performance recording", async () => {
  const previousState = AppState.currentState;
  AppState.currentState = "active";
  try {
    jest.useFakeTimers();
    jest
      .spyOn(require("../src/components/permissions"), "default")
      .mockResolvedValue(true);
    jest.mocked(performanceAudio.start).mockResolvedValue("song-1-123.m4a");
    jest.mocked(performanceAudio.stop).mockResolvedValue("song-1-123.m4a");
    jest.mocked(performanceAudio.list).mockResolvedValue([]);
    jest
      .mocked(crud.getAllItems)
      .mockResolvedValue([{ id: 1, title: "Song", content: "Am\nWords" }]);
    await act(async () => {
      screen = Renderer.create(<Song />);
    });
    await act(async () =>
      screen!.root
        .findAllByType(Action)
        .find((node) => node.props.label === "RecordPerformance")!
        .props.onPress()
    );
    await act(async () =>
      screen!.root
        .find(
          (node) =>
            node.props.accessibilityLabel === "StartRecording" &&
            typeof node.props.onPress === "function"
        )
        .props.onPress()
    );
    expect(performanceAudio.start).toHaveBeenCalledTimes(1);
    jest.mocked(performanceAudio.stop).mockClear();
    await act(async () =>
      screen!.root
        .findAllByType(Action)
        .find((node) => node.props.accessibilityLabel === "SongTools")!
        .props.onPress()
    );
    expect(screen!.root.findByType(SongRecorder).props.active).toBe(true);
    expect(performanceAudio.stop).not.toHaveBeenCalled();
    await act(async () => screen!.unmount());
    screen = undefined;
    expect(performanceAudio.stop).toHaveBeenCalledTimes(1);
  } finally {
    AppState.currentState = previousState;
  }
});

test("an unmounted fingering cannot start a delayed native preview", async () => {
  jest.replaceProperty(performanceAudio, "preparedFingeringSupported", true);
  let resolve!: (prepared: boolean) => void;
  jest
    .mocked(performanceAudio.prepareFingering)
    .mockImplementation(async (_key, wave) =>
      wave
        ? await new Promise<boolean>((done) => {
            resolve = done;
          })
        : false
    );
  await act(async () => {
    screen = Renderer.create(
      <ChordSheet chord="Am" onChange={() => {}} onClose={() => {}} />
    );
  });
  await act(async () =>
    jest
      .mocked(AppState.addEventListener)
      .mock.calls.forEach(([, listener]) => listener("active"))
  );
  const card = screen!.root.findAll(
    (node) =>
      typeof node.props.onPressIn === "function" &&
      String(node.props.accessibilityLabel).startsWith("Fingering ")
  )[0];
  const key =
    "fingering:" +
    JSON.stringify([
      0,
      ...String(card.props.accessibilityLabel)
        .split(": ")[1]
        .split(", ")
        .map((fret) => (fret === "×" ? null : Number(fret)))
    ]);
  await act(async () => card.props.onPressIn());
  await act(async () =>
    screen!.root.findByType(WebView).props.onMessage({
      nativeEvent: {
        data: JSON.stringify({ type: "fingering", key, wave: "AAAA" })
      }
    })
  );
  await act(async () => screen!.unmount());
  screen = undefined;
  await act(async () => resolve(true));
  expect(performanceAudio.playPreparedGuitar).not.toHaveBeenCalled();
});

test("source tuning is visible in both the song and the editor", async () => {
  const { usePreferences } = require("../src/components/preferences");
  usePreferences.getState().updateSong(1, { sourceTuning: "D A D G B E" });
  const song = { id: 1, title: "Drop D", content: "D\nWords" };
  jest.mocked(crud.getAllItems).mockResolvedValue([song]);
  await act(async () => {
    screen = Renderer.create(<Song />);
  });
  expect(JSON.stringify(screen!.toJSON())).toContain("D A D G B E");
  await act(async () => screen!.unmount());
  const ActualEditor = jest.requireActual<
    typeof import("../src/screens/create-song-chords")
  >("../src/screens/create-song-chords").default;
  await act(async () => {
    screen = Renderer.create(<ActualEditor song={song} />);
  });
  expect(JSON.stringify(screen!.toJSON())).toContain("D A D G B E");
});

test.each(["android", "ios"] as const)(
  "cover actions offer cancellation on %s",
  async (platform) => {
    jest.replaceProperty(Platform, "OS", platform);
    const { usePreferences } = require("../src/components/preferences");
    usePreferences
      .getState()
      .updateSong(1, { cover: "data:image/jpeg;base64,/9j/2Q==" });
    const alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
    const ActualEditor = jest.requireActual<
      typeof import("../src/screens/create-song-chords")
    >("../src/screens/create-song-chords").default;
    await act(async () => {
      screen = Renderer.create(
        <ActualEditor song={{ id: 1, title: "Title", content: "Am\nWords" }} />
      );
    });
    await act(async () =>
      screen!.root
        .find(
          (node) =>
            node.props.accessibilityLabel === "ChangeSongCover" &&
            typeof node.props.onPress === "function"
        )
        .props.onPress()
    );
    const args = alert.mock.calls.at(-1)!;
    if (platform === "android") expect(args[2]!.length).toBeLessThanOrEqual(3);
    else
      expect(args[2]!.some((button) => button.style === "cancel")).toBe(true);
    expect(
      args[3]?.cancelable ||
        args[2]!.some((button) => button.style === "cancel")
    ).toBe(true);
  }
);

test.each(["C7(b9)", "Cmaj13", "C11"])(
  "extended chord notation survives transposition and practice: %s",
  (chord) => {
    const {
      transposeSong,
      songChordSequence
    } = require("../src/screens/song/chords");
    expect(transposeSong(`C ${chord} F`, 2)).toBe(
      `D ${chord.replace(/^C/, "D")} G`
    );
    expect(songChordSequence(`C ${chord} F`)).toEqual(["C", chord, "F"]);
  }
);

test.each(["Cm(maj7)", "CmMaj7", "Cø7", "C°7", "C+", "DbM9/Ab", "C6/9"])(
  "expanded parser preserves previously supported notation: %s",
  (chord) => {
    const {
      songChordSequence,
      transposeChord
    } = require("../src/screens/song/chords");
    expect(songChordSequence(chord)).toEqual([chord]);
    expect(transposeChord(chord, 2)).not.toBe(chord);
  }
);

test("an evicted native fingering is rebuilt from its rendered waveform and plays once", async () => {
  jest.replaceProperty(performanceAudio, "preparedFingeringSupported", true);
  let cached = false;
  jest
    .mocked(performanceAudio.prepareFingering)
    .mockImplementation(async (_key, wave) => {
      if (wave) cached = true;
      return cached;
    });
  await act(async () => {
    screen = Renderer.create(
      <ChordSheet chord="Am" onChange={() => {}} onClose={() => {}} />
    );
  });
  await act(async () =>
    jest
      .mocked(AppState.addEventListener)
      .mock.calls.forEach(([, listener]) => listener("active"))
  );
  const card = screen!.root.findAll(
    (node) =>
      typeof node.props.onPressIn === "function" &&
      String(node.props.accessibilityLabel).startsWith("Fingering ")
  )[0];
  const key =
    "fingering:" +
    JSON.stringify([
      0,
      ...String(card.props.accessibilityLabel)
        .split(": ")[1]
        .split(", ")
        .map((value) => (value === "×" ? null : Number(value)))
    ]);
  await act(async () =>
    screen!.root.findByType(WebView).props.onMessage({
      nativeEvent: {
        data: JSON.stringify({ type: "fingering", key, wave: "AAAA" })
      }
    })
  );
  cached = false;
  jest.mocked(performanceAudio.prepareFingering).mockClear();
  jest.mocked(performanceAudio.playPreparedGuitar).mockImplementation(() => {
    expect(cached).toBe(true);
  });
  await act(async () => card.props.onPressIn());
  expect(performanceAudio.prepareFingering).toHaveBeenCalledWith(key, "AAAA");
  expect(performanceAudio.playPreparedGuitar).toHaveBeenCalledTimes(1);
});

test("the initially highlighted Cm shape matches the recorded rhythm voicing", async () => {
  await act(async () => {
    screen = Renderer.create(
      <ChordSheet chord="Cm" onChange={() => {}} onClose={() => {}} />
    );
  });
  const selected = screen!.root.findAll(
    (node) =>
      typeof node.props.onPressIn === "function" &&
      node.props.accessibilityState?.selected &&
      String(node.props.accessibilityLabel).startsWith("Fingering ")
  );
  expect(selected).toHaveLength(1);
  expect(String(selected[0].props.accessibilityLabel).split(": ")[1]).toBe(
    "×, 3, 5, 5, 4, 3"
  );
});

test("all 24 recorded defaults and explicit selections use one fingering resolver", () => {
  const {
    recordedChordFrets,
    selectedChordShape
  } = require("../src/components/acoustic-player");
  const { chordShapes } = require("../src/screens/song/chords");
  expect(Object.keys(recordedChordFrets)).toHaveLength(24);
  for (const [chord, frets] of Object.entries(recordedChordFrets)) {
    expect(selectedChordShape(chord).frets).toEqual(frets);
    expect(chordShapes(chord)[selectedChordShape(chord).index]).toEqual(frets);
    expect(selectedChordShape(chord, 0).index).toBe(0);
  }
});

test.each(["[Intro]Am", "[Verse]C G", "[Verse] C G"])(
  "section chord row survives editor save/reopen/transposition: %s",
  (line) => {
    const {
      transposeSong,
      songChordSequence,
      songContentFromEditor
    } = require("../src/screens/song/chords");
    const original = `${line}\nHello words`;
    const saved = songContentFromEditor(original, chordsAboveLyrics(original));
    const reopened = transposeSong(saved, 0);
    expect(reopened).toContain(
      line.startsWith("[Intro]") ? "[Intro]" : "[Verse]"
    );
    expect(songChordSequence(reopened)).toEqual(
      line.startsWith("[Intro]") ? ["Am"] : ["C", "G"]
    );
    expect(chordsAboveLyrics(reopened).split("\n").at(-1)).toBe("Hello words");
    expect(songChordSequence(transposeSong(saved, 2))).toEqual(
      line.startsWith("[Intro]") ? ["Bm"] : ["D", "A"]
    );
  }
);

test.each([false, true])(
  "recording waits for foreground after permission and cancels on exit: %s",
  async (leave) => {
    jest.mocked(performanceAudio.list).mockResolvedValue([]);
    jest.mocked(performanceAudio.stop).mockResolvedValue(null);
    const previous = AppState.currentState;
    AppState.currentState = "active";
    const listeners = new Set<(state: AppStateStatus) => void>();
    jest
      .mocked(AppState.addEventListener)
      .mockImplementation((_event, callback) => {
        listeners.add(callback);
        return { remove: () => listeners.delete(callback) };
      });
    let grant!: (value: boolean) => void;
    jest
      .spyOn(require("../src/components/permissions"), "default")
      .mockImplementation(
        () =>
          new Promise<boolean>((resolve) => {
            grant = resolve;
          })
      );
    const onStart = jest.fn();
    const state = (value: "active" | "background") => {
      AppState.currentState = value;
      [...listeners].forEach((listener) => listener(value));
    };
    try {
      await act(async () => {
        screen = Renderer.create(
          <SongRecorder songId={1} active open onStart={onStart} />
        );
      });
      await act(async () => {
        screen!.root
          .find(
            (node) =>
              node.props.accessibilityLabel === "StartRecording" &&
              typeof node.props.onPress === "function"
          )
          .props.onPress();
      });
      await act(async () => state("background"));
      await act(async () => grant(true));
      expect(performanceAudio.start).not.toHaveBeenCalled();
      if (leave)
        await act(async () => {
          screen!.update(
            <SongRecorder songId={1} active={false} onStart={onStart} />
          );
        });
      await act(async () => state("active"));
      expect(performanceAudio.start).toHaveBeenCalledTimes(leave ? 0 : 1);
      expect(onStart).toHaveBeenCalledTimes(leave ? 0 : 1);
    } finally {
      AppState.currentState = previous;
    }
  }
);

test("the recording clock wakes at displayed seconds and stops with the take", async () => {
  jest.useFakeTimers();
  jest.mocked(performanceAudio.stop).mockResolvedValue("song-1-123.m4a");
  jest.spyOn(require("../src/components/permissions"), "default").mockResolvedValue(true);
  jest.mocked(performanceAudio.list).mockResolvedValue([]);
  jest.mocked(performanceAudio.start).mockResolvedValue("song-1-123.m4a");
  const previous = AppState.currentState;
  AppState.currentState = "active";
  try {
    await act(async () => {
      screen = Renderer.create(<SongRecorder songId={1} active open onStart={() => {}} />);
    });
    const button = (label: string) => screen!.root.find(node =>
      node.props.accessibilityLabel === label && typeof node.props.onPress === "function"
    );
    await act(async () => button("StartRecording").props.onPress());
    const scheduled = jest.spyOn(global, "setTimeout");
    const canceled = jest.spyOn(global, "clearTimeout");
    const before = Date.now();
    await act(async () => jest.advanceTimersToNextTimer());
    expect(Date.now() - before).toBe(1000);
    expect(button("StopRecording").props.label).toContain("0:01");
    const next = scheduled.mock.calls.findIndex(([, delay]) => delay === 1000);
    expect(next).toBeGreaterThanOrEqual(0);
    await act(async () => button("StopRecording").props.onPress());
    expect(canceled).toHaveBeenCalledWith(scheduled.mock.results[next].value);
  } finally {
    AppState.currentState = previous;
  }
});

test("finishing a stop after switching songs cannot reload the old recordings", async () => {
  jest
    .spyOn(require("../src/components/permissions"), "default")
    .mockResolvedValue(true);
  jest.mocked(performanceAudio.list).mockResolvedValue([]);
  jest.mocked(performanceAudio.start).mockResolvedValue("song-1-123.m4a");
  let finish!: (path: string | null) => void;
  jest.mocked(performanceAudio.stop).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      })
  );
  const onStart = jest.fn();
  const previous = AppState.currentState;
  AppState.currentState = "active";
  try {
    await act(async () => {
      screen = Renderer.create(
        <SongRecorder songId={1} active open onStart={onStart} />
      );
    });
    const press = (label: string) =>
      screen!.root
        .find(
          (node) =>
            node.props.accessibilityLabel === label &&
            typeof node.props.onPress === "function"
        )
        .props.onPress();
    await act(async () => press("StartRecording"));
    expect(onStart).toHaveBeenCalledTimes(1);
    await act(async () => press("StopRecording"));
    expect(performanceAudio.stop).toHaveBeenCalledTimes(1);
    await act(async () =>
      screen!.update(<SongRecorder songId={2} active open onStart={onStart} />)
    );
    expect(performanceAudio.list).toHaveBeenLastCalledWith(2);
    await act(async () => finish("song-1-123.m4a"));
    expect(performanceAudio.list).toHaveBeenLastCalledWith(2);
  } finally {
    AppState.currentState = previous;
  }
});

test("backgrounding and leaving the song share one pending recording stop", async () => {
  const previous = AppState.currentState;
  AppState.currentState = "active";
  let onState!: (state: AppStateStatus) => void;
  jest
    .mocked(AppState.addEventListener)
    .mockImplementation((_name, callback) => {
      onState = callback;
      return { remove: jest.fn() };
    });
  jest
    .spyOn(require("../src/components/permissions"), "default")
    .mockResolvedValue(true);
  jest.mocked(performanceAudio.list).mockResolvedValue([]);
  jest.mocked(performanceAudio.start).mockResolvedValue("song-1-123.m4a");
  let finish!: (path: string | null) => void;
  const stop = jest.mocked(performanceAudio.stop).mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      })
  );
  const onStart = jest.fn();
  try {
    await act(async () => {
      screen = Renderer.create(
        <SongRecorder songId={1} active open onStart={onStart} />
      );
    });
    await act(async () =>
      screen!.root
        .find(
          (node) =>
            node.props.accessibilityLabel === "StartRecording" &&
            typeof node.props.onPress === "function"
        )
        .props.onPress()
    );
    expect(onStart).toHaveBeenCalledTimes(1);
    await act(async () => onState("background"));
    await act(async () =>
      screen!.update(
        <SongRecorder songId={1} active={false} onStart={onStart} />
      )
    );
    expect(stop).toHaveBeenCalledTimes(1);
    await act(async () => finish(null));
  } finally {
    AppState.currentState = previous;
  }
});

test.each(["return", "song", "inactive", "background"])(
  "cancelled native recording startup cannot resume after losing focus: %s",
  async (change) => {
    const previous = AppState.currentState;
    AppState.currentState = "active";
    const listeners = new Set<(state: AppStateStatus) => void>();
    jest
      .mocked(AppState.addEventListener)
      .mockImplementation((_event, callback) => {
        listeners.add(callback);
        return { remove: () => listeners.delete(callback) };
      });
    jest.mocked(performanceAudio.list).mockResolvedValue([]);
    jest.mocked(performanceAudio.stop).mockResolvedValue(null);
    jest
      .spyOn(require("../src/components/permissions"), "default")
      .mockResolvedValue(true);
    let finish!: (path: string) => void;
    jest.mocked(performanceAudio.start).mockReturnValue(
      new Promise((resolve) => {
        finish = resolve;
      })
    );
    const onStart = jest.fn();
    try {
      await act(async () => {
        screen = Renderer.create(
          <SongRecorder songId={1} active open onStart={onStart} />
        );
      });
      const start = () =>
        screen!.root
          .find(
            (node) =>
              node.props.accessibilityLabel === "StartRecording" &&
              typeof node.props.onPress === "function"
          )
          .props.onPress();
      await act(async () => start());
      expect(performanceAudio.start).toHaveBeenCalledWith(1);
      if (change === "inactive" || change === "background") {
        for (const state of [change, "active"] as const)
          await act(async () => {
            AppState.currentState = state;
            listeners.forEach((listener) => listener(state));
          });
      }
      if (change === "return")
        await act(async () =>
          screen!.update(
            <SongRecorder songId={1} active={false} onStart={onStart} />
          )
        );
      if (change === "song" || change === "return")
        await act(async () =>
          screen!.update(
            <SongRecorder
              songId={change === "song" ? 2 : 1}
              active
              onStart={onStart}
            />
          )
        );
      await act(async () => finish("/performances/song-1-123.m4a"));
      expect(onStart).not.toHaveBeenCalled();
      expect(performanceAudio.stop).toHaveBeenCalledTimes(1);
      expect(
        screen!.root
          .findAllByType(Action)
          .some((node) => node.props.accessibilityLabel === "StopRecording")
      ).toBe(false);
      if (change === "inactive" || change === "background") {
        jest
          .mocked(performanceAudio.start)
          .mockResolvedValueOnce("song-1-124.m4a");
        await act(async () => start());
        expect(performanceAudio.start).toHaveBeenCalledTimes(2);
        expect(onStart).toHaveBeenCalledTimes(1);
      }
    } finally {
      AppState.currentState = previous;
    }
  }
);

test("unsupported song chord explains and disables rhythm auditions", async () => {
  await act(async () => {
    screen = Renderer.create(
      <SongTools
        initialTab="rhythm"
        content={"Am C6/9 G\nWords"}
        value={defaultSongPreferences}
        onChange={() => {}}
        onClose={() => {}}
      />
    );
  });
  const previews = screen!.root
    .findAllByType(Action)
    .filter((node) => String(node.props.label).startsWith("ListenRhythm:"));
  expect(previews).toHaveLength(rhythms.length);
  expect(previews.every((node) => node.props.disabled)).toBe(true);
  expect(
    screen!.root
      .findAllByType(Text)
      .some((node) => JSON.stringify(node.props.children).includes("C6/9"))
  ).toBe(true);
  expect(screen!.root.findAllByType(WebView)).toHaveLength(0);
});

test("ordinary chord rows preserve their order and existing inline markers", () => {
  const {
    transposeSong,
    songChordSequence
  } = require("../src/screens/song/chords");
  expect(transposeSong("C Dm\n Am\nабв", 0)).toBe("C Dm\n Am\nабв");
  expect(songChordSequence(transposeSong("C\nа[Am]б[Dm]в", 0))).toEqual([
    "C",
    "Am",
    "Dm"
  ]);
  const annotated = "C | G | (x2)\nHello there";
  expect(transposeSong(annotated, 2)).toBe("D | A | (x2)\nHello there");
  expect(songChordSequence(transposeSong(annotated, 2))).toEqual(["D", "A"]);
});

test("large consecutive chord blocks are processed once without changing content", () => {
  const { transposeSong } = require("../src/screens/song/chords");
  const content = "C\n".repeat(30000);
  const start = Date.now();
  expect(transposeSong(content, 0)).toBe(content);
  expect(Date.now() - start).toBeLessThan(2000);
});

test("only editor-origin rows fold after line insertion and intermediate invalid chord edits", () => {
  const {
    createSongEditorState,
    songContentFromEditor,
    songChordSequence
  } = require("../src/screens/song/chords");
  let content = "[C]а[Am]б[Dm]в\nAm C\nF G\nHello world";
  const state = createSongEditorState(content);
  let draft = "Header\n" + state.text;
  content = songContentFromEditor(content, draft, state);
  draft = draft.replace("C Dm", "Dma Dm");
  content = songContentFromEditor(content, draft, state);
  draft = draft.replace("Dma Dm", "D Dm");
  content = songContentFromEditor(content, draft, state);
  expect(content).toContain("[D]а[Am]б[Dm]в");
  expect(content).toContain("Am C\nF G\nHello world");
  expect(songChordSequence(content)).toEqual([
    "D",
    "Am",
    "Dm",
    "Am",
    "C",
    "F",
    "G"
  ]);
});

test.each([
  [2, ["1", "&"]],
  [3, ["1", "&", "a"]],
  [4, ["1", "e", "&", "a"]]
] as const)(
  "live rhythm counter follows division %s",
  async (division, expected) => {
    jest.useFakeTimers();
    const previousState = AppState.currentState;
    AppState.currentState = "active";
    try {
      await act(async () => {
        screen = Renderer.create(
          <SongTools
            initialTab="rhythm"
            content={"Am\nWords"}
            value={defaultSongPreferences}
            onChange={() => {}}
            onClose={() => {}}
          />
        );
      });
      const source = screen!.root.findByType(WebView).props.source.html;
      const tick = source.slice(
        source.indexOf("function tick(){"),
        source.indexOf("function prepareAudio(){")
      );
      const table = source.match(/const beatCounts=.*?;/)?.[0] ?? "";
      const counts: string[] = [];
      const count = { textContent: "" };
      const context = { currentTime: 0 };
      const vm = require("node:vm");
      const runtime = vm.createContext({
        playing: true,
        context,
        practice: false,
        start: 0,
        next: 0,
        tempo: 60,
        meter: 4,
        division,
        pattern: "-",
        step: 0,
        chords: ["Am"],
        singleStroke: false,
        activeFingering: 0,
        lastChord: -1,
        lastPosition: -1,
        reportPosition: false,
        reportStep: false,
        showCount: true,
        window: { ReactNativeWebView: { postMessage: jest.fn() } },
        arrangements: [],
        chordBeats: [],
        timedPlayback: null,
        bar: 0,
        slot: 0,
        patternSlot: 0,
        previousPattern: null,
        scheduled: [],
        count,
        timer: 0,
        setTimeout: () => 1,
        labels: {}
      });
      vm.runInContext(table + tick + "tick();", runtime);
      for (let position = 0; position < division; position++) {
        context.currentTime = (position + 0.01) / division;
        vm.runInContext("tick();", runtime);
        counts.push(count.textContent.split(" · ")[1]);
      }
      expect(counts).toEqual(expected);
    } finally {
      AppState.currentState = previousState;
    }
  }
);

test.each([16, 32])(
  "long chord and lyric rows wrap together without horizontal scrolling at font size %s",
  async (fontSize) => {
    jest.useFakeTimers();
    const { usePreferences } = require("../src/components/preferences");
    usePreferences
      .getState()
      .updateSong(1, { fontSize, transpose: 0, capo: 0 });
    jest.mocked(crud.getAllItems).mockResolvedValue([
      {
        id: 1,
        title: "Long line",
        content:
          "[Am]Сегодня я иду домой и напеваю эту длинную строчку, чтобы [G]услышать аккорд именно над этим словом в конце песни"
      }
    ]);
    await act(async () => {
      screen = Renderer.create(<Song />);
    });
    const horizontal = screen!.root
      .findAllByType(ScrollView)
      .filter((node) => node.props.horizontal);
    expect(horizontal).toHaveLength(0);
    const rows = screen!.root
      .findAllByType(Text)
      .filter((node) =>
        ["song-chord-row", "song-lyric-row"].includes(node.props.testID)
      );
    expect(rows.length).toBeGreaterThan(2);
    expect(
      rows.every(
        (row) =>
          require("react-native").StyleSheet.flatten(row.props.style)
            .fontSize === fontSize
      )
    ).toBe(true);
    const text = rows.map((row) => textContent(row.props.children));
    const g = text.findIndex(
      (line, index) =>
        rows[index].props.testID === "song-chord-row" && line.includes("G")
    );
    expect(g).toBeGreaterThanOrEqual(0);
    expect(text[g].indexOf("G")).toBe(text[g + 1].indexOf("услышать"));
    expect(
      rows
        .filter((row) => row.props.testID === "song-lyric-row")
        .map((row) => textContent(row.props.children).trim())
        .join(" ")
    ).toContain("аккорд именно над этим словом в конце песни");
  }
);

test("transposing the song updates chords without rebuilding its timed text", async () => {
  jest.useFakeTimers();
  const timedText = jest.spyOn(
    require("../src/screens/song/chords"),
    "timedSongContent"
  );
  usePreferences.getState().updateSong(1, { transpose: 0, capo: 0 });
  jest
    .mocked(crud.getAllItems)
    .mockResolvedValue([
      { id: 1, title: "Transpose", content: "C\nA line of lyrics" }
    ]);
  try {
    await act(async () => {
      screen = Renderer.create(<Song />);
    });
    timedText.mockClear();
    await act(async () =>
      usePreferences.getState().updateSong(1, { transpose: 2 })
    );
    expect(timedText).not.toHaveBeenCalled();
    expect(
      screen!.root
        .findAllByType(Text)
        .some((node) => node.props.accessibilityLabel === "D, Fingering")
    ).toBe(true);
  } finally {
    timedText.mockRestore();
  }
});

test("known editor-origin lyric Am remains text in song view", async () => {
  jest.useFakeTimers();
  require("../src/components/preferences")
    .usePreferences.getState()
    .updateSong(1, { transpose: 0, capo: 0 });
  jest
    .mocked(crud.getAllItems)
    .mockResolvedValue([
      { id: 1, title: "Text", content: "[C]A[Am]m\nNext line" }
    ]);
  await act(async () => {
    screen = Renderer.create(<Song />);
  });
  expect(
    screen!.root
      .findAllByType(Text)
      .filter((node) => node.props.accessibilityLabel === "Am, Fingering")
  ).toHaveLength(1);
  expect(
    screen!.root
      .findAllByType(Text)
      .some(
        (node) =>
          node.props.testID === "song-lyric-row" &&
          textContent(node.props.children) === "Am"
      )
  ).toBe(true);
});

test("known editor chord rows retain musical order when their lyric is cleared", () => {
  const {
    createSongEditorState,
    songContentFromEditor,
    songChordSequence
  } = require("../src/screens/song/chords");
  const source = "[C]а[Am]б[Dm]в";
  const state = createSongEditorState(source);
  const result = songContentFromEditor(
    source,
    state.text.replace(/абв$/, ""),
    state
  );
  expect(songChordSequence(result)).toEqual(["C", "Am", "Dm"]);
});

test.each(["[C]Am", "A[C]m", "[C]Am[Dm]", "[C]Am [G]Dm"])(
  "all explicit inline lyrics retain their identity across transpose and editor round trips: %s",
  (source) => {
    const {
      createSongEditorState,
      songContentFromEditor,
      songChordSequence,
      transposeSong,
      transposeChord
    } = require("../src/screens/song/chords");
    for (const shift of [-2, 0, 2]) {
      const content = transposeSong(source, shift);
      expect(content.replace(/\[[^\]]+\]/g, "")).toBe(
        source.replace(/\[[^\]]+\]/g, "")
      );
      const expected = songChordSequence(source).map((chord: string) =>
        transposeChord(chord, shift)
      );
      expect(songChordSequence(content)).toEqual(expected);
      const state = createSongEditorState(content);
      expect(state.groups).toHaveLength(1);
      const saved = songContentFromEditor(
        content,
        state.text + "\nWords!",
        state
      );
      expect(saved).toBe(content + "\nWords!");
      expect(songChordSequence(saved)).toEqual(expected);
      expect(transposeSong(saved, 0)).toBe(saved);
    }
  }
);

test.each([
  "before confirmation",
  "during deletion",
  "return during deletion",
  "close and reopen",
  "failed removal",
  "same song"
])(
  "recording deletion stays with its song (%s)",
  async (transition) => {
    const alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
    const take = (id: number) => ({
      path: `/performances/song-${id}-123.m4a`,
      date: 123,
      bytes: 1000
    });
    let deleted = false;
    jest.mocked(performanceAudio.list).mockImplementation(async (id) =>
      id === 1 && deleted ? [] : [take(id)]
    );
    let finish!: (result: boolean) => void;
    jest.mocked(performanceAudio.remove).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        })
    );
    const onStart = jest.fn();
    await act(async () => {
      screen = Renderer.create(
        <SongRecorder songId={1} active open onStart={onStart} />
      );
    });
    const control = (label: string) =>
      screen!.root
        .findAllByType(Action)
        .find((node) => node.props.accessibilityLabel === label);
    await act(async () => control("DeleteTake")!.props.onPress());
    const confirm = alert.mock.calls.at(-1)![2]!
      .find((entry) => entry.style === "destructive")!.onPress!;
    const switchSong = () =>
      screen!.update(<SongRecorder songId={2} active onStart={onStart} />);
    if (transition === "close and reopen") {
      await act(async () => screen!.root.findByType(Sheet).props.onClose());
      await act(async () => control("RecordPerformance")!.props.onPress());
      await act(async () => confirm());
      expect(performanceAudio.remove).not.toHaveBeenCalled();
      expect(control("ListenTake")).toBeDefined();
      return;
    }
    if (transition === "before confirmation")
      await act(async () => switchSong());
    await act(async () => confirm());
    if (transition === "before confirmation") {
      expect(performanceAudio.remove).not.toHaveBeenCalled();
    } else {
      expect(performanceAudio.remove).toHaveBeenCalledWith(take(1).path);
      if (transition === "failed removal") {
        await act(async () => finish(false));
        expect(alert).toHaveBeenLastCalledWith(
          "RecordingError",
          "RecordingErrorHint"
        );
        expect(control("ListenTake")!.props.disabled).toBeFalsy();
        return;
      }
      if (transition === "during deletion" || transition === "return during deletion")
        await act(async () => switchSong());
      if (transition === "return during deletion")
        await act(async () =>
          screen!.update(<SongRecorder songId={1} active onStart={onStart} />)
        );
      deleted = true;
      await act(async () => finish(true));
    }
    if (transition === "same song" || transition === "return during deletion") {
      expect(control("ListenTake")).toBeUndefined();
    } else {
      expect(performanceAudio.list).toHaveBeenLastCalledWith(2);
      await act(async () => control("ListenTake")!.props.onPress());
      expect(performanceAudio.play).toHaveBeenCalledWith(take(2).path);
    }
  }
);

test("a delayed recording list from the previous song cannot replace current takes", async () => {
  const current = {
    path: "/performances/song-2-456.m4a",
    date: 456,
    bytes: 1000
  };
  let finish!: (takes: (typeof current)[]) => void;
  jest.mocked(performanceAudio.list).mockImplementation((id) =>
    id === 1
      ? new Promise((resolve) => {
          finish = resolve;
        })
      : Promise.resolve([current])
  );
  const onStart = jest.fn();
  await act(async () => {
    screen = Renderer.create(
      <SongRecorder songId={1} active open onStart={onStart} />
    );
  });
  await act(async () =>
    screen!.update(<SongRecorder songId={2} active onStart={onStart} />)
  );
  expect(performanceAudio.list).toHaveBeenLastCalledWith(2);
  await act(async () =>
    finish([{ ...current, path: "/performances/song-1-123.m4a" }])
  );
  await act(async () =>
    screen!.root
      .findAllByType(Action)
      .find((node) => node.props.accessibilityLabel === "ListenTake")!
      .props.onPress()
  );
  expect(performanceAudio.play).toHaveBeenCalledWith(current.path);
});

test.each(["screen", "background"])(
  "leaving and returning during playback startup cannot revive a stopped take: %s",
  async (leave) => {
    const previousState = AppState.currentState;
    AppState.currentState = "active";
    const listeners = new Set<(state: AppStateStatus) => void>();
    jest
      .mocked(AppState.addEventListener)
      .mockImplementation((_event, listener) => {
        listeners.add(listener);
        return { remove: () => listeners.delete(listener) };
      });
    const take = {
      path: "/performances/song-1-123.m4a",
      date: 123,
      bytes: 1000
    };
    jest.mocked(performanceAudio.list).mockResolvedValue([take]);
    let finish!: (duration: number) => void;
    jest.mocked(performanceAudio.play).mockReturnValue(
      new Promise((resolve) => {
        finish = resolve;
      })
    );
    const onStart = jest.fn();
    await act(async () => {
      screen = Renderer.create(
        <SongRecorder songId={1} active open onStart={onStart} />
      );
    });
    await act(async () => {
      screen!.root
        .findAllByType(Action)
        .find((node) => node.props.accessibilityLabel === "ListenTake")!
        .props.onPress();
    });
    if (leave === "screen") {
      await act(async () =>
        screen!.update(
          <SongRecorder songId={1} active={false} onStart={onStart} />
        )
      );
      await act(async () =>
        screen!.update(<SongRecorder songId={1} active onStart={onStart} />)
      );
    } else {
      for (const state of ["background", "active"] as const) {
        await act(async () => {
          AppState.currentState = state;
          [...listeners].forEach((listener) => listener(state));
        });
      }
    }
    // Stop is issued when ownership is lost, before the native reply. A
    // delayed reply must not stop audio that may now belong to another screen.
    expect(performanceAudio.stopPlayback).toHaveBeenCalled();
    jest.mocked(performanceAudio.stopPlayback).mockClear();
    await act(async () => finish(20000));
    expect(performanceAudio.stopPlayback).not.toHaveBeenCalled();
    await act(async () =>
      screen!.root
        .findAllByType(Action)
        .find((node) => node.props.label === "RecordPerformance")!
        .props.onPress()
    );
    expect(
      screen!.root
        .findAllByType(Action)
        .some((node) => node.props.accessibilityLabel === "StopPlayback")
    ).toBe(false);
    AppState.currentState = previousState;
  }
);

test.each([false, true])(
  "late recording list cannot reopen after deactivation, reactivated=%s",
  async (reactivate) => {
    let finish!: (takes: []) => void;
    jest.mocked(performanceAudio.list).mockReturnValue(
      new Promise((resolve) => {
        finish = resolve;
      })
    );
    const onStart = jest.fn();
    await act(async () => {
      screen = Renderer.create(
        <SongRecorder songId={1} active onStart={onStart} />
      );
    });
    await act(async () =>
      screen!.root
        .findAllByType(Action)
        .find((node) => node.props.label === "RecordPerformance")!
        .props.onPress()
    );
    await act(async () =>
      screen!.update(
        <SongRecorder songId={1} active={false} onStart={onStart} />
      )
    );
    if (reactivate)
      await act(async () =>
        screen!.update(<SongRecorder songId={1} active onStart={onStart} />)
      );
    await act(async () => finish([]));
    expect(
      screen!.root.findAllByType(require("../src/screens/song/tools").Sheet)
    ).toHaveLength(0);
  }
);

test("a closed fingering sheet does not prepare an audio bank or mount a WebView", async () => {
  jest.useFakeTimers();
  const previous = AppState.currentState;
  AppState.currentState = "active";
  jest.replaceProperty(performanceAudio, "preparedFingeringSupported", true);
  jest.mocked(performanceAudio.prepareFingering).mockResolvedValue(false);
  const bank = jest.spyOn(acousticPlayer, "acousticBank");
  const onChange = jest.fn();
  const onClose = jest.fn();
  try {
    await act(async () => {
      screen = Renderer.create(
        <ChordSheet
          chord="Am"
          visible={false}
          onChange={onChange}
          onClose={onClose}
        />
      );
    });
    await act(async () => jest.advanceTimersByTime(100));
    expect(bank).not.toHaveBeenCalled();
    expect(performanceAudio.prepareFingering).not.toHaveBeenCalled();
    expect(screen!.root.findAllByType(WebView)).toHaveLength(0);
    await act(async () =>
      screen!.update(
        <ChordSheet chord="Am" onChange={onChange} onClose={onClose} />
      )
    );
    expect(screen!.root.findAllByType(WebView)).toHaveLength(1);
    await act(async () =>
      screen!.update(
        <ChordSheet
          chord="Am"
          visible={false}
          onChange={onChange}
          onClose={onClose}
        />
      )
    );
    await act(async () => jest.advanceTimersByTime(100));
    expect(bank).not.toHaveBeenCalled();
    expect(screen!.root.findAllByType(WebView)).toHaveLength(0);
  } finally {
    AppState.currentState = previous;
  }
});

test("backgrounded rhythm controls defer bank preparation until the app is active", async () => {
  jest.useFakeTimers();
  const previous = AppState.currentState;
  AppState.currentState = "background";
  const prepare = jest.spyOn(acousticInstrument, "prepareAcousticInstrument");
  try {
    await act(async () => {
      screen = Renderer.create(
        <ChordSheet chord="Am" onChange={() => {}} onClose={() => {}} />
      );
    });
    await act(async () => jest.advanceTimersByTime(100));
    expect(prepare).not.toHaveBeenCalled();
    expect(screen!.root.findAllByType(WebView)).toHaveLength(0);
    await act(async () => {
      AppState.currentState = "active";
      jest
        .mocked(AppState.addEventListener)
        .mock.calls.forEach(([, listener]) => listener("active"));
    });
    await act(async () => jest.runAllTimersAsync());
    expect(prepare).toHaveBeenCalledTimes(1);
    expect(screen!.root.findAllByType(WebView)).toHaveLength(1);
  } finally {
    AppState.currentState = previous;
  }
});

test("a burst of recording events shares one pending read and one refresh", async () => {
  let listener!: (event: PerformanceEvent) => void;
  const subscription = performanceAudio.listen(() => {});
  jest.spyOn(performanceAudio, "listen").mockImplementation((callback) => {
    listener = callback;
    return subscription;
  });
  const take = { path: "/performances/song-1-123.m4a", date: 123, bytes: 1000 };
  let finish!: (takes: (typeof take)[]) => void;
  const list = jest.mocked(performanceAudio.list);
  list
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        })
    )
    .mockResolvedValue([take]);
  await act(async () => {
    screen = Renderer.create(
      <SongRecorder songId={1} active open onStart={() => {}} />
    );
  });
  await act(async () => {
    listener({ state: "processing", uri: take.path });
    listener({ state: "saved", uri: take.path });
  });
  expect(list).toHaveBeenCalledTimes(1);
  await act(async () => finish([]));
  expect(list).toHaveBeenCalledTimes(2);
  expect(screen!.root.findByType(FlatList).props.data).toEqual([take]);
});

test("a large recording library mounts a bounded visible list and retains all takes", async () => {
  const takes = Array.from({ length: 500 }, (_, index) => ({
    path: `/performances/song-1-${index}.m4a`,
    date: index,
    bytes: 1000
  }));
  jest.mocked(performanceAudio.list).mockResolvedValue(takes);
  await act(async () => {
    screen = Renderer.create(
      <SongRecorder songId={1} active open browseOnly onStart={() => {}} />
    );
  });
  const list = screen!.root.findByType(FlatList);
  expect(list.props.data).toEqual(takes);
  const visible = screen!.root
    .findAllByType(Action)
    .filter((node) => node.props.accessibilityLabel === "ListenTake");
  expect(visible.length).toBeGreaterThan(0);
  expect(visible.length).toBeLessThanOrEqual(12);
  expect(
    screen!.root.findByType(require("../src/screens/song/tools").Sheet).props
      .scrollable
  ).toBe(false);
});

test.each(["close", "background", "change"] as const)(
  "obsolete rhythm preparation is canceled after %s and never reaches the WebView",
  async (leave) => {
    jest.useFakeTimers();
    const previous = AppState.currentState;
    AppState.currentState = "active";
    jest.replaceProperty(performanceAudio, "preparedFingeringSupported", false);
    const requests: {
      signal: AbortSignal;
      chords: string[];
      finish: (chunks: string[]) => void;
    }[] = [];
    jest
      .spyOn(acousticInstrument, "prepareAcousticInstrument")
      .mockImplementation(
        (spec, signal) =>
          new Promise((resolve) => {
            requests.push({
              signal,
              chords: spec.chords,
              finish: (chunks) => resolve({ chunks, bankStart: chunks.length })
            });
          })
      );
    const injectJavaScript = jest.fn();
    const onChange = jest.fn();
    const onClose = jest.fn();
    try {
      await act(async () => {
        screen = Renderer.create(
          <ChordSheet chord="Am" onChange={onChange} onClose={onClose} />,
          { createNodeMock: () => ({ injectJavaScript }) }
        );
      });
      await act(async () =>
        screen!.root.findByType(WebView).props.onMessage({
          nativeEvent: { data: "ready" }
        })
      );
      expect(requests).toHaveLength(1);
      const first = requests[0];
      if (leave === "background") {
        await act(async () => {
          AppState.currentState = "background";
          jest
            .mocked(AppState.addEventListener)
            .mock.calls.forEach(([, listener]) => listener("background"));
        });
      } else {
        await act(async () =>
          screen!.update(
            <ChordSheet
              chord={leave === "change" ? "C" : "Am"}
              visible={leave !== "close"}
              onChange={onChange}
              onClose={onClose}
            />
          )
        );
      }
      expect(first.signal.aborted).toBe(true);
      await act(async () => first.finish(['{"chords":["obsolete"]}']));
      await act(async () => jest.runAllTimersAsync());
      expect(
        injectJavaScript.mock.calls.some(([script]) =>
          script.startsWith("window.beginInstrument(")
        )
      ).toBe(false);
      if (leave === "change") {
        const latest = requests.at(-1)!;
        expect(latest.chords).toEqual(["C"]);
        expect(latest.signal.aborted).toBe(false);
        await act(async () =>
          latest.finish([JSON.stringify({ chords: latest.chords })])
        );
        await act(async () => jest.runAllTimersAsync());
        const chunks: string[] = [];
        let received: unknown;
        const receiver = {
          beginInstrument: () => {
            chunks.length = 0;
          },
          appendInstrument: (_token: number, chunk: string) =>
            chunks.push(chunk),
          finishInstrument: () => {
            received = JSON.parse(chunks.join(""));
          }
        };
        for (const [script] of injectJavaScript.mock.calls) {
          if (
            /^window\.(beginInstrument|appendInstrument|finishInstrument)\(/.test(
              script
            )
          )
            require("node:vm").runInNewContext(script, { window: receiver });
        }
        expect(received).toEqual({ chords: ["C"] });
      }
    } finally {
      AppState.currentState = previous;
    }
  }
);
