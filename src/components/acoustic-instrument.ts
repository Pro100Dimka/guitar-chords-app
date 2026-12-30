import { acousticBank, recordedVoicings, voicingKey } from "./acoustic-player";
import { backgroundTurn } from "./cooperative-work";

type Note = { frequency: number; string: number };
type Usage = { down: number; up: number; soft: number; medium: number };
// Low bits follow the engine's string indices. Bass depends on the voicing.
const allStrings = 0b111111;
const bassHit = 1 << 6;
const alternateHit = 1 << 7;
function selectedStrings(mask: number, notes: Note[]) {
  if (!(mask & (bassHit | alternateHit)) || !notes.length) return mask;
  const bass = notes.reduce((a, b) => (b.frequency < a.frequency ? b : a));
  if (mask & bassHit) mask |= 1 << bass.string;
  if (mask & alternateHit) {
    const alt =
      notes.find((note) => note.string === 2 && note !== bass) ??
      notes.find((note) => note.string <= 2 && note !== bass) ??
      bass;
    mask |= 1 << alt.string;
  }
  return mask & allStrings;
}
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
  slots?: readonly { chordIndex: number; hit: string; pattern?: string }[]
) {
  const usage: Record<string, Usage> = {};
  const byNotes = new Map<Note[], Usage>();
  const groups = frequencies.map((notes) => {
    let group = byNotes.get(notes);
    if (!group) {
      // Match the engine cursor even when two names share a fingering.
      group = usage[voicingKey(notes)] ??= {
        down: 0,
        up: 0,
        soft: 0,
        medium: 0
      };
      byNotes.set(notes, group);
    }
    return group;
  });
  const add = (group: Usage, hit: string, pattern: string) => {
    if (hit === "-") return;
    if (hit === "U") group.up++;
    else if (hit === "B" || hit === "A") {
      // The engine uses the soft bass whenever the pattern includes picking.
      group[/[1-6]/.test(pattern) ? "soft" : "medium"] |=
        hit === "B" ? bassHit : alternateHit;
    } else if (/[1-6]/.test(hit)) group.soft |= 1 << (6 - Number(hit));
    else group.down++; // Muted strokes also advance the downstroke cursor.
  };
  if (slots) {
    for (const event of slots)
      add(
        groups[event.chordIndex],
        event.hit,
        event.pattern ?? patternAt(event.chordIndex)
      );
  } else {
    const patterns = new Map<string, Usage>();
    groups.forEach((group, index) => {
      const pattern = patternAt(index);
      let counts = patterns.get(pattern);
      if (!counts) {
        counts = { down: 0, up: 0, soft: 0, medium: 0 };
        for (const hit of pattern) add(counts, hit, pattern);
        patterns.set(pattern, counts);
      }
      group.down += counts.down;
      group.up += counts.up;
      group.soft |= counts.soft;
      group.medium |= counts.medium;
    });
  }
  // The player receives the rhythm separately. Its bank only changes when
  // the set of playable samples changes, even for a different hit count.
  for (const [key, group] of Object.entries(usage)) {
    if (recordingKeys.has(key)) {
      group.down = Math.min(group.down, strokeVariants);
      group.up = Math.min(group.up, strokeVariants);
    } else {
      if (group.down || group.up) group.soft = group.medium = allStrings;
      group.down = group.up = 0;
    }
  }
  return usage;
}

const messageSize = 64 * 1024;

// Bundled base64 samples have a JSON-safe alphabet.
function encodeStringSample({
  soft,
  medium,
  ...metadata
}: {
  soft?: string;
  medium?: string;
}) {
  return (
    JSON.stringify(metadata).slice(0, -1) +
    (soft === undefined ? "" : ',"soft":"' + soft + '"') +
    (medium === undefined ? "" : ',"medium":"' + medium + '"') +
    "}"
  );
}

function encodeStroke(sample: { audio: string; level: number }) {
  return [
    '{"audio":"',
    sample.audio,
    '","level":',
    JSON.stringify(sample.level),
    "}"
  ].join("");
}

export interface PreparedInstrument {
  chunks: string[];
  bankStart: number;
}

// Build one voicing at a time and never join the complete multi-megabyte
// instrument on React Native's JS thread. The WebView assembles the chunks.
export async function prepareAcousticInstrument(
  instrument: AcousticInstrument,
  signal: AbortSignal
): Promise<PreparedInstrument | undefined> {
  // Leave the opening render and any immediate close ahead of the first
  // module load. Later batches can use spare scheduler turns.
  if (signal.aborted) return;
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  if (signal.aborted) return;
  const { frequencies, preview } = instrument;
  const previewOnly = preview && instrument.previewKeys.length > 0;
  const usage = preview ? undefined : instrument.usage;
  let soft = 0,
    medium = 0;
  let bank: Awaited<ReturnType<typeof acousticBank>> | undefined;
  const samples = new Map<
    string,
    Awaited<ReturnType<typeof acousticBank>>["samples"][number]
  >();
  const recordings = new Map<
    string,
    Awaited<ReturnType<typeof acousticBank>>["recordings"][number]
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
        const fallback = sweeps && !recordingKeys.has(voicing);
        const full = fallback || (!needs && !previewOnly);
        const quiet = full
          ? allStrings
          : selectedStrings(needs?.soft ?? 0, group);
        const normal = full
          ? allStrings
          : selectedStrings(needs?.medium ?? 0, group);
        const strings = quiet | normal;
        bank = await acousticBank(
          strings === allStrings
            ? group
            : group.filter((note) => strings & (1 << note.string)),
          sweeps ? [group] : [],
          preview,
          samples
        );
        if (signal.aborted) return;
        bank.samples.forEach((sample) => {
          // Muted strings cannot contribute a layer to another voicing.
          const bit = 1 << sample.string;
          soft |= quiet & bit;
          medium |= normal & bit;
          samples.set(`${sample.string}:${sample.midi}`, sample);
        });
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
  bank ??= await acousticBank([], [], preview);
  if (signal.aborted) return;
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
  // Keep the entire mixed chunk on the escaped path, even for long titles
  // or preview keys spanning several messages.
  const bankStart = chunks.length + (pending.length ? 1 : 0);
  // Merge usage across voicings before dropping any shared layer.
  const layers = [...samples.values()].map((sample) => ({
    ...sample,
    soft: !previewOnly && soft & (1 << sample.string) ? sample.soft : undefined,
    medium: medium & (1 << sample.string) ? sample.medium : undefined
  }));
  if (!(await array(layers, encodeStringSample))) return;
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
  return { chunks, bankStart };
}

/** Takes ownership of the chunks. A reload prepares a fresh bank. */
export async function transferAcousticInstrument(
  { chunks, bankStart }: PreparedInstrument,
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
      // Only the bundled bank follows this boundary. Its JSON contains
      // fixed field names, numeric voicings and base64, never user text.
      const encoded =
        index >= bankStart
          ? `'${chunks[index]}'`
          : JSON.stringify(chunks[index]);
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
