import { barAt, barStart, scoreBars } from "../../components/score-grid";
import {
  dottedNoteEnd,
  durationChoices,
  durationTicks
} from "./tablature-editor";
import {
  tabBarTicks,
  tabBeatTicks,
  tabEventOffset,
  tabNoteDuration,
  tabNotesByString,
  tabTickEnd,
  tablatureLength,
  type TabNote,
  type TabRest,
  type Tablature
} from "../../components/tablature";

export type StaffRow = { bar: number; start: number; end: number };

// A transcribed track stores written attacks, not the rests between them.
// Keep these glyphs out of the editable score: a real rest stops let-ring.
const displayScores = new WeakMap<Tablature, Tablature>();
const restLengths = durationChoices.map((value) => durationTicks(value));
const shortestRest = restLengths.at(-1)!;
const tripletLengths = durationChoices
  .flatMap((value) => [durationTicks(value), durationTicks(value, "triplet")])
  .filter(Number.isInteger);
export function staffScore(tab: Tablature): Tablature {
  if (!tab.grid?.length || tab.unmetered) return tab;
  const cached = displayScores.get(tab);
  if (cached) return cached;
  if (!tab.notes.some((note) => note.attackSeconds !== undefined)) {
    displayScores.set(tab, tab);
    return tab;
  }
  const explicit = tab.rests ?? [];
  const rests: (TabRest & { implicit?: true })[] = [];
  let noteIndex = 0,
    restIndex = 0,
    cursor = 0;
  for (let bar = 0; bar < tab.grid.length; bar++) {
    const start = barStart(tab, bar);
    const end = barStart(tab, bar + 1);
    const gap = (until: number) => {
      // The transcription grid mixes straight and triplet subdivisions.
      // Don't round a triplet gap to a shorter binary rest.
      if (cursor >= until) return;
      const binary =
        (until - start) % shortestRest === 0 &&
        (cursor - start) % shortestRest === 0;
      if (!binary && (!Number.isInteger(cursor) || !Number.isInteger(until)))
        return;
      const lengths = binary ? restLengths : tripletLengths;
      while (cursor < until) {
        const duration = lengths.find(
          (length) =>
            (cursor - start) % length === 0 && cursor + length <= until
        );
        if (!duration) break;
        rests.push({ tick: cursor, duration, implicit: true });
        cursor += duration;
      }
    };
    while (true) {
      const note = tab.notes[noteIndex];
      const rest = explicit[restIndex];
      const next = rest && (!note || rest.tick < note.tick) ? rest : note;
      if (!next || next.tick >= end) break;
      gap(next.tick);
      if (next === rest) {
        rests.push(rest);
        restIndex++;
        cursor = Math.max(cursor, tabTickEnd(rest.tick, rest.duration));
      } else {
        noteIndex++;
        cursor = Math.max(cursor, tabTickEnd(note.tick, tabNoteDuration(note)));
      }
    }
    gap(end);
    cursor = Math.max(cursor, end);
  }
  for (; restIndex < explicit.length; restIndex++)
    rests.push(explicit[restIndex]);
  const score = { ...tab, rests };
  displayScores.set(tab, score);
  return score;
}

function sameEventPositions<T extends { tick: number }>(
  left: readonly T[] | undefined,
  right: readonly T[] | undefined,
  release?: (event: T) => number | undefined
) {
  if (left === right) return true;
  if (!left || !right || left.length !== right.length) return false;
  return left.every((event, index) => {
    const next = right[index];
    return (
      event === next ||
      (event.tick === next.tick && release?.(event) === release?.(next))
    );
  });
}

export function sameStaffRowInputs(left: Tablature, right: Tablature) {
  return (
    tabBarTicks(left) === tabBarTicks(right) &&
    left.grid === right.grid &&
    left.keySignature?.fifths === right.keySignature?.fifths &&
    sameEventPositions(left.notes, right.notes, dottedNoteEnd) &&
    sameEventPositions(staffScore(left).rests, staffScore(right).rests) &&
    sameEventPositions(left.emptyPositions, right.emptyPositions)
  );
}

export function staffNotes(
  notes: Tablature["notes"],
  start: number,
  end: number
) {
  const first = tabEventOffset(notes, start);
  const visible = notes.slice(first, tabEventOffset(notes, end));
  if (first === 0) return visible;
  const carried: TabNote[] = [];
  for (const string of tabNotesByString(notes)) {
    const note = string[tabEventOffset(string, start) - 1];
    if (note && tabTickEnd(note.tick, tabNoteDuration(note)) > start)
      carried.push(note);
  }
  carried.sort(
    (left, right) => left.tick - right.tick || left.string - right.string
  );
  return [...carried, ...visible];
}

export function staffRests(
  rests: TabRest[] | undefined,
  start: number,
  end: number
) {
  if (!rests?.length) return rests;
  let first = tabEventOffset(rests, start);
  const carried = rests[first - 1];
  if (carried && tabTickEnd(carried.tick, carried.duration) > start) first--;
  return rests.slice(first, tabEventOffset(rests, end));
}

export function indexStaffRows(
  tab: Tablature,
  width: number,
  grid = tabBeatTicks(tab),
  length = tablatureLength(tab)
) {
  const step = Math.max(1, Math.round(grid * 960));
  const bars = scoreBars(tab, length);
  const gutter = 64 + 7 * Math.abs(tab.keySignature?.fifths ?? 0);
  const capacity = Math.max(1, Math.floor((width - gutter) / 22));
  const extraByBar = new Map<number, Set<number>>();
  const add = ({ tick }: { tick: number }) => {
    const units = Math.round(tick * 960);
    const bar = barAt(tab, units / 960);
    const offset = units - barStart(tab, bar) * 960;
    if (offset % step === 0) return;
    let ticks = extraByBar.get(bar);
    if (!ticks) {
      ticks = new Set();
      extraByBar.set(bar, ticks);
    }
    ticks.add(offset);
  };
  tab.notes.forEach((note) => {
    add(note);
    const release = dottedNoteEnd(note);
    if (release !== undefined && release < length) add({ tick: release });
  });
  staffScore(tab).rests?.forEach(add);
  tab.emptyPositions?.forEach(add);
  const rows: StaffRow[] = [];
  const rowForBar: number[] = [];
  let remaining = 0;
  for (let bar = 0; bar < bars; bar++) {
    const start = barStart(tab, bar);
    const end = barStart(tab, bar + 1);
    const columns =
      Math.ceil(((end - start) * 960) / step) +
      (extraByBar.get(bar)?.size ?? 0);
    if (
      tab.grid &&
      bar &&
      (tab.grid[bar]?.denominator !== tab.grid[bar - 1]?.denominator ||
        tab.grid[bar]?.numerator !== tab.grid[bar - 1]?.numerator)
    )
      remaining = 0;
    if (rows.length && columns <= remaining) {
      rows[rows.length - 1].end = end;
      remaining -= columns;
    } else {
      // A dense measure gets a full row. The staff fits its columns to the paper.
      rows.push({ bar, start, end });
      remaining = Math.max(0, capacity - columns);
    }
    rowForBar[bar] = rows.length - 1;
  }
  return {
    count: rows.length,
    get: (index: number) => rows[index],
    atTick: (tick: number) => {
      if (!Number.isFinite(tick) || tick < 0 || tick >= length) return -1;
      const units = tick * 960;
      const nearest = Math.round(units);
      const position =
        Math.abs(units - nearest) < 0.000001 ? nearest / 960 : tick;
      return rowForBar[barAt(tab, position)] ?? -1;
    }
  };
}
