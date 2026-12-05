import {
  normalizeTablature,
  roundTabTick,
  TAB_MAX_BARS,
  TAB_MAX_NOTES,
  TAB_TICKS_PER_BEAT,
  TAB_TUNING,
  type TabNote
} from "./tablature";
import { selectedChordShape } from "./acoustic-player";
import type { ChordSegment } from "./local-song-chords";
import type { SongAccompaniment } from "./song-accompaniment";

const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const pitchClasses = [
  "C",
  "C#",
  "D",
  "D#",
  "E",
  "F",
  "F#",
  "G",
  "G#",
  "A",
  "A#",
  "B"
];
type DetectedPitch = {
  start: number;
  end: number;
  midi: number;
  string?: number;
};

export function recordedGuitarTablature(
  raw: unknown,
  duration: number,
  segments: readonly ChordSegment[] = [],
  accompaniment?: SongAccompaniment
) {
  if (!record(raw) || typeof raw.tempo !== "number") return;
  const tempo = Math.round(raw.tempo);
  if (!(tempo >= 40 && tempo <= 200)) return;

  const isolated = raw.guitarEvidence;
  const evidence =
    record(isolated) &&
    typeof isolated.duration === "number" &&
    Math.abs(isolated.duration - duration) <= 0.08 &&
    isolated.noteEventsVersion === 1 &&
    isolated.noteEventsTruncated !== true &&
    Array.isArray(isolated.noteEvents) &&
    isolated.noteEvents.length > 0
      ? isolated
      : raw;
  if (
    evidence.noteEventsVersion !== 1 ||
    evidence.noteEventsTruncated === true ||
    !Array.isArray(evidence.noteEvents) ||
    evidence.noteEvents.length > 24000
  )
    return;

  const ticksPerSecond = (tempo * TAB_TICKS_PER_BEAT) / 60;
  const barTicks = TAB_TICKS_PER_BEAT * 4;
  const barCount = Math.ceil((duration * ticksPerSecond) / barTicks);
  if (barCount < 1 || barCount > TAB_MAX_BARS) return;

  const events: DetectedPitch[] = [];
  const bass: DetectedPitch[] = [];
  for (const event of evidence.noteEvents) {
    if (
      !record(event) ||
      typeof event.start !== "number" ||
      typeof event.end !== "number" ||
      !(
        event.start >= 0 &&
        event.end > event.start &&
        event.end <= duration + 0.001
      ) ||
      typeof event.midi !== "number" ||
      !Number.isInteger(event.midi) ||
      typeof event.noteEvidence !== "number" ||
      !(event.noteEvidence >= 0.4 && event.noteEvidence <= 1) ||
      typeof event.onsetEvidence !== "number" ||
      !(event.onsetEvidence >= 0 && event.onsetEvidence <= 1)
    )
      continue;
    const note = { start: event.start, end: event.end, midi: event.midi };
    if (event.onsetEvidence >= 0.48) events.push(note);
    if (
      event.midi >= 28 &&
      event.midi < TAB_TUNING[0] &&
      event.noteEvidence >= 0.5 &&
      event.end - event.start >= 0.22
    )
      bass.push(note);
  }
  const transients = Array.isArray(evidence.transients)
    ? evidence.transients
    : raw.transients;
  if (
    Array.isArray(transients) &&
    transients.length <= 15000 &&
    accompaniment
  ) {
    replaceStrumRuns(
      events,
      bass,
      transients,
      segments,
      accompaniment,
      duration
    );
  }
  events.sort((a, b) => a.start - b.start || a.midi - b.midi);

  const notes: TabNote[] = [];
  const active: (TabNote | undefined)[] = [];
  for (const event of events) {
    const tick = roundTabTick(event.start * ticksPerSecond);
    const end = roundTabTick(Math.min(event.end, duration) * ticksPerSecond);
    if (end <= tick) continue;

    let choice: TabNote | undefined;
    let bestCost = Infinity;
    TAB_TUNING.forEach((open, string) => {
      const fret = event.midi - open;
      const current = active[string];
      if (
        (event.string !== undefined && event.string !== string) ||
        fret < 0 ||
        fret > 24 ||
        current?.tick === tick
      )
        return;
      const remaining = current
        ? Math.max(0, current.tick + (current.duration ?? 0) - tick)
        : 0;
      // Favour low positions and an available string over cutting a ringing note.
      const cost = fret + Math.min(12, remaining) * 2;
      if (cost < bestCost) {
        bestCost = cost;
        choice = { string, fret, tick, duration: roundTabTick(end - tick) };
      }
    });
    if (!choice) continue;
    const previous = active[choice.string];
    if (previous?.duration && previous.tick + previous.duration > tick)
      previous.duration = roundTabTick(tick - previous.tick);
    active[choice.string] = choice;
    notes.push(choice);
    if (notes.length > TAB_MAX_NOTES) return;
  }

  if (!notes.length) return;
  return normalizeTablature({
    version: 3,
    tempo,
    beatsPerBar: 4,
    barCount,
    notes
  });
}

