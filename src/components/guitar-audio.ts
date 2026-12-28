import { writePcmHeader } from "./pcm-wave";
import {
  encodeAudioBase64,
  decodeAudioAsset,
  isPackedAudio
} from "./audio-asset-codec";
import {
  backgroundTurn,
  finishParserAsync,
  inputTurn
} from "./cooperative-work";
import {
  prioritizeGuitarTouch,
  waitForGuitarTouch
} from "./guitar-preparation";
import { performanceAudio } from "./performance-audio";
import {
  TAB_TECHNIQUES,
  TAB_TICKS_PER_BEAT,
  TAB_TUNING,
  tabNoteDuration,
  TabNote
} from "./tablature";

type GuitarExpression = Pick<
  TabNote,
  | "velocity"
  | "techniques"
  | "bend"
  | "bendRelease"
  | "accent"
  | "fade"
  | "pick"
> & {
  seconds: number;
  sourceInterval: number;
  harmonicInterval: number;
  repeatSeconds: number;
};
// Ordinary plucks render at least three seconds. The transport releases
// each voice independently, even when the underlying PCM is shared.
const sampleSeconds = (expression: GuitarExpression) =>
  expression.techniques?.length ||
  expression.fade ||
  expression.accent === "staccato"
    ? expression.seconds
    : Math.max(3, expression.seconds);
const techniqueNames = Object.keys(TAB_TECHNIQUES);
const guitarKey = (
  notes: number | number[],
  reference: number,
  stringIndex?: number,
  expression?: GuitarExpression,
  volume = 100
) =>
  `${reference}:${typeof notes === "number" ? notes : notes.join(",")}${stringIndex === undefined ? "" : `:string${stringIndex}`}${expression ? `:${JSON.stringify([expression.velocity, expression.techniques?.map((key) => techniqueNames.indexOf(key)), expression.bend, expression.bendRelease, expression.accent, expression.fade, expression.pick, sampleSeconds(expression), expression.sourceInterval, expression.harmonicInterval, expression.repeatSeconds])}` : ""}${volume === 100 ? "" : `:v${volume}`}`;
export function tabNoteExpression(
  note: TabNote,
  tempo: number
): GuitarExpression | undefined {
  // Detected arpeggios already place each pluck on its own score tick.
  // Only a chord entered as a roll needs a synthetic per-string delay.
  const pick =
    note.pick === "arpeggio" &&
    note.attackKind === "arpeggio" &&
    note.attackSeconds !== undefined
      ? undefined
      : note.pick;
  // Let-ring changes the string's release in the transport. It does not
  // change the pluck waveform. Reuse the normal three-second sample unless
  // the written note actually needs a longer render or another effect.
  const seconds =
    ((tabNoteDuration(note) / TAB_TICKS_PER_BEAT) *
      60 *
      (note.fermata ? 2 : 1)) /
    tempo;
  const techniques =
    seconds <= 3
      ? note.techniques?.filter((technique) => technique !== "letRing")
      : note.techniques?.slice();
  if (
    !(
      techniques?.length ||
      note.velocity !== undefined ||
      note.accent ||
      note.fade ||
      pick
    )
  )
    return undefined;
  return {
    velocity: note.velocity,
    techniques: techniques?.sort() ?? [],
    bend: note.bend,
    bendRelease: note.bendRelease,
    accent: note.accent,
    fade: note.fade,
    pick,
    seconds: Math.min(6, Math.max(0.025, seconds)),
    sourceInterval: (note.sourceFret ?? Math.max(0, note.fret - 2)) - note.fret,
    harmonicInterval:
      ({ 5: 19, 7: 12, 12: 0 } as Record<number, number>)[note.fret] ?? 12,
    repeatSeconds: 60 / tempo / 8
  };
}
export const guitarNoteKey = (
  note: TabNote,
  tempo: number,
  tuning: readonly number[] = TAB_TUNING,
  volume = 100,
  physicalString = note.string
) =>
  guitarKey(
    tuning[note.string] + note.fret,
    440,
    physicalString,
    tabNoteExpression(note, tempo),
    volume
  );

