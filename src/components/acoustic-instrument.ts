import { acousticBank, recordedVoicings, voicingKey } from "./acoustic-player";
import { backgroundTurn } from "./cooperative-work";

type Note = { frequency: number; string: number };
type Usage = { down: number; up: number; strings: boolean };
const recordingKeys = new Set(recordedVoicings.map(({ key }) => key));
// Each bundled fingering cycles through three recordings per direction.
export const strokeVariants = 3;
export interface AcousticInstrument {
  chords: string[];
  frequencies: Note[][];
  previewKeys: string[];
  preview: boolean;
  /** Playback resets rotation on each start. Editors can repeat indefinitely. */
  usage?: Record<string, Usage>;
}

export function songSampleUsage(
  frequencies: Note[][],
  patternAt: (index: number) => string,
  slots?: readonly { chordIndex: number; hit: string }[]
) {
  const usage: Record<string, Usage> = {};
  const byNotes = new Map<Note[], Usage>();
  const groups = frequencies.map((notes) => {
    let group = byNotes.get(notes);
    if (!group) {
      // Match the engine cursor even when two names share a fingering.
      group = usage[voicingKey(notes)] ??= { down: 0, up: 0, strings: false };
      byNotes.set(notes, group);
    }
    return group;
  });
  const add = (group: Usage, hit: string) => {
    if (hit === "-") return;
    if (hit === "U") group.up++;
    else if (/[AB1-6]/.test(hit)) group.strings = true;
    else group.down++; // Muted strokes also advance the downstroke cursor.
  };
  if (slots) {
    for (const event of slots) add(groups[event.chordIndex], event.hit);
  } else {
    const patterns = new Map<string, Usage>();
    groups.forEach((group, index) => {
      const pattern = patternAt(index);
      let counts = patterns.get(pattern);
      if (!counts) {
        counts = { down: 0, up: 0, strings: false };
        for (const hit of pattern) add(counts, hit);
        patterns.set(pattern, counts);
      }
      group.down += counts.down;
      group.up += counts.up;
      group.strings ||= counts.strings;
    });
  }
  // The player receives the rhythm separately. Its bank only changes when
  // the set of playable samples changes, even for a different hit count.
  for (const [key, group] of Object.entries(usage)) {
    if (recordingKeys.has(key)) {
      group.down = Math.min(group.down, strokeVariants);
      group.up = Math.min(group.up, strokeVariants);
    } else {
      group.strings ||= group.down > 0 || group.up > 0;
      group.down = group.up = 0;
    }
  }
  return usage;
}

const messageSize = 64 * 1024;

// Only bundled base64 strokes have a JSON-safe alphabet. User text and
// the final JavaScript bridge messages still go through JSON.stringify.
function encodeStroke(sample: { audio: string; level: number }) {
  return [
    '{"audio":"',
    sample.audio,
    '","level":',
    JSON.stringify(sample.level),
    "}"
  ].join("");
}