function replaceStrumRuns(
  notes: DetectedPitch[],
  bass: DetectedPitch[],
  transients: unknown[],
  segments: readonly ChordSegment[],
  accompaniment: SongAccompaniment,
  duration: number
) {
  const step = 15 / accompaniment.tempo;
  if (!(step >= 0.075 && step <= 0.375)) return;
  const rawTimes = transients
    .filter(
      (time): time is number =>
        typeof time === "number" && time >= 0 && time < duration
    )
    .sort((a, b) => a - b)
    .filter(
      (time, index, all) => index === 0 || time - all[index - 1] >= 0.015
    );
  const strumming = accompaniment.sections.filter(
    ({ kind }) => kind === "strum"
  );
  const picking = accompaniment.sections.filter(
    ({ kind }) => kind === "picking"
  );
  const times = pulseAlignedAttacks(rawTimes, step).filter(
    (time) => !picking.some((part) => time >= part.start && time < part.end)
  );
  const strokes: typeof notes = [];
  const ranges: { start: number; end: number }[] = [];
  const shapes = new Map<string, ReturnType<typeof selectedChordShape>>();
  const anchors = bassVoicingAnchors(bass, notes);
  let anchorIndex = 0;
  let chordIndex = 0;
  let first = 0;
  let quick = 0;
  for (let i = 1; i <= times.length; i++) {
    const gap = times[i] - times[i - 1];
    const steps = Math.round(gap / step);
    if (
      steps >= 1 &&
      steps <= 4 &&
      Math.abs(gap - steps * step) <= step * 0.43
    ) {
      if (steps === 1) quick++;
      continue;
    }
    const start = times[first];
    const end = Math.min(duration, times[i - 1] + step);
    // A fast run corroborates nearby strumming even if the pitch decoder
    // merged several reattacks. Preserve passages classified as picking.
    if (
      i - first >= 5 &&
      (quick >= 2 ||
        strumming.some((part) => start >= part.start && end <= part.end)) &&
      strumming.some(
        (part) => end + 16 * step * 4 >= part.start && start < part.end
      ) &&
      !picking.some((part) => part.start < end && part.end > start)
    ) {
      let complete = true;
      const run: typeof notes = [];
      for (let index = first; index < i; index++) {
        const time = times[index];
        while (
          chordIndex + 1 < segments.length &&
          segments[chordIndex + 1].start <= time + 0.04
        )
          chordIndex++;
        while (anchorIndex < anchors.length && anchors[anchorIndex].end <= time)
          anchorIndex++;
        const segment = segments[chordIndex];
        const chord = strokeVoicing(segment, anchors[anchorIndex], time);
        if (!chord || chord === "N") {
          complete = false;
          break;
        }
        if (!shapes.has(chord)) shapes.set(chord, selectedChordShape(chord));
        const shape = shapes.get(chord);
        if (!shape) {
          complete = false;
          break;
        }
        const stop = index + 1 < i ? times[index + 1] : end;
        shape.frets.forEach((fret, string) => {
          if (fret !== null)
            run.push({
              start: time,
              end: stop,
              midi: TAB_TUNING[string] + fret,
              string
            });
        });
      }
      if (complete) {
        ranges.push({ start, end });
        strokes.push(...run);
      }
    }
    first = i;
    quick = 0;
  }
  if (!ranges.length) return;
  let range = 0;
  const kept = notes
    .sort((a, b) => a.start - b.start)
    .filter((note) => {
      while (range < ranges.length && note.start >= ranges[range].end) range++;
      return range === ranges.length || note.start < ranges[range].start;
    });
  notes.length = 0;
  notes.push(...kept, ...strokes);
}

function bassVoicingAnchors(bass: DetectedPitch[], notes: DetectedPitch[]) {
  const guitar = notes
    .filter((note) => note.midi >= TAB_TUNING[0])
    .sort((a, b) => a.start - b.start);
  const latestEnd = Array<number>(12).fill(-Infinity);
  let next = 0;
  return bass
    .sort((a, b) => a.start - b.start)
    .filter((anchor) => {
      const root = anchor.midi % 12;
      // Bass alone is ambiguous. Require support on the guitar near the attack.
      while (
        next < guitar.length &&
        guitar[next].start <= anchor.start + 0.08
      ) {
        const note = guitar[next++];
        const pitch = note.midi % 12;
        latestEnd[pitch] = Math.max(latestEnd[pitch], note.end);
      }
      return (
        Math.max(latestEnd[root], latestEnd[(root + 7) % 12]) >=
        anchor.start - 0.08
      );
    });
}

function strokeVoicing(
  segment: ChordSegment | undefined,
  anchor: DetectedPitch | undefined,
  time: number
) {
  const chord = segment?.chord;
  if (
    !segment ||
    !chord ||
    !anchor ||
    anchor.start > time + 0.09 ||
    !/^[A-G]#?sus[24]$/.test(chord) ||
    segment.confidence >= 0.55
  )
    return chord;
  const root = pitchClasses.indexOf(chord.replace(/sus[24]$/, ""));
  const bass = anchor.midi % 12;
  if (root < 0 || bass === root || bass === (root + 7) % 12) return chord;
  // The two supported pitches do not establish a major or minor third.
  return pitchClasses[bass] + "5";
}

function pulseAlignedAttacks(times: readonly number[], step: number) {
  // Estimate phase locally so a transient can be accepted after a rest and
  // small changes in tempo do not invalidate the rest of the song.
  const radius = step * 32;
  const played: number[] = [];
  const phase = times.map((time) => {
    const radians = (2 * Math.PI * (time % step)) / step;
    return { real: Math.cos(radians), imaginary: Math.sin(radians) };
  });
  let left = 0;
  let right = 0;
  let real = 0;
  let imaginary = 0;
  for (const [index, time] of times.entries()) {
    while (times[right] <= time + radius) {
      real += phase[right].real;
      imaginary += phase[right++].imaginary;
    }
    while (times[left] < time - radius) {
      real -= phase[left].real;
      imaginary -= phase[left++].imaginary;
    }
    const support = right - left;
    if (
      support >= 5 &&
      Math.hypot(real, imaginary) >= 0.35 * support &&
      real * phase[index].real + imaginary * phase[index].imaginary >= 0 &&
      time - (played.at(-1) ?? -Infinity) >= step * 0.5
    )
      played.push(time);
  }
  return played;
}
