import {
  audioTick,
  audioTime,
  barStart,
  scoreBars,
  barWidth,
  type ScoreBar
} from "../../components/score-grid";
import { selectedChordShape } from "../../components/acoustic-player";
import { scoreRoot } from "../../components/tablature-score";
import {
  normalizeTablature,
  TAB_MAX_BARS,
  TAB_MAX_NOTES,
  TAB_TICKS_PER_BEAT,
  TAB_TUNING,
  tabBarTicks,
  tabBeatTicks,
  tabEventOffset,
  sortedEmptyPositions,
  tabNoteDuration,
  roundTabTick,
  tabTickEnd,
  tablatureLength,
  TabNote,
  TabRest,
  Tablature
} from "../../components/tablature";

// Called after musical edit checks. A standalone command validates the candidate;
// the live transport validates and installs the same snapshot in its history.
export type FinishTabEdit = (candidate: Tablature) => Tablature | undefined;
export type TabEditResult =
  | { tab: Tablature; error?: never }
  | { tab?: never; error: string };

export interface TabBarClipboard {
  instrument?: Tablature["instrument"];
  ticks: number;
  barCount?: number;
  widths?: number[];
  chords?: Tablature["chords"];
  emptyPositions?: Tablature["emptyPositions"];
  notes: TabNote[];
  rests: TabRest[];
}

export const durationChoices = [1, 2, 4, 8, 16, 32, 64, 128] as const;
const modifiers = {
  plain: 1,
  dotted: 1.5,
  doubleDotted: 1.75,
  triplet: 2 / 3,
  duplet: 3 / 2,
  quintuplet: 4 / 5
} as const;
export type DurationModifier = keyof typeof modifiers;

export function durationTicks(
  denominator: number,
  modifier: DurationModifier = "plain"
) {
  const base = (TAB_TICKS_PER_BEAT * 4) / denominator;
  return Math.round(base * modifiers[modifier] * 960) / 960;
}

const writtenDurations = new Map<
  number,
  { denominator: (typeof durationChoices)[number]; modifier: DurationModifier }
>();
for (const modifier of Object.keys(modifiers) as DurationModifier[])
  for (const denominator of durationChoices) {
    const ticks = durationTicks(denominator, modifier);
    if (!writtenDurations.has(ticks))
      writtenDurations.set(ticks, { denominator, modifier });
  }

export function durationParts(ticks: number) {
  return writtenDurations.get(ticks);
}

export function durationLabel(ticks: number) {
  const choice = durationParts(ticks);
  return choice
    ? `1/${choice.denominator}${{ plain: "", dotted: ".", doubleDotted: "..", triplet: " ×⅔", duplet: " ×³⁄₂", quintuplet: " ×⅘" }[choice.modifier]}`
    : `${Number((ticks / TAB_TICKS_PER_BEAT).toFixed(2))} ♩`;
}

const sameNote = (a: Pick<TabNote, "tick" | "string">, b: TabNote) =>
  roundTabTick(a.tick) === roundTabTick(b.tick) && a.string === b.string;

const dottedDurations = new Set(
  durationChoices.flatMap((value) => [
    durationTicks(value, "dotted"),
    durationTicks(value, "doubleDotted")
  ])
);

const longestDotted = Math.max(...dottedDurations);

/** A dotted sustain reserves its string until the exact release tick. */
export function dottedNoteEnd(note: TabNote): number | undefined {
  const duration = tabNoteDuration(note);
  if (!note.tuplet && dottedDurations.has(duration))
    return tabTickEnd(note.tick, duration);
}

export function reservedDottedEnd(
  notes: readonly TabNote[],
  position: Pick<TabNote, "tick" | "string">
) {
  for (
    let index = tabEventOffset(notes, position.tick) - 1;
    index >= 0;
    index--
  ) {
    const note = notes[index];
    if (tabTickEnd(note.tick, longestDotted) <= position.tick) break;
    if (note.string === position.string)
      return Math.max(position.tick, dottedNoteEnd(note) ?? position.tick);
  }
  return position.tick;
}

