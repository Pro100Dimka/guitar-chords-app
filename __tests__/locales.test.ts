import { getAllItems, createItem, updateItem } from "../src/components/database/crud";
import i18n, { changeLanguage, initLanguage, langs } from "../src/locales";
import { extraLocales } from "../src/locales/extra";
import en from "../src/locales/en.json";
import { TAB_MAX_BARS, TAB_MAX_NOTES } from "../src/components/tablature";
import { getLocales } from "react-native-localize";

jest.mock("react-native-localize", () => ({
  getLocales: jest.fn(() => [{ languageCode: "en" }])
}));

jest.mock("../src/components/database/crud", () => ({
  createItem: jest.fn(),
  getAllItems: jest.fn(),
  updateItem: jest.fn()
}));

function strings(data: unknown, prefix = ""): [string, string][] {
  if (typeof data === "string") return [[prefix, data]];
  return Object.entries(data as object).flatMap(([name, value]) =>
    strings(value, `${prefix}.${name}`)
  );
}

test("English startup loads the Russian and Ukrainian dictionaries only on selection", async () => {
  expect(i18n.hasResourceBundle("ru", "translation")).toBe(false);
  expect(i18n.hasResourceBundle("ua", "translation")).toBe(false);
  try {
    for (const language of ["ua", "ru"]) {
      jest.mocked(getAllItems).mockResolvedValueOnce([{ value: language }]);
      await initLanguage();
      expect(i18n.resolvedLanguage).toBe(language);
      expect(i18n.hasResourceBundle(language, "translation")).toBe(true);
    }
  } finally {
    await i18n.changeLanguage("en");
  }
});

test.each(["TabEditLimit", "TabRecordingLimit"])(
  "%s shows the editor limits",
  (key) => {
    const message = i18n.t(key, { lng: "en" });
    expect(message).toContain(String(TAB_MAX_BARS));
    expect(message).toContain(String(TAB_MAX_NOTES));
  }
);

test("optional locale dictionaries retain keys and interpolation arguments", () => {
  const source = strings(en);
  for (const load of Object.values(extraLocales)) {
    const translated = new Map(strings(load()));
    // New strings with a defined English fallback can ship before every translation.
    for (const key of [
      "GuitarHaptics",
      "AddSongControlCenter",
      "AddSongControlCenterSteps",
      "GuitarFeel",
      "GuitarHapticStrength",
      "GuitarTension",
      "GuitarSensitivity",
      "TabAddTrack",
      "TabChooseTrack",
      "TabTrackPlaybackUpdate",
      "TabSelectBarRange",
      "TabChooseLastBar",
      "TabBarRangeCount",
      "TabRepeatSelectedBars",
      "TabEditSongScore",
      "LocalChordsCloudSummary",
      "LocalChordsCloudDetails",
      "LocalChordsOnDeviceChoose",
      "LocalChordsPreparingAudio",
      "LocalChordsFindingChords",
      "LocalChordsFragmentTitle",
      "LocalChordsFragmentHint",
      "LocalChordsFragmentRange",
      "LocalChordsFragmentStart",
      "LocalChordsFragmentEnd",
      "LocalChordsFragmentInvalid",
      "LocalChordsFragmentOpen"
    ] as const) {
      if (!translated.has(`.${key}`)) translated.set(`.${key}`, en[key]);
    }
    for (const [key, value] of source) {
      if (key.startsWith(".Metronome") && !translated.has(key)) {
        translated.set(key, value);
      }
    }
    expect([...translated.keys()].sort()).toEqual(
      source.map(([key]) => key).sort()
    );
    for (const [key, template] of source) {
      const args = (text: string) =>
        (text.match(/\{\{[^{}]+\}\}/g) ?? []).sort();
      const text = translated.get(key)!;
      expect(text.length).toBeGreaterThan(0);
      expect(args(text)).toEqual(args(template));
    }
  }
});

test.each(Object.entries(extraLocales))(
  "%s keeps the original tuning names and notes",
  (_, load) => {
    const dictionary = load();
    expect(dictionary.standard).toBe(en.standard);
    expect(dictionary.dropD).toBe(en.dropD);
    expect(dictionary.halfStep).toBe(en.halfStep);
    expect(dictionary.TabStandardTuning).toContain("E A D G B e · A4 = 440");
  }
);

test("a saved optional locale can be loaded and selected", async () => {
  expect(langs).toContain("pl");
  jest.mocked(getAllItems).mockResolvedValueOnce([{ value: "pl" }]);
  await initLanguage();
  expect(i18n.t("TabViewNotes")).toBe("Nuty");

  jest.mocked(getAllItems).mockResolvedValueOnce([]);
  await changeLanguage("en");
  expect(i18n.t("TabViewNotes")).toBe("Notes");
  expect(createItem).toHaveBeenCalledWith({
    tableName: "settings",
    data: { key: "language", value: "en" }
  });
});

test("Bhojpuri system language selects the Bhojpuri dictionary", async () => {
  jest
    .mocked(getLocales)
    .mockReturnValueOnce([
      { languageCode: "bho" } as ReturnType<typeof getLocales>[number]
    ]);
  jest.mocked(getAllItems).mockClear().mockResolvedValueOnce([]);
  await initLanguage();
  expect(getAllItems).toHaveBeenCalledTimes(1);
  expect(i18n.resolvedLanguage).toBe("bh");
  expect(i18n.t("settings")).toBe(extraLocales.bh().settings);
});

test.each(Object.keys(extraLocales))(
  "%s can be selected and persisted from settings",
  async (language) => {
    jest.mocked(getAllItems).mockResolvedValueOnce([]);
    await changeLanguage(language);
    expect(i18n.resolvedLanguage).toBe(language);
    expect(i18n.t("settings")).toBe(extraLocales[language]().settings);
    expect(createItem).toHaveBeenLastCalledWith({
      tableName: "settings",
      data: { key: "language", value: language }
    });
  }
);

test("Traditional Chinese system locale selects the Traditional dictionary", async () => {
  jest.mocked(getLocales).mockReturnValueOnce([
    {
      languageCode: "zh",
      languageTag: "zh-Hant-TW",
      countryCode: "TW",
      scriptCode: "Hant",
      isRTL: false
    }
  ]);
  jest.mocked(getAllItems).mockClear().mockResolvedValueOnce([{ value: "unknown" }]);
  await initLanguage();
  expect(getAllItems).toHaveBeenCalledTimes(1);
  expect(updateItem).toHaveBeenCalledWith({
    tableName: "settings",
    data: { value: "zh-Hant" },
    filters: "key = ?",
    parameters: ["language"]
  });
  expect(i18n.resolvedLanguage).toBe("zh-Hant");
  expect(i18n.t("TabViewNotes")).toBe("五線譜");
});

test("all optional languages disclose online song analysis", () => {
  for (const load of Object.values(extraLocales)) {
    expect(load().PrivacyText).toContain("archive.org");
    expect(load().PrivacyText).toContain("audius.co/documents/ApiTerms.pdf");
  }
});
