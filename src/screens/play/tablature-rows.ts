import {
  barAt,
  barStart,
  performedTick,
  scoreBars
} from "../../components/score-grid";
import { durationChoices, durationTicks } from "./tablature-editor";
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

export type StaffRow = {
  bar: number;
  start: number;
  end: number;
  fraction?: number;
};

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
  if (
    tabBarTicks(left) !== tabBarTicks(right) ||
    left.grid !== right.grid ||
    (left.grid &&
      (left.sourceTempo ?? left.tempo) !==
        (right.sourceTempo ?? right.tempo)) ||
    left.keySignature?.fifths !== right.keySignature?.fifths ||
    !sameEventPositions(left.notes, right.notes, tabNoteDuration) ||
    !sameEventPositions(left.emptyPositions, right.emptyPositions)
  )
    return false;
  const display = staffScore(left);
  // A fret or technique edit leaves every gap unchanged. Share the
  // generated rests, but keep the new notes and explicit rests separate.
  if (
    display !== left &&
    left.rests === right.rests &&
    !right.unmetered &&
    !displayScores.has(right) &&
    right.notes.some((note) => note.attackSeconds !== undefined)
  )
    displayScores.set(right, { ...right, rests: display.rests });
  return sameEventPositions(display.rests, staffScore(right).rests);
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
  length = tablatureLength(tab),
  maxBars = Infinity
) {
  const step = Math.max(1, Math.round(grid * 960));
  const bars = scoreBars(tab, length);
  const gutter = 64 + 7 * Math.abs(tab.keySignature?.fifths ?? 0);
  const capacity = Math.max(1, Math.floor((width - gutter) / 22));
  const extraByBar = new Map<number, Map<number, boolean>>();
  const add = (tick: number, movable = false) => {
    const units = Math.round(tick * 960);
    const bar = barAt(tab, units / 960);
    const offset = units - barStart(tab, bar) * 960;
    if (offset % step === 0) return;
    let ticks = extraByBar.get(bar);
    if (!ticks) {
      ticks = new Map();
      extraByBar.set(bar, ticks);
    }
    // An attack, rest or editable position always anchors a coincident release.
    ticks.set(offset, movable && ticks.get(offset) !== false);
  };
  tab.notes.forEach((note) => {
    add(note.tick);
    const release = tabTickEnd(note.tick, tabNoteDuration(note));
    if (release < length) add(release, Number.isFinite(maxBars));
  });
  staffScore(tab).rests?.forEach((rest) => add(rest.tick));
  tab.emptyPositions?.forEach((position) => add(position.tick));
  const rows: StaffRow[] = [];
  const rowForBar: number[] = [];
  let remaining = 0;
  let rowGap = Infinity;
  let lastBarGap = Infinity;
  for (let bar = 0; bar < bars; bar++) {
    const start = barStart(tab, bar);
    const end = barStart(tab, bar + 1);
    const extra = extraByBar.get(bar);
    let columns = Math.ceil(((end - start) * 960) / step);
    extra?.forEach((movable) => {
      if (!movable) columns++;
    });
    if (
      tab.grid &&
      bar &&
      (tab.grid[bar]?.denominator !== tab.grid[bar - 1]?.denominator ||
        tab.grid[bar]?.numerator !== tab.grid[bar - 1]?.numerator)
    )
      remaining = 0;
    // A few closely spaced attacks or tied releases can collide even when
    // the average column fits. A note head spans 9pt plus its 1.2pt outline.
    let gap = Infinity;
    let previous = performedTick(tab, start);
    let intervals = 1;
    if (columns <= capacity) {
      const offsets = [...(extra?.keys() ?? [])];
      for (let at = step; at < (end - start) * 960; at += step)
        offsets.push(at);
      for (const offset of offsets.sort((a, b) => a - b)) {
        // In the editor fitTiedHeads can distribute tied heads between anchors.
        if (extra?.get(offset)) {
          intervals++;
          continue;
        }
        const next = performedTick(tab, start + offset / 960);
        gap = Math.min(gap, (next - previous) / intervals);
        intervals = 1;
        previous = next;
      }
    }
    const finish = performedTick(tab, end);
    gap = Math.min(gap, (finish - previous) / intervals);
    const row = rows.at(-1);
    // An internal divider needs space on both sides. The end of the last
    // measure instead uses the right inset of the staff.
    const span = row ? finish - performedTick(tab, row.start) : 0;
    if (
      row &&
      bar - row.bar < maxBars &&
      columns <= remaining &&
      (width - gutter) * Math.min(rowGap, gap) >= 11 * span &&
      (width - gutter) * lastBarGap >= (8 + 2 + 8) * span
    ) {
      rowGap = Math.min(rowGap, gap);
      row.end = end;
      remaining -= columns;
    } else {
      // A dense measure gets a full row. The staff fits its columns to the paper.
      rows.push({ bar, start, end });
      rowGap = gap;
      lastBarGap = Infinity;
      remaining = Math.max(0, capacity - columns);
    }
    if (Number.isFinite(maxBars))
      lastBarGap = Math.min(lastBarGap, finish - previous);
    rowForBar[bar] = rows.length - 1;
  }
  // A short ending can use the preceding time scale if its cells still fit.
  const previous = rows.at(-2);
  const last = rows.at(-1);
  if (Number.isFinite(maxBars) && previous && last) {
    const start = performedTick(tab, last.start);
    const span = start - performedTick(tab, previous.start);
    const fraction = (performedTick(tab, last.end) - start) / span;
    if (
      fraction > 0 &&
      fraction < 1 &&
      (width - gutter) * fraction >= (capacity - remaining) * 22 &&
      (width - gutter) * rowGap >= 11 * span &&
      (width - gutter) * lastBarGap >= 18 * span
    )
      last.fraction = fraction;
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