const clock = globalThis as typeof globalThis & {
  performance: { now: () => number };
};
const loadStrings: (() => string[])[] = [
  () => require("../../assets/guitar-samples/0.json"),
  () => require("../../assets/guitar-samples/1.json"),
  () => require("../../assets/guitar-samples/2.json"),
  () => require("../../assets/guitar-samples/3.json"),
  () => require("../../assets/guitar-samples/4.json"),
  () => require("../../assets/guitar-samples/5.json")
];
const decoded = new Map<
  number,
  {
    data: Int16Array;
    aligned: Int16Array;
    frames: number;
    ends: number[];
    uploaded: number;
  }
>();
function trimGuitarLeadIn(data: Int16Array) {
  const window = 44; // 2 ms of the 22.05 kHz source PCM.
  const limit = Math.min(data.length, Math.round(0.085 * 22050));
  const energy = new Float32Array(limit);
  let power = 0;
  let peak = 0;
  for (let i = 0; i < limit; i++) {
    power += data[i] ** 2;
    if (i >= window) power -= data[i - window] ** 2;
    energy[i] = power;
    peak = Math.max(peak, power);
  }
  if (!peak) return data;
  const onset = energy.findIndex((value) => value >= peak * 0.01);
  return data.subarray(Math.max(0, onset - window * 2));
}

const littleEndian = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;

function* readString(index: number, frames: number, required: number) {
  let sample = decoded.get(index);
  if (!sample) {
    const data = new Int16Array(frames);
    sample = { data, aligned: data, frames: 0, ends: [], uploaded: 0 };
    decoded.set(index, sample);
  }
  const target = Math.min(frames, required);
  if (sample.frames < target) {
    const blocks = loadStrings[index]();
    while (sample.frames < target) {
      yield;
      // Another voice on this string may have extended the prefix while the
      // renderer yielded. Publish only whole, completely decoded blocks.
      if (sample.frames >= target) break;
      const bytes = decodeAudioAsset(blocks[sample.ends.length]);
      const count = bytes.byteLength / 2;
      // Keep the original signed PCM. A byte copy also accepts packets
      // whose header leaves the first sample at an odd offset.
      if (littleEndian) {
        new Uint8Array(sample.data.buffer, sample.frames * 2, bytes.length).set(
          bytes
        );
      } else {
        const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
        for (let i = 0; i < count; i++)
          sample.data[sample.frames + i] = view.getInt16(i * 2, true);
      }
      if (!sample.ends.length) sample.aligned = trimGuitarLeadIn(sample.data);
      sample.frames += count;
      sample.ends.push(sample.frames);
    }
  }
  return sample;
}

const previews = new Map<string, string>();
const brushPreviews = new Map<string, string>();
type BrushDirection = "down" | "up";
type Brush = { direction: BrushDirection; strings: readonly number[] };

const pickAttacks = new Map<BrushDirection, Float32Array>();

// Keep the current and upcoming strings, the latest preview and any audio
// still being prepared. Leave native voices and recording references intact.
export function trimGuitarPreviews(wanted: ReadonlySet<string>) {
  const keys = Array.from(previews.keys());
  keys.pop();
  for (const key of keys)
    if (!wanted.has(key) && !warming.has(key)) previews.delete(key);
}

// Only discard reproducible data. Recordings and pending voices keep
// their own references to the audio they already use.
export function releaseGuitarPreviews() {
  previews.clear();
  brushPreviews.clear();
  decoded.clear();
  pickAttacks.clear();
}

