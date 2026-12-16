import React from "react";
jest.mock("../src/screens/tuner/MicrophoneStream", () => ({
  setKeepAwake: jest.fn()
}));
import initialValues from "../src/screens/create-song-chords/formik/initial-values";
import { sourceSong } from "../src/components/song-autofill/source-metadata";
import Renderer, { act } from "react-test-renderer";
import {
  AccessibilityInfo,
  DeviceEventEmitter,
  Alert,
  AppState,
  NativeModules
} from "react-native";
import type { SQLTransaction } from "react-native-sqlite-2";
import * as localChords from "../src/components/local-song-chords";
import { db } from "../src/components/database";
import checkMicPermission from "../src/components/permissions";
import { usePreferences } from "../src/components/preferences";
import {
  analyzeDevOnlineSong,
  devOnlineSongEndpoint
} from "../src/components/song-autofill/dev-online-song";
import {
  lookupSongContent,
  lookupSongTempo
} from "../src/components/song-autofill/lyrics";
import RecognizeSong from "../src/screens/recognize-song";
import CreateChordSong, {
  type FormValues
} from "../src/screens/create-song-chords";
import { sourceArrangement } from "../src/screens/song/rhythms";
import { Action } from "../src/screens/song/tools";
import { emptyTablature } from "../src/components/tablature";

jest.mock("react-native-safe-area-context", () => ({
  SafeAreaProvider: require("react-native").View,
  SafeAreaView: require("react-native").View,
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 })
}));
jest.mock("../src/components/database", () => ({
  db: { transaction: jest.fn() }
}));
jest.mock("../src/components/permissions", () => jest.fn());
jest.mock("../src/components/song-autofill/dev-online-song", () => ({
  analyzeDevOnlineSong: jest.fn(),
  devOnlineSongEndpoint: jest.fn()
}));
jest.mock("../src/components/song-autofill/lyrics", () => ({
  ...jest.requireActual("../src/components/song-autofill/lyrics"),
  lookupSongContent: jest.fn(),
  lookupSongTempo: jest.fn()
}));
jest.mock("../src/components/library-files", () => ({
  readRemoteSongCover: jest.fn().mockResolvedValue(""),
  readSongCover: jest.fn(),
  fileCanceled: () => false,
  importedSong: jest.fn(),
  readLibraryFile: jest.fn()
}));
jest.mock("react-i18next", () => ({ useTranslation: () => ({ t: String }) }));
jest.mock("../src/locales", () => ({ t: String }));
jest.mock("@react-navigation/native", () => ({
  useRoute: () => ({ params: mockParams }),
  useNavigation: () => mockNavigation,
  usePreventRemove: jest.fn(),
  useFocusEffect: (callback: () => void) =>
    require("react").useEffect(callback, [callback])
}));

let mockParams: {
  mode?: "mic" | "auto";
  autoStart?: boolean;
  requestId?: string;
  draft?: FormValues;
  notice?: string;
};
const mockNavigation = {
  navigate: jest.fn(),
  replace: jest.fn(),
  dispatch: jest.fn()
};
const previousNative = NativeModules.SongRecognition;
const previousAppState = AppState.currentState;
let screen: Renderer.ReactTestRenderer | undefined;
let writes: { sql: string; args: unknown[] }[];
const arrangementText = [
  "Picking: eight",
  "[Verse]",
  "Strumming: four",
  "[Am]First example words [G]for this verse",
  "[Chorus]",
  "Picking: 6/8",
  "[F]Other example words [C]for the chorus"
].join("\n");
const pickedChart = {
  id: 1,
  title: "Track",
  artist: "Artist",
  album: "Picked",
  duration: null,
  source: "Akkords.pro" as const,
  url: "https://akkords.pro/songs/artist/track/",
  content: arrangementText,
  hasChords: true,
  tempo: 92,
  rhythm: sourceArrangement(arrangementText)
};
const strummedChart = {
  ...pickedChart,
  id: 2,
  album: "Strummed",
  url: "https://akkords.pro/songs/artist/track-strummed/",
  content: "Strumming: six\n[Dm]Different words [G]for this version",
  tempo: 118,
  rhythm: sourceArrangement("Strumming: six")
};
const plainChart = {
  ...pickedChart,
  id: 3,
  album: "Plain",
  url: "https://akkords.pro/songs/artist/track-plain/",
  content: "[Em]Only the words [C]and chords are specified",
  tempo: undefined,
  rhythm: undefined
};

