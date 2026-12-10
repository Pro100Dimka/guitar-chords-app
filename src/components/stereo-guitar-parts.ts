/**
 * The stereo difference and its harmonic mask are correlated observations,
 * not two independent microphones. Use them only to assign existing mix
 * attacks. Never duplicate a note from another view of the recording.
 */
type Note = {
  midi: number;
  start: number;
  end: number;
  noteEvidence: number;
  onsetEvidence: number;
};
type Packet = Record<string, unknown>;

const finite = (n: unknown): n is number =>
  typeof n === "number" && Number.isFinite(n);

function readNotes(source: unknown, duration: number): Note[] | undefined {
  if (!source || typeof source !== "object") return;
  const {
    noteEvents,
    noteEventsVersion,
    noteEventsTruncated,
    duration: length
  } = source as Packet;
  if (
    noteEventsVersion !== 1 ||
    (noteEventsTruncated !== undefined && noteEventsTruncated !== false) ||
    (length !== undefined &&
      (!finite(length) || Math.abs(length - duration) > 0.08)) ||
    !Array.isArray(noteEvents) ||
    !noteEvents.length ||
    noteEvents.length > 24000
  )
    return;
  const notes: Note[] = [];
  for (const note of noteEvents) {
    if (
      !note ||
      !Number.isInteger(note.midi) ||
      note.midi < 21 ||
      note.midi > 108 ||
      !finite(note.start) ||
      !finite(note.end) ||
      note.start < 0 ||
      note.end <= note.start ||
      note.end > duration + 0.001 ||
      !finite(note.noteEvidence) ||
      note.noteEvidence < 0 ||
      note.noteEvidence > 1 ||
      !finite(note.onsetEvidence) ||
      note.onsetEvidence < 0 ||
      note.onsetEvidence > 1
    )
      return;
    notes.push(note);
  }
  return notes.sort((a, b) => a.start - b.start || a.midi - b.midi);
}

/** Match attacks of the same pitch in chronological order. A single side
 * onset may support only one mix onset, including during rapid tremolo. */
function matching(mix: Note[], view: Note[]) {
  const pitches = new Map<number, Note[]>();
  for (const n of mix) {
    const row = pitches.get(n.midi) ?? [];
    row.push(n);
    pitches.set(n.midi, row);
  }
  const cursors = new Map<number, number>();
  const found = new Set<Note>();
  for (const n of view) {
    if (n.noteEvidence < 0.4 || n.onsetEvidence < 0.48) continue;
    const row = pitches.get(n.midi);
    if (!row) continue;
    let i = cursors.get(n.midi) ?? 0;
    while (
      i + 1 < row.length &&
      Math.abs(row[i + 1].start - n.start) < Math.abs(row[i].start - n.start)
    )
      i++;
    const candidate = row[i];
    if (
      candidate &&
      Math.abs(candidate.start - n.start) <= 0.04 &&
      Math.min(candidate.end, n.end) - Math.max(candidate.start, n.start) >=
        0.5 * Math.min(candidate.end - candidate.start, n.end - n.start)
    ) {
      found.add(candidate);
      i++;
    }
    cursors.set(n.midi, i);
  }
  return found;
}

type Stroke = { start: number; end: number };
function chordAttacks(notes: Note[]): Stroke[] {
  const strokes: Stroke[] = [];
  for (let i = 0; i < notes.length; ) {
    const start = notes[i].start;
    const tones = new Set<number>();
    let low = Infinity,
      high = -Infinity;
    let longest = start,
      second = start;
    while (i < notes.length && notes[i].start - start <= 0.05) {
      const n = notes[i++];
      tones.add(n.midi % 12);
      low = Math.min(low, n.midi);
      high = Math.max(high, n.midi);
      second = Math.max(second, Math.min(longest, n.end));
      longest = Math.max(longest, n.end);
    }
    // A vocal with a doubled octave, isolated bass and sequential pitches
    // of an arpeggio do not by themselves establish a second guitar.
    if (
      tones.size >= 2 &&
      high - low >= 4 &&
      low <= 64 &&
      second - start >= 0.1
    )
      strokes.push({ start, end: second });
  }
  return strokes;
}

/** Each pair must contain two independently attacked chords sounding
 * together. Repeats of one sustained chord count once, not once per pluck. */
function independent(a: Stroke[], b: Stroke[]) {
  let pairs = 0,
    i = 0,
    j = 0;
  while (i < a.length && j < b.length) {
    const x = a[i],
      y = b[j];
    if (Math.abs(x.start - y.start) < 0.08) {
      i++;
      j++;
    } else if (Math.min(x.end, y.end) - Math.max(x.start, y.start) >= 0.06) {
      pairs++;
      i++;
      j++;
    } else if (x.start < y.start) i++;
    else j++;
  }
  return pairs >= 4 && pairs >= Math.min(a.length, b.length) * 0.25;
}

