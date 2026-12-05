import { allRhythms } from "./accompaniment-patterns.ts";
import { selectedChordShape } from "./acoustic-player";

/** A best-effort accompaniment, not a transcription of the original guitar. */
export interface AccompanimentSection {
  start: number;
  end: number;
  preset: string;
  kind: "strum" | "picking";
  fit: number;
  phase: number;
}
export interface SongAccompaniment {
  tempo: number;
  sections: AccompanimentSection[];
}
interface Attack {
  time: number;
  weight: number;
  notes: number;
  pitches: number[];
  strings?: { string: number; midi: number }[];
}
const object = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const finite = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);

function attacksFrom(value: unknown, duration: number): Attack[] {
  if (
    !object(value) ||
    value.noteEventsVersion !== 1 ||
    !Array.isArray(value.noteEvents) ||
    value.noteEvents.length > 24000
  )
    return [];
  const notes: { time: number; weight: number; midi: number }[] = [];
  for (const note of value.noteEvents) {
    if (
      !object(note) ||
      !finite(note.start) ||
      !finite(note.end) ||
      note.start < 0 ||
      note.end <= note.start ||
      note.end > duration + 0.001 ||
      !finite(note.midi) ||
      !Number.isInteger(note.midi) ||
      note.midi < 21 ||
      note.midi > 108 ||
      !finite(note.onsetEvidence) ||
      note.onsetEvidence < 0 ||
      note.onsetEvidence > 1 ||
      !finite(note.noteEvidence) ||
      note.noteEvidence < 0 ||
      note.noteEvidence > 1
    )
      return [];
    if (note.onsetEvidence >= 0.35 && note.noteEvidence >= 0.25)
      notes.push({
        time: note.start,
        weight: note.onsetEvidence,
        midi: note.midi
      });
  }
  notes.sort((a, b) => a.time - b.time);
  const attacks: Attack[] = [];
  let pitches = new Set<number>();
  for (const note of notes) {
    const last = attacks[attacks.length - 1];
    if (last && note.time - last.time <= 0.045) {
      pitches.add(note.midi);
      last.notes = pitches.size;
      last.pitches = [...pitches];
      last.weight = Math.max(last.weight, note.weight);
    } else {
      pitches = new Set([note.midi]);
      attacks.push({
        time: note.time,
        weight: note.weight,
        notes: 1,
        pitches: [note.midi]
      });
    }
  }
  if (Array.isArray(value.segments) && value.segments.length <= 15000) {
    const segments = value.segments;
    const voicings = new Map<string, Attack["strings"]>();
    const tuning = [40, 45, 50, 55, 59, 64];
    let index = 0;
    for (const attack of attacks) {
      while (
        index < segments.length &&
        object(segments[index]) &&
        finite(segments[index].end) &&
        segments[index].end <= attack.time
      )
        index++;
      const segment = segments[index];
      if (
        !object(segment) ||
        !finite(segment.start) ||
        !finite(segment.end) ||
        segment.start > attack.time ||
        segment.end <= attack.time ||
        typeof segment.chord !== "string" ||
        !/^[A-G](?:#|b)?(?:m|5|sus2|sus4|6|m6|7|maj7|m7|dim|aug|add9|madd9)?$/.test(
          segment.chord
        )
      )
        continue;
      if (!voicings.has(segment.chord)) {
        const shape = selectedChordShape(segment.chord);
        voicings.set(
          segment.chord,
          shape?.frets.flatMap((fret, string) =>
            fret === null ? [] : [{ string, midi: tuning[string] + fret }]
          )
        );
      }
      attack.strings = voicings.get(segment.chord);
    }
  }
  return attacks;
}

function expectedPitch(attack: Attack, symbol: string): number | undefined {
  const notes = attack.strings;
  if (!notes?.length) return;
  const bass = notes.reduce((a, b) => (a.midi < b.midi ? a : b));
  if (symbol === "B") return bass.midi;
  if (symbol === "A")
    return (
      notes.find((n) => n.string === 2 && n !== bass) ??
      notes.find((n) => n.string <= 2 && n !== bass) ??
      bass
    ).midi;
  if (/^[1-6]$/.test(symbol))
    return notes.find((n) => n.string === 6 - Number(symbol))?.midi;
}

function pitchMatch(attack: Attack, midi: number | undefined): number {
  if (midi === undefined) return 0;
  return Math.max(
    0,
    ...attack.pitches.map((pitch) =>
      pitch === midi ? 1 : Math.abs(pitch - midi) === 12 ? 0.35 : 0
    )
  );
}

type Candidate = AccompanimentSection & { score: number };

