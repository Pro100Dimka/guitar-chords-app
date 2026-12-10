import { rhythms } from "./accompaniment-patterns";
import { audioTime, barAt } from "./score-grid";
import type { SongAccompaniment } from "./song-accompaniment";
import type { Tablature, TabNote } from "./tablature";

/** The tab is the lossless pattern. Derive this view on demand so edits,
 * ties, transposition, track selection and cropped imports cannot leave a
 * second, stale sequence of rhythm events in song preferences. */
export function performedStrokes(tab: Tablature) {
  const strokes: {
    tick: number;
    time: number;
    chord?: string;
    kind: NonNullable<TabNote["attackKind"]>;
    notes: TabNote[];
  }[] = [];
  let ci = 0,
    chord: string | undefined;
  for (const note of tab.notes) {
    if (!note.attackKind) continue;
    const prev = strokes.at(-1);
    if (prev && prev.tick === note.tick) {
      prev.notes.push(note);
      prev.time = Math.min(prev.time, note.attackSeconds ?? prev.time);
      continue;
    }
    while (
      tab.chords &&
      ci < tab.chords.length &&
      tab.chords[ci].tick <= note.tick
    )
      chord = tab.chords[ci++].name;
    strokes.push({
      tick: note.tick,
      time: note.attackSeconds ?? audioTime(tab, note.tick),
      chord,
      kind: note.attackKind,
      notes: [note]
    });
  }
  return strokes;
}

// Only use a named pattern when every slot, including rests, the meter
// and the actual brush directions agree. Unknown direction stays unknown.
function exactStrum(
  tab: Tablature,
  strokes: ReturnType<typeof performedStrokes>
) {
  const b = tab.grid![barAt(tab, strokes[0].tick)];
  if (!b || b.denominator !== 4 || b.pickup || b.incomplete) return;
  return rhythms.find((p) => {
    if (p.meter !== b.numerator || p.pattern.length !== p.meter * p.division)
      return false;
    const symbols = Array<string>(p.pattern.length).fill("-");
    for (const s of strokes) {
      const pos = ((s.tick - b.tick) * p.division) / 24;
      const pick = s.notes[0].pick;
      if (
        !Number.isInteger(pos) ||
        symbols[pos] !== "-" ||
        s.kind !== "strum" ||
        (pick !== "downBrush" && pick !== "upBrush")
      )
        return false;
      symbols[pos] = pick === "downBrush" ? "D" : "U";
    }
    return symbols.join("") === p.pattern;
  })?.id;
}

export function measuredAccompaniment(
  tab: Tablature | undefined,
  fallback: SongAccompaniment | undefined,
  duration: number
): SongAccompaniment | undefined {
  if (!tab?.grid?.length || tab.unmetered) return fallback;
  const events = performedStrokes(tab);
  if (events.length < 3) return fallback;
  const sections: SongAccompaniment["sections"] = [];
  const poly = (s: (typeof events)[number]) =>
    s.kind === "strum" || s.kind === "muted";
  for (let i = 0; i < events.length; ) {
    const first = events[i],
      index = barAt(tab, first.tick),
      bar = tab.grid[index];
    let j = i + 1;
    while (j < events.length && barAt(tab, events[j].tick) === index) j++;
    if (!bar) {
      i = j;
      continue;
    }
    const preset = exactStrum(tab, events.slice(i, j));
    for (let k = i; k < j; k++) {
      const s = events[k];
      const near = events
        .slice(Math.max(i, k - 2), Math.min(j, k + 3))
        .filter((n) => Math.abs(n.time - s.time) < 1.5);
      const ratio = near.filter(poly).length / near.length;
      const kind =
        preset || ratio >= 0.5 || (poly(s) && s.notes.length >= 3)
          ? "strum"
          : "picking";
      const limit = (60 / tab.tempo) * 2;
      const start = Math.max(
        0,
        k === i && s.time - bar.beats[0] <= limit ? bar.beats[0] : s.time
      );
      const end = Math.min(
        duration,
        bar.beats.at(-1)!,
        events[k + 1]?.time ?? duration,
        s.time + limit
      );
      if (!(end > start)) continue;
      const last = sections.at(-1);
      if (
        last &&
        last.kind === kind &&
        last.preset === (preset ?? "") &&
        Math.abs(last.end - start) < 0.001
      )
        last.end = end;
      else
        sections.push({
          kind,
          start,
          end,
          phase: bar.beats[0],
          fit: preset ? 1 : kind === "strum" ? ratio : 1 - ratio,
          preset: preset ?? ""
        });
    }
    i = j;
  }
  return sections.length ? { tempo: tab.tempo, sections } : fallback;
}
