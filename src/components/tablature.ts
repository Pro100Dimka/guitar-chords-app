import {
  barAt,
  barStart,
  scoreBars,
  readGrid,
  type ScoreBar
} from "./score-grid";
import { songFieldLimits } from "../@interfaces";

/** Musical ticks always count quarter notes, independently of the meter. */
export const TAB_TICKS_PER_BEAT = 24;
export const TAB_DEFAULT_TEMPO = 80;
export const TAB_MAX_NOTES = 32768;
export const TAB_MAX_BARS = 1536;
export const BASS_TUNING = [28, 33, 38, 43] as const;
export const TAB_TUNING = [40, 45, 50, 55, 59, 64] as const;
export const TAB_METERS = [
  [2, 2],
  [2, 4],
  [3, 4],
  [4, 4],
  [5, 4],
  [6, 8],
  [7, 8],
  [9, 8],
  [12, 8]
] as const;
export const TAB_TECHNIQUES = {
  hammerOn: "h",
  pullOff: "p",
  slide: "/",
  bend: "b",
  vibrato: "~",
  palmMute: "PM",
  letRing: "l.r.",
  harmonic: "◇",
  tapping: "T",
  tremolo: "///",
  trill: "tr",
  whammy: "↘",
  grace: "♪",
  slap: "S",
  pop: "P",
  rasgueado: "rasg.",
  mordent: "mord.",
  turn: "turn",
  golpe: "G",
  pickScrape: "scr."
} as const;
export type TabTechnique = keyof typeof TAB_TECHNIQUES;
export const TAB_DYNAMICS = {
  ppp: 16,
  pp: 32,
  p: 48,
  mp: 56,
  mf: 64,
  f: 96,
  ff: 112,
  fff: 127
} as const;
const dynamicsByVelocity = new Map<number, string>(
  Object.entries(TAB_DYNAMICS).map(([mark, velocity]) => [velocity, mark])
);
export const tabDynamicMark = (velocity: number | undefined) =>
  velocity === undefined ? undefined : dynamicsByVelocity.get(velocity);
export type TabAccidental =
  | "sharp"
  | "flat"
  | "natural"
  | "double-sharp"
  | "flat-flat";
export type TabKey = { fifths: number; mode: "major" | "minor" };
export type TabRepeat = { startBar: number; endBar: number; passes?: number };

export interface TabNote {
  /** Strings run low to high from zero. Guitar ends at 5, bass at 3. */
  string: number;
  fret: number;
  tick: number;
  /** Optional only for legacy callers. Normalized notes always have duration. */
  duration?: number;
  /** Time in seconds measured before quantization, attached to the first attack. */
  soundingSeconds?: number;
  /** Native note-head fall observed near this event's physical release.
   * This evidence is not a score duration and is not calibrated probability. */
  offsetEvidence?: number;
  /** Maximum total sustain, including the written value, for a measured Let Ring. */
  ringTicks?: number;
  /** Sounding fraction of a notated gesture with a measured common damping. */
  gateRatio?: number;
  /** Original sample time of a detected attack. Never used to move edited notes. */
  attackSeconds?: number;
  attackKind?: "strum" | "muted" | "picking" | "arpeggio" | "single";
  velocity?: number;
  techniques?: TabTechnique[];
  bend?: number;
  bendRelease?: boolean;
  sourceFret?: number;
  accent?: "accent" | "strong" | "staccato" | "ghost" | "dead";
  fade?: "in" | "out" | "crescendo" | "diminuendo";
  pick?: "down" | "up" | "downBrush" | "upBrush" | "arpeggio";
  leftFinger?: number;
  rightFinger?: "p" | "i" | "m" | "a" | "c";
  voice?: number;
  tie?: boolean;
  fermata?: boolean;
  tuplet?: { actual: number; normal: number; denominator: number };
  accidental?: TabAccidental;
}

export interface TabRest {
  tick: number;
  duration: number;
}

// Audio voice 6 is reserved for the metronome, independent of the track count.
export const TAB_METRONOME_SLOT = 6;

export interface Tablature {
  /** Version 3 adds expression and fractional ticks; old documents retain their timing. */
  version: 1 | 2 | 3;
  /** Quarter notes per minute, also in meters with an eighth-note denominator. */
  tempo: number;
  beatsPerBar: number;
  beatUnit?: 2 | 4 | 8;
  /** Retains intentionally empty final bars. */
  barCount?: number;
  /** Source audio time, in seconds, corresponding to score tick zero. */
  audioOffset?: number;
  grid?: ScoreBar[];
  sourceTempo?: number;
  /** No reliable pulse. Seconds are stored on a neutral quarter-per-second clock. */
  unmetered?: boolean;
  notes: TabNote[];
  /** Sounding open pitches, already including the capo for playback. */
  tuning?: number[];
  /** Physical fret of a capo. Frets in notes are relative to it. */
  capo?: number;
  rests?: TabRest[];
  emptyPositions?: (TabRest & Pick<TabNote, "string">)[];
  chords?: { tick: number; name: string }[];
  sourceText?: string;
  arrangementSource?: { name: string; url: string };
  keySignature?: TabKey;
  repeats?: TabRepeat[];
  /** Optional identity and mix state for independent score parts. */
  instrument?: "drums" | "bass";
  trackName?: string;
  muted?: boolean;
  solo?: boolean;
  tracks?: Omit<Tablature, "tracks">[];
}

const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const integer = (value: unknown, min: number, max: number): value is number =>
  typeof value === "number" &&
  Number.isInteger(value) &&
  value >= min &&
  value <= max;

export const tabBeatTicks = (tab: Tablature): number =>
  (TAB_TICKS_PER_BEAT * 4) / (tab.beatUnit ?? 4);
export const tabBarTicks = (tab: Tablature): number =>
  tab.beatsPerBar * tabBeatTicks(tab);
export const tabNoteDuration = (note: TabNote): number =>
  note.duration ?? TAB_TICKS_PER_BEAT;
// Version 3 stores time in exact 1/960-tick subdivisions. Round arithmetic
// back to that grid before comparing musical event boundaries.
export const roundTabTick = (tick: number) => Math.round(tick * 960) / 960;
export const tabTickEnd = (tick: number, duration: number) =>
  roundTabTick(tick + duration);
