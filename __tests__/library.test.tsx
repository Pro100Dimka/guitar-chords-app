import { pick } from "@react-native-documents/picker";
import React from "react";
import Renderer, { act } from "react-test-renderer";
import {
  ActivityIndicator,
  AppState,
  FlatList,
  Image,
  NativeModules,
  Platform,
  StyleSheet,
  TextInput,
  Text
} from "react-native";
import Library from "../src/screens/library";
import MaterialCommunityIcons from "react-native-vector-icons/MaterialCommunityIcons";
import glyphs from "react-native-vector-icons/glyphmaps/MaterialCommunityIcons.json";
import SearchBar from "../src/screens/library/search";
import { Action, Sheet } from "../src/screens/song/tools";
import { getAllItems } from "../src/components/database/crud";
import { requestSongDeletion } from "../src/components/library-files";
import * as premium from "../src/components/modal-analysis";
import {
  defaultSongPreferences,
  usePreferences
} from "../src/components/preferences";

jest.mock("../src/components/library-files", () => ({
  requestSongDeletion: jest.fn()
}));
jest.mock("react-native-safe-area-context", () => ({
  SafeAreaView: require("react-native").View,
  useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 })
}));

jest.mock("../src/components/database/crud", () => ({
  getAllItems: jest.fn()
}));
jest.mock("../src/locales", () => ({ t: String }));
jest.mock("../src/screens/library/library-item", () => () => null);
jest.mock("../src/screens/tuner/MicrophoneStream", () => ({
  setKeepAwake: jest.fn()
}));
jest.mock("react-native-vector-icons/Ionicons", () => "Icon");
jest.mock("@react-navigation/native", () => ({
  useIsFocused: () => mockFocused,
  useNavigation: () => ({
    navigate: mockNavigate,
    isFocused: () => mockFocused
  }),
  useFocusEffect: (callback: () => void) =>
    require("react").useEffect(
      () => (mockFocused ? callback() : undefined),
      [callback, mockFocused]
    )
}));

let screen: Renderer.ReactTestRenderer;
let mockFocused = true;
const mockNavigate = jest.fn();
const songs = Array.from({ length: 10 }, (_, id) => ({
  id,
  title: `Song ${id}`
}));

test("library search uses a short hint and keeps its descriptive accessibility label", async () => {
  const setFilters = jest.fn();
  await act(async () => {
    screen = Renderer.create(
      <SearchBar
        setFilters={setFilters}
        onAdd={jest.fn()}
        onFilter={jest.fn()}
        filtered={false}
      />
    );
  });
  try {
    const search = screen.root.findByType(TextInput);
    expect(search.props.placeholder).toBe("Search");
    expect(search.props.accessibilityLabel).toBe("SearchSongs");
    expect(search.props.disableFullscreenUI).toBe(true);
    await act(async () => {
      search.props.onSubmitEditing({ nativeEvent: { text: "  Muse  " } });
    });
    expect(setFilters).toHaveBeenLastCalledWith("Muse");
  } finally {
    await act(async () => screen.unmount());
  }
});

test("a queued song press checks library focus at dispatch time", async () => {
  const { default: LibraryItem } = jest.requireActual(
    "../src/screens/library/library-item"
  );
  await act(async () => {
    screen = Renderer.create(<LibraryItem song={{ id: 7, title: "Song" }} />);
  });
  const press = screen.root.findByProps({ testID: "song-card-7" }).props
    .onPress;
  mockFocused = false;
  await act(async () => press());
  expect(mockNavigate).not.toHaveBeenCalled();
  mockFocused = true;
  await act(async () => press());
  expect(mockNavigate).toHaveBeenCalledWith("Song", { id: "7" });
});

test("library rows request image decoding sized for the cover", async () => {
  const { default: LibraryItem } = jest.requireActual(
    "../src/screens/library/library-item"
  );
  await act(async () => {
    screen = Renderer.create(<LibraryItem song={{ id: 1, title: "Song" }} />);
  });
  const cover = screen.root.findByType(Image);
  expect(cover.props.resizeMethod).toBe("resize");
  expect(StyleSheet.flatten(cover.props.style)).toMatchObject({
    width: 56,
    height: 56
  });
});

test("a compact library sheet keeps its frame above the home indicator", async () => {
  const safeArea = jest
    .spyOn(require("react-native-safe-area-context"), "useSafeAreaInsets")
    .mockReturnValue({ top: 59, right: 0, bottom: 34, left: 0 });
  try {
    await act(async () => {
      screen = Renderer.create(
        <Sheet compact title="AddSongTitle" onClose={jest.fn()}>
          <Text>Manual</Text>
        </Sheet>
      );
    });
    const panel = screen.root.findAll((node) =>
      Array.isArray(node.props.edges)
    )[0];
    expect(panel.props.edges).toEqual([]);
    expect(StyleSheet.flatten(panel.props.style)).toMatchObject({
      marginBottom: 34,
      flexShrink: 1
    });
  } finally {
    safeArea.mockRestore();
  }
});

