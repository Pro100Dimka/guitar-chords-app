import { Dirs, FileSystem } from "react-native-file-access";
import { recognizeLocalSong, type LocalSongChords } from "../local-song-chords";
import type { RecognizedSong } from "./recognition";

import {
  maxRecordingBytes,
  catalogHeaders,
  findOnlineRecording
} from "./recording-catalog";

export async function analyzeOnlineRecording(
  song: RecognizedSong,
  onPhase: Parameters<typeof recognizeLocalSong>[0],
  signal: AbortSignal
): Promise<LocalSongChords | null> {
  const track = await findOnlineRecording(song, signal);
  if (!track || signal.aborted) return null;
  const path =
    Dirs.CacheDir +
    "/freetune-online-" +
    Date.now() +
    "-" +
    Math.random().toString(36).slice(2) +
    ".mp3";
  try {
    const cancel = () => void request.cancel().catch(() => {});
    const request = FileSystem.fetchManaged(
      track.url,
      { path, headers: catalogHeaders },
      (bytes) => {
        if (bytes > (track.size ?? maxRecordingBytes)) cancel();
      }
    );
    signal.addEventListener("abort", cancel, { once: true });
    const timer = setTimeout(cancel, 90000);
    try {
      const response = await request.result;
      if (signal.aborted || response.status !== 200) return null;
      const type = response.getHeader("Content-Type") ?? "";
      const live = track.contentSource.name === "LiveMuz";
      const ua = track.contentSource.name === "UA-Zvuk";
      const open = ["Jamendo", "Wikimedia Commons"].includes(
        track.contentSource.name
      );
      if (
        ((ua || open) && response.url !== track.url) ||
        (live && !/^https:\/\/(?:cdn\.)?livemuz\.com\//i.test(response.url)) ||
        (!/^audio\/(?:mpeg|mp3)(?:;|$)/i.test(type) &&
          !(live && /^(?:binary|application)\/octet-stream(?:;|$)/i.test(type)))
      )
        return null;
      if (live || ua) {
        const header = await FileSystem.readFileChunk(path, 0, 3, "base64");
        if (header !== "SUQz" && !/^\/\/[opqrstuv]/.test(header)) return null;
      }
    } finally {
      clearTimeout(timer);
      signal.removeEventListener("abort", cancel);
    }
    // Some Audius nodes stream without a length header. Verify the decoded duration too.
    const { size } = await FileSystem.stat(path);
    if (
      !size ||
      size > maxRecordingBytes ||
      (track.size !== undefined && size !== track.size) ||
      ("sha1" in track &&
        (await FileSystem.hash(path, "SHA-1")).toLowerCase() !== track.sha1) ||
      signal.aborted
    )
      return null;
    const analysis = await recognizeLocalSong(
      onPhase,
      false,
      {
        song: {
          title: song.title,
          artist: song.artist,
          uri: "file://" + path,
          token: path
        },
        signal
      },
      false
    );
    if (Math.abs(analysis.duration - track.duration) > 2) return null;
    return { ...analysis, contentSource: track.contentSource };
  } finally {
    await FileSystem.unlink(path).catch(() => {});
  }
}