export function stereoGuitarParts(
  raw: Packet,
  duration: number
): Packet[] | undefined {
  if (!finite(duration) || duration <= 0 || duration > 900) return;
  const side = readNotes(raw.stereoNoteEvidence, duration);
  if (!side) return;
  const other = readNotes(
    raw.pannedChannelNoteEvidence ?? raw.filteredStereoNoteEvidence,
    duration
  );
  if (!other) return;
  const mix = readNotes(raw, duration);
  if (!mix) return;

  // Reject duplicate or overlapping same-pitch mix events rather than
  // accidentally assigning one attack to both tracks.
  const ends = new Map<number, number>();
  for (const n of mix) {
    if (n.start < (ends.get(n.midi) ?? 0)) return;
    ends.set(n.midi, n.end);
  }
  // The bridge may provide a nonstandard six-string tuning. Frets above
  // the capo are excluded from the available span just as in tab placement.
  const capo =
    typeof raw.capo === "number" &&
    Number.isInteger(raw.capo) &&
    raw.capo >= 0 &&
    raw.capo <= 12
      ? raw.capo
      : 0;
  const tuning =
    Array.isArray(raw.tuning) &&
    raw.tuning.length === 6 &&
    raw.tuning.every(
      (pitch) => Number.isInteger(pitch) && pitch >= 24 && pitch <= 88 - capo
    )
      ? (raw.tuning as number[])
      : [40, 45, 50, 55, 59, 64];
  const inSide = matching(mix, side);
  const inOther = matching(mix, other);
  const primary: Note[] = [],
    spatial: Note[] = [];
  const strongPrimary: Note[] = [],
    strongSpatial: Note[] = [];
  for (const n of mix) {
    const a = inSide.has(n),
      b = inOther.has(n);
    const guitarRange = tuning.some(
      (pitch) => n.midi >= pitch + capo && n.midi <= pitch + 24
    );
    const selected = guitarRange && a && b;
    (selected ? spatial : primary).push(n);
    if (
      !guitarRange ||
      n.onsetEvidence < 0.6 ||
      n.noteEvidence < 0.5 ||
      n.end - n.start < 0.08
    )
      continue;
    if (selected) strongSpatial.push(n);
    // A filtered stereo difference is not the opposite channel. Disagreement
    // is ambiguous. A separate panned channel can distinguish two hard pans.
    else if (!b && (!a || raw.pannedChannelNoteEvidence)) strongPrimary.push(n);
  }
  if (!independent(chordAttacks(strongPrimary), chordAttacks(strongSpatial)))
    return;

  return [primary, spatial].map((noteEvents) => ({
    duration,
    noteEvents,
    noteEventsVersion: 1,
    noteEventsTruncated: false
  }));
}

type Evidence = readonly [number, number, number, number];
type Stream = "bass" | "percussion" | "voice" | "other" | "guitar" | "lead";
export interface GuitarSourceMap {
  roles: Map<Note, Stream>;
  masks: Map<Note, Evidence>;
  notes: Note[];
}

/** Per-event source masks come from the native spectral analysis. They
 * share indices with the unmodified events, before any sort or filtering. */
export function guitarSourceMap(
  raw: Packet,
  duration: number
): GuitarSourceMap | undefined {
  const data = raw.sourceEvidence as Packet | undefined;
  if (
    !data ||
    data.version !== 1 ||
    !Array.isArray(data.masks) ||
    !Array.isArray(raw.noteEvents) ||
    data.masks.length !== raw.noteEvents.length ||
    raw.guitarEvidence ||
    raw.guitarParts ||
    raw.noteEvidenceWithoutVocals
  )
    return;
  const notes = readNotes(raw, duration);
  if (!notes) return;
  const masks = new Map<Note, Evidence>();
  for (let i = 0; i < data.masks.length; i++) {
    const mask = data.masks[i];
    if (
      !Array.isArray(mask) ||
      mask.length !== 4 ||
      !mask.every((n) => Number.isInteger(n) && n >= 0 && n <= 100)
    )
      return;
    masks.set(raw.noteEvents[i], mask as unknown as Evidence);
  }
  const roles = new Map<Note, Stream>();
  const vibrato: Note[] = [];
  for (const n of notes) {
    const [tone, pluck, drift, noise] = masks.get(n)!;
    let role: Stream = "guitar";
    if (n.midi < 40) role = "bass";
    else if (n.midi > 88) role = "other";
    else if (noise >= 65 && tone < 35 && pluck < 20 && n.end - n.start < 0.14)
      role = "percussion";
    else if (
      n.midi >= 52 &&
      n.midi <= 81 &&
      n.end - n.start > 0.27 &&
      drift >= 58 &&
      tone >= 35 &&
      pluck < 20
    )
      vibrato.push(n);
    roles.set(n, role);
  }
  // Sustained bends also occur on guitar. Require a recurring independently
  // modulated line over a bass-supported mix before masking a vocal event.
  const bass = notes.filter(
    (n) =>
      roles.get(n) === "bass" && n.onsetEvidence > 0.6 && n.noteEvidence > 0.55
  );
  if (bass.length >= 6 && vibrato.length >= 5) {
    let cursor = 0;
    for (const n of vibrato) {
      while (cursor < notes.length && notes[cursor].start < n.start - 0.05)
        cursor++;
      let simultaneous = 0;
      for (
        let j = cursor;
        j < notes.length && notes[j].start <= n.start + 0.05;
        j++
      )
        if (notes[j] !== n && notes[j].onsetEvidence > 0.55) simultaneous++;
      if (!simultaneous) roles.set(n, "voice");
    }
  }
  return { roles, masks, notes };
}

export function prepareGuitarSources(raw: Packet, duration: number): Packet {
  const map = guitarSourceMap(raw, duration);
  if (!map) return raw;
  const notes = map.notes.filter(
    (n) => map.roles.get(n) !== "voice" && map.roles.get(n) !== "percussion"
  );
  return notes.length === map.notes.length
    ? raw
    : { ...raw, noteEvents: notes };
}
