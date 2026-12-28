import { db } from "../src/components/database";
import { getAllItems } from "../src/components/database/crud";
jest.mock("react-native-vector-icons/Ionicons", () => "Icon");
import React from "react";
import Renderer, { act } from "react-test-renderer";
import {
  Alert,
  NativeModules,
  Platform,
  TouchableOpacity,
  TextInput,
  StyleSheet,
  View,
  ScrollView
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import Header from "../src/components/header";
import Tabs from "../src/router/tabs";
import { createBottomTabNavigator } from "@react-navigation/bottom-tabs";
jest.mock("../src/screens", () => ({
  library: { getComponent: () => () => null, icon: "music-clef-treble" },
  guide: {
    getComponent: () => () => null,
    icon: "book-open-page-variant-outline",
    title: "GuideTitle"
  }
}));
jest.mock("@react-navigation/bottom-tabs", () => ({
  createBottomTabNavigator: () => ({
    Navigator: "TabNavigator",
    Screen: "TabScreen"
  })
}));
jest.mock("@react-navigation/elements", () => ({
  PlatformPressable: "PlatformPressable"
}));
import {
  StackRouter,
  StackActions,
  CommonActions
} from "@react-navigation/routers";
import Guide, { GuideArticle } from "../src/screens/guide";
import { Action } from "../src/screens/song/tools";
import SongModal from "../src/screens/song/header-modal";
import {
  finishPendingRecordingDeletions,
  requestSongDeletion
} from "../src/components/library-files";
import { deleteItem } from "../src/components/database/crud";
import { performanceAudio } from "../src/components/performance-audio";
import {
  flushPreferences,
  usePreferences
} from "../src/components/preferences";
jest.mock("../src/components/database", () => ({
  db: { transaction: jest.fn() }
}));
jest.mock("../src/components/database/crud", () => ({
  getAllItems: jest.fn(),
  deleteItem: jest.fn()
}));
jest.mock("react-native-safe-area-context", () => ({
  SafeAreaView: require("react-native").View,
  useSafeAreaInsets: jest.fn(() => ({ top: 0, bottom: 0, left: 0, right: 0 }))
}));
jest.mock("../src/locales", () => ({ t: String }));
jest.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string) => {
      if (!mockGuideLocale) return key;
      return (
        key
          .split(".")
          .reduce(
            (value: any, part) => value?.[part],
            require(`../src/locales/${mockGuideLocale}.json`)
          ) ?? key
      );
    }
  })
}));
jest.mock("@react-navigation/native", () => ({
  useNavigation: () => mockNavigation,
  useRoute: () => ({
    params: mockGuideId === undefined ? undefined : { id: mockGuideId }
  })
}));
let mockGuideId: string | undefined = "reading";
let mockGuideLocale = "";
const mockNavigation = {
  replace: jest.fn(),
  canGoBack: jest.fn(() => true),
  goBack: jest.fn(),
  popTo: jest.fn(),
  setParams: jest.fn(),
  navigate: jest.fn(),
  isFocused: jest.fn(() => true)
};
beforeEach(() => {
  jest.clearAllMocks();
  jest.spyOn(Alert, "alert").mockImplementation(() => {});
  const journals = new Map<string, string>();
  let deleted = false;
  jest.mocked(db.transaction).mockImplementation((body, _error, success) => {
    body({
      executeSql: (sql, args, done) => {
        if (sql.startsWith("INSERT"))
          journals.set(String(args![0]), String(args![1]));
        if (sql === "DELETE FROM songs WHERE id = ?") deleted = true;
        if (sql === "DELETE FROM settings WHERE key = ?")
          journals.delete(String(args![0]));
        done?.(
          { executeSql: jest.fn() },
          { rowsAffected: 1, insertId: 0, rows: { length: 0, item: jest.fn() } }
        );
      }
    });
    success?.();
  });
  jest
    .mocked(getAllItems)
    .mockImplementation(async (query) =>
      query.tableName === "settings"
        ? [...journals].map(([key, value]) => ({ key, value }))
        : deleted
          ? []
          : [{ id: 7 }]
    );
  jest.mocked(performanceAudio.list).mockResolvedValue([]);
  jest.mocked(performanceAudio.remove).mockResolvedValue(true);
  jest.mocked(deleteItem).mockResolvedValue(undefined);
});
afterEach(() => {
  mockGuideId = "reading";
  mockGuideLocale = "";
  jest.restoreAllMocks();
});

