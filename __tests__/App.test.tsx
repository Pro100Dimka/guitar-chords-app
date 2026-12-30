// __tests__/App.test.tsx
import React from "react";
import ReactTestRenderer from "react-test-renderer";
import App from "../src/app";
import Router from "../src/router";
import Support from "../src/components/support";
import { pendingAnalysis } from "../src/components/modal-analysis";
import { LocalSongChords } from "../src/screens/library/local-song-chords";
import { initDatabase } from "../src/components/database";
import { initLanguage } from "../src/locales";
import SplashScreen from "react-native-splash-screen";
import {
  AccessibilityInfo,
  AppState,
  ImageBackground,
  Platform,
  Text,
  type AppStateStatus
} from "react-native";
import {
  flushPreferences,
  loadPreferences
} from "../src/components/preferences";
jest.mock("@shopify/react-native-skia", () => {
  const fonts = {};
  return { useFonts: () => fonts };
});
jest.mock("../assets/fonts", () => ({}));

let mockTunerReady: (() => void) | undefined;
let mockRouterRenders = 0;
let mockSaveError = false;
jest.mock("@react-navigation/native", () => {
  const navigation = {
    current: { getCurrentRoute: () => ({ name: "tuner" }) }
  };
  return { useNavigationContainerRef: () => navigation };
});
jest.mock("../src/router", () => () => {
  mockRouterRenders++;
  mockTunerReady = require("react").useContext(
    require("../src/components/startup").TunerReadyContext
  );
  return null;
});
jest.mock("../src/screens/library/local-song-chords", () => ({
  LocalSongChords: jest.fn(() => null)
}));
jest.mock("../src/screens/song/tools", () => ({
  Sheet: ({ children }: React.PropsWithChildren) => children
}));
jest.mock("../src/components/modal-analysis", () => ({
  pendingAnalysis: jest.fn(async () => undefined)
}));
jest.mock("../src/components/support", () => ({
  __esModule: true,
  default: jest.fn(() => null)
}));
jest.mock("../src/components/database", () => ({ initDatabase: jest.fn() }));
jest.mock("../src/components/preferences", () => ({
  loadPreferences: jest.fn().mockResolvedValue(undefined),
  flushPreferences: jest.fn().mockResolvedValue(undefined),
  usePreferences: Object.assign(
    (selector: (state: { saveError: boolean }) => unknown) =>
      selector({ saveError: mockSaveError }),
    { getState: () => ({ saveError: mockSaveError }) }
  )
}));
jest.mock("../src/locales", () => ({ initLanguage: jest.fn(), t: String }));
jest.mock("react-native-splash-screen", () => ({ hide: jest.fn() }));
jest.mock("react-native-edge-to-edge", () => ({ SystemBars: () => null }));
jest.mock(
  "react-native-safe-area-context",
  () => require("react-native-safe-area-context/jest/mock").default
);

test("application manifest is standard JSON", () => {
  const fs = require("node:fs");
  expect(JSON.parse(fs.readFileSync("app.json", "utf8")).name).toBe("freetune");
});

test("shared Xcode scheme only references existing targets", () => {
  const fs = require("node:fs");
  const scheme = fs.readFileSync(
    "ios/freetune.xcodeproj/xcshareddata/xcschemes/freetune.xcscheme",
    "utf8"
  );
  const project = fs.readFileSync(
    "ios/freetune.xcodeproj/project.pbxproj",
    "utf8"
  );
  for (const match of scheme.matchAll(/BlueprintIdentifier = "([A-F0-9]+)"/g))
    expect(project).toContain(match[1]);
});

test("Ukrainian chord editor uses the correct spelling", () => {
  expect(require("../src/locales/ua.json").ChordsLyrics).toBe("Акорди / текст");
});

test("iOS keeps its in-app launch artwork above the page", async () => {
  const platform = jest.replaceProperty(Platform, "OS", "ios");
  let screen: ReactTestRenderer.ReactTestRenderer | undefined;
  try {
    await ReactTestRenderer.act(() => {
      screen = ReactTestRenderer.create(<App />);
    });
    expect(screen!.root.findAllByType(Router)).toHaveLength(1);
    expect(screen!.root.findAllByType(ImageBackground)).toHaveLength(2);
  } finally {
    if (screen) await ReactTestRenderer.act(() => screen!.unmount());
    platform.restore();
  }
});

