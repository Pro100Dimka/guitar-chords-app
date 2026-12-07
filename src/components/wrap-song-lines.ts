/** Wrap aligned chord/lyric rows at the same column without splitting chords. */
export function wrapSongLines(
  lines: readonly string[],
  columns: number
): string[][] {
  const width = Math.max(8, Math.floor(columns));
  const length = Math.max(0, ...lines.map((line) => line.length));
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
    chunks.push(lines.map((line) => line.slice(start, end).trimEnd()));
    start = end;
  }
  return chunks.length ? chunks : [lines.map(() => "")];
}