export const tabNoteSymbols = (note: TabNote): string =>
  [
    ...(note.techniques ?? []).map((technique) => TAB_TECHNIQUES[technique]),
    note.tie ? "⌒" : "",
    note.fermata ? "𝄐" : "",
    note.leftFinger ?? "",
    note.rightFinger ?? "",
    note.fade
      ? { in: "↗", out: "↘", crescendo: "<", diminuendo: ">" }[note.fade]
      : "",
    note.tuplet ? `${note.tuplet.actual}:${note.tuplet.normal}` : "",
    note.accent
      ? { accent: ">", strong: ">>", staccato: "·", ghost: "( )", dead: "×" }[
          note.accent
        ]
      : ""
  ]
    .filter(Boolean)
    .join(" ");

/** First attack in the ordered score at (or strictly after) the target. */
export function tabEventOffset(
  events: readonly { tick: number }[],
  target: number,
  after = false
) {
  let low = 0,
    high = events.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    const tick = events[middle].tick;
    if (tick < target || (after && tick === target)) low = middle + 1;
    else high = middle;
  }
  return low;
}

type EmptyPositions = NonNullable<Tablature["emptyPositions"]>;
const orderedEmptyPositions = new WeakMap<EmptyPositions, EmptyPositions>();

export function sortedEmptyPositions(entries?: EmptyPositions): EmptyPositions {
  if (!entries?.length) return [];
  let ordered = orderedEmptyPositions.get(entries);
  if (!ordered) {
    ordered = [...entries].sort((a, b) => a.tick - b.tick);
    orderedEmptyPositions.set(entries, ordered);
    orderedEmptyPositions.set(ordered, ordered);
  }
  return ordered;
}

const noteIndexes = new WeakMap<
  readonly TabNote[],
  {
    strings: TabNote[][];
    lanes: TabNote[][];
    ringingHeads: WeakMap<TabNote, TabNote>;
  }
>();
const normalizedNoteEnds = new WeakMap<readonly TabNote[], number>();
const normalizedRestEnds = new WeakMap<readonly TabRest[], number>();
const normalizedScores = new WeakSet<Tablature>();

export const continuesTie = (previous: TabNote, next: TabNote) =>
  !!previous.tie &&
  previous.string === next.string &&
  previous.fret === next.fret &&
  previous.accent !== "dead" &&
  next.accent !== "dead" &&
  (previous.voice ?? 1) === (next.voice ?? 1) &&
  tabTickEnd(previous.tick, tabNoteDuration(previous)) === next.tick;

function noteIndex(notes: readonly TabNote[]) {
  const cached = noteIndexes.get(notes);
  if (cached) return cached;
  const strings: TabNote[][] = Array.from({ length: 6 }, () => []);
  const lanes: TabNote[][] = [];
  const ringingHeads = new WeakMap<TabNote, TabNote>();
  for (const note of notes) {
    const lane = (strings[note.string] ??= []);
    if (!lane.length) lanes.push(lane);
    const previous = lane.at(-1);
    if (previous && continuesTie(previous, note)) {
      const head = ringingHeads.get(previous) ?? previous;
      if (head.techniques?.includes("letRing")) ringingHeads.set(note, head);
    }
    lane.push(note);
  }
  const index = { strings, lanes, ringingHeads };
  noteIndexes.set(notes, index);
  return index;
}

export function tabNotesByString(notes: readonly TabNote[]) {
  return noteIndex(notes).strings;
}

/** Occupied strings in first-attack order, including additional score parts. */
export function tabNoteLanes(notes: readonly TabNote[]) {
  return noteIndex(notes).lanes;
}

export function tabRingingHead(notes: readonly TabNote[], note: TabNote) {
  return noteIndex(notes).ringingHeads.get(note) ?? note;
}

// Playback visits successive links on each string. Remember just the last
// tied run per immutable lane, before applying let-ring or rest boundaries.
const tiedRuns = new WeakMap<TabNote[], { first: number; last: number }>();

export function tabNoteEnd(tab: Tablature, note: TabNote): number {
  let end = tabTickEnd(note.tick, tabNoteDuration(note));
  const ringing = note.techniques?.includes("letRing");
  if (!note.tie && !ringing) return end;
  const limit =
    ringing && note.ringTicks !== undefined
      ? Math.max(end, tabTickEnd(note.tick, note.ringTicks))
      : Infinity;
  const notes = tabNotesByString(tab.notes)[note.string] ?? [];
  if (note.tie) {
    const first = tabEventOffset(notes, note.tick, true);
    if (first < notes.length && continuesTie(note, notes[first])) {
      let last = first;
      if (notes[first].tie) {
        const run = tiedRuns.get(notes);
        if (run && first >= run.first && first <= run.last) last = run.last;
        else {
          while (
            last + 1 < notes.length &&
            continuesTie(notes[last], notes[last + 1])
          )
            last++;
          if (last > first) tiedRuns.set(notes, { first, last });
        }
      }
      end = tabTickEnd(notes[last].tick, tabNoteDuration(notes[last]));
    }
  }
  if (ringing)
    end = Math.max(
      end,
      Math.min(
        notes[tabEventOffset(notes, end)]?.tick ?? tablatureLength(tab),
        limit
      )
    );
  const rests = tab.rests ?? [];
  const rest = rests[tabEventOffset(rests, note.tick)];
  return Math.min(end, rest?.tick ?? end);
}

/** The written beat still occupies its full slot when a brush is damped.
 * A dimensionless gate scales with tempo edits and practice speed. Ties,
 * fermatas and explicit resonance take priority over old articulation. */
export function tabPlaybackEnd(tab: Tablature, note: TabNote): number {
  const end = tabNoteEnd(tab, note);
  if (
    !note.gateRatio ||
    note.tie ||
    note.fermata ||
    note.techniques?.includes("letRing")
  )
    return end;
  return Math.min(
    end,
    tabTickEnd(
      note.tick,
      Math.max(1 / 960, tabNoteDuration(note) * note.gateRatio)
    )
  );
}

const techniqueCount = Object.keys(TAB_TECHNIQUES).length;

const choice =
  <T extends string>(choices: readonly T[]) =>
  (entry: unknown): entry is T =>
    typeof entry === "string" && choices.includes(entry as T);
export const isTabRightFinger = choice(["p", "i", "m", "a", "c"] as const);
const isAttack = choice([
  "strum",
  "muted",
  "picking",
  "arpeggio",
  "single"
] as const);
const isAccidental = choice<TabAccidental>([
  "sharp",
  "flat",
  "natural",
  "double-sharp",
  "flat-flat"
]);
const isAccent = choice([
  "accent",
  "strong",
  "staccato",
  "ghost",
  "dead"
] as const);
const isFade = choice(["in", "out", "crescendo", "diminuendo"] as const);
const isPick = choice([
  "down",
  "up",
  "downBrush",
  "upBrush",
  "arpeggio"
] as const);
const inRange = (value: unknown, min: number, max: number): value is number =>
  typeof value === "number" &&
  Number.isFinite(value) &&
  value >= min &&
  value <= max;
