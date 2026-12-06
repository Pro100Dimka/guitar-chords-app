import i18n from "i18next";
import { initReactI18next } from "react-i18next";
import en from "./en.json";
import ru from "./ru.json";
import ua from "./ua.json";
import { getLocales } from "react-native-localize";
import catalog from "./languages.json";
import { extraLocales } from "./extra";
import {
  createItem,
  getAllItems,
  updateItem
} from "@/components/database/crud";

const resources = {
  en: { translation: en },
  ru: { translation: ru },
  ua: { translation: ua }
};
export const langs = [...Object.keys(resources), ...Object.keys(extraLocales)];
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
const initialLocale = extraLocales[initialLanguage]?.();

i18n.use(initReactI18next).init({
  resources: initialLocale
    ? { ...resources, [initialLanguage]: { translation: initialLocale } }
    : resources,
  lng: initialLanguage,
  fallbackLng: "en",
  showSupportNotice: false,
  interpolation: { escapeValue: false }
});

const selectLanguage = async (language: string) => {
  if (!i18n.hasResourceBundle(language, "translation")) {
    const dictionary = extraLocales[language]?.();
    if (dictionary) i18n.addResourceBundle(language, "translation", dictionary);
  }
  await i18n.changeLanguage(language);
};

export const changeLanguage = async (lng: string) => {
  if (!langs.includes(lng)) return;
  const existing = await getAllItems({
    tableName: "settings",
    filters: "key = ?",
    parameters: ["language"]
  });

  if (existing.length) {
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
export const initLanguage = async () => {
  const [res] = await getAllItems<{ value: string }>({
    tableName: "settings",
    filters: "key = ?",
    parameters: ["language"]
  });
  const saved = res ? catalogCode(res.value) : undefined;
  if (saved && langs.includes(saved)) await selectLanguage(saved);
  else await changeLanguage(deviceLanguage());
};

export default i18n;
