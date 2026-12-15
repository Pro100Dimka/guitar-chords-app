/**
 * The stereo difference and its harmonic mask are correlated observations,
 * not two independent microphones. Keep separate track assignment and
 * recovery of missing lateral attacks mutually exclusive.
 */
type Note = {
  midi: number;
  start: number;
  end: number;
  noteEvidence: number;
  onsetEvidence: number;
  onsetRiseEvidence?: number;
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

// Weak native onset heads require separate, independently measured pitch-rise
// support before their attacks may corroborate a stereo channel.
function hasSupportedAttack(note: Note): boolean {
  return (
    note.onsetEvidence >= 0.48 ||
    (note.onsetEvidence >= 0.32 &&
      finite(note.onsetRiseEvidence) &&
      note.onsetRiseEvidence >= 0.28 &&
      note.onsetRiseEvidence <= 1)
  );
}

/** Match attacks of the same pitch in chronological order. A single side
 * onset may support only one mix onset, including during rapid tremolo. */
function matching(
  mix: Note[],
  view: Note[],
  requireAttack = true,
  radius = 0.04
) {
  const pitches = new Map<number, Note[]>();
  for (const n of mix) {
    const row = pitches.get(n.midi) ?? [];
    row.push(n);
    pitches.set(n.midi, row);
  }
  const cursors = new Map<number, number>();
  const found = new Set<Note>();
  for (const n of view) {
    if (n.noteEvidence < 0.4 || (requireAttack && !hasSupportedAttack(n)))
      continue;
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
      Math.abs(candidate.start - n.start) <= radius &&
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

// Sustained activity can corroborate a pitch, never supply its reattack.
// The mix must provide that attack independently. Sweep by pitch so a long
// side sustain does not trigger a quadratic search over the whole recording.
function heldTones(mix: Note[], view: Note[], minimumStrength = 0.65) {
  const pitches = new Map<number, Note[]>();
  for (const n of view) {
    if (n.noteEvidence < minimumStrength) continue;
    const row = pitches.get(n.midi) ?? [];
    row.push(n);
    pitches.set(n.midi, row);
  }
  const cursors = new Map<number, number>();
  const ends = new Map<number, number>();
  const found = new Set<Note>();
  for (const n of mix) {
    const row = pitches.get(n.midi) ?? [];
    let i = cursors.get(n.midi) ?? 0;
    let end = ends.get(n.midi) ?? -Infinity;
    while (i < row.length && row[i].start <= n.start - 0.06) {
      end = Math.max(end, row[i++].end);
    }
    cursors.set(n.midi, i);
    ends.set(n.midi, end);
    if (end >= n.start + 0.06) found.add(n);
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
  stems: Map<Note, number[]>;
  masks: Map<Note, Evidence>;
  projectedByLateral?: Map<Note, Note>;
  decayFragments?: { before: Note; fragment: Note; merged: Note }[];
  notes: Note[];
}

function phraseNeighbors(notes: Note[], anchors: Set<Note>) {
  const near = new Set<Note>();
  if (!anchors.size) return near;
  for (const direction of [1, -1]) {
    const recent = new Map<number, number>();
    for (
      let i = direction === 1 ? 0 : notes.length - 1;
      i >= 0 && i < notes.length;
      i += direction
    ) {
      const n = notes[i];
      for (let pitch = n.midi - 5; pitch <= n.midi + 5; pitch++) {
        const at = recent.get(pitch);
        if (at !== undefined && Math.abs(n.start - at) <= 1.5) {
          near.add(n);
          break;
        }
      }
      // Do not use a note as its own corroborating event.
      if (anchors.has(n)) recent.set(n.midi, n.start);
    }
  }
  return near;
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
  const stems = new Map<Note, number[]>();
  const estimates = raw.separation as Packet | undefined;
  if (
    estimates?.version === 1 &&
    estimates.route === 3 &&
    Array.isArray(estimates.events) &&
    estimates.events.length === notes.length &&
    estimates.events.every(
      (r) =>
        Array.isArray(r) &&
        r.length === 7 &&
        r.every(
          (v, i) => Number.isInteger(v) && v < 101 && v >= (i === 6 ? -100 : 0)
        )
    )
  ) {
    for (let i = 0; i < notes.length; i++)
      stems.set(raw.noteEvents[i], estimates.events[i]);
  }
  const roles = new Map<Note, Stream>();
  // A strongly modulated vocal event may be fragmented by the note model
  // into several apparent attacks. Only borrow confidence within the same
  // register and phrase. Two bounded sweeps avoid scanning whole songs per note.
  const vocal = new Set<Note>();
  const keyboard = new Set<Note>();
  for (const n of notes) {
    const estimate = stems.get(n);
    if (!estimate) continue;
    const [singing, , , guitar, keys] = estimate;
    const [tone, pluck, drift] = masks.get(n)!;
    if (
      singing >= 55 &&
      guitar < 30 &&
      tone >= 35 &&
      pluck < 50 &&
      drift >= 16 &&
      n.end - n.start >= 0.18
    )
      vocal.add(n);
    // Stretched partials can accompany a strong hammer attack. An isolated
    // bright pluck, even with a large keys estimate, is insufficient.
    if (keys >= 55 && tone >= 55 && drift < 25 && n.end - n.start > 0.15)
      keyboard.add(n);
  }
  // Require a recurring vocal line before suppressing neighboring fragments.
  // One bent guitar string can also carry a strong vibrato estimate.
  const confirmed = phraseNeighbors([...vocal], vocal);
  const nearVocal = phraseNeighbors(notes, confirmed);
  const nearKeys = phraseNeighbors(notes, keyboard);
  // Classify by local evidence. A bass entrance in the outro must never
  // reclassify an earlier guitar, keyboard or vocal passage.
  let lastBass = -Infinity;
  const maskedEnd = new Map<number, { end: number; role: Stream }>();
  for (const n of notes) {
    const [tone, pluck, drift, noise] = masks.get(n)!;
    const estimate = stems.get(n);
    let role: Stream = "guitar";
    let inherited = false;
    if (n.midi < 40) {
      role = "bass";
      if (n.onsetEvidence > 0.6 && n.noteEvidence > 0.55) lastBass = n.start;
    } else if (n.midi > 88) role = "other";
    else if (noise >= 65 && tone < 35 && pluck < 20 && n.end - n.start < 0.14)
      role = "percussion";
    else if (estimate) {
      const [singing, drums, low, guitar, keys, other] = estimate;
      const preceding = maskedEnd.get(n.midi);
      if (
        preceding &&
        Math.abs(n.start - preceding.end) < 0.035 &&
        pluck < 10 &&
        n.end - n.start < 0.18
      ) {
        // A new attack on another string can split the tail of a rejected
        // source. Only follow the same pitch when there is no new pluck.
        role = preceding.role;
        inherited = true;
      } else if (
        (vocal.has(n) &&
          (singing >= 75 || (pluck < 20 && drift >= 30 && singing >= 65))) ||
        (nearVocal.has(n) &&
          guitar < 40 &&
          pluck < 60 &&
          tone >= 35 &&
          (singing >= 45 ||
            (singing + other >= 55 &&
              singing >= 10 &&
              (drift >= 15 || pluck < 25))))
      )
        role = "voice";
      else if (
        nearKeys.has(n) &&
        keys >= 40 &&
        tone >= 55 &&
        drift < 25 &&
        n.end - n.start > 0.15 &&
        keys >= guitar * 0.8
      )
        role = "other";
      else if (pluck < 27 && guitar < 23) {
        if (
          low >= 62 &&
          n.midi <= 49 &&
          n.end - n.start > 0.13 &&
          n.start - lastBass < 1.5
        )
          role = "bass";
        else if (drums >= 65 && noise >= 40 && tone < 30) role = "percussion";
        else if (
          Math.max(keys, other) >= 68 &&
          drift < 12 &&
          n.end - n.start > 0.6
        )
          role = "other";
      }
    }
    if (!inherited && (role === "voice" || role === "other"))
      maskedEnd.set(n.midi, { end: n.end, role });
    else maskedEnd.delete(n.midi);
    roles.set(n, role);
  }
  return { roles, masks, notes, stems };
}

export function sourceAttackMask(
  map: GuitarSourceMap | undefined,
  value: unknown
) {
  const note = value as Note;
  return map?.masks.get(map.projectedByLateral?.get(note) ?? note);
}

type Cluster = {
  notes: Note[];
  at: number;
  end: number;
  pan: number;
  pitch: number;
};
// Separate attacks, never pitch copies. An octave, a second pan of the same
// strum or a monophonic singer over a chord cannot establish two guitars.
function separateParts(map: GuitarSourceMap, notes: Note[], duration: number) {
  if (!map.stems.size) return;
  const clusters: Cluster[] = [];
  const selected = new Set<Note>();
  for (let i = 0; i < notes.length; ) {
    const at = notes[i].start;
    const group: Note[] = [];
    while (i < notes.length && notes[i].start - at <= 0.045) {
      const n = notes[i++];
      if (
        map.roles.get(n) === "guitar" &&
        n.onsetEvidence >= 0.5 &&
        n.noteEvidence >= 0.39 &&
        n.end - n.start >= 0.065
      )
        group.push(n);
    }
    if (!group.length) continue;
    const pan = group.map((n) => map.stems.get(n)![6]).sort((a, b) => a - b);
    clusters.push({
      notes: group,
      at,
      end: Math.max(...group.map((n) => n.end)),
      pan: pan[Math.floor(pan.length / 2)],
      pitch: Math.min(...group.map((n) => n.midi))
    });
  }
  const anchors = clusters.filter(
    (c) =>
      c.notes.length >= 2 && c.notes.some((n) => map.stems.get(n)![3] >= 24)
  );
  if (anchors.length < 5) return;
  // Count independently articulated movements over ringing harmony. Use
  // spatial contrast for stereo and repeated fingering conflicts for mono.
  let a = 0,
    spatial = 0,
    impossible = 0;
  const pairs: { c: Cluster; anchor: Cluster }[] = [];
  for (const c of clusters) {
    while (a + 1 < anchors.length && anchors[a + 1].at < c.at - 0.065) a++;
    const anchor = anchors[a];
    if (
      c.at - anchor.at < 0.065 ||
      c.at - anchor.at > 1.4 ||
      c.at >= anchor.end - 0.045 ||
      c.notes.length > 2
    )
      continue;
    const sustained = anchor.notes.filter((n) => n.end > c.at + 0.045);
    if (
      sustained.length < 2 ||
      c.pitch < anchor.pitch + 7 ||
      sustained.some((n) => c.notes.some((b) => b.midi === n.midi))
    )
      continue;
    if (
      !c.notes.every((n) => {
        const [voice, drums, , g] = map.stems.get(n)!;
        return g >= 25 && g > voice && g > drums && map.masks.get(n)![1] >= 13;
      })
    )
      continue;
    pairs.push({ c, anchor });
    if (Math.abs(c.pan - anchor.pan) >= 32) spatial++;
    const chord = [...sustained, ...c.notes];
    // Standard tuning: only one string can play below A2, two below D3,
    // etc. At the other end only the highest strings reach high pitches.
    if (
      chord.length > 6 ||
      [45, 50, 55, 59, 64].some(
        (p, i) => chord.filter((n) => n.midi < p).length > i + 1
      ) ||
      [64, 69, 74, 79, 83].some(
        (p, i) => chord.filter((n) => n.midi > p).length > 5 - i
      )
    )
      impossible++;
  }
  if (pairs.length < 6 || new Set(pairs.map((x) => x.anchor)).size < 4) return;
  const left = pairs.filter(({ c, anchor }) => c.pan - anchor.pan >= 32).length;
  const right = spatial - left;
  const wide = Math.max(left, right) >= Math.max(5, pairs.length * 0.6);
  if (!wide && impossible < 4) return;
  const median = (values: number[]) =>
    values.sort((a, b) => a - b)[Math.floor(values.length / 2)];
  const lead = median(pairs.map((x) => x.c.pan)),
    bed = median(pairs.map((x) => x.anchor.pan));
  const register = median(pairs.map((x) => x.c.pitch));
  // Keep the intro with its first instrument until there is direct evidence
  // of a second voice. Continue that line across rests in the accompaniment.
  for (const c of clusters) {
    if (c.at < pairs[0].c.at || c.notes.length > 2) continue;
    if (
      wide
        ? Math.abs(c.pan - lead) + 8 < Math.abs(c.pan - bed)
        : c.pitch >= register - 5
    )
      for (const n of c.notes) selected.add(n);
  }
  if (selected.size < 5) return;
  return partition(notes, selected, duration);
}

function partition(notes: Note[], selected: Set<Note>, duration: number) {
  return [
    notes.filter((n) => !selected.has(n)),
    notes.filter((n) => selected.has(n))
  ].map((noteEvents) => ({
    noteEvents,
    duration,
    noteEventsVersion: 1,
    noteEventsTruncated: false
  }));
}

// Two picked parts need not contain any chords. Require separate pan lobes,
// recurring overlaps with different pitches and a change in which player
// attacks first. A fixed-delay double or a succession of mono sections
// cannot establish an independent instrument.
function opposedPicking(map: GuitarSourceMap, notes: Note[], duration: number) {
  if (!map.stems.size) return;
  const sides: [Note[], Note[]] = [[], []];
  let strong = 0;
  for (const n of notes) {
    if (
      map.roles.get(n) !== "guitar" ||
      n.onsetEvidence < 0.5 ||
      n.noteEvidence < 0.4 ||
      n.end - n.start < 0.065 ||
      map.masks.get(n)![1] < 15
    )
      continue;
    const [voice, drums, bass, guitar, keys, other, pan] = map.stems.get(n)!;
    if (guitar < 25 || guitar <= Math.max(voice, drums, bass, keys, other))
      continue;
    strong++;
    if (Math.abs(pan) >= 20) sides[pan > 0 ? 1 : 0].push(n);
  }
  if (sides[0].length + sides[1].length < strong * 0.5) return;
  for (const row of sides) {
    if (row.length < 8 || new Set(row.map((n) => n.midi % 12)).size < 3) return;
  }
  // Collapse simultaneous plucks only for the independence test. Keep
  // individual pan observations for assignment, even on shared downbeats.
  const [a, b] = sides.map((row) => {
    const strokes: Note[] = [];
    for (const n of row) {
      const last = strokes[strokes.length - 1];
      if (!last || n.start - last.start > 0.045) strokes.push(n);
      else if (n.end > last.end)
        strokes[strokes.length - 1] = { ...n, start: last.start };
    }
    return strokes;
  });
  let i = 0,
    j = 0,
    first = 0,
    second = 0;
  while (i < a.length && j < b.length) {
    const x = a[i],
      y = b[j];
    if (Math.abs(x.start - y.start) < 0.08) {
      i++;
      j++;
    } else if (Math.min(x.end, y.end) - Math.max(x.start, y.start) >= 0.06) {
      if (x.midi % 12 !== y.midi % 12) {
        if (x.start < y.start) first++;
        else second++;
      }
      i++;
      j++;
    } else if (x.start < y.start) i++;
    else j++;
  }
  if (
    !first ||
    !second ||
    first + second < Math.max(5, Math.min(a.length, b.length) * 0.12)
  )
    return;
  const direction = sides[0].length < sides[1].length ? -1 : 1;
  const selected = new Set(
    notes.filter(
      (n) =>
        map.roles.get(n) === "guitar" && map.stems.get(n)![6] * direction > 8
    )
  );
  return partition(notes, selected, duration);
}

// A persistent peak in the pan distribution is a candidate, not a track.
// Confirm independence by overlapping, separately articulated phrases. Fixed
// copies, octave doubling and panning between sections are negative controls.
function spatialEnsemble(
  map: GuitarSourceMap,
  notes: Note[],
  duration: number
) {
  if (!map.stems.size) return;
  const pan = (n: Note) => map.stems.get(n)![6];
  const reliable = notes.filter((n) => {
    const [v, d, b, g, k, o] = map.stems.get(n)!;
    return (
      map.roles.get(n) === "guitar" &&
      n.onsetEvidence >= 0.5 &&
      n.noteEvidence >= 0.4 &&
      n.end - n.start >= 0.065 &&
      g >= 35 &&
      g > Math.max(v, d, b, k, o)
    );
  });
  if (reliable.length < 24) return;
  const counts = new Float32Array(201);
  for (const n of reliable) {
    const x = pan(n) + 100;
    for (let j = Math.max(x - 14, 0); j <= Math.min(x + 14, 200); j++)
      counts[j] += (15 - Math.abs(x - j)) * n.noteEvidence;
  }
  const peaks: number[] = [];
  // Pan is sampled on 201 finite bins; suppression consumes at least 38
  // bins per peak. Stop when evidence runs out, not at a fixed track count.
  while (true) {
    const top = counts.indexOf(Math.max(...counts));
    if (counts[top] < 50) break;
    peaks.push(top - 100);
    counts.fill(0, Math.max(0, top - 37), Math.min(201, top + 38));
  }
  if (peaks.length < 2) return;
  const candidates = peaks
    .map((x) => {
      const row = reliable.filter((n) => Math.abs(pan(n) - x) <= 18);
      const events: Note[] = [];
      for (const n of row) {
        const last = events[events.length - 1];
        if (!last || n.start - last.start > 0.045) events.push(n);
        else if (n.end > last.end)
          events[events.length - 1] = { ...n, start: last.start };
      }
      const colors = row.map((n) => map.masks.get(n)![1]).sort((a, b) => a - b);
      return { x, events, color: colors[Math.floor(colors.length / 2)] };
    })
    .filter(
      (c) =>
        c.events.length >= 8 &&
        new Set(c.events.map((n) => n.midi % 12)).size >= 3
    );
  if (candidates.length < 2) return;
  const distinct = (a: Note[], b: Note[]) => {
    const different = (src: Note[], other: Note[]) => {
      let j = 0,
        count = 0;
      const windows = new Set<number>();
      for (const n of src) {
        while (j + 1 < other.length && other[j + 1].start < n.start - 0.055)
          j++;
        const z = other[j];
        if (
          z.start > n.start - 0.055 ||
          z.end < n.start + 0.035 ||
          z.midi % 12 === n.midi % 12
        )
          continue;
        if (other[j + 1] && other[j + 1].start < n.start + 0.055) continue;
        count++;
        windows.add(Math.floor(n.start));
      }
      return count >= 3 && windows.size >= 3;
    };
    // Separate delay copies can overlap their originals. Look for a fixed
    // signed lag with the same pitch movement in either direction.
    const shorter = a.length <= b.length ? a : b;
    const longer = shorter === a ? b : a;
    const lag = new Map<number, number>();
    let j = 0;
    for (const n of shorter) {
      while (j < longer.length && longer[j].start < n.start - 0.65) j++;
      const seen = new Set<number>();
      for (
        let k = j;
        k < longer.length && longer[k].start <= n.start + 0.65;
        k++
      ) {
        const t = longer[k];
        if (t.midi % 12 !== n.midi % 12) continue;
        const offset = Math.round((t.start - n.start) / 0.04);
        for (const v of [offset, offset + 1]) seen.add(v);
      }
      for (const v of seen) lag.set(v, (lag.get(v) ?? 0) + 1);
    }
    return (
      Math.max(0, ...lag.values()) < shorter.length * 0.7 &&
      different(a, b) &&
      different(b, a)
    );
  };
  const accepted: typeof candidates = [];
  for (const c of candidates)
    if (accepted.every((o) => distinct(c.events, o.events))) accepted.push(c);
  // Independence, rather than a minimum ensemble size of three, decides
  // whether attacks belong in separate parts. A centre and a lateral guitar
  // need the same protection from shared strum and duration inference.
  if (accepted.length < 2) return;
  if (accepted.length === 2) {
    // Sustained model heads can wander across the stereo image of one
    // instrument. Verify independence again on articulated guitar attacks;
    // otherwise two pan lobes alone would invent a second guitar.
    const plucks = accepted.map(({ x }) =>
      reliable.filter(
        (n) => Math.abs(pan(n) - x) <= 18 && map.masks.get(n)![1] >= 15
      )
    );
    if (plucks.some((row) => row.length < 8) || !distinct(plucks[0], plucks[1]))
      return;
  }
  const groups = accepted.map(() => [] as Note[]);
  for (const n of notes) {
    const costs = accepted.map(({ x, color }, i) => {
      const prev = groups[i][groups[i].length - 1];
      const continuity =
        prev && n.start - prev.start < 0.45
          ? Math.min(10, Math.abs(n.midi - prev.midi))
          : 0;
      return (
        Math.abs(pan(n) - x) +
        0.12 * Math.abs(color - map.masks.get(n)![1]) +
        continuity
      );
    });
    groups[costs.indexOf(Math.min(...costs))].push(n);
  }
  return groups.map((noteEvents) => ({
    noteEvents,
    duration,
    noteEventsVersion: 1,
    noteEventsTruncated: false
  }));
}

// The side analyzer runs on the original difference before masking. Revisit
// lateral attacks hidden by subtraction. The filtered view is corroboration,
// never an additional vote or another stream of notes to append.
function recoverLateral(
  raw: Packet,
  map: GuitarSourceMap,
  projected: Note[],
  duration: number
) {
  if (!finite(duration) || duration <= 0 || duration > 900) return;
  const side = readNotes(raw.stereoNoteEvidence, duration);
  const check = readNotes(
    raw.filteredStereoNoteEvidence ?? raw.pannedChannelNoteEvidence,
    duration
  );
  if (!side || !check || !map.stems.size || !raw.rhythmGrid) return;
  const usable = (n: Note) =>
    n.midi >= 40 &&
    n.midi <= 88 &&
    n.noteEvidence >= 0.4 &&
    n.onsetEvidence >= 0.48;
  const lateral = side.filter(usable);
  if (!lateral.length) return;
  const verified = matching(lateral, check);
  const common = matching(lateral, projected);
  // The two side views are correlated: both may split a decay at another
  // string's attack. A declining head in both views is usable as a split
  // only if the primary projection hears an unplucked, continuous tone.
  const checkTails: Note[] = [];
  const priorCheck = new Map<number, Note>();
  for (const n of check) {
    const before = priorCheck.get(n.midi);
    if (
      before &&
      before.onsetEvidence - n.onsetEvidence >= 0.12 &&
      Math.abs(before.end - n.start) <= 0.025
    )
      checkTails.push(n);
    priorCheck.set(n.midi, n);
  }
  const fragmentedCheck = matching(lateral, checkTails);
  const heldProjection = heldTones(
    lateral,
    map.notes.filter((n) => map.masks.get(n)![1] < 15),
    0.5
  );
  const primaryAttacks = new Map<number, number[]>();
  for (const n of map.notes) {
    if (n.onsetEvidence < 0.65 || n.noteEvidence < 0.5) continue;
    const row = primaryAttacks.get(n.midi) ?? [];
    row.push(n.start);
    primaryAttacks.set(n.midi, row);
  }
  // A primary reattack can be displaced beyond the side matching radius.
  // Treat that independent head as a veto even without a coincident match.
  const interveningAttack = (before: Note, after: Note) => {
    const row = primaryAttacks.get(after.midi) ?? [];
    let lo = 0,
      hi = row.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (row[mid] <= before.start + 0.055) lo = mid + 1;
      else hi = mid;
    }
    return lo < row.length && row[lo] <= after.start + 0.055;
  };
  const activity = matching(lateral, check, false, 0.055);
  const supportedActivity = matching(lateral, check, true, 0.055);
  const heldSide = heldTones(projected, side);
  const heldCheck = heldTones(projected, check);
  const anchors = chordAttacks(lateral);
  const window = Math.max(
    2,
    Math.min(5, 420 / (finite(raw.tempo) && raw.tempo > 0 ? raw.tempo : 100))
  );
  const segments = Array.from(
    { length: Math.ceil(duration / window) + 1 },
    () => ({ side: 0, check: 0, shared: 0, shape: 0, main: 0 })
  );
  const bucket = (n: { start: number }) => Math.floor(n.start / window);
  for (const n of lateral) {
    const s = segments[bucket(n)];
    s.side++;
    if (verified.has(n)) s.check++;
    if (common.has(n)) s.shared++;
  }
  for (const chord of anchors) segments[bucket(chord)].shape++;
  for (const n of projected) if (usable(n)) segments[bucket(n)].main++;
  // Find the minimum-cost sequence of projections. Require enough tonal
  // agreement across microphones to avoid choosing an isolated panned voice.
  const path: number[][] = [];
  let costs = [0, 0];
  for (const s of segments) {
    const ratio = s.shared / Math.max(1, Math.min(s.side, s.main));
    const coverage = s.side / Math.max(1, s.main);
    const eligible =
      s.check >= 2 && s.shared >= 2 && (s.shape > 0 || ratio >= 0.4);
    const support = eligible
      ? Math.min(1, coverage) * ((0.55 * s.check) / s.side + 0.45 * ratio)
      : 0;
    const prev = costs;
    const origin = [0, 1].map((k) =>
      prev[k] <= prev[1 - k] + 0.27 ? k : 1 - k
    );
    costs = origin.map(
      (j, k) => prev[j] + (j === k ? 0 : 0.27) + (k === 0 ? support : 0.34)
    );
    path.push(origin);
  }
  let state = costs[0] <= costs[1] ? 0 : 1;
  const active = segments.map(() => false);
  for (let i = segments.length - 1; i >= 0; i--) {
    active[i] =
      state === 1 && segments[i].shared >= 2 && segments[i].check >= 2;
    state = path[i][state];
  }
  if (!active.some(Boolean)) return;
  // In a lateral phrase the unmasked attack times and releases stay together.
  // A reliable centre pluck can coexist with that phrase. Keep it unless the
  // same string motion is already present in the selected view.
  // A trusted phrase is not evidence for every attack inside it. When the
  // auxiliary view reports this tone but no supported attack, don't promote
  // that activity into a new pluck absent from the primary projection. A
  // missing auxiliary pitch is inconclusive: filtering can hide a quiet note.
  const selected = lateral.filter(
    (n) =>
      active[bucket(n)] &&
      (!activity.has(n) || supportedActivity.has(n) || common.has(n))
  );
  const previousSide = new Map<number, number>();
  let kept = 0;
  for (const n of selected) {
    const index = previousSide.get(n.midi);
    const before = index === undefined ? undefined : selected[index];
    if (
      index !== undefined &&
      before &&
      !common.has(n) &&
      heldProjection.has(n) &&
      fragmentedCheck.has(n) &&
      !interveningAttack(before, n) &&
      n.onsetEvidence < 0.8 &&
      n.noteEvidence < 0.65 &&
      before.onsetEvidence - n.onsetEvidence >= 0.12 &&
      before.end - before.start >= 0.12 &&
      Math.abs(before.end - n.start) <= 0.015
    ) {
      // Preserve the entire heard decay, without inventing another attack.
      // Copy the event so the diagnostic native response stays immutable.
      const merged = { ...before, end: Math.max(before.end, n.end) };
      (map.decayFragments ??= []).push({ before, fragment: n, merged });
      selected[index] = merged;
      continue;
    }
    previousSide.set(n.midi, kept);
    selected[kept++] = n;
  }
  selected.length = kept;
  const byPitch = new Map<number, Note[]>();
  for (const n of selected) {
    const row = byPitch.get(n.midi) ?? [];
    row.push(n);
    byPitch.set(n.midi, row);
  }
  const cursor = new Map<number, number>();
  const linked = new Map<Note, Note>();
  const retained = projected.filter((n) => {
    if (n.midi < 40) return true;
    const row = byPitch.get(n.midi) ?? [];
    let i = cursor.get(n.midi) ?? 0;
    while (i < row.length && row[i].start < n.start - 0.055) i++;
    cursor.set(n.midi, i);
    // Link across a phrase boundary too. Keep the source evidence aligned to
    // the original analysis for tuning without replacing a lateral release.
    if (row[i]?.start <= n.start + 0.055) {
      cursor.set(n.midi, i + 1);
      linked.set(row[i], n);
      return false;
    }
    if (!active[bucket(n)]) return true;

    const [v, d, b, g, k, o, pan] = map.stems.get(n)!;
    const [tone, pluck, drift] = map.masks.get(n)!;
    // A held side pitch can conceal a quieter centre re-pluck. Keep the
    // mix attack only with two strong model heads, its own physical pluck,
    // persistent tonal support in both views and no dominant vocal/other
    // source. A side sustain alone cannot create a new note.
    const quietRepluck =
      n.noteEvidence >= 0.7 &&
      n.onsetEvidence >= 0.8 &&
      tone >= 90 &&
      pluck >= 10 &&
      drift < 30 &&
      g > Math.max(d, b, k, o) &&
      v < 2 * g &&
      Math.abs(pan) < 28 &&
      heldSide.has(n) &&
      heldCheck.has(n);
    return (
      quietRepluck ||
      (g > Math.max(v, d, b, k, o) &&
        pluck >= 25 &&
        (Math.abs(pan) < 28 ||
          (n.noteEvidence >= 0.68 && n.onsetEvidence >= 0.75)))
    );
  });
  if (!selected.length || selected.length + retained.length > 24000) return;
  map.projectedByLateral = linked;
  return [...retained, ...selected].sort(
    (a, b) => a.start - b.start || a.midi - b.midi
  );
}

export function prepareGuitarSources(
  raw: Packet,
  duration: number,
  observeSources?: (source: GuitarSourceMap) => void,
  observeHarmonics?: (before: Note[], after: Note[]) => void
): Packet {
  const projection = raw.separation as Packet | undefined;
  const levels = projection?.levels;
  if (
    projection?.version === 1 &&
    projection.route === 3 &&
    Array.isArray(levels) &&
    Array.isArray(raw.noteEvents) &&
    levels.length === raw.noteEvents.length &&
    levels.every((v) => finite(v) && v >= 0)
  ) {
    // Carry levels by event identity through filtering and track assignment.
    raw = {
      ...raw,
      noteEvents: raw.noteEvents.map((n, i) => ({
        ...n,
        guitarLevel: levels[i]
      }))
    };
  }
  const map = guitarSourceMap(raw, duration);
  if (!map) return raw;
  // Observe the aligned map once. After event filtering, the native
  // per-index evidence cannot be zipped back onto the remaining events.
  observeSources?.(map);
  const notes = map.notes.filter((n) => {
    const role = map.roles.get(n);
    return (
      role !== "voice" &&
      role !== "percussion" &&
      !(n.midi >= 40 && n.midi <= 88 && (role === "bass" || role === "other"))
    );
  });
  const parts =
    raw.rhythmGrid && !raw.capo && !raw.tuning
      ? (spatialEnsemble(map, notes, duration) ??
        separateParts(map, notes, duration) ??
        opposedPicking(map, notes, duration))
      : undefined;
  if (parts) return { ...raw, noteEvents: notes, guitarParts: parts };
  const fused = recoverLateral(raw, map, notes, duration);
  const recovered = fused ?? notes;
  const selected = suppressProjectedHarmonics(recovered, map);
  observeHarmonics?.(recovered, selected);
  return !fused && selected === notes && notes.length === map.notes.length
    ? raw
    : { ...raw, noteEvents: selected };
}

/** Revisit harmonic heads after projection has restored a fundamental.
 * Scores are relative model evidence, never calibrated probabilities. */
export function suppressProjectedHarmonics(
  notes: Note[],
  map: GuitarSourceMap
) {
  if (!map.stems.size) return notes;
  const byPitch = new Map<number, { notes: Note[]; ends: number[] }>();
  for (const n of notes) {
    const row = byPitch.get(n.midi) ?? { notes: [], ends: [] };
    row.notes.push(n);
    row.ends.push(Math.max(n.end, row.ends.at(-1) ?? 0));
    byPitch.set(n.midi, row);
  }
  const selected = notes.filter((upper, index) => {
    if (upper.noteEvidence >= 0.65) return true;
    const original = map.projectedByLateral?.get(upper) ?? upper;
    const mask = map.masks.get(original);
    for (const octave of [12, 24]) {
      const row = byPitch.get(upper.midi - octave);
      if (!row) continue;
      let lo = 0,
        hi = row.notes.length;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (row.notes[mid].start <= upper.start + 0.025) lo = mid + 1;
        else hi = mid;
      }
      for (let i = lo - 1; i >= 0 && row.ends[i] + 0.025 >= upper.end; i--) {
        const lower = row.notes[i];
        if (lower.end + 0.025 < upper.end || lower.onsetEvidence < 0.7)
          continue;
        const coincident = Math.abs(lower.start - upper.start) <= 0.025;
        // Existing weak-octave criterion, now including the fourth harmonic.
        // A new attack inside a held fundamental additionally needs physical
        // evidence of a stationary, unplucked partial before it is rejected.
        if (!coincident && !(mask && mask[1] < 10 && mask[2] < 12)) continue;
        const chord =
          notes
            .slice(Math.max(0, index - 5), index + 6)
            .filter((n) => Math.abs(n.start - upper.start) <= 0.025).length >=
          4;
        const margin = chord ? 0.35 : 0.2;
        if (lower.noteEvidence >= upper.noteEvidence + margin) return false;
      }
    }
    return true;
  });
  return selected.length === notes.length ? notes : selected;
}
