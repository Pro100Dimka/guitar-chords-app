import type { LocalSongChords } from "./local-song-chords";
import { chordSection, type ChordRange } from "./offline-chord-section";
import {
  normalizeTablature,
  roundTabTick,
  TAB_TICKS_PER_BEAT,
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
  const ticksPerSecond = tab ? (tab.tempo * TAB_TICKS_PER_BEAT) / 60 : 0;
  const fromTick = roundTabTick(start * ticksPerSecond);
  const toTick = roundTabTick(end * ticksPerSecond);
  const keepTick = (tick: number) => tick >= fromTick && tick < toTick;
  const cropEvent = <T extends { tick: number; duration?: number }>(
    event: T,
    duration: number
  ) => {
    const first = Math.max(event.tick, fromTick);
    const last = Math.min(event.tick + duration, toTick);
    return last > first
      ? [
          {
            ...event,
            tick: roundTabTick(first - fromTick),
            duration: roundTabTick(last - first)
          }
        ]
      : [];
  };
  const tablature =
    tab &&
    normalizeTablature({
      ...tab,
      barCount: Math.max(1, Math.ceil((toTick - fromTick) / tabBarTicks(tab))),
      notes: tab.notes.flatMap((note) =>
        cropEvent(note, tabNoteDuration(note))
      ),
      rests: tab.rests?.flatMap((rest) => cropEvent(rest, rest.duration)),
      chords: tab.chords
        ?.filter(({ tick }) => keepTick(tick))
        .map((chord) => ({
          ...chord,
          tick: roundTabTick(chord.tick - fromTick)
        }))
    });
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