test("changing the focused tab updates safe edges without rebuilding navigator options", async () => {
  const previous = usePreferences.getState();
  let screen!: Renderer.ReactTestRenderer;
  try {
    usePreferences.setState({ tab: "library" });
    await act(() => { screen = Renderer.create(<Tabs />); });
    const navigator = () => screen.root.findByType(createBottomTabNavigator().Navigator).props;
    const initial = navigator();
    for (const name of ["play", "tuner", "Metronome", "guide", "library"]) {
      await act(() => initial.screenListeners({ route: { name } }).focus());
      expect(usePreferences.getState().tab).toBe(name === "Metronome" ? "play" : name);
      const edges = screen.root.findAllByType(View)[0].props.edges;
      expect(edges.includes("top")).toBe(["guide", "library"].includes(name));
      expect(navigator().initialRouteName).toBe("library");
      expect(navigator().screenOptions).toBe(initial.screenOptions);
    }
  } finally {
    if (screen) await act(() => screen.unmount());
    usePreferences.setState(previous);
  }
});

test.each([
  ["play", "guitar", true],
  ["tuner", "guitar", true],
  ["tuner", "chromatic", true],
  ["library", "guitar", false]
] as const)(
  "%s / %s keeps controls safe with the intended background",
  async (tab, instrument, fullBleed) => {
    const previous = usePreferences.getState();
    jest
      .mocked(useSafeAreaInsets)
      .mockReturnValue({ top: 47, bottom: 34, left: 0, right: 0 });
    let screen!: Renderer.ReactTestRenderer;
    try {
      await act(() => {
        usePreferences.getState().update({ tab, instrument });
        screen = Renderer.create(<Tabs />);
      });
      const safeArea = screen.root.findAllByType(View)[0];
      expect(safeArea.props.edges.includes("top")).toBe(!fullBleed);
      const options = screen.root
        .findByType(createBottomTabNavigator().Navigator)
        .props.screenOptions({ route: { name: tab } });
      expect(options.tabBarStyle.position).toBe(
        fullBleed ? "absolute" : undefined
      );
      expect(options.tabBarStyle.height).toBeGreaterThanOrEqual(64 + 34);
    } finally {
      await act(() => {
        screen?.unmount();
        usePreferences
          .getState()
          .update({ tab: previous.tab, instrument: previous.instrument });
      });
      jest
        .mocked(useSafeAreaInsets)
        .mockReturnValue({ top: 0, bottom: 0, left: 0, right: 0 });
    }
  }
);

test.each([
  [390, 1, 1],
  [390, 2, 2],
  [320, 1, 1],
  [320, 1.3, 2],
  [320, 2, 2]
])(
  "tab labels retain room at width %s and font scale %s",
  async (width, fontScale, lines) => {
    mockGuideLocale = "en";
    jest.spyOn(require("react-native"), "useWindowDimensions").mockReturnValue({
      width,
      height: 844,
      scale: 3,
      fontScale
    });
    let screen: Renderer.ReactTestRenderer;
    await act(() => {
      screen = Renderer.create(<Tabs />);
    });
    const options = screen!.root
      .findByType(createBottomTabNavigator().Navigator)
      .props.screenOptions({
        route: { name: "library" }
      });
    const labelSlot = screen!.root
      .findAllByType(createBottomTabNavigator().Screen)
      .find(({ props }) => props.name === "guide")!
      .props.options.tabBarLabel({
        color: "white"
      });
    const label = labelSlot.props.children;
    expect(label.props.numberOfLines).toBe(lines);
    expect(label.props.adjustsFontSizeToFit).toBe(true);
    const labelScale = Math.min(fontScale, label.props.maxFontSizeMultiplier);
    expect(labelScale * label.props.minimumFontScale).toBeLessThanOrEqual(1);
    // Labels, icon and button spacing must fit without clipping at large text sizes.
    expect(StyleSheet.flatten(labelSlot.props.style).height).toBe(
      16 * labelScale * lines
    );
    const singleWordSlot = screen!.root
      .findAllByType(createBottomTabNavigator().Screen)
      .find(({ props }) => props.name === "library")!
      .props.options.tabBarLabel({ color: "white" });
    expect(singleWordSlot.props.children.props.numberOfLines).toBe(1);
    expect(StyleSheet.flatten(singleWordSlot.props.style).height).toBe(
      StyleSheet.flatten(labelSlot.props.style).height
    );
    expect(options.tabBarStyle.height).toBeGreaterThanOrEqual(
      48 + 16 * labelScale * lines
    );
    await act(() => screen!.unmount());
  }
);