test.each(["Favorites", "RecentSongs"])(
  "large %s collections work with a 999-parameter SQLite limit",
  async (collection) => {
    const previous = usePreferences.getState().songs;
    usePreferences.setState({
      songs: Object.fromEntries(
        Array.from({ length: 1001 }, (_, index) => [
          index + 1,
          { ...defaultSongPreferences, favorite: true, opened: index + 1 }
        ])
      )
    });
    const selected = [{ id: 1001, title: "Selected song" }];
    jest.spyOn(console, "info").mockImplementation(() => {});
    jest.mocked(getAllItems).mockImplementation(async (query) => {
      if ((query.parameters?.length ?? 0) > 999)
        throw new Error("too many SQL variables");
      return selected;
    });
    try {
      await act(async () => {
        screen = Renderer.create(<Library />);
      });
      await act(async () => screen.root.findByType(SearchBar).props.onFilter());
      await act(async () =>
        screen.root
          .findAllByType(Action)
          .find((node) => node.props.label === collection)!
          .props.onPress()
      );
      expect(screen.root.findByType(FlatList).props.data).toEqual(selected);
      expect(
        jest.mocked(getAllItems).mock.calls.at(-1)![0].parameters?.length ?? 0
      ).toBeLessThan(999);
      if (collection === "RecentSongs") {
        const queries = jest
          .mocked(getAllItems)
          .mock.calls.map(([query]) => query)
          .filter((query) => query.ids);
        expect(queries.every((query) => query.ids!.length <= 100)).toBe(true);
        expect(queries.every((query) => query.orderBy === undefined)).toBe(
          true
        );
      }
    } finally {
      usePreferences.setState({ songs: previous });
    }
  }
);

test.each([
  ["ios", false, false],
  ["ios", true, true],
  ["android", false, true]
] as const)(
  "%s with native iOS recognition %s offers only supported song entry methods",
  async (platform, hasIOSRecognizer, canRecognize) => {
    jest.replaceProperty(Platform, "OS", platform);
    const previousRecognition = Object.getOwnPropertyDescriptor(
      NativeModules,
      "SongRecognition"
    );
    if (hasIOSRecognizer) {
      Object.defineProperty(NativeModules, "SongRecognition", {
        configurable: true,
        value: { recognizeMicrophone: jest.fn() }
      });
    }
    try {
      jest.mocked(getAllItems).mockResolvedValue(songs);
      await act(async () => {
        screen = Renderer.create(<Library />);
      });
      await act(async () => screen.root.findByType(SearchBar).props.onAdd());
      const options = screen.root.findAll(
        (node) =>
          ["AddSongManual", "AutofillRecognize"].includes(
            node.props.accessibilityLabel
          ) && typeof node.props.onPress === "function"
      );
      expect(options.map((node) => node.props.accessibilityLabel)).toEqual(
        canRecognize
          ? ["AddSongManual", "AutofillRecognize"]
          : ["AddSongManual"]
      );
      for (const label of [
        "AutofillRecognizeMic",
        "AutofillRecognizePlayback",
        "AutofillRecognizeFile",
        "ImportSong"
      ])
        expect(
          screen.root.findAll((node) => node.props.accessibilityLabel === label)
        ).toHaveLength(0);
      if (canRecognize) {
        await act(async () => options[1].props.onPress());
        expect(mockNavigate).toHaveBeenLastCalledWith("recognizeSong", {
          mode: "auto",
          fromLibrary: true,
          autoStart: true,
          requestId: expect.any(String)
        });
      }
    } finally {
      if (previousRecognition)
        Object.defineProperty(
          NativeModules,
          "SongRecognition",
          previousRecognition
        );
      else delete NativeModules.SongRecognition;
    }
  }
);