test("imports the published Behind Blue Eyes picking as playable tabs and saves only song words", async () => {
  const content = [
    "Limp Bizkit Behind blue eyes",
    "Artist:Limp Bizkit",
    "Song:Behind blue eyes",
    "Album:Result may vary",
    "Tabber:Pawanman",
    "This song is very very beautiful song in contrast to there old music.",
    "intro",
    "E|------0---------0--------0--------0--------0--------0--------0--------0-------|",
    "B|-----0-0-------3-3-----3--3-3---3--3-3---3--3-3---3--3-3---0--0-0---0--0-0----|",
    "G|---------0--------0---2-2--2---2-2--2-----0--0-----0--0-----2--2-----2--2-----|",
    "D|----2-----2---0----0-0--------0---------2--------2--------2--------2----------|",
    "A|---2---------2-------------------------3--------3--------0--------0-----------|",
    "E|--0---------3-----------------------------------------------------------------|",
    "verse 1",
    "E|------0-------0-------0--------0--------0--------0----000-0-0-|",
    "B|-----0-0-----3-3----3--3-3---3--3-3---3--3-3---3--3-3-000-0-0-|",
    "G|--------0-------0--2-2--2---2-2--2-----0--0-----0--0--222-2-2-|",
    "D|----2-------0-----0--------0---------2--------2-------222-2-2-|",
    "A|---2-------2------------------------3--------3--------000-0-0-|",
    "E|--0-------3-------------------------------------------000-0-0-|",
    "Chorus",
    "   C    D    G",
    "|-0----0----3-",
    "|-1----3----0-",
    "|-0----2----0-",
    "|-2----0----0-",
    "|-3----0----2-",
    "|-0----0----3-",
    "LYRICS",
    "no one knows what it's like",
    "CHORUS",
    "      C    D                G",
    "but my dreams they aren't as empty"
  ].join("\n");
  const draft = await openEditor({ ...plainChart, content });
  expect(draft.content).not.toMatch(
    /E\||Tabber:|Artist:|very very beautiful|\|-0/
  );
  const displayed = require("../src/screens/song/chords").createSongEditorState(
    draft.content
  ).text;
  expect(displayed).toContain("no one knows what it's like");
  expect(displayed).toContain("but my dreams they aren't as empty");
  const persisted = await save();
  expect(
    persisted.tablature.notes.every((note: { fret: number }) => note.fret <= 3)
  ).toBe(true);
  expect(persisted.tablature.notes).toContainEqual(
    expect.objectContaining({ string: 0, fret: 0, tick: 0 })
  );
  expect(persisted.tablature.notes).toContainEqual(
    expect.objectContaining({ string: 5, fret: 0 })
  );
  expect(
    require("../src/components/tablature").normalizeTablature(
      persisted.tablature
    )
  ).toEqual(persisted.tablature);
});

test("imports chord annotations inside provider tab rows through the song form", async () => {
  const content = [
    "Intro: Em  G6  D5(9)  C9  A5(9)",
    "E|-[Em]---------0--------[G6]---------0------------ ",
    "B|------------0------------------3--------- ",
    "G|-------0------0-----------0------0------- ",
    "D|-----2----------0-------0----------0----- ",
    "A|---2------------------2------------------ ",
    "E|-0----------------3---------------------- ",
    "",
    "Verso 1:",
    "N[Em]o one knows what it's l[G6]ike, to be the b[D5(9)]ad man,",
    "To be the s[C9]ad man, beh[A5(9)]ind blue eyes"
  ].join("\n");
  const draft = await openEditor({ ...plainChart, content });
  expect(draft.content).not.toMatch(/[EBGDA]\|/);
  expect(draft.content).toContain("N[Em]o one knows");
  const persisted = await save();
  expect(persisted.tablature.notes).toContainEqual(
    expect.objectContaining({ string: 0, fret: 0, tick: 0 })
  );
  expect(persisted.tablature.notes).toContainEqual(
    expect.objectContaining({ string: 1, fret: 2 })
  );
});

async function openEditor(
  chart: typeof pickedChart | typeof plainChart,
  fallback?: number
) {
  const imported = sourceSong(chart.content, chart.tempo ?? fallback);
  const draft = {
    ...initialValues,
    ...imported,
    title: chart.title,
    fk_band: { ...initialValues.fk_band, name: chart.artist },
    tempo: chart.tempo ?? imported.tempo ?? fallback,
    rhythm: chart.rhythm ?? imported.rhythm
  };
  mockParams = { draft };
  await act(async () => {
    screen = Renderer.create(<CreateChordSong />);
  });
  return draft;
}

async function save() {
  await act(async () =>
    screen!.root
      .findAllByType(Action)
      .find((node) => node.props.label === "SaveSong")!
      .props.onPress()
  );
  expect(mockNavigation.replace).toHaveBeenLastCalledWith("Song", {
    id: "73"
  });
  const saved = writes.find((write) => write.args[0] === "song:73:0");
  expect(saved).toBeDefined();
  return JSON.parse(String(saved!.args[1]));
}

