import { audioTime, audioTick, readGrid } from "./score-grid";
import type { LocalSongChords } from "./local-song-chords";
import { chordSection, type ChordRange } from "./offline-chord-section";
import {
  normalizeTablature,
  roundTabTick,
  TAB_MAX_BARS,
  type Tablature,
  tabBarTicks,
  tabNoteDuration
} from "./tablature";

export function localSongFragment(
  result: LocalSongChords,
  range: ChordRange
): LocalSongChords {
  const { start, end } = range;
  if (start === 0 && end === result.duration) return result;

  const segments = chordSection(result, range).rows.flatMap((row) =>
    row.kind === "chord"
      ? [
          {
            start: row.start - start,
            end: row.end - start,
            chord: row.chord,
            confidence: row.confidence,
            observedChord: row.observedChord,
            theoryAdjusted: row.theoryAdjusted
          }
        ]
      : []
  );
  const crop = <T extends ChordRange>(item: T) =>
    item.start < end && item.end > start
      ? [
          {
            ...item,
            start: Math.max(item.start, start) - start,
            end: Math.min(item.end, end) - start
          }
        ]
      : [];
  const accompaniment = result.accompaniment && {
    ...result.accompaniment,
    sections: result.accompaniment.sections.flatMap((item) =>
      crop({ ...item, phase: item.phase - start })
    )
  };
  const tab = result.tablature;
  const fromTick = tab ? Math.max(0, roundTabTick(audioTick(tab, start))) : 0;
  const toTick = tab ? Math.max(0, roundTabTick(audioTick(tab, end))) : 0;
  // Clip partial beats at both edges and re-time attacks on the shortened spans.
  const grid = readGrid(
    tab?.grid?.flatMap(
      ({ numerator, denominator, beats, pickup, incomplete }) => {
        if (beats[0] >= end || beats.at(-1)! <= start) return [];
        const inside = beats.filter((t) => t > start && t < end);
        if (beats[0] <= start) inside.unshift(start);
        if (beats.at(-1)! >= end) inside.push(end);
        return [
          {
            numerator,
            denominator,
            beats: inside.map((t) => t - start),
            ...(pickup || start > beats[0] ? { pickup: true as const } : {}),
            ...(incomplete || end < beats.at(-1)!
              ? { incomplete: true as const }
              : {})
          }
        ];
      }
    ),
    TAB_MAX_BARS
  );
  const clock = tab && {
    ...tab,
    grid,
    beatsPerBar: grid?.[0].numerator ?? tab.beatsPerBar,
    beatUnit: grid?.[0].denominator ?? tab.beatUnit,
    audioOffset:
      grid?.[0].beats[0] ?? Math.max(0, (tab.audioOffset ?? 0) - start)
  };
  const rebase = (tick: number) =>
    tab && clock && grid
      ? roundTabTick(
          Math.max(
            0,
            audioTick(
              clock,
              tick === toTick
                ? end - start
                : Math.max(0, audioTime(tab, tick) - start)
            )
          )
        )
      : roundTabTick(tick - fromTick);
  const keepTick = (tick: number) => tick >= fromTick && tick < toTick;
  const cropEvent = <T extends { tick: number; duration?: number }>(
    event: T,
    duration: number
  ) => {
    const first = Math.max(event.tick, fromTick);
    const last = Math.min(event.tick + duration, toTick);
    const firstTick = rebase(first),
      lastTick = rebase(last);
    return lastTick > firstTick
      ? [
          {
            ...event,
            tick: firstTick,
            duration: roundTabTick(lastTick - firstTick)
          }
        ]
      : [];
  };
  const trim = (part: Tablature) => ({
    ...part,
    grid,
    beatsPerBar: clock!.beatsPerBar,
    beatUnit: clock!.beatUnit,
    audioOffset: clock!.audioOffset,
    barCount:
      grid?.length ??
      Math.max(1, Math.ceil((toTick - fromTick) / tabBarTicks(part))),
    notes: part.notes.flatMap((note) => {
      const clipped = cropEvent(note, tabNoteDuration(note));
      const [first] = clipped;
      if (first && note.tick + tabNoteDuration(note) >= toTick)
        delete first.tie;
      if (first && note.gateRatio !== undefined) {
        const release = rebase(
          Math.min(toTick, note.tick + tabNoteDuration(note) * note.gateRatio)
        );
        if (release <= first.tick) return [];
        first.gateRatio = Math.min(1, (release - first.tick) / first.duration);
      }
      if (first && note.ringTicks !== undefined) {
        const release = rebase(Math.min(toTick, note.tick + note.ringTicks));
        first.ringTicks = roundTabTick(
          Math.max(first.duration, release - first.tick)
        );
      }
      if (first && note.attackSeconds !== undefined)
        first.attackSeconds = Math.max(0, note.attackSeconds - start);
      if (first && note.soundingSeconds !== undefined) {
        const onset = note.attackSeconds ?? audioTime(part, note.tick);
        const remaining =
          Math.min(end, onset + note.soundingSeconds) - Math.max(start, onset);
        if (remaining > 0) first.soundingSeconds = remaining;
        else delete first.soundingSeconds;
      }
      return clipped;
    }),
    rests: part.rests?.flatMap((rest) => cropEvent(rest, rest.duration)),
    emptyPositions: part.emptyPositions?.flatMap((item) =>
      cropEvent(item, item.duration)
    ),
    repeats: undefined,
    chords: part.chords
      ?.filter(({ tick }) => keepTick(tick))
      .map((chord) => ({ ...chord, tick: rebase(chord.tick) }))
  });
  const tablature =
    tab && normalizeTablature({ ...trim(tab), tracks: tab.tracks?.map(trim) });
  return {
    ...result,
    duration: end - start,
    segments,
    observedSegments: result.observedSegments?.flatMap(crop),
    lyricWords: result.lyricWords?.flatMap(crop),
    accompaniment,
    tablature
  };
}
