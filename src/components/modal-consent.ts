import { Alert } from "react-native";
import i18n from "i18next";
import { usePreferences } from "./preferences";

const copy = {
  en: {
    uploading: "Uploading song",
    verifying: "Checking upload",
    title: "Cloud chord analysis",
    summary:
      "Modal (USA) can analyze full songs for chords and tabs, including songs found by microphone. Groq (USA) can transcribe selected songs.",
    details:
      "Modal (USA) receives the full song and an anonymous installation ID to limit requests, including songs found by microphone. If the service is busy or the daily limit is reached, you can choose to analyze on your device. Change your choice in Settings → Privacy.",
    lyrics:
      "For lyrics, the selected audio goes through Cloudflare to Groq. FreeTune also searches by song title and artist.",
    failed: "Could not analyze the song in the cloud",
    retry: "Analyze on device",
    allow: "Use Modal",
    tabs: "Modal · chords and tabs only",
    local: "On device",
    reset: "Change cloud analysis"
  },
  ru: {
    uploading: "Отправка песни",
    verifying: "Проверка файла",
    title: "Облачный анализ аккордов",
    summary:
      "В Modal (США) отправляются полные песни для аккордов и табов, включая найденные с микрофона. В Groq (США) можно отправить выбранную песню для текста.",
    details:
      "В Modal (США) передаются полная песня и случайный код установки для учёта лимита. Это касается и песен, найденных с микрофона. Если сервис занят или дневной лимит исчерпан, можно выбрать анализ на телефоне. Изменить выбор можно в Настройках → Конфиденциальность.",
    lyrics:
      "Для текста выбранная запись передаётся через Cloudflare в Groq. FreeTune также ищет текст по названию и исполнителю.",
    failed: "Не удалось распознать песню в облаке",
    retry: "Распознать на телефоне",
    allow: "Через Modal",
    tabs: "Modal · только аккорды и табы",
    local: "На телефоне",
    reset: "Изменить способ анализа"
  },
  ua: {
    uploading: "Надсилання пісні",
    verifying: "Перевірка файлу",
    title: "Хмарний аналіз акордів",
    summary:
      "До Modal (США) надсилаються повні пісні для акордів і табів, зокрема знайдені через мікрофон. До Groq (США) можна надіслати вибрану пісню для тексту.",
    details:
      "У Modal (США) передаються повна пісня та випадковий код встановлення для обліку ліміту. Це стосується й пісень, знайдених через мікрофон. Якщо сервіс зайнятий або денний ліміт вичерпано, можна вибрати аналіз на телефоні. Змінити вибір можна в Налаштуваннях → Конфіденційність.",
    lyrics:
      "Для тексту вибраний запис передається через Cloudflare до Groq. FreeTune також шукає текст за назвою та виконавцем.",
    failed: "Не вдалося розпізнати пісню в хмарі",
    retry: "Розпізнати на телефоні",
    allow: "Через Modal",
    tabs: "Modal · лише акорди й таби",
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
      labels.details,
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