test.each([
  ["ios", false],
  ["android", false],
  ["ios", true],
  ["android", true]
] as const)(
  "%s opens the filled editor once after audio selection (leave library: %s)",
  async (platform, leave) => {
    jest
      .spyOn(AppState, "addEventListener")
      .mockReturnValue({ remove: jest.fn() });
    const offline = jest
      .spyOn(premium, "premiumAvailable")
      .mockReturnValue(false);
    jest.replaceProperty(Platform, "OS", platform);
    const androidUri = "content://media/external/audio/media/42";
    jest.mocked(pick).mockResolvedValue([
      {
        uri: androidUri,
        name: "Local song.mp3",
        type: "audio/mpeg",
        nativeType: "audio/mpeg",
        size: 12000,
        error: null,
        isVirtual: false,
        convertibleToMimeTypes: null,
        hasRequestedType: true
      }
    ]);
    NativeModules.LocalMusicPicker = {
      pickSong: jest.fn().mockResolvedValue({
        token: "owned",
        uri: "file:///cache/music.m4a",
        title: "Local song",
        artist: "Player"
      }),
      cancelSelection: jest.fn(),
      releaseSong: jest.fn()
    };
    let finishAnalysis!: () => void;
    const pending = new Promise<void>((resolve) => {
      finishAnalysis = resolve;
    });
    NativeModules.OfflineChordAnalysis = {
      analyzeFile: jest.fn().mockImplementation(async () => {
        if (leave && platform === "android") await pending;
        const analysis = {
          engine: "chroma-v2",
          duration: 2,
          segments: [{ start: 0, end: 2, chord: "Am", confidence: 0.8 }]
        };
        return platform === "android" ? JSON.stringify(analysis) : analysis;
      }),
      cancel: jest.fn().mockResolvedValue(undefined)
    };
    mockNavigate.mockClear();
    try {
      jest.mocked(getAllItems).mockResolvedValue(songs);
      await act(async () => {
        screen = Renderer.create(<Library />);
      });
      await act(async () => screen.root.findByType(SearchBar).props.onAdd());
      const button = (label: string) =>
        screen.root.findAll(
          (node) =>
            node.props.accessibilityLabel === label &&
            typeof node.props.onPress === "function"
        )[0];
      expect(button("AddSongManual")).toBeDefined();
      expect(button("LocalChordsDevTitle")).toBeUndefined();
      const icons = ["LocalChordsTitle", "AutofillRecognize"]
        .map(button)
        .filter(Boolean)
        .map(
          (option) => option.findAllByType(MaterialCommunityIcons)[0].props.name
        );
      expect(icons).toHaveLength(platform === "android" ? 2 : 1);
      for (const name of icons) expect(glyphs).toHaveProperty(name);
      expect(new Set(icons).size).toBe(icons.length);
      await act(async () => button("LocalChordsTitle").props.onPress());
      if (platform === "android") {
        expect(pick).toHaveBeenCalledWith({
          type: ["audio/*"],
          allowMultiSelection: false
        });
        expect(
          NativeModules.OfflineChordAnalysis.analyzeFile
        ).toHaveBeenCalledWith(androidUri);
        expect(NativeModules.LocalMusicPicker.pickSong).not.toHaveBeenCalled();
        if (leave) {
          mockFocused = false;
          await act(async () => screen.update(<Library />));
          await act(async () => finishAnalysis());
        }
      } else {
        expect(NativeModules.LocalMusicPicker.pickSong).toHaveBeenCalledTimes(
          1
        );
        expect(mockNavigate).not.toHaveBeenCalled();
        const importSheet = screen.root.findByType(Sheet);
        expect(importSheet.props.visible).toBe(false);
        if (leave) {
          mockFocused = false;
          await act(async () => screen.update(<Library />));
        }
        await act(async () => importSheet.props.onDismiss());
      }
      if (leave) {
        expect(mockNavigate).not.toHaveBeenCalled();
        mockFocused = true;
        await act(async () => screen.update(<Library />));
      }
      expect(mockNavigate).toHaveBeenCalledTimes(1);
      expect(mockNavigate).toHaveBeenCalledWith("createSong", {
        draft: expect.objectContaining({
          title: "Local song",
          content: "[Am]"
        }),
        notice: undefined
      });
      mockFocused = false;
      await act(async () => screen.update(<Library />));
      mockFocused = true;
      await act(async () => screen.update(<Library />));
      expect(mockNavigate).toHaveBeenCalledTimes(1);
      expect(screen.root.findAllByType(Sheet)).toHaveLength(0);
    } finally {
      offline.mockRestore();
      delete NativeModules.LocalMusicPicker;
      delete NativeModules.OfflineChordAnalysis;
    }
  }
);

test("legacy recent preference aliases retain the first position without duplicate rows", async () => {
  const previous = usePreferences.getState().songs;
  usePreferences.setState({
    songs: {
      1: { ...defaultSongPreferences, opened: 5 },
      "01": { ...defaultSongPreferences, opened: 9 },
      2: { ...defaultSongPreferences, opened: 7 }
    }
  });
  jest
    .mocked(getAllItems)
    .mockImplementation(async (query) =>
      [...new Set(query.ids ?? [])]
        .sort((a, b) => b - a)
        .map((id) => ({ id, title: `Song ${id}` }))
    );
  try {
    await act(async () => {
      screen = Renderer.create(<Library />);
    });
    await act(async () => screen.root.findByType(SearchBar).props.onFilter());
    await act(async () =>
      screen.root
        .findAllByType(Action)
        .find((node) => node.props.label === "RecentSongs")!
        .props.onPress()
    );
    expect(
      screen.root
        .findByType(FlatList)
        .props.data.map(({ id }: { id: number }) => id)
    ).toEqual([1, 2]);
  } finally {
    usePreferences.setState({ songs: previous });
  }
});

