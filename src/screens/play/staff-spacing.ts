import { musicalTick, performedTick } from "../../components/score-grid";
import type { Tablature } from "../../components/tablature";

/** Playback uses the same time axis for engraving, hit testing and animation.
 * Reserve the opening half-cell independently of subdivisions later in the row. */
export function playbackSpacing(
  columns: readonly number[],
  end: number,
  width: number,
  tab: Tablature,
  editable: boolean,
  minimumInset = 0,
  lastSymbol?: { tick: number; radius: number },
  fraction = 1,
  openingEnd = columns[1] ?? end
) {
  // The transport interpolates the recorded beats, which need not be equal.
  const start = performedTick(tab, columns[0]);
  const span = performedTick(tab, end) - start;
  const opening = performedTick(tab, openingEnd) - start;
  const halfCell = editable
    ? (width * opening * fraction) / (2 * span)
    : Math.min(14, (width * opening) / (2 * span + opening));
  const inset = Math.min(width / 2, Math.max(minimumInset, halfCell));
  // Keep one linear time axis. Reserve only the space the final symbol
  // would otherwise lose at the right bar line.
  const last = lastSymbol ? performedTick(tab, lastSymbol.tick) - start : 0;
  // The opening inset is fixed paper space, not part of the timed span.
  const available = Math.min(
    width - inset,
    Math.max((width - inset) * fraction, lastSymbol?.radius ?? 0)
  );
  const scale =
    lastSymbol && last > 0
      ? Math.min(
          available / span,
          (available - Math.min(available / 2, lastSymbol.radius)) / last
        )
      : available / span;
  const center = (tick: number) =>
    inset +
    Math.max(0, Math.min(performedTick(tab, tick) - start, span)) * scale;
  const tick = (x: number) =>
    musicalTick(tab, start + Math.min(span, Math.max(0, x - inset) / scale));
  return { center, tick, width: inset + available };
}