const denominators = [1, 2, 4, 8, 16, 32, 64, 128];
const isTuplet = (value: unknown): value is NonNullable<TabNote["tuplet"]> =>
  record(value) &&
  integer(value.actual, 2, 16) &&
  integer(value.normal, 1, 16) &&
  typeof value.denominator === "number" &&
  denominators.includes(value.denominator);
const isTechnique = (value: unknown): value is TabTechnique =>
  typeof value === "string" && Object.hasOwn(TAB_TECHNIQUES, value);

// Read fields directly so a plain note doesn't invoke a validator per absent
// attribute. Assignment order is also the canonical order in stored scores.
function copyNoteFields(source: Record<string, unknown>, target: TabNote) {
  const {
    attackKind,
    attackSeconds,
    soundingSeconds,
    offsetEvidence,
    ringTicks,
    gateRatio,
    velocity,
    bend,
    sourceFret,
    leftFinger,
    voice,
    accidental,
    bendRelease,
    tie,
    fermata,
    accent,
    fade,
    pick,
    rightFinger,
    tuplet,
    techniques
  } = source;
  if (attackKind !== undefined) {
    if (!isAttack(attackKind)) return false;
    target.attackKind = attackKind;
  }
  if (attackSeconds !== undefined) {
    if (!inRange(attackSeconds, 0, 901)) return false;
    target.attackSeconds = attackSeconds;
  }
  if (soundingSeconds !== undefined) {
    if (!inRange(soundingSeconds, 0, 901) || soundingSeconds === 0)
      return false;
    target.soundingSeconds = soundingSeconds;
  }
  if (offsetEvidence !== undefined) {
    if (!inRange(offsetEvidence, 0, 1)) return false;
    target.offsetEvidence = offsetEvidence;
  }
  if (ringTicks !== undefined) {
    if (
      !inRange(ringTicks, 0, TAB_MAX_BARS * 12 * TAB_TICKS_PER_BEAT) ||
      ringTicks === 0 ||
      Math.abs(roundTabTick(ringTicks) - ringTicks) >= 1e-8
    )
      return false;
    target.ringTicks = ringTicks;
  }
  if (gateRatio !== undefined) {
    if (!inRange(gateRatio, 0, 1) || gateRatio === 0) return false;
    target.gateRatio = gateRatio;
  }
  if (velocity !== undefined) {
    if (!integer(velocity, 1, 127)) return false;
    target.velocity = velocity;
  }
  if (bend !== undefined) {
    if (!inRange(bend, 0, 3)) return false;
    target.bend = bend;
  }
  if (sourceFret !== undefined) {
    if (!integer(sourceFret, 0, 24)) return false;
    target.sourceFret = sourceFret;
  }
  if (leftFinger !== undefined) {
    if (!integer(leftFinger, 1, 4)) return false;
    target.leftFinger = leftFinger;
  }
  if (voice !== undefined) {
    if (!integer(voice, 1, 4)) return false;
    target.voice = voice;
  }
  if (accidental !== undefined) {
    if (!isAccidental(accidental)) return false;
    target.accidental = accidental;
  }
  if (bendRelease !== undefined) {
    if (typeof bendRelease !== "boolean") return false;
    target.bendRelease = bendRelease;
  }
  if (tie !== undefined) {
    if (typeof tie !== "boolean") return false;
    target.tie = tie;
  }
  if (fermata !== undefined) {
    if (typeof fermata !== "boolean") return false;
    target.fermata = fermata;
  }
  if (accent !== undefined) {
    if (!isAccent(accent)) return false;
    target.accent = accent;
  }
  if (fade !== undefined) {
    if (!isFade(fade)) return false;
    target.fade = fade;
  }
  if (pick !== undefined) {
    if (!isPick(pick)) return false;
    target.pick = pick;
  }
  if (rightFinger !== undefined) {
    if (!isTabRightFinger(rightFinger)) return false;
    target.rightFinger = rightFinger;
  }
  if (tuplet !== undefined) {
    if (!isTuplet(tuplet)) return false;
    target.tuplet = { ...tuplet };
  }
  if (techniques !== undefined) {
    if (!Array.isArray(techniques) || techniques.length > techniqueCount)
      return false;
    // Iterate every slot so sparse arrays cannot serialize holes as null.
    const unique: TabTechnique[] = [];
    for (const item of techniques) {
      if (!isTechnique(item)) return false;
      if (!unique.includes(item)) unique.push(item);
    }
    target.techniques = unique;
  }
  return true;
}

/** Reject a damaged document instead of silently losing individual events.
 * `previous` is the editor's immutable, already normalized snapshot. */
export function normalizeTablature(
  value: unknown,
  previous?: Tablature
): Tablature | undefined {
  return normalizePart(value, previous);
}

/** Only for immutable editor snapshots. External documents always need validation. */
export function editorTablatureSnapshot(value: Tablature) {
  return normalizedScores.has(value) ? value : normalizeTablature(value);
}