test.each([
  { left: 44, right: 0 },
  { left: 0, right: 44 }
])("navigation controls clear the landscape cutout: %j", async (sides) => {
  jest
    .mocked(useSafeAreaInsets)
    .mockReturnValue({ top: 0, bottom: 21, ...sides });
  let screen!: Renderer.ReactTestRenderer;
  try {
    await act(async () => {
      screen = Renderer.create(<Header title="Song" showBack />);
    });
    const style = StyleSheet.flatten(
      screen.root.findAllByType(View)[0].props.style
    );
    expect(style.paddingLeft).toBeGreaterThanOrEqual(sides.left + 12);
    expect(style.paddingRight).toBeGreaterThanOrEqual(sides.right + 12);
  } finally {
    await act(async () => screen.unmount());
    jest
      .mocked(useSafeAreaInsets)
      .mockReturnValue({ top: 0, bottom: 0, left: 0, right: 0 });
  }
});

test("guide article content clears landscape cutouts", async () => {
  jest
    .mocked(useSafeAreaInsets)
    .mockReturnValue({ top: 0, bottom: 21, left: 44, right: 44 });
  let screen!: Renderer.ReactTestRenderer;
  try {
    await act(async () => {
      screen = Renderer.create(<GuideArticle />);
    });
    const style = StyleSheet.flatten(
      screen.root.findByType(ScrollView).props.contentContainerStyle
    );
    expect(style.paddingLeft ?? style.padding).toBeGreaterThanOrEqual(64);
    expect(style.paddingRight ?? style.padding).toBeGreaterThanOrEqual(64);
  } finally {
    await act(async () => screen.unmount());
    jest
      .mocked(useSafeAreaInsets)
      .mockReturnValue({ top: 0, bottom: 0, left: 0, right: 0 });
  }
});

test.each(
  ["en", "ru", "ua"].flatMap((locale) =>
    ["backup", "restore"].map((id) => [locale, id])
  )
)("guide renders every step for %s / %s", async (locale, id) => {
  mockGuideLocale = locale;
  mockGuideId = id;
  let screen!: Renderer.ReactTestRenderer;
  await act(async () => {
    screen = Renderer.create(<GuideArticle />);
  });
  const { steps } = require(`../src/locales/${locale}.json`).GuideArticles[id];
  expect(JSON.stringify(screen.toJSON())).toContain(steps[3]);
  await act(async () => screen.unmount());
});

test("a guide link without article parameters remains usable and returns to the guide", async () => {
  mockGuideId = undefined;
  let screen!: Renderer.ReactTestRenderer;
  try {
    await act(async () => {
      screen = Renderer.create(<GuideArticle />);
    });
    expect(JSON.stringify(screen.toJSON())).toContain("GuideNoResults");
    mockNavigation.isFocused.mockReturnValueOnce(false);
    await act(async () => screen.root.findByType(Action).props.onPress());
    expect(mockNavigation.popTo).not.toHaveBeenCalled();
    await act(async () => screen.root.findByType(Action).props.onPress());
    expect(mockNavigation.popTo).toHaveBeenCalledWith("Tabs", {
      screen: "guide"
    });
  } finally {
    if (screen) await act(async () => screen.unmount());
    mockGuideId = "reading";
  }
});

test.each(["ru", "en", "ua", "de"])("iOS import guide names the file action in %s", async locale => {
  const platform = jest.replaceProperty(Platform, "OS", "ios");
  mockGuideLocale = locale;
  mockGuideId = "localImport";
  let screen!: Renderer.ReactTestRenderer;
  try {
    await act(async () => {
      screen = Renderer.create(<GuideArticle />);
    });
    const labels = require(`../src/locales/${locale}.json`);
    expect(JSON.stringify(screen.toJSON())).toContain(labels.LocalChordsTitle);
  } finally {
    platform.restore();
    await act(async () => screen.unmount());
  }
});

