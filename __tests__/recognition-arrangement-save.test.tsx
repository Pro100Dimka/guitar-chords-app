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
import { defaultSongPreferences, normalizeSongPreferences, usePreferences } from "../src/components/preferences";
import { analyzeOnlineRecording } from "../src/components/song-autofill/online-recording";
import {
  lookupSongContent,
  lookupSongTempo
} from "../src/components/song-autofill/lyrics";
import RecognizeSong from "../src/screens/recognize-song";
import LocalSongChords from "../src/screens/library/local-song-chords";
import CreateChordSong, {
  type FormValues
} from "../src/screens/create-song-chords";
import { sourceArrangement } from "../src/screens/song/rhythms";
import { Action } from "../src/screens/song/tools";
import { emptyTablature, TAB_MAX_NOTES } from "../src/components/tablature";

jest.mock("react-native-safe-area-context", () => ({
  SafeAreaProvider: require("react-native").View,
  SafeAreaView: require("react-native").View,
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 })
}));
jest.mock("../src/components/database", () => ({
  db: { transaction: jest.fn() }
}));
jest.mock("../src/components/permissions", () => jest.fn());
jest.mock("../src/components/song-autofill/online-recording", () => ({
  analyzeOnlineRecording: jest.fn()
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

async function editContent(content: string) {
  const form = screen!.root.findAll(
    node => node.props.formik && node.props.name === "title"
  )[0].props.formik;
  await act(async () => { await form.setFieldValue("content", content); });
}

async function submit() {
  await act(async () =>
    screen!.root
      .findAllByType(Action)
      .find((node) => node.props.label === "SaveSong")!
      .props.onPress()
  );
}

async function save() {
  await submit();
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
  usePreferences.setState({
    songs: {},
    saveError: false,
    modalAnalysis: "device"
  });
  jest
    .spyOn(globalThis, "fetch")
    .mockRejectedValue(new Error("Unexpected unit-test network request"));
  jest.spyOn(Alert, "alert").mockImplementation((_title, _message, buttons) => buttons?.[0].onPress?.());
  jest
    .spyOn(AccessibilityInfo, "isReduceMotionEnabled")
    .mockResolvedValue(true);
  jest.mocked(checkMicPermission).mockResolvedValue(true);
  jest.mocked(analyzeOnlineRecording).mockResolvedValue(null);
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
  expect(analyzeOnlineRecording).not.toHaveBeenCalled();
  expect(JSON.stringify(screen!.toJSON())).toContain("AddSongRetryChords");
  expect(mockNavigation.replace).not.toHaveBeenCalled();
});

const recordingSource = {
  name: "LiveMuz",
  url: "https://livemuz.com/song/test/",
  credit: "Artist — Track"
};

test("a resumed catalog analysis keeps its source through editing and saving", async () => {
  const resume = {
    job: "1".repeat(64), hash: "b".repeat(64), title: "Track", artist: "Artist",
    percent: 70, expires: Date.now() + 60000
  };
  jest.spyOn(localChords, "recognizeLocalSong").mockResolvedValueOnce({
    title: resume.title, artist: resume.artist, duration: 4, tempo: 120,
    segments: [{ start: 0, end: 4, chord: "Am", confidence: 1 }],
    contentSource: recordingSource
  });
  const edit = jest.fn();
  await act(async () => {
    screen = Renderer.create(<LocalSongChords resume={resume} onEdit={edit} />);
  });
  expect(edit).toHaveBeenCalledTimes(1);
  mockParams = { draft: edit.mock.calls[0][0] };
  expect(mockParams.draft?.contentSource).toEqual(recordingSource);
  await act(async () => screen!.update(<CreateChordSong />));
  expect(screen!.root.findByProps({ accessibilityLabel: "SongContentSource" })).toBeDefined();
  expect(JSON.stringify(screen!.toJSON())).toContain(recordingSource.credit);
  const persisted = await save();
  expect(persisted).toMatchObject({
    contentSource: recordingSource, tempo: 120,
    chordTiming: { tempo: 120, cues: [{ chord: "Am", beats: 8 }] }
  });
  const song = { id: 73, title: resume.title, content: mockParams.draft!.content };
  mockParams = {};
  await act(async () => {
    usePreferences.setState({ songs: { 73: normalizeSongPreferences(persisted) } });
    screen!.update(<CreateChordSong key="reopened" song={song} />);
  });
  expect(screen!.root.findByProps({ accessibilityLabel: "SongContentSource" })).toBeDefined();
  expect(JSON.stringify(screen!.toJSON())).toContain(recordingSource.credit);
});

test.each(["mic", "auto"] as const)(
  "recognition in %s mode opens the analyzed recording without a chart lookup",
  async (mode) => {
    mockParams = { mode, autoStart: true, requestId: "online-audio" };
    const tablature = {
      ...emptyTablature(92),
      notes: [{ string: 0, fret: 5, tick: 0, duration: 24 }]
    };
    jest.mocked(analyzeOnlineRecording).mockResolvedValueOnce({
      contentSource: recordingSource,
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
    expect(analyzeOnlineRecording).toHaveBeenCalledWith(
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
          contentSource: recordingSource,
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

test.each([
  ["title", undefined, "six", "pick-eight"],
  ["lyrics", arrangementText.replace("First example", "Edited"), "six", "pick-eight"],
  ["general rhythm", arrangementText.replace("Picking: eight", "Strumming: four"), "four", "pick-eight"],
  ["verse rhythm", arrangementText.replace("Strumming: four", "Strumming: six"), "six", "six"],
  ["first verse instruction", "[Verse]\nStrumming: six\n[Am]Words", "six", "six", "[Verse]\n[Am]Words"],
  ["removed verse instruction", arrangementText.replace("Strumming: four\n", ""), "six", undefined],
  ["last verse instruction", "[Verse]\n[Am]Words", "six", undefined, "[Verse]\nPicking: eight\n[Am]Words"],
  ["last general instruction", "[Am]Words", "", "pick-eight", "Strumming: six\n[Am]Words"],
  ["oversized tab with unchanged instructions",
    "Picking: eight\n[Am]Words\n" + [..."EBGDAE"].map(
      string => string + "|" + "0".repeat(Math.floor(TAB_MAX_NOTES / 6) + 1)
    ).join("\n"), "six", "pick-eight", "Picking: eight\n[Am]Words"],
  ["plain lyrics", "[Am]New words", "six", "pick-eight", "[Am]Words"]
] as const)(
  "editing the %s of a saved chart only imports changed rhythm instructions",
  async (change, content, general, verse, original: string = arrangementText) => {
    const manual = sourceArrangement("Strumming: six\n[Verse]\nPicking: eight\n[Chorus]\nStrumming: four")!;
    usePreferences.setState({ songs: { 73: { ...defaultSongPreferences, ...manual } } });
    const song = { id: 73, title: "Track", content: original };
    const finish = jest.fn();
    await act(async () => {
      screen = Renderer.create(<CreateChordSong song={song} setIsEdit={finish} />);
    });
    const form = screen!.root.findAll(node => node.props.formik && node.props.name === "title")[0].props.formik;
    await act(async () => {
      if (change === "title") await form.setFieldValue("title", "New title");
      else await form.setFieldValue("content", content);
    });
    await submit();
    expect(finish).toHaveBeenCalledWith(false);
    const saved = writes.find(write => write.args[0] === "song:73:0");
    const persisted = JSON.parse(String(saved!.args[1]));
    const expected = sourceArrangement([
      ...(general ? ["Strumming: " + general] : []),
      ...(verse ? ["[Verse]", verse === "six" ? "Strumming: six" : "Picking: eight"] : []),
      "[Chorus]", "Strumming: four"
    ].join("\n"))!;
    expect(persisted).toMatchObject(expected);
    expect(persisted.rhythmSections).toEqual(expected.rhythmSections);
    expect(persisted.strumPreset).toBe(general);
    expect(persisted.rhythmSections.verse?.strumPreset).toBe(verse);
    expect(persisted.rhythmSections.chorus).toEqual(manual.rhythmSections.chorus);
    expect(usePreferences.getState().songs[73]).toEqual(persisted);
  }
);

test.each([
  ["new tempo", "[Am]Words", "Tempo: 118\n[Am]Words", 118],
  ["changed tempo", "Tempo: 92\n[Am]Words", "Tempo: 126\n[Am]Words", 126],
  ["unchanged tempo", "Tempo: 92\n[Am]Words", "Tempo: 92\n[Am]Edited", 103],
  ["conflict", "Tempo: 92\n[Am]Words", "Tempo: 92\nTempo: 118\n[Am]Words", 103]
] as const)("saving a song with %s respects explicit edits", async (_, original, content, expected) => {
  usePreferences.setState({ songs: { 73: { ...defaultSongPreferences, tempo: 103 } } });
  const song = { id: 73, title: "Track", content: original };
  await act(async () => {
    screen = Renderer.create(<CreateChordSong song={song} setIsEdit={jest.fn()} />);
  });
  await editContent(content);
  await submit();
  expect(writes.find(write => write.sql.startsWith("UPDATE songs"))?.args[1]).toBe(content);
  const saved = writes.find(write => write.args[0] === "song:73:0");
  expect(JSON.parse(String(saved!.args[1])).tempo).toBe(expected);
  expect(usePreferences.getState().songs[73].tempo).toBe(expected);
});

test.each([
  ["changed", arrangementText.replace("Strumming: four", "Strumming: six")],
  ["removed", arrangementText.replace("Strumming: four\n", "")]
])("first save of an imported draft includes %s rhythm instructions", async (_, content) => {
  await openEditor(pickedChart);
  await editContent(content);
  const persisted = await save();
  expect(writes.find(write => write.sql.startsWith("INSERT INTO songs"))?.args[1]).toBe(content);
  expect(persisted.rhythmSections).toEqual(sourceArrangement(content)!.rhythmSections);
  expect(usePreferences.getState().songs[73]).toEqual(persisted);
});

test("a new tempo applies to pasted tabs and preserves provider rhythms outside the lyrics", async () => {
  await openEditor({ ...pickedChart, content: plainChart.content });
  await editContent(["Tempo: 121", "E|-0-", "B|---", "G|---", "D|---", "A|---", "E|---", plainChart.content].join("\n"));
  const persisted = await save();
  expect(persisted).toMatchObject({
    ...pickedChart.rhythm,
    tempo: 121,
    tablature: { tempo: 121 }
  });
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
  jest.spyOn(localChords, "recognizeMatchedLocalSong").mockResolvedValueOnce({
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
    jest.spyOn(localChords, "recognizeMatchedLocalSong").mockResolvedValueOnce({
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