function choose(
  attacks: Attack[],
  start: number,
  end: number,
  tempo: number
): Candidate[] {
  const local = attacks.filter((a) => a.time >= start && a.time < end);
  if (local.length < 4) return [];
  // Missing model notes are NOT evidence of fingerpicking. Only positive
  // harmonic clusters support strumming; picking needs a repeating pitch order.
  const stacked =
    local.filter(
      (a) =>
        a.pitches.filter((pitch) =>
          a.strings?.some(
            (note) => note.midi === pitch || Math.abs(note.midi - pitch) === 12
          )
        ).length >= 3
    ).length / local.length;
  const candidates: Candidate[] = [];
  for (const preset of allRhythms) {
    let winner: Candidate | undefined;
    const kind = preset.id.startsWith("pick-") ? "picking" : "strum";
    const step = 60 / tempo / preset.division;
    const cycle = step * preset.pattern.length;
    const mask = [...preset.pattern].map((symbol) => symbol !== "-");
    const pitchEvidence =
      kind === "picking"
        ? local.map((attack) => {
            const byPosition = [...preset.pattern].map((symbol) =>
              pitchMatch(attack, expectedPitch(attack, symbol))
            );
            const hits = byPosition.filter((_, index) => mask[index]);
            return {
              byPosition,
              baseline:
                hits.reduce((sum, match) => sum + match, 0) /
                Math.max(1, hits.length)
            };
          })
        : [];
    const density = mask.filter(Boolean).length / mask.length;
    const bins = Math.ceil((end - start) / step);
    const tolerance = Math.min(0.1, step * 0.32);
    for (let offset = 0; offset < preset.pattern.length * 4; offset++) {
      const phase = (offset * step) / 4;
      const observed = new Float32Array(bins + preset.pattern.length + 2);
      const pitched = new Float32Array(observed.length);
      const baseline = new Float32Array(observed.length);
      let matched = 0,
        total = 0;
      for (const [attackIndex, attack] of local.entries()) {
        const position = (attack.time - start - phase) / step;
        const index = Math.round(position);
        const error = Math.abs(position - index) * step;
        total += attack.weight;
        if (index < 0 || error > tolerance) continue;
        const support = attack.weight * (1 - (0.5 * error) / tolerance);
        if (support > observed[index]) {
          observed[index] = support;
          pitched[index] =
            support *
            (pitchEvidence[attackIndex]?.byPosition[index % mask.length] ?? 0);
          baseline[index] =
            support * (pitchEvidence[attackIndex]?.baseline ?? 0);
        }
      }
      let expected = 0,
        supported = 0,
        matchedPitch = 0,
        chancePitch = 0,
        restSlots = 0,
        restSupport = 0;
      for (
        let i = 0;
        i < observed.length && phase + i * step < end - start;
        i++
      ) {
        if (mask[i % mask.length]) {
          expected++;
          supported += observed[i];
          matched += observed[i];
          matchedPitch += pitched[i];
          chancePitch += baseline[i];
        } else {
          restSlots++;
          restSupport += observed[i];
        }
      }
      const precision = matched / Math.max(0.001, total);
      const recall = supported / Math.max(1, expected);
      const fit =
        (2 * precision * recall) / Math.max(0.001, precision + recall);
      // A repeated melody on one pitch has zero sequence lift. Dense timing
      // alone can no longer award a bonus to every picking preset; their actual
      // bass/string order must beat the same pitches in an unrelated order.
      const sequenceLift =
        (matchedPitch - chancePitch) / Math.max(0.001, matched);
      // A preset with rests should benefit when the recorded attacks
      // actually avoid those slots, especially in syncopated passages.
      const contrast = restSlots
        ? Math.max(0, recall - restSupport / restSlots)
        : 0;
      const score =
        fit +
        (kind === "strum" ? 0.1 * contrast : 0) -
        0.06 * density +
        (kind === "picking" ? 0.5 * (sequenceLift - 0.1) : 0.12 * stacked);
      if (!winner || score > winner.score + 1e-9) {
        winner = {
          score,
          start,
          end,
          preset: preset.id,
          kind,
          fit: Math.round(fit * 1000) / 1000,
          phase: start + (((phase % cycle) + cycle) % cycle)
        };
      }
    }
    if (winner) candidates.push(winner);
  }
  return candidates.sort((a, b) =>
    a.preset < b.preset ? -1 : a.preset > b.preset ? 1 : 0
  );
}

/** Prefer a stable passage over switching on tiny local score fluctuations.
 * No smoothing crosses a window without evidence. The cost is symmetric:
 * a clearly better strum or picking passage can replace the current pattern.
 */