function normalizePart(
  value: unknown,
  previous?: Tablature,
  parentGrid?: Tablature["grid"]
): Tablature | undefined {
  if (
    !record(value) ||
    ![1, 2, 3].includes(value.version as number) ||
    typeof value.tempo !== "number" ||
    !Number.isFinite(value.tempo) ||
    (value.version !== 3 && !Number.isInteger(value.tempo)) ||
    value.tempo < (value.version === 3 && value.grid ? 30 : 40) ||
    value.tempo > (value.version === 3 && value.grid ? 300 : 200) ||
    !integer(value.beatsPerBar, 1, 32) ||
    (value.beatUnit !== undefined &&
      ![2, 4, 8].includes(value.beatUnit as number)) ||
    (value.barCount !== undefined &&
      !integer(value.barCount, 1, TAB_MAX_BARS)) ||
    !Array.isArray(value.notes) ||
    (value.tuning !== undefined &&
      (!Array.isArray(value.tuning) ||
        value.tuning.length !== (value.instrument === "bass" ? 4 : 6) ||
        value.tuning.includes(undefined) ||
        !value.tuning.every((pitch) => integer(pitch, 24, 88)))) ||
    (value.capo !== undefined &&
      (!integer(value.capo, 0, 12) || (value.capo > 0 && !value.tuning))) ||
    (value.rests !== undefined && !Array.isArray(value.rests))
  )
    return undefined;

  const inputRests = (value.rests ?? []) as unknown[];
  if (value.notes.length + inputRests.length > TAB_MAX_NOTES) return undefined;
  const beatUnit = (value.beatUnit ?? 4) as 2 | 4 | 8;
  const barTicks = (value.beatsPerBar * TAB_TICKS_PER_BEAT * 4) / beatUnit;
  // All parts use the document clock. Copy external data once, then keep
  // the validated grid stable for track edits and staff layout.
  const grid =
    parentGrid ??
    (previous && normalizedScores.has(previous) && previous.grid === value.grid
      ? previous.grid
      : readGrid(value.grid, TAB_MAX_BARS, "tablature"));
  if (
    value.grid !== undefined &&
    (!grid ||
      grid[0].numerator !== value.beatsPerBar ||
      grid[0].denominator !== beatUnit)
  )
    return;
  const sourceTempo = value.sourceTempo ?? value.tempo;
  if (
    typeof sourceTempo !== "number" ||
    !Number.isFinite(sourceTempo) ||
    sourceTempo < 30 ||
    sourceTempo > 300
  )
    return;
  const end = barStart(
    { beatsPerBar: value.beatsPerBar, beatUnit, grid, tempo: value.tempo },
    TAB_MAX_BARS
  );
  const musicalTick = (
    tick: unknown,
    min: number,
    max: number
  ): tick is number =>
    value.version === 3
      ? typeof tick === "number" &&
        Number.isFinite(tick) &&
        Math.round(tick * 960) >= Math.round(min * 960) &&
        Math.round(tick * 960) <= Math.round(max * 960) &&
        Math.abs(tick * 960 - Math.round(tick * 960)) < 0.00001
      : integer(tick, Math.max(0, min), max);
  let notes: TabNote[];
  let rests: TabRest[];
  let lastNoteEnd = 0;
  const savedNoteEnd = previous && normalizedNoteEnds.get(previous.notes);
  const sameBounds =
    previous &&
    normalizedScores.has(previous) &&
    value.version === previous.version &&
    value.beatsPerBar === previous.beatsPerBar &&
    beatUnit === previous.beatUnit &&
    value.grid === previous.grid;
  // Keep one immutable rest list across undo steps. Changed notes still
  // go through the release and rest collision checks below.
  const sharedRests =
    sameBounds && inputRests === previous.rests ? previous.rests : undefined;
  if (
    sharedRests &&
    savedNoteEnd !== undefined &&
    value.notes === previous?.notes &&
    value.instrument === previous.instrument
  ) {
    notes = previous.notes;
    rests = sharedRests;
    lastNoteEnd = savedNoteEnd;
  } else {
    // Saved scores have ordered, unique attacks. Only allocate a map for
    // unordered input, where the last edit at an onset must win. Check
    // numeric keys before arithmetic, as this input is not validated yet.
    let uniqueNotes: Map<number, TabNote> | undefined;
    let previousKey = -1;
    for (const note of value.notes) {
      if (typeof note?.tick !== "number" || typeof note.string !== "number")
        return undefined;
      const key = Math.round(note.tick * 960) * 6 + note.string;
      if (key <= previousKey) {
        uniqueNotes = new Map();
        break;
      }
      previousKey = key;
    }
    // Ordered input has no duplicates, so each undo snapshot can allocate
    // exactly one slot per note without growing the array during the edit.
    notes = uniqueNotes ? [] : new Array<TabNote>(value.notes.length);
    let writeIndex = 0;
    const prior = savedNoteEnd !== undefined ? previous?.notes : undefined;
    const previousNotes =
      uniqueNotes && prior ? new Set<unknown>(prior) : undefined;
    // Both normalized snapshots are ordered. Walk the old notes once even
    // when an insertion or deletion shifts all subsequent array indices.
    let priorIndex = 0;
    const reuseNote = (note: unknown, key: number): note is TabNote => {
      if (!prior) return false;
      if (previousNotes) return previousNotes.has(note);
      while (priorIndex < prior.length) {
        const old = prior[priorIndex];
        if (old === note) {
          priorIndex++;
          return true;
        }
        if (Math.round(old.tick * 960) * 6 + old.string >= key) break;
        priorIndex++;
      }
      return false;
    };
    for (const note of value.notes) {
      if (
        !record(note) ||
        !integer(note.string, 0, value.instrument === "bass" ? 3 : 5) ||
        !integer(note.fret, 0, 24) ||
        !musicalTick(note.tick, 0, end - (value.version === 3 ? 1 / 960 : 1)) ||
        (note.duration !== undefined &&
          !musicalTick(
            note.duration,
            value.version === 3 ? 1 / 960 : 1,
            end - note.tick
          ))
      )
        return undefined;
      const key = Math.round(note.tick * 960) * 6 + note.string;
      // The editor carries untouched note objects across immutable snapshots.
      // Timing is still checked against the current meter and nearby events.
      if (reuseNote(note, key)) {
        if (uniqueNotes) uniqueNotes.set(key, note);
        else notes[writeIndex++] = note;
        continue;
      }
      const normalized: TabNote = {
        string: note.string,
        fret: note.fret,
        tick: value.version === 3 ? roundTabTick(note.tick) : note.tick
      };
      if (note.duration !== undefined)
        normalized.duration =
          value.version === 3
            ? roundTabTick(note.duration as number)
            : (note.duration as number);
      if (!copyNoteFields(note, normalized)) return undefined;
      if (uniqueNotes) uniqueNotes.set(key, normalized);
      else notes[writeIndex++] = normalized;
    }
    if (uniqueNotes)
      notes = [...uniqueNotes.values()].sort(
        (a, b) => a.tick - b.tick || a.string - b.string
      );
    if (sharedRests) rests = sharedRests;
    else {
      rests = [];
      for (const rest of inputRests) {
        if (
          !record(rest) ||
          !musicalTick(
            rest.tick,
            0,
            end - (value.version === 3 ? 1 / 960 : 1)
          ) ||
          !musicalTick(
            rest.duration,
            value.version === 3 ? 1 / 960 : 1,
            end - rest.tick
          )
        )
          return undefined;
        rests.push({
          tick: Math.round(rest.tick * 960) / 960,
          duration: Math.round(rest.duration * 960) / 960
        });
      }
      rests.sort((a, b) => a.tick - b.tick);
      if (
        rests.some(
          (rest, index) =>
            index > 0 &&
            tabTickEnd(rests[index - 1].tick, rests[index - 1].duration) >
              rest.tick
        )
      )
        return undefined;
    }

    // A legacy take had no release times. Preserve its old final bar boundary.
    const legacyEnd = Math.max(
      barTicks,
      Math.ceil(((notes.at(-1)?.tick ?? -1) + 1) / barTicks) * barTicks
    );
    const nextByString = new Map<number, number>();
    let restIndex = rests.length - 1;
    for (let index = notes.length - 1; index >= 0; index--) {
      const note = notes[index];
      const next = nextByString.get(note.string) ?? end;
      const originalDuration =
        note.duration ??
        Math.min(
          TAB_TICKS_PER_BEAT,
          (value.version === 1 ? legacyEnd : end) - note.tick
        );
      // Store the physical release as well as using it for validation. Otherwise
      // deleting a later attack can revive an old hidden tail across a rest.
      const duration = roundTabTick(
        Math.min(originalDuration, next - note.tick)
      );
      if (duration !== note.duration) notes[index] = { ...note, duration };
      const soundingEnd = tabTickEnd(note.tick, duration);
      lastNoteEnd = Math.max(lastNoteEnd, soundingEnd);
      // Notes are visited backwards and rests do not overlap. Only the rest
      // covering the attack and the first rest after it can intersect its tail.
      while (restIndex >= 0 && rests[restIndex].tick > note.tick) restIndex--;
      const previousRest = rests[restIndex];
      const nextRest = rests[restIndex + 1];
      if (
        (previousRest &&
          tabTickEnd(previousRest.tick, previousRest.duration) > note.tick) ||
        (nextRest && nextRest.tick < soundingEnd)
      )
        return undefined;
      nextByString.set(note.string, note.tick);
    }
  }
  let chords: NonNullable<Tablature["chords"]> = [];
  if (sameBounds && previous.chords && value.chords === previous.chords) {
    chords = previous.chords;
  } else if (value.chords !== undefined) {
    if (!Array.isArray(value.chords) || value.chords.length > TAB_MAX_NOTES)
      return undefined;
    for (const chord of value.chords) {
      if (
        !record(chord) ||
        !musicalTick(chord.tick, 0, end - 1 / 960) ||
        typeof chord.name !== "string" ||
        !chord.name.trim() ||
        chord.name.length > 40 ||
        /[\r\n]/.test(chord.name) ||
        (chords.length && chord.tick <= chords[chords.length - 1].tick)
      )
        return undefined;
      chords.push({ tick: chord.tick, name: chord.name });
    }
  }
  const key = value.keySignature;
  if (
    key !== undefined &&
    (!record(key) ||
      !integer(key.fifths, -7, 7) ||
      (key.mode !== "major" && key.mode !== "minor"))
  )
    return undefined;
  const repeats: TabRepeat[] = [];
  if (value.repeats !== undefined) {
    if (!Array.isArray(value.repeats) || value.repeats.length > TAB_MAX_BARS)
      return undefined;
    for (const repeat of value.repeats) {
      if (
        !record(repeat) ||
        !integer(repeat.startBar, 0, TAB_MAX_BARS - 1) ||
        !integer(repeat.endBar, repeat.startBar, TAB_MAX_BARS - 1) ||
        (repeat.passes !== undefined && !integer(repeat.passes, 2, 8))
      )
        return undefined;
      repeats.push({
        startBar: repeat.startBar,
        endBar: repeat.endBar,
        ...(typeof repeat.passes === "number" && repeat.passes > 2
          ? { passes: repeat.passes }
          : {})
      });
    }
    repeats.sort((left, right) => left.startBar - right.startBar);
    if (
      repeats.some(
        (repeat, index) =>
          index > 0 && repeats[index - 1].endBar >= repeat.startBar
      )
    )
      return undefined;
  }
  const tab: Tablature = {
    version: value.version === 3 ? 3 : 2,
    tempo: value.tempo,
    beatsPerBar: value.beatsPerBar,
    beatUnit,
    barCount: (value.barCount as number | undefined) ?? 1,
    ...(grid ? { grid, sourceTempo } : {}),
    ...(value.unmetered === true ? { unmetered: true } : {}),
    ...(typeof value.audioOffset === "number" &&
    value.audioOffset > 0 &&
    value.audioOffset <= 900
      ? { audioOffset: value.audioOffset }
      : {}),
    notes,
    ...(Array.isArray(value.tuning) ? { tuning: [...value.tuning] } : {}),
    ...(typeof value.capo === "number" && value.capo > 0
      ? { capo: value.capo }
      : {}),
    rests,
    ...(key ? { keySignature: key as TabKey } : {}),
    ...(repeats.length ? { repeats } : {}),
    ...(chords.length ? { chords } : {}),
    ...(value.instrument === "bass"
      ? {
          instrument: "bass" as const,
          ...(!value.tuning ? { tuning: [...BASS_TUNING] } : {})
        }
      : {}),
    ...(value.instrument === "drums" ? { instrument: "drums" as const } : {}),
    ...(typeof value.trackName === "string" &&
    value.trackName.trim().length > 0 &&
    value.trackName.length <= 80
      ? { trackName: value.trackName.trim() }
      : {}),
    ...(value.muted === true ? { muted: true } : {}),
    ...(value.solo === true ? { solo: true } : {}),
    ...(record(value.arrangementSource) &&
    typeof value.arrangementSource.name === "string" &&
    value.arrangementSource.name.length <= 100 &&
    typeof value.arrangementSource.url === "string" &&
    /^(?:https:\/\/www\.youtube\.com\/watch\?v=[\w-]{11}|https:\/\/(?:www\.gtp-tabs\.ru\/n|gtptabs\.com)\/tabs\/\d+\/[a-z0-9_-]+\/[a-z0-9_-]+\.html)$/.test(
      value.arrangementSource.url
    )
      ? {
          arrangementSource: {
            name: value.arrangementSource.name,
            url: value.arrangementSource.url
          }
        }
      : {}),
    ...(typeof value.sourceText === "string" &&
    value.sourceText.length <= 200000
      ? { sourceText: value.sourceText }
      : {})
  };
  normalizedNoteEnds.set(notes, lastNoteEnd);
  const lastRest = rests.at(-1);
  normalizedRestEnds.set(
    rests,
    lastRest ? tabTickEnd(lastRest.tick, lastRest.duration) : 0
  );
  // Each normalized track already records how many bars its notes and rests span.
  let barCount = scoreBars(tab, tablatureLength(tab));
  if (value.tracks !== undefined) {
    if (!Array.isArray(value.tracks)) return undefined;
    // A document-wide event budget protects mobile memory without imposing a
    // four-part (or other arbitrary instrument-count) restriction. This is
    // larger than the maximum content of every legacy four-part document.
    let budget =
      TAB_MAX_NOTES * 4 + 1024 - value.notes.length - inputRests.length;
    for (const entry of value.tracks) {
      if (
        !record(entry) ||
        !Array.isArray(entry.notes) ||
        (entry.rests !== undefined && !Array.isArray(entry.rests))
      )
        return undefined;
      budget -= 1 + entry.notes.length + (entry.rests?.length ?? 0);
      if (budget < 0) return undefined;
    }
    const tracks = [];
    for (const [index, entry] of value.tracks.entries()) {
      if (!record(entry) || entry.tracks !== undefined) return undefined;
      const unchanged = previous?.tracks?.[index];
      if (
        unchanged === entry &&
        unchanged.beatsPerBar === tab.beatsPerBar &&
        unchanged.beatUnit === tab.beatUnit &&
        unchanged.grid === tab.grid &&
        (!tab.grid ||
          (unchanged.tempo === tab.tempo &&
            unchanged.sourceTempo === tab.sourceTempo))
      ) {
        tracks.push(
          unchanged.tempo === tab.tempo
            ? unchanged
            : { ...unchanged, tempo: tab.tempo }
        );
        barCount = Math.max(barCount, unchanged.barCount ?? 1);
        continue;
      }
      const track = normalizePart(
        {
          ...entry,
          grid: tab.grid,
          sourceTempo: tab.sourceTempo,
          tempo: tab.tempo,
          beatsPerBar: tab.beatsPerBar,
          beatUnit: tab.beatUnit,
          repeats: undefined
        },
        unchanged,
        tab.grid
      );
      if (!track) return undefined;
      tracks.push(track);
      barCount = Math.max(barCount, track.barCount ?? 1);
    }
    if (tracks.length) tab.tracks = tracks;
  }
  tab.barCount = barCount;
  if (Array.isArray(value.emptyPositions) && value.emptyPositions.length) {
    const scoreEnd = barStart(tab, tab.barCount);
    const positions = new Map<number, EmptyPositions[number]>();
    for (const entry of value.emptyPositions.slice(0, TAB_MAX_NOTES)) {
      if (
        !record(entry) ||
        !integer(entry.string, 0, value.instrument === "bass" ? 3 : 5) ||
        typeof entry.tick !== "number" ||
        !Number.isFinite(entry.tick) ||
        entry.tick < 0 ||
        typeof entry.duration !== "number" ||
        !Number.isFinite(entry.duration) ||
        entry.duration <= 0 ||
        entry.tick + entry.duration > scoreEnd
      )
        continue;
      const tick = roundTabTick(entry.tick);
      // Normalized attacks are ordered by tick, then string.
      let index = tabEventOffset(notes, tick);
      while (notes[index]?.tick === tick && notes[index].string < entry.string)
        index++;
      if (notes[index]?.tick === tick && notes[index].string === entry.string)
        continue;
      const key = Math.round(tick * 960) * 6 + entry.string;
      positions.set(key, {
        string: entry.string,
        tick,
        duration: roundTabTick(entry.duration)
      });
    }
    if (positions.size) tab.emptyPositions = [...positions.values()];
  }
  if (repeats.some((repeat) => repeat.endBar >= tab.barCount!))
    return undefined;
  normalizedScores.add(tab);
  return tab;
}