test("deletion completion refreshes the current search instead of its captured filter", async () => {
  jest.mocked(getAllItems).mockResolvedValue(songs);
  await act(async () => {
    screen = Renderer.create(<Library />);
  });
  const list = screen.root.findByType(FlatList);
  const row = list.props.renderItem({ item: songs[1] });
  await act(async () => row.props.onLongPress(songs[1]));
  await act(async () =>
    screen.root
      .findAllByType(Action)
      .find((node) => node.props.label === "Delete")!
      .props.onPress()
  );
  const deleted = jest.mocked(requestSongDeletion).mock.calls[0][1];
  await act(async () =>
    screen.root.findByType(SearchBar).props.setFilters("match")
  );
  await act(async () => deleted());
  expect(getAllItems).toHaveBeenLastCalledWith(
    expect.objectContaining({ parameters: ["match"] })
  );
  const openRecordings = jest.mocked(requestSongDeletion).mock.calls[0][2];
  mockFocused = false;
  await act(async () => screen.update(<Library />));
  await act(async () => openRecordings());
  expect(mockNavigate).not.toHaveBeenCalled();
});
afterEach(async () => {
  if (screen) await act(async () => screen.unmount());
  jest.resetAllMocks();
  jest.restoreAllMocks();
  jest.useRealTimers();
  mockFocused = true;
});

test("failed new filter retries page zero without mixing old results", async () => {
  jest.spyOn(console, "info").mockImplementation(() => {});
  jest
    .mocked(getAllItems)
    .mockResolvedValueOnce(songs)
    .mockRejectedValueOnce(new Error("read failed"))
    .mockResolvedValueOnce([{ id: 99, title: "New result" }]);
  await act(async () => {
    screen = Renderer.create(<Library />);
  });
  await act(async () =>
    screen.root.findByType(SearchBar).props.setFilters("new-filter")
  );
  expect(screen.root.findAllByType(FlatList)).toHaveLength(0);
  await act(async () =>
    screen.root
      .findAllByType(Action)
      .find((node) => node.props.label === "Retry")!
      .props.onPress()
  );
  expect(getAllItems).toHaveBeenLastCalledWith(
    expect.objectContaining({ parameters: ["new-filter"] })
  );
  expect(screen.root.findByType(FlatList).props.data).toEqual([
    { id: 99, title: "New result" }
  ]);
});

test("last page stays appended without reloading page zero", async () => {
  jest
    .mocked(getAllItems)
    .mockResolvedValueOnce(songs)
    .mockResolvedValueOnce([{ id: 10, title: "Last" }])
    .mockResolvedValue(songs);
  await act(async () => {
    screen = Renderer.create(<Library />);
  });
  await act(async () => screen.root.findByType(FlatList).props.onEndReached());
  expect(getAllItems).toHaveBeenCalledTimes(2);
  expect(getAllItems).toHaveBeenLastCalledWith(
    expect.objectContaining({ parameters: ["Song 9", 9] })
  );
  expect(screen.root.findByType(FlatList).props.data).toHaveLength(11);
});

test.each(["Favorites", "RecentSongs"])(
  "%s does not request an empty page after loading exactly ten songs",
  async (collection) => {
    const previous = usePreferences.getState().songs;
    usePreferences.setState({
      songs: Object.fromEntries(
        songs.map(({ id }) => [
          id + 1,
          { ...defaultSongPreferences, favorite: true, opened: id + 1 }
        ])
      )
    });
    const collectionSongs = songs.map((song) => ({ ...song, id: song.id + 1 }));
    const fetch = jest.mocked(getAllItems).mockResolvedValue(collectionSongs);
    try {
      await act(async () => {
        screen = Renderer.create(<Library />);
      });
      await act(async () => screen.root.findByType(SearchBar).props.onFilter());
      await act(async () =>
        screen.root
          .findAllByType(Action)
          .find((node) => node.props.label === collection)!
          .props.onPress()
      );
      const list = () => screen.root.findByType(FlatList);
      const results = list().props.data;
      expect(results).toHaveLength(10);
      const before = fetch.mock.calls.length;
      await act(async () => list().props.onEndReached());
      expect(fetch).toHaveBeenCalledTimes(before);
      expect(list().props.data).toBe(results);
    } finally {
      await act(async () => usePreferences.setState({ songs: previous }));
    }
  }
);

test.each(["Favorites", "RecentSongs"])(
  "%s keeps the same query for unchanged IDs and reads each timestamp once",
  async (collection) => {
    const previous = usePreferences.getState().songs;
    const read = jest.fn();
    const entry = (value: number) => ({
      ...defaultSongPreferences,
      favorite: true,
      get opened() {
        read();
        return value;
      }
    });
    const saved = { 1: entry(1), 2: entry(3), 3: entry(3), "01": entry(2) };
    usePreferences.setState({ songs: saved });
    const fetch = jest.mocked(getAllItems).mockResolvedValue([]);
    try {
      await act(async () => {
        screen = Renderer.create(<Library />);
      });
      await act(async () => screen.root.findByType(SearchBar).props.onFilter());
      read.mockClear();
      await act(async () =>
        screen.root.findAllByType(Action)
          .find((node) => node.props.label === collection)!.props.onPress()
      );
      expect(fetch.mock.calls.at(-1)![0].ids).toEqual(
        collection === "Favorites" ? [1, 2, 3] : [2, 3, 1]
      );
      expect(read).toHaveBeenCalledTimes(collection === "Favorites" ? 0 : 4);
      fetch.mockClear();
      await act(async () => {
        usePreferences.setState({ songs: { ...saved, 1: entry(1) } });
      });
      expect(fetch).not.toHaveBeenCalled();
    } finally {
      await act(async () => usePreferences.setState({ songs: previous }));
    }
  }
);