beforeEach(() => {
  mockParams = { mode: "mic" };
  AppState.currentState = "active";
  writes = [];
  usePreferences.setState({ songs: {}, saveError: false });
  jest
    .spyOn(globalThis, "fetch")
    .mockRejectedValue(new Error("Unexpected unit-test network request"));
  jest.spyOn(Alert, "alert").mockImplementation(() => {});
  jest
    .spyOn(AccessibilityInfo, "isReduceMotionEnabled")
    .mockResolvedValue(true);
  jest.mocked(checkMicPermission).mockResolvedValue(true);
  jest.mocked(devOnlineSongEndpoint).mockResolvedValue(undefined);
  jest.mocked(lookupSongTempo).mockResolvedValue(undefined);
  jest.mocked(lookupSongContent).mockResolvedValue([pickedChart]);
  NativeModules.SongRecognition = {
    recognizeMicrophone: jest.fn().mockResolvedValue({
      title: "Track",
      artist: "Artist",
      source: "Shazam"
    }),
    cancel: jest.fn().mockResolvedValue(undefined)
  };
  jest.mocked(db.transaction).mockImplementation((body, _error, success) => {
    const tx: SQLTransaction = {
      executeSql: (sql, args, done) => {
        writes.push({ sql: String(sql), args: args ?? [] });
        done?.(tx, {
          insertId: sql.startsWith("INSERT INTO bands") ? 11 : 73,
          rowsAffected: 1,
          rows: { length: 0, item: jest.fn() }
        });
      }
    };
    body(tx);
    success?.();
  });
});

test("a local analysis failure offers retry without switching to a published chart", async () => {
  mockParams = { mode: "auto", autoStart: true, requestId: "local-audio" };
  let fail!: (error: Error) => void;
  jest
    .spyOn(localChords, "recognizeMatchedLocalSong")
    .mockImplementationOnce((_, onPhase) => {
      onPhase("analyzing");
      return new Promise((_, reject) => {
        fail = reject;
      });
    });
  await act(async () => {
    screen = Renderer.create(<RecognizeSong />);
  });
  expect(JSON.stringify(screen!.toJSON())).toContain(
    "LocalChordsFindingChords"
  );
  await act(async () => {
    DeviceEventEmitter.emit("FreeTuneAnalysisProgress", 47);
    DeviceEventEmitter.emit("FreeTuneAnalysisProgress", 26);
  });
  expect(
    screen!.root.findByProps({ accessibilityRole: "progressbar" }).props
      .accessibilityValue.now
  ).toBe(47);
  await act(async () => fail(new Error("AudioDecodeFailed")));
  expect(lookupSongContent).not.toHaveBeenCalled();
  expect(devOnlineSongEndpoint).not.toHaveBeenCalled();
  expect(JSON.stringify(screen!.toJSON())).toContain("AddSongRetryChords");
  expect(mockNavigation.replace).not.toHaveBeenCalled();
});

test.each(["mic", "auto"] as const)(
  "recognition in %s mode opens the analyzed recording without a chart lookup",
  async (mode) => {
    mockParams = { mode, autoStart: true, requestId: "online-audio" };
    const endpoint = "http://localhost:8081/__freetune_chords/online-audio";
    const tablature = {
      ...emptyTablature(92),
      notes: [{ string: 0, fret: 5, tick: 0, duration: 24 }]
    };
    jest.mocked(devOnlineSongEndpoint).mockResolvedValue(endpoint);
    jest.mocked(analyzeDevOnlineSong).mockResolvedValueOnce({
      title: "Track",
      artist: "Artist",
      duration: 4,
      tempo: 92,
      segments: [{ start: 0, end: 4, chord: "Am", confidence: 1 }],
      tablature
    });
    await act(async () => {
      screen = Renderer.create(<RecognizeSong />);
    });
    expect(analyzeDevOnlineSong).toHaveBeenCalledWith(
      endpoint,
      expect.objectContaining({ title: "Track", artist: "Artist" }),
      expect.any(Function),
      expect.any(AbortSignal)
    );
    expect(lookupSongContent).not.toHaveBeenCalled();
    if (mode === "mic") {
      const edit = screen!.root.find(
        (node) =>
          node.props.accessibilityLabel === "AddSongEditResult" &&
          typeof node.props.onPress === "function"
      );
      await act(async () => edit.props.onPress());
    }
    const openDraft =
      mode === "auto" ? mockNavigation.replace : mockNavigation.navigate;
    expect(openDraft).toHaveBeenCalledWith(
      "createSong",
      expect.objectContaining({
        draft: expect.objectContaining({
          content: expect.stringContaining("Am"),
          tablature,
          tempo: 92
        })
      })
    );
  }
);