function pickAttack(direction: BrushDirection) {
  const cached = pickAttacks.get(direction);
  if (cached) return cached;
  // Use only the short, high-frequency pick noise from the owner's E stroke.
  // The notes and decay of the new chord come from its own strings.
  const recording: typeof import("../../assets/guitar-live-strokes/E.json") = require("../../assets/guitar-live-strokes/E.json");
  const attack = new Float32Array(Math.round(22050 * 0.078));
  const bytes = decodeAudioAsset(recording[direction], attack.length);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let peak = 0;
  for (let i = 2; i < attack.length; i++) {
    const at = 44 + i * 2;
    const value =
      (view.getInt16(at, true) -
        2 * view.getInt16(at - 2, true) +
        view.getInt16(at - 4, true)) /
      32768;
    attack[i] = value * Math.min(1, (attack.length - i) / 360);
    peak = Math.max(peak, Math.abs(attack[i]));
  }
  if (peak) for (let i = 0; i < attack.length; i++) attack[i] *= 0.16 / peak;
  pickAttacks.set(direction, attack);
  return attack;
}

export function liveBrushKey(
  voicing: readonly (number | null)[],
  direction: BrushDirection
) {
  return `live-mixed-brush:${voicing.join(",")}:${direction}`;
}

export async function prepareLiveBrush(
  voicing: readonly (number | null)[],
  direction: BrushDirection,
  signal?: AbortSignal
) {
  const strings = voicing.flatMap((midi, index) =>
    midi === null ? [] : [index]
  );
  if (direction === "up") strings.reverse();
  let native: NativeBrush | undefined =
    performanceAudio.mixBrush && littleEndian ? {} : undefined;
  const render = () =>
    finishParserAsync(
      renderGuitar(
        strings.map((index) => voicing[index]!),
        440,
        undefined,
        undefined,
        {
          direction,
          strings
        },
        100,
        native
      ),
      signal,
      false,
      backgroundTurn
    );
  const wave = await render();
  if (wave) return wave;
  const mixed = await native?.mix?.(() => !signal?.aborted);
  if (mixed) return mixed;
  native = undefined;
  return render();
}

export const preparedGuitarWave = (key: string) =>
  previews.get(key) ?? brushPreviews.get(key);
const warming = new Map<
  string,
  {
    signals: Set<AbortSignal>;
    promote: () => void;
    requestWave: () => void;
    promise: Promise<string | undefined>;
  }
>();
// Keep the single-string hot loop outside the expressive voice generator. The
// original signed PCM and its gain (at most 0.7) already fit the output range.
function writeStringFrames(
  pcm: Int16Array,
  data: Int16Array,
  start: number,
  end: number,
  step: number,
  length: number,
  attack: number,
  release: number,
  gain: number
) {
  for (let i = start; i < end; i++) {
    const position = i * step;
    const index = Math.floor(position);
    const fraction = position - index;
    const sample = data[index] * (1 - fraction) + data[index + 1] * fraction;
    const fadeIn =
      i < attack ? 0.5 - 0.5 * Math.cos((Math.PI * i) / attack) : 1;
    const remaining = length - i;
    const fadeOut =
      remaining < release
        ? 0.5 - 0.5 * Math.cos((Math.PI * remaining) / release)
        : 1;
    pcm[i] = Math.fround(sample * fadeIn * fadeOut * gain) * 32767;
  }
}

// Keep the float mixer separate from the direct PCM writer. Ordinary chords
// and live brushes use linear playback with no per-frame expression changes.
function mixStringFrames(
  mix: Float32Array,
  offset: number,
  data: Int16Array,
  start: number,
  end: number,
  step: number,
  length: number,
  attack: number,
  release: number,
  gain: number
) {
  for (let i = start; i < end; i++) {
    const position = i * step;
    const index = Math.floor(position);
    const fraction = position - index;
    const sample = data[index] * (1 - fraction) + data[index + 1] * fraction;
    const fadeIn =
      i < attack ? 0.5 - 0.5 * Math.cos((Math.PI * i) / attack) : 1;
    const remaining = length - i;
    const fadeOut =
      remaining < release
        ? 0.5 - 0.5 * Math.cos((Math.PI * remaining) / release)
        : 1;
    mix[offset + i] += sample * fadeIn * fadeOut * gain;
  }
}