test("favorites reuse bounded reads and discard buffered songs on a new search", async () => {
  const previous = usePreferences.getState().songs;
  const catalog = Array.from({ length: 85 }, (_, index) => ({
    id: index + 1,
    title: `Song ${String(index + 1).padStart(2, "0")}`
  }));
  const favorite = { ...defaultSongPreferences, favorite: true };
  usePreferences.setState({
    songs: Object.fromEntries(catalog.map(({ id }) => [id, favorite]))
  });
  const fetch = jest.mocked(getAllItems).mockImplementation(
    async ({ ids, limit, parameters }) => {
      if (!ids) return [];
      const cursor = parameters?.at(-1);
      const offset = typeof cursor === "number" ? cursor : 0;
      const rows = parameters?.[0] === "match" ? catalog.slice(10, 35) : catalog;
      return rows.filter(({ id }) => id > offset).slice(0, limit);
    }
  );
  try {
    await act(async () => {
      screen = Renderer.create(<Library />);
    });
    await act(async () => screen.root.findByType(SearchBar).props.onFilter());
    fetch.mockClear();
    await act(async () =>
      screen.root.findAllByType(Action)
        .find((node) => node.props.label === "Favorites")!.props.onPress()
    );
    const list = () => screen.root.findByType(FlatList).props;
    for (let count = 20; count <= 60; count += 10) {
      await act(async () => list().onEndReached());
      expect(list().data).toEqual(catalog.slice(0, count));
    }
    expect(fetch.mock.calls.map(([query]) => query.limit)).toEqual([10, 40, 40]);
    fetch.mockClear();
    await act(async () => screen.root.findByType(SearchBar).props.setFilters("match"));
    expect(list().data).toEqual(catalog.slice(10, 20));
    for (let page = 0; page < 3; page++)
      await act(async () => list().onEndReached());
    expect(list().data).toEqual(catalog.slice(10, 35));
    expect(fetch).toHaveBeenCalledTimes(2);
  } finally {
    await act(async () => usePreferences.setState({ songs: previous }));
  }
});

test("a queued scroll cannot retry a failed page or change its cursor", async () => {
  const last = { id: 10, title: "Last" };
  const fetch = jest
    .mocked(getAllItems)
    .mockResolvedValueOnce(songs)
    .mockRejectedValueOnce(new Error("SQLite unavailable"))
    .mockResolvedValueOnce([last]);
  await act(async () => {
    screen = Renderer.create(<Library />);
  });
  const queuedEnd = screen.root.findByType(FlatList).props.onEndReached;
  await act(async () => queuedEnd());
  await act(async () => queuedEnd());
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(screen.root.findByType(FlatList).props.data).toEqual(songs);

  const retry = screen.root
    .findAllByType(Action)
    .find((action) => action.props.label === "Retry")!;
  await act(async () => retry.props.onPress());
  expect(fetch.mock.calls[2]).toEqual(fetch.mock.calls[1]);
  expect(screen.root.findByType(FlatList).props.data).toEqual([...songs, last]);
});

test.each(["onFilter", "onAdd", "onLongPress"])(
  "a queued %s press after library blur cannot open a sheet",
  async (action) => {
    jest.mocked(getAllItems).mockResolvedValue(songs);
    await act(async () => {
      screen = Renderer.create(<Library />);
    });
    const row = screen.root
      .findByType(FlatList)
      .props.renderItem({ item: songs[0] });
    const press =
      action === "onLongPress"
        ? () => row.props.onLongPress(songs[0])
        : screen.root.findByType(SearchBar).props[action];
    mockFocused = false;
    await act(async () => screen.update(<Library />));
    await act(async () => press());
    expect(screen.root.findAllByType(Sheet)).toHaveLength(0);
    mockFocused = true;
    await act(async () => screen.update(<Library />));
    expect(screen.root.findAllByType(Sheet)).toHaveLength(0);
    await act(async () => press());
    expect(screen.root.findAllByType(Sheet)).toHaveLength(1);
  }
);

test("empty search keeps the search bar and starts only one request", async () => {
  jest.mocked(getAllItems).mockResolvedValueOnce(songs).mockResolvedValue([]);
  await act(async () => {
    screen = Renderer.create(<Library />);
  });
  await act(async () =>
    screen.root.findByType(SearchBar).props.setFilters("missing")
  );
  expect(getAllItems).toHaveBeenCalledTimes(2);
  expect(screen.root.findAllByType(SearchBar)).toHaveLength(1);
  expect(
    screen.root
      .findAllByType(Text)
      .some((node) => node.props.children === "NoMatchingSongs")
  ).toBe(true);
});