test("waits for database and language before mounting navigation and hiding splash", async () => {
  jest.useFakeTimers();
  const originalOS = Platform.OS;
  Platform.OS = "android";
  let finishDatabase!: () => void;
  let finishLanguage!: () => void;
  jest.mocked(initDatabase).mockReturnValueOnce(
    new Promise<void>((resolve) => {
      finishDatabase = resolve;
    })
  );
  jest.mocked(initLanguage).mockReturnValueOnce(
    new Promise<void>((resolve) => {
      finishLanguage = resolve;
    })
  );
  jest.clearAllMocks();
  let screen: ReactTestRenderer.ReactTestRenderer | undefined;
  try {
    await ReactTestRenderer.act(() => {
      screen = ReactTestRenderer.create(<App />);
    });
    expect(screen!.root.findAllByType(Router)).toHaveLength(0);
    expect(initLanguage).not.toHaveBeenCalled();
    expect(loadPreferences).not.toHaveBeenCalled();
    expect(SplashScreen.hide).not.toHaveBeenCalled();
    await ReactTestRenderer.act(async () => finishDatabase());
    expect(initLanguage).toHaveBeenCalledTimes(1);
    expect(loadPreferences).toHaveBeenCalledTimes(1);
    expect(screen!.root.findAllByType(Router)).toHaveLength(0);
    mockRouterRenders = 0;
    await ReactTestRenderer.act(async () => finishLanguage());
    expect(screen!.root.findAllByType(Router)).toHaveLength(1);
    expect(SplashScreen.hide).not.toHaveBeenCalled();
    const callbacks = new Set(
      screen!.root
        .findAll((node) => typeof node.props.onLoadEnd === "function")
        .map((node) => node.props.onLoadEnd)
    );
    expect(callbacks.size).toBe(1);
    for (const callback of callbacks)
      await ReactTestRenderer.act(async () => callback());
    await ReactTestRenderer.act(async () => {
      screen!.root.findByType(Router).props.onReady();
    });
    await ReactTestRenderer.act(async () => jest.advanceTimersByTime(32));
    expect(SplashScreen.hide).not.toHaveBeenCalled();
    expect(Support).not.toHaveBeenCalled();
    await ReactTestRenderer.act(async () => mockTunerReady?.());
    await ReactTestRenderer.act(async () => jest.advanceTimersByTime(32));
    expect(SplashScreen.hide).toHaveBeenCalledTimes(1);
    await ReactTestRenderer.act(async () => jest.advanceTimersByTime(500));
    expect(Support).toHaveBeenCalledTimes(1);
    expect(mockRouterRenders).toBe(1);
  } finally {
    if (screen) await ReactTestRenderer.act(() => screen!.unmount());
    Platform.OS = originalOS;
    jest.useRealTimers();
  }
});

test("initialization failure shows a retry that can recover", async () => {
  const log = jest.spyOn(console, "error").mockImplementation(() => {});
  jest
    .mocked(initDatabase)
    .mockRejectedValueOnce(new Error("storage failed"))
    .mockResolvedValue(undefined);
  let screen: ReactTestRenderer.ReactTestRenderer;
  await ReactTestRenderer.act(async () => {
    screen = ReactTestRenderer.create(<App />);
  });
  expect(screen!.root.findAllByType(Router)).toHaveLength(0);
  expect(
    screen!.root
      .findAllByType(Text)
      .some((node) => node.props.children === "ErrorStartingApp")
  ).toBe(true);
  await ReactTestRenderer.act(async () =>
    screen!.root.findByProps({ accessibilityRole: "button" }).props.onPress()
  );
  expect(screen!.root.findAllByType(Router)).toHaveLength(1);
  await ReactTestRenderer.act(async () => screen!.unmount());
  log.mockRestore();
});

test("backgrounding during a failed preference load never overwrites storage", async () => {
  const listeners = new Set<(state: AppStateStatus) => void>();
  const subscription = jest
    .spyOn(AppState, "addEventListener")
    .mockImplementation((_event, listener) => {
      listeners.add(listener);
      return { remove: () => listeners.delete(listener) };
    });
  const log = jest.spyOn(console, "error").mockImplementation(() => {});
  let rejectLoad!: (error: Error) => void;
  jest.mocked(loadPreferences).mockReturnValueOnce(
    new Promise((_resolve, reject) => {
      rejectLoad = reject;
    })
  );
  jest.mocked(flushPreferences).mockClear();
  let screen: ReactTestRenderer.ReactTestRenderer | undefined;
  try {
    await ReactTestRenderer.act(async () => {
      screen = ReactTestRenderer.create(<App />);
    });
    await ReactTestRenderer.act(async () =>
      listeners.forEach((listener) => listener("background"))
    );
    expect(flushPreferences).not.toHaveBeenCalled();
    await ReactTestRenderer.act(async () =>
      rejectLoad(new Error("PreferenceReadFailed"))
    );
    await ReactTestRenderer.act(async () =>
      listeners.forEach((listener) => listener("background"))
    );
    expect(flushPreferences).not.toHaveBeenCalled();
    expect(screen!.root.findAllByType(Router)).toHaveLength(0);
    await ReactTestRenderer.act(async () =>
      screen!.root.findByProps({ accessibilityRole: "button" }).props.onPress()
    );
    await ReactTestRenderer.act(async () =>
      listeners.forEach((listener) => listener("background"))
    );
    expect(flushPreferences).toHaveBeenCalledTimes(1);
  } finally {
    if (screen) await ReactTestRenderer.act(async () => screen!.unmount());
    subscription.mockRestore();
    log.mockRestore();
  }
});