type NativeBrush = {
  mix?: (active: () => boolean) => Promise<string | undefined>;
};
// A Metro reload can replace the recordings without restarting the native module.
const brushSession = Date.now();

function* renderGuitar(
  notes: number[],
  reference: number,
  stringIndex?: number,
  expression?: GuitarExpression,
  liveBrush?: Brush,
  volume = 100,
  native?: NativeBrush
): Generator<void, string> {
  const key = liveBrush
    ? liveBrushKey(
        Array.from(
          { length: 6 },
          (_, index) => notes[liveBrush.strings.indexOf(index)] ?? null
        ),
        liveBrush.direction
      )
    : guitarKey(notes, reference, stringIndex, expression, volume);
  const cache = liveBrush ? brushPreviews : previews;
  const cached = cache.get(key);
  if (cached) {
    cache.delete(key);
    cache.set(key, cached);
    return cached;
  }
  const references: typeof import("../../assets/guitar-samples/references.json") = require("../../assets/guitar-samples/references.json");
  const rate = performanceAudio.sampleRate ?? 22050;
  const frames = Math.ceil(
    rate *
      (liveBrush
        ? 2.6
        : Math.max(notes.length > 1 ? 5 : 3, expression?.seconds ?? 0))
  );
  // Convert the finished mix forward in place. Each Int16 write ends
  // before the next unread Float32, including across cooperative yields.
  const needsMix = Boolean(liveBrush || expression || notes.length !== 1);
  const storage = new Uint8Array(
    44 + (native ? 0 : frames * (needsMix ? 4 : 2))
  );
  const bytes = storage.subarray(0, 44 + frames * 2);
  const pcm = new Int16Array(storage.buffer, 44, native ? 0 : frames);
  const mix =
    needsMix && !native
      ? new Float32Array(storage.buffer, 44, frames)
      : undefined;
  const techniques = new Set(expression?.techniques);
  const tremolo = techniques.has("tremolo");
  const rasgueado = techniques.has("rasgueado");
  const bend = techniques.has("bend");
  const slide = techniques.has("slide");
  const legato = techniques.has("hammerOn") || techniques.has("pullOff");
  const vibrato = techniques.has("vibrato");
  const whammy = techniques.has("whammy");
  const harmonic = techniques.has("harmonic");
  const trill = techniques.has("trill");
  const grace = techniques.has("grace");
  const mordent = techniques.has("mordent");
  const turn = techniques.has("turn");
  const percussive = techniques.has("slap") || techniques.has("pop");
  const golpe = techniques.has("golpe");
  const pickScrape = techniques.has("pickScrape");
  const dampedAccent =
    expression?.accent === "ghost" || expression?.accent === "dead";
  const muted = techniques.has("palmMute") || dampedAccent;
  const repeatPeriod = Math.max(
    1,
    Math.round(rate * (tremolo ? (expression?.repeatSeconds ?? 0.1) : 0.045))
  );
  const accentGain = expression?.accent
    ? { accent: 1.15, strong: 1.35, staccato: 1, ghost: 0.45, dead: 0.6 }[
        expression.accent
      ]
    : 1;
  const fadeGain = expression?.fade
    ? {
        in: (progress: number) => Math.min(1, progress * 3),
        out: (progress: number) => 1 - progress,
        crescendo: (progress: number) => 0.3 + progress * 0.7,
        diminuendo: (progress: number) => 1 - progress * 0.7
      }[expression.fade]
    : undefined;
  const voices: number[][] = [];
  for (const [string, midi] of notes.entries()) {
    const frequency = reference * 2 ** ((midi - 69) / 12);
    const index =
      liveBrush?.strings[string] ??
      (stringIndex !== undefined && references[stringIndex]
        ? stringIndex
        : references.reduce(
            (best, item, candidate) =>
              Math.abs(Math.log2(item.frequency / frequency)) <
              Math.abs(Math.log2(references[best].frequency / frequency))
                ? candidate
                : best,
            0
          ));
    const source = references[index];
    const step = (frequency / source.frequency) * (22050 / rate);
    // A plain voice is linear in source time. Expressions may alter phase at
    // every frame, so they retain the entire original take.
    const required = expression
      ? source.frames
      : Math.ceil(frames * step) +
        2 +
        (reference === 440 ? Math.round(0.085 * 22050) : 0);
    const sample = yield* readString(index, source.frames, required);
    const data = reference === 440 ? sample.aligned : sample.data;
    const brush =
      expression?.pick &&
      (
        {
          downBrush: stringIndex ?? 0,
          upBrush: 5 - (stringIndex ?? 0),
          arpeggio: (stringIndex ?? 0) * 2
        } as Record<string, number>
      )[expression.pick];
    const offset = Math.round(
      rate *
        (liveBrush
          ? string * (liveBrush.direction === "down" ? 0.0085 : 0.0068) +
            (string % 2 ? 0.0012 : 0)
          : string * 0.016 + (brush || 0) * 0.012)
    );
    const length = Math.min(
      frames - offset,
      Math.floor((data.length - 1) / step)
    );
    const attack =
      rate *
      (liveBrush
        ? 0.0015
        : legato || techniques.has("tapping")
          ? 0.025
          : 0.012);
    const release = rate * 0.16;
    const gain =
      (volume / 100) *
      ((liveBrush ? 1.12 - string * 0.045 : 0.7) / Math.sqrt(notes.length)) *
      // References play at unity; match the native string voices' headroom.
      (stringIndex === undefined && notes.length === 1 ? 0.22 : 1) *
      Math.sqrt((expression?.velocity ?? 64) / 64);
    if (native) {
      voices.push([
        index,
        data.byteOffset / 2,
        offset,
        step,
        length,
        gain / 32768
      ]);
      continue;
    }
    if (!mix) {
      for (let block = 0; block < length; block += 4096) {
        yield;
        writeStringFrames(
          pcm,
          data,
          block,
          Math.min(length, block + 4096),
          step,
          length,
          attack,
          release,
          gain / 32768
        );
      }
      continue;
    }
    if (!expression) {
      for (let block = 0; block < length; block += 4096) {
        yield;
        mixStringFrames(
          mix,
          offset,
          data,
          block,
          Math.min(length, block + 4096),
          step,
          length,
          attack,
          release,
          gain / 32768
        );
      }
      continue;
    }
    let phase = 0;
    let filtered = 0;
    for (let i = 0; i < length; i++) {
      if (i % 4096 === 0) yield;
      const time = i / rate;
      const progress = Math.min(1, time / expression.seconds);
      let semitones = 0;
      const repeated = tremolo || (rasgueado && time < 0.18);
      const attackFrame = repeated ? i % repeatPeriod : 0;
      if (repeated && attackFrame === 0) phase = 0;
      if (techniques.size) {
        if (bend) {
          const curve =
            expression?.bendRelease && progress > 0.65
              ? (1 - progress) / 0.35
              : Math.min(1, progress / 0.5);
          semitones += (expression?.bend ?? 1) * 2 * Math.max(0, curve);
        }
        if (slide)
          semitones +=
            (expression?.sourceInterval ?? -2) * Math.max(0, 1 - progress * 4);
        if (legato)
          semitones +=
            (expression?.sourceInterval ?? -2) * Math.exp(-time * 100);
        if (vibrato)
          semitones +=
            Math.sin(time * Math.PI * 11) * 0.2 * Math.min(1, progress * 4);
        if (whammy) semitones -= Math.sin(progress * Math.PI) * 3;
        if (harmonic) semitones += expression?.harmonicInterval ?? 12;
        if (trill) semitones += Math.floor(time * 14) % 2 ? 2 : 0;
        if (grace && time < 0.045)
          semitones += expression?.sourceInterval ?? -2;
        if (mordent && time >= 0.04 && time < 0.09) semitones -= 1;
        if (turn && time < 0.16)
          semitones += [1, 0, -1, 0][Math.min(3, Math.floor(time / 0.04))];
      }
      const index = Math.floor(phase),
        fraction = phase - index;
      if (index + 1 >= data.length) break;
      phase += step * (semitones ? 2 ** (semitones / 12) : 1);
      // Expressions mix normalized values with synthesized effects.
      let value =
        (data[index] * (1 - fraction) + data[index + 1] * fraction) / 32768;
      if (muted || harmonic)
        filtered += (value - filtered) * (muted ? 0.16 : 0.65);
      if (muted) value = filtered * Math.exp(-time * (dampedAccent ? 32 : 12));
      if (harmonic) value = (value - filtered) * 1.4;
      if (repeated)
        value *= Math.min(
          1,
          attackFrame / (rate * 0.003),
          tremolo || time < 0.135
            ? (repeatPeriod - attackFrame) / (rate * 0.006)
            : 1
        );
      if (expression.accent === "dead")
        value =
          (value * 0.05 + ((Math.sin(i * 12.9898) * 43758.5453) % 1) * 0.12) *
          Math.exp(-time * 35);
      if (percussive) value *= 1 + 0.8 * Math.exp(-time * 35);
      if (golpe)
        value += Math.sin(time * Math.PI * 170) * Math.exp(-time * 45) * 0.25;
      if (pickScrape)
        value +=
          ((Math.sin(i * 12.9898) * 43758.5453) % 1) *
          Math.exp(-time * 15) *
          0.12;
      value *= accentGain;
      if (expression.accent === "staccato")
        value *= Math.max(0, 1 - progress * 2);
      if (fadeGain) value *= fadeGain(progress);
      if (expression.pick === "up") value *= 0.88;
      const fadeIn =
        i < attack ? 0.5 - 0.5 * Math.cos((Math.PI * i) / attack) : 1;
      const fadeOut =
        length - i < release
          ? 0.5 - 0.5 * Math.cos((Math.PI * (length - i)) / release)
          : 1;
      mix[i + offset] += value * fadeIn * fadeOut * gain;
    }
  }
  if (native) {
    const sources = [];
    const updates: { sample: { uploaded: number }; count: number }[] = [];
    for (const index of new Set(voices.map((v) => v[0]))) {
      const sample = decoded.get(index);
      if (!sample) return "";
      const blocks = loadStrings[index]();
      const from = sample.uploaded;
      const count = sample.ends.length;
      const parts = [];
      for (let i = from; i < count; ++i) {
        if (!isPackedAudio(blocks[i])) parts.push(blocks[i]);
        else {
          yield;
          const start = sample.ends[i - 1] ?? 0;
          parts.push(
            encodeAudioBase64(
              new Uint8Array(
                sample.data.buffer,
                start * 2,
                (sample.ends[i] - start) * 2
              )
            )
          );
        }
      }
      sources.push({ index, start: sample.ends[from - 1] ?? 0, parts });
      updates.push({ sample, count });
    }
    const texture = liveBrush && pickAttack(liveBrush.direction);
    const plan = {
      session: brushSession,
      rate,
      frames,
      voices,
      sources,
      texture: texture ? encodeAudioBase64(new Uint8Array(texture.buffer)) : "",
      up: liveBrush?.direction === "up"
    };
    native.mix = async (active) => {
      if (!active()) return;
      const wave = await performanceAudio.mixBrush?.(plan);
      const valid =
        wave && wave.length === 4 * Math.ceil((44 + 2 * frames) / 3);
      for (const { sample, count } of updates)
        sample.uploaded = valid ? Math.max(sample.uploaded, count) : 0;
      if (wave && valid && active())
        return cacheGuitarWave(cache, key, wave, liveBrush);
    };
    return "";
  }
  writePcmHeader(bytes, frames * 2, rate, 1);
  let scale = 1;
  if (liveBrush && mix) {
    const texture = pickAttack(liveBrush.direction);
    let peak = 0;
    for (let i = 0; i < frames; i++) {
      if (i % 8192 === 0) yield;
      const pickFrame = Math.floor((i * 22050) / rate);
      const age = i / rate;
      // Let the first brush lead the body of the chord, like the recorded hit.
      const body = 0.6 + 0.4 * Math.exp(-Math.max(0, age - 0.07) / 0.12);
      mix[i] = mix[i] * body + (texture[pickFrame] ?? 0);
      peak = Math.max(peak, Math.abs(mix[i]));
    }
    const directionGain = liveBrush.direction === "up" ? 0.8 : 1;
    scale = peak > 0 ? Math.min(1.6, 0.88 / peak) * directionGain : 1;
  }
  if (mix)
    for (let i = 0; i < frames; i++) {
      if (i % 8192 === 0) yield;
      pcm[i] = Math.max(-1, Math.min(1, mix[i] * scale)) * 32767;
    }
  if (!littleEndian) {
    const view = new DataView(bytes.buffer);
    for (let i = 0; i < frames; i++) {
      if (i % 8192 === 0) yield;
      view.setInt16(44 + i * 2, pcm[i], true);
    }
  }
  const chunks: string[] = [];
  // A non-final chunk must contain complete base64 triplets.
  for (let offset = 0; offset < bytes.length; offset += 12288) {
    yield;
    chunks.push(encodeAudioBase64(bytes.subarray(offset, offset + 12288)));
  }
  return cacheGuitarWave(cache, key, chunks.join(""), liveBrush);
}

