import { fromByteArray } from "base64-js";
import { decodeAudioAssetInChunks } from "./audio-asset-codec";
import { finishParserAsync } from "./cooperative-work";
import { performanceAudio } from "./performance-audio";
import { pcmWave } from "./pcm-wave";
import { BASS_TUNING, type TabNote } from "./tablature";

// Load only the articulation and string being played.
const banks: Record<"finger" | "mute" | "dead", (() => string[])[]> = {
  finger: [
    () => require("../../assets/bass/finger-0.json"),
    () => require("../../assets/bass/finger-1.json"),
    () => require("../../assets/bass/finger-2.json"),
    () => require("../../assets/bass/finger-3.json")
  ],
  mute: [
    () => require("../../assets/bass/mute-0.json"),
    () => require("../../assets/bass/mute-1.json"),
    () => require("../../assets/bass/mute-2.json"),
    () => require("../../assets/bass/mute-3.json")
  ],
  dead: [
    () => require("../../assets/bass/dead-0.json"),
    () => require("../../assets/bass/dead-1.json"),
    () => require("../../assets/bass/dead-2.json"),
    () => require("../../assets/bass/dead-3.json")
  ]
};
const frets = [0, 3, 5, 7, 9, 12, 15, 17, 19];

function voice(note: TabNote, string: number, open: number, volume: number) {
  const kind: keyof typeof banks =
    note.accent === "dead"
      ? "dead"
      : note.techniques?.includes("palmMute") || note.attackKind === "muted"
        ? "mute"
        : "finger";
  const offset = open + note.fret - BASS_TUNING[string];
  const index =
    kind === "dead"
      ? (note.velocity ?? 46) < 44
        ? 0
        : (note.velocity ?? 46) > 48
          ? 2
          : 1
      : frets.reduce(
          (best, fret, i) =>
            Math.abs(fret - offset) < Math.abs(frets[best] - offset) ? i : best,
          0
        );
  const rate =
    kind === "dead"
      ? 48000
      : Math.round(48000 * 2 ** ((offset - frets[index]) / 12));
  const gain =
    (volume / 100) *
    (kind === "dead" ? 1 : Math.sqrt((note.velocity ?? 64) / 64)) *
    (note.accent === "ghost" ? 0.45 : 1);
  return {
    kind,
    index,
    rate,
    gain,
    key: `bass:${kind}:${string}:${index}:${rate}:${gain}`
  };
}

export function bassNoteKey(
  note: TabNote,
  string: number,
  open: number,
  volume = 100
) {
  return voice(note, string, open, volume).key;
}

export async function prepareBassNote(
  note: TabNote,
  string: number,
  open: number,
  volume = 100,
  signal?: AbortSignal
) {
  if (signal?.aborted) return;
  const { kind, index, rate, gain, key } = voice(note, string, open, volume);
  if (
    performanceAudio.preparedFingeringSupported &&
    (await performanceAudio.prepareFingering(key, "", signal))
  )
    return;
  if (signal?.aborted) return;
  const encoded = banks[kind][string]()[index];
  const pcm = await finishParserAsync(
    decodeAudioAssetInChunks(encoded),
    signal,
    false
  );
  const bytes = pcmWave(pcm.length / 4, rate, 2);
  bytes.set(pcm, 44);
  if (gain !== 1) {
    const view = new DataView(bytes.buffer);
    for (let i = 44; i < bytes.length; i += 2)
      view.setInt16(
        i,
        Math.max(
          -32768,
          Math.min(32767, Math.round(view.getInt16(i, true) * gain))
        ),
        true
      );
  }
  if (signal?.aborted) return;
  const wave = fromByteArray(bytes);
  if (!performanceAudio.preparedFingeringSupported) {
    performanceAudio.prepareGuitar(key, wave);
    return;
  }
  if (
    !(await performanceAudio.prepareFingering(key, wave, signal)) &&
    !signal?.aborted
  )
    throw new Error("Bass preparation failed");
}
