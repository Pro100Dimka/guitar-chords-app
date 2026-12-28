import {
  BASS_TUNING,
  TAB_TUNING,
  type TabNote,
  type Tablature
} from "./tablature";

export function tablatureTrack(tab: Tablature, index: number): Tablature {
  if (!index || !tab.tracks?.[index - 1]) {
    const { tracks: _, ...first } = tab;
    return first;
  }
  return {
    ...tab.tracks[index - 1],
    grid: tab.grid,
    sourceTempo: tab.sourceTempo,
    tempo: tab.tempo,
    beatsPerBar: tab.beatsPerBar,
    beatUnit: tab.beatUnit,
    barCount: tab.barCount,
    repeats: tab.repeats
  };
}

export function replaceTablatureTrack(
  score: Tablature,
  index: number,
  track: Tablature
): Tablature {
  const { tracks: _, ...part } = track;
  if (!index || !score.tracks?.[index - 1])
    return { ...part, tracks: score.tracks };
  const tracks = [...score.tracks];
  tracks[index - 1] = part;
  return {
    ...score,
    grid: part.grid,
    sourceTempo: part.sourceTempo,
    tempo: part.tempo,
    beatsPerBar: part.beatsPerBar,
    beatUnit: part.beatUnit,
    barCount: part.barCount,
    repeats: part.repeats,
    tracks
  };
}

/** Channel 6 belongs to the metronome. Extra parts have independent string voices. */
export const scoreStringSlot = (part: number, string: number) =>
  part ? part * 6 + 1 + string : string;

export const physicalScoreString = (slot: number) =>
  slot < 6 ? slot : (slot - 1) % 6;

export const scorePartIndex = (slot: number) =>
  slot < 6 ? 0 : Math.floor((slot - 1) / 6);

export function isDrumScoreSlot(score: Tablature, slot: number) {
  const part = slot < 6 ? score : score.tracks?.[scorePartIndex(slot) - 1];
  return part?.instrument === "drums";
}

export function isBassScoreSlot(score: Tablature, slot: number) {
  const part = slot < 6 ? score : score.tracks?.[scorePartIndex(slot) - 1];
  return part?.instrument === "bass";
}

// Preserve six channel slots per part when a four-string bass precedes another track.
const slotTuning = (part: Tablature) =>
  part.instrument === "bass"
    ? [...(part.tuning ?? BASS_TUNING), 0, 0]
    : (part.tuning ?? TAB_TUNING);

const vocal = (part: Tablature) =>
  part.instrument !== "drums" &&
  /^(?:вокал|vocals?|lead vocals?|voice)(?:\s+\d+)?$/i.test(
    part.trackName?.trim() ?? ""
  );

export function defaultTrackVolumes(tab: Tablature) {
  const parts = [tab, ...(tab.tracks ?? [])];
  const lead = parts.some(vocal);
  return parts.map((part) => (lead && !vocal(part) ? 70 : 100));
}

export function audibleParts(tab: Tablature) {
  const parts = [tab, ...(tab.tracks ?? [])];
  const solo = parts.some((part) => part.solo);
  return parts.map((part) => (solo ? !!part.solo : !part.muted));
}

type PartCursor = {
  notes: TabNote[];
  offset: number;
  base: number;
  tick: number;
};

// Each part owns a disjoint block of string slots. At a shared onset all
// notes of an earlier part precede every note of a later one.
const compareParts = (a: PartCursor, b: PartCursor) =>
  a.tick - b.tick || a.base - b.base;

export function scorePlaybackTab(
  tab: Tablature,
  includeSilent = false
): Tablature {
  if (!tab.tracks?.length) return tab;
  const tuning = [...slotTuning(tab), 0];
  const enabled = includeSilent ? null : audibleParts(tab);
  const heap: PartCursor[] = [];
  let count = 0;
  for (const [part, track] of [tab, ...tab.tracks].entries()) {
    if (part) tuning.push(...slotTuning(track));
    if ((enabled && !enabled[part]) || !track.notes.length) continue;
    heap.push({
      notes: track.notes,
      offset: 0,
      base: scoreStringSlot(part, 0),
      tick: track.notes[0].tick
    });
    count += track.notes.length;
  }

  return { ...tab, tuning, notes: mergeParts(heap, count) };
}

// Merge the ordered tracks with one heap entry per nonempty part.
function mergeParts(heap: PartCursor[], count: number): TabNote[] {
  heap.sort(compareParts);
  const notes = new Array<TabNote>(count);
  let ordered = true;
  for (let i = 0; i < count; i++) {
    let cursor = heap[0];
    const note = cursor.notes[cursor.offset++];
    notes[i] = cursor.base
      ? { ...note, string: cursor.base + note.string }
      : note;
    if (cursor.offset < cursor.notes.length) {
      const next = cursor.notes[cursor.offset];
      if (
        next.tick < note.tick ||
        (next.tick === note.tick && next.string < note.string)
      )
        ordered = false;
      if (next.tick === note.tick) continue;
      cursor.tick = next.tick;
    } else {
      cursor = heap.pop()!;
      if (!heap.length) break;
    }
    // Only the root changed. Move it down to the next valid position.
    let parent = 0;
    while (parent * 2 + 1 < heap.length) {
      let child = parent * 2 + 1;
      if (
        child + 1 < heap.length &&
        compareParts(heap[child + 1], heap[child]) < 0
      )
        child++;
      if (compareParts(heap[child], cursor) >= 0) break;
      heap[parent] = heap[child];
      parent = child;
    }
    heap[parent] = cursor;
  }
  // Callers can also pass an unnormalized score.
  if (!ordered) notes.sort((a, b) => a.tick - b.tick || a.string - b.string);
  return notes;
}

export function tablatureHasEvents(tab?: Tablature | null) {
  if (!tab) return false;
  const hasEvents = (part: Tablature) =>
    part.notes.length > 0 || !!part.rests?.length;
  return hasEvents(tab) || !!tab.tracks?.some(hasEvents);
}

export function tablatureNoteCount(tab?: Tablature | null) {
  if (!tab) return 0;
  return (
    tab.notes.length +
    (tab.tracks?.reduce((count, part) => count + part.notes.length, 0) ?? 0)
  );
}