function cacheGuitarWave(
  cache: Map<string, string>,
  key: string,
  wave: string,
  liveBrush?: Brush
) {
  cache.delete(key);
  // Bound encoded audio independently of the native player pool. A normal
  // 22 kHz voice is ~176 KB. Retain recurring phrases across native eviction.
  const limit = liveBrush ? 12 : 96;
  let bytesUsed = wave.length;
  if (!liveBrush) for (const item of cache.values()) bytesUsed += item.length;
  while (
    cache.size &&
    (cache.size >= limit || (!liveBrush && bytesUsed > 16 * 1024 * 1024))
  ) {
    const oldest = cache.keys().next().value!;
    bytesUsed -= cache.get(oldest)!.length;
    cache.delete(oldest);
  }
  cache.set(key, wave);
  return wave;
}
export function prepareGuitar(
  notes: number[],
  reference = 440,
  stringIndex?: number,
  expression?: GuitarExpression
) {
  const render = renderGuitar(notes, reference, stringIndex, expression);
  let step = render.next();
  while (!step.done) step = render.next();
  performanceAudio.prepareGuitar(
    guitarKey(notes, reference, stringIndex, expression),
    step.value
  );
  return step.value;
}
async function prepareNativeGuitar(
  key: string,
  wave: string,
  missing = false,
  signal?: AbortSignal
) {
  if (!performanceAudio.preparedFingeringSupported) {
    performanceAudio.prepareGuitar(key, wave);
    return;
  }
  // Probe native residency without retransmitting the WAV on every tap. The
  // promise also guarantees that worker-side decoding finishes before attack.
  if (!missing && (await performanceAudio.prepareFingering(key, ""))) return;
  if (signal?.aborted) return;
  if (!(await performanceAudio.prepareFingering(key, wave)))
    throw new Error("Guitar preparation failed");
}
async function warmGuitarWave(
  notes: number[],
  reference: number,
  signal: AbortSignal,
  stringIndex?: number,
  expression?: GuitarExpression,
  immediate = false,
  nativeOnly = false,
  volume = 100
) {
  if (signal.aborted) return;
  const key = guitarKey(notes, reference, stringIndex, expression, volume);
  let task = warming.get(key);
  const cached = stringIndex === undefined && previews.get(key);
  if (cached && !task) return cached;
  if (!task) {
    const signals = new Set([signal]);
    let highPriority = immediate;
    // A touch may join a partially rendered voice. Release its queued
    // background wait without discarding the decoder or other consumers.
    const promotion = immediate ? undefined : new AbortController();
    const nextTurn = () =>
      highPriority ? inputTurn() : backgroundTurn(promotion?.signal);
    let needsWave = !nativeOnly;
    const promise = (async () => {
      // Only uncached samples need to yield before decoding.
      let probe =
        nativeOnly &&
        performanceAudio.preparedFingeringSupported &&
        !previews.has(key);
      let missing = false;
      if (!previews.has(key) && !(probe && immediate)) await nextTurn();
      const native: NativeBrush | undefined =
        performanceAudio.mixBrush &&
        littleEndian &&
        !expression &&
        notes.length > 1 &&
        notes.length <= 6
          ? {}
          : undefined;
      const makeRender = (request?: NativeBrush) =>
        renderGuitar(
          notes,
          reference,
          stringIndex,
          expression,
          undefined,
          volume,
          request
        );
      let render = makeRender(native);
      const active = () => [...signals].some((consumer) => !consumer.aborted);
      try {
        while (active()) {
          const userInput = !highPriority && waitForGuitarTouch();
          if (userInput) {
            await userInput;
            continue;
          }
          if (probe) {
            probe = false;
            // The native and JS caches have independent lifetimes. Free play
            // can use a resident voice even after its exported WAV was evicted.
            missing = !(await performanceAudio.prepareFingering(key, ""));
            if (!missing && !needsWave) return;
            continue;
          }
          const deadline = clock.performance.now() + (highPriority ? 8 : 4);
          do {
            const step = render.next();
            if (step.done) {
              const wave = step.value || (await native?.mix?.(active));
              if (!active()) return;
              if (!wave) {
                render = makeRender();
                continue;
              }
              await prepareNativeGuitar(key, wave, missing);
              return wave;
            }
          } while (active() && clock.performance.now() < deadline);
          await nextTurn();
        }
      } finally {
        render.return("");
        warming.delete(key);
      }
    })();
    task = {
      signals,
      promise,
      requestWave: () => {
        needsWave = true;
      },
      promote: () => {
        highPriority = true;
        promotion?.abort();
      }
    };
    warming.set(key, task);
  }
  task.signals.add(signal);
  if (!nativeOnly) task.requestWave();
  if (immediate) task.promote();
  try {
    const wave = await task.promise;
    return signal.aborted ? undefined : wave;
  } finally {
    task.signals.delete(signal);
  }
}
export async function warmGuitar(
  notes: number[],
  reference: number,
  signal: AbortSignal,
  stringIndex?: number,
  expression?: GuitarExpression,
  immediate = false,
  nativeOnly = false,
  volume = 100
): Promise<void> {
  const release = immediate ? prioritizeGuitarTouch(signal) : undefined;
  try {
    await warmGuitarWave(
      notes,
      reference,
      signal,
      stringIndex,
      expression,
      immediate,
      nativeOnly,
      volume
    );
  } finally {
    release?.();
  }
}
export async function playGuitar(
  notes: number[],
  reference = 440,
  signal = new AbortController().signal,
  attack?: {
    string: number;
    gain: number;
    haptics: number;
    onAttack?: () => void;
  }
) {
  if (!notes.length || signal.aborted) return;
  const key = `${reference}:${notes.join(",")}`;
  try {
    let wave = previews.get(key);
    if (!wave)
      wave = await warmGuitarWave(
        notes,
        reference,
        signal,
        undefined,
        undefined,
        true
      );
    else if (performanceAudio.preparedFingeringSupported)
      await prepareNativeGuitar(key, wave, false, signal);
    else performanceAudio.prepareGuitar(key, wave);
    if (!signal.aborted && wave) {
      if (attack) {
        performanceAudio.dynamicGuitarString(
          key,
          attack.string,
          attack.gain,
          attack.haptics
        );
        attack.onAttack?.();
      } else performanceAudio.guitar(wave, key);
    }
  } catch {
    // Preview callers are fire-and-forget; a disposed native player must not
    // leave an unhandled rejection after navigation.
  }
}
