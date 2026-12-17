import { DeviceEventEmitter } from "react-native";
import { FileSystem } from "react-native-file-access";
import { usePreferences } from "./preferences";
import { chooseModal } from "./modal-consent";

declare const __DEV__: boolean;

const endpoint =
  "https://pro100dimka-and--freetune-analysis.us-east.modal.run/v1";
export type CloudPhase = "uploading" | "cloud";
const cache = new Map<string, string>();

export function clearCloudResults() {
  cache.clear();
}

function installId() {
  const settings = usePreferences.getState();
  if (settings.modalInstall) return settings.modalInstall;
  // Quota label only. Access to an individual job requires a separate server token.
  const id = Array.from({ length: 32 }, () =>
    Math.floor(Math.random() * 16).toString(16)
  ).join("");
  settings.update({ modalInstall: id });
  return id;
}

function waitForPoll(signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const cancel = () => {
      clearTimeout(timer);
      reject(new Error("Cancelled"));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", cancel);
      resolve();
    }, 2000);
    if (signal.aborted) cancel();
    else signal.addEventListener("abort", cancel);
  });
}

// Allow a slow but active mobile upload. The GPU clock only starts once
// the server receives the whole file.
function upload(uri: string, install: string, signal: AbortSignal) {
  return new Promise<string>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    const cancel = () => xhr.abort();
    let idle: ReturnType<typeof setTimeout>;
    const reset = () => {
      clearTimeout(idle);
      idle = setTimeout(cancel, 30000);
    };
    const fail = () => reject(new Error("CloudUnavailable"));
    xhr.open("POST", endpoint);
    xhr.setRequestHeader("X-Install", install);
    xhr.timeout = 270000;
    xhr.withCredentials = false;
    xhr.upload.onprogress = ({ loaded, total }) => {
      reset();
      if (total > 0 && loaded >= total) clearTimeout(idle);
      if (total > 0)
        DeviceEventEmitter.emit(
          "FreeTuneUploadProgress",
          Math.min(100, Math.floor((loaded * 100) / total))
        );
    };
    xhr.onabort = xhr.onerror = xhr.ontimeout = fail;
    xhr.onload = () => {
      try {
        if (xhr.status !== 202) {
          if (__DEV__) console.warn("Modal upload HTTP", xhr.status);
          return fail();
        }
        resolve(JSON.parse(xhr.responseText).job);
      } catch {
        fail();
      }
    };
    xhr.onloadend = () => {
      clearTimeout(idle);
      signal.removeEventListener("abort", cancel);
    };
    const form = new FormData();
    form.append("audio", {
      uri,
      type: "application/octet-stream",
      name: "audio"
    });
    if (signal.aborted) return fail();
    signal.addEventListener("abort", cancel);
    reset();
    xhr.send(form);
  });
}

// No account credential is compiled into the app. The public gateway bounds
// work before scheduling any GPU and exposes only a one-time job capability.
export async function modalAnalysis(
  uri: string,
  signal: AbortSignal,
  phase: (next: CloudPhase) => void,
  validate: (value: unknown) => boolean
): Promise<unknown | undefined> {
  if (signal.aborted || usePreferences.getState().modalAnalysis === "device")
    return;
  const controller = new AbortController();
  const cancel = () => controller.abort();
  signal.addEventListener("abort", cancel);
  let timeout: ReturnType<typeof setTimeout> | undefined;
  let job: string | undefined;
  const request = (
    options: { headers: Record<string, string> },
    ms: number
  ) => {
    const timer = setTimeout(cancel, ms);
    return fetch(endpoint, {
      ...options,
      credentials: "omit",
      signal: controller.signal
    }).finally(() => clearTimeout(timer));
  };
  try {
    const { size } = await FileSystem.stat(uri);
    if (!Number.isFinite(size) || size < 4096 || size > 128 * 1024 * 1024)
      return;
    if (controller.signal.aborted) return;
    if (usePreferences.getState().modalAnalysis === "ask")
      await chooseModal(signal);
    if (
      controller.signal.aborted ||
      usePreferences.getState().modalAnalysis !== "cloud"
    )
      return;
    const hash = await FileSystem.hash(uri, "SHA-256");
    if (!/^[0-9a-f]{64}$/i.test(hash) || controller.signal.aborted) return;
    const hit = cache.get(hash);
    if (hit) return JSON.parse(hit);
    const headers = { "X-Install": installId() };
    phase("uploading");
    const check = await request({ headers }, 8000);
    if (!check.ok || !((await check.json()).maxBytes >= size)) return;
    if (
      controller.signal.aborted ||
      usePreferences.getState().modalAnalysis !== "cloud"
    )
      return;
    const ticket = await upload(uri, headers["X-Install"], controller.signal);
    if (typeof ticket !== "string" || !/^[0-9a-f]{64}$/.test(ticket)) return;
    job = ticket;
    timeout = setTimeout(cancel, 145000);
    phase("cloud");
    while (!controller.signal.aborted) {
      await waitForPoll(controller.signal);
      const poll = await request({ headers: { "X-Job": ticket } }, 12000);
      if (poll.status === 202) continue;
      if (poll.status !== 200) return;
      job = undefined;
      const value: unknown = await poll.json();
      if (controller.signal.aborted || !validate(value)) return;
      if (cache.size >= 2) cache.delete(cache.keys().next().value!);
      cache.set(hash, JSON.stringify(value));
      return value;
    }
  } catch {
    // The caller owns cancellation and the offline fallback.
  } finally {
    clearTimeout(timeout);
    signal.removeEventListener("abort", cancel);
    if (job) {
      const stop = new AbortController();
      const timer = setTimeout(() => stop.abort(), 8000);
      void fetch(endpoint, {
        method: "DELETE",
        headers: { "X-Job": job },
        credentials: "omit",
        signal: stop.signal
      })
        .catch(() => {})
        .finally(() => clearTimeout(timer));
    }
  }
}