function sameNote(left: TabNote, right: TabNote) {
  const keys = Object.keys(left) as (keyof TabNote)[];
  const other = Object.keys(right);
  if (
    keys.length === other.length &&
    keys.every((key, i) => key === other[i] && left[key] === right[key])
  )
    return true;
  // Preserve snapshot semantics for nested values and omitted optional fields.
  return JSON.stringify(left) === JSON.stringify(right);
}

function sameEditedNotes(left: readonly TabNote[], right: readonly TabNote[]) {
  for (let i = 0; i < left.length; i++) {
    if (left[i] !== right[i] && !sameNote(left[i], right[i])) return false;
  }
  return true;
}

/** Transport and editor snapshots are immutable. Common edits can be distinguished
 * before traversing the score; independently restored copies still compare by value. */
export function sameTablature(left: Tablature, right: Tablature): boolean {
  if (left === right) return true;
  if (
    left.notes.length !== right.notes.length ||
    left.rests?.length !== right.rests?.length ||
    left.barCount !== right.barCount ||
    left.tempo !== right.tempo ||
    left.beatsPerBar !== right.beatsPerBar ||
    left.beatUnit !== right.beatUnit ||
    left.tracks?.length !== right.tracks?.length
  )
    return false;
  if (
    left.tracks !== right.tracks &&
    !left.tracks?.every((track, index) =>
      sameTablature(track, right.tracks![index])
    )
  )
    return false;
  const keys = new Set([...Object.keys(left), ...Object.keys(right)]);
  keys.delete("tracks");
  keys.delete("notes");
  for (const field of keys) {
    const key = field as keyof Tablature;
    const a = left[key];
    const b = right[key];
    if (a !== b && JSON.stringify(a) !== JSON.stringify(b)) return false;
  }
  return left.notes === right.notes || sameEditedNotes(left.notes, right.notes);
}

