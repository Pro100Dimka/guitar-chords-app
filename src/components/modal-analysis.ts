import {
  AppState,
  DeviceEventEmitter,
  NativeModules,
  Platform
} from "react-native";
import { Dirs, FileSystem } from "react-native-file-access";
import { usePreferences } from "./preferences";
import { chooseModal } from "./modal-consent";

import { byteLength, toByteArray } from "base64-js";

const endpoint =
  "https://pro100dimka-and--freetune-analysis.us-east.modal.run/v1";
export const premiumAvailable = () =>
  Platform.OS === "ios" || Platform.OS === "android";
export type CloudPhase = "uploading" | "verifying" | "cloud" | "searching";
const cache = new Map<string, string>();
// Identical untagged audio can be submitted under different recording names.
function cacheKey(hash: string, song?: { title: string; artist: string }) {
  return JSON.stringify([hash, song?.title ?? "", song?.artist ?? ""]);
}
let partRequest = 0;

const retention = 30 * 60 * 1000;
export type PendingAnalysis = {
  job: string;
  hash: string;
  expires: number;
  title: string;
  artist: string;
  percent: number;
};
const checkpoint = () =>
  Dirs?.CacheDir && Dirs.CacheDir + "/freetune-analysis-v1.json";

// Native writes and deletes can finish out of order on the same file.
let checkpointWrite = Promise.resolve();
function remember(task?: PendingAnalysis) {
  checkpointWrite = checkpointWrite.then(() => writeCheckpoint(task));
  return checkpointWrite;
}

async function writeCheckpoint(task?: PendingAnalysis) {
  try {
    const path = checkpoint();
    if (!path) return;
    if (task) await FileSystem.writeFile(path, JSON.stringify(task));
    else await FileSystem.unlink(path);
  } catch {
    // A full or evicted cache must not prevent live analysis.
  }
}

export async function pendingAnalysis(): Promise<PendingAnalysis | undefined> {
  const path = checkpoint();
  if (!path) return;
  const revision = checkpointWrite;
  await revision;
  let data: string;
  try {
    data = await FileSystem.readFile(path);
  } catch {
    return;
  }
  // Startup can finish reading after a new analysis has claimed the file.
  if (revision !== checkpointWrite) return;
  try {
    const task = JSON.parse(data);
    if (
      usePreferences.getState().modalAnalysis === "cloud" &&
      typeof task?.job === "string" &&
      /^[a-f0-9]{64}$/.test(task.job) &&
      typeof task.hash === "string" &&
      /^[a-f0-9]{64}$/i.test(task.hash) &&
      typeof task.title === "string" &&
      typeof task.artist === "string" &&
      Number.isInteger(task.percent) &&
      task.percent >= 0 &&
      task.percent < 100 &&
      Number.isFinite(task.expires) &&
      task.expires > Date.now() &&
      task.expires <= Date.now() + retention
    )
      return task;
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
  }
  await remember();
}

export function waitForAnalysisForeground(signal: AbortSignal) {
  if (
    signal.aborted ||
    !["background", "inactive"].includes(AppState.currentState)
  )
    return;
  return new Promise<void>((resolve) => {
    const finish = () => {
      sub.remove();
      signal.removeEventListener("abort", finish);
      resolve();
    };
    const sub = AppState.addEventListener("change", (state) => {
      if (state === "active") finish();
    });
    signal.addEventListener("abort", finish);
  });
}