test.each([false, true])(
  "returning to the app retries a background write even when failure arrives later (%s)",
  async (lateFailure) => {
    let onChange!: (state: AppStateStatus) => void;
    const subscription = jest
      .spyOn(AppState, "addEventListener")
      .mockImplementation((_event, listener) => {
        onChange = listener;
        return { remove: jest.fn() };
      });
    jest.mocked(flushPreferences).mockClear();
    let finishSave!: () => void;
    jest.mocked(flushPreferences).mockReturnValueOnce(
      new Promise((resolve) => {
        finishSave = resolve;
      })
    );
    let screen: ReactTestRenderer.ReactTestRenderer | undefined;
    try {
      await ReactTestRenderer.act(async () => {
        screen = ReactTestRenderer.create(<App />);
      });
      onChange("active");
      expect(flushPreferences).not.toHaveBeenCalled();
      onChange("background");
      expect(flushPreferences).toHaveBeenCalledTimes(1);
      if (lateFailure) {
        onChange("active");
        expect(flushPreferences).toHaveBeenCalledTimes(1);
      }
      mockSaveError = true;
      finishSave();
      await Promise.resolve();
      if (!lateFailure) onChange("active");
      expect(flushPreferences).toHaveBeenCalledTimes(2);
    } finally {
      mockSaveError = false;
      if (screen) await ReactTestRenderer.act(() => screen!.unmount());
      subscription.mockRestore();
    }
  }
);

test("missing splash art and tuner callbacks cannot block an initialized application forever", async () => {
  jest.useFakeTimers();
  jest.spyOn(AppState, "addEventListener").mockReturnValue({ remove: jest.fn() });
  const originalOS = Platform.OS;
  Platform.OS = "android";
  jest.mocked(SplashScreen.hide).mockClear();
  const resume = {
    job: "pending", hash: "abc", title: "Song", artist: "Artist",
    expires: Date.now() + 60000, percent: 40
  };
  jest.mocked(pendingAnalysis).mockResolvedValueOnce(resume);
  jest.mocked(LocalSongChords).mockClear();
  let screen: ReactTestRenderer.ReactTestRenderer | undefined;
  try {
    await ReactTestRenderer.act(async () => {
      screen = ReactTestRenderer.create(<App />);
    });
    expect(screen!.root.findAllByType(Router)).toHaveLength(1);
    await ReactTestRenderer.act(async () =>
      screen!.root.findByType(Router).props.onReady()
    );
    await ReactTestRenderer.act(async () => jest.advanceTimersByTimeAsync(9999));
    expect(SplashScreen.hide).not.toHaveBeenCalled();
    expect(LocalSongChords).not.toHaveBeenCalled();
    await ReactTestRenderer.act(async () => jest.advanceTimersByTimeAsync(1));
    await ReactTestRenderer.act(async () => jest.advanceTimersByTimeAsync(32));
    expect(SplashScreen.hide).toHaveBeenCalledTimes(1);
    expect(screen!.root.findByType(LocalSongChords).props.resume).toBe(resume);
  } finally {
    if (screen) await ReactTestRenderer.act(async () => screen!.unmount());
    Platform.OS = originalOS;
    jest.restoreAllMocks();
    jest.useRealTimers();
  }
});

test("slow storage and accessibility bridges cannot trap the app behind the splash", async () => {
  jest.useFakeTimers();
  const platform = jest.replaceProperty(Platform, "OS", "android");
  jest.spyOn(AccessibilityInfo, "isReduceMotionEnabled").mockReturnValue(
    new Promise(() => {})
  );
  jest.mocked(SplashScreen.hide).mockClear();
  let finishDatabase!: () => void;
  jest.mocked(initDatabase).mockReturnValueOnce(
    new Promise((resolve) => {
      finishDatabase = resolve;
    })
  );
  let screen: ReactTestRenderer.ReactTestRenderer | undefined;
  try {
    await ReactTestRenderer.act(async () => {
      screen = ReactTestRenderer.create(<App />);
    });
    // Android's dialog owns the launch artwork. Only the page loads here.
    expect(screen!.root.findAllByType(ImageBackground)).toHaveLength(1);
    await ReactTestRenderer.act(async () => jest.advanceTimersByTimeAsync(10000));
    await ReactTestRenderer.act(async () => jest.advanceTimersByTimeAsync(32));
    expect(SplashScreen.hide).toHaveBeenCalledTimes(1);
    expect(screen!.root.findAllByType(ImageBackground)).toHaveLength(1);
    expect(screen!.root.findAllByType(Router)).toHaveLength(0);
    await ReactTestRenderer.act(async () => finishDatabase());
    expect(screen!.root.findAllByType(Router)).toHaveLength(1);
  } finally {
    if (screen) await ReactTestRenderer.act(() => screen!.unmount());
    platform.restore();
    jest.restoreAllMocks();
    jest.useRealTimers();
  }
});
