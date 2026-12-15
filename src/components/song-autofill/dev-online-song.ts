/* global __DEV__ */
import { NativeModules, TurboModuleRegistry } from "react-native";
import { Dirs, FileSystem } from "react-native-file-access";
import {
  localSongChordsSupported,
  recognizeLocalSong,
  type LocalSongChords
} from "../local-song-chords";
import type { RecognizedSong } from "./recognition";

export async function devOnlineSongEndpoint(signal: AbortSignal) {
  if (!__DEV__ || !localSongChordsSupported()) return undefined;
  const source =
    NativeModules.SourceCode ?? TurboModuleRegistry.get("SourceCode");
  const script = source?.getConstants?.()?.scriptURL ?? source?.scriptURL;
  const origin =
    typeof script === "string"
      ? /^https?:\/\/[^/]+/.exec(script)?.[0]
      : undefined;
  if (!origin) return undefined;
  const endpoint = origin + "/__freetune_chords/online-audio";
  try {
    const response = await fetch(endpoint + "/status", {
      signal,
      credentials: "omit"
    });
    return response.status === 204 ? endpoint : undefined;
  } catch {
    return undefined;
  }
}

export async function analyzeDevOnlineSong(
  endpoint: string,
  { title, artist, duration }: RecognizedSong,
  onAnalyze: () => void,
  signal: AbortSignal
): Promise<LocalSongChords> {
  if (signal.aborted) throw new Error("Cancelled");
  const path = `${Dirs.CacheDir}/freetune-online-${Date.now()}-${Math.random().toString(36).slice(2)}.m4a`;
  const request = FileSystem.fetchManaged(endpoint, {
    path,
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ title, artist, duration })
  });
  const cancel = () => void request.cancel().catch(() => {});
  signal.addEventListener("abort", cancel, { once: true });
  try {
    const response = await request.result;
    if (signal.aborted) throw new Error("Cancelled");
    if (!response.ok || response.getHeader("Content-Type") !== "audio/mp4")
      throw new Error("LocalChordsOnlineUnavailable");
    return await recognizeLocalSong(onAnalyze, false, {
      song: { token: path, uri: `file://${path}`, title, artist },
      signal
    });
  } finally {
    signal.removeEventListener("abort", cancel);
    await FileSystem.unlink(path).catch(() => {});
  }
}