export function emptyTablature(
  tempo = TAB_DEFAULT_TEMPO,
  beatsPerBar = 4,
  beatUnit: 2 | 4 | 8 = 4
): Tablature {
  return {
    version: 2,
    tempo: integer(tempo, 40, 200) ? tempo : TAB_DEFAULT_TEMPO,
    beatsPerBar: integer(beatsPerBar, 1, 32) ? beatsPerBar : 4,
    beatUnit: beatUnit === 2 || beatUnit === 8 ? beatUnit : 4,
    barCount: 1,
    notes: [],
    rests: []
  };
}

/** The exclusive end includes release times and intentionally empty bars. */
export function tablatureLength(tab: Tablature): number {
  const barTicks = tabBarTicks(tab);
  let lastEnd = 0;
  for (const track of tab.tracks ?? [])
    lastEnd = Math.max(
      lastEnd,
      tablatureLength({
        ...track,
        beatsPerBar: tab.beatsPerBar,
        beatUnit: tab.beatUnit
      })
    );
  const noteEnd = normalizedNoteEnds.get(tab.notes);
  if (noteEnd === undefined) {
    for (const note of tab.notes)
      lastEnd = Math.max(lastEnd, tabTickEnd(note.tick, tabNoteDuration(note)));
  } else lastEnd = Math.max(lastEnd, noteEnd);
  const rests = tab.rests ?? [];
  const restEnd = normalizedRestEnds.get(rests);
  if (restEnd === undefined) {
    for (const rest of rests)
      lastEnd = Math.max(lastEnd, tabTickEnd(rest.tick, rest.duration));
  } else lastEnd = Math.max(lastEnd, restEnd);
  if (tab.grid?.length)
    return barStart(
      tab,
      Math.max(
        tab.grid.length,
        tab.barCount ?? 1,
        barAt(tab, Math.max(0, lastEnd - 1 / 1920)) + 1
      )
    );
  return Math.max(
    (tab.barCount ?? 1) * barTicks,
    Math.ceil(lastEnd / barTicks) * barTicks,
    barTicks
  );
}

