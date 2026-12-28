import {
  encodeAudioBase64,
  decodeAudioAssetInChunks
} from "./audio-asset-codec";
import { backgroundTurn, finishParserAsync } from "./cooperative-work";
import { performanceAudio } from "./performance-audio";
import { writePcmHeader } from "./pcm-wave";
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

// Only simultaneous requests with the same cancellation lifetime can share
// a decode. Never retain a bank of uncompressed samples between batches.
const decoding = new WeakMap<AbortSignal, Map<string, Promise<Uint8Array>>>();

function* bassWave(pcm: Uint8Array, rate: number, gain: number) {
  const view = new DataView(pcm.buffer, pcm.byteOffset, pcm.length);
  const scratch = new Uint8Array(12288);
  const output = new DataView(scratch.buffer);
  const chunks: string[] = [];
  let start = 0;
  do {
    const header = start ? 0 : 44;
    const end = Math.min(pcm.length, start + scratch.length - header);
    if (header) writePcmHeader(scratch, pcm.length, rate, 2);
    // Gain belongs to this voice. Keep the shared stereo PCM immutable.
    if (gain !== 1) {
      for (let i = start; i < end; i += 2)
        output.setInt16(
          header + i - start,
          Math.max(
            -32768,
            Math.min(32767, Math.round(view.getInt16(i, true) * gain))
          ),
          true
        );
    } else if (header) scratch.set(pcm.subarray(start, end), header);
    chunks.push(
      encodeAudioBase64(
        header || gain !== 1
          ? scratch.subarray(0, header + end - start)
          : pcm.subarray(start, end)
      )
    );
    start = end;
    yield;
  } while (start < pcm.length);
  return chunks.join("");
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
  const asset = banks[kind][string]()[index];
  // Use the normal prepared-player cache and its write tracking. The iOS
  // worker builds the stereo WAV directly, without a PCM round trip via JS.
  if (
    performanceAudio.preparedFingeringSupported &&
    performanceAudio.hasInstrumentFLAC &&
    asset.startsWith("f:")
  ) {
    const ready = await performanceAudio
      .prepareFingering(
        key,
        `bass-flac:${rate}:${gain}:${asset.slice(2)}`,
        signal
      )
      .catch(() => false);
    if (ready || signal?.aborted) return;
    // A native decoder may decline a supported asset. Retry with our codec.
  }
  const source = `${kind}:${string}:${index}`;
  let pending = signal && decoding.get(signal);
  if (signal && !pending) decoding.set(signal, (pending = new Map()));
  let task = pending?.get(source);
  if (!task) {
    task = finishParserAsync(
      decodeAudioAssetInChunks(asset),
      signal,
      false,
      backgroundTurn
    );
    pending?.set(source, task);
  }
  let pcm: Uint8Array;
  try {
    pcm = await task;
  } finally {
    if (pending?.get(source) === task) pending.delete(source);
  }
  const wave = await finishParserAsync(
    bassWave(pcm, rate, gain),
    signal,
    false,
    backgroundTurn
  );
  if (signal?.aborted) return;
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
