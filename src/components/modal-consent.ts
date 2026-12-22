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
      "Premium analyzes chords and tabs in the cloud and searches for lyrics by title and artist.",
    details:
      "Modal (USA) receives the selected audio file and song information or, after microphone identification, the artist, title, album and duration. A random installation ID is used for limits. Catalog results without audio are shared for up to 7 days. Choose how to analyze each song.",
    failed: "Could not analyze the song in the cloud",
    retry: "Analyze on device",
    local: "Local recognition"
  },
  ru: {
    searching: "Поиск записи",
    uploading: "Отправка песни",
    verifying: "Проверка файла",
    title: "Премиум-распознавание",
    pricing: "Сейчас бесплатно. Позже Premium станет платным.",
    summary:
      "Premium распознаёт аккорды и табы в облаке и ищет текст по названию и исполнителю.",
    details:
      "Modal (США) получает выбранную запись и сведения о песне, а при распознавании с микрофона — исполнителя, название, альбом и длительность. Для учёта лимита передаётся случайный код установки. Результаты из каталога без аудио доступны другим пользователям до 7 дней. Способ разбора можно выбирать для каждой песни.",
    failed: "Не удалось распознать песню в облаке",
    retry: "Распознать на телефоне",
    local: "Локальное распознавание"
  },
  ua: {
    searching: "Пошук запису",
    uploading: "Надсилання пісні",
    verifying: "Перевірка файлу",
    title: "Преміум-розпізнавання",
    pricing: "Зараз безкоштовно. Згодом Premium стане платним.",
    summary:
      "Premium розпізнає акорди й таби у хмарі та шукає текст за назвою і виконавцем.",
    details:
      "Modal (США) отримує вибраний запис і відомості про пісню, а під час розпізнавання з мікрофона — виконавця, назву, альбом і тривалість. Для обліку ліміту передається випадковий код встановлення. Результати з каталогу без аудіо доступні іншим користувачам до 7 днів. Спосіб аналізу можна обирати для кожної пісні.",
    failed: "Не вдалося розпізнати пісню в хмарі",
    retry: "Розпізнати на телефоні",
    local: "Локальне розпізнавання"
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
        { text: labels.title, onPress: () => choose("cloud") }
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
