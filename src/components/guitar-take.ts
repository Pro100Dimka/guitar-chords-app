import { toByteArray } from "base64-js";
import { strokeRate } from "./bundled-flac";
import { writePcmHeader } from "./pcm-wave";
import {
  encodeAudioBase64,
  decodeAudioAsset,
  isPackedAudio
} from "./audio-asset-codec";
import { backgroundTurn, cooperativeWork } from "./cooperative-work";
import { Dirs, FileSystem } from "react-native-file-access";

export const GUITAR_TAKE_LIMIT_MS = 120_000;
const maxAttacks = 8_192;
const stringGain = 0.22;
const clock = globalThis as typeof globalThis & {
  performance: { now: () => number };
};

type Attack = {
  wave: string;
  at: number;
  gain: number;
  until?: number;
};

function view(bytes: Uint8Array) {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

function header(wave: string) {
  return view(toByteArray(wave.slice(0, 60)));
}

function audiblePrefix(
  wave: string,
  length: number,
  rate: number,
  native: boolean
) {
  const info = header(wave);
  const ratio = info.getUint32(24, true) / rate;
  // Include the interpolation neighbour and end on both a PCM frame and a
  // base64 triplet. The caller already included the release fade in length.
  const count = Math.ceil(length * ratio) + 1;
  const bytes = 6 * Math.ceil((44 + 2 * count) / 6);
  const end = (bytes / 3) * 4;
  if (end >= wave.length) return wave;
  if (!native) return wave.slice(0, end);
  // Native readers require a complete WAV. Rewrite only the first 45 bytes,
  // retaining the first PCM byte and copying the remaining base64 verbatim.
  info.setUint32(4, bytes - 8, true);
  info.setUint32(40, bytes - 44, true);
  return (
    encodeAudioBase64(new Uint8Array(info.buffer, info.byteOffset, 45)) +
    wave.slice(60, end)
  );
}

export class GuitarTake {
  private readonly attacks: Attack[] = [];
  private readonly strings = new Map<number, Attack>();
  constructor(private readonly began = clock.performance.now()) {}

  pluck(
    string: number,
    wave: string,
    now = clock.performance.now(),
    gain = stringGain
  ) {
    if (
      this.attacks.length >= maxAttacks ||
      now - this.began >= GUITAR_TAKE_LIMIT_MS
    )
      return;
    this.release(string, now);
    const attack = { wave, at: Math.max(0, now - this.began), gain };
    this.strings.set(string, attack);
    this.attacks.push(attack);
  }

  release(string: number, now = clock.performance.now()) {
    const current = this.strings.get(string);
    if (current) current.until = Math.max(current.at, now - this.began);
    this.strings.delete(string);
  }

  async render(
    now = clock.performance.now(),
    unpacked?: (wave: string) => string | undefined,
    mixTake?: (plan: Record<string, unknown>) => Promise<string | undefined>
  ): Promise<string | undefined> {
    if (!this.attacks.length) return;
    const duration = Math.min(
      GUITAR_TAKE_LIMIT_MS,
      Math.max(now - this.began, this.attacks.at(-1)!.at + 80)
    );
    // Let the record button and saving indicator update before the first
    // decode. The stop time above must stay fixed while this task waits.
    await backgroundTurn();
    const checkpoint = cooperativeWork(backgroundTurn);
    const resolve = (wave: string) =>
      isPackedAudio(wave) ? (unpacked?.(wave) ?? wave) : wave;
    const initial = resolve(this.attacks[0].wave);
    const first = initial.startsWith("fw:")
      ? undefined
      : isPackedAudio(initial)
        ? view(decodeAudioAsset(initial))
        : header(initial);
    const rate = first ? first.getUint32(24, true) : strokeRate(initial);
    const frames = Math.max(1, Math.ceil((duration * rate) / 1000));
    const totalBytes = 44 + frames * 2;
    const fadeFrames = Math.max(1, Math.round(rate * 0.016));
    const startFrame = (attack: Attack) =>
      Math.round((attack.at * rate) / 1000);
    const endFrame = (attack: Attack) =>
      Math.min(
        frames,
        attack.until === undefined
          ? frames
          : Math.round((attack.until * rate) / 1000) + fadeFrames
      );
    if (mixTake && this.attacks.every((a) => !a.wave.startsWith("z:"))) {
      const sources = new Map<string, { index: number; length: number }>();
      const events = this.attacks.map((attack) => {
        const start = startFrame(attack);
        const end = endFrame(attack);
        let source = sources.get(attack.wave);
        if (!source) {
          source = { index: sources.size, length: end - start };
          sources.set(attack.wave, source);
        } else source.length = Math.max(source.length, end - start);
        return [source.index, start, end, attack.gain];
      });
      const waves: string[] = [];
      let total = 0;
      for (const [wave, source] of sources) {
        const clip = isPackedAudio(wave)
          ? wave
          : audiblePrefix(wave, source.length, rate, true);
        total += clip.length;
        if (total > 16_000_000) break;
        waves.push(clip);
        const pause = checkpoint();
        if (pause) await pause;
      }
      // Keep unusually large bridge transfers on the bounded streaming path.
      if (waves.length === sources.size) {
        const result = await mixTake({ frames, rate, waves, events });
        if (result && result.length === 4 * Math.ceil(totalBytes / 3))
          return result;
      }
    }
    // Allocate output blocks only for the JS fallback. Full blocks end on
    // a PCM frame and a base64 triplet. Only the last gets padding.
    const bytes = new Uint8Array(Math.min(98_304, totalBytes));
    if (first) bytes.set(new Uint8Array(first.buffer, first.byteOffset, 44));
    else writePcmHeader(bytes, totalBytes - 44, rate, 1);
    // Match the encoded blocks, including the 22 sample slots occupied by
    // the WAV header. Empty stretches of a take need no Float32 storage.
    const blockFrames = bytes.length / 2;
    const blocks: (Float32Array | undefined)[] = new Array(
      Math.ceil(totalBytes / bytes.length)
    );
    // Decode each source up to its longest audible use, including release.
    const audio = new Map<
      string,
      { last: Attack; length: number; pcm?: DataView }
    >();
    for (const attack of this.attacks) {
      const length = endFrame(attack) - startFrame(attack);
      const entry = audio.get(attack.wave);
      if (entry) {
        entry.last = attack;
        entry.length = Math.max(entry.length, length);
      } else audio.set(attack.wave, { last: attack, length });
    }
    if (first && isPackedAudio(initial))
      audio.get(this.attacks[0].wave)!.pcm = first;
    let remaining = 32_768;
    for (const attack of this.attacks) {
      const entry = audio.get(attack.wave)!;
      let pcm = entry.pcm;
      if (!pcm) {
        const pause = checkpoint();
        if (pause) await pause;
        let wave = resolve(attack.wave);
        if (!isPackedAudio(wave))
          wave = audiblePrefix(wave, entry.length, rate, false);
        const limit = wave.startsWith("fw:")
          ? Math.ceil(entry.length * (strokeRate(wave) / rate)) + 1
          : undefined;
        pcm = entry.pcm = view(decodeAudioAsset(wave, limit));
      }
      if (entry.last === attack) audio.delete(attack.wave);
      const start = startFrame(attack);
      const end = endFrame(attack);
      const rateRatio = pcm.getUint32(24, true) / rate;
      const sourceFrames = (pcm.byteLength - 44) / 2;
      const length = Math.min(end - start, Math.ceil(sourceFrames / rateRatio));
      const direct =
        rateRatio === 1 ? Math.min(length, end - start - fadeFrames) : 0;
      for (let i = 0; i < length; ) {
        const block = Math.floor((start + i + 22) / blockFrames);
        const base = block * blockFrames - 22;
        const mix = (blocks[block] ??= new Float32Array(
          Math.min(blockFrames, frames - base)
        ));
        const offset = start - base;
        const stop = Math.min(length, i + remaining, mix.length - offset);
        remaining -= stop - i;
        // Same-rate PCM before the release tail needs neither interpolation nor a fade.
        const fullGainEnd = Math.min(stop, direct);
        for (; i < fullGainEnd; i++)
          mix[offset + i] +=
            (pcm.getInt16(44 + 2 * i, true) * attack.gain) / 32768;
        for (; i < stop; i++) {
          const fade = Math.min(1, (end - start - i - 1) / fadeFrames);
          const source = i * rateRatio;
          const frame = Math.floor(source);
          const a = pcm.getInt16(44 + 2 * frame, true);
          const b = pcm.getInt16(
            44 + 2 * Math.min(frame + 1, sourceFrames - 1),
            true
          );
          const value = a + (b - a) * (source - frame);
          mix[offset + i] += (value * attack.gain * fade) / 32768;
        }
        if (!remaining) {
          remaining = 32_768;
          const pause = checkpoint();
          if (pause) await pause;
        }
      }
    }
    // Scale the finished mix as a whole so overlapping strokes keep their
    // relative levels. Leave takes within the PCM range at their original gain.
    let peak = 1;
    for (const mix of blocks) {
      if (!mix) continue;
      for (let i = 0; i < mix.length; i++)
        peak = Math.max(peak, Math.abs(mix[i]));
      const pause = checkpoint();
      if (pause) await pause;
    }
    const pcmScale = 32767 / peak;
    const wav = new DataView(bytes.buffer);
    wav.setUint32(4, totalBytes - 8, true);
    wav.setUint32(40, frames * 2, true);
    const chunks: string[] = [];
    for (let block = 0; block < blocks.length; block++) {
      const mix = blocks[block];
      const length = Math.min(bytes.length, totalBytes - block * bytes.length);
      if (mix) {
        for (let i = block ? 0 : 22; i < mix.length; i++)
          wav.setInt16(i * 2, mix[i] * pcmScale, true);
        blocks[block] = undefined;
      } else if (block && length % 3 === 0) {
        chunks.push("A".repeat((length / 3) * 4));
        continue;
      } else {
        bytes.fill(0, block ? 0 : 44, length);
      }
      chunks.push(encodeAudioBase64(bytes.subarray(0, length)));
      if (block + 1 < blocks.length) {
        const pause = checkpoint();
        if (pause) await pause;
      }
    }
    return chunks.join("");
  }
}

const pendingTakes = new Set<string>();
const takeWrites = new Map<number, { pending: number; revision: number }>();

// Native lists omit .partial files. A deletion needs a stable snapshot from
// before the list request until its queued SQLite transaction starts.
export function stableTakeRevision(songId: number) {
  const state = takeWrites.get(songId);
  return state?.pending ? undefined : (state?.revision ?? 0);
}

export async function saveGuitarTake(songId: number, wave: string) {
  const state = takeWrites.get(songId) ?? { pending: 0, revision: 0 };
  takeWrites.set(songId, state);
  state.pending++;
  state.revision++;
  try {
    await writeGuitarTake(songId, wave);
  } finally {
    state.pending--;
  }
}

async function writeGuitarTake(songId: number, wave: string) {
  const folder = `${Dirs.DocumentDir}/performances`;
  if (!(await FileSystem.exists(folder))) {
    try {
      await FileSystem.mkdir(folder);
    } catch (error) {
      if (!(await FileSystem.exists(folder))) throw error;
    }
  }
  for (let timestamp = Date.now(); ; timestamp++) {
    const path = `${folder}/song-${songId}-${timestamp}.wav`;
    // Reserve before the first async check so two saves cannot share a file.
    if (pendingTakes.has(path)) continue;
    pendingTakes.add(path);
    try {
      const partial = `${path}.partial`;
      if ((await FileSystem.exists(path)) || (await FileSystem.exists(partial)))
        continue;
      try {
        await FileSystem.writeFile(partial, wave, "base64");
        await FileSystem.mv(partial, path);
        return;
      } finally {
        if (await FileSystem.exists(partial)) await FileSystem.unlink(partial);
      }
    } finally {
      pendingTakes.delete(path);
    }
  }
}
