import { musicalTick, performedTick } from "../../components/score-grid";
import type { Tablature } from "../../components/tablature";

/** Playback uses the same time axis for engraving, hit testing and animation.
 * Reserve half a short cell at the start for the first note head. */
export function playbackSpacing(
  columns: readonly number[],
  end: number,
  width: number,
  tab: Tablature,
  editable: boolean
) {
  // The transport interpolates the recorded beats, which need not be equal.
  const start = performedTick(tab, columns[0]);
  const span = performedTick(tab, end) - start;
  let shortest = span;
  let previous = start;
  for (let i = 1; i <= columns.length; i++) {
    const next = performedTick(tab, columns[i] ?? end);
    shortest = Math.min(shortest, next - previous);
    previous = next;
  }
  const inset = editable
    ? (width * shortest) / (2 * span)
    : Math.min(14, (width * shortest) / (2 * span + shortest));
  const scale = (width - inset) / span;
  const center = (tick: number) =>
    inset +
    Math.max(0, Math.min(performedTick(tab, tick) - start, span)) * scale;
  const tick = (x: number) =>
    musicalTick(tab, start + Math.min(span, Math.max(0, x - inset) / scale));
  return { center, tick };
}