function result(
  finish: FinishTabEdit = normalizeTablature,
  value: Tablature
): TabEditResult {
  const maxEnd = barStart(value, TAB_MAX_BARS);
  if (
    value.notes.length + (value.rests?.length ?? 0) > TAB_MAX_NOTES ||
    (value.barCount ?? 1) > TAB_MAX_BARS ||
    value.notes.some(
      (note) => tabTickEnd(note.tick, tabNoteDuration(note)) > maxEnd
    ) ||
    value.rests?.some((rest) => tabTickEnd(rest.tick, rest.duration) > maxEnd)
  )
    return { error: "TabEditLimit" };
  const expressive =
    value.version === 3 ||
    value.chords?.some(({ tick }) => !Number.isInteger(tick)) ||
    value.notes.some(
      (note) =>
        Object.keys(note).some(
          (key) => !["tick", "string", "fret", "duration"].includes(key)
        ) ||
        !Number.isInteger(note.tick) ||
        !Number.isInteger(tabNoteDuration(note))
    ) ||
    value.rests?.some(
      (rest) => !Number.isInteger(rest.tick) || !Number.isInteger(rest.duration)
    );
  const tab = finish({
    ...value,
    version: expressive ? 3 : value.version
  });
  return tab ? { tab } : { error: "TabRestCollision" };
}

/** Never silently overwrite another note when changing its string or position. */
export function putTabNote(
  tab: Tablature,
  note: TabNote,
  previous?: Pick<TabNote, "tick" | "string">,
  finish?: FinishTabEdit
): TabEditResult {
  const notes = previous
    ? tab.notes.filter((entry) => !sameNote(previous, entry))
    : tab.notes.slice();
  if (
    notes.some((entry) => sameNote(note, entry)) ||
    (tab.instrument !== "drums" &&
      (!previous || !sameNote(previous, note)) &&
      reservedDottedEnd(notes, note) > note.tick)
  )
    return { error: "TabNoteCollision" };
  // Preserve the editor's tick/string order so a local edit does not force
  // the normalizer to deduplicate and sort the entire score.
  const tick = roundTabTick(note.tick);
  let index = tabEventOffset(notes, tick);
  while (notes[index]?.tick === tick && notes[index].string < note.string)
    index++;
  notes.splice(index, 0, note);
  return result(finish, {
    ...tab,
    notes,
    emptyPositions: tab.emptyPositions?.filter(
      (entry) => !sameNote(entry, note)
    )
  });
}

export function pitchFingerings(
  tab: Tablature,
  position: Pick<TabNote, "tick" | "string">,
  midi: number,
  previous?: TabNote
) {
  const occupied = new Set<number>();
  for (
    let i = tabEventOffset(tab.notes, position.tick);
    tab.notes[i]?.tick === position.tick;
    i++
  ) {
    const note = tab.notes[i];
    if (note !== previous) occupied.add(note.string);
  }
  return (tab.tuning ?? TAB_TUNING)
    .flatMap((open, string) => {
      const fret = midi - open;
      return fret >= 0 &&
        fret <= 24 &&
        !occupied.has(string) &&
        reservedDottedEnd(tab.notes, { tick: position.tick, string }) ===
          position.tick
        ? [{ string, fret }]
        : [];
    })
    .sort(
      (a, b) =>
        a.fret - b.fret ||
        Math.abs(a.string - position.string) -
          Math.abs(b.string - position.string)
    );
}

export function scoreChordFrets(
  name: string,
  tuning: readonly number[] = TAB_TUNING
) {
  let frets: (number | null)[] | undefined = selectedChordShape(name)?.frets;
  if (tuning.length === 4 && frets) {
    // Keep the lowest sounding pitch class of the selected chord shape.
    const low = frets.findIndex((fret) => fret !== null);
    if (low < 0) return undefined;
    const root = TAB_TUNING[low] + frets[low]!;
    const offset = (((root - tuning[0]) % 12) + 12) % 12;
    const lane = tuning.reduce(
      (last, open, i) => (open <= tuning[0] + offset ? i : last),
      0
    );
    return tuning.map((open, index) =>
      index === lane ? tuning[0] + offset - open : null
    );
  }
  if (name.endsWith("4") && !name.endsWith("sus4")) {
    const root = scoreRoot(name.slice(0, -1));
    const fret = (root - (tuning[0] % 12) + 12) % 12;
    const fourth = tuning[0] + fret + 5;
    const nextFret = fourth - tuning[1];
    frets =
      nextFret >= 0 ? [fret, nextFret, null, null, null, null] : undefined;
  } else if (frets && tuning !== TAB_TUNING) {
    frets = frets.map((fret, string) =>
      fret === null ? null : fret + TAB_TUNING[string] - tuning[string]
    );
  }
  return frets?.some((fret) => fret !== null && (fret < 0 || fret > 24))
    ? undefined
    : frets?.slice(0, tuning.length);
}

