/** Playback uses the same time axis for engraving, hit testing and animation.
 * Reserve half a short cell at the start for the first note head. */
export function playbackSpacing(
  columns: readonly number[],
  end: number,
  width: number
) {
  const start = columns[0];
  const span = end - start;
  let shortest = span;
  for (let i = 0; i < columns.length; i++)
    shortest = Math.min(shortest, (columns[i + 1] ?? end) - columns[i]);
  const inset = Math.min(14, (width * shortest) / (2 * span + shortest));
  const scale = (width - inset) / span;
  const center = (tick: number) =>
    inset + Math.max(0, Math.min(tick - start, span)) * scale;
  const tick = (x: number) =>
    start + Math.min(span, Math.max(0, x - inset) / scale);
  return { center, tick };
}
