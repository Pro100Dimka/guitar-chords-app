import type { Tablature } from "./tablature";

/** Absolute audio seconds at each notated beat, including the right edge.
 * Musical ticks, in contrast, are relative to the start of the score. */
export interface ScoreBar {
  tick: number;
  numerator: number;
  denominator: 2 | 4 | 8;
  beats: number[];
  pickup?: true;
  /** A selection may end within its last measure. */
  incomplete?: true;
}
type Timeline = Pick<
  Tablature,
  "grid" | "tempo" | "beatsPerBar" | "beatUnit" | "audioOffset" | "sourceTempo"
>;
const unit = (bar: ScoreBar) => 96 / bar.denominator;
export const barWidth = (bar: ScoreBar) => (bar.beats.length - 1) * unit(bar);
const width = (tab: Timeline) => (tab.beatsPerBar * 96) / (tab.beatUnit ?? 4);

export function readGrid(
  value: unknown,
  limit: number,
  source: "recording" | "tablature" = "recording"
): ScoreBar[] | undefined {
  if (!Array.isArray(value) || !value.length || value.length > limit) return;
  const grid: ScoreBar[] = [];
  let tick = 0,
    time = -1;
  for (const row of value) {
    if (!row || typeof row !== "object") return;
    const { numerator, denominator, beats, pickup, incomplete } = row;
    const validMeter =
      source === "tablature"
        ? Number.isInteger(numerator) &&
          numerator >= 1 &&
          numerator <= 32 &&
          [2, 4, 8].includes(denominator)
        : (denominator === 4 && [2, 3, 4, 5, 6, 7].includes(numerator)) ||
          (denominator === 8 && [6, 7, 9, 12].includes(numerator));
    if (
      !validMeter ||
      (pickup !== undefined && (pickup !== true || grid.length !== 0)) ||
      (incomplete !== undefined &&
        (incomplete !== true || grid.length !== value.length - 1)) ||
      !Array.isArray(beats) ||
      beats.length < 2 ||
      beats.length > numerator + 1 ||
      (!pickup && !incomplete && beats.length !== numerator + 1) ||
      (row.tick !== undefined && row.tick !== tick) ||
      beats.includes(undefined) ||
      !beats.every(
        (b: unknown, i: number) =>
          typeof b === "number" &&
          Number.isFinite(b) &&
          b >= 0 &&
          b <= 86400 &&
          (i ? b > beats[i - 1] : !grid.length || Math.abs(b - time) < 0.0001)
      )
    )
      return;
    const bar: ScoreBar = {
      tick,
      numerator,
      denominator,
      beats: [...beats],
      ...(pickup ? { pickup: true } : {}),
      ...(incomplete ? { incomplete: true } : {})
    };
    if (grid.length) bar.beats[0] = time;
    if (bar.beats[1] <= bar.beats[0]) return;
    time = bar.beats.at(-1)!;
    grid.push(bar);
    tick += barWidth(bar);
  }
  return grid;
}
export function barStart(tab: Timeline, index: number): number {
  const bars = tab.grid;
  if (!bars?.length || index < 0) return index * width(tab);
  if (index < bars.length) return bars[index].tick;
  const last = bars[bars.length - 1];
  return last.tick + barWidth(last) + (index - bars.length) * width(tab);
}
function locate(bars: ScoreBar[], value: number, byTime: boolean): number {
  let low = 0,
    high = bars.length;
  while (low + 1 < high) {
    const mid = (low + high) >>> 1;
    if ((byTime ? bars[mid].beats[0] : bars[mid].tick) <= value) low = mid;
    else high = mid;
  }
  return low;
}
export function barAt(tab: Timeline, tick: number): number {
  const grid = tab.grid;
  if (!grid?.length || tick < 0) return Math.floor(tick / width(tab));
  const end = barStart(tab, grid.length);
  return tick >= end
    ? grid.length + Math.floor((tick - end) / width(tab))
    : locate(grid, tick, false);
}
export function beatAt(tab: Timeline, tick: number): number {
  const measure = tab.grid?.[barAt(tab, tick)];
  return measure ? unit(measure) : 96 / (tab.beatUnit ?? 4);
}
export function barOffset(tab: Timeline, tick: number): number {
  return tick - barStart(tab, barAt(tab, tick));
}
export function scoreBars(tab: Tablature, length: number): number {
  return Math.max(1, barAt(tab, Math.max(0, length - 1 / 1920)) + 1);
}
export function audioTime(tab: Timeline, tick: number): number {
  const grid = tab.grid;
  const rate = ((tab.sourceTempo ?? tab.tempo) * 24) / 60;
  if (!grid?.length) return (tab.audioOffset ?? 0) + tick / rate;
  const bar = grid[locate(grid, tick, false)];
  const pos = (tick - bar.tick) / unit(bar);
  const beats = bar.beats;
  if (pos >= beats.length - 1)
    return beats.at(-1)! + (tick - bar.tick - barWidth(bar)) / rate;
  const i = Math.max(0, Math.floor(pos));
  return beats[i] + (pos - i) * (beats[i + 1] - beats[i]);
}
export function audioTick(tab: Timeline, time: number): number {
  const grid = tab.grid;
  const rate = ((tab.sourceTempo ?? tab.tempo) * 24) / 60;
  if (!grid?.length) return (time - (tab.audioOffset ?? 0)) * rate;
  const bar = grid[locate(grid, time, true)],
    beats = bar.beats;
  if (time >= beats.at(-1)!)
    return bar.tick + barWidth(bar) + (time - beats.at(-1)!) * rate;
  let i = 0;
  while (beats[i + 1] <= time) i++;
  return (
    bar.tick + unit(bar) * (i + (time - beats[i]) / (beats[i + 1] - beats[i]))
  );
}
// Keep practice speed independent of the recorded rubato, including after a tempo edit.
export function performedTick(tab: Timeline, tick: number) {
  return tab.grid
    ? ((audioTime(tab, tick) - tab.grid[0].beats[0]) *
        (tab.sourceTempo ?? tab.tempo) *
        24) /
        60
    : tick;
}
export function musicalTick(tab: Timeline, performed: number) {
  return tab.grid
    ? audioTick(
        tab,
        tab.grid[0].beats[0] +
          (performed * 60) / ((tab.sourceTempo ?? tab.tempo) * 24)
      )
    : performed;
}