// Normalized rests are ordered and disjoint. Only the two boundary
// rests can leave a fragment after an insertion.
function clearRests(rests: TabRest[], note: TabNote) {
  const end = tabTickEnd(note.tick, tabNoteDuration(note));
  let first = tabEventOffset(rests, note.tick);
  const before = rests[first - 1];
  if (before && tabTickEnd(before.tick, before.duration) > note.tick) first--;
  const after = tabEventOffset(rests, end);
  if (after <= first) return rests;
  const left = rests[first];
  const right = rests[after - 1];
  const release = tabTickEnd(right.tick, right.duration);
  const result = rests.slice(0, first);
  if (left.tick < note.tick)
    result.push({ ...left, duration: roundTabTick(note.tick - left.tick) });
  if (release > end)
    result.push({ tick: end, duration: roundTabTick(release - end) });
  return result.concat(rests.slice(after));
}

export function putScoreEvents(
  tab: Tablature,
  notes: TabNote[],
  chord?: string,
  finish?: FinishTabEdit
): TabEditResult {
  if (!notes.length) return { error: "TabEditLimit" };
  const collision = notes.some((note) =>
    tab.notes.some(
      (entry) =>
        entry.string === note.string &&
        entry.tick < tabTickEnd(note.tick, tabNoteDuration(note)) &&
        note.tick < tabTickEnd(entry.tick, tabNoteDuration(entry))
    )
  );
  if (collision) return { error: "TabNoteCollision" };
  const rests = notes.reduce(clearRests, tab.rests ?? []);
  const merged = tab.notes.slice();
  for (const note of notes) {
    let index = tabEventOffset(merged, note.tick);
    while (
      merged[index]?.tick === note.tick &&
      merged[index].string <= note.string
    )
      index++;
    merged.splice(index, 0, note);
  }
  return result(finish, {
    ...tab,
    version: 3,
    notes: merged,
    ...(tab.rests ? { rests } : {}),
    ...(chord
      ? {
          chords: [
            ...(tab.chords ?? []).filter(
              (entry) => entry.tick !== notes[0].tick
            ),
            { tick: notes[0].tick, name: chord }
          ].sort((left, right) => left.tick - right.tick)
        }
      : {})
  });
}

export function putTabRest(
  tab: Tablature,
  rest: TabRest,
  previousTick?: number,
  finish?: FinishTabEdit
): TabEditResult {
  const rests = (tab.rests ?? []).filter(
    (entry) => entry.tick !== previousTick
  );
  if (rests.some((entry) => entry.tick === rest.tick))
    return { error: "TabRestCollision" };
  return result(finish, { ...tab, rests: [...rests, rest] });
}

export function meterEditTick(
  before: Tablature,
  after: Tablature,
  tick: number
) {
  return before.grid
    ? roundTabTick(audioTick(after, audioTime(before, tick)))
    : tick;
}