test.each([true, false])("iOS microphone guide follows recognition availability %s", async available => {
  const platform = jest.replaceProperty(Platform, "OS", "ios");
  const original = NativeModules.SongRecognition;
  NativeModules.SongRecognition = available ? { recognizeMicrophone: jest.fn() } : undefined;
  mockGuideLocale = "ru";
  mockGuideId = "recognize";
  let screen!: Renderer.ReactTestRenderer;
  try {
    await act(async () => {
      screen = Renderer.create(<GuideArticle />);
    });
    const { summary } = require("../src/locales/ru.json").GuideArticles.recognize;
    expect(JSON.stringify(screen.toJSON()).includes(summary)).toBe(available);
  } finally {
    NativeModules.SongRecognition = original;
    platform.restore();
    await act(async () => screen.unmount());
  }
});

test.each(["ios", "android"] as const)("guide search finds the Music import route only on iOS (%s)", async os => {
  const platform = jest.replaceProperty(Platform, "OS", os);
  mockGuideLocale = "de";
  const labels = require("../src/locales/de.json");
  let screen!: Renderer.ReactTestRenderer;
  try {
    await act(async () => {
      screen = Renderer.create(<Guide />);
    });
    await act(async () =>
      screen.root.findByType(TextInput).props.onChangeText(labels.LocalChordsTitle)
    );
    expect(JSON.stringify(screen.toJSON()).includes(labels.GuideArticles.localImport.title)).toBe(os === "ios");
  } finally {
    platform.restore();
    await act(async () => screen.unmount());
  }
});

test("a queued article press checks guide focus at dispatch time", async () => {
  let screen!: Renderer.ReactTestRenderer;
  await act(async () => {
    screen = Renderer.create(<Guide />);
  });
  try {
    const press = screen.root.findByProps({ testID: "guide-quick-start" }).props
      .onPress;
    mockNavigation.isFocused.mockReturnValueOnce(false);
    await act(async () => press());
    expect(mockNavigation.navigate).not.toHaveBeenCalled();
    await act(async () => press());
    expect(mockNavigation.navigate).toHaveBeenCalledWith("GuideArticle", {
      id: "start"
    });
  } finally {
    await act(async () => screen.unmount());
  }
});