test("the native result list preserves handled taps while search has keyboard focus", async () => {
  jest.mocked(getAllItems).mockResolvedValue(songs);
  await act(async () => {
    screen = Renderer.create(<Library />);
  });
  expect(screen.root.findByType(FlatList).props.keyboardShouldPersistTaps).toBe(
    "handled"
  );
});

test("submitting the keyboard searches the latest native text before debounce", async () => {
  jest.useFakeTimers();
  try {
    const fetch = jest.mocked(getAllItems).mockResolvedValue([]);
    await act(async () => {
      screen = Renderer.create(<Library />);
    });
    await act(async () =>
      screen.root.findByType(TextInput).props.onChangeText("old")
    );
    await act(async () =>
      screen.root.findByType(TextInput).props.onSubmitEditing({
        nativeEvent: { text: "  new song  " }
      })
    );
    expect(fetch).toHaveBeenLastCalledWith(
      expect.objectContaining({ parameters: ["new song"] })
    );
    const requests = fetch.mock.calls.length;
    await act(async () => jest.advanceTimersByTimeAsync(250));
    expect(fetch).toHaveBeenCalledTimes(requests);
  } finally {
    jest.useRealTimers();
  }
});

test("live search joins bands and binds apostrophes as data", async () => {
  jest.useFakeTimers();
  jest.mocked(getAllItems).mockResolvedValue([]);
  await act(async () => {
    screen = Renderer.create(<Library />);
  });
  await act(async () =>
    screen.root.findByType(TextInput).props.onChangeText("It's")
  );
  await act(async () => {
    jest.advanceTimersByTime(300);
  });
  expect(getAllItems).toHaveBeenCalledWith(
    expect.objectContaining({
      joins: ["LEFT JOIN bands b ON s.band_id = b.id"],
      parameters: ["it's"]
    })
  );
});

test.each(["initial", "next"])(
  "leaving the library stops the %s page spinner even if the read is pending",
  async (page) => {
    let finish!: (rows: typeof songs) => void;
    const fetch = jest.mocked(getAllItems);
    if (page === "next") fetch.mockResolvedValueOnce(songs);
    fetch.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }))
      .mockResolvedValue(songs);
    await act(async () => { screen = Renderer.create(<Library />); });
    if (page === "next")
      await act(async () => screen.root.findByType(FlatList).props.onEndReached());
    const spinners = () => screen.root.findAllByType(ActivityIndicator);
    expect(spinners()).toHaveLength(1);
    mockFocused = false;
    await act(async () => screen.update(<Library />));
    expect(spinners()).toHaveLength(0);
    await act(async () => finish([]));
    mockFocused = true;
    await act(async () => screen.update(<Library />));
    expect(screen.root.findByType(FlatList).props.data).toEqual(songs);
    expect(spinners()).toHaveLength(0);
  }
);

test("repeated end events share one pending page request", async () => {
  let finish!: (rows: typeof songs) => void;
  jest
    .mocked(getAllItems)
    .mockResolvedValueOnce(songs)
    .mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      })
    );
  await act(async () => {
    screen = Renderer.create(<Library />);
  });
  await act(async () => {
    const loadMore = screen.root.findByType(FlatList).props.onEndReached;
    loadMore();
    loadMore();
  });
  expect(getAllItems).toHaveBeenCalledTimes(2);
  await act(async () => finish([{ id: 10, title: "Last" }]));
  expect(screen.root.findByType(FlatList).props.data).toHaveLength(11);
});

test.each(["Favorites", "RecentSongs"])(
  "%s does not scan the hidden library and refreshes on return",
  async (collection) => {
    const previous = usePreferences.getState().songs;
    const fetch = jest.mocked(getAllItems).mockResolvedValue([]);
    const read = jest.fn();
    const watched = {
      ...defaultSongPreferences,
      get favorite() {
        read();
        return true;
      },
      get opened() {
        read();
        return 1;
      }
    };
    usePreferences.setState({ songs: { 1: watched } });
    try {
      await act(async () => {
        screen = Renderer.create(<Library />);
      });
      await act(async () => screen.root.findByType(SearchBar).props.onFilter());
      await act(async () =>
        screen.root.findAllByType(Action)
          .find((node) => node.props.label === collection)!.props.onPress()
      );
      mockFocused = false;
      await act(async () => screen.update(<Library />));
      read.mockClear();
      fetch.mockClear();
      await act(async () => {
        usePreferences.setState({
          songs: {
            1: watched,
            2: { ...defaultSongPreferences, favorite: true, opened: 2 }
          }
        });
      });
      expect(read).not.toHaveBeenCalled();
      expect(fetch).not.toHaveBeenCalled();
      mockFocused = true;
      await act(async () => screen.update(<Library />));
      expect(fetch).toHaveBeenCalledTimes(1);
      expect(fetch.mock.calls[0][0].ids).toEqual(
        collection === "Favorites" ? [1, 2] : [2, 1]
      );
    } finally {
      mockFocused = true;
      usePreferences.setState({ songs: previous });
    }
  }
);