export function changeTabMeter(
  tab: Tablature,
  beatsPerBar: number,
  beatUnit: 2 | 4 | 8,
  finish?: FinishTabEdit
): TabEditResult {
  const previousLength = tablatureLength(tab);
  const next = { ...tab, beatsPerBar, beatUnit };
  const newTicks = tabBarTicks(next);
  const barCount = Math.ceil(previousLength / newTicks);
  if (barCount > TAB_MAX_BARS) return { error: "TabEditLimit" };
  const repeats = tab.repeats?.map(({ startBar, endBar, ...settings }) => ({
    ...settings,
    startBar: Math.floor(barStart(tab, startBar) / newTicks),
    endBar: Math.ceil(barStart(tab, endBar + 1) / newTicks) - 1
  }));
  if (
    repeats?.some(
      (repeat, index) =>
        index > 0 && repeat.startBar <= repeats[index - 1].endBar
    )
  )
    return { error: "TabRepeatOverlap" };
  if (tab.grid) {
    // Sample the original clock at the new beat boundaries, including any
    // partial bar at the end of the measured section.
    const measured = barStart(tab, tab.grid.length);
    next.grid = Array.from(
      { length: Math.ceil(measured / newTicks) },
      (_, i) => ({
        tick: i * newTicks,
        numerator: beatsPerBar,
        denominator: beatUnit,
        beats: Array.from({ length: beatsPerBar + 1 }, (_, beat) =>
          audioTime(tab, i * newTicks + beat * tabBeatTicks(next))
        )
      })
    );
  }
  // A coarser beat can contain several original tempi. Preserve the time
  // of each event boundary when interpolating within that beat.
  const coarser = tab.grid?.some((bar) => bar.denominator > beatUnit);
  const rebase = (tick: number) => meterEditTick(tab, next, tick);
  const move = <T extends TabRest | TabNote>(event: T) => {
    const tick = rebase(event.tick);
    const span = (duration: number) =>
      roundTabTick(rebase(tabTickEnd(event.tick, duration)) - tick);
    return {
      ...event,
      tick,
      duration: span(event.duration ?? TAB_TICKS_PER_BEAT),
      ...("ringTicks" in event && event.ringTicks !== undefined
        ? { ringTicks: span(event.ringTicks) }
        : {})
    };
  };
  const events = (part: Tablature) =>
    coarser
      ? {
          notes: part.notes.map(move),
          rests: part.rests?.map(move),
          emptyPositions: part.emptyPositions?.map(move),
          chords: part.chords?.map((chord) => ({
            ...chord,
            tick: rebase(chord.tick)
          }))
        }
      : {};
  return result(finish, {
    ...next,
    ...events(tab),
    barCount,
    tracks: tab.tracks?.map((track) => ({
      ...track,
      ...events(track),
      beatsPerBar,
      beatUnit,
      barCount: Math.ceil(
        tablatureLength({
          ...track,
          beatsPerBar: tab.beatsPerBar,
          beatUnit: tab.beatUnit
        }) / newTicks
      )
    })),
    repeats
  });
}

/** Copy attacks in this bar. Sustain is cropped at its right boundary. */
export function copyTabBar(tab: Tablature, bar: number): TabBarClipboard {
  return copyTabBars(tab, bar, bar);
}

function copyRests(rests: TabRest[], start: number, end: number): TabRest[] {
  let first = tabEventOffset(rests, start);
  const previous = rests[first - 1];
  if (previous && tabTickEnd(previous.tick, previous.duration) > start) first--;
  return rests.slice(first, tabEventOffset(rests, end)).map((rest) => {
    const from = Math.max(start, rest.tick);
    const to = Math.min(end, tabTickEnd(rest.tick, rest.duration));
    return {
      tick: roundTabTick(from - start),
      duration: roundTabTick(to - from)
    };
  });
}

export function copyTabBars(
  tab: Tablature,
  first: number,
  last: number
): TabBarClipboard {
  const start = barStart(tab, first),
    end = barStart(tab, last + 1);
  const ticks = barStart(tab, first + 1) - start;
  const empty = tab.emptyPositions && sortedEmptyPositions(tab.emptyPositions);
  return {
    ticks,
    ...(tab.instrument ? { instrument: tab.instrument } : {}),
    ...(last > first ? { barCount: last - first + 1 } : {}),
    ...(tab.grid
      ? {
          widths: Array.from(
            { length: last - first + 1 },
            (_, i) => barStart(tab, first + i + 1) - barStart(tab, first + i)
          )
        }
      : {}),
    chords: tab.chords
      ?.slice(
        tabEventOffset(tab.chords, start),
        tabEventOffset(tab.chords, end)
      )
      .map((chord) => ({ ...chord, tick: roundTabTick(chord.tick - start) })),
    emptyPositions: empty
      ?.slice(tabEventOffset(empty, start), tabEventOffset(empty, end))
      .map((entry) => ({
        ...entry,
        tick: roundTabTick(entry.tick - start),
        duration: roundTabTick(Math.min(entry.duration, end - entry.tick))
      })),
    notes: tab.notes
      .slice(tabEventOffset(tab.notes, start), tabEventOffset(tab.notes, end))
      .map((note) => ({
        ...note,
        tick: roundTabTick(note.tick - start),
        duration: roundTabTick(Math.min(tabNoteDuration(note), end - note.tick))
      })),
    rests: copyRests(tab.rests ?? [], start, end)
  };
}