test("guide search indexes the last backup step", async () => {
  mockGuideLocale = "en";
  let screen!: Renderer.ReactTestRenderer;
  await act(async () => {
    screen = Renderer.create(<Guide />);
  });
  const { steps } = require("../src/locales/en.json").GuideArticles.backup;
  await act(async () =>
    screen.root.findByType(TextInput).props.onChangeText(steps[3])
  );
  expect(
    screen.root
      .findAllByType(ScrollView)
      .every((view) => view.props.keyboardShouldPersistTaps === "handled")
  ).toBe(true);
  expect(JSON.stringify(screen.toJSON())).toContain(
    require("../src/locales/en.json").GuideArticles.backup.title
  );
  await act(async () => screen.unmount());
});
const pressAlert = async (text: string) => {
  await act(async () => {
    jest
      .mocked(Alert.alert)
      .mock.calls.at(-1)![2]!
      .find((x) => x.text === text)!.onPress!();
  });
};
async function openSongDeletion() {
  let screen!: Renderer.ReactTestRenderer;
  await act(async () => {
    screen = Renderer.create(<SongModal songId={7} setIsEdit={() => {}} />);
  });
  await act(async () =>
    screen.root
      .find(
        (x) =>
          x.props.accessibilityLabel === "SongTools" &&
          typeof x.props.onPress === "function"
      )
      .props.onPress()
  );
  await act(async () =>
    screen.root.findAllByType(TouchableOpacity)[1].props.onPress()
  );
  expect(deleteItem).not.toHaveBeenCalled();
  return screen;
}
test("the song menu confirms deletion and returns to the existing library route", async () => {
  const screen = await openSongDeletion();
  await pressAlert("Delete");
  expect(await getAllItems({ tableName: "songs" })).toEqual([]);
  expect(mockNavigation.popTo).toHaveBeenCalledWith("Tabs", {
    screen: "library"
  });
  await act(async () => screen.unmount());
});
test.each(["blur", "another song", "unmount"])(
  "a confirmed deletion cannot navigate away after %s",
  async (change) => {
    let finish!: () => void;
    jest.mocked(performanceAudio.list).mockReturnValueOnce(
      new Promise((resolve) => {
        finish = () => resolve([]);
      })
    );
    const screen = await openSongDeletion();
    await pressAlert("Delete");
    expect(performanceAudio.list).toHaveBeenCalledWith(7);
    try {
      if (change === "blur") mockNavigation.isFocused.mockReturnValue(false);
      if (change === "another song")
        await act(async () =>
          screen.update(<SongModal songId={8} setIsEdit={() => {}} />)
        );
      if (change === "unmount") await act(async () => screen.unmount());
      await act(async () => finish());
      expect(await getAllItems({ tableName: "songs" })).toEqual([]);
      expect(mockNavigation.popTo).not.toHaveBeenCalled();
    } finally {
      mockNavigation.isFocused.mockReturnValue(true);
      await act(async () => screen.unmount());
    }
  }
);
test.each([7, 8])(
  "a recording shortcut from song 7 respects the currently displayed song %i",
  async (id) => {
    jest.mocked(performanceAudio.list).mockResolvedValueOnce([
      { path: "song-7-123.m4a", bytes: 100, date: 123 }
    ]);
    const screen = await openSongDeletion();
    await pressAlert("Delete");
    await act(async () =>
      screen.update(<SongModal songId={id} setIsEdit={() => {}} />)
    );
    await pressAlert("MyRecordings");
    expect(mockNavigation.setParams).toHaveBeenCalledTimes(id === 7 ? 1 : 0);
    await act(async () => screen.unmount());
  }
);
test("recordings remain accessible until the owner explicitly deletes both", async () => {
  const takes = [{ path: "song-7-123.m4a", bytes: 100, date: 123 }];
  jest.mocked(performanceAudio.list).mockResolvedValue(takes);
  usePreferences.getState().updateSong(7, { favorite: true });
  const done = jest.fn(),
    open = jest.fn();
  requestSongDeletion(7, done, open);
  await pressAlert("Delete");
  expect(deleteItem).not.toHaveBeenCalled();
  await pressAlert("MyRecordings");
  expect(open).toHaveBeenCalledTimes(1);
  expect(performanceAudio.remove).not.toHaveBeenCalled();
  requestSongDeletion(7, done, open);
  await pressAlert("Delete");
  await pressAlert("DeleteSongAndRecordings");
  expect(performanceAudio.remove).toHaveBeenCalledWith(takes[0].path);
  expect(deleteItem).not.toHaveBeenCalled();
  expect(done).toHaveBeenCalledTimes(1);
  expect(usePreferences.getState().songs[7]).toBeUndefined();
});
test.each(["replaced", "modified", "resized", "processing", "missing", "unreadable"])(
  "song deletion stops when the confirmed recording is %s",
  async (change) => {
    const take = { path: "song-7-123.wav", bytes: 100, date: 123 };
    const list = jest.mocked(performanceAudio.list);
    list.mockResolvedValueOnce([take]);
    const done = jest.fn();
    requestSongDeletion(7, done, jest.fn());
    await pressAlert("Delete");
    if (change === "unreadable") list.mockRejectedValueOnce(new Error("read failed"));
    else list.mockResolvedValueOnce(change === "missing" ? [] : [{
      path: change === "replaced" ? "song-7-456.wav" : take.path,
      bytes: change === "resized" ? 200 : take.bytes,
      date: change === "modified" ? 456 : take.date,
      processing: change === "processing"
    }]);
    await pressAlert("DeleteSongAndRecordings");
    expect(done).not.toHaveBeenCalled();
    expect(performanceAudio.remove).not.toHaveBeenCalled();
    expect(Alert.alert).toHaveBeenLastCalledWith("DeleteSongError");
  }
);