// Build one voicing at a time and never join the complete multi-megabyte
// instrument on React Native's JS thread. The WebView assembles the chunks.
export async function prepareAcousticInstrument(
  instrument: AcousticInstrument,
  signal: AbortSignal
): Promise<string[] | undefined> {
  // Leave the opening render and any immediate close ahead of the first
  // module load. Later batches can use spare scheduler turns.
  if (signal.aborted) return;
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  if (signal.aborted) return;
  const { frequencies, preview } = instrument;
  const previewOnly = preview && instrument.previewKeys.length > 0;
  const usage = preview ? undefined : instrument.usage;
  let bank: ReturnType<typeof acousticBank> | undefined;
  const samples = new Map<
    string,
    ReturnType<typeof acousticBank>["samples"][number]
  >();
  const recordings = new Map<
    string,
    ReturnType<typeof acousticBank>["recordings"][number]
  >();
  // Song playback reuses note arrays by chord. Fingering previews can
  // supply equal voicings in different arrays, or different ones per chord.
  const byGroup = new Map<Note[], number>();
  const seen = new Map<string, number>();
  const voicings: (number | Note[])[] = [];
  let started = Date.now();
  for (const group of frequencies) {
    if (signal.aborted) return;
    let index = byGroup.get(group);
    if (index === undefined) {
      const key = JSON.stringify(group);
      index = seen.get(key);
      if (index === undefined) {
        index = voicings.length;
        seen.set(key, index);
        // Recorded sweeps bypass the string mixer. Unrecorded voicings
        // always need the fallback, even for a strum-only song.
        const voicing = voicingKey(group);
        const needs = usage?.[voicing];
        const sweeps = !needs || needs.down > 0 || needs.up > 0;
        const strings =
          (needs?.strings ?? !previewOnly) ||
          (sweeps && !recordingKeys.has(voicing));
        bank = acousticBank(
          strings ? group : [],
          sweeps ? [group] : [],
          preview,
          samples
        );
        bank.samples.forEach((sample) =>
          samples.set(`${sample.string}:${sample.midi}`, sample)
        );
        bank.recordings.forEach((recording) =>
          recordings.set(recording.key, recording)
        );
      }
      byGroup.set(group, index);
    }
    voicings.push(index === voicings.length ? group : index);
    // Yield after the first module load, then share a time budget across voicings.
    if (voicings.length === 1 || Date.now() - started >= 4) {
      await backgroundTurn(signal);
      if (signal.aborted) return;
      started = Date.now();
    }
  }
  bank ??= acousticBank([], [], preview);
  const chunks: string[] = [];
  let pending = "";
  const append = (text: string) => {
    let offset = 0;
    while (offset < text.length) {
      const take = Math.min(messageSize - pending.length, text.length - offset);
      pending += text.slice(offset, offset + take);
      offset += take;
      if (pending.length === messageSize) {
        chunks.push(pending);
        pending = "";
      }
    }
  };
  const array = async <T extends unknown[]>(
    values: T,
    encode: (value: T[number]) => string = JSON.stringify
  ) => {
    append("[");
    for (let index = 0; index < values.length; index++) {
      if (index) append(",");
      append(encode(values[index]));
      if (Date.now() - started >= 4) {
        await backgroundTurn(signal);
        if (signal.aborted) return false;
        started = Date.now();
      }
    }
    append("]");
    return true;
  };
  append('{"chords":');
  if (!(await array(instrument.chords))) return;
  append(',"frequencies":');
  if (!(await array(voicings))) return;
  append(',"previewKeys":');
  if (!(await array(instrument.previewKeys))) return;
  append(',"bank":{"samples":');
  // Native fingering previews render a single downstroke. Only the full
  // rhythm player uses the soft layer for upstrokes and fingerpicking.
  const strings = [...samples.values()];
  const layers = previewOnly
    ? strings.map((sample) => ({ ...sample, soft: undefined }))
    : strings;
  if (!(await array(layers))) return;
  append(',"impulse":');
  append(JSON.stringify(bank.impulse));
  if (Date.now() - started >= 4) {
    await backgroundTurn(signal);
    if (signal.aborted) return;
    started = Date.now();
  }
  append(',"wetGain":' + JSON.stringify(bank.wetGain));
  append(',"recordings":[');
  let count = 0;
  for (const key of recordingKeys) {
    const recording = recordings.get(key);
    if (!recording) continue;
    if (count++) append(",");
    append('{"key":' + JSON.stringify(key) + ',"down":');
    const needs = usage?.[key];
    if (!(await array(recording.down.slice(0, needs?.down), encodeStroke)))
      return;
    append(',"up":');
    if (!(await array(recording.up.slice(0, needs?.up), encodeStroke))) return;
    append("}");
  }
  append("]}}");
  if (signal.aborted) return;
  if (pending) chunks.push(pending);
  return chunks;
}

/** Takes ownership of the chunks. A reload prepares a fresh bank. */
export async function transferAcousticInstrument(
  chunks: string[],
  token: number,
  inject: (script: string) => void,
  signal: AbortSignal
) {
  if (signal.aborted) return;
  inject(`window.beginInstrument(${token});true;`);
  for (let index = 0; index < chunks.length; ) {
    await backgroundTurn(signal);
    if (signal.aborted) return;
    const started = Date.now();
    let batch = 0;
    do {
      const encoded = JSON.stringify(chunks[index]);
      // Release the source as the WebView accumulates its copy.
      chunks[index++] = "";
      inject(`window.appendInstrument(${token},${encoded});true;`);
    } while (
      index < chunks.length &&
      ++batch < 4 &&
      Date.now() - started < 4 &&
      !signal.aborted
    );
  }
  if (!signal.aborted) inject(`window.finishInstrument(${token});true;`);
}