afterEach(async () => {
  expect(globalThis.fetch).not.toHaveBeenCalled();
  if (screen) await act(async () => screen!.unmount());
  screen = undefined;
  NativeModules.SongRecognition = previousNative;
  AppState.currentState = previousAppState;
  jest.restoreAllMocks();
  jest.clearAllMocks();
});

test("imported chart saves picking plus section rhythms", async () => {
  const draft = await openEditor(pickedChart, 144);
  expect(draft.tempo).toBe(92);
  const expected = {
    tempo: 92,
    strum: "B3231323",
    strumMeter: 4,
    strumDivision: 2,
    strumPreset: "pick-eight",
    rhythmSections: {
      verse: {
        strum: "D-U-D-U-",
        strumMeter: 4,
        strumDivision: 2,
        strumPreset: "four"
      },
      chorus: {
        strum: "B32123",
        strumMeter: 2,
        strumDivision: 3,
        strumPreset: "pick-six"
      }
    }
  };
  const persisted = await save();
  expect(persisted).toMatchObject(expected);
  expect(usePreferences.getState().songs[73]).toEqual(persisted);
  expect(
    writes.find((write) => write.sql.startsWith("INSERT INTO songs"))
  ).toMatchObject({
    args: ["Track", arrangementText, 11, "track"]
  });
});

test("recognition carries an automatically found guitar score through the editor and atomic save", async () => {
  const tablature = {
    ...emptyTablature(92),
    tuning: [38, 43, 48, 53, 57, 62],
    notes: [{ string: 1, fret: 0, tick: 0, duration: 24 }],
    arrangementSource: {
      name: "GtpTabs.com",
      url: "https://gtptabs.com/tabs/1/artist/track.html"
    }
  };
  jest
    .spyOn(localChords, "recognizeMatchedLocalSong")
    .mockResolvedValueOnce({
      title: "Track",
      artist: "Artist",
      tempo: 92,
      duration: 4,
      segments: [{ start: 0, end: 4, chord: "Am", confidence: 1 }],
      tablature
    });
  mockParams = { mode: "auto", autoStart: true, requestId: "local" };
  await act(async () => {
    screen = Renderer.create(<RecognizeSong />);
  });
  mockParams = mockNavigation.replace.mock.calls.at(-1)![1];
  expect(mockParams.draft?.tablature).toEqual(tablature);
  await act(async () => screen!.update(<CreateChordSong />));
  expect((await save()).tablature).toMatchObject(tablature);
});

test.each([
  { fallback: 137, next: strummedChart, expectedTempo: 118 },
  { fallback: 137, next: plainChart, expectedTempo: 137 },
  { fallback: undefined, next: plainChart, expectedTempo: undefined }
])(
  "importing $next.album restores its settings with external tempo $fallback",
  async ({ fallback, next, expectedTempo }) => {
    const draft = await openEditor(next, fallback);
    expect(draft.content).toBe(next.content);
    expect(draft.tempo).toBe(expectedTempo);
    expect(draft.rhythm).toEqual(next.rhythm);
    const persisted = await save();
    expect(persisted).toMatchObject({
      tempo: expectedTempo ?? 80,
      strum: next === strummedChart ? "D-DU-UDU" : "",
      strumPreset: next === strummedChart ? "six" : "",
      rhythmSections: {}
    });
    expect(usePreferences.getState().songs[73]).toEqual(persisted);
    expect(lookupSongContent).not.toHaveBeenCalled();
  }
);

test.each([NaN, 201, 137])(
  "the audio analysis tempo supersedes metadata %s",
  async (tempo) => {
    NativeModules.SongRecognition.recognizeMicrophone.mockResolvedValue({
      title: "Track",
      artist: "Artist",
      source: "Shazam",
      tempo
    });
    jest
      .spyOn(localChords, "recognizeMatchedLocalSong")
      .mockResolvedValueOnce({
        title: "Track",
        artist: "Artist",
        tempo: 96,
        duration: 4,
        segments: [{ start: 0, end: 4, chord: "Am", confidence: 1 }]
      });
    mockParams = { mode: "auto", autoStart: true, requestId: "tempo" };
    await act(async () => {
      screen = Renderer.create(<RecognizeSong />);
    });
    expect(mockNavigation.replace.mock.calls.at(-1)![1].draft.tempo).toBe(96);
    expect(lookupSongTempo).not.toHaveBeenCalled();
  }
);