function spliceBarNotes(
  notes: TabNote[],
  start: number,
  end: number,
  shift: number,
  copied: TabNote[] = []
) {
  const edited: TabNote[] = [];
  // Keep overlapping clipboard data last so normalization still resolves
  // duplicate attacks in favor of the paste.
  let pending = copied.length > 0;
  const fits = copied.every(
    (note) => roundTabTick(note.tick + start) < roundTabTick(end + shift)
  );
  const paste = () => {
    for (const note of copied)
      edited.push({ ...note, tick: note.tick + start });
    pending = false;
  };
  for (const note of notes) {
    if (note.tick < start) {
      const duration = roundTabTick(
        Math.min(tabNoteDuration(note), start - note.tick)
      );
      edited.push(duration === note.duration ? note : { ...note, duration });
    } else if (note.tick >= end) {
      if (pending && fits) paste();
      edited.push(shift ? { ...note, tick: note.tick + shift } : note);
    }
  }
  if (pending) paste();
  return edited;
}

const clipRest = <T extends TabRest>(rest: T, end: number): T => ({
  ...rest,
  duration: Math.min(rest.duration, end - rest.tick)
});

// Structural edits preserve the unaffected local tempi. Rebase both tick
// and audio coordinates once instead of stretching the remaining music.
function spliceMeasure(
  tab: Tablature,
  bar: number,
  operation: "insert" | "duplicate" | "delete"
): Partial<Tablature> {
  if (!tab.grid) return {};
  // A duplicate inherits the preceding measure's timing on every track.
  // Pickups and incomplete endings can only occur at the edges.
  const previous = operation === "duplicate" ? tab.grid[bar - 1] : undefined;
  const source =
    previous && !previous.pickup && !previous.incomplete
      ? previous
      : tab.grid[bar];
  if (!source) return {};
  const rows = tab.grid.slice();
  if (operation === "delete") rows.splice(bar, 1);
  else rows.splice(bar, 0, source);
  // Clearing the only bar leaves its timing in place, including the wider
  // tempo range supported by measured scores.
  if (!rows.length && (tab.barCount ?? 1) === 1) return {};
  // Bars appended beyond the grid inherit the opening meter. Make that
  // timing explicit before a different measure becomes the new default.
  if (
    operation === "delete" &&
    bar === 0 &&
    tab.grid.length < (tab.barCount ?? 1) &&
    (rows[0]?.numerator !== tab.beatsPerBar ||
      rows[0].denominator !== tab.beatUnit)
  ) {
    // An incomplete ending now inside the grid must keep its actual width.
    const last = rows.at(-1);
    if (last?.incomplete)
      rows[rows.length - 1] = { ...last, numerator: last.beats.length - 1 };
    const start = barStart(tab, tab.grid.length);
    const appended = {
      tick: start,
      numerator: tab.beatsPerBar,
      denominator: tab.beatUnit ?? 4,
      beats: Array.from({ length: tab.beatsPerBar + 1 }, (_, beat) =>
        audioTime(tab, start + beat * tabBeatTicks(tab))
      )
    };
    for (let i = tab.grid.length; i < (tab.barCount ?? 1); i++)
      rows.push(appended);
  }
  let tick = 0,
    time = tab.grid[0].beats[0];
  const grid = rows.map((source, index): ScoreBar => {
    const { numerator, denominator } = source;
    const partial = source.beats.length <= numerator;
    const beats = source.beats.map((v) => time + (v - source.beats[0]));
    const incomplete = source.incomplete && index === rows.length - 1;
    if (partial && !(source.pickup && index === 0) && !incomplete) {
      const step = (beats.at(-1)! - beats[0]) / (beats.length - 1);
      while (beats.length <= numerator) beats.push(beats.at(-1)! + step);
    }
    const row = {
      tick,
      numerator,
      denominator,
      beats,
      ...(source.pickup && index === 0 ? { pickup: true as const } : {}),
      ...(incomplete ? { incomplete: true as const } : {})
    };
    tick += barWidth(row);
    time = beats.at(-1)!;
    return row;
  });
  return {
    grid,
    beatsPerBar: grid[0].numerator,
    beatUnit: grid[0].denominator
  };
}