test("a fresh confirmation accepts the same recordings in a different order", async () => {
  const first = { path: "song-7-123.wav", bytes: 100, date: 123 };
  const second = { path: "song-7-456.m4a", bytes: 200, date: 123 };
  jest.mocked(performanceAudio.list)
    .mockResolvedValueOnce([first])
    .mockResolvedValueOnce([first, second])
    .mockResolvedValueOnce([first, second])
    .mockResolvedValueOnce([second, first])
    .mockResolvedValueOnce([second, first])
    .mockResolvedValueOnce([]);
  const done = jest.fn();
  const confirm = async () => {
    requestSongDeletion(7, done, jest.fn());
    await pressAlert("Delete");
    await pressAlert("DeleteSongAndRecordings");
  };
  await confirm();
  expect(done).not.toHaveBeenCalled();
  expect(performanceAudio.remove).not.toHaveBeenCalled();
  await confirm();
  expect(done).toHaveBeenCalledTimes(1);
  expect(performanceAudio.remove).toHaveBeenCalledTimes(2);
  expect(performanceAudio.remove).toHaveBeenCalledWith(first.path);
  expect(performanceAudio.remove).toHaveBeenCalledWith(second.path);
});

test("deleting a recording file does not block unrelated preference writes", async () => {
  const takes = [{ path: "song-7-123.m4a", bytes: 100, date: 123 }];
  jest.mocked(performanceAudio.list).mockResolvedValue(takes);
  let finishRemoval!: (removed: boolean) => void;
  jest.mocked(performanceAudio.remove).mockReturnValue(
    new Promise((resolve) => {
      finishRemoval = resolve;
    })
  );
  const done = jest.fn();
  try {
    requestSongDeletion(7, done, jest.fn());
    await pressAlert("Delete");
    await pressAlert("DeleteSongAndRecordings");
    expect(done).toHaveBeenCalledTimes(1);
    expect(performanceAudio.remove).toHaveBeenCalledWith(takes[0].path);

    usePreferences.getState().updateSong(8, { tempo: 127 });
    await flushPreferences();
    expect(await getAllItems({ tableName: "settings" })).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          key: "song:8:0",
          value: expect.stringContaining('"tempo":127')
        })
      ])
    );
  } finally {
    jest.mocked(performanceAudio.list).mockResolvedValue([]);
    finishRemoval(true);
    await finishPendingRecordingDeletions();
  }
});

test("recording read failures preserve the song and post-commit file failures retain a cleanup journal", async () => {
  jest
    .mocked(performanceAudio.list)
    .mockRejectedValueOnce(new Error("read failed"));
  requestSongDeletion(7, jest.fn(), jest.fn());
  await pressAlert("Delete");
  expect(deleteItem).not.toHaveBeenCalled();
  jest
    .mocked(performanceAudio.list)
    .mockResolvedValue([{ path: "song-7-123.m4a", bytes: 100, date: 123 }]);
  jest.mocked(performanceAudio.remove).mockResolvedValue(false);
  requestSongDeletion(7, jest.fn(), jest.fn());
  await pressAlert("Delete");
  await pressAlert("DeleteSongAndRecordings");
  expect(deleteItem).not.toHaveBeenCalled();
  expect(Alert.alert).toHaveBeenLastCalledWith("RecordingCleanupPending");
});
test("repeated root returns do not accumulate Tabs or resurrect deleted Song routes", () => {
  const router = StackRouter({ initialRouteName: "Tabs" });
  const options = {
    routeNames: ["Tabs", "Song", "GuideArticle"],
    routeParamList: {},
    routeGetIdList: {}
  };
  let state = router.getInitialState(options);
  for (let i = 0; i < 3; i++) {
    state = router.getRehydratedState(
      router.getStateForAction(
        state,
        CommonActions.navigate("Song", { id: String(i) }),
        options
      )!,
      options
    );
    state = router.getRehydratedState(
      router.getStateForAction(
        state,
        StackActions.popTo("Tabs", { screen: "library" }),
        options
      )!,
      options
    );
    state = router.getRehydratedState(
      router.getStateForAction(
        state,
        CommonActions.navigate("GuideArticle", { id: "tuner" }),
        options
      )!,
      options
    );
    state = router.getRehydratedState(
      router.getStateForAction(
        state,
        StackActions.popTo("Tabs", { screen: "tuner" }),
        options
      )!,
      options
    );
    expect(state.routes.map((x) => x.name)).toEqual(["Tabs"]);
    expect(
      router.getStateForAction(state, CommonActions.goBack(), options)
    ).toBeNull();
  }
});