function stablePassage(rows: Candidate[][]): AccompanimentSection[] {
  if (!rows.length) return [];
  const parents: number[][] = [rows[0].map(() => -1)];
  let scores = rows[0].map((candidate) => candidate.score);
  for (let i = 1; i < rows.length; i++) {
    const links: number[] = [];
    const next = rows[i].map((candidate) => {
      let best = -Infinity,
        parent = 0;
      for (const [index, previous] of rows[i - 1].entries()) {
        const cost =
          previous.preset === candidate.preset
            ? 0
            : 0.07 + (previous.kind !== candidate.kind ? 0.025 : 0);
        const score = scores[index] - cost;
        if (score > best + 1e-9) {
          best = score;
          parent = index;
        }
      }
      links.push(parent);
      return best + candidate.score;
    });
    parents.push(links);
    scores = next;
  }
  let index = scores.indexOf(Math.max(...scores));
  const path: AccompanimentSection[] = [];
  for (let row = rows.length - 1; row >= 0; row--) {
    const { score: _, ...section } = rows[row][index];
    path.push(section);
    index = parents[row][index];
  }
  return path.reverse();
}

/** A stock pattern must match several independent passages before it can
 * accompany windows where vocals and percussion obscure individual strokes. */
function approximateStrum(rows: Candidate[][]): string | undefined {
  const usable = rows.filter((row) =>
    row.some((candidate) => candidate.fit >= 0.34)
  );
  if (usable.length < 3) return;
  const scores = new Map<string, { sum: number; support: number }>();
  for (const candidates of usable) {
    const strums = candidates.filter((candidate) => candidate.kind === "strum");
    const best = Math.max(...strums.map((candidate) => candidate.score));
    for (const candidate of strums) {
      const score = scores.get(candidate.preset) ?? { sum: 0, support: 0 };
      score.sum += candidate.score;
      if (candidate.fit >= 0.34 && best - candidate.score <= 0.045)
        score.support++;
      scores.set(candidate.preset, score);
    }
  }
  return [...scores]
    .filter(
      ([, score]) =>
        score.support >= Math.max(3, Math.ceil(usable.length * 0.5))
    )
    .sort(
      ([a, left], [b, right]) => right.sum - left.sum || (a < b ? -1 : 1)
    )[0]?.[0];
}

function* accompanimentWork(
  value: unknown,
  duration: number
): Generator<void, SongAccompaniment | undefined> {
  if (
    !object(value) ||
    !finite(duration) ||
    duration < 8 ||
    duration > 900 ||
    !finite(value.tempo) ||
    value.tempo < 40 ||
    value.tempo > 200 ||
    value.noteEventsTruncated === true
  )
    return;
  const tempo = Math.round(value.tempo * 10) / 10;
  const attacks = attacksFrom(value, duration);
  if (attacks.length < 8) return;
  // Four-bar windows keep changes local; a minimum eight seconds limits noise
  // and bounds a 15-minute result to 113 editable sections.
  const window = Math.max(8, (16 * 60) / tempo);
  const sections: AccompanimentSection[] = [];
  const rows: Candidate[][] = [];
  let passage: Candidate[][] = [];
  const windows: AccompanimentSection[] = [];
  for (let start = 0; start < duration; start += window) {
    const end = Math.min(duration, start + window);
    rows.push(choose(attacks, start, end, tempo));
    yield;
  }
  const fallback = approximateStrum(rows);
  for (const row of rows) {
    const reliable = row.filter((candidate) => candidate.fit >= 0.56);
    const approximate = row.find((candidate) => candidate.preset === fallback);
    if (reliable.length) passage.push(reliable);
    else if (approximate && approximate.fit >= 0.27)
      passage.push([approximate]);
    else {
      windows.push(...stablePassage(passage));
      passage = [];
    }
    yield;
  }
  windows.push(...stablePassage(passage));
  for (const selected of windows) {
    const previous = sections[sections.length - 1];
    if (
      previous &&
      previous.preset === selected.preset &&
      Math.abs(previous.end - selected.start) < 0.001
    ) {
      previous.fit =
        (previous.fit * (previous.end - previous.start) +
          selected.fit * (selected.end - selected.start)) /
        (selected.end - previous.start);
      previous.end = selected.end;
    } else sections.push(selected);
  }
  return sections.length ? { tempo, sections } : undefined;
}

export function inferSongAccompaniment(
  value: unknown,
  duration: number
): SongAccompaniment | undefined {
  const work = accompanimentWork(value, duration);
  let step = work.next();
  while (!step.done) step = work.next();
  return step.value;
}

/** Yield between local windows so cancel/back/navigation remain responsive. */
export async function inferSongAccompanimentAsync(
  value: unknown,
  duration: number,
  cancelled: () => boolean
): Promise<SongAccompaniment | undefined> {
  const work = accompanimentWork(value, duration);
  let step = work.next();
  while (!step.done) {
    if (cancelled()) throw new Error("Cancelled");
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    if (cancelled()) throw new Error("Cancelled");
    step = work.next();
  }
  if (cancelled()) throw new Error("Cancelled");
  return step.value;
}