/** Insert before bar, or append when bar equals the current bar count. */
export function insertTabBar(
  tab: Tablature,
  bar: number,
  clipboard?: TabBarClipboard,
  finish?: FinishTabEdit,
  operation: "insert" | "duplicate" = "insert"
): TabEditResult {
  if (bar === 0 && tab.grid?.[0].pickup) bar = 1;
  const count = scoreBars(tab, tablatureLength(tab));
  if (bar < 0 || bar > count || count >= TAB_MAX_BARS)
    return { error: "TabEditLimit" };
  // Inserting before an incomplete ending creates a full measure.
  const splice = spliceMeasure(tab, bar, operation);
  const inserted = splice.grid?.[bar];
  const ticks = inserted ? barWidth(inserted) : tabBarTicks(tab);
  if (clipboard && clipboard.ticks !== ticks)
    return { error: "TabClipboardMeter" };
  const start = barStart(tab, bar);
  return result(finish, {
    ...tab,
    ...splice,
    barCount: count + 1,
    emptyPositions: [
      ...(tab.emptyPositions ?? []).map((entry) =>
        entry.tick >= start
          ? { ...entry, tick: entry.tick + ticks }
          : clipRest(entry, start)
      ),
      ...(clipboard?.emptyPositions ?? []).map((entry) => ({
        ...entry,
        tick: entry.tick + start
      }))
    ],
    repeats: tab.repeats?.map(({ startBar, endBar, ...settings }) => ({
      ...settings,
      startBar: startBar + Number(bar <= startBar),
      endBar: endBar + Number(bar <= endBar)
    })),
    chords: [
      ...(tab.chords ?? []).map((chord) =>
        chord.tick >= start ? { ...chord, tick: chord.tick + ticks } : chord
      ),
      ...(clipboard?.chords ?? []).map((chord) => ({
        ...chord,
        tick: chord.tick + start
      }))
    ].sort((a, b) => a.tick - b.tick),
    notes: spliceBarNotes(tab.notes, start, start, ticks, clipboard?.notes),
    rests: [
      ...(tab.rests ?? []).map((rest) =>
        rest.tick >= start
          ? { ...rest, tick: rest.tick + ticks }
          : clipRest(rest, start)
      ),
      ...(clipboard?.rests.map((rest) => ({
        ...rest,
        tick: rest.tick + start
      })) ?? [])
    ]
  });
}

/** Removing the only bar leaves one empty bar. Earlier sustains end at the cut. */
export function deleteTabBar(
  tab: Tablature,
  bar: number,
  finish?: FinishTabEdit
): TabEditResult {
  const count = scoreBars(tab, tablatureLength(tab));
  const ticks = barStart(tab, bar + 1) - barStart(tab, bar);
  if (bar < 0 || bar >= count) return { error: "TabEditLimit" };
  const start = barStart(tab, bar);
  const end = start + ticks;
  return result(finish, {
    ...tab,
    ...spliceMeasure(tab, bar, "delete"),
    barCount: Math.max(1, count - 1),
    emptyPositions: tab.emptyPositions?.flatMap((entry) =>
      entry.tick < start
        ? [clipRest(entry, start)]
        : entry.tick >= end
          ? [{ ...entry, tick: entry.tick - ticks }]
          : []
    ),
    repeats: tab.repeats
      ?.filter(({ startBar, endBar }) => startBar !== bar || endBar !== bar)
      .map(({ startBar, endBar, ...settings }) => ({
        ...settings,
        startBar: startBar - Number(bar < startBar),
        endBar: endBar - Number(bar <= endBar)
      })),
    chords: tab.chords
      ?.filter(({ tick }) => tick < start || tick >= end)
      .map((chord) =>
        chord.tick >= end ? { ...chord, tick: chord.tick - ticks } : chord
      ),
    notes: spliceBarNotes(tab.notes, start, end, -ticks),
    rests: (tab.rests ?? [])
      .filter((rest) => rest.tick < start || rest.tick >= end)
      .map((rest) =>
        rest.tick >= end
          ? { ...rest, tick: rest.tick - ticks }
          : clipRest(rest, start)
      )
  });
}

