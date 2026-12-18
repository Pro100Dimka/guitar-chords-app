import { Alert } from "react-native";
import i18n from "i18next";
import { usePreferences } from "./preferences";

const copy = {
  en: {
    searching: "Finding recording",
    uploading: "Uploading song",
    verifying: "Checking upload",
    title: "Premium recognition",
    pricing: "Free for now. Premium will become a paid feature.",
    summary:
      "Get chords and tabs in the cloud. Modal (USA) analyzes your file. With lyrics enabled, Groq (USA) also receives it for transcription.",
    details:
      "Modal (USA) receives the selected audio file or, after microphone identification, the artist, title, album and duration. A random installation ID is used for limits. Catalog results without audio are shared for up to 7 days. You can choose on-device analysis in Settings → Privacy.",
    lyrics:
      "For lyrics, the selected audio goes through Cloudflare to Groq. FreeTune also searches by song title and artist.",
    failed: "Could not analyze the song in the cloud",
    retry: "Analyze on device",
    allow: "Try Premium",
    withLyrics: "Premium · with lyrics",
    tabs: "Premium · chords and tabs",
    local: "On device",
    reset: "Change cloud analysis"
  },
  ru: {
    searching: "Поиск записи",
    uploading: "Отправка песни",
    verifying: "Проверка файла",
    title: "Распознавание Premium",
    pricing: "Сейчас бесплатно. Позже Premium станет платным.",
    summary:
      "Получите аккорды и табы в облаке. Файл обработает Modal (США). Если выберете текст песни, запись также получит Groq (США).",
    details:
      "Modal (США) получает выбранный файл, а при распознавании с микрофона — исполнителя, название, альбом и длительность. Для учёта лимита передаётся случайный код установки. Результаты из каталога без аудио доступны другим пользователям до 7 дней. Анализ на телефоне можно выбрать в Настройках → Конфиденциальность.",
    lyrics:
      "Для текста выбранная запись передаётся через Cloudflare в Groq. FreeTune также ищет текст по названию и исполнителю.",
    failed: "Не удалось распознать песню в облаке",
    retry: "Распознать на телефоне",
    allow: "Попробовать Premium",
    withLyrics: "Premium · с текстом",
    tabs: "Premium · аккорды и табы",
    local: "На телефоне",
    reset: "Изменить способ анализа"
  },
  ua: {
    searching: "Пошук запису",
    uploading: "Надсилання пісні",
    verifying: "Перевірка файлу",
    title: "Розпізнавання Premium",
    pricing: "Зараз безкоштовно. Згодом Premium стане платним.",
    summary:
      "Отримайте акорди й таби у хмарі. Файл обробить Modal (США). Якщо виберете текст пісні, запис також отримає Groq (США).",
    details:
      "Modal (США) отримує вибраний файл, а під час розпізнавання з мікрофона — виконавця, назву, альбом і тривалість. Для обліку ліміту передається випадковий код встановлення. Результати з каталогу без аудіо доступні іншим користувачам до 7 днів. Аналіз на телефоні можна вибрати в Налаштуваннях → Конфіденційність.",
    lyrics:
      "Для тексту вибраний запис передається через Cloudflare до Groq. FreeTune також шукає текст за назвою та виконавцем.",
    failed: "Не вдалося розпізнати пісню в хмарі",
    retry: "Розпізнати на телефоні",
    allow: "Спробувати Premium",
    withLyrics: "Premium · з текстом",
    tabs: "Premium · акорди й таби",
    local: "На телефоні",
    reset: "Змінити спосіб аналізу"
  }
};

export function modalCopy() {
  return i18n.language === "ru"
    ? copy.ru
    : i18n.language === "ua"
      ? copy.ua
      : copy.en;
}

export function chooseModal(signal?: AbortSignal) {
  const labels = modalCopy();
  return new Promise<void>((resolve) => {
    const stop = () => resolve();
    const choose = (modalAnalysis: "cloud" | "device") => {
      signal?.removeEventListener("abort", stop);
      if (!signal?.aborted) usePreferences.getState().update({ modalAnalysis });
      resolve();
    };
    signal?.addEventListener("abort", stop);
    Alert.alert(
      labels.title,
      labels.pricing + "\n\n" + labels.details,
      [
        { text: labels.local, onPress: () => choose("device") },
        { text: labels.allow, onPress: () => choose("cloud") }
      ],
      { cancelable: false }
    );
  });
}

export function confirmLocalAnalysis(signal: AbortSignal) {
  const labels = modalCopy();
  return new Promise<boolean>((resolve) => {
    const finish = (accept: boolean) => {
      signal.removeEventListener("abort", cancel);
      resolve(accept && !signal.aborted);
    };
    const cancel = () => finish(false);
    if (signal.aborted) return cancel();
    signal.addEventListener("abort", cancel);
    Alert.alert(
      labels.failed,
      undefined,
      [
        { text: i18n.t("Cancel"), style: "cancel", onPress: cancel },
        { text: labels.retry, onPress: () => finish(true) }
      ],
      { cancelable: true, onDismiss: cancel }
    );
  });
}