const fraction = (numerator: number, denominator: number): string => {
  const gcd = (a: number, b: number): number => (b ? gcd(b, a % b) : a);
  const top = Math.round(numerator * 960);
  const bottom = Math.round(denominator * 960);
  const divisor = gcd(top, bottom);
  return bottom === divisor
    ? String(top / divisor)
    : `${top / divisor}/${bottom / divisor}`;
};
const names = ["E", "A", "D", "G", "B", "e"];
const tabStringLine = /^[eBGDAE]\|[\d-]+\|$/;
const beatPosition = (tick: number, start: number, beatTicks: number) => {
  const relative = Math.max(0, tick - start);
  const whole = 1 + Math.floor(relative / beatTicks);
  return relative % beatTicks
    ? `${whole}+${fraction(relative % beatTicks, beatTicks)}`
    : String(whole);
};

/**
 * Portable preview. Frets align by event; the rhythm line supplies exact note
 * values and beat positions, including dotted notes, triplets and rests.
 */
export function tablatureText(value: Tablature): string {
  const tab = normalizeTablature(value);
  return tab ? normalizedTablatureText(tab) : "";
}

/** The caller has already validated and normalized all events. */
export function normalizedTablatureText(tab: Tablature): string {
  return formatTablatureText(previewPart(tab), true);
}

function previewPart(tab: Tablature): Tablature {
  if (tab.notes.length || tab.rests?.length) return tab;
  const part = tab.tracks?.find(
    (track) => track.notes.length || track.rests?.length
  );
  // Keep the score's meter, tempo and trailing bars when the first part is empty.
  return part ? { ...tab, notes: part.notes, rests: part.rests } : tab;
}

function formatTablatureText(tab: Tablature, showMeterReturn: boolean): string {
  const bars = scoreBars(tab, tablatureLength(tab));
  const header = `TAB · ${tab.tempo} BPM · ${tab.beatsPerBar}/${tab.beatUnit}`;
  const summary = [header];
  let summaryLength = header.length + 2;
  // Even the shortest note needs a separator or a rhythm prefix.
  let full =
    tab.notes.length * "E0@1=1; ".length > songFieldLimits.content
      ? undefined
      : [header];
  let fullLength = header.length;
  let noteOffset = 0;
  let restOffset = 0;
  const allRests = tab.rests ?? [];
  for (let bar = 0; bar < bars; bar++) {
    const start = barStart(tab, bar);
    const barTicks = barStart(tab, bar + 1) - start;
    const meter = tab.grid?.[bar];
    const beatTicks = meter ? 96 / meter.denominator : tabBeatTicks(tab);
    const notes: TabNote[] = [];
    while (
      noteOffset < tab.notes.length &&
      tab.notes[noteOffset].tick < start + barTicks
    )
      notes.push(tab.notes[noteOffset++]);
    while (
      restOffset < allRests.length &&
      allRests[restOffset].tick + allRests[restOffset].duration <= start
    )
      restOffset++;
    const rests: TabRest[] = [];
    for (
      let index = restOffset;
      index < allRests.length && allRests[index].tick < start + barTicks;
      index++
    )
      rests.push(allRests[index]);
    const previous = tab.grid?.[bar - 1];
    const numerator = meter?.numerator ?? tab.beatsPerBar;
    const denominator = meter?.denominator ?? tab.beatUnit;
    const title =
      (meter || (showMeterReturn && previous)) &&
      (numerator !== previous?.numerator ||
        denominator !== previous?.denominator)
        ? `${bar + 1} · ${numerator}/${denominator}`
        : `${bar + 1}`;
    // Notes and rests are already ordered. Merge them without sorting or
    // splitting the entire formatted score back into individual bars.
    const position = (tick: number) => beatPosition(tick, start, beatTicks);
    const events: string[] = [];
    let n = 0,
      r = 0;
    while (n < notes.length || r < rests.length) {
      const note = notes[n];
      const rest = rests[r];
      if (note && (!rest || note.tick <= Math.max(start, rest.tick))) {
        events.push(
          `${names[note.string]}${note.fret}@${position(note.tick)}=${fraction(tabNoteDuration(note), 96)}`
        );
        n++;
      } else {
        events.push(
          `R${rest.tick < start ? "~" : ""}@${position(rest.tick)}=${fraction(Math.min(rest.tick + rest.duration, start + barTicks) - Math.max(start, rest.tick), 96)}`
        );
        r++;
      }
    }
    const rhythm = events.length ? `\n♪ ${events.join("; ")}` : "";
    const compact = title + rhythm;
    summary.push(compact);
    summaryLength += compact.length + 2;
    if (!full) continue;
    const ticks = new Set(
      Array.from(
        { length: barTicks / beatTicks },
        (_, beat) => start + beat * beatTicks
      )
    );
    notes.forEach((note) => ticks.add(note.tick));
    rests.forEach((rest) => ticks.add(Math.max(start, rest.tick)));
    const columns = [...ticks].sort((a, b) => a - b);
    const strings = Array.from({ length: 6 }, () => new Map<number, number>());
    for (const note of notes) strings[note.string].set(note.tick, note.fret);
    const lines = [title];
    for (
      let string = tab.instrument === "bass" ? 3 : 5;
      string >= 0;
      string--
    ) {
      const line = columns
        .map((tick) => {
          const fret = strings[string].get(tick);
          return fret === undefined ? "---" : String(fret).padEnd(3, "-");
        })
        .join("");
      lines.push(`${names[string]}|${line}|`);
    }
    const block = lines.join("\n") + rhythm;
    fullLength += block.length + 2;
    if (fullLength > songFieldLimits.content) full = undefined;
    else full.push(block);
  }
  if (full) return full.join("\n\n");
  if (summaryLength <= songFieldLimits.content) return summary.join("\n\n");

  // Preserve the historical allowance and truncate only at complete events.
  const allowance = Math.floor(songFieldLimits.content / summary.length) - 4;
  return summary
    .map((rhythm) => {
      if (rhythm.length <= allowance) return rhythm;
      const boundary = rhythm.lastIndexOf("; ", allowance - 2);
      return (
        rhythm.slice(0, boundary < 0 ? rhythm.indexOf("\n") : boundary) + " …"
      );
    })
    .join("\n\n");
}

