import { readGrid } from "./score-grid";
import { backgroundTurn } from "./cooperative-work";
import { TAB_MAX_BARS } from "./tablature";
import { chordPattern } from "./chord-theory";
import { allRhythms } from "./accompaniment-patterns.ts";
import { selectedChordShape } from "./acoustic-player";
import type { ChordSegment } from "./local-song-chords";
import type { LyricWord } from "./song-lyrics";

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
  pitches: number[];
  voicing?: { pitches: Record<string, number>; classes: number };
  root?: number;
}
const object = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const finite = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);

function noteAttacks(
  value: unknown,
  duration: number,
  maxAttackSpan = 0.045
): Attack[] {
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
  for (const note of notes) {
    const last = attacks[attacks.length - 1];
    if (last && note.time - last.time <= maxAttackSpan) {
      if (!last.pitches.includes(note.midi)) last.pitches.push(note.midi);
      last.weight = Math.max(last.weight, note.weight);
    } else {
      attacks.push({
        time: note.time,
        weight: note.weight,
        pitches: [note.midi]
      });
    }
  }
  return attacks;
}

// Boundary recovery only needs measured pitches. Resolve chord shapes
// separately for rhythm matching, where string assignments are used.
function attacksFrom(value: unknown, duration: number, maxAttackSpan = 0.045) {
  const attacks = noteAttacks(value, duration, maxAttackSpan);
  if (
    object(value) &&
    Array.isArray(value.segments) &&
    value.segments.length <= 15000
  ) {
    const segments = value.segments;
    const voicings = new Map<string, Attack["voicing"]>();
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
        segment.chord === "N" ||
        !chordPattern.test(segment.chord)
      )
        continue;
      if (!voicings.has(segment.chord)) {
        const shape = selectedChordShape(segment.chord);
        const notes = shape?.frets.flatMap((fret, string) =>
          fret === null ? [] : [{ string, midi: tuning[string] + fret }]
        );
        voicings.set(
          segment.chord,
          notes?.length ? chordVoicing(notes) : undefined
        );
      }
      attack.voicing = voicings.get(segment.chord);
      attack.root = chordRoot(segment.chord);
    }
  }
  return attacks;
}

