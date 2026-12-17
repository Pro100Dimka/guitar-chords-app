import { DeviceEventEmitter, NativeModules, Platform } from "react-native";
import { FileSystem } from "react-native-file-access";
import { usePreferences } from "./preferences";
import { chooseModal } from "./modal-consent";

import { toByteArray } from "base64-js";

const endpoint =
  "https://pro100dimka-and--freetune-analysis.us-east.modal.run/v1";
export type CloudPhase = "uploading" | "verifying" | "cloud";
const cache = new Map<string, string>();
let partRequest = 0;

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

// Only count server acknowledgements. A native socket can buffer megabytes.
async function sendParts(
  uri: string,
  size: number,
  partBytes: number,
  upload: string,
  signal: AbortSignal
) {
  let next = 0;
  let accepted = 0;
  async function worker() {
    while (next * partBytes < size) {
      const index = next++;
      const offset = index * partBytes;
      const length = Math.min(partBytes, size - offset);
      const body = await FileSystem.readFileChunk(
        uri,
        offset,
        length,
        "base64"
      );
      if (body.length !== 4 * Math.ceil(length / 3))
        throw new Error("ShortRead");
      for (let attempt = 0; ; attempt++) {
        if (
          signal.aborted ||
          usePreferences.getState().modalAnalysis !== "cloud"
        )
          throw new Error("Cancelled");
        const piece = new AbortController();
        const direct =
          Platform.OS === "android" ? NativeModules.ModalUpload : undefined;
        const id = String(++partRequest);
        let native: ReturnType<typeof FileSystem.fetchManaged> | undefined;
        const abort = () => {
          direct?.cancel(id);
          piece.abort();
          if (native) void Promise.resolve(native.cancel()).catch(() => {});
        };
        signal.addEventListener("abort", abort);
        const timer = setTimeout(abort, 65000);
        try {
          const headers = {
            "X-Upload": upload,
            "X-Index": String(index),
            "Content-Type": "application/octet-stream"
          };
          // Older Android Dev builds can still use FileAccess through Metro.
          if (!direct && Platform.OS === "android")
            native = FileSystem.fetchManaged(endpoint + "/part", {
              method: "PUT",
              headers: { ...headers, "X-Part-Encoding": "base64" },
              body
            });
          const reply = direct
            ? { status: await direct.send(id, upload, index, body) }
            : native
              ? await native.result
              : await fetch(endpoint + "/part", {
                  method: "PUT",
                  credentials: "omit",
                  signal: piece.signal,
                  headers,
                  body: toByteArray(body).buffer as ArrayBuffer
                });
          if (reply.status === 204) break;
          if (!Number.isFinite(reply.status) && direct) {
            const ack = await fetch(endpoint + "/part", {
              headers,
              credentials: "omit",
              signal: piece.signal
            });
            if (ack.status === 204) break;
          }
          if (reply.status < 500) throw new Error("PartRejected");
        } catch (error) {
          if (
            signal.aborted ||
            (error instanceof Error && error.message === "PartRejected")
          )
            throw error;
        } finally {
          clearTimeout(timer);
          signal.removeEventListener("abort", abort);
        }
        if (attempt >= 1) throw new Error("UploadFailed");
      }
      if (signal.aborted) return;
      accepted += length;
      DeviceEventEmitter.emit(
        "FreeTuneUploadProgress",
        Math.floor((100 * accepted) / size)
      );
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(5, Math.ceil(size / partBytes)) }, worker)
  );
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
  let transfer: string | undefined;
  const request = (
    options: { method?: string; headers: Record<string, string> },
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
    const check = await request(
      {
        headers: {
          ...headers,
          "X-Size": String(size),
          "X-SHA256": hash.toLowerCase()
        }
      },
      20000
    );
    if (!check.ok) return;
    const { upload, partBytes, maxBytes } = await check.json();
    if (typeof upload !== "string" || !/^[a-f0-9]{64}$/.test(upload)) return;
    transfer = upload;
    if (
      !Number.isInteger(partBytes) ||
      partBytes < 65536 ||
      partBytes > 1048576 ||
      size > maxBytes ||
      controller.signal.aborted
    )
      return;
    await sendParts(uri, size, partBytes, upload, controller.signal);
    if (controller.signal.aborted) return;
    phase("verifying");
    const start = await request(
      { method: "POST", headers: { ...headers, "X-Upload": upload } },
      30000
    );
    if (start.status !== 202) return;
    const ticket = (await start.json()).job;
    transfer = undefined;
    if (typeof ticket !== "string" || !/^[0-9a-f]{64}$/.test(ticket)) return;
    job = ticket;
    timeout = setTimeout(cancel, 145000);
    phase("cloud");
    await waitForPoll(controller.signal);
    let failures = 0;
    while (!controller.signal.aborted) {
      let value: unknown;
      try {
        const started = Date.now();
        const poll = await request(
          { headers: { "X-Job": ticket, "X-Wait": "20", "X-Progress": "1" } },
          35000
        );
        if (poll.status === 202) {
          const percent = Number(poll.headers?.get("X-Progress"));
          if (Number.isInteger(percent) && percent > 0 && percent < 100)
            DeviceEventEmitter.emit("FreeTuneCloudProgress", percent);
          if (Date.now() - started < 1000) await waitForPoll(controller.signal);
          continue;
        }
        if (poll.status >= 500) throw new Error("ServerUnavailable");
        if (poll.status !== 200) return;
        value = await poll.json();
      } catch {
        if (controller.signal.aborted || ++failures > 2) return;
        await waitForPoll(controller.signal);
        continue;
      }
      if (controller.signal.aborted || !validate(value)) return;
      DeviceEventEmitter.emit("FreeTuneCloudProgress", 100);
      if (cache.size >= 2) cache.delete(cache.keys().next().value!);
      cache.set(hash, JSON.stringify(value));
      return value;
    }
  } catch {
    // The caller owns cancellation and the offline fallback.
  } finally {
    clearTimeout(timeout);
    signal.removeEventListener("abort", cancel);
    controller.abort();
    if (job || transfer) {
      const stop = new AbortController();
      const timer = setTimeout(() => stop.abort(), 8000);
      void fetch(transfer ? endpoint + "/part" : endpoint, {
        method: "DELETE",
        headers: transfer ? { "X-Upload": transfer } : { "X-Job": job! },
        credentials: "omit",
        signal: stop.signal
      })
        .catch(() => {})
        .finally(() => clearTimeout(timer));
    }
  }
}