/** Replace this bar, preserving the placement of all later bars. Undo is one edit. */
export function pasteTabBar(
  tab: Tablature,
  bar: number,
  clipboard: TabBarClipboard,
  finish?: FinishTabEdit
): TabEditResult {
  const count = scoreBars(tab, tablatureLength(tab));
  const ticks = barStart(tab, bar + 1) - barStart(tab, bar);
  if (clipboard.ticks !== ticks) return { error: "TabClipboardMeter" };
  const stop = bar + (clipboard.barCount ?? 1);
  if (bar < 0 || bar >= count || stop > TAB_MAX_BARS)
    return { error: "TabEditLimit" };
  const start = barStart(tab, bar);
  const end = barStart(tab, stop);
  for (let i = bar; i < stop; i++)
    if (
      barStart(tab, i + 1) - barStart(tab, i) !==
      (clipboard.widths?.[i - bar] ?? clipboard.ticks)
    )
      return { error: "TabClipboardMeter" };
  return result(finish, {
    ...tab,
    barCount: Math.max(count, stop),
    emptyPositions: [
      ...(tab.emptyPositions ?? [])
        .filter(({ tick }) => tick < start || tick >= end)
        .map((entry) => (entry.tick < start ? clipRest(entry, start) : entry)),
      ...(clipboard.emptyPositions ?? []).map((entry) => ({
        ...entry,
        tick: entry.tick + start
      }))
    ],
    chords: [
      ...(tab.chords ?? []).filter(({ tick }) => tick < start || tick >= end),
      ...(clipboard.chords ?? []).map((chord) => ({
        ...chord,
        tick: chord.tick + start
      }))
    ].sort((a, b) => a.tick - b.tick),
    notes: spliceBarNotes(tab.notes, start, end, 0, clipboard.notes),
    rests: [
      ...(tab.rests ?? [])
        .filter((rest) => rest.tick < start || rest.tick >= end)
        .map((rest) => (rest.tick < start ? clipRest(rest, start) : rest)),
      ...clipboard.rests.map((rest) => ({ ...rest, tick: rest.tick + start }))
    ]
  });
}

/** Rhythm coverage counts simultaneous chord notes once, including tied sustains. */
export function tabBarCoverage(tab: Tablature, bar: number) {
  const start = barStart(tab, bar),
    end = barStart(tab, bar + 1),
    size = end - start;
  const events: { start: number; end: number; tied: boolean }[] = [];
  const add = (tick: number, duration: number, tied: boolean) => {
    if (tick >= end) return;
    const release = tabTickEnd(tick, duration);
    if (release > start) events.push({ start: tick, end: release, tied });
  };
  // A continuous transcribed note is split into tied heads at the barline.
  for (const note of tab.notes)
    add(
      note.tick,
      tabNoteDuration(note),
      note.tie === true || (!!tab.grid && note.attackSeconds !== undefined)
    );
  for (const rest of tab.rests ?? []) add(rest.tick, rest.duration, false);
  events.sort((a, b) => a.start - b.start);
  let covered = 0,
    at = start;
  for (const event of events) {
    const from = Math.max(start, event.start),
      to = Math.min(end, event.end);
    covered += Math.max(0, to - Math.max(at, from));
    at = Math.max(at, to);
  }
  return {
    covered: roundTabTick(covered),
    expected: size,
    overflow: events.some(
      (event) => event.start >= start && event.end > end && !event.tied
    )
  };
}