export function clearCloudResults() {
  cache.clear();
  void remember();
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
      if (byteLength(body) !== length) throw new Error("ShortRead");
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
          let status: number | undefined;
          if (direct) {
            try {
              status = await direct.send(id, upload, index, body);
            } catch (error) {
              // Android can lose the response after the server stored the part.
              if (
                !error ||
                typeof error !== "object" ||
                !("code" in error) ||
                error.code !== "PartFailed"
              )
                throw error;
            }
          } else {
            const reply = native
              ? await native.result
              : await fetch(endpoint + "/part", {
                  method: "PUT",
                  credentials: "omit",
                  signal: piece.signal,
                  headers,
                  body: toByteArray(body).buffer as ArrayBuffer
                });
            status = reply.status;
          }
          if (status === 204) break;
          if (
            direct &&
            (status === undefined || status <= 0 || !Number.isFinite(status))
          ) {
            if (piece.signal.aborted) throw new Error("Cancelled");
            const ack = await fetch(endpoint + "/part", {
              headers,
              credentials: "omit",
              signal: piece.signal
            });
            if (ack.status === 204) break;
            if (ack.status === 410) throw new Error("PartRejected");
          } else if (status !== undefined && status < 500)
            throw new Error("PartRejected");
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
        await waitForAnalysisForeground(signal);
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

async function releaseCloudResources(transfer?: string, job?: string) {
  const remove = async (url: string, headers: Record<string, string>) => {
    const stop = new AbortController();
    const timer = setTimeout(() => stop.abort(), 8000);
    try {
      const result = await fetch(url, {
        method: "DELETE",
        headers,
        credentials: "omit",
        signal: stop.signal
      });
      return result.status;
    } catch {
      console.warn("Cloud analysis cleanup request failed");
    } finally {
      clearTimeout(timer);
    }
  };
  // POST consumes the upload before its response reaches the client.
  // Remove pending parts first so a late POST cannot start a new job.
  if (transfer) {
    const status = await remove(endpoint + "/part", { "X-Upload": transfer });
    if (status === 204) return;
  }
  if (job) await remove(endpoint, { "X-Job": job });
}

// No account credential is compiled into the app. The public gateway bounds
// work before scheduling any GPU and exposes only a one-time job capability.
export async function modalAnalysis(
  uri: string,
  signal: AbortSignal,
  phase: (next: CloudPhase) => void,
  validate: (value: unknown) => boolean,
  context?: {
    title: string;
    artist: string;
    resume?: PendingAnalysis;
    catalog?: { album?: string; duration?: number };
    deferAck: (ack: () => Promise<void>) => void;
  }
): Promise<unknown | undefined> {
  if (signal.aborted || usePreferences.getState().modalAnalysis === "device")
    return;
  const controller = new AbortController();
  const cancel = () => controller.abort();
  signal.addEventListener("abort", cancel);
  let received = false;
  let job: string | undefined;
  let transfer: string | undefined;
  const request = (
    options: {
      method?: string;
      headers: Record<string, string>;
      body?: string;
    },
    ms: number,
    path = ""
  ) => {
    const attempt = new AbortController();
    const abort = () => attempt.abort();
    controller.signal.addEventListener("abort", abort);
    const timer = setTimeout(abort, ms);
    return fetch(endpoint + path, {
      ...options,
      credentials: "omit",
      signal: attempt.signal
    }).finally(() => {
      clearTimeout(timer);
      controller.signal.removeEventListener("abort", abort);
    });
  };
  try {
    let task = context?.resume;
    if (!task && context?.catalog) {
      if (usePreferences.getState().modalAnalysis !== "cloud") return;
      phase("searching");
      const start = await request(
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Bass-Tab": "1",
            "X-Install": installId()
          },
          body: JSON.stringify({
            artist: context.artist,
            title: context.title,
            album: context.catalog.album,
            duration: context.catalog.duration
          })
        },
        55000,
        "/catalog"
      );
      if (start.status === 200) {
        const cached: unknown = await start.json();
        return !controller.signal.aborted && validate(cached)
          ? cached
          : undefined;
      }
      if (start.status !== 202) return;
      const { job: ticket, hash } = await start.json();
      if (
        typeof ticket !== "string" ||
        !/^[a-f0-9]{64}$/.test(ticket) ||
        typeof hash !== "string" ||
        !/^[a-f0-9]{64}$/.test(hash)
      )
        return;
      task = {
        job: ticket,
        hash,
        expires: Date.now() + retention,
        title: context.title,
        artist: context.artist,
        percent: 0
      };
    }
    if (!task) {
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
      const hit = cache.get(cacheKey(hash, context));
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
      const { upload, partBytes, maxBytes, job: reserved } = await check.json();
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
      const pending = (ticket: string): PendingAnalysis => ({
        job: ticket,
        hash,
        expires: Date.now() + retention,
        title: context?.title ?? "",
        artist: context?.artist ?? "",
        percent: 0
      });
      // iOS may suspend the app after the server accepts the POST but
      // before fetch delivers its response. Persist the private ticket first.
      if (typeof reserved === "string" && /^[0-9a-f]{64}$/.test(reserved)) {
        job = reserved;
        task = pending(reserved);
        await remember(task);
        if (controller.signal.aborted) return;
      }
      try {
        const hint =
          context &&
          encodeURIComponent(
            JSON.stringify({
              artist: context.artist,
              title: context.title
            })
          );
        const start = await request(
          {
            method: "POST",
            headers: {
              ...headers,
              "X-Upload": upload,
              "X-Lyrics": "1",
              ...(hint && hint.length <= 4096 ? { "X-Track": hint } : {})
            }
          },
          30000
        );
        if (start.status >= 500) throw new Error("ServerUnavailable");
        if (start.status !== 202) return;
        const ticket = (await start.json()).job;
        if (typeof ticket !== "string" || !/^[0-9a-f]{64}$/.test(ticket))
          return;
        task = pending(ticket);
        transfer = undefined;
      } catch {
        if (!task || controller.signal.aborted) return;
        // Keep the upload for cleanup until polling confirms the POST was accepted.
      }
    }
    const { job: ticket, hash } = task;
    job = ticket;
    // Keep the ticket for cleanup even if the response arrived after cancellation.
    if (controller.signal.aborted) return;
    // A restored ticket is already on disk and may be close to expiry.
    if (!context?.resume) await remember(task);
    if (controller.signal.aborted) return;
    phase("cloud");
    if (!context?.resume) await waitForPoll(controller.signal);
    if (controller.signal.aborted) return;
    if (task.percent)
      DeviceEventEmitter.emit("FreeTuneCloudProgress", task.percent);
    let failures = 0;
    while (!controller.signal.aborted) {
      await waitForAnalysisForeground(controller.signal);
      if (controller.signal.aborted || Date.now() >= task.expires) return;
      let value: unknown;
      try {
        const started = Date.now();
        const poll = await request(
          {
            headers: {
              "X-Job": ticket,
              "X-Wait": "20",
              "X-Progress": "1",
              "X-Bass-Tab": "1"
            }
          },
          35000
        );
        if (poll.status === 200 || poll.status === 202) transfer = undefined;
        if (controller.signal.aborted) return;
        if (poll.status === 202) {
          const percent = Number(poll.headers?.get("X-Progress"));
          failures = 0;
          if (
            Number.isInteger(percent) &&
            percent > task.percent &&
            percent < 100
          ) {
            task = { ...task, percent };
            DeviceEventEmitter.emit("FreeTuneCloudProgress", percent);
            await remember(task);
          }
          if (Date.now() - started < 1000) await waitForPoll(controller.signal);
          continue;
        }
        if (poll.status >= 500 || poll.status === 404)
          throw new Error("ServerUnavailable");
        if (poll.status !== 200) return;
        value = await poll.json();
      } catch {
        await waitForAnalysisForeground(controller.signal);
        if (controller.signal.aborted || ++failures > 2) return;
        await waitForPoll(controller.signal);
        continue;
      }
      await waitForAnalysisForeground(controller.signal);
      if (controller.signal.aborted || !validate(value)) return;
      received = true;
      DeviceEventEmitter.emit("FreeTuneCloudProgress", 100);
      if (cache.size >= 2) cache.delete(cache.keys().next().value!);
      cache.set(cacheKey(hash, task), JSON.stringify(value));
      return value;
    }
  } catch {
    // The caller owns cancellation and the offline fallback.
  } finally {
    signal.removeEventListener("abort", cancel);
    controller.abort();
    const release = async () => {
      if (job) await remember();
      void releaseCloudResources(transfer, job);
    };
    if (received && context) context.deferAck(release);
    else await release();
  }
}