test("an unchanged refresh keeps the list and scroll callbacks stable", async () => {
  jest.mocked(getAllItems).mockImplementation(async () => songs.map(song => ({ ...song })));
  await act(async () => { screen = Renderer.create(<Library />); });
  const before = screen.root.findByType(FlatList).props;
  mockFocused = false;
  await act(async () => screen.update(<Library />));
  mockFocused = true;
  await act(async () => screen.update(<Library />));
  const after = screen.root.findByType(FlatList).props;
  expect(after.data).toBe(before.data);
  expect(after.onEndReached).toBe(before.onEndReached);
  expect(after.keyExtractor).toBe(before.keyExtractor);
});

test("submitting a pending search leaves no duplicate filter callback", async () => {
  jest.useFakeTimers();
  const setFilters = jest.fn();
  try {
    await act(async () => {
      screen = Renderer.create(
        <SearchBar setFilters={setFilters} onAdd={jest.fn()} onFilter={jest.fn()} filtered={false} />
      );
    });
    const input = screen.root.findByType(TextInput);
    await act(async () => input.props.onChangeText("old"));
    await act(async () => input.props.onSubmitEditing({ nativeEvent: { text: "new" } }));
    await act(async () => jest.advanceTimersByTimeAsync(300));
    expect(setFilters.mock.calls).toEqual([["new"]]);
  } finally {
    await act(async () => screen.unmount());
    jest.useRealTimers();
  }
});

test("refocusing the library refreshes the already loaded window without trimming it", async () => {
  const second = songs.map(({ id }) => ({
    id: id + 10,
    title: `Song ${id + 10}`
  }));
  const refreshed = [
    { ...songs[0], title: "Updated" },
    { ...songs[1], band_name: "Updated artist" },
    ...songs.slice(2),
    ...second
  ];
  const fetch = jest
    .mocked(getAllItems)
    .mockResolvedValueOnce(songs)
    .mockResolvedValueOnce(second)
    .mockImplementation(async ({ limit }) =>
      refreshed.slice(0, limit).map((song) => ({ ...song }))
    );
  await act(async () => {
    screen = Renderer.create(<Library />);
  });
  await act(async () => screen.root.findByType(FlatList).props.onEndReached());
  const before = screen.root.findByType(FlatList).props.data;
  expect(before).toHaveLength(20);
  mockFocused = false;
  await act(async () => screen.update(<Library />));
  mockFocused = true;
  await act(async () => screen.update(<Library />));
  expect(fetch).toHaveBeenLastCalledWith(
    expect.objectContaining({ limit: 20 })
  );
  expect(screen.root.findByType(FlatList).props.data).toEqual(refreshed);
  const after = screen.root.findByType(FlatList).props.data;
  expect(after[0]).not.toBe(before[0]);
  expect(after[1]).not.toBe(before[1]);
  expect(after[2]).toBe(before[2]);
});

test("changing the search after two pages resets both the cursor and the page size", async () => {
  const second = songs.map(({ id }) => ({ id: id + 10, title: `Song ${id + 10}` }));
  const matches = [{ id: 42, title: "Match" }];
  const fetch = jest.mocked(getAllItems)
    .mockResolvedValueOnce(songs)
    .mockResolvedValueOnce(second)
    .mockResolvedValueOnce(matches);
  await act(async () => {
    screen = Renderer.create(<Library />);
  });
  await act(async () => screen.root.findByType(FlatList).props.onEndReached());
  expect(screen.root.findByType(FlatList).props.data).toHaveLength(20);
  await act(async () => screen.root.findByType(SearchBar).props.setFilters("Match"));
  expect(fetch).toHaveBeenLastCalledWith(
    expect.objectContaining({ limit: 10, parameters: ["match"] })
  );
  expect(screen.root.findByType(FlatList).props.data).toEqual(matches);
});

test("refreshes a large loaded library in bounded, ordered batches", async () => {
  const catalog = Array.from({ length: 60 }, (_, index) => ({
    id: index + 1,
    title: `Song ${String(index + 1).padStart(2, "0")}`
  }));
  const fetch = jest.mocked(getAllItems).mockImplementation(
    async ({ limit, parameters }) => {
      const offset = Number(parameters?.at(-1) ?? 0);
      return catalog.slice(offset, offset + (limit ?? catalog.length));
    }
  );
  await act(async () => {
    screen = Renderer.create(<Library />);
  });
  for (let page = 1; page < 6; page++) {
    await act(async () => screen.root.findByType(FlatList).props.onEndReached());
  }
  expect(screen.root.findByType(FlatList).props.data).toEqual(catalog);

  mockFocused = false;
  await act(async () => screen.update(<Library />));
  fetch.mockClear();
  mockFocused = true;
  await act(async () => screen.update(<Library />));

  expect(fetch.mock.calls.map(([query]) => [query.limit, query.parameters]))
    .toEqual([[40, []], [20, [catalog[39].title, 40]]]);
  expect(screen.root.findByType(FlatList).props.data).toEqual(catalog);
});