/** Recognize generated previews, including old releases cut by a reattack. */
export function isTablaturePreview(text: string, value: Tablature): boolean {
  if (!text.startsWith("TAB · ")) return false;
  const tab = editorTablatureSnapshot(value);
  if (!tab) return false;
  const part = previewPart(tab);
  const expected = formatTablatureText(part, true);
  if (text === expected) return true;
  text = text
    .replace(/\r\n/g, "\n")
    .replace(/[\t ]+$/gm, "")
    .trimEnd();
  if (text === expected) return true;
  // Some saved previews contain the numbered rhythm summary without ASCII strings.
  const summary = (preview: string) =>
    preview
      .split("\n")
      .filter((line) => !tabStringLine.test(line))
      .join("\n")
      .trimEnd();
  const compact = summary(expected);
  // Earlier versions always rendered the primary part, even if it was empty.
  if (part !== tab) {
    const old = formatTablatureText(tab, true);
    if (text === old || text === summary(old)) return true;
  }
  const matches = (content: string) =>
    content === expected || content === compact;
  if (
    text === compact ||
    (!text.includes("♪ ") && text === normalizedLegacyText(tab))
  )
    return true;
  // Older previews omitted the return to the base meter after the grid.
  const grid = tab.grid;
  const last = grid?.at(-1);
  if (
    grid &&
    last &&
    (last.numerator !== tab.beatsPerBar || last.denominator !== tab.beatUnit) &&
    tablatureLength(tab) > barStart(tab, grid.length)
  ) {
    const old = formatTablatureText(tab, false);
    if (text === old || text === summary(old)) return true;
  }
  const barTicks = tabBarTicks(tab);
  const beatTicks = tabBeatTicks(tab);
  const clipped = new Map<string, TabNote>();
  const nextByString = new Map<number, number>();
  for (let index = tab.notes.length - 1; index >= 0; index--) {
    const note = tab.notes[index];
    if (note.tick + tabNoteDuration(note) === nextByString.get(note.string)) {
      const bar = Math.floor(note.tick / barTicks);
      clipped.set(
        `${bar}:${names[note.string]}${note.fret}@${beatPosition(note.tick, bar * barTicks, beatTicks)}`,
        note
      );
    }
    nextByString.set(note.string, note.tick);
  }
  if (!clipped.size) return false;
  // Only the non-sounding part of a known note may differ. Every other byte,
  // including user text, note positions, frets and rests, must still match.
  let bar = -1;
  const repaired = text.split("\n").map((line) => {
    if (/^\d+$/.test(line)) bar = Number(line) - 1;
    if (!line.startsWith("♪ ")) return line;
    return `♪ ${line
      .slice(2)
      .split("; ")
      .map((entry) => {
        const [key, duration, ...extra] = entry.split("=");
        const note = clipped.get(`${bar}:${key}`);
        const parts = /^(\d+)(?:\/(\d+))?$/.exec(duration ?? "");
        if (!note || !parts || extra.length) return entry;
        const ticks = (Number(parts[1]) * 96) / Number(parts[2] ?? 1);
        if (
          !integer(
            ticks,
            tabNoteDuration(note),
            TAB_MAX_BARS * barTicks - note.tick
          ) ||
          duration !== fraction(ticks, 96)
        )
          return entry;
        return `${key}=${fraction(tabNoteDuration(note), 96)}`;
      })
      .join("; ")}`;
  });
  return matches(repaired.join("\n"));
}

/** Exact v1 preview for recognizing previously generated library content. */
export function legacyTablatureText(value: Tablature): string {
  const tab = normalizeTablature(value);
  return tab ? normalizedLegacyText(tab) : "";
}

function normalizedLegacyText(tab: Tablature): string {
  const barTicks = tab.beatsPerBar * TAB_TICKS_PER_BEAT;
  const bars = Math.max(
    1,
    Math.ceil(((tab.notes.at(-1)?.tick ?? -1) + 1) / barTicks)
  );
  const output = [`TAB · ${tab.tempo} BPM · ${tab.beatsPerBar}/4`, ""];
  let offset = 0;
  for (let bar = 0; bar < bars; bar++) {
    const start = bar * barTicks;
    const notes = new Map<number, Map<number, number>>();
    const ticks = new Set(
      Array.from(
        { length: tab.beatsPerBar },
        (_, beat) => start + beat * TAB_TICKS_PER_BEAT
      )
    );
    while (
      offset < tab.notes.length &&
      tab.notes[offset].tick < start + barTicks
    ) {
      const note = tab.notes[offset++];
      ticks.add(note.tick);
      if (!notes.has(note.tick)) notes.set(note.tick, new Map());
      notes.get(note.tick)!.set(note.string, note.fret);
    }
    const columns = [...ticks].sort((a, b) => a - b);
    output.push(`${bar + 1}`);
    for (
      let string = tab.instrument === "bass" ? 3 : 5;
      string >= 0;
      string--
    ) {
      const line = columns
        .map((tick) => {
          const fret = notes.get(tick)?.get(string);
          return fret === undefined ? "---" : String(fret).padEnd(3, "-");
        })
        .join("");
      output.push(`${names[string]}|${line}|`);
    }
    output.push("");
  }
  return output.join("\n").trimEnd();
}

/** Without a reliable pulse, the score owns the seconds-to-tick conversion.
 * Old saves may have copied the generic song tempo over this clock. */
export function songPlaybackTab(tab: Tablature, tempo: number): Tablature {
  return tab.unmetered || tempo === tab.tempo ? tab : { ...tab, tempo };
}
