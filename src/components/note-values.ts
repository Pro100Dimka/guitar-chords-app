// Match binary/dotted note values or a simple triplet/quintuplet component.
// A tied fragment has its own denominator, even when the ratio is unchanged.
const values = [1, 2, 4, 8, 16, 32, 64, 128];
const near = (a: number, b: number) => Math.abs(a - b) < 0.002;
export function writtenTuplet(ticks: number, division?: number) {
  for (const [actual, normal] of [
    [3, 2],
    [5, 4]
  ]) {
    if (division && division % actual !== 0) continue;
    const denominator = Math.round((96 * normal) / (ticks * actual));
    if (
      values.includes(denominator) &&
      near(ticks * actual, (96 * normal) / denominator)
    )
      return { actual, normal, denominator };
  }
}
export const isWrittenDuration = (ticks: number) =>
  values.some((d) => near(ticks, 96 / d) || near(ticks, 144 / d)) ||
  !!writtenTuplet(ticks);