const rootPitchClasses = [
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
function chordRoot(chord: string) {
  return rootPitchClasses.indexOf(chord.match(/^[A-G]#?/)?.[0] ?? "");
}

function recoverMaskedProgression(
  segments: ChordSegment[],
  attacks: Attack[],
  stereo: Attack[]
): ChordSegment[] {
  if (!stereo.length) return segments;
  const motifs = new Map<string, string[][]>();
  for (let index = 0; index + 3 < segments.length; index++) {
    const group = segments.slice(index, index + 4);
    const roots = group.map(({ chord }) => chordRoot(chord));
    if (
      roots.some((root) => root < 0) ||
      new Set(roots).size !== 4 ||
      !group[1].chord.endsWith("5") ||
      group
        .slice(1, 3)
        .some(({ start, end }) => end - start < 0.45 || end - start > 1.5)
    )
      continue;
    const key = roots.join("|");
    const matches = motifs.get(key) ?? [];
    matches.push(group.map(({ chord }) => chord));
    motifs.set(key, matches);
  }
  const bass = (attack: Attack, root: number, maxPitch: number) =>
    attack.pitches.some((pitch) => pitch <= maxPitch && pitch % 12 === root);
  const result: ChordSegment[] = [];
  for (const segment of segments) {
    const before = result.at(-1);
    const { start, end } = segment;
    if (
      !before ||
      Math.abs(before.end - start) > 0.001 ||
      segment.confidence >= 0.42 ||
      end - start < 2.2
    ) {
      result.push({ ...segment });
      continue;
    }
    let replacement: ChordSegment[] | undefined;
    for (const [key, labels] of motifs) {
      if (labels.length < 2) continue;
      const [priorRoot, firstRoot, secondRoot, lastRoot] = key
        .split("|")
        .map(Number);
      if (chordRoot(segment.chord) !== lastRoot) continue;
      const near = attackWindow(attacks, start - 0.24, end);
      const first = near.find(
        (attack) => attack.time <= start + 0.2 && bass(attack, firstRoot, 43)
      );
      const second =
        first &&
        near.find(
          (attack) =>
            attack.time >= first.time + 0.5 && bass(attack, secondRoot, 43)
        );
      const last =
        second &&
        near.find(
          (attack) =>
            attack.time >= second.time + 0.55 && bass(attack, lastRoot, 43)
        );
      if (!first || !second || !last || last.time - second.time > 1.3) continue;
      const sideFirst = stereo.find(
        (attack) =>
          Math.abs(attack.time - first.time) <= 0.14 &&
          bass(attack, firstRoot, 55)
      );
      const sideSecond = stereo.find(
        (attack) =>
          Math.abs(attack.time - second.time) <= 0.14 &&
          bass(attack, secondRoot, 55)
      );
      if (
        !sideFirst ||
        !sideSecond ||
        !stereo.some(
          (attack) =>
            attack.time >= start - 0.85 &&
            attack.time <= sideFirst.time - 0.16 &&
            bass(attack, priorRoot, 57)
        ) ||
        near.filter(
          (attack) =>
            attack.time >= first.time &&
            attack.time < second.time &&
            bass(attack, firstRoot, 43)
        ).length < 3 ||
        near.filter(
          (attack) =>
            attack.time >= second.time &&
            attack.time < last.time &&
            bass(attack, secondRoot, 43)
        ).length < 3
      )
        continue;
      const secondLabels = [...new Set(labels.map((row) => row[2]))];
      const supported = secondLabels.filter((label) => {
        if (!/^[A-G]#?m?$/.test(label)) return false;
        const third = label.endsWith("m") ? 3 : 4;
        return near.some(
          (attack) =>
            attack.time >= sideSecond.time - 0.06 &&
            attack.time < last.time &&
            attack.pitches.some(
              (pitch) => pitch % 12 === (secondRoot + third) % 12
            )
        );
      });
      if (supported.length !== 1 || sideFirst.time <= before.start + 0.45)
        continue;
      if (replacement) {
        replacement = undefined;
        break;
      }
      const firstTime = Math.min(first.time, sideFirst.time);
      const secondTime = Math.min(second.time, sideSecond.time);
      replacement = [
        { ...segment, start: firstTime, end: secondTime, chord: labels[0][1] },
        { ...segment, start: secondTime, end: last.time, chord: supported[0] },
        { ...segment, start: last.time }
      ];
      const priorPower = labels
        .map((row) => row[0])
        .find((label) => label.endsWith("5"));
      const priorBass = attackWindow(attacks, before.start, firstTime).filter(
        (attack) => bass(attack, priorRoot, 45)
      );
      const priorStart = priorBass[0]?.time;
      if (
        priorPower &&
        priorStart !== undefined &&
        chordRoot(before.chord) !== priorRoot &&
        priorStart - before.start >= 0.12 &&
        priorStart - before.start <= 0.45 &&
        firstTime - priorStart >= 0.55 &&
        priorBass.length >= 3
      ) {
        const priorStereo = attackWindow(stereo, priorStart, firstTime);
        const voiced = (interval: number) =>
          priorStereo.filter(({ pitches }) =>
            pitches.some((pitch) => pitch % 12 === (priorRoot + interval) % 12)
          ).length;
        if (voiced(0) >= 3 && voiced(7) >= 3 && voiced(3) + voiced(4) === 0)
          replacement.unshift({
            ...before,
            start: priorStart,
            end: firstTime,
            chord: priorPower,
            confidence: Math.min(before.confidence, 0.45),
            observedChord: before.chord,
            theoryAdjusted: true
          });
      }
    }
    if (replacement) {
      before.end = replacement[0].start;
      result.push(
        ...replacement.map((entry) => ({
          ...entry,
          ...(entry.chord === segment.chord || entry.theoryAdjusted
            ? {}
            : { observedChord: segment.chord, theoryAdjusted: true })
        }))
      );
    } else result.push({ ...segment });
  }
  return result;
}

/** Confirm skipped harmony against repeated transitions and pitched audio. */
export function recoverRecurringChordChanges(
  raw: unknown,
  segments: ChordSegment[],
  duration: number
): ChordSegment[] {
  const attacks = noteAttacks(raw, duration);
  if (!attacks.length) return segments;
  const stereo = object(raw) ? raw.stereoNoteEvidence : undefined;
  const stereoAttacks =
    object(stereo) && stereo.noteEventsTruncated !== true
      ? noteAttacks(stereo, duration)
      : [];
  segments = recoverMaskedProgression(segments, attacks, stereoAttacks);
  const recurring = new Map<string, Map<number, string[]>>();
  const recurringRoots = new Map<string, Map<number, string[]>>();
  for (let i = 1; i + 1 < segments.length; i++) {
    const [before, middle, after] = segments.slice(i - 1, i + 2);
    const root = chordRoot(middle.chord);
    if (
      root < 0 ||
      root === chordRoot(before.chord) ||
      root === chordRoot(after.chord) ||
      middle.end - middle.start < 0.35 ||
      middle.end - middle.start > 2 ||
      middle.confidence < 0.45 ||
      Math.abs(before.end - middle.start) > 0.001 ||
      Math.abs(middle.end - after.start) > 0.001
    )
      continue;
    const key = `${before.chord}|${after.chord}`;
    const choices = recurring.get(key) ?? new Map<number, string[]>();
    const labels = choices.get(root) ?? [];
    labels.push(middle.chord);
    choices.set(root, labels);
    recurring.set(key, choices);
    const rootPair = `${chordRoot(before.chord)}|${chordRoot(after.chord)}`;
    const roots = recurringRoots.get(rootPair) ?? new Map<number, string[]>();
    const rootLabels = roots.get(root) ?? [];
    rootLabels.push(middle.chord);
    roots.set(root, rootLabels);
    recurringRoots.set(rootPair, roots);
  }
  const result: ChordSegment[] = [];
  for (const [index, after] of segments.entries()) {
    const before = result.at(-1);
    const next = segments[index + 1];
    if (
      next &&
      stereoAttacks.length &&
      after.chord.endsWith("sus4") &&
      after.confidence < 0.55 &&
      after.end - after.start >= 1.3 &&
      Math.abs(after.end - next.start) < 0.001
    ) {
      const previousRoot = chordRoot(after.chord);
      const root = (previousRoot + 5) % 12;
      const labels = recurringRoots
        .get(`${previousRoot}|${chordRoot(next.chord)}`)
        ?.get(root);
      const powerChord = labels?.find((label) => label.endsWith("5"));
      if (
        powerChord &&
        (labels?.filter((label) => label === powerChord).length ?? 0) >= 2
      ) {
        const tail = attackWindow(
          stereoAttacks,
          after.end - 1.1,
          after.end
        ).filter(({ pitches }) =>
          pitches.some((pitch) => pitch <= 55 && pitch % 12 === root)
        );
        const start = tail[0]?.time;
        if (
          start !== undefined &&
          start >= after.start + 0.65 &&
          after.end - start >= 0.45 &&
          tail.length >= 3 &&
          tail.some(({ pitches }) =>
            pitches.some((pitch) => pitch % 12 === (root + 7) % 12)
          ) &&
          stereoAttacks.some(
            ({ time, pitches }) =>
              time >= after.start &&
              time <= start - 0.18 &&
              pitches.some(
                (pitch) => pitch <= 55 && pitch % 12 === previousRoot
              )
          )
        ) {
          result.push(
            { ...after, end: start },
            {
              ...after,
              start,
              chord: powerChord,
              confidence: Math.min(after.confidence, 0.45),
              observedChord: after.chord,
              theoryAdjusted: true
            }
          );
          continue;
        }
      }
    }
    if (
      before &&
      next &&
      after.chord === "N" &&
      after.end - after.start >= 0.35 &&
      after.end - after.start <= 2 &&
      before.chord !== "N" &&
      next.chord !== "N" &&
      Math.abs(before.end - after.start) <= 0.001 &&
      Math.abs(after.end - next.start) <= 0.001 &&
      object(raw) &&
      Array.isArray(raw.noteEvents)
    ) {
      const recurring = recurringRoots.get(
        `${chordRoot(before.chord)}|${chordRoot(next.chord)}`
      );
      const choices = [...(recurring ?? [])].filter(
        ([, labels]) => labels.length >= 3
      );
      if (choices.length === 1) {
        const [root, labels] = choices[0];
        const powerChord = labels.find((label) => label.endsWith("5"));
        const rootPulses = attackWindow(
          attacks,
          after.start - 0.06,
          after.end
        ).filter(({ pitches }) =>
          pitches.some((pitch) => pitch <= 52 && pitch % 12 === root)
        );
        const sustainedFifth = raw.noteEvents.some(
          (note) =>
            note.midi % 12 === (root + 7) % 12 &&
            note.noteEvidence >= 0.45 &&
            Math.min(note.end, after.end) - Math.max(note.start, after.start) >=
              0.25
        );
        const bass = rootPulses.filter(({ pitches }) =>
          pitches.some((pitch) => pitch <= 43 && pitch % 12 === root)
        );
        const onset = bass[0]?.time;
        if (
          powerChord &&
          onset !== undefined &&
          onset > after.start + 0.12 &&
          after.end - onset >= 0.4 &&
          bass.length >= 2 &&
          stereoAttacks.some(
            ({ time, pitches }) =>
              Math.abs(time - onset) <= 0.08 &&
              pitches.some((pitch) => pitch % 12 === root)
          )
        ) {
          result.push(
            { ...after, end: onset },
            {
              ...after,
              start: onset,
              chord: powerChord,
              confidence: Math.min(before.confidence, next.confidence, 0.45),
              observedChord: "N",
              theoryAdjusted: true
            }
          );
          continue;
        }
        if (powerChord && rootPulses.length >= 3 && sustainedFifth) {
          result.push({
            ...after,
            chord: powerChord,
            confidence: Math.min(before.confidence, next.confidence, 0.45),
            observedChord: "N",
            theoryAdjusted: true
          });
          continue;
        }
      }
    }
    if (
      !before ||
      after.confidence >= 0.55 ||
      Math.abs(before.end - after.start) > 0.001 ||
      after.end - after.start < 0.65
    ) {
      result.push({ ...after });
      continue;
    }
    const options = recurring.get(`${before.chord}|${after.chord}`);
    const confirmed = [...(options ?? [])].filter(
      ([, labels]) => labels.length >= 3
    );
    const [root, labels] = confirmed[0] ?? [-1, []];
    const label = labels.find((chord) => /^[A-G]#?m?$/.test(chord));
    if (confirmed.length !== 1 || !label) {
      result.push({ ...after });
      continue;
    }
    const incoming = chordRoot(after.chord);
    const lowRoot = (attack: Attack, pitchClass: number) =>
      attack.pitches.some((pitch) => pitch <= 55 && pitch % 12 === pitchClass);
    const fifth = (root + 7) % 12;
    // The final confirmation can fall exactly on the inclusive upper limit.
    const nearby = attacks.slice(
      firstAttackAt(attacks, after.start - 0.1),
      firstAttackAt(attacks, after.end + 0.02, true)
    );
    const start = nearby.find(
      ({ time, weight, pitches }) =>
        time > before.start + 0.1 &&
        time <= after.start + 0.35 &&
        weight >= 0.65 &&
        pitches.some((pitch) => pitch <= 55 && pitch % 12 === root)
    );
    const end =
      start &&
      nearby.find(
        (attack) =>
          attack.time >= start.time + 0.45 &&
          attack.time <= Math.min(after.end + 0.02, start.time + 1.5) &&
          lowRoot(attack, incoming) &&
          attack.pitches.some((pitch) =>
            [3, 4, 7].includes((pitch - incoming + 120) % 12)
          )
      );
    if (
      !start ||
      !end ||
      !nearby.some(
        ({ time, pitches }) =>
          time >= start.time &&
          time < end.time &&
          pitches.some((pitch) => pitch % 12 === fifth)
      )
    ) {
      result.push({ ...after });
      continue;
    }
    const boundary = Math.min(end.time, after.end);
    before.end = start.time;
    result.push({
      start: start.time,
      end: boundary,
      chord: label,
      confidence: Math.min(after.confidence, 0.45),
      observedChord: after.chord,
      theoryAdjusted: true
    });
    if (boundary < after.end - 0.001)
      result.push({ ...after, start: boundary });
  }
  const panned = object(raw) ? raw.pannedChannelNoteEvidence : undefined;
  if (object(panned) && panned.noteEventsTruncated !== true)
    advanceLateChordChanges(
      result,
      noteAttacks(panned, duration, 0),
      stereoAttacks
    );
  return result;
}

function advanceLateChordChanges(
  segments: ChordSegment[],
  panned: Attack[],
  side: Attack[]
) {
  if (!panned.length || !side.length) return;
  const rootAttacks = (
    channel: Attack[],
    root: number,
    from: number,
    to: number
  ) =>
    attackWindow(channel, from, to).filter(
      ({ weight, pitches }) =>
        weight >= 0.52 &&
        pitches.some(
          (pitch) => pitch >= 40 && pitch <= 55 && pitch % 12 === root
        )
    );
  for (let i = 1; i < segments.length; i++) {
    const before = segments[i - 1];
    const after = segments[i];
    const incoming = chordRoot(after.chord);
    const outgoing = chordRoot(before.chord);
    if (
      incoming < 0 ||
      outgoing < 0 ||
      incoming === outgoing ||
      Math.abs(after.start - before.end) > 0.001 ||
      after.start - before.start < 1.7 ||
      after.end - after.start > 0.6 ||
      after.confidence > 0.55
    )
      continue;
    const earliest = Math.max(before.start + 0.55, after.start - 1.15);
    const support = rootAttacks(side, incoming, earliest, after.start + 0.04);
    const pannedRoots = rootAttacks(
      panned,
      incoming,
      earliest,
      after.start - 0.22
    );
    for (const attack of pannedRoots) {
      const match = support.find(
        ({ time }) => Math.abs(time - attack.time) < 0.11
      );
      if (
        !match ||
        !support.some(({ time }) => time > attack.time + 0.14) ||
        rootAttacks(panned, outgoing, attack.time + 0.05, after.start).length
      )
        continue;
      // The shorter chord was detected late. Move its boundary to the first
      // low note both guitar views agree on, leaving the chord label intact.
      const start = Math.min(attack.time, match.time);
      before.end = start;
      after.start = start;
      break;
    }
  }
}

/** Resolve precise harmonic attacks separately from the lyric timestamps. */
export function refineChordChangesNearEstimatedWords(
  raw: unknown,
  segments: ChordSegment[],
  words: readonly LyricWord[],
  duration: number
): ChordSegment[] {
  const estimated = words.filter((word) => word.timingEstimated);
  if (!estimated.length) return segments;
  const attacks = noteAttacks(raw, duration);
  if (!attacks.length) return segments;
  const result = segments.map((segment) => ({ ...segment }));
  for (let index = 1; index < result.length; index++) {
    const before = result[index - 1];
    const after = result[index];
    const incoming = chordRoot(after.chord);
    const outgoing = chordRoot(before.chord);
    const boundary = after.start;
    if (
      incoming < 0 ||
      outgoing < 0 ||
      incoming === outgoing ||
      Math.abs(before.end - boundary) > 0.001 ||
      !estimated.some(
        (word) => word.start - 0.35 <= boundary && word.end + 0.35 >= boundary
      )
    )
      continue;
    const third = after.chord.includes("sus2")
      ? 2
      : after.chord.includes("sus4")
        ? 5
        : /[A-G]#?(?:m(?!aj)|dim)/.test(after.chord)
          ? 3
          : 4;
    const fifth = after.chord.includes("aug")
      ? 8
      : after.chord.includes("dim")
        ? 6
        : 7;
    const candidates = attacks.filter(
      ({ time, weight, pitches }) =>
        Math.abs(time - boundary) <= 0.33 &&
        time - before.start >= 0.16 &&
        after.end - time >= 0.16 &&
        weight >= 0.65 &&
        Math.min(...pitches) <= 55 &&
        Math.min(...pitches) % 12 === incoming &&
        pitches.some((midi) => [third, fifth].includes((midi - incoming) % 12))
    );
    if (candidates.length !== 1) continue;
    const [{ time }] = candidates;
    before.end = time;
    after.start = time;
  }
  return result;
}

// All attacks of a chord use the same strings, basses and pitch classes.
function chordVoicing(notes: { string: number; midi: number }[]) {
  const bass = notes.reduce((a, b) => (a.midi < b.midi ? a : b));
  const alternate =
    notes.find((n) => n.string === 2 && n !== bass) ??
    notes.find((n) => n.string <= 2 && n !== bass) ??
    bass;
  const pitches: Record<string, number> = { B: bass.midi, A: alternate.midi };
  let classes = 0;
  for (const { string, midi } of notes) {
    pitches[6 - string] = midi;
    classes |= 1 << (midi % 12);
  }
  return { pitches, classes };
}

function pitchMatch(attack: Attack, midi: number | undefined): number {
  if (midi === undefined || attack.pitches.length > 2) return 0;
  let score = 0;
  for (const pitch of attack.pitches) {
    if (pitch === midi) return 1;
    if (Math.abs(pitch - midi) === 12) score = 0.35;
  }
  return score;
}

type Candidate = AccompanimentSection & { score: number; chordFit: number };

// All attack streams are time-sorted by noteAttacks. Include the start
// of the window and leave attacks on its end for the following window.
function firstAttackAt(attacks: Attack[], time: number, skipEqual = false) {
  let low = 0,
    high = attacks.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    const at = attacks[middle].time;
    if (at < time || (skipEqual && at === time)) low = middle + 1;
    else high = middle;
  }
  return low;
}

function attackWindow(attacks: Attack[], start: number, end: number) {
  return attacks.slice(
    firstAttackAt(attacks, start),
    firstAttackAt(attacks, end)
  );
}

const rhythmTemplates = new Map(
  allRhythms.map((preset) => {
    const mask = [...preset.pattern].map((symbol) => symbol !== "-");
    const sameDivision = allRhythms.filter(
      (other) => other.division === preset.division
    );
    return [
      preset,
      {
        mask,
        density: mask.filter(Boolean).length / mask.length,
        phases: Math.max(
          ...sameDivision.map((other) => other.pattern.length * 4)
        ),
        pickingPhases: Math.max(
          0,
          ...sameDivision
            .filter((other) => other.id.startsWith("pick-"))
            .map((other) => other.pattern.length * 4)
        )
      }
    ] as const;
  })
);

// Later phases can only lose slots. Pack their exact ranges together
// without rounding the time comparisons at the window boundary.
function phaseGrids(span: number, step: number, phases: number) {
  let slots = 0;
  while (slots * step < span) slots++;
  const offsets = [0];
  for (let i = 0; i < phases; i++) {
    const phase = (i * step) / 4;
    while (slots && phase + (slots - 1) * step >= span) slots--;
    offsets.push(offsets[i] + slots);
  }
  const size = offsets[phases];
  return {
    offsets,
    observed: 0,
    support: new Float64Array(size),
    chords: new Float32Array(size),
    strongest: new Uint16Array(size)
  };
}

function observePhase(
  grid: ReturnType<typeof phaseGrids>,
  offset: number,
  attacks: Attack[],
  chordAttacks: boolean[],
  start: number,
  step: number,
  phase: number
) {
  const { support, chords, strongest } = grid;
  const base = grid.offsets[offset];
  const slots = grid.offsets[offset + 1] - base;
  const tolerance = Math.min(0.1, step * 0.32);
  for (let attackIndex = 0; attackIndex < attacks.length; attackIndex++) {
    const attack = attacks[attackIndex];
    const position = (attack.time - start - phase) / step;
    const slot = Math.round(position);
    const error = Math.abs(position - slot) * step;
    if (slot < 0 || slot >= slots || error > tolerance) continue;
    const index = base + slot;
    const weight = attack.weight * (1 - (0.5 * error) / tolerance);
    if (chordAttacks[attackIndex])
      chords[index] = Math.max(chords[index], weight);
    // The evidence grid uses float32; retain the original weight for pitch scoring.
    if (weight > Math.fround(support[index])) {
      support[index] = weight;
      strongest[index] = attackIndex;
    }
  }
  grid.observed = offset + 1;
}

function choose(
  attacks: Attack[],
  start: number,
  end: number,
  tempo: number,
  partialStrum?: string | true
): Candidate[] {
  const local = attackWindow(attacks, start, end);
  if (local.length < 4) return [];
  // Missing model notes are NOT evidence of fingerpicking. Only positive
  // harmonic clusters support strumming; picking needs a repeating pitch order.
  const chordAttacks = local.map((attack) => {
    if (!attack.voicing || attack.pitches.length < 2) return false;
    let classes = 0,
      count = 0;
    for (const pitch of attack.pitches) {
      const bit = 1 << (pitch % 12);
      if (bit & attack.voicing.classes && !(bit & classes)) {
        classes |= bit;
        count++;
      }
    }
    // Distorted guitar often plays a root/fifth power chord. Repeated
    // octaves of a single bass note still count as only one pitch class.
    const root = attack.root ?? -1;
    return (
      count >= (partialStrum ? 2 : 3) ||
      (root >= 0 &&
        !!(classes & (1 << root)) &&
        !!(classes & (1 << ((root + 7) % 12))))
    );
  });
  const stacked = chordAttacks.filter(Boolean).length / local.length;
  const chordWeight = local.reduce(
    (sum, attack, index) => sum + (chordAttacks[index] ? attack.weight : 0),
    0
  );
  const total = local.reduce((sum, attack) => sum + attack.weight, 0);
  const pitchScores = new Map<string, number[]>();
  const grids = new Map<number, ReturnType<typeof phaseGrids>>();
  const candidates: Candidate[] = [];
  const skipStrum = stacked < 0.12 || local.length * stacked < 5;
  // Without a pitch score every picking phase fails the sequence lift check.
  const skipPicking = !local.some(
    (attack) => attack.voicing && attack.pitches.length <= 2
  );
  for (const preset of allRhythms) {
    const { mask, density, phases, pickingPhases } =
      rhythmTemplates.get(preset)!;
    let winner: Candidate | undefined;
    const kind = preset.id.startsWith("pick-") ? "picking" : "strum";
    if (
      partialStrum &&
      (kind !== "strum" ||
        (typeof partialStrum === "string" && preset.id !== partialStrum))
    )
      continue;
    if (kind === "strum" && skipStrum) continue;
    if (kind === "picking" && skipPicking) continue;
    const step = 60 / tempo / preset.division;
    const cycle = step * preset.pattern.length;
    // Picking patterns frequently share the same string symbols. Their pitch
    // evidence depends on the attack and symbol, never on the preset or phase.
    const pitchForPosition =
      kind === "picking"
        ? [...preset.pattern].map((symbol) => {
            let scores = pitchScores.get(symbol);
            if (!scores) {
              scores = local.map((attack) =>
                pitchMatch(attack, attack.voicing?.pitches[symbol])
              );
              pitchScores.set(symbol, scores);
            }
            return scores;
          })
        : undefined;
    const hitPositions = pitchForPosition?.filter((_, index) => mask[index]);
    const pitchBaseline = hitPositions?.length
      ? local.map(
          (_, index) =>
            hitPositions.reduce((sum, scores) => sum + scores[index], 0) /
            hitPositions.length
        )
      : undefined;
    let grid = grids.get(step);
    if (!grid) {
      grid = phaseGrids(
        end - start,
        step,
        typeof partialStrum === "string"
          ? preset.pattern.length * 4
          : skipStrum
            ? pickingPhases
            : phases
      );
      grids.set(step, grid);
    }
    const subdivisions = new Float32Array(
      kind === "strum" && preset.division > 2
        ? preset.division === 4
          ? 2
          : 3
        : 1
    );
    for (let offset = 0; offset < preset.pattern.length * 4; offset++) {
      const phase = (offset * step) / 4;
      const base = grid.offsets[offset];
      const slots = grid.offsets[offset + 1] - base;
      if (offset >= grid.observed)
        observePhase(grid, offset, local, chordAttacks, start, step, phase);
      subdivisions.fill(0);
      let expected = 0,
        supported = 0,
        matchedPitch = 0,
        chancePitch = 0,
        restSlots = 0,
        restSupport = 0,
        chordSupport = 0;
      for (let i = 0; i < slots; i++) {
        const weight = grid.support[base + i];
        const observed = Math.fround(weight);
        const position = i % mask.length;
        if (mask[position]) {
          expected++;
          supported += observed;
          if (subdivisions.length > 1)
            subdivisions[i % subdivisions.length] += observed;
          chordSupport += grid.chords[base + i];
          if (weight && pitchForPosition && pitchBaseline) {
            const attack = grid.strongest[base + i];
            matchedPitch += Math.fround(
              weight * pitchForPosition[position][attack]
            );
            chancePitch += Math.fround(weight * pitchBaseline[attack]);
          }
        } else {
          restSlots++;
          restSupport += observed;
        }
      }
      const matched = supported;
      // A finer preset needs attacks on more than one subdivision lane.
      // Otherwise an eighth-note pulse can appear to support a gallop just
      // because both put attacks on the same eighths.
      if (
        subdivisions.length > 1 &&
        matched -
          Math.max(subdivisions[0], subdivisions[1], subdivisions[2] ?? 0) <
          Math.max(1.1, matched * 0.12)
      )
        continue;
      const precision = matched / Math.max(0.001, total);
      const recall = supported / Math.max(1, expected);
      const fit =
        (2 * precision * recall) / Math.max(0.001, precision + recall);
      // A repeated melody on one pitch has zero sequence lift. Dense timing
      // alone can no longer award a bonus to every picking preset; their actual
      // bass/string order must beat the same pitches in an unrelated order.
      const sequenceLift =
        (matchedPitch - chancePitch) / Math.max(0.001, matched);
      if (
        kind === "picking" &&
        (sequenceLift < 0.045 || matchedPitch / Math.max(0.001, matched) < 0.4)
      )
        continue;
      // A preset with rests should benefit when the recorded attacks
      // actually avoid those slots, especially in syncopated passages.
      const contrast = restSlots
        ? Math.max(0, recall - restSupport / restSlots)
        : 0;
      // Judge chord attacks against both the strokes and rests. A sparse
      // preset should not win merely by putting several attacks on a beat.
      const chordFit =
        (2 * chordSupport) / Math.max(0.001, chordWeight + expected);
      const score =
        fit +
        (kind === "strum" ? 0.1 * contrast + 0.25 * chordFit : 0) -
        0.06 * density +
        (kind === "picking" ? 0.5 * (sequenceLift - 0.1) : 0.12 * stacked);
      if (!winner || score > winner.score + 1e-9) {
        winner = {
          score,
          chordFit,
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
    const { start, end, preset, kind, fit, phase } = rows[row][index];
    path.push({ start, end, preset, kind, fit, phase });
    index = parents[row][index];
  }
  return path.reverse();
}

/** Require repeatable support among windows with chord attacks. Picking
 * windows do not count against a strum heard elsewhere in the song. */
function approximateStrum(rows: Candidate[][]): string | undefined {
  const usable = rows
    .map((row) => row.filter((candidate) => candidate.kind === "strum"))
    .filter((row) => row.some((candidate) => candidate.fit >= 0.34));
  if (usable.length < 3) return;
  const scores = new Map<string, { sum: number; support: number }>();
  for (const strums of usable) {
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

type AnalysisWindow = {
  start: number;
  end: number;
  tempo: number;
  middle?: number;
  change?: boolean;
};

// Keep the pickup with the opening phrase. Each later change of meter or
// sustained tempo starts a fresh window. Measure the local quarter pulse
// from the complete grid even when the file cuts off during the final bar.
function measuredWindows(value: unknown, duration: number, lastAttack: number) {
  const grid = object(value) && readGrid(value.bars, TAB_MAX_BARS);
  if (!grid || grid.at(-1)!.beats.at(-1)! <= lastAttack) return;
  const bars = grid.filter((bar) => bar.beats[0] < duration);
  if (!bars.length) return;
  const windows: AnalysisWindow[] = [];
  const bpm = bars.map(
    ({ beats, denominator }) =>
      (240 * (beats.length - 1)) / (denominator * (beats.at(-1)! - beats[0]))
  );
  if (bpm.some((n) => n < 15 || n > 600)) return;
  for (let first = 0; first < bars.length; ) {
    const bar = bars[first];
    let next = first,
      quarters = 0;
    const changed = (i: number, j: number) =>
      bars[i].numerator !== bars[j].numerator ||
      bars[i].denominator !== bars[j].denominator ||
      Math.abs(bpm[i] / bpm[j] - 1) > 0.08;
    while (
      next < bars.length &&
      next - first < (bar.pickup ? 5 : 4) &&
      !changed(next, first)
    ) {
      const { beats, denominator } = bars[next++];
      quarters += (4 * (beats.length - 1)) / denominator;
    }
    const start = bar.beats[0],
      end = bars[next - 1].beats.at(-1)!;
    windows.push({
      start,
      end: Math.min(end, duration),
      tempo: (60 * quarters) / (end - start),
      middle:
        next - first > 1
          ? bars[Math.floor((first + next) / 2)].beats[0]
          : undefined,
      change: first > 0 && changed(first, first - 1)
    });
    first = next;
  }
  return windows;
}

const minimumAttacks = 8;

function* accompanimentWork(
  value: unknown,
  duration: number
): Generator<void, SongAccompaniment | undefined> {
  if (
    !object(value) ||
    !finite(duration) ||
    duration < 1 ||
    duration > 900 ||
    !finite(value.tempo) ||
    value.tempo < 30 ||
    value.tempo > 300 ||
    value.noteEventsTruncated === true
  )
    return;
  const tempo = value.tempo;
  const attacks = attacksFrom(value, duration);
  if (attacks.length < minimumAttacks) return;
  const measured = measuredWindows(
    value.rhythmGrid,
    duration,
    attacks.at(-1)!.time
  );
  if (!measured && (duration < 8 || tempo < 40 || tempo > 200)) return;
  const ranges: AnalysisWindow[] = measured ?? [];
  if (!measured) {
    // Preserve the windowing and half-window recovery of older analyses.
    const window = Math.max(8, (16 * 60) / tempo);
    for (let start = 0; start < duration; start += window) {
      const end = Math.min(start + window, duration);
      ranges.push({
        start,
        end,
        tempo,
        middle: end - start >= window * 0.95 ? (start + end) / 2 : undefined
      });
    }
  }
  const changes = new Set(ranges.filter((r) => r.change).map((r) => r.start));
  const sections: AccompanimentSection[] = [];
  const rows: Candidate[][] = [];
  let passage: Candidate[][] = [];
  const windows: AccompanimentSection[] = [];
  for (const { start, end, tempo } of ranges) {
    rows.push(choose(attacks, start, end, tempo));
    yield;
  }
  const stereo = value.stereoNoteEvidence;
  const stereoAttacks =
    object(stereo) && stereo.noteEventsTruncated !== true
      ? attacksFrom({ ...stereo, segments: value.segments }, duration)
      : [];
  const stereoRows: (Candidate | undefined)[] = [];
  const stereoAlternates: Candidate[][] = [];
  const stereoSupport = new Map<string, number>();
  if (stereoAttacks.length >= 8) {
    const fineStrums = new Set(
      allRhythms.filter((preset) => preset.division === 4).map(({ id }) => id)
    );
    for (const [index, row] of rows.entries()) {
      const { start, end, tempo } = ranges[index];
      const ranked = choose(stereoAttacks, start, end, tempo, true).sort(
        (a, b) => b.score - a.score
      );
      const best = ranked[0];
      stereoAlternates.push(ranked);
      if (
        best &&
        fineStrums.has(best.preset) &&
        best.fit >= 0.4 &&
        best.chordFit >= 0.2
      ) {
        const confirmed = row.some(
          (candidate) =>
            candidate.preset === best.preset && candidate.chordFit >= 0.15
        );
        if (confirmed) {
          stereoSupport.set(
            best.preset,
            (stereoSupport.get(best.preset) ?? 0) + 1
          );
        }
        // Two compatible notes can confirm a masked stroke after the
        // pattern has already been established by full chord attacks.
        if (
          confirmed ||
          choose(attacks, start, best.end, tempo, best.preset).some(
            (candidate) => candidate.chordFit >= 0.2 && candidate.fit >= 0.3
          )
        )
          stereoRows[index] = best;
      }
      yield;
    }
    // A masked part of a continuous passage can favor percussion in the
    // mixed score. Bridge only a short gap bounded by the same supported
    // pattern, with independent harmonic evidence inside every window.
    for (let index = 1; index + 1 < rows.length; index++) {
      if (stereoRows[index]) continue;
      const previous = stereoRows[index - 1];
      const next = stereoRows[index + 1] ?? stereoRows[index + 2];
      if (
        !previous ||
        previous.preset !== next?.preset ||
        (stereoSupport.get(previous.preset) ?? 0) < 3
      )
        continue;
      const ranked = stereoAlternates[index];
      const candidate = ranked.find(
        (item) =>
          item.preset === previous.preset &&
          ranked[0].score - item.score <= 0.06 &&
          item.fit >= 0.4 &&
          item.chordFit >= 0.4
      );
      if (
        candidate &&
        choose(
          attacks,
          candidate.start,
          candidate.end,
          ranges[index].tempo,
          candidate.preset
        ).some((item) => item.fit >= 0.3 && item.chordFit >= 0.16)
      )
        stereoRows[index] = candidate;
      yield;
    }
  }
  let fallback = approximateStrum(rows);
  if (!fallback) {
    // The same chord shape can be partly masked in several sections. Assess
    // those sections together before accepting any recurring strum.
    const partialRows: Candidate[][] = [];
    for (const { start, end, tempo } of ranges) {
      partialRows.push(
        choose(attacks, start, end, tempo, true).filter(
          (candidate) => candidate.chordFit >= 0.15
        )
      );
      yield;
    }
    fallback = approximateStrum(partialRows);
  }
  const reliableRows = rows.map((row) => {
    const harmonic = row
      .filter(
        (candidate) =>
          candidate.kind === "strum" &&
          candidate.fit >= 0.45 &&
          candidate.chordFit >= 0.24 &&
          candidate.score >= 0.63
      )
      .sort((a, b) => b.score - a.score);
    const preferred = harmonic[0];
    // A chord-based pattern with consistent rests can be more faithful than
    // a denser preset whose raw fit includes percussion or sung note onsets.
    return preferred
      ? harmonic.filter(
          (candidate) => preferred.score - candidate.score <= 0.045
        )
      : row.filter((candidate) => candidate.fit >= 0.56);
  });
  let wideAttacks: Attack[] | undefined;
  for (const [index, row] of rows.entries()) {
    const { start, end, tempo, middle, change } = ranges[index];
    if (change) {
      windows.push(...stablePassage(passage));
      passage = [];
    }
    const reliable = reliableRows[index];
    const neighbors = [
      ...(reliableRows[index - 1] ?? []),
      ...(reliableRows[index + 1] ?? [])
    ].filter((candidate) => candidate.kind === "picking");
    const bestNeighborPicking = Math.max(
      ...neighbors.map((candidate) => candidate.score)
    );
    const picking = row.filter((candidate) => candidate.kind === "picking");
    const bestPicking = Math.max(
      ...picking.map((candidate) => candidate.score)
    );
    const continuedPicking = picking.filter(
      (candidate) =>
        candidate.fit >= 0.45 &&
        bestPicking - candidate.score <= 0.08 &&
        neighbors.some(
          (neighbor) =>
            neighbor.score === bestNeighborPicking &&
            neighbor.preset === candidate.preset
        )
    );
    const approximate = row.find((candidate) => candidate.preset === fallback);
    const stereoStrum = stereoRows[index];
    if (
      stereoStrum &&
      (stereoSupport.get(stereoStrum.preset) ?? 0) >= 3 &&
      !reliable.some((candidate) => candidate.kind === "picking") &&
      !continuedPicking.length
    )
      passage.push([stereoStrum]);
    else if (reliable.length) passage.push(reliable);
    else if (continuedPicking.length) passage.push(continuedPicking);
    else if (
      approximate &&
      approximate.fit >= 0.27 &&
      approximate.chordFit >= 0.15
    )
      passage.push([approximate]);
    else {
      // A separated or masked guitar can leave just two notes of a stroke.
      // Use dyads only to corroborate a strum already established elsewhere;
      // they cannot establish a new pattern or replace a picking passage.
      const recover = (from: number, to: number) =>
        choose(attacks, from, to, tempo, fallback).find(
          (candidate) => candidate.fit >= 0.34 && candidate.chordFit >= 0.18
        );
      let partial = fallback && !approximate ? recover(start, end) : undefined;
      if (
        !partial &&
        fallback &&
        !picking.some((candidate) => candidate.fit >= 0.45)
      ) {
        const stereoMatch = stereoAlternates[index]?.find(
          (candidate) =>
            candidate.preset === fallback &&
            candidate.fit >= 0.39 &&
            candidate.chordFit >= 0.17
        );
        if (stereoMatch) {
          // A familiar strum can be locally masked in both versions. Fill
          // the gap only when the mixed and stereo signals agree.
          partial = choose(attacks, start, end, tempo, fallback).find(
            (candidate) =>
              candidate.fit >= 0.35 &&
              candidate.chordFit >= (stereoMatch.chordFit >= 0.27 ? 0.15 : 0.17)
          );
        }
        if (!partial) {
          // A slower sweep can span more time than the grouping used for
          // picking. Only use that evidence to fill gaps in an established strum.
          wideAttacks ??= attacksFrom(value, duration, 0.065);
          partial = choose(wideAttacks, start, end, tempo, fallback).find(
            (candidate) => candidate.fit >= 0.4 && candidate.chordFit >= 0.19
          );
        }
      }
      if (partial) passage.push([partial]);
      else if (fallback && middle !== undefined) {
        // Split measured passages only at an actual bar boundary.
        const adjacent = (offset: number) =>
          stereoRows[index + offset]?.preset === fallback ||
          reliableRows[index + offset]?.some(
            (candidate) => candidate.preset === fallback
          ) ||
          rows[index + offset]?.some(
            (candidate) =>
              candidate.preset === fallback &&
              candidate.fit >= 0.37 &&
              candidate.chordFit >= 0.15
          ) ||
          stereoAlternates[index + offset]?.some(
            (candidate) =>
              candidate.preset === fallback &&
              candidate.fit >= 0.39 &&
              candidate.chordFit >= 0.17
          );
        const recoverSide = (from: number, to: number, offset: number) => {
          if (
            stereoAttacks.length < 8 ||
            !adjacent(offset) ||
            picking.some((candidate) => candidate.fit >= 0.45)
          )
            return;
          const candidates = choose(stereoAttacks, from, to, tempo, true);
          const best = Math.max(
            ...candidates.map((candidate) => candidate.score)
          );
          return candidates.find(
            (candidate) =>
              candidate.preset === fallback &&
              candidate.fit >= 0.38 &&
              candidate.chordFit >= 0.23 &&
              best - candidate.score <= 0.045
          );
        };
        for (const candidate of [
          recover(start, middle) ?? recoverSide(start, middle, -1),
          recover(middle, end) ?? recoverSide(middle, end, 1)
        ]) {
          if (candidate) passage.push([candidate]);
          else {
            windows.push(...stablePassage(passage));
            passage = [];
          }
        }
      } else {
        windows.push(...stablePassage(passage));
        passage = [];
      }
    }
    yield;
  }
  windows.push(...stablePassage(passage));
  for (const selected of windows) {
    const previous = sections[sections.length - 1];
    if (
      previous &&
      previous.preset === selected.preset &&
      !changes.has(selected.start) &&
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

/** A second harmonic analysis can confirm a known pattern where the mix
 * describes the bass or vocals better than the instrument playing the rhythm. */
export function supplementSongAccompaniment(
  primary: SongAccompaniment,
  secondary: SongAccompaniment | undefined
): SongAccompaniment {
  if (!secondary || secondary.tempo !== primary.tempo) return primary;
  const known = new Set(primary.sections.map((section) => section.preset));
  const minimum = 240 / primary.tempo;
  const additions: AccompanimentSection[] = [];
  for (const candidate of secondary.sections) {
    if (!known.has(candidate.preset)) continue;
    let start = candidate.start;
    for (const section of primary.sections) {
      if (section.end <= start) continue;
      if (section.start >= candidate.end) break;
      if (section.start - start >= minimum - 0.001)
        additions.push({ ...candidate, start, end: section.start });
      start = section.end;
    }
    if (candidate.end - start >= minimum - 0.001)
      additions.push({ ...candidate, start });
  }
  if (!additions.length) return primary;
  return {
    ...primary,
    sections: [...primary.sections, ...additions].sort(
      (a, b) => a.start - b.start
    )
  };
}

export function supplementFilteredStereoAccompaniment(
  primary: SongAccompaniment,
  secondary: SongAccompaniment | undefined,
  stereoEvidence: unknown,
  segments: ChordSegment[],
  duration: number,
  pannedChannel = false
): SongAccompaniment {
  if (!secondary || secondary.tempo !== primary.tempo) return primary;
  if (pannedChannel) {
    const covered = primary.sections.reduce(
      (total, section) => total + section.end - section.start,
      0
    );
    const agreement = primary.sections.reduce(
      (total, section) =>
        total +
        secondary.sections.reduce(
          (matching, other) =>
            section.preset === other.preset
              ? matching +
                Math.max(
                  0,
                  Math.min(section.end, other.end) -
                    Math.max(section.start, other.start)
                )
              : matching,
          0
        ),
      0
    );
    if (agreement < covered * 0.9) return primary;
  }
  const stereo =
    object(stereoEvidence) && stereoEvidence.noteEventsTruncated !== true
      ? attacksFrom({ ...stereoEvidence, segments }, duration)
      : [];
  const sections = secondary.sections.filter(
    (section) =>
      section.fit >= (pannedChannel ? 0.38 : 0.4) ||
      (section.kind === "strum" &&
        choose(
          stereo,
          section.start,
          section.end,
          primary.tempo,
          section.preset
        ).some(
          (candidate) => candidate.fit >= 0.37 && candidate.chordFit >= 0.22
        ))
  );
  return supplementSongAccompaniment(primary, { ...secondary, sections });
}

/** Yield between local windows so cancel/back/navigation remain responsive. */
export async function inferSongAccompanimentAsync(
  value: unknown,
  duration: number,
  cancelled: () => boolean
): Promise<SongAccompaniment | undefined> {
  if (cancelled()) throw new Error("Cancelled");
  // Each attack needs at least one note. Skip scheduling when the import
  // cannot supply enough attacks even before grouping simultaneous notes.
  if (
    !object(value) ||
    value.noteEventsVersion !== 1 ||
    !Array.isArray(value.noteEvents) ||
    value.noteEvents.length < minimumAttacks
  )
    return;
  // Give the caller a turn before sorting notes and scoring the first window.
  await backgroundTurn();
  if (cancelled()) throw new Error("Cancelled");
  // Let an already queued cancel run before publishing even a short result.
  // The timer can elapse while the first windows are being scored.
  const inputTurn = new Promise<void>((resolve) => setTimeout(resolve, 0));
  const work = accompanimentWork(value, duration);
  let deadline = performance.now() + 4;
  let step = work.next();
  while (!step.done) {
    if (cancelled()) throw new Error("Cancelled");
    if (performance.now() >= deadline) {
      await backgroundTurn();
      if (cancelled()) throw new Error("Cancelled");
      deadline = performance.now() + 4;
    }
    step = work.next();
  }
  await inputTurn;
  if (cancelled()) throw new Error("Cancelled");
  return step.value;
}
