/** Remap identities by position, so repeated chord names remain distinct. */
export function movedChordIndex(
  index: number,
  from: number,
  to: number
): number {
  if (index === from) return to;
  if (from < to && index > from && index <= to) return index - 1;
  if (to < from && index >= to && index < from) return index + 1;
  return index;
}

export function reorderChords<T>(
  chords: T[],
  selected: number,
  pattern: Record<number, number> | null,
  from: number,
  to: number
) {
  if (
    from === to ||
    ![from, to].every(
      (index) => Number.isInteger(index) && index >= 0 && index < chords.length
    )
  )
    return { chords, selected, pattern };
  const next = [...chords];
  next.splice(to, 0, next.splice(from, 1)[0]);
  return {
    chords: next,
    selected: movedChordIndex(selected, from, to),
    pattern:
      pattern &&
      Object.fromEntries(
        Object.entries(pattern).map(([step, index]) => [
          step,
          movedChordIndex(index, from, to)
        ])
      )
  };
}

type ChordFrame = { x: number; y: number; width: number; height: number };

export function chordDropIndex(
  frames: ChordFrame[],
  from: number,
  translation: { x: number; y: number }
) {
  const start = frames[from];
  if (!start) return from;
  const x = start.x + start.width / 2 + translation.x;
  const y = start.y + start.height / 2 + translation.y;
  let target = from;
  let rowDistance = Math.abs(translation.y);
  let columnDistance = Math.abs(translation.x);
  frames.forEach((frame, index) => {
    const dy = Math.abs(frame.y + frame.height / 2 - y);
    const dx = Math.abs(frame.x + frame.width / 2 - x);
    if (dy < rowDistance || (dy === rowDistance && dx < columnDistance)) {
      target = index;
      rowDistance = dy;
      columnDistance = dx;
    }
  });
  return target;
}
