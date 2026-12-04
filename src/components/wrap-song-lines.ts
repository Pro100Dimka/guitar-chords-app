/** Wrap aligned chord/lyric rows at the same column without splitting chords. */
export function wrapSongLines(
  lines: readonly string[],
  columns: number
): string[][] {
  const width = Math.max(8, Math.floor(columns));
  const length = Math.max(0, ...lines.map((line) => line.length));
  const chunks: string[][] = [];
  const lyric = lines.at(-1) ?? "";
  for (let start = 0; start < length; ) {
    let end = Math.min(length, start + width);
    if (end < length) {
      const space = lyric.lastIndexOf(" ", end);
      if (space > start + width / 2) end = space + 1;
      for (const chordLine of lines.slice(0, -1)) {
        for (const token of chordLine.matchAll(/\S+/g)) {
          const from = token.index!;
          const to = from + token[0].length;
          if (from < end && to > end) end = from > start ? from : to;
        }
      }
    }
    if (end <= start) end = Math.min(length, start + width);
    chunks.push(lines.map((line) => line.slice(start, end).trimEnd()));
    start = end;
  }
  return chunks.length ? chunks : [lines.map(() => "")];
}
