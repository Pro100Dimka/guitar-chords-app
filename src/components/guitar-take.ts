import { fromByteArray, toByteArray } from "base64-js";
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
    if (this.attacks.length >= maxAttacks) return;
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

  async render(now = clock.performance.now()): Promise<string | undefined> {
    if (!this.attacks.length) return;
    const duration = Math.min(
      GUITAR_TAKE_LIMIT_MS,
      Math.max(now - this.began, this.attacks.at(-1)!.at + 80)
    );
    const audio = new Map<string, DataView>();
    const sample = (wave: string) => {
      let pcm = audio.get(wave);
      if (!pcm) {
        const bytes = toByteArray(wave);
        pcm = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        audio.set(wave, pcm);
      }
      return pcm;
    };
    const first = sample(this.attacks[0].wave);
    const rate = first.getUint32(24, true);
    const frames = Math.max(1, Math.ceil((duration * rate) / 1000));
    const mix = new Float32Array(frames);
    const fadeFrames = Math.max(1, Math.round(rate * 0.016));
    let work = 0;
    for (const attack of this.attacks) {
      const pcm = sample(attack.wave);
      const start = Math.round((attack.at * rate) / 1000);
      const end = Math.min(
        frames,
        attack.until === undefined
          ? frames
          : Math.round((attack.until * rate) / 1000) + fadeFrames
      );
      const rateRatio = pcm.getUint32(24, true) / rate;
      const sourceFrames = (pcm.byteLength - 44) / 2;
      const length = Math.min(end - start, Math.ceil(sourceFrames / rateRatio));
      for (let i = 0; i < length; i++) {
        const fade = Math.min(1, (end - start - i - 1) / fadeFrames);
        const source = i * rateRatio;
        const frame = Math.floor(source);
        const a = pcm.getInt16(44 + 2 * frame, true);
        const b = pcm.getInt16(
          44 + 2 * Math.min(frame + 1, sourceFrames - 1),
          true
        );
        const value = a + (b - a) * (source - frame);
        mix[start + i] += (value * attack.gain * fade) / 32768;
        if (++work >= 65_536) {
          work = 0;
          await new Promise<void>((resolve) => setTimeout(resolve, 0));
        }
      }
    }
    const bytes = new Uint8Array(44 + frames * 2);
    bytes.set(new Uint8Array(first.buffer, first.byteOffset, 44));
    const wav = new DataView(bytes.buffer);
    wav.setUint32(4, bytes.length - 8, true);
    wav.setUint32(40, frames * 2, true);
    for (let i = 0; i < frames; i++)
      wav.setInt16(44 + i * 2, Math.max(-1, Math.min(1, mix[i])) * 32767, true);
    return fromByteArray(bytes);
  }
}

export async function saveGuitarTake(songId: number, wave: string) {
  const folder = `${Dirs.DocumentDir}/performances`;
  if (!(await FileSystem.exists(folder))) {
    try {
      await FileSystem.mkdir(folder);
    } catch (error) {
      if (!(await FileSystem.exists(folder))) throw error;
    }
  }
  let timestamp = Date.now();
  let path = `${folder}/song-${songId}-${timestamp}.wav`;
  while (await FileSystem.exists(path))
    path = `${folder}/song-${songId}-${++timestamp}.wav`;
  const partial = `${path}.partial`;
  try {
    await FileSystem.writeFile(partial, wave, "base64");
    await FileSystem.mv(partial, path);
  } finally {
    if (await FileSystem.exists(partial)) await FileSystem.unlink(partial);
  }
}
