/** Wrap aligned chord/lyric rows at the same column without splitting chords. */
export function wrapSongLines(
  lines: readonly string[],
  columns: number
): string[][] {
  const width = Math.max(8, Math.floor(columns));
  const length = Math.max(0, ...lines.map((line) => line.trimEnd().length));
  const chunks: string[][] = [];
  const lyric = lines.at(-1) ?? "";
  const chordRows =
    length <= width
      ? []
      : lines.slice(0, -1).map((line) =>
          Array.from(line.matchAll(/\S+/g), (match) => ({
            start: match.index!,
            end: match.index! + match[0].length
          }))
        );
  for (let start = 0; start < length; ) {
    let end = Math.min(length, start + width);
    if (end < length) {
      const firstSpace = Math.floor(start + width / 2) + 1;
      const space = lyric.slice(firstSpace, end + 1).lastIndexOf(" ");
      if (space >= 0) end = firstSpace + space + 1;
      for (const tokens of chordRows) {
        // Find the only token that can cross this cut. A preceding stacked
        // row may have moved the cut in either direction.
        let low = 0,
          high = tokens.length;
        while (low < high) {
          const middle = (low + high) >>> 1;
          if (tokens[middle].end <= end) low = middle + 1;
          else high = middle;
        }
        const crossing = tokens[low];
        if (crossing && crossing.start < end)
          end = crossing.start > start ? crossing.start : crossing.end;
      }
    }
    if (end <= start) end = Math.min(length, start + width);
    const chunk = lines.map((line) => line.slice(start, end).trimEnd());
    const leading = chunk.reduce(
      (offset, line) =>
        line ? Math.min(offset, line.length - line.trimStart().length) : offset,
      Infinity
    );
    if (Number.isFinite(leading))
      chunks.push(
        leading === 0 ? chunk : chunk.map((line) => line.slice(leading))
      );
    start = end;
  }
  return chunks.length ? chunks : [lines.map(() => "")];
}

/** Replace colliding vertical chord labels with their playback order. */
export function compactStackedChords(
  rows: readonly string[],
  columns: number
): string[] | undefined {
  if (rows.filter(Boolean).length < 2) return;
  const tokens = rows.flatMap((row) =>
    Array.from(row.matchAll(/\S+/g), (match) => ({
      text: match[0],
      start: match.index!,
      end: match.index! + match[0].length
    }))
  );
  const positions = [...tokens].sort((left, right) => left.start - right.start);
  if (
    !positions.some(
      (token, index) => index > 0 && token.start < positions[index - 1].end
    )
  )
    return;
  const parts = tokens.flatMap(({ text }, index) =>
    index === 0 ? [text] : ["/", text]
  );
  const indent = Math.min(
    positions[0].start,
    Math.max(0, columns - parts.join("").length)
  );
  return indent ? [" ".repeat(indent), ...parts] : parts;
}
