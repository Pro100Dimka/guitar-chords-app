import i18n from "i18next";
import { initReactI18next } from "react-i18next";
import en from "./en.json";
import { getLocales } from "react-native-localize";
import catalog from "./languages.json";
import { extraLocales } from "./extra";
import { TAB_MAX_BARS, TAB_MAX_NOTES } from "../components/tablature";
import {
  createItem,
  getAllItems,
  updateItem
} from "@/components/database/crud";

const dictionaries: typeof extraLocales = {
  ru: () => require("./ru.json"),
  ua: () => require("./ua.json"),
  ...extraLocales
};
export const langs = ["en", ...Object.keys(dictionaries)];
export const languages = catalog;
export const languageName = (language: string) =>
  languages.find(({ code }) => code === language)?.native ?? language;
const catalogCodes: Readonly<Record<string, string>> = {
  bho: "bh",
  fil: "tl",
  uk: "ua",
  "zh-TW": "zh-Hant",
  "zh-HK": "zh-Hant",
  "zh-MO": "zh-Hant"
};
const catalogCode = (language: string) => catalogCodes[language] ?? language;
const deviceLanguage = () =>
  getLocales()
    .flatMap(({ languageTag, languageCode, scriptCode }) => [
      languageCode === "zh" && scriptCode === "Hant" ? "zh-Hant" : "",
      catalogCode(languageTag),
      catalogCode(languageCode),
      languageCode === "nb" ? "no" : ""
    ])
    .find((language) => langs.includes(language)) ?? "en";
export const { t } = i18n;

const initialLanguage = deviceLanguage();
const initialLocale = dictionaries[initialLanguage]?.();

i18n.use(initReactI18next).init({
  resources: {
    en: { translation: en },
    ...(initialLocale && { [initialLanguage]: { translation: initialLocale } })
  },
  lng: initialLanguage,
  fallbackLng: "en",
  showSupportNotice: false,
  interpolation: {
    escapeValue: false,
    defaultVariables: { tabMaxBars: TAB_MAX_BARS, tabMaxNotes: TAB_MAX_NOTES }
  }
});

const selectLanguage = async (language: string) => {
  if (!i18n.hasResourceBundle(language, "translation")) {
    const dictionary = dictionaries[language]?.();
    if (dictionary) i18n.addResourceBundle(language, "translation", dictionary);
  }
  await i18n.changeLanguage(language);
};

const readLanguage = async () => {
  const [row] = await getAllItems<{ value: string }>({
    tableName: "settings",
    filters: "key = ?",
    parameters: ["language"]
  });
  return row;
};

const saveLanguage = async (lng: string, exists: boolean) => {
  if (exists) {
    await updateItem({
      tableName: "settings",
      data: { value: lng },
      filters: "key = ?",
      parameters: ["language"]
    });
  } else {
    await createItem({
      tableName: "settings",
      data: { key: "language", value: lng }
    });
  }
  await selectLanguage(lng);
};
export const changeLanguage = async (lng: string) => {
  if (!langs.includes(lng)) return;
  const existing = await readLanguage();
  await saveLanguage(lng, !!existing);
};
export const initLanguage = async () => {
  const res = await readLanguage();
  const saved = res ? catalogCode(res.value) : undefined;
  if (saved && langs.includes(saved)) await selectLanguage(saved);
  else await saveLanguage(deviceLanguage(), !!res);
};

export default i18n;