test("a queued end event cannot load another library page after blur", async () => {
  jest.mocked(getAllItems).mockResolvedValue(songs);
  await act(async () => {
    screen = Renderer.create(<Library />);
  });
  const queuedEnd = screen.root.findByType(FlatList).props.onEndReached;
  mockFocused = false;
  await act(async () => screen.update(<Library />));
  await act(async () => queuedEnd());
  expect(getAllItems).toHaveBeenCalledTimes(1);
  mockFocused = true;
  await act(async () => screen.update(<Library />));
  expect(getAllItems).toHaveBeenCalledTimes(2);
});

test("a queued end event from old search results cannot append to the new search", async () => {
  const newest = songs.map(({ id }) => ({ id: id + 20, title: `New ${id}` }));
  jest
    .mocked(getAllItems)
    .mockResolvedValueOnce(songs)
    .mockResolvedValueOnce(newest)
    .mockResolvedValue(songs);
  await act(async () => {
    screen = Renderer.create(<Library />);
  });
  const queuedEnd = screen.root.findByType(FlatList).props.onEndReached;
  await act(async () =>
    screen.root.findByType(SearchBar).props.setFilters("new")
  );
  await act(async () => queuedEnd());
  expect(getAllItems).toHaveBeenCalledTimes(2);
  expect(screen.root.findByType(FlatList).props.data).toEqual(newest);
  await act(async () => screen.root.findByType(FlatList).props.onEndReached());
  expect(getAllItems).toHaveBeenLastCalledWith(
    expect.objectContaining({ parameters: ["new", "New 9", 29] })
  );
});

test("old search results cannot replace a newer search", async () => {
  let finishOld!: (rows: typeof songs) => void;
  const newest = [{ id: 20, title: "Newest" }];
  jest
    .mocked(getAllItems)
    .mockResolvedValueOnce(songs)
    .mockReturnValueOnce(
      new Promise((resolve) => {
        finishOld = resolve;
      })
    )
    .mockResolvedValueOnce(newest);
  await act(async () => {
    screen = Renderer.create(<Library />);
  });
  await act(async () =>
    screen.root.findByType(SearchBar).props.setFilters("old")
  );
  await act(async () =>
    screen.root.findByType(SearchBar).props.setFilters("new")
  );
  await act(async () => finishOld(songs));
  expect(screen.root.findByType(FlatList).props.data).toEqual(newest);
});

test("a superseded page failure leaves the replacement search usable", async () => {
  let failOldPage!: (error: Error) => void;
  const newest = [{ id: 20, title: "Newest" }];
  jest
    .mocked(getAllItems)
    .mockResolvedValueOnce(songs)
    .mockReturnValueOnce(
      new Promise((_, reject) => {
        failOldPage = reject;
      })
    )
    .mockResolvedValueOnce(newest);
  await act(async () => {
    screen = Renderer.create(<Library />);
  });
  await act(async () => {
    void screen.root.findByType(FlatList).props.onEndReached();
  });
  await act(async () =>
    screen.root.findByType(SearchBar).props.setFilters("new")
  );
  await act(async () => failOldPage(new Error("stale")));
  const list = screen.root.findByType(FlatList);
  expect(list.props.data).toEqual(newest);
  expect(list.props.ListFooterComponent).toBeNull();
});

test.each(["%", "_", "A_B", "100%", "a!b", "a\\b"])(
  "library search treats %s as literal text on actual SQLite",
  async (value) => {
    jest.mocked(getAllItems).mockResolvedValue([]);
    await act(async () => {
      screen = Renderer.create(<Library />);
    });
    await act(async () =>
      screen.root.findByType(SearchBar).props.setFilters(value)
    );
    const query = jest.mocked(getAllItems).mock.calls.at(-1)![0];
    const titles = ["A_B", "AXB", "100% Love", "100 Days", "a!b", "a\\b"];
    const script = `const {DatabaseSync}=require('node:sqlite');const db=new DatabaseSync(':memory:');db.exec('CREATE TABLE songs(id INTEGER,title TEXT,search_text_lower TEXT,band_id INTEGER);CREATE TABLE bands(id INTEGER,search_text_lower TEXT)');const titles=${JSON.stringify(titles)};titles.forEach((title,id)=>db.prepare('INSERT INTO songs VALUES (?,?,?,NULL)').run(id,title,title.toLowerCase()));const rows=db.prepare('SELECT s.title FROM songs s LEFT JOIN bands b ON s.band_id=b.id WHERE '+${JSON.stringify(query.filters)}).all(...${JSON.stringify(query.parameters)});process.stdout.write(JSON.stringify(rows.map(row=>row.title)));`;
    const results = JSON.parse(
      require("node:child_process").execFileSync(
        require("node:process").execPath,
        ["-e", script],
        { encoding: "utf8", timeout: 4000 }
      )
    );
    expect(results).toEqual(
      titles.filter((title) =>
        title.toLowerCase().includes(value.toLowerCase())
      )
    );
  }
);
