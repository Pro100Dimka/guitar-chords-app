import { barAt, barStart, scoreBars } from "../../components/score-grid";
import { dottedNoteEnd } from "./tablature-editor";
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
    sameEventPositions(left.notes, right.notes, dottedNoteEnd) &&
    sameEventPositions(left.rests, right.rests) &&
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

function upperBound(
  count: number,
  valueAt: (index: number) => number,
  target: number
) {
  let low = 0;
  let high = count;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (valueAt(middle) <= target) low = middle + 1;
    else high = middle;
  }
  return low;
}

/** Regular grid positions are implicit. Only off-grid event ticks and the bars
 * that start new rows need storage, even at the score's 1/960-tick resolution. */
export function indexStaffRows(
  tab: Tablature,
  width: number,
  grid = tabBeatTicks(tab),
  length = tablatureLength(tab)
) {
  const step = Math.max(1, Math.round(grid * 960));
  const bars = scoreBars(tab, length);
  const capacity = Math.max(6, Math.floor((width - 64) / 22));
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
  tab.rests?.forEach(add);
  tab.emptyPositions?.forEach(add);
  const groups: { bar: number; first: number; extra: number[] }[] = [];
  let count = 0;
  let remaining = 0;
  for (let bar = 0; bar < bars; bar++) {
    const extra = extraByBar.get(bar);
    const barSize = (barStart(tab, bar + 1) - barStart(tab, bar)) * 960;
    const columns = Math.ceil(barSize / step) + (extra?.size ?? 0);
    if (
      tab.grid &&
      bar &&
      (tab.grid[bar]?.denominator !== tab.grid[bar - 1]?.denominator ||
        tab.grid[bar]?.numerator !== tab.grid[bar - 1]?.numerator)
    )
      remaining = 0;
    if (columns <= remaining) {
      remaining -= columns;
      continue;
    }
    groups.push({
      bar,
      first: count,
      extra: extra ? [...extra].sort((a, b) => a - b) : []
    });
    const added = Math.ceil(columns / capacity);
    remaining = added * capacity - columns;
    count += added;
  }
  // VirtualizedList reads the same visible row for measurement, keys and render.
  const recent = new Map<number, StaffRow>();
  const get = (index: number): StaffRow => {
    const cached = recent.get(index);
    if (cached) return cached;
    const groupIndex =
      upperBound(groups.length, (i) => groups[i].first, index) - 1;
    const { bar, first, extra } = groups[groupIndex];
    const next = groups[groupIndex + 1];
    const tickAtColumn = (column: number) => {
      // Each extra follows all preceding regular columns and earlier extras.
      const rank = (i: number) => Math.ceil(extra[i] / step) + i;
      const after = upperBound(extra.length, rank, column);
      const offset =
        after && rank(after - 1) === column
          ? extra[after - 1]
          : (column - after) * step;
      return barStart(tab, bar) + offset / 960;
    };
    const column = (index - first) * capacity;
    const row = {
      bar,
      start: tickAtColumn(column),
      end:
        index + 1 === (next?.first ?? count)
          ? barStart(tab, next?.bar ?? bars)
          : tickAtColumn(column + capacity)
    };
    if (recent.size >= 64) recent.delete(recent.keys().next().value!);
    recent.set(index, row);
    return row;
  };
  const atTick = (tick: number) => {
    if (tick < 0 || tick >= length || !Number.isFinite(tick)) return -1;
    // A stored musical tick can land a few ulps below its integral subdivision.
    const raw = tick * 960;
    const nearest = Math.round(raw);
    const units = Math.abs(raw - nearest) < 0.000001 ? nearest : raw;
    const bar = barAt(tab, units / 960);
    const groupIndex = upperBound(groups.length, (i) => groups[i].bar, bar) - 1;
    const group = groups[groupIndex];
    if (bar !== group.bar) return (groups[groupIndex + 1]?.first ?? count) - 1;
    const offset = units - barStart(tab, bar) * 960;
    const priorExtras = upperBound(
      group.extra.length,
      (i) => group.extra[i],
      offset
    );
    return (
      group.first +
      Math.floor((Math.floor(offset / step) + priorExtras) / capacity)
    );
  };
  return { count, get, atTick };
}