test("queued guide article actions cannot change a newer screen", async () => {
  let screen!: Renderer.ReactTestRenderer;
  await act(async () => {
    screen = Renderer.create(<GuideArticle />);
  });
  try {
    const actions = screen.root.findAllByType(Action);
    const related = screen.root.find(
      (button) =>
        button.props.accessibilityRole === "button" &&
        typeof button.props.onPress === "function" &&
        button.findAllByProps({ children: "GuideArticles.chords.title" }).length > 0
    );
    mockNavigation.isFocused.mockReturnValue(false);
    await act(async () => {
      for (const action of actions) action.props.onPress();
      related.props.onPress();
    });
    expect(mockNavigation.popTo).not.toHaveBeenCalled();
    expect(mockNavigation.goBack).not.toHaveBeenCalled();
    expect(mockNavigation.replace).not.toHaveBeenCalled();
    mockNavigation.isFocused.mockReturnValue(true);
    await act(async () => related.props.onPress());
    expect(mockNavigation.replace).toHaveBeenCalledWith("GuideArticle", { id: "chords" });
    await act(async () => actions.find((a) => a.props.label === "GuideTitle")!.props.onPress());
    expect(mockNavigation.goBack).toHaveBeenCalledTimes(1);
  } finally {
    mockNavigation.isFocused.mockReturnValue(true);
    await act(async () => screen.unmount());
  }
});

test("guide section links return to an existing root navigator", async () => {
  let screen!: Renderer.ReactTestRenderer;
  await act(async () => {
    screen = Renderer.create(<GuideArticle />);
  });
  await act(async () =>
    screen.root
      .findAllByType(Action)
      .find((x) => x.props.label === "GuideOpen.playing")!
      .props.onPress()
  );
  expect(mockNavigation.popTo).toHaveBeenCalledWith("Tabs", {
    screen: "library"
  });
  await act(async () => screen.unmount());
});

test("the virtual guitar guide opens the Play tab under its own name", async () => {
  mockGuideId = "virtualGuitar";
  let screen!: Renderer.ReactTestRenderer;
  await act(async () => {
    screen = Renderer.create(<GuideArticle />);
  });
  try {
    const play = screen.root
      .findAllByType(Action)
      .find((action) => action.props.label === "PlayGuitar")!;
    await act(async () => play.props.onPress());
    expect(mockNavigation.popTo).toHaveBeenCalledWith("Tabs", {
      screen: "play"
    });
  } finally {
    await act(async () => screen.unmount());
  }
});

test("root return also works when opened without a Tabs route", () => {
  const router = StackRouter({ initialRouteName: "Song" });
  const options = {
    routeNames: ["Tabs", "Song"],
    routeParamList: {},
    routeGetIdList: {}
  };
  const state = router.getInitialState(options);
  const next = router.getStateForAction(
    state,
    StackActions.popTo("Tabs", { screen: "library" }),
    options
  )!;
  expect(next.routes.map((x) => x.name)).toEqual(["Tabs"]);
});

test("a failed database deletion never destroys any recorded take", async () => {
  const takes = [1, 2].map((i) => ({
    path: `song-7-${i}.m4a`,
    bytes: 100,
    date: i
  }));
  jest.mocked(performanceAudio.list).mockResolvedValue(takes);
  jest
    .mocked(db.transaction)
    .mockImplementation((_body, error) =>
      error?.(Object.assign(new Error("disk failure"), { code: 1 }))
    );
  requestSongDeletion(7, jest.fn(), jest.fn());
  await pressAlert("Delete");
  await pressAlert("DeleteSongAndRecordings");
  expect(performanceAudio.remove).not.toHaveBeenCalled();
});