export function copyTabSelection(
  tab: Tablature,
  start: number,
  end: number,
  only?: Pick<TabNote, "tick"> & Partial<Pick<TabNote, "string">>
): TabBarClipboard {
  return {
    ticks: roundTabTick(end - start),
    ...(tab.instrument ? { instrument: tab.instrument } : {}),
    notes: tab.notes
      .slice(tabEventOffset(tab.notes, start), tabEventOffset(tab.notes, end))
      .filter(
        (note) =>
          !only ||
          (note.tick === only.tick &&
            (only.string === undefined || note.string === only.string))
      )
      .map((note) => ({
        ...note,
        tick: roundTabTick(note.tick - start),
        duration: roundTabTick(
          Math.min(tabNoteDuration(note), end - note.tick)
        ),
        ...(note.techniques ? { techniques: [...note.techniques] } : {}),
        ...(note.tuplet ? { tuplet: { ...note.tuplet } } : {})
      })),
    rests: only ? [] : copyRests(tab.rests ?? [], start, end)
  };
}

/** Keep removed notes' exact insertion positions without adding rhythmic events. */
export function deleteTabSelection(
  tab: Tablature,
  removed: TabNote[],
  range?: { start: number; end: number },
  finish?: FinishTabEdit
): TabEditResult {
  const removedNotes = new Set(removed);
  const notes = tab.notes.filter((note) => !removedNotes.has(note));
  const rests = range
    ? (tab.rests ?? []).flatMap((rest) => {
        const end = tabTickEnd(rest.tick, rest.duration);
        if (end <= range.start || rest.tick >= range.end) return [rest];
        return [
          ...(rest.tick < range.start
            ? [{ ...rest, duration: roundTabTick(range.start - rest.tick) }]
            : []),
          ...(end > range.end
            ? [{ tick: range.end, duration: roundTabTick(end - range.end) }]
            : [])
        ];
      })
    : tab.rests;
  return result(finish, {
    ...tab,
    barCount: scoreBars(tab, tablatureLength(tab)),
    notes,
    rests,
    emptyPositions: [
      ...(tab.emptyPositions ?? []),
      ...removed.map((note) => ({
        string: note.string,
        tick: note.tick,
        duration: tabNoteDuration(note)
      }))
    ]
  });
}

/** Paste is atomic and never overwrites an occupied string or a sounding rest. */
export function pasteTabSelection(
  tab: Tablature,
  at: number,
  clipboard: TabBarClipboard,
  string?: number,
  finish?: FinishTabEdit
): TabEditResult {
  const notes = clipboard.notes.map((note) => ({
    ...note,
    tick: tabTickEnd(at, note.tick),
    string:
      string !== undefined && clipboard.notes.length === 1
        ? string
        : note.string
  }));
  // The score is ordered by tick. Only simultaneous notes can collide.
  for (const note of notes) {
    for (
      let i = tabEventOffset(tab.notes, note.tick);
      i < tab.notes.length && tab.notes[i].tick === note.tick;
      i++
    ) {
      if (sameNote(note, tab.notes[i])) return { error: "TabNoteCollision" };
    }
  }
  const end = tabTickEnd(at, clipboard.ticks);
  const rests = (tab.rests ?? []).flatMap((rest) =>
    rest.tick >= end || tabTickEnd(rest.tick, rest.duration) <= at
      ? [rest]
      : [
          ...(rest.tick < at
            ? [{ tick: rest.tick, duration: roundTabTick(at - rest.tick) }]
            : []),
          ...(tabTickEnd(rest.tick, rest.duration) > end
            ? [
                {
                  tick: end,
                  duration: roundTabTick(
                    tabTickEnd(rest.tick, rest.duration) - end
                  )
                }
              ]
            : [])
        ]
  );
  return result(finish, {
    ...tab,
    version: 3,
    barCount: Math.max(tab.barCount ?? 1, scoreBars(tab, end)),
    notes: [...tab.notes, ...notes],
    rests: [
      ...rests,
      ...clipboard.rests.map((rest) => ({
        ...rest,
        tick: tabTickEnd(at, rest.tick)
      }))
    ]
  });
}
