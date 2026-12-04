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

export function reorderChords(
  chords: string[],
  selected: number,
  pattern: Record<number, number> | null,
  from: number,
  to: number
) {
  if (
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

export function chordDropIndex(
  centers: number[],
  from: number,
  translation: number
) {
  const x = centers[from] + translation;
  let target = from;
  let distance = Math.abs(translation);
  centers.forEach((center, index) => {
    if (Math.abs(center - x) < distance) {
      target = index;
      distance = Math.abs(center - x);
    }
  });
  return target;
}
