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
      event.end - event.start >= 0.1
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
    const filtered =
      raw.pannedChannelNoteEvidence ?? raw.filteredStereoNoteEvidence;
    const side = raw.pannedChannelNoteEvidence && raw.stereoNoteEvidence;
    replaceStrumRuns(
      events,
      bass,
      transients,
      stereoGuitarNotes(filtered, duration),
      sortedTransientTimes(
        record(filtered) ? filtered.transients : undefined,
        duration
      ),
      stereoGuitarNotes(side, duration),
      sortedTransientTimes(
        record(side) ? side.transients : undefined,
        duration
      ),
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
  stereoNotes: StereoGuitarNote[],
  stereoTransients: number[],
  sideNotes: StereoGuitarNote[],
  sideTransients: number[],
  segments: readonly ChordSegment[],
  accompaniment: SongAccompaniment,
  duration: number
) {
  const step = 15 / accompaniment.tempo;
  if (!(step >= 0.075 && step <= 0.375)) return;
  const rawTimes = sortedTransientTimes(transients, duration);
  const strumming = accompaniment.sections.filter(
    ({ kind }) => kind === "strum"
  );
  const picking = accompaniment.sections.filter(
    ({ kind }) => kind === "picking"
  );
  const anchors = bassVoicingAnchors(bass, notes);
  const guitarAttacks = stereoNotes
    .filter(({ onset }) => onset >= 0.6)
    .map(({ start }) => start);
  const confirmed = pulseAlignedAttacks(rawTimes, step, guitarAttacks);
  const proposed = restoreRepeatedStrumAttacks(
    confirmed,
    rawTimes,
    anchors,
    step
  );
  const times = corroborateStrumAttacks(
    proposed,
    notes,
    stereoTransients,
    stereoNotes,
    sideTransients,
    sideNotes,
    step
  ).filter(
    (time) => !picking.some((part) => time >= part.start && time < part.end)
  );
  const strokes: typeof notes = [];
  const strokeChords: { time: number; chord: string }[] = [];
  const narrowVoicingAt = narrowStrumVoicingDetector(
    notes,
    stereoNotes,
    sideNotes,
    step
  );
  const ranges: { start: number; end: number }[] = [];
  const shapes = new Map<string, ReturnType<typeof selectedChordShape>>();
  const { recurringTriads, establishedTriads } = recurringStrumVoicings(
    segments,
    notes
  );
  const anchoredVoicings = anchoredStrumVoicings(
    segments,
    anchors,
    notes,
    establishedTriads
  );
  const transitions = corroboratedStrumTransitions(
    segments,
    notes,
    stereoNotes,
    recurringTriads
  );
  const triadRuns = confirmedThirdRuns(segments, notes);
  let triadIndex = 0;
  let transitionIndex = 0;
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
      const runChords: typeof strokeChords = [];
      for (let index = first; index < i; index++) {
        const time = times[index];
        while (
          chordIndex + 1 < segments.length &&
          segments[chordIndex + 1].start <= time + 0.04
        )
          chordIndex++;
        while (
          anchorIndex < anchoredVoicings.length &&
          anchoredVoicings[anchorIndex].end <= time
        )
          anchorIndex++;
        while (
          transitionIndex < transitions.length &&
          transitions[transitionIndex].end <= time
        )
          transitionIndex++;
        while (
          triadIndex < triadRuns.length &&
          triadRuns[triadIndex].end <= time
        )
          triadIndex++;
        const transition = transitions[transitionIndex];
        const triad = triadRuns[triadIndex];
        const segment = segments[chordIndex];
        const anchor = anchoredVoicings[anchorIndex];
        const anchored =
          anchor && anchor.start <= time + 0.04 ? anchor.chord : undefined;
        const chord =
          transition && transition.start <= time + 0.04
            ? transition.chord
            : (anchored ??
              (triad && triad.start <= time ? triad.chord : undefined) ??
              recurringTriads.get(chordIndex) ??
              segment?.chord);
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
        runChords.push({ time, chord });
        const stop = index + 1 < i ? times[index + 1] : end;
        const frets =
          narrowVoicingAt(time, chord, shape.frets, index === first) ??
          shape.frets;
        frets.forEach((fret, string) => {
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
        strokeChords.push(...runChords);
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
  const edits =
    sideTransients.length >= 8
      ? unsupportedPhraseEdits(
          strokeChords,
          notes,
          bass,
          stereoNotes,
          sideNotes,
          step
        )
      : undefined;
  notes.length = 0;
  notes.push(
    ...kept,
    ...strokes.flatMap((note) => {
      if (edits?.discarded.has(note.start)) return [];
      const end = edits?.sustainUntil.get(note.end);
      return [end === undefined ? note : { ...note, end }];
    })
  );
}

function unsupportedPhraseEdits(
  strokes: readonly { time: number; chord: string }[],
  main: readonly DetectedPitch[],
  bass: readonly DetectedPitch[],
  stereo: readonly StereoGuitarNote[],
  side: readonly StereoGuitarNote[],
  step: number
) {
  const channels = [main, stereo, side].map(indexedGuitarOnsets);
  const evidence = channels.flatMap(({ times }) => times).sort((a, b) => a - b);
  const times = strokes.map(({ time }) => time);
  const discarded = new Set<number>();
  const sustainUntil = new Map<number, number>();
  for (let i = 2; i < strokes.length; i++) {
    const { time, chord } = strokes[i];
    const previous = strokes[i - 1];
    if (
      previous.chord !== chord ||
      strokes[i - 2].chord === chord ||
      time - previous.time > 1.35 * step
    )
      continue;
    const [mixed, panned, sideWindow] = channels.map(({ pitches, times }) =>
      pitches.slice(
        firstAtOrAfter(times, time - step / 4),
        firstAtOrAfter(times, time + step / 4)
      )
    );
    // A split in the recorded chord immediately after its first attack is
    // not enough evidence for a second stroke. Keep any genuinely new note.
    if (
      !sideWindow.length &&
      mixed.length &&
      panned.length &&
      [...mixed, ...panned].every(({ continuing }) => continuing)
    ) {
      discarded.add(time);
      const next = strokes[i + 1];
      if (next?.chord === chord && next.time - previous.time <= 4.25 * step)
        sustainUntil.set(time, next.time);
    }
  }
  let nextChange = Infinity;
  let following: string | undefined;
  let supportedEntry = Infinity;
  for (let i = strokes.length - 1; i >= 0; i--) {
    const { time, chord } = strokes[i];
    if (following && following !== chord) nextChange = strokes[i + 1].time;
    following = chord;
    const pitchedEntry = measuredAt(evidence, time, step / 4);
    // A change in the estimated harmony can appear shortly before the first
    // pitched guitar attack. Do not turn that anticipation into a stroke.
    if (
      !pitchedEntry &&
      strokes[i - 1]?.chord !== chord &&
      supportedEntry - time <= 2.15 * step
    ) {
      discarded.add(time);
      continue;
    }
    if (pitchedEntry) supportedEntry = time;
    if (
      nextChange - time > 2.15 * step ||
      measuredAt(evidence, time, step / 3) ||
      strokes[i - 1]?.chord !== chord
    )
      continue;
    const root = pitchClasses.indexOf(/^[A-G]#?/.exec(chord)?.[0] ?? "");
    if (
      bass.some(
        (note) =>
          note.midi % 12 === root && note.start <= time && note.end >= time
      )
    )
      continue;
    const repeats = [8, 16, 32].some((offset) => {
      const expected = time - offset * step;
      const candidate = firstAtOrAfter(times, expected - step / 4);
      return (
        times[candidate] <= expected + step / 4 &&
        strokes[candidate].chord === chord &&
        measuredAt(evidence, times[candidate], step / 3)
      );
    });
    if (!repeats) discarded.add(time);
  }
  return { discarded, sustainUntil };
}

function indexedGuitarOnsets(notes: readonly DetectedPitch[]) {
  const guitarRange = ({ midi }: DetectedPitch) =>
    midi >= TAB_TUNING[0] && midi <= TAB_TUNING[5] + 12;
  const priorEnd = new Map<number, number>();
  const pitches = notes
    .filter(guitarRange)
    .sort((a, b) => a.start - b.start)
    .map((note) => {
      const previous = priorEnd.get(note.midi) ?? -Infinity;
      priorEnd.set(note.midi, Math.max(previous, note.end));
      return { ...note, continuing: previous >= note.start - 0.015 };
    });
  return { pitches, times: pitches.map(({ start }) => start) };
}

function narrowStrumVoicingDetector(
  notes: readonly DetectedPitch[],
  stereoNotes: readonly StereoGuitarNote[],
  sideNotes: readonly StereoGuitarNote[],
  step: number
) {
  const channels = [
    notes,
    stereoNotes.filter(({ onset }) => onset >= 0.48)
  ].map((source) => {
    const pitched = source
      .filter(({ midi }) => midi >= TAB_TUNING[0])
      .sort((a, b) => a.start - b.start);
    return {
      pitched,
      starts: pitched.map(({ start }) => start),
      bass: pitched.filter(({ midi }) => midi < TAB_TUNING[2]),
      bassCursor: 0,
      bassEnd: -Infinity
    };
  });
  const readPair = (time: number, shape: readonly (number | null)[]) => {
    if (!stereoNotes.length) return;
    const pair: number[] = [];
    for (const channel of channels) {
      while (
        channel.bassCursor < channel.bass.length &&
        channel.bass[channel.bassCursor].start <= time - 0.08
      )
        channel.bassEnd = Math.max(
          channel.bassEnd,
          channel.bass[channel.bassCursor++].end
        );
      if (channel.bassEnd < time + 0.022) return;
      const start = firstAtOrAfter(channel.starts, time - 0.028);
      const end = firstAtOrAfter(channel.starts, time + 0.028);
      const onsets = new Set(
        channel.pitched.slice(start, end).map(({ midi }) => midi)
      );
      if (onsets.size !== 1) return;
      const pitch = channel.pitched[start].midi;
      let string = shape.length - 1;
      while (
        string >= 2 &&
        (shape[string] === null ||
          TAB_TUNING[string] + (shape[string] ?? 0) !== pitch)
      )
        string--;
      if (string < 2) return;
      pair.push(string);
    }
    // The low strings are already ringing in both views; only two new upper
    // pitches are supported, so preserve that articulation in the score.
    return pair[0] !== pair[1] ? pair : undefined;
  };
  const treble = sideNotes.filter(
    ({ midi, start, end }) =>
      midi >= TAB_TUNING[5] && midi <= TAB_TUNING[5] + 7 && end - start >= 0.07
  );
  let held:
    | {
        chord: string;
        time: number;
        phase: number;
        alternating: boolean;
        pair: number[];
      }
    | undefined;
  let cursor = 0;
  return (
    time: number,
    chord: string,
    shape: readonly (number | null)[],
    beginsRun: boolean
  ) => {
    if (beginsRun) held = undefined;
    const pair = readPair(time, shape);
    if (pair) {
      held = { chord, time, phase: time, alternating: false, pair };
      return shape.map((fret, string) => (pair.includes(string) ? fret : null));
    }
    if (
      held?.chord !== chord ||
      time - held.time > 5 * step ||
      held.pair.includes(5)
    ) {
      held = undefined;
      return;
    }
    while (cursor < treble.length && treble[cursor].end < time - 0.04) cursor++;
    const note = treble[cursor];
    if (
      !note ||
      note.start > time + 0.055 ||
      !shape.some(
        (fret, string) =>
          fret !== null && (TAB_TUNING[string] + fret) % 12 === note.midi % 12
      )
    )
      return;
    // A narrow opening gesture can continue on the same held strings. The
    // side channel supplies the added highest pitch, including its octave.
    const { pair: heldStrings, phase } = held;
    const subdivision = Math.round((time - phase) / step);
    const onPulse = Math.abs(time - phase - subdivision * step) <= step / 4;
    held.alternating ||=
      onPulse && Math.abs(time - held.time - step) <= step / 4;
    held.time = time;
    const frets = shape.map((fret, string) =>
      string === 5
        ? note.midi - TAB_TUNING[5]
        : heldStrings.includes(string)
          ? fret
          : null
    );
    if (held.alternating && onPulse && subdivision % 2 === 0) {
      // On a downstroke through an alternating narrow figure, the
      // lowest pitch can begin one string lower within the same hand span.
      const lowest = Math.min(...heldStrings);
      const lowerFret =
        TAB_TUNING[lowest] + (frets[lowest] ?? 0) - TAB_TUNING[lowest - 1];
      const fretted = [
        ...frets
          .slice(lowest + 1)
          .filter((fret): fret is number => fret !== null && fret > 0),
        lowerFret
      ];
      if (
        frets[lowest - 1] === null &&
        lowerFret <= 24 &&
        Math.max(...fretted) - Math.min(...fretted) <= 4
      ) {
        frets[lowest - 1] = lowerFret;
        frets[lowest] = null;
      }
    }
    return frets;
  };
}

function sortedTransientTimes(value: unknown, duration: number) {
  if (!Array.isArray(value) || value.length > 15000) return [];
  return value
    .filter(
      (time): time is number =>
        typeof time === "number" && time >= 0 && time < duration
    )
    .sort((a, b) => a - b)
    .filter(
      (time, index, all) => index === 0 || time - all[index - 1] >= 0.015
    );
}

function firstAtOrAfter(times: readonly number[], target: number) {
  let left = 0;
  let right = times.length;
  while (left < right) {
    const middle = Math.floor((left + right) / 2);
    if (times[middle] < target) left = middle + 1;
    else right = middle;
  }
  return left;
}

function measuredAt(
  times: readonly number[],
  target: number,
  tolerance: number
) {
  return times[firstAtOrAfter(times, target - tolerance)] <= target + tolerance;
}

function corroborateStrumAttacks(
  attacks: readonly number[],
  notes: readonly DetectedPitch[],
  stereoTransients: readonly number[],
  stereoNotes: readonly StereoGuitarNote[],
  sideTransients: readonly number[],
  sideNotes: readonly StereoGuitarNote[],
  step: number
) {
  if (stereoTransients.length < 8) return attacks;
  const guitarRange = ({ midi }: DetectedPitch) =>
    midi >= TAB_TUNING[0] && midi <= TAB_TUNING[5] + 12;
  const channels = [
    notes,
    stereoNotes.filter(({ onset }) => onset >= 0.48)
  ].map(indexedGuitarOnsets);
  const guitarNotes = channels
    .flatMap(({ times }) => times)
    .sort((a, b) => a - b);
  const sidePitchTimes = sideNotes
    .filter(guitarRange)
    .map(({ start }) => start);
  const sideIsInformative =
    sideTransients.length >= 8 &&
    stereoTransients.filter((time) =>
      measuredAt(sideTransients, time, step * 0.43)
    ).length >=
      0.7 * stereoTransients.length;
  const bassOnly = (time: number) => {
    const [mixed, stereo] = channels.map(({ pitches, times }) =>
      pitches.slice(
        firstAtOrAfter(times, time - 0.42 * step),
        firstAtOrAfter(times, time + 0.42 * step)
      )
    );
    // A delayed octave above the same low fundamental is evidence of the
    // bass harmonic developing, rather than a new multi-string guitar sweep.
    const fundamental = mixed.find(({ midi }) => midi <= 43);
    if (!fundamental || !stereo.some(({ midi }) => midi === fundamental.midi))
      return false;
    const octave = fundamental.midi + 12;
    return (
      mixed.some(
        (note) => note.midi === octave && note.start - fundamental.start >= 0.04
      ) &&
      [...mixed, ...stereo].every(
        ({ midi }) => midi === fundamental.midi || midi === octave
      )
    );
  };
  return attacks.filter((time) => {
    if (bassOnly(time)) return false;
    if (
      sideIsInformative &&
      !measuredAt(sideTransients, time, step * 0.43) &&
      !measuredAt(sidePitchTimes, time, step / 4)
    ) {
      const [mixed, panned] = channels.map(({ pitches, times }) =>
        pitches.slice(
          firstAtOrAfter(times, time - step / 4),
          firstAtOrAfter(times, time + step / 4)
        )
      );
      // An onset in the mix can be percussion or a split in a ringing note.
      // Use the side view as a veto only when it agrees on most attacks.
      if (
        !measuredAt(stereoTransients, time, step / 2) ||
        !panned.length ||
        [...mixed, ...panned].every(({ continuing }) => continuing)
      )
        return false;
    }
    const pitched =
      firstAtOrAfter(guitarNotes, time + step / 3) -
      firstAtOrAfter(guitarNotes, time - step / 3);
    if (pitched >= 2) return true;
    // A transient shared by the mix and the stereo channel may still be a
    // drum hit. Require either an onset on a guitar pitch or a recurring
    // stroke at this subdivision before assigning it a guitar fingering.
    const repeats = [-32, -16, -8, 8, 16, 32].filter((offset) =>
      measuredAt(attacks, time + offset * step, step / 4)
    );
    if (measuredAt(stereoTransients, time, step / 2))
      return pitched > 0 || repeats.length > 0;
    return repeats.length >= 2;
  });
}

function restoreRepeatedStrumAttacks(
  attacks: readonly number[],
  rawTimes: readonly number[],
  bass: readonly DetectedPitch[],
  step: number
) {
  const restored: number[] = [];
  let bassIndex = 0;
  for (let i = 1; i < attacks.length; i++) {
    const left = attacks[i - 1];
    const right = attacks[i];
    if (Math.abs(right - left - 2 * step) > 0.3 * step) continue;
    const time = (left + right) / 2;
    while (bassIndex < bass.length && bass[bassIndex].start < time) bassIndex++;
    const nearby = (steps: number) =>
      measuredAt(attacks, time + step * steps, 0.25 * step);
    if (!nearby(-8) || !nearby(-16)) continue;
    // Fill a single hole only where the same attack repeats. If there is no
    // acoustic attack near the grid, require repetition on both sides and
    // independent evidence of a new bass note before the next beat.
    if (
      measuredAt(rawTimes, time, 0.38 * step) ||
      (nearby(8) && nearby(16) && bass[bassIndex]?.start <= time + 2 * step)
    )
      restored.push(time);
  }
  return [...attacks, ...restored].sort((a, b) => a - b);
}

function bassVoicingAnchors(bass: DetectedPitch[], notes: DetectedPitch[]) {
  const guitar = notes
    .filter((note) => note.midi >= TAB_TUNING[0])
    .sort((a, b) => a.start - b.start);
  const latestEnd = Array<number>(12).fill(-Infinity);
  let next = 0;
  const stable: DetectedPitch[] = [];
  for (const note of bass.sort((a, b) => a.start - b.start)) {
    const previous = stable.at(-1);
    if (previous?.midi === note.midi && note.start <= previous.end + 0.035)
      previous.end = Math.max(previous.end, note.end);
    else stable.push({ ...note });
  }
  return stable.filter((anchor) => {
    if (anchor.end - anchor.start < 0.22) return false;
    const root = anchor.midi % 12;
    // Bass alone is ambiguous. Require support on the guitar near the attack.
    while (next < guitar.length && guitar[next].start <= anchor.start + 0.08) {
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

function anchoredStrumVoicings(
  segments: readonly ChordSegment[],
  anchors: readonly DetectedPitch[],
  notes: readonly DetectedPitch[],
  establishedTriads: ReadonlyMap<string, string>
) {
  const ordered = notes
    .filter(({ midi }) => midi >= TAB_TUNING[0])
    .sort((a, b) => a.start - b.start);
  const releasedAt = Array<number>(12).fill(-Infinity);
  const result: { start: number; end: number; chord: string }[] = [];
  let index = 0;
  let noteIndex = 0;
  for (const anchor of anchors) {
    while (
      index + 1 < segments.length &&
      segments[index + 1].start <= anchor.start
    )
      index++;
    while (
      noteIndex < ordered.length &&
      ordered[noteIndex].start < anchor.start
    ) {
      const note = ordered[noteIndex++];
      const pitch = note.midi % 12;
      releasedAt[pitch] = Math.max(releasedAt[pitch], note.end);
    }
    const segment = segments[index];
    if (
      !segment ||
      !/^[A-G]#?sus[24]$/.test(segment.chord) ||
      segment.confidence >= 0.55 ||
      anchor.start >= segment.end
    )
      continue;
    const root = pitchClasses.indexOf(segment.chord.replace(/sus[24]$/, ""));
    const bass = anchor.midi % 12;
    if (root < 0 || bass === root || bass === (root + 7) % 12) continue;
    const name = pitchClasses[bass];
    const known = establishedTriads.get(name);
    const chord = known ?? name + "5";
    const previous = result.at(-1);
    if (previous?.chord === chord && previous.end >= anchor.start - 0.06) {
      previous.end = Math.max(previous.end, anchor.end);
      continue;
    }
    // A renewed upper-string voicing can precede its bass note. Use a nearby
    // release of the old fifth only when the new fingering was heard elsewhere.
    const release = releasedAt[(root + 7) % 12];
    const start =
      known && release >= anchor.start - 0.32 && release < anchor.start
        ? Math.max(segment.start, release)
        : Math.max(segment.start, anchor.start - 0.05);
    result.push({
      chord,
      start: Math.max(start, previous?.end ?? 0),
      end: anchor.end
    });
  }
  let nextSegment = 0;
  for (const [index, voicing] of result.entries()) {
    while (
      nextSegment < segments.length &&
      segments[nextSegment].start <= voicing.end
    )
      nextSegment++;
    const crossing = segments[nextSegment - 1];
    if (
      crossing &&
      crossing.start > voicing.start &&
      crossing.confidence < 0.53 &&
      establishedTriads.get(voicing.chord.replace(/m$/, "")) === voicing.chord
    )
      voicing.end = Math.min(
        voicing.end + 0.16,
        crossing.end,
        result[index + 1]?.start ?? Infinity
      );
  }
  return result;
}

function confirmedThirdRuns(
  segments: readonly ChordSegment[],
  notes: readonly DetectedPitch[]
) {
  const byPitch = Array.from({ length: 12 }, (_, pitch) =>
    notes
      .filter((note) => note.midi % 12 === pitch)
      .sort((a, b) => a.start - b.start)
  );
  const starts = byPitch.map((pitch) => pitch.map(({ start }) => start));
  const result: { start: number; end: number; chord: string }[] = [];
  const onsetBetween = (pitch: number, from: number, to: number) =>
    firstAtOrAfter(starts[pitch], from) < firstAtOrAfter(starts[pitch], to);
  for (let i = 0; i < segments.length; i++) {
    const segment = segments[i];
    if (!/^[A-G]#?m?$/.test(segment.chord) || segment.confidence >= 0.53)
      continue;
    const root = segment.chord.replace(/m$/, "");
    const minor = segment.chord.endsWith("m");
    const other = root + (minor ? "" : "m");
    let last = i;
    while (
      last + 1 < segments.length &&
      segments[last + 1].chord === segment.chord &&
      Math.abs(segments[last].end - segments[last + 1].start) < 0.001 &&
      segments[last + 1].confidence < 0.53
    )
      last++;
    const end = segments[last].end;
    const earlier = segments[i - 1]?.chord === other;
    const later = segments[last + 1]?.chord === other;
    i = last;
    if (!earlier && !later) continue;
    const pitch = pitchClasses.indexOf(root);
    const proposedThird = (pitch + (minor ? 4 : 3)) % 12;
    const originalThird = (pitch + (minor ? 3 : 4)) % 12;
    const from = earlier ? segment.start : Math.max(segment.start, end - 0.7);
    const to = earlier ? Math.min(end, segment.start + 0.4) : end;
    for (
      let j = firstAtOrAfter(starts[proposedThird], from);
      j < byPitch[proposedThird].length && byPitch[proposedThird][j].start < to;
      j++
    ) {
      const note = byPitch[proposedThird][j];
      if (
        note.end - note.start < 0.13 ||
        onsetBetween(originalThird, note.start - 0.16, note.end) ||
        !onsetBetween((pitch + 7) % 12, note.start - 0.24, note.end)
      )
        continue;
      const low = byPitch[pitch]
        .slice(
          firstAtOrAfter(starts[pitch], note.start - 0.24),
          firstAtOrAfter(starts[pitch], note.start + 0.04)
        )
        .find(({ midi }) => midi <= 52);
      if (!low) continue;
      result.push({
        start: earlier
          ? segment.start
          : Math.max(segment.start, low.start - 0.09),
        end: earlier ? Math.min(end, note.end + 0.06) : end,
        chord: other
      });
      break;
    }
  }
  return result;
}

function recurringStrumVoicings(
  segments: readonly ChordSegment[],
  notes: readonly DetectedPitch[]
) {
  const result = new Map<number, string>();
  const groups: { root: string; first: number; last: number }[] = [];
  segments.forEach(({ chord }, index) => {
    const root = /^[A-G]#?/.exec(chord)?.[0] ?? "";
    const previous = groups.at(-1);
    if (previous?.root === root) previous.last = index;
    else groups.push({ root, first: index, last: index });
  });
  const examples = new Map<string, [major: number, minor: number]>();
  const wholeSong = new Map<string, [major: number, minor: number]>();
  const context = (index: number) => {
    const before = groups[index - 1]?.root;
    const current = groups[index]?.root;
    const after = groups[index + 1]?.root;
    return before && current && after ? [before, current, after].join("/") : "";
  };
  groups.forEach(({ root, first, last }, index) => {
    const key = context(index);
    if (!root) return;
    const counts = examples.get(key) ?? [0, 0];
    const seen = [false, false];
    for (let i = first; i <= last; i++) {
      const segment = segments[i];
      if (segment.confidence < 0.46 || segment.end - segment.start < 0.35)
        continue;
      if (segment.chord === root) seen[0] = true;
      if (segment.chord === root + "m") seen[1] = true;
    }
    if (seen[0] !== seen[1]) {
      const quality = seen[0] ? 0 : 1;
      counts[quality]++;
      const total = wholeSong.get(root) ?? [0, 0];
      total[quality]++;
      wholeSong.set(root, total);
    }
    if (key) examples.set(key, counts);
  });
  const establishedTriads = new Map<string, string>();
  for (const [root, [major, minor]] of wholeSong)
    if (Math.max(major, minor) >= 2 && Math.min(major, minor) === 0)
      establishedTriads.set(root, root + (minor ? "m" : ""));
  const ordered = [...notes].sort((a, b) => a.start - b.start);
  let next = 0;
  const lastEnd = Array<number>(12).fill(-Infinity);
  const lastStart = Array<number>(12).fill(-Infinity);
  groups.forEach(({ root, first, last }, index) => {
    const counts = examples.get(context(index));
    const pitch = pitchClasses.indexOf(root);
    if (pitch < 0) return;
    const recurring =
      counts && Math.max(...counts) >= 3 && Math.min(...counts) === 0;
    const known = establishedTriads.get(root);
    if (!recurring && !known) return;
    const minor =
      recurring && counts ? counts[1] > counts[0] : known?.endsWith("m");
    const wanted = (pitch + (minor ? 3 : 4)) % 12;
    const opposite = (pitch + (minor ? 4 : 3)) % 12;
    for (let i = first; i <= last; i++) {
      const segment = segments[i];
      const suffix = segment.chord.slice(root.length);
      const suspended = /^sus[24]$/.test(suffix);
      const conflictingExtension =
        recurring &&
        (minor ? /^(6|7|maj7|add9)$/ : /^m(6|7|add9)$/).test(suffix);
      if (
        segment.confidence >= 0.52 ||
        (!conflictingExtension && !(suspended && known))
      )
        continue;
      const end = Math.min(
        segment.start + (suspended ? 0.5 : 0.3),
        segment.end
      );
      while (next < ordered.length && ordered[next].start < end) {
        const note = ordered[next++];
        if (note.midi < TAB_TUNING[0]) continue;
        const pitchClass = note.midi % 12;
        lastEnd[pitchClass] = Math.max(lastEnd[pitchClass], note.end);
        lastStart[pitchClass] = note.start;
      }
      const suspension = (pitch + (suffix === "sus2" ? 2 : 5)) % 12;
      if (
        suspended &&
        known &&
        lastStart[suspension] < segment.start &&
        lastEnd[pitch] > segment.start + 0.1 &&
        lastEnd[(pitch + 7) % 12] > segment.start + 0.1 &&
        lastStart[opposite] < segment.start
      )
        result.set(i, known);
      if (
        conflictingExtension &&
        lastEnd[wanted] >= segment.start + 0.02 &&
        lastEnd[opposite] <= segment.start
      )
        result.set(i, root + (minor ? "m" : ""));
    }
  });
  return { recurringTriads: result, establishedTriads };
}

function corroboratedStrumTransitions(
  segments: readonly ChordSegment[],
  notes: readonly DetectedPitch[],
  stereo: readonly StereoGuitarNote[],
  recurringVoicings: ReadonlyMap<number, string>
) {
  if (!stereo.length) return [];
  const groups: {
    root: string;
    start: number;
    end: number;
    labels: Set<string>;
  }[] = [];
  segments.forEach((segment, index) => {
    const root = /^[A-G]#?/.exec(segment.chord)?.[0] ?? "";
    const previous = groups.at(-1);
    if (
      previous?.root === root &&
      Math.abs(previous.end - segment.start) < 0.001
    ) {
      previous.end = segment.end;
    } else {
      groups.push({
        root,
        start: segment.start,
        end: segment.end,
        labels: new Set()
      });
    }
    const corroborated = recurringVoicings.get(index);
    const label = corroborated ?? segment.chord;
    if (
      (corroborated || segment.confidence >= 0.46) &&
      segment.end - segment.start >= 0.35 &&
      (label === root || label === root + "m")
    )
      groups.at(-1)?.labels.add(label);
  });
  const progressions = new Map<string, Map<string, number>>();
  const earlierOffsets = new Map<string, { at: number; length: number }[]>();
  for (let i = 1; i < groups.length - 1; i++) {
    const [before, middle, after] = groups.slice(i - 1, i + 2);
    if (
      !before.root ||
      !middle.labels.size ||
      !after.root ||
      middle.end - middle.start > 2 ||
      Math.abs(before.end - middle.start) > 0.001 ||
      Math.abs(middle.end - after.start) > 0.001
    )
      continue;
    const key = before.root + "/" + after.root;
    const choices = progressions.get(key) ?? new Map<string, number>();
    for (const chord of middle.labels) {
      choices.set(chord, (choices.get(chord) ?? 0) + 1);
      const positionKey = key + "/" + chord;
      const offsets = earlierOffsets.get(positionKey) ?? [];
      offsets.push({ at: after.start, length: after.start - middle.start });
      earlierOffsets.set(positionKey, offsets);
    }
    progressions.set(key, choices);
  }
  const bass = notes
    .filter(({ midi }) => midi >= 40 && midi <= 47)
    .sort((a, b) => a.start - b.start);
  const support = stereo.filter(({ midi }) => midi <= 71);
  const result: { start: number; end: number; chord: string }[] = [];
  let bassIndex = 0;
  let stereoIndex = 0;
  for (let i = 1; i < groups.length; i++) {
    const before = groups[i - 1];
    const after = groups[i];
    if (
      !before.root ||
      !after.root ||
      Math.abs(before.end - after.start) > 0.001
    )
      continue;
    const choices = [
      ...(progressions.get(before.root + "/" + after.root) ?? [])
    ].filter(([, count]) => count >= 3);
    if (choices.length !== 1) continue;
    const chord = choices[0][0];
    const root = pitchClasses.indexOf(chord.replace(/m$/, ""));
    const lookback = Math.max(before.start + 0.3, before.end - 1.15);
    while (bassIndex < bass.length && bass[bassIndex].start < lookback)
      bassIndex++;
    while (
      stereoIndex < support.length &&
      support[stereoIndex].end < lookback - 0.12
    )
      stereoIndex++;
    for (
      let j = bassIndex;
      j < bass.length && bass[j].start < before.end - 0.3;
      j++
    ) {
      const attack = bass[j];
      if (attack.midi % 12 !== root || attack.end - attack.start < 0.12)
        continue;
      let agrees = false;
      let fifth = false;
      for (
        let k = stereoIndex;
        k < support.length && support[k].start < before.end;
        k++
      ) {
        const note = support[k];
        agrees ||=
          note.midi === attack.midi &&
          Math.abs(note.start - attack.start) <= 0.05 &&
          note.end >= attack.start + 0.08;
        fifth ||=
          note.midi % 12 === (root + 7) % 12 &&
          note.midi >= 48 &&
          note.start >= attack.start - 0.08 &&
          note.start <= attack.start + 0.3 &&
          note.end - note.start >= 0.12;
        if (agrees && fifth) break;
      }
      if (agrees && fifth) {
        const offsets = earlierOffsets.get(
          before.root + "/" + after.root + "/" + chord
        );
        const recent = offsets
          ?.filter(({ at }) => at < after.start && after.start - at <= 8)
          .at(-1);
        const expected = recent ? after.start - recent.length : attack.start;
        const start =
          expected <= attack.start && expected >= attack.start - 0.23
            ? expected
            : attack.start;
        result.push({ start, end: before.end, chord });
        break;
      }
    }
  }
  return result;
}

type StereoGuitarNote = DetectedPitch & { onset: number };

function stereoGuitarNotes(
  value: unknown,
  duration: number
): StereoGuitarNote[] {
  if (
    !record(value) ||
    value.noteEventsVersion !== 1 ||
    value.noteEventsTruncated === true ||
    !Array.isArray(value.noteEvents) ||
    value.noteEvents.length > 24000
  )
    return [];
  return value.noteEvents
    .flatMap((note) =>
      record(note) &&
      typeof note.start === "number" &&
      note.start >= 0 &&
      note.start < duration &&
      typeof note.midi === "number" &&
      note.midi >= TAB_TUNING[0] &&
      note.midi <= TAB_TUNING[5] + 12 &&
      typeof note.onsetEvidence === "number" &&
      note.onsetEvidence >= 0.35 &&
      note.onsetEvidence <= 1 &&
      typeof note.noteEvidence === "number" &&
      note.noteEvidence >= 0.4 &&
      note.noteEvidence <= 1
        ? [
            {
              start: note.start,
              end:
                typeof note.end === "number" &&
                note.end > note.start &&
                note.end <= duration + 0.001
                  ? note.end
                  : note.start,
              midi: note.midi,
              onset: note.onsetEvidence
            }
          ]
        : []
    )
    .sort((a, b) => a.start - b.start);
}

function pulseAlignedAttacks(
  times: readonly number[],
  step: number,
  guitarAttacks: readonly number[]
) {
  // Estimate phase locally so a transient can be accepted after a rest and
  // small changes in tempo do not invalidate the rest of the song.
  const radius = step * 32;
  const played: number[] = [];
  const unitPhase = (time: number) => {
    const radians = (2 * Math.PI * (time % step)) / step;
    return { real: Math.cos(radians), imaginary: Math.sin(radians) };
  };
  const phase = times.map(unitPhase);
  let left = 0;
  let right = 0;
  let real = 0;
  let imaginary = 0;
  const phaseAgreement = (
    time: number,
    phaseAtAttack: ReturnType<typeof unitPhase>
  ) => {
    while (times[right] <= time + radius) {
      real += phase[right].real;
      imaginary += phase[right++].imaginary;
    }
    while (times[left] < time - radius) {
      real -= phase[left].real;
      imaginary -= phase[left++].imaginary;
    }
    const support = right - left;
    const magnitude = Math.hypot(real, imaginary);
    return support >= 5 && magnitude >= 0.35 * support
      ? (real * phaseAtAttack.real + imaginary * phaseAtAttack.imaginary) /
          magnitude
      : -1;
  };
  for (const [index, time] of times.entries()) {
    if (
      phaseAgreement(time, phase[index]) >= 0 &&
      time - (played.at(-1) ?? -Infinity) >= step * 0.5
    )
      played.push(time);
  }
  // The secondary channel can supply a missed attack, but only on a stable
  // pulse and well away from an attack that has already been counted.
  left = 0;
  right = 0;
  real = 0;
  imaginary = 0;
  let alreadyPlayed = 0;
  const recovered: number[] = [];
  for (const time of guitarAttacks) {
    while (played[alreadyPlayed] < time - step * 0.65) alreadyPlayed++;
    if (
      played[alreadyPlayed] <= time + step * 0.65 ||
      time - (recovered.at(-1) ?? -Infinity) < step * 0.65 ||
      phaseAgreement(time, unitPhase(time)) < 0.5
    )
      continue;
    recovered.push(time);
  }
  return [...played, ...recovered].sort((a, b) => a - b);
}