test("a failed first take does not block cleanup of other takes from the same song", async () => {
  const files = new Map(
    [1, 2].map((i) => [
      `/OLD/Documents/performances/song-7-${i}.m4a`,
      {
        path: `/OLD/Documents/performances/song-7-${i}.m4a`,
        bytes: 100,
        date: i
      }
    ])
  );
  let fail = true;
  jest
    .mocked(performanceAudio.list)
    .mockImplementation(async () => [...files.values()]);
  jest.mocked(performanceAudio.remove).mockImplementation(async (path) => {
    if (path.endsWith("-1.m4a") && fail) throw new Error("File busy");
    return files.delete(path);
  });
  const done = jest.fn();
  requestSongDeletion(7, done, jest.fn());
  await pressAlert("Delete");
  await pressAlert("DeleteSongAndRecordings");
  expect(done).toHaveBeenCalledTimes(1);
  expect(files.size).toBe(1);
  expect([...files.keys()][0]).toMatch(/-1\.m4a$/);
  expect(await getAllItems({ tableName: "settings" })).toEqual(
    expect.arrayContaining([
      {
        key: "recording-delete:7",
        value: JSON.stringify(["song-7-1.m4a", "song-7-2.m4a"])
      }
    ])
  );
  fail = false;
  await finishPendingRecordingDeletions();
  expect(files.size).toBe(0);
  expect(
    jest
      .mocked(performanceAudio.remove)
      .mock.calls.filter(([path]) => path.endsWith("-2.m4a"))
  ).toHaveLength(1);
});

test("an aborted deletion journal never removes recordings of a surviving song", async () => {
  jest.mocked(getAllItems).mockImplementation(async (query) =>
    query.tableName === "settings"
      ? [
          {
            key: "recording-delete:7",
            value: JSON.stringify(["song-7-1.m4a"])
          }
        ]
      : [{ id: 7 }]
  );
  await finishPendingRecordingDeletions();
  expect(performanceAudio.remove).not.toHaveBeenCalled();
});

test("failure to commit the cleanup journal leaves both song and recordings untouched", async () => {
  jest
    .mocked(performanceAudio.list)
    .mockResolvedValue([{ path: "song-7-1.m4a", bytes: 100, date: 1 }]);
  jest
    .mocked(db.transaction)
    .mockImplementation((_body, error) =>
      error?.(Object.assign(new Error("disk full"), { code: 1 }))
    );
  const done = jest.fn();
  requestSongDeletion(7, done, jest.fn());
  await pressAlert("Delete");
  await pressAlert("DeleteSongAndRecordings");
  expect(deleteItem).not.toHaveBeenCalled();
  expect(performanceAudio.remove).not.toHaveBeenCalled();
  expect(done).not.toHaveBeenCalled();
});

test("a second deletion waits for its own journal even while startup cleanup is running", async () => {
  const journals = new Map([
    ["recording-delete:1", JSON.stringify(["song-1-1.m4a"])]
  ]);
  let release!: () => void;
  let started!: () => void;
  const firstStarted = new Promise<void>((resolve) => {
    started = resolve;
  });
  jest
    .mocked(getAllItems)
    .mockImplementation(async (query) =>
      query.tableName === "settings"
        ? [...journals].map(([key, value]) => ({ key, value }))
        : []
    );
  jest.mocked(db.transaction).mockImplementation((body, _error, success) => {
    body({
      executeSql: (_sql, args) => {
        journals.delete(String(args![0]));
      }
    });
    success?.();
  });
  const removed = new Set<string>();
  jest
    .mocked(performanceAudio.list)
    .mockImplementation(async (id) =>
      removed.has(`song-${id}-1.m4a`)
        ? []
        : [{ path: `song-${id}-1.m4a`, bytes: 100, date: 1 }]
    );
  jest.mocked(performanceAudio.remove).mockImplementation(async (path) => {
    if (path === "song-1-1.m4a")
      await new Promise<void>((resolve) => {
        release = resolve;
        started();
      });
    removed.add(path);
    return true;
  });
  const first = finishPendingRecordingDeletions();
  await firstStarted;
  journals.set("recording-delete:2", JSON.stringify(["song-2-1.m4a"]));
  const second = finishPendingRecordingDeletions();
  release();
  await Promise.all([first, second]);
  expect(performanceAudio.remove).toHaveBeenCalledWith("song-2-1.m4a");
  expect(journals.size).toBe(0);
});
