import { assignRingingPositions, inferGuitarTuning } from "./guitar-tuning";
import {
  guitarSourceMap,
  type GuitarSourceMap,
  prepareGuitarSources,
  sourceAttackMask,
  stereoGuitarParts
} from "./stereo-guitar-parts";
import { markAttack } from "./guitar-articulation";
import type { RecognitionTrace } from "./recognition-diagnostics";
import {
  transcriptionClock,
  resolveStringVoices,
  quantizeAttacks,
  writeMeasures
} from "./transcription-grid";
import {
  normalizeTablature,
  roundTabTick,
  TAB_MAX_BARS,
  TAB_MAX_NOTES,
  TAB_TICKS_PER_BEAT,
  TAB_TUNING,
  tabNoteDuration,
  tabTickEnd,
  type TabNote,
  type TabRest
} from "./tablature";
import { selectedChordShape } from "./acoustic-player";
import { rhythms } from "./accompaniment-patterns";
import { chordShapes } from "../screens/song/chords";
import type { ChordSegment } from "./local-song-chords";
import type { SongAccompaniment } from "./song-accompaniment";

const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const pitchClasses = [
  "C",
  "C#",
  "D",
  "D#",
  "E",
  "F",
  "F#",
  "G",
  "G#",
  "A",
  "A#",
  "B"
];
type DetectedPitch = {
  start: number;
  end: number;
  midi: number;
  onset?: number;
  strength?: number;
  guitarLevel?: number;
  offsetEvidence?: number;
  pluck?: number;
  string?: number;
};

export function recordedGuitarScore(
  raw: unknown,
  duration: number,
  segments: readonly ChordSegment[],
  accompaniment?: SongAccompaniment,
  trace?: RecognitionTrace
) {
  const finish = (score: ReturnType<typeof normalizeTablature>) => {
    trace?.("final-tablature", score);
    return score;
  };
  let mixSources: GuitarSourceMap | undefined;
  if (record(raw))
    raw = prepareGuitarSources(
      raw,
      duration,
      (map) => {
        mixSources = map;
      },
      trace
        ? (before, after) => trace("harmonic-attacks", { before, after })
        : undefined
    );
  trace?.("sources", {
    packet: raw,
    decayFragments: mixSources?.decayFragments,
    roles: mixSources
      ? Array.from(mixSources.roles, ([note, role]) => ({ ...note, role }))
      : undefined
  });
  if (record(raw)) {
    const sources = Array.isArray(raw.guitarParts)
      ? raw.guitarParts
      : raw.rhythmGrid && !raw.guitarEvidence && !raw.noteEvidenceWithoutVocals
        ? stereoGuitarParts(raw, duration)
        : undefined;
    if (sources && sources.length >= 2 && sources.length <= TAB_MAX_NOTES) {
      const picking = accompaniment && {
        ...accompaniment,
        sections: accompaniment.sections.filter(
          ({ kind }) => kind === "picking"
        )
      };
      const parts = sources.flatMap((source, index) => {
        if (
          !record(source) ||
          typeof source.duration !== "number" ||
          !(Math.abs(source.duration - duration) <= 0.08)
        )
          return [];
        trace?.("part", { index });
        const part = recordedGuitarTablature(
          {
            ...source,
            tempo: raw.tempo,
            rhythmGrid: raw.rhythmGrid,
            tuning: source.tuning ?? raw.tuning,
            capo: source.capo ?? raw.capo,
            noteEvents: source.noteEvents,
            noteEventsVersion: source.noteEventsVersion,
            noteEventsTruncated: source.noteEventsTruncated
          },
          duration,
          segments,
          picking,
          mixSources,
          !mixSources && Array.isArray(raw.guitarParts),
          trace
        );
        return part ? [part] : [];
      });
      // An invalid optional stem cannot invalidate two aligned ones. A
      // generated split however must retain both halves of the original mix.
      if (
        parts.length >= 2 &&
        (Array.isArray(raw.guitarParts) || parts.length === sources.length)
      ) {
        const [first, ...tracks] = parts;
        const score = normalizeTablature({ ...first, tracks });
        if (score) return finish(score);
      }
    }
  }
  const cleaned = record(raw) ? raw.noteEvidenceWithoutVocals : undefined;
  if (
    record(raw) &&
    record(cleaned) &&
    typeof cleaned.duration === "number" &&
    Math.abs(cleaned.duration - duration) <= 0.08 &&
    cleaned.noteEventsVersion === 1 &&
    cleaned.noteEventsTruncated !== true &&
    Array.isArray(cleaned.noteEvents) &&
    cleaned.noteEvents.length > 0
  ) {
    const score = recordedGuitarTablature(
      {
        ...raw,
        noteEvents: cleaned.noteEvents,
        noteEventsVersion: cleaned.noteEventsVersion,
        noteEventsTruncated: cleaned.noteEventsTruncated,
        lowOctaveSupport: cleaned.lowOctaveSupport
      },
      duration,
      segments,
      accompaniment,
      undefined,
      false,
      trace
    );
    if (score) return finish(score);
  }
  return finish(
    recordedGuitarTablature(
      raw,
      duration,
      segments,
      accompaniment,
      mixSources,
      false,
      trace
    )
  );
}

export function recordedGuitarTablature(
  raw: unknown,
  duration: number,
  segments: readonly ChordSegment[] = [],
  accompaniment?: SongAccompaniment,
  source?: GuitarSourceMap,
  isolatedPart = false,
  trace?: RecognitionTrace
) {
  if (!record(raw)) return;
  if (!Number.isFinite(duration) || duration <= 0 || duration > 900) return;
  if (
    raw.tempo != null &&
    !(
      typeof raw.tempo === "number" &&
      raw.tempo >= (raw.rhythmGrid ? 30 : 40) &&
      raw.tempo <= (raw.rhythmGrid ? 300 : 200)
    )
  )
    return;
  // A neutral clock for unmetered material is not an estimated song tempo.
  const tempo = typeof raw.tempo === "number" ? raw.tempo : 60;
  const isolated = raw.guitarEvidence;
  const evidence =
    record(isolated) &&
    typeof isolated.duration === "number" &&
    Math.abs(isolated.duration - duration) <= 0.08 &&
    isolated.noteEventsVersion === 1 &&
    isolated.noteEventsTruncated !== true &&
    Array.isArray(isolated.noteEvents) &&
    isolated.noteEvents.length > 0
      ? isolated
      : raw;
  if (
    evidence.noteEventsVersion !== 1 ||
    evidence.noteEventsTruncated === true ||
    !Array.isArray(evidence.noteEvents) ||
    evidence.noteEvents.length > 24000
  )
    return;

  const ticksPerSecond = (tempo * TAB_TICKS_PER_BEAT) / 60;
  const barTicks = TAB_TICKS_PER_BEAT * 4;
  let barCount = Math.ceil((duration * ticksPerSecond) / barTicks - 1e-6);

  const events: DetectedPitch[] = [];
  const bass: DetectedPitch[] = [];
  for (const event of evidence.noteEvents) {
    if (
      !record(event) ||
      typeof event.start !== "number" ||
      typeof event.end !== "number" ||
      !(
        event.start >= 0 &&
        event.end > event.start &&
        event.end <= duration + 0.001
      ) ||
      typeof event.midi !== "number" ||
      !Number.isInteger(event.midi) ||
      typeof event.noteEvidence !== "number" ||
      !(event.noteEvidence >= 0.4 && event.noteEvidence <= 1) ||
      typeof event.onsetEvidence !== "number" ||
      !(event.onsetEvidence >= 0 && event.onsetEvidence <= 1)
    )
      continue;
    // A weak model onset is usable only when the independent pitch head
    // corroborates a reattack. Older native responses have no rise field.
    const rise =
      typeof event.onsetRiseEvidence === "number" &&
      Number.isFinite(event.onsetRiseEvidence) &&
      event.onsetRiseEvidence >= 0.28 &&
      event.onsetRiseEvidence <= 1 &&
      event.onsetEvidence >= 0.32
        ? event.onsetRiseEvidence
        : 0;
    const note = {
      start: event.start,
      end: event.end,
      midi: event.midi,
      onset: Math.max(event.onsetEvidence, rise),
      pluck: sourceAttackMask(source, event)?.[1],
      guitarLevel:
        typeof event.guitarLevel === "number" &&
        Number.isFinite(event.guitarLevel)
          ? event.guitarLevel
          : undefined,
      strength: event.noteEvidence,
      offsetEvidence:
        typeof event.offsetFallEvidence === "number" &&
        Number.isFinite(event.offsetFallEvidence) &&
        event.offsetFallEvidence > 0 &&
        event.offsetFallEvidence <= 1
          ? event.offsetFallEvidence
          : undefined
    };
    if (event.onsetEvidence >= 0.48 || rise > 0) events.push(note);
    if (
      event.midi >= 28 &&
      event.midi < TAB_TUNING[0] &&
      event.noteEvidence >= 0.5 &&
      event.end - event.start >= 0.1
    )
      bass.push(note);
  }
  const transients = Array.isArray(evidence.transients)
    ? evidence.transients
    : raw.transients;
  const filtered =
    raw.pannedChannelNoteEvidence ?? raw.filteredStereoNoteEvidence;
  const stereo = raw.stereoNoteEvidence;
  const filteredNotes = stereoGuitarNotes(filtered, duration);
  const filteredTransients = sortedTransientTimes(
    record(filtered) ? filtered.transients : undefined,
    duration
  );
  const sideNotes = stereoGuitarNotes(stereo, duration);
  const sideTransients = sortedTransientTimes(
    record(stereo) ? stereo.transients : undefined,
    duration
  );
  events.sort((a, b) => a.start - b.start || a.midi - b.midi);
  trace?.("accepted-events", { events, bass });
  // Pre-grid arrangements with a saved pattern carry their own attack phase.
  // Reinterpreting their first note as a downbeat would shift edited passages.
  const legacyPhase =
    !raw.rhythmGrid && raw.tempo != null && accompaniment?.sections.length;
  const clock = legacyPhase
    ? undefined
    : transcriptionClock(raw, events, duration);
  trace?.("rhythm", {
    nativeTempo: raw.tempo,
    nativeGrid: raw.rhythmGrid,
    legacyPhase: Boolean(legacyPhase),
    selectedClock: clock ?? null
  });
  if (clock) {
    // Stereo views can join a dropout, but must not replace a phrase with
    // a known preset or a repeated chord shape from another passage.
    if (evidence === raw && filteredNotes.length && sideNotes.length) {
      joinSustainedNoteFragments(
        events,
        [filteredNotes, sideNotes],
        [
          sortedTransientTimes(transients, duration),
          filteredTransients,
          sideTransients
        ]
      );
      events.sort((a, b) => a.start - b.start || a.midi - b.midi);
    }
    const inferred =
      raw.capo == null && raw.tuning == null
        ? inferGuitarTuning(
            events,
            evidence.noteEvents,
            source ?? guitarSourceMap(raw, duration),
            isolatedPart || evidence !== raw
          )
        : undefined;
    const capo =
      typeof raw.capo === "number" &&
      Number.isInteger(raw.capo) &&
      raw.capo >= 0 &&
      raw.capo <= 12
        ? raw.capo
        : (inferred?.capo ?? 0);
    const specified =
      Array.isArray(raw.tuning) &&
      raw.tuning.length === 6 &&
      raw.tuning.every((n) => Number.isInteger(n) && n >= 24 && n <= 88 - capo)
        ? (raw.tuning as number[])
        : undefined;
    const tuning =
      inferred?.tuning ?? (specified ?? TAB_TUNING).map((p) => p + capo);
    const notes: TabNote[] = [],
      active: (TabNote | undefined)[] = [];
    const playable = inferred ? events.filter(inferred.playable) : events;
    trace?.("playable-events", { events: playable, tuning, capo });
    assignMelodyPositions(playable, tuning, 24 - capo);
    const groups = quantizeAttacks(playable, clock);
    trace?.("groups", groups);
    // A collapsed pickup or tail is a joint assignment even when the
    // detector initially reported several isolated melody attacks.
    for (const { attack } of groups)
      if (attack.length > 1)
        for (const note of attack)
          if (note.string !== undefined) delete note.string;
    assignRingingPositions(groups, { tuning, capo });
    for (const [index, { tick, attack }] of groups.entries()) {
      const choices = placeTabAttack(attack, tick, active, tuning, 24 - capo);
      releaseForPosition(choices, active, tick);
      markAttack(choices, groups, index, tuning);
      for (const choice of choices) {
        const previous = active[choice.string];
        if (previous?.duration && previous.tick + previous.duration > tick)
          previous.duration = roundTabTick(tick - previous.tick);
        active[choice.string] = choice;
        notes.push(choice);
      }
    }
    if (notes.length) {
      trace?.("articulation", notes);
      resolveStringVoices(notes, clock);
      trace?.("durations-and-voices", notes);
      const score = writeMeasures(
        notes.filter((n) => tabNoteDuration(n) > 0),
        clock,
        segments
      );
      return normalizeTablature({
        version: 3,
        ...clock,
        barCount: clock.grid.length,
        ...score,
        ...(inferred || capo || specified ? { tuning } : {}),
        ...(capo ? { capo } : {})
      });
    }
    return;
  }
  // A rejected measured grid must not fall through to the legacy 4/4
  // notation path. Its BPM can remain a layout clock, but supplies neither
  // a reliable meter nor a downbeat. Keep acoustic evidence on these notes.
  const rejectedGrid = raw.rhythmGrid != null && !legacyPhase;
  const unmetered = raw.tempo == null || rejectedGrid;
  if (barCount < 1 || barCount > TAB_MAX_BARS) return;
  if (evidence === raw && accompaniment)
    recoverPickingFundamentals(
      events,
      raw.lowOctaveSupport,
      stereo,
      accompaniment
    );
  if (evidence === raw && filteredNotes.length && sideNotes.length)
    joinSustainedNoteFragments(
      events,
      [filteredNotes, sideNotes],
      [
        sortedTransientTimes(transients, duration),
        filteredTransients,
        sideTransients
      ]
    );
  if (
    Array.isArray(transients) &&
    transients.length <= 15000 &&
    accompaniment &&
    !isolatedPart
  ) {
    replaceStrumRuns(
      events,
      bass,
      transients,
      filteredNotes,
      stereoGuitarNotes(filtered, duration, 28, TAB_TUNING[0] - 1),
      filteredTransients,
      raw.pannedChannelNoteEvidence ? sideNotes : [],
      raw.pannedChannelNoteEvidence ? sideTransients : [],
      segments,
      accompaniment,
      duration
    );
  }
  if (accompaniment && bass.length && filteredNotes.length && sideNotes.length)
    suppressPickingSubharmonics(
      events,
      bass,
      [filteredNotes, sideNotes],
      accompaniment
    );
  events.sort((a, b) => a.start - b.start || a.midi - b.midi);
  if (raw.tempo != null) assignMelodyPositions(events);

  const notes: TabNote[] = [];
  const active: (TabNote | undefined)[] = [];
  const legacyGroups = trace
    ? ([] as { tick: number; attack: unknown[] }[])
    : undefined;
  let first = 0;
  while (first < events.length) {
    const tick = roundTabTick(events[first].start * ticksPerSecond);
    let next = first + 1;
    while (
      next < events.length &&
      roundTabTick(events[next].start * ticksPerSecond) === tick
    )
      next++;
    const attack = events.slice(first, next).flatMap((note) => {
      const end = roundTabTick(Math.min(note.end, duration) * ticksPerSecond);
      return end > tick
        ? [
            {
              ...note,
              duration: roundTabTick(end - tick),
              ...(rejectedGrid
                ? {
                    attackSeconds: note.start,
                    soundingSeconds: note.end - note.start
                  }
                : {})
            }
          ]
        : [];
    });
    const choices = placeTabAttack(
      attack,
      tick,
      active,
      unmetered ? TAB_TUNING : undefined,
      24,
      isolatedPart
    );
    legacyGroups?.push({ tick, attack: attack.map((n) => ({ ...n })) });
    if (unmetered) releaseForPosition(choices, active, tick);
    for (const choice of choices) {
      const previous = active[choice.string];
      if (previous?.duration && previous.tick + previous.duration > tick)
        previous.duration = roundTabTick(tick - previous.tick);
      active[choice.string] = choice;
      notes.push(choice);
    }
    if (notes.length > TAB_MAX_NOTES) return;
    first = next;
  }

  if (!notes.length) return;
  trace?.("groups", legacyGroups);
  trace?.("legacy-durations", notes);
  if (unmetered) {
    // The tab editor needs page boundaries even without a measured pulse.
    // Preserve the unquantized times and do not expose these as detected beats.
    const layout = { tempo, beatsPerBar: 4, barCount };
    return normalizeTablature({
      version: 3,
      ...layout,
      unmetered: true,
      ...writeMeasures(notes, layout, segments)
    });
  }
  const offset = accompaniment && !isolatedPart ? openingScoreOffset(notes) : 0;
  if (accompaniment && filteredTransients.length && sideTransients.length)
    addMutedPickingStrokes(
      notes,
      accompaniment,
      ticksPerSecond,
      sortedTransientTimes(transients, duration),
      filteredTransients,
      sideTransients
    );
  if (offset) {
    barCount = Math.ceil((duration * ticksPerSecond - offset) / barTicks);
    for (const note of notes) note.tick = roundTabTick(note.tick - offset);
  }
  let scoreNotes = notateMutedPickingBars(notes, ticksPerSecond, barTicks);
  const channels = [events, filteredNotes, sideNotes];
  if (scoreNotes !== notes) {
    tiePickingBarContinuations(scoreNotes, channels, {
      offset,
      ticksPerSecond,
      barTicks
    });
    scoreNotes = dropPickingOctaveShadows(
      scoreNotes,
      channels,
      offset,
      ticksPerSecond
    );
  }
  return normalizeTablature({
    version: 3,
    tempo,
    beatsPerBar: 4,
    barCount,
    ...(offset ? { audioOffset: offset / ticksPerSecond } : {}),
    notes: scoreNotes,
    rests: recordedRests(scoreNotes, barCount * barTicks, barTicks)
  });
}

function readLowOctaveSupport(value: unknown) {
  if (!Array.isArray(value) || value.length > TAB_MAX_NOTES) return [];
  return value
    .flatMap((entry) => {
      if (!Array.isArray(entry) || entry.length !== 2) return [];
      const [start, midi] = entry;
      return typeof start === "number" &&
        Number.isFinite(start) &&
        typeof midi === "number" &&
        Number.isInteger(midi)
        ? [{ start, midi }]
        : [];
    })
    .sort((a, b) => a.start - b.start);
}

function recoverPickingFundamentals(
  events: DetectedPitch[],
  spectralSupport: unknown,
  side: unknown,
  accompaniment: SongAccompaniment
) {
  const mixSupport = readLowOctaveSupport(spectralSupport);
  const sideSupport = readLowOctaveSupport(
    record(side) ? side.lowOctaveSupport : null
  );
  if (!mixSupport.length || !sideSupport.length) return;
  const sideTimes = sideSupport.map(({ start }) => start);
  const picking = accompaniment.sections.filter(
    ({ kind }) => kind === "picking"
  );
  const pitchEvents = new Map<number, DetectedPitch[]>();
  for (const note of events) {
    const pitches = pitchEvents.get(note.midi) ?? [];
    pitches.push(note);
    pitchEvents.set(note.midi, pitches);
  }
  for (const { start, midi } of mixSupport) {
    if (midi < TAB_TUNING[0] || midi >= TAB_TUNING[0] + 8) continue;
    if (!picking.some(({ start: from, end }) => start >= from && start < end))
      continue;
    const octave = pitchEvents.get(midi + 12) ?? [];
    const index = octave.findIndex(
      (pitch) => Math.abs(pitch.start - start) < 0.015
    );
    const harmonic = octave[index];
    const pluck = octave[index + 1];
    if (
      !harmonic ||
      !pluck ||
      (harmonic.onset ?? 1) > 0.81 ||
      (pluck.onset ?? 0) < 0.83 ||
      (pluck.strength ?? 0) - (harmonic.strength ?? 1) < 0.065 ||
      Math.abs(harmonic.end - pluck.start) > 0.035 ||
      pluck.start - start < 0.14 ||
      pluck.start - start > 0.4
    )
      continue;
    const heardOnSide = sideSupport
      .slice(
        firstAtOrAfter(sideTimes, start - 0.035),
        firstAtOrAfter(sideTimes, start + 0.035)
      )
      .some((pitch) => pitch.midi === midi);
    if (
      !heardOnSide ||
      pitchEvents
        .get(midi)
        ?.some((pitch) => pitch.start < pluck.start && pitch.end > start - 0.05)
    )
      continue;
    harmonic.midi = midi;
    harmonic.end = pluck.end;
    const fundamentals = pitchEvents.get(midi) ?? [];
    fundamentals.push(harmonic);
    pitchEvents.set(midi, fundamentals);
  }
}

function suppressPickingSubharmonics(
  events: DetectedPitch[],
  bass: readonly DetectedPitch[],
  views: readonly (readonly DetectedPitch[])[],
  accompaniment: SongAccompaniment
) {
  const bassTimes = bass.map(({ start }) => start);
  const viewTimes = views.map((view) => view.map(({ start }) => start));
  const picking = accompaniment.sections.filter(
    ({ kind }) => kind === "picking"
  );
  for (let i = events.length - 1; i >= 0; i--) {
    const { midi, start, onset } = events[i];
    if (
      midi < TAB_TUNING[0] ||
      midi >= TAB_TUNING[1] ||
      (onset ?? 1) >= 0.62 ||
      !picking.some(({ start: from, end }) => start >= from && start < end)
    )
      continue;
    const otherBass = bass.slice(
      firstAtOrAfter(bassTimes, start - 0.045),
      firstAtOrAfter(bassTimes, start + 0.045)
    );
    if (
      views.every((view, index) => {
        const window = view.slice(
          firstAtOrAfter(viewTimes[index], start - 0.075),
          firstAtOrAfter(viewTimes[index], start + 0.06)
        );
        return (
          !window.some((pitch) => pitch.midi === midi) &&
          window.some(
            (pitch) => pitch.midi === midi + 12 && (pitch.onset ?? 0) >= 0.76
          ) &&
          otherBass.some((fundamental) =>
            window.some(
              (pitch) =>
                pitch.midi === fundamental.midi + 12 &&
                (pitch.onset ?? 0) >= 0.72
            )
          )
        );
      })
    )
      events.splice(i, 1);
  }
}

function dropPickingOctaveShadows(
  notes: readonly TabNote[],
  channels: readonly (readonly DetectedPitch[])[],
  offset: number,
  ticksPerSecond: number
) {
  const eighth = TAB_TICKS_PER_BEAT / 2;
  const notePitch = (note: TabNote) => TAB_TUNING[note.string] + note.fret;
  const byTick = new Map<number, TabNote[]>();
  for (const note of notes) {
    const group = byTick.get(note.tick) ?? [];
    group.push(note);
    byTick.set(note.tick, group);
  }
  const times = channels.map((channel) => channel.map(({ start }) => start));
  return notes.filter((note) => {
    if (note.accent || note.tie || note.tick % eighth !== 0) return true;
    const midi = notePitch(note);
    const tiedFromPrevious = byTick
      .get(note.tick - eighth)
      ?.some(
        (prior) =>
          prior.tie && prior.string === note.string && prior.fret === note.fret
      );
    if (tiedFromPrevious) return true;
    const bass = byTick
      .get(note.tick)
      ?.find(
        (candidate) => candidate.tie && notePitch(candidate) === midi - 12
      );
    const repeated = byTick
      .get(note.tick + eighth)
      ?.some(
        (candidate) =>
          candidate.string === note.string &&
          candidate.fret === note.fret &&
          !candidate.accent
      );
    if (!bass || notePitch(bass) > 45 || !repeated) return true;
    if (
      !byTick
        .get(note.tick + 2 * eighth)
        ?.some(({ accent }) => accent === "dead")
    )
      return true;
    const onset = (note.tick + offset) / ticksPerSecond;
    const repeat = (note.tick + eighth + offset) / ticksPerSecond;
    // An octave of the ringing bass is a candidate harmonic. Preserve the
    // upper pitch if any view hears two comparable, independent attacks.
    return !channels.every((channel, i) => {
      const candidates = channel.slice(
        firstAtOrAfter(times[i], onset - 0.055),
        firstAtOrAfter(times[i], repeat + 0.09)
      );
      const early = candidates.find(
        (event) => event.midi === midi && Math.abs(event.start - onset) < 0.055
      );
      const later = candidates.find(
        (event) =>
          event.midi === midi &&
          Math.abs(event.start - repeat) < 0.09 &&
          (event.onset ?? 0) > 0.83
      );
      return (
        early &&
        later &&
        (early.onset ?? 1) < 0.82 &&
        (later.strength ?? 0) - (early.strength ?? 1) >= 0.07
      );
    });
  });
}

function tiePickingBarContinuations(
  notes: readonly TabNote[],
  channels: readonly (readonly DetectedPitch[])[],
  {
    offset,
    ticksPerSecond,
    barTicks
  }: { offset: number; ticksPerSecond: number; barTicks: number }
) {
  const mutedBars = new Set(
    notes
      .filter(({ accent }) => accent === "dead")
      .map(({ tick }) => Math.floor(tick / barTicks))
  );
  const times = channels.map((channel) => channel.map(({ start }) => start));
  const previousByString = new Map<number, TabNote>();
  for (const note of notes) {
    const previous = previousByString.get(note.string);
    previousByString.set(note.string, note);
    if (
      !previous ||
      previous.accent === "dead" ||
      note.accent === "dead" ||
      note.tick === 0 ||
      note.tick % barTicks !== 0 ||
      !mutedBars.has(note.tick / barTicks - 1) ||
      previous.fret !== note.fret ||
      tabTickEnd(previous.tick, tabNoteDuration(previous)) !== note.tick
    )
      continue;
    const midi = TAB_TUNING[note.string] + note.fret;
    const time = (note.tick + offset) / ticksPerSecond;
    const onset = (previous.tick + offset) / ticksPerSecond;
    const sustained = channels.every((channel, i) => {
      const window = channel.slice(
        firstAtOrAfter(times[i], onset - 0.075),
        firstAtOrAfter(times[i], time + 0.075)
      );
      const before = window.find(
        (event) =>
          event.midi === midi &&
          Math.abs(event.start - onset) < 0.075 &&
          (event.onset ?? 0) >= 0.85
      );
      if (!before) return false;
      return (
        window.some(
          (event) =>
            event.midi === midi &&
            Math.abs(event.start - time) < 0.065 &&
            Math.abs(before.end - event.start) < 0.016 &&
            (event.onset ?? 1) <= 0.79 &&
            (before.onset ?? 0) - (event.onset ?? 1) >= 0.11
        ) &&
        window.some(
          (event) =>
            event.midi !== midi &&
            Math.abs(event.start - time) < 0.065 &&
            (event.onset ?? 0) >= 0.88
        )
      );
    });
    if (sustained) previous.tie = true;
  }
}

function notateMutedPickingBars(
  notes: readonly TabNote[],
  ticksPerSecond: number,
  barTicks: number
) {
  const eighth = TAB_TICKS_PER_BEAT / 2;
  const tolerance = Math.min(eighth / 3, 0.075 * ticksPerSecond);
  const gridTick = (tick: number) => Math.round(tick / eighth) * eighth;
  const nearGrid = (tick: number) =>
    Math.abs(gridTick(tick) - tick) <= tolerance;
  const bars = new Map<number, Set<number>>();
  const muted = new Set<number>();
  for (const note of notes) {
    const bar = Math.floor(note.tick / barTicks);
    const times = bars.get(bar) ?? new Set<number>();
    times.add(note.tick);
    bars.set(bar, times);
    if (note.accent === "dead") muted.add(bar);
  }
  if (!muted.size) return notes;
  const regularBars = new Set(
    [...muted].filter((bar) => {
      const times = [...(bars.get(bar) ?? [])];
      return (
        new Set(times.map(gridTick)).size >= 5 &&
        times.filter(nearGrid).length >= 0.8 * times.length
      );
    })
  );
  if (!regularBars.size) return notes;

  const snap = (note: TabNote) => {
    const end = tabTickEnd(note.tick, tabNoteDuration(note));
    const tick = gridTick(note.tick);
    const release = gridTick(end);
    return regularBars.has(Math.floor(note.tick / barTicks)) &&
      nearGrid(note.tick) &&
      nearGrid(end) &&
      release > tick
      ? { ...note, tick, duration: release - tick }
      : note;
  };
  const proposed = notes.map(snap);
  const byString = new Map<number, number>();
  const collisions = new Set<number>();
  for (let i = 0; i < proposed.length; i++) {
    const note = proposed[i];
    const previous = byString.get(note.string);
    if (
      previous !== undefined &&
      Math.max(proposed[previous].tick, notes[previous].tick) >=
        Math.min(note.tick, notes[i].tick)
    ) {
      collisions.add(previous);
      collisions.add(i);
    }
    byString.set(note.string, i);
  }
  for (const i of collisions) proposed[i] = notes[i];
  const attacks = [
    ...new Set(
      proposed.map(({ tick }) => tick).filter((tick) => tick % eighth === 0)
    )
  ].sort((a, b) => a - b);
  const score = proposed.flatMap((note, i) => {
    if (note === notes[i] || note.accent === "dead") return [note];
    const release = tabTickEnd(note.tick, tabNoteDuration(note));
    const cuts = attacks.slice(
      firstAtOrAfter(attacks, note.tick + eighth),
      firstAtOrAfter(attacks, release)
    );
    return [...cuts, release].map((end, index) => {
      const tick = cuts[index - 1] ?? note.tick;
      return {
        ...note,
        tick,
        duration: end - tick,
        ...(index < cuts.length ? { tie: true } : {})
      };
    });
  });
  return score.length <= TAB_MAX_NOTES
    ? score.sort((a, b) => a.tick - b.tick || a.string - b.string)
    : notes;
}

function addMutedPickingStrokes(
  notes: TabNote[],
  accompaniment: SongAccompaniment,
  ticksPerSecond: number,
  mix: readonly number[],
  filtered: readonly number[],
  side: readonly number[]
) {
  const tickTimes = notes.map(({ tick }) => tick / ticksPerSecond);
  const beat = 60 / accompaniment.tempo;
  const picking = accompaniment.sections.filter(
    ({ kind }) => kind === "picking"
  );
  const attacks = [...new Set([...mix, ...filtered, ...side])].sort(
    (a, b) => a - b
  );
  const candidates: {
    time: number;
    shared: boolean;
    tight: boolean;
    strings: TabNote[];
  }[] = [];
  for (const time of attacks) {
    if (!picking.some(({ start, end }) => time >= start && time < end))
      continue;
    if (time - (candidates.at(-1)?.time ?? -Infinity) < 0.05) continue;
    const before = firstAtOrAfter(tickTimes, time - 0.065);
    if (tickTimes[before] <= time + 0.065) continue;
    const releases = new Map<number, TabNote>();
    for (let i = firstAtOrAfter(tickTimes, time - 0.9); i < before; i++) {
      const note = notes[i];
      const end = tabTickEnd(note.tick, tabNoteDuration(note)) / ticksPerSecond;
      if (end > time - 0.075 && end < time + 0.11)
        releases.set(note.string, note);
    }
    const strings = [...releases.values()];
    const near = (note: TabNote, window: number) =>
      Math.abs(
        tabTickEnd(note.tick, tabNoteDuration(note)) / ticksPerSecond - time
      ) < window;
    const tightStrings = strings.filter((note) => near(note, 0.04));
    const tight = tightStrings.length >= 2;
    const shared =
      [mix, filtered, side].filter((channel) =>
        measuredAt(channel, time, 0.027)
      ).length >= 2;
    if (!tight && (!shared || tightStrings.length === 0 || strings.length < 2))
      continue;
    candidates.push({
      time,
      shared,
      tight,
      strings: tight ? strings.filter((note) => near(note, 0.075)) : strings
    });
  }
  const anchors = candidates.filter(({ shared, tight }) => shared && tight);
  for (const { time, shared, tight, strings } of candidates) {
    // Recurring mutes corroborate a quiet click or a shared click whose
    // release was smeared by pitch analysis.
    if (
      !(shared && tight) &&
      anchors.filter(({ time: other }) =>
        [4, 8, 12, 16].some(
          (beats) => Math.abs(Math.abs(other - time) - beats * beat) < 0.055
        )
      ).length < 2
    )
      continue;
    if (notes.length + strings.length > TAB_MAX_NOTES) break;
    const tick = roundTabTick(time * ticksPerSecond);
    for (const note of strings) {
      const { string, fret } = note;
      if (!tight && tabTickEnd(note.tick, tabNoteDuration(note)) > tick)
        note.duration = roundTabTick(tick - note.tick);
      notes.push({
        string,
        fret,
        tick,
        duration: TAB_TICKS_PER_BEAT / 2,
        accent: "dead"
      });
    }
  }
  notes.sort((a, b) => a.tick - b.tick || a.string - b.string);
}

function openingScoreOffset(notes: readonly TabNote[]) {
  const eighth = TAB_TICKS_PER_BEAT / 2;
  const firstTick = notes[0].tick;
  if (firstTick < eighth / 2 || firstTick > eighth * 1.5) return 0;
  const attacks: number[] = [];
  for (const { tick } of notes) {
    if (tick > 16 * TAB_TICKS_PER_BEAT) break;
    if (tick - (attacks.at(-1) ?? -Infinity) > 1) attacks.push(tick);
  }
  if (attacks.length < 16) return 0;
  const error = (phase: number) =>
    attacks.reduce((sum, tick) => {
      const relative = tick - phase;
      return (
        sum +
        Math.min(2, Math.abs(relative - eighth * Math.round(relative / eighth)))
      );
    }, 0);
  const originalError = error(0);
  const shiftedError = Math.min(
    error(firstTick - 0.5),
    error(firstTick),
    error(firstTick + 0.5)
  );
  return shiftedError < 0.88 * originalError ? firstTick : 0;
}

function recordedRests(
  notes: readonly TabNote[],
  end: number,
  barTicks: number
) {
  const rests: TabRest[] = [];
  const eighth = TAB_TICKS_PER_BEAT / 2;
  const durations = [barTicks, barTicks / 2, TAB_TICKS_PER_BEAT, eighth];
  let soundingUntil = 0;
  const appendGap = (until: number) => {
    // Only write complete grid-aligned rests within a gap. Measured releases
    // and attacks keep their original timing, including rings across barlines.
    let tick = Math.ceil(soundingUntil / eighth) * eighth;
    while (
      tick + eighth <= until &&
      notes.length + rests.length < TAB_MAX_NOTES
    ) {
      const duration =
        durations.find(
          (value) => tick % value === 0 && tick + value <= until
        ) ?? eighth;
      rests.push({ tick, duration });
      tick += duration;
    }
  };
  for (const note of notes) {
    appendGap(note.tick);
    soundingUntil = Math.max(
      soundingUntil,
      tabTickEnd(note.tick, tabNoteDuration(note))
    );
  }
  appendGap(end);
  return rests;
}

function assignMelodyPositions(
  events: DetectedPitch[],
  tuning?: readonly number[],
  maxFret = 24
) {
  const openStrings = tuning ?? TAB_TUNING;
  type Position = {
    string: number;
    fret: number;
    cost: number;
    previous: number;
  };
  const isSingle = (index: number) => {
    const note = events[index];
    // Sequential attacks are not necessarily a melody. If the preceding
    // two strings are still sounding, let the polyphonic solver assign this
    // gesture instead of prematurely cutting an arpeggio to one voice.
    if (
      tuning &&
      index >= 2 &&
      events[index - 2].end > note.start + 0.05 &&
      events[index - 1].end > note.start + 0.05
    )
      return false;
    return (
      note.string === undefined &&
      [events[index - 1], events[index + 1]].every(
        (other) => !other || Math.abs(note.start - other.start) > 0.04
      )
    );
  };
  let first = 0;
  while (first < events.length) {
    let end = first;
    while (
      end < events.length &&
      isSingle(end) &&
      (end === first || events[end].start - events[end - 1].start < 0.5)
    )
      end++;
    if (end - first >= 6) {
      const positions: Position[][] = [];
      for (let index = first; index < end; index++) {
        const note = events[index];
        const previousNote = events[index - 1];
        const previous = positions.at(-1);
        // As a melody climbs, allow a higher hand position instead of
        // always pulling the phrase back toward the lowest available fret.
        const preferredFret = Math.max(
          2,
          Math.min(7, (note.midi - openStrings[1]) / 3)
        );
        const options: Position[] = [];
        openStrings.forEach((open, string) => {
          const fret = note.midi - open;
          if (fret < 0 || fret > maxFret) return;
          const positionCost =
            (fret === 0 ? 0.5 : Math.abs(fret - preferredFret) * 0.28) +
            Math.max(0, fret - 15) * 0.4;
          let cost = previous ? Infinity : positionCost;
          let from = -1;
          previous?.forEach((last, i) => {
            // An open string supplies no evidence of a left-hand position.
            const movement =
              fret && last.fret
                ? Math.max(0, Math.abs(fret - last.fret) - 1)
                : 0;
            const shiftCost =
              movement * 2.2 +
              Math.abs(string - last.string) * 0.65 +
              (fret === 0 && last.fret >= 5 ? 0.9 : 0) +
              (string === last.string &&
              note.midi !== previousNote.midi &&
              previousNote.end > note.start + 0.06
                ? 1.5
                : 0);
            const time = note.start - previousNote.start;
            const candidate =
              last.cost + positionCost + shiftCost * Math.max(0.5, 1 - time);
            if (candidate < cost) {
              cost = candidate;
              from = i;
            }
          });
          options.push({ string, fret, cost, previous: from });
        });
        if (!options.length) break;
        positions.push(options);
      }
      if (positions.length === end - first) {
        const last = positions[positions.length - 1];
        let selected = last.reduce(
          (best, option, i) => (option.cost < last[best].cost ? i : best),
          0
        );
        for (let index = positions.length - 1; index >= 0; index--) {
          const choice = positions[index][selected];
          events[first + index].string = choice.string;
          selected = choice.previous;
        }
      }
    }
    first = Math.max(end, first + 1);
  }
}

// One hand can move only after releasing the previous fretted position.
// Choose the five-fret span retaining most of the still-sounding voices.
// Open strings and the underlying acoustic measurements are never shortened.
function displacedNotes(
  attack: readonly TabNote[],
  active: readonly (TabNote | undefined)[],
  tick: number
) {
  const frets = attack.filter((n) => n.fret).map((n) => n.fret);
  if (!frets.length) return [];
  const held = active.filter(
    (n): n is TabNote =>
      !!n &&
      n.fret > 0 &&
      tabTickEnd(n.tick, tabNoteDuration(n)) > tick &&
      !attack.some((a) => a.string === n.string)
  );
  if (!held.length) return [];
  let best = held,
    loss = Infinity;
  const from = Math.max(1, Math.max(...frets) - 5);
  const to = Math.min(...frets);
  for (let min = from; min <= to; min++) {
    const displaced = held.filter((n) => n.fret < min || n.fret > min + 5);
    if (!displaced.length) return [];
    const cost = displaced.reduce(
      (sum, n) =>
        sum +
        1 +
        Math.min(1, (n.tick + tabNoteDuration(n) - tick) / TAB_TICKS_PER_BEAT),
      0
    );
    if (cost < loss) {
      best = displaced;
      loss = cost;
    }
  }
  return best;
}
function releaseForPosition(
  attack: readonly TabNote[],
  active: readonly (TabNote | undefined)[],
  tick: number
) {
  for (const note of displacedNotes(attack, active, tick)) {
    note.duration = roundTabTick(tick - note.tick);
    delete note.tuplet;
  }
}

function placeTabAttack(
  attack: readonly {
    midi: number;
    string?: number;
    duration: number;
    soundingSeconds?: number;
    attackSeconds?: number;
    offsetEvidence?: number;
    tuplet?: TabNote["tuplet"];
    strength?: number;
    onset?: number;
  }[],
  tick: number,
  active: readonly (TabNote | undefined)[],
  tuning?: readonly number[],
  maxFret = 24,
  isolatedPart = false
) {
  type Placement = { notes: TabNote[]; fixed: number; cost: number };
  const better = (a: Placement, b: Placement) =>
    a.fixed > b.fixed ||
    (a.fixed === b.fixed &&
      (a.notes.length > b.notes.length ||
        (a.notes.length === b.notes.length && a.cost < b.cost)));
  const empty: Placement = { notes: [], fixed: 0, cost: 0 };
  const recentFrets = isolatedPart
    ? active
        .flatMap((note) =>
          note && note.fret > 0 && tick - note.tick <= 2 * TAB_TICKS_PER_BEAT
            ? [note.fret]
            : []
        )
        .sort((a, b) => a - b)
    : [];
  // A single fretted note is weak evidence of a hand position.
  const hand =
    recentFrets.length >= 2
      ? recentFrets[Math.floor((recentFrets.length - 1) / 2)]
      : undefined;
  let placements = new Map([[0, empty]]);
  // A six-bit mask makes the assignment joint while bounding it to 64 states.
  const fretted = active
    .filter((n) => n && n.fret > 0 && n.tick + tabNoteDuration(n) > tick - 24)
    .map((n) => n!.fret);
  const center =
    fretted.reduce((a, b) => a + b, 0) / Math.max(1, fretted.length);
  for (const note of attack) {
    const updated = new Map(placements);
    (tuning ?? TAB_TUNING).forEach((open, string) => {
      const fret = note.midi - open;
      if (
        (note.string !== undefined && note.string !== string) ||
        fret < 0 ||
        fret > maxFret
      )
        return;
      const previous = active[string];
      const remaining = previous
        ? Math.max(0, previous.tick + (previous.duration ?? 0) - tick)
        : 0;
      const shift =
        hand === undefined || fret === 0
          ? 0
          : 3 * Math.max(0, Math.abs(hand - fret) - 1);
      const cost = !tuning
        ? fret + Math.min(12, remaining) * 2 + shift
        : fret * 0.35 +
          (fret && center ? Math.abs(fret - center) * 0.75 : 0) +
          (remaining > 0 && previous?.fret !== fret
            ? Math.min(16, remaining * 2)
            : 0) -
          ((note.strength ?? 0) + (note.onset ?? 0)) * 4;
      const bit = 1 << string;
      for (const [mask, placement] of placements) {
        if (mask & bit) continue;
        if (
          tuning &&
          fret &&
          placement.notes.some((n) => n.fret > 0 && Math.abs(n.fret - fret) > 5)
        )
          continue;
        const candidate: Placement = {
          notes: [
            ...placement.notes,
            {
              string,
              fret,
              tick,
              duration: note.duration,
              ...(note.soundingSeconds
                ? {
                    soundingSeconds: note.soundingSeconds,
                    attackSeconds: note.attackSeconds
                  }
                : {}),
              ...(note.tuplet ? { tuplet: note.tuplet } : {}),
              ...(note.offsetEvidence !== undefined
                ? { offsetEvidence: note.offsetEvidence }
                : {})
            }
          ],
          fixed: placement.fixed + Number(note.string !== undefined),
          cost: placement.cost + cost
        };
        const existing = updated.get(mask | bit);
        if (!existing || better(candidate, existing))
          updated.set(mask | bit, candidate);
      }
    });
    placements = updated;
  }
  let best = empty;
  for (const placement of placements.values()) {
    // Prefer an equivalent voicing that lets the held strings ring.
    if (tuning) {
      for (const n of displacedNotes(placement.notes, active, tick))
        placement.cost += Math.min(
          16,
          (n.tick + tabNoteDuration(n) - tick) * 2
        );
    }
    if (better(placement, best)) best = placement;
  }
  return best.notes;
}

function joinSustainedNoteFragments(
  events: DetectedPitch[],
  channels: readonly DetectedPitch[][],
  transients: readonly number[][]
) {
  if (transients.some((channel) => !channel.length)) return;
  const context = 0.024;
  const indexed = channels.map((channel) => {
    const pitches = new Map<
      number,
      { notes: DetectedPitch[]; times: number[] }
    >();
    for (const note of channel) {
      const track = pitches.get(note.midi) ?? { notes: [], times: [] };
      track.notes.push(note);
      track.times.push(note.start);
      pitches.set(note.midi, track);
    }
    return pitches;
  });
  events.sort((a, b) => a.start - b.start);
  const attacks = [...events];
  const attackTimes = attacks.map(({ start }) => start);
  const following: (DetectedPitch | undefined)[] = [];
  const nextByPitch = new Map<number, DetectedPitch>();
  for (let i = attacks.length - 1; i >= 0; i--) {
    const note = attacks[i];
    following[i] = nextByPitch.get(note.midi);
    nextByPitch.set(note.midi, note);
  }
  const weakSplit = (
    before: DetectedPitch,
    after: DetectedPitch | undefined,
    beforeMin = 0.32,
    afterMax = 0.33
  ) =>
    after !== undefined &&
    before.onset !== undefined &&
    after.onset !== undefined &&
    after.onset <= 0.67 &&
    before.onset - after.onset >= 0.12 &&
    before.end - before.start >= beforeMin &&
    after.end - after.start <= afterMax &&
    Math.abs(before.end - after.start) <= 0.016;
  const previousByPitch = new Map<number, DetectedPitch>();
  let kept = 0;
  for (let i = 0; i < attacks.length; i++) {
    const note = attacks[i];
    const previous = previousByPitch.get(note.midi);
    const next = following[i];
    const octave = previousByPitch.get(note.midi + 12);
    if (
      note.midi <= 47 &&
      next &&
      octave &&
      octave.start <= note.start - 0.07 &&
      octave.end >= note.end - 0.013 &&
      note.end - note.start <= 0.14 &&
      Math.abs(note.end - next.start) <= 0.016 &&
      (note.onset ?? 1) <= 0.64 &&
      (next.onset ?? 0) >= 0.78 &&
      transients.every(
        (channel) =>
          !measuredAt(channel, note.start, 0.038) &&
          measuredAt(channel, next.start, 0.04)
      )
    )
      continue;
    if (
      previous &&
      Math.abs(note.start - previous.end) <= 0.015 &&
      ((transients.every((channel) => !measuredAt(channel, note.start, 0.04)) &&
        indexed.every((channel) => {
          const track = channel.get(note.midi);
          if (!track) return false;
          const index = firstAtOrAfter(track.times, note.start - context) - 1;
          const held = track.notes[index];
          return (
            held?.end >= note.start + context &&
            Math.abs(held.start - previous.start) <= 0.02
          );
        })) ||
        // A source-masked upper string can split too. Require physical
        // evidence against a new pluck, agreement in both views and a later
        // independently strong same-pitch attack. An ordinary weak repluck
        // with its own physical excitation must remain a separate event.
        (note.pluck !== undefined &&
          note.pluck < 25 &&
          previous.pluck !== undefined &&
          note.pluck < previous.pluck &&
          next &&
          (next.onset ?? 0) >= 0.7 &&
          Math.abs(note.end - next.start) <= 0.016 &&
          weakSplit(previous, note, 0.06, note.end - note.start + context) &&
          attacks
            .slice(
              firstAtOrAfter(attackTimes, note.start - context),
              firstAtOrAfter(attackTimes, note.start + context)
            )
            .some(
              (other) =>
                other.midi !== note.midi &&
                (other.onset ?? 0) >= 0.8 &&
                (other.pluck ?? 0) >= 25
            ) &&
          indexed.some((channel) => {
            const track = channel.get(note.midi);
            if (!track) return false;
            const index = firstAtOrAfter(track.times, note.start - context);
            const held = track.notes[index - 1];
            return (
              held &&
              Math.abs(held.start - previous.start) <= context &&
              held.end >= note.end - context &&
              (!track.notes[index] ||
                track.notes[index].start > note.start + context)
            );
          }) &&
          indexed.every((channel) => {
            const track = channel.get(note.midi);
            if (!track) return false;
            const index = firstAtOrAfter(track.times, note.start - context);
            const before = track.notes[index - 1],
              after = track.notes[index];
            return (
              before &&
              Math.abs(before.start - previous.start) <= context &&
              ((before.end >= note.end - context &&
                (!after || after.start > note.start + context)) ||
                (after &&
                  Math.abs(after.start - note.start) <= context &&
                  weakSplit(
                    before,
                    after,
                    0.06,
                    note.end - note.start + context
                  )))
            );
          })) ||
        // When a higher string is plucked over a sustained bass, the pitch
        // tracker can split the bass at the shared transient in every view.
        (note.midi <= 47 &&
          weakSplit(previous, note) &&
          attacks
            .slice(
              firstAtOrAfter(attackTimes, note.start - 0.024),
              firstAtOrAfter(attackTimes, note.start + 0.024)
            )
            .some(
              ({ midi, onset }) => midi > note.midi && (onset ?? 0) >= 0.8
            ) &&
          indexed.every((channel) => {
            const track = channel.get(note.midi);
            if (!track) return false;
            const next = firstAtOrAfter(track.times, note.start - 0.024);
            const before = track.notes[next - 1];
            const after = track.notes[next];
            return (
              before &&
              after &&
              Math.abs(before.start - previous.start) <= 0.024 &&
              Math.abs(after.start - note.start) <= 0.024 &&
              weakSplit(before, after)
            );
          })) ||
        // One view can hear the bass continuously even when the mix and
        // the other view split its decay at a new upper-string attack.
        (note.midi <= 47 &&
          weakSplit(previous, note, 0.2, 0.4) &&
          attacks
            .slice(
              firstAtOrAfter(attackTimes, note.start - 0.024),
              firstAtOrAfter(attackTimes, note.start + 0.024)
            )
            .some(
              ({ midi, onset }) => midi > note.midi && (onset ?? 0) >= 0.85
            ) &&
          indexed.some((channel) => {
            const track = channel.get(note.midi);
            if (!track) return false;
            const next = firstAtOrAfter(track.times, note.start - 0.024);
            const held = track.notes[next - 1];
            return (
              held &&
              Math.abs(held.start - previous.start) <= 0.024 &&
              held.end >= note.start + 0.15 &&
              !measuredAt(track.times, note.start, 0.04)
            );
          }) &&
          indexed.every((channel) => {
            const track = channel.get(note.midi);
            if (!track) return false;
            const next = firstAtOrAfter(track.times, note.start - 0.024);
            const before = track.notes[next - 1];
            const after = track.notes[next];
            return (
              before &&
              Math.abs(before.start - previous.start) <= 0.024 &&
              (before.end >= note.start + 0.15 ||
                (after &&
                  Math.abs(after.start - note.start) <= 0.024 &&
                  weakSplit(before, after, 0.2, 0.4)))
            );
          })))
    ) {
      previous.end = Math.max(previous.end, note.end);
      continue;
    }
    previousByPitch.set(note.midi, note);
    events[kept++] = note;
  }
  events.length = kept;
}

function replaceStrumRuns(
  notes: DetectedPitch[],
  bass: DetectedPitch[],
  transients: unknown[],
  stereoNotes: StereoGuitarNote[],
  stereoBass: StereoGuitarNote[],
  stereoTransients: number[],
  sideNotes: StereoGuitarNote[],
  sideTransients: number[],
  segments: readonly ChordSegment[],
  accompaniment: SongAccompaniment,
  duration: number
) {
  const step = 15 / accompaniment.tempo;
  if (!(step >= 0.075 && step <= 0.375)) return;
  const rawTimes = sortedTransientTimes(transients, duration);
  const strumming = accompaniment.sections.filter(
    ({ kind }) => kind === "strum"
  );
  if (!stereoNotes.length && !sideNotes.length) {
    // Keep the measured notes in a mono import. Its harmony labels and
    // broadband pulse do not establish which strings a strike contained.
    const grouped = groupDetectedStrumNotes(
      notes.sort((a, b) => a.start - b.start),
      rawTimes,
      strumming
    );
    notes.splice(0, notes.length, ...grouped);
    return;
  }
  const picking = [
    ...accompaniment.sections.filter(({ kind }) => kind === "picking"),
    ...regularPickingPassages(notes)
  ];
  const anchors = bassVoicingAnchors(bass, notes);
  const guitarAttacks = stereoNotes
    .filter(({ onset }) => onset >= 0.6)
    .map(({ start }) => start);
  const supportedAttacks = (radiusInSteps: number) =>
    corroborateStrumAttacks(
      restoreRepeatedStrumAttacks(
        pulseAlignedAttacks(rawTimes, step, guitarAttacks, radiusInSteps),
        rawTimes,
        anchors,
        step
      ),
      notes,
      stereoTransients,
      stereoNotes,
      sideTransients,
      sideNotes,
      step
    ).filter(
      (time) => !picking.some((part) => time >= part.start && time < part.end)
    );
  const findRuns = (times: number[], local: boolean) => {
    const runs: {
      start: number;
      end: number;
      attacks: number[];
      local: boolean;
    }[] = [];
    let first = 0;
    let quick = 0;
    for (let i = 1; i <= times.length; i++) {
      const gap = times[i] - times[i - 1];
      const steps = Math.round(gap / step);
      if (
        steps >= 1 &&
        steps <= 4 &&
        Math.abs(gap - steps * step) <= step * 0.43
      ) {
        if (steps === 1) quick++;
        continue;
      }
      const start = times[first];
      const end = Math.min(duration, times[i - 1] + step);
      if (
        i - first >= (local ? 8 : 5) &&
        (quick >= (local ? 4 : 2) ||
          (!local &&
            strumming.some(
              (part) => start >= part.start && end <= part.end
            ))) &&
        strumming.some(
          (part) =>
            end + 64 * step >= part.start &&
            start < part.end + (local ? 128 * step : 0)
        ) &&
        !picking.some((part) => part.start < end && part.end > start)
      )
        runs.push({ start, end, attacks: times.slice(first, i), local });
      first = i;
      quick = 0;
    }
    return runs;
  };
  const runs = findRuns(supportedAttacks(32), false);
  if (stereoTransients.length >= 8 && sideTransients.length >= 8) {
    // Test shorter pulse windows on uncovered passages. Longer runs take
    // priority, and a locally recovered run must agree in both stereo views.
    for (const radius of [16, 8]) {
      let covered = 0;
      const uncovered = supportedAttacks(radius).filter((time) => {
        while (runs[covered]?.end <= time) covered++;
        return !runs[covered] || time < runs[covered].start;
      });
      const localRuns = findRuns(uncovered, true).filter(
        (local) =>
          !runs.some((run) => run.start < local.end && local.start < run.end) &&
          local.attacks.filter(
            (time) =>
              measuredAt(stereoTransients, time, step / 3) &&
              measuredAt(sideTransients, time, step * 0.43)
          ).length >= Math.ceil(local.attacks.length * 0.6)
      );
      runs.push(...localRuns);
      runs.sort((a, b) => a.start - b.start);
    }
  }
  const strokes: typeof notes = [];
  const strokeChords: { time: number; chord: string }[] = [];
  const narrowVoicingAt = narrowStrumVoicingDetector(
    notes,
    stereoNotes,
    sideNotes,
    step
  );
  const ranges: { start: number; end: number }[] = [];
  const strokeEvidence = [rawTimes, stereoTransients, sideTransients];
  const pitchEvidence = [notes, stereoNotes, sideNotes].map(
    indexedGuitarOnsets
  );
  const shapes = new Map<string, ReturnType<typeof selectedChordShape>>();
  const alternateShapes = new Map<string, ReturnType<typeof chordShapes>>();
  const { recurringTriads, establishedTriads } = recurringStrumVoicings(
    segments,
    notes,
    pitchEvidence.slice(1)
  );
  const anchoredVoicings = anchoredStrumVoicings(
    segments,
    anchors,
    notes,
    establishedTriads
  );
  const transitions = corroboratedStrumTransitions(
    segments,
    notes,
    stereoNotes,
    recurringTriads
  );
  const triadRuns = confirmedThirdRuns(segments, notes);
  let triadIndex = 0;
  let transitionIndex = 0;
  let anchorIndex = 0;
  let chordIndex = 0;
  for (const { end, attacks: confirmedAttacks, local } of runs) {
    const candidates = fillAudibleStrumGaps(
      confirmedAttacks,
      strokeEvidence,
      pitchEvidence,
      segments,
      step
    );
    const attacks = filterRepeatedStrumExtras(
      candidates,
      strumming,
      pitchEvidence,
      step
    );
    let rangeStart: number | undefined;
    let run: typeof notes = [];
    let runChords: typeof strokeChords = [];
    const candidateNotes: typeof notes = [];
    const candidateChords: typeof strokeChords = [];
    const candidateRanges: typeof ranges = [];
    let interrupted = false;
    const closeRange = (rangeEnd: number) => {
      if (rangeStart === undefined) return;
      candidateRanges.push({ start: rangeStart, end: rangeEnd });
      candidateNotes.push(...run);
      candidateChords.push(...runChords);
      rangeStart = undefined;
      run = [];
      runChords = [];
    };
    for (const [index, time] of attacks.entries()) {
      while (
        chordIndex + 1 < segments.length &&
        segments[chordIndex + 1].start <= time + 0.04
      )
        chordIndex++;
      while (
        anchorIndex < anchoredVoicings.length &&
        anchoredVoicings[anchorIndex].end <= time
      )
        anchorIndex++;
      while (
        transitionIndex < transitions.length &&
        transitions[transitionIndex].end <= time
      )
        transitionIndex++;
      while (triadIndex < triadRuns.length && triadRuns[triadIndex].end <= time)
        triadIndex++;
      const transition = transitions[transitionIndex];
      const triad = triadRuns[triadIndex];
      const segment = segments[chordIndex];
      const anchor = anchoredVoicings[anchorIndex];
      const anchored =
        anchor && anchor.start <= time + 0.04 ? anchor.chord : undefined;
      const chord =
        transition && transition.start <= time + 0.04
          ? transition.chord
          : (anchored ??
            (triad && triad.start <= time ? triad.chord : undefined) ??
            recurringTriads.get(chordIndex) ??
            segment?.chord);
      if (!chord || chord === "N") {
        interrupted = true;
        closeRange(time);
        continue;
      }
      const stop = attacks[index + 1] ?? end;
      if (local) {
        const supported = localGuitarVoicing(
          time,
          step,
          chord,
          pitchEvidence[1],
          pitchEvidence[2],
          bass
        );
        if (supported) {
          rangeStart ??= time;
          runChords.push({ time, chord });
          for (const midi of supported)
            run.push({ start: time, end: stop, midi });
          continue;
        }
      }
      if (!shapes.has(chord)) shapes.set(chord, selectedChordShape(chord));
      const shape = shapes.get(chord);
      if (!shape) {
        interrupted = true;
        closeRange(time);
        continue;
      }
      rangeStart ??= time;
      const narrow = narrowVoicingAt(time, chord, shape.frets, index === 0);
      let frets = narrow ?? shape.frets;
      if (stereoNotes.length && sideNotes.length) {
        const radius = step / 3;
        const heard = pitchEvidence.map(({ pitches, times }) =>
          pitches.slice(
            firstAtOrAfter(times, time - radius),
            firstAtOrAfter(times, time + radius)
          )
        );
        if (
          heard.every((channel) => !channel.length) &&
          (isSharedNoteRelease(
            pitchEvidence[1],
            pitchEvidence[2],
            time,
            step
          ) ||
            isBetweenGuitarNotes(
              pitchEvidence[1],
              pitchEvidence[2],
              rawTimes,
              stereoTransients,
              sideTransients,
              time,
              step
            ))
        ) {
          runChords.push({ time, chord });
          continue;
        }
        if (
          !heard[2].length &&
          heard[0].length === 1 &&
          heard[1].length === 1 &&
          heard[0][0].midi === heard[1][0].midi &&
          heard[1][0].end - heard[1][0].start <= 0.6 * step &&
          isSharedNoteRelease(
            pitchEvidence[1],
            pitchEvidence[2],
            time,
            step,
            true
          )
        ) {
          runChords.push({ time, chord });
          continue;
        }
        const center = pitchEvidence
          .slice(0, 2)
          .map(({ pitches, times }) =>
            pitches.slice(
              firstAtOrAfter(times, time - radius),
              firstAtOrAfter(times, time + step * 0.43)
            )
          );
        const centerOnset = center[0][0];
        const previousOctaves = run.slice(-2);
        const afterHeldOctaves =
          /sus[24]$/.test(chord) &&
          previousOctaves.length === 2 &&
          previousOctaves[0].start === previousOctaves[1].start &&
          previousOctaves.every((note) => note.end === time) &&
          previousOctaves[1].midi - previousOctaves[0].midi === 12 &&
          previousOctaves[0].midi < TAB_TUNING[1] &&
          time - previousOctaves[0].start <= 2.5 * step &&
          centerOnset &&
          centerOnset.midi % 12 !== previousOctaves[0].midi % 12;
        if (
          centerOnset &&
          centerOnset.midi >= TAB_TUNING[3] &&
          !heard[2].length &&
          center[1].length &&
          center.every((channel) =>
            channel.every(
              ({ midi, start }) =>
                midi >= TAB_TUNING[3] &&
                midi % 12 === centerOnset.midi % 12 &&
                Math.abs(start - centerOnset.start) <= step / 8
            )
          ) &&
          (afterHeldOctaves ||
            (!measuredAt(sideTransients, time, step / 5) &&
              !guitarPitchNear(pitchEvidence[2], time, step, 1.15, 1.15)))
        ) {
          // A single centered pitch with no side-channel pitch support can
          // be a vocal or drum resonance. It does not support a guitar sweep.
          runChords.push({ time, chord });
          continue;
        }
        if (/sus[24]$/.test(chord)) {
          const played = guitarOctavesAgainstSuspension(
            pitchEvidence,
            time,
            step,
            chord,
            bass,
            stereoBass
          );
          if (played) {
            runChords.push({ time, chord });
            for (const midi of played)
              run.push({ start: time, end: stop, midi });
            continue;
          }
        }
        const inVoicing = (pitch: number) =>
          frets.some(
            (fret, string) =>
              fret !== null && TAB_TUNING[string] + fret === pitch
          );
        const extendPreviousStroke = () => {
          for (
            let note = run.length - 1;
            note >= 0 && run[note].end === time;
            note--
          )
            run[note].end = stop;
        };
        const onlyHeldTreble = pitchEvidence
          .slice(1)
          .map(({ pitches, times }) =>
            pitches
              .slice(
                firstAtOrAfter(times, time - 4 * step),
                firstAtOrAfter(times, time + radius)
              )
              .filter(({ end }) => end > time + 0.02)
          );
        const [leftHeld, rightHeld] = onlyHeldTreble;
        if (
          centerOnset &&
          centerOnset.midi >= TAB_TUNING[5] &&
          !heard[2].length &&
          center[1].length &&
          center.every((channel) =>
            channel.every(({ midi }) => midi === centerOnset.midi)
          ) &&
          [leftHeld, rightHeld].every((channel) =>
            channel.some(
              ({ midi, start }) =>
                midi === centerOnset.midi - 12 ||
                (midi === centerOnset.midi - 24 && start < time - radius)
            )
          ) &&
          run.some(
            ({ start, end, midi }) =>
              end === time &&
              time - start <= 1.3 * step &&
              (midi === centerOnset.midi - 12 || midi === centerOnset.midi - 24)
          )
        ) {
          // An upper octave can become prominent as a string rings. Keep
          // the preceding stroke when the underlying note is already held.
          runChords.push({ time, chord });
          extendPreviousStroke();
          continue;
        }
        if (
          /sus[24]$/.test(chord) &&
          heard.every((channel) => !channel.length) &&
          hasOnlyHeldOctaves(leftHeld, rightHeld, chord)
        ) {
          runChords.push({ time, chord });
          extendPreviousStroke();
          continue;
        }
        if (
          heard.every((channel) => !channel.length) &&
          leftHeld.length === 1 &&
          rightHeld.length === 1 &&
          leftHeld[0].midi === rightHeld[0].midi &&
          Math.abs(leftHeld[0].start - rightHeld[0].start) <= step / 8 &&
          leftHeld[0].start >= time - step * 0.55 &&
          leftHeld[0].end - leftHeld[0].start <= step &&
          rightHeld[0].end - rightHeld[0].start <= step
        ) {
          const start = Math.min(leftHeld[0].start, rightHeld[0].start);
          const end = Math.min(leftHeld[0].end, rightHeld[0].end, stop);
          // Both guitar views resolve a single pluck slightly ahead of the
          // broadband transient that was chosen as the stroke time.
          if (start >= (attacks[index - 1] ?? 0))
            run.push({ start, end, midi: leftHeld[0].midi });
          runChords.push({ time, chord });
          continue;
        }
        const treble = onlyHeldTreble[0][0]?.midi;
        const heldOutsideVoicing = onlyHeldTreble[0].find(
          ({ midi, start, continuing }) =>
            midi >= TAB_TUNING[5] &&
            !inVoicing(midi) &&
            (start < time - radius || continuing) &&
            onlyHeldTreble[1].some(
              (note) =>
                note.midi === midi &&
                (note.start < time - radius || note.continuing)
            )
        );
        if (
          heldOutsideVoicing &&
          !heard
            .slice(1)
            .some((channel) =>
              channel.some(
                ({ midi, start }) =>
                  midi < TAB_TUNING[5] && start >= time - step / 6
              )
            ) &&
          heard
            .slice(0, 2)
            .every((channel) =>
              channel.every(
                ({ midi, continuing }) =>
                  continuing || midi === heldOutsideVoicing.midi
              )
            )
        ) {
          extendPreviousStroke();
          continue;
        }
        if (
          treble !== undefined &&
          treble >= TAB_TUNING[5] &&
          !inVoicing(treble) &&
          onlyHeldTreble.every(
            (channel) =>
              channel.length &&
              channel.every(
                ({ midi, start, continuing }) =>
                  midi === treble && (start < time - radius || continuing)
              )
          )
        ) {
          // Keep a clearly new low note under a ringing treble, without
          // promoting it or a drum transient into a full guitar sweep.
          const low = heard[0].filter(
            ({ midi, continuing }) => midi <= 52 && !continuing
          );
          if (low.length === 1)
            run.push({ start: time, end: stop, midi: low[0].midi });
          else extendPreviousStroke();
          continue;
        }
        if (
          local &&
          heard.flat().every(({ continuing }) => continuing) &&
          !measuredAt(sideTransients, time, radius) &&
          pitchEvidence.every(({ pitches, times }) => {
            const ringing = pitches
              .slice(
                firstAtOrAfter(times, time - 4 * step),
                firstAtOrAfter(times, time - radius)
              )
              .filter(({ end }) => end > time + 0.02);
            return (
              ringing.length && ringing.every(({ midi }) => inVoicing(midi))
            );
          })
        ) {
          extendPreviousStroke();
          continue;
        }
        const pitch = heard[0][0]?.midi;
        if (
          pitch !== undefined &&
          heard.every(
            (channel) =>
              channel.length && channel.every(({ midi }) => midi === pitch)
          ) &&
          (!inVoicing(pitch) ||
            !pitchEvidence
              .slice(1)
              .some(({ pitches, times }) =>
                pitches
                  .slice(
                    firstAtOrAfter(times, time - 1.5 * step),
                    firstAtOrAfter(times, time + radius)
                  )
                  .some(
                    ({ midi, end }) =>
                      midi < pitch && inVoicing(midi) && end > time + radius
                  )
              ))
        ) {
          // A pitch that stands alone does not establish a sweep. A lower,
          // ringing chord tone makes the singleton reading inconclusive.
          const onsets = heard.flat().filter(({ continuing }) => !continuing);
          if (onsets.length) {
            const end = Math.min(
              stop,
              Math.max(...onsets.map((note) => note.end))
            );
            if (end > time) run.push({ start: time, end, midi: pitch });
          } else extendPreviousStroke();
          continue;
        }
        // A re-segmented tail in one view and the same singleton in the
        // other cannot establish a new sweep when the newly detected mix
        // pitch disagrees with the voicing.
        const [mixedOnsets, pannedOnsets, sideOnsets] = heard;
        const singleton = pannedOnsets[0]?.midi;
        const stereoOnsets = [...pannedOnsets, ...sideOnsets];
        const newMixedOnsets = mixedOnsets.filter(
          ({ continuing }) => !continuing
        );
        if (
          singleton !== undefined &&
          sideOnsets.length &&
          inVoicing(singleton) &&
          stereoOnsets.every(({ midi }) => midi === singleton) &&
          stereoOnsets.some(({ continuing }) => continuing) &&
          newMixedOnsets.length &&
          newMixedOnsets.every(({ midi }) => !inVoicing(midi))
        ) {
          if (
            measuredAt(stereoTransients, time, radius) &&
            measuredAt(sideTransients, time, radius)
          ) {
            const end = Math.min(stop, ...stereoOnsets.map((note) => note.end));
            if (end > time) run.push({ start: time, end, midi: singleton });
          } else {
            extendPreviousStroke();
          }
          continue;
        }
        const freshSideOnsets = sideOnsets.filter(
          ({ continuing }) => !continuing
        );
        const earlySidePitch = freshSideOnsets[0]?.midi;
        if (
          !mixedOnsets.length &&
          !pannedOnsets.length &&
          earlySidePitch !== undefined &&
          freshSideOnsets.every(({ midi }) => midi === earlySidePitch) &&
          freshSideOnsets[0].start < time - step / 20 &&
          !measuredAt(sideTransients, time, radius)
        ) {
          // A pitch already started in the side signal, with no new side
          // impact or fresh pitch in the mix, cannot confirm a chord sweep.
          const end = Math.min(
            stop,
            ...freshSideOnsets.map((note) => note.end)
          );
          runChords.push({ time, chord });
          if (end > time) run.push({ start: time, end, midi: earlySidePitch });
          continue;
        }
        if (!narrow && /^[A-G]#?m?$/.test(chord)) {
          if (!alternateShapes.has(chord))
            alternateShapes.set(chord, chordShapes(chord));
          const fingeringEvidence = pitchEvidence
            .slice(1)
            .map(({ pitches, times }) =>
              pitches.slice(
                firstAtOrAfter(times, time - 0.45 * step),
                firstAtOrAfter(times, time + 0.45 * step)
              )
            );
          frets = matchingStereoFingering(
            frets,
            alternateShapes.get(chord) ?? [],
            fingeringEvidence[0],
            fingeringEvidence[1]
          );
        }
        if (!narrow) {
          const voicing = frets.flatMap((fret, string) =>
            fret === null ? [] : [TAB_TUNING[string] + fret]
          );
          const [mix, panned, side] = heard.map((channel) =>
            channel.filter(({ continuing }) => !continuing)
          );
          const pitch = panned[0]?.midi;
          // A new upper note can interrupt the strum. A low note may
          // reinforce the harmony even when it falls outside this voicing.
          if (
            voicing.length >= 3 &&
            pitch !== undefined &&
            pitch > Math.min(...voicing) &&
            !voicing.includes(pitch) &&
            side.length &&
            [...panned, ...side].every(({ midi }) => midi === pitch) &&
            !mix.some(({ midi }) => voicing.includes(midi)) &&
            (mix.some(({ midi }) => midi === pitch) ||
              !measuredAt(stereoTransients, time, step / 7) ||
              !measuredAt(sideTransients, time, step / 7))
          ) {
            const end = Math.min(
              stop,
              Math.max(...[...panned, ...side].map(({ end }) => end))
            );
            runChords.push({ time, chord });
            if (end > time) run.push({ start: time, end, midi: pitch });
            continue;
          }
        }
      }
      runChords.push({ time, chord });
      frets.forEach((fret, string) => {
        if (fret !== null)
          run.push({
            start: time,
            end: stop,
            midi: TAB_TUNING[string] + fret,
            string
          });
      });
    }
    closeRange(end);
    if (interrupted) {
      // A partly decoded run must not overwrite the original notes. Recover
      // only a missing pitch with matching fresh onsets in both stereo views.
      const radius = step / 3;
      for (const candidate of candidateNotes) {
        const { midi, start } = candidate;
        const [mix, panned, side] = pitchEvidence.map(({ pitches, times }) =>
          pitches
            .slice(
              firstAtOrAfter(times, start - radius),
              firstAtOrAfter(times, start + radius)
            )
            .find((note) => note.midi === midi && !note.continuing)
        );
        if (!mix && panned && side) {
          const end = Math.min(candidate.end, panned.end, side.end);
          if (end > start) strokes.push({ ...candidate, end });
        }
      }
    } else {
      ranges.push(...candidateRanges);
      strokes.push(...candidateNotes);
      strokeChords.push(...candidateChords);
    }
  }
  let range = 0;
  const kept = notes
    .sort((a, b) => a.start - b.start)
    .filter((note) => {
      while (range < ranges.length && note.start >= ranges[range].end) range++;
      if (range < ranges.length && note.start >= ranges[range].start)
        return false;
      const previous = ranges[range - 1];
      if (
        previous &&
        note.midi >= TAB_TUNING[2] &&
        note.start - previous.end <= step * 1.5 &&
        !picking.some(
          (part) => note.start >= part.start && note.start < part.end
        )
      ) {
        const [panned, side] = pitchEvidence
          .slice(1)
          .map(({ pitches, times }) =>
            pitches
              .slice(
                firstAtOrAfter(times, note.start - 3 * step),
                firstAtOrAfter(times, note.start + step / 3)
              )
              .filter(({ end }) => end > note.start + step / 3)
          );
        if (
          panned.length === 1 &&
          side.length === 1 &&
          panned[0].midi === side[0].midi &&
          panned[0].midi !== note.midi &&
          Math.abs(panned[0].start - side[0].start) <= step / 6 &&
          panned[0].start < note.start - step / 3
        )
          return false;
      }
      return true;
    });
  const edits =
    sideTransients.length >= 8
      ? unsupportedPhraseEdits(
          strokeChords,
          notes,
          bass,
          stereoNotes,
          sideNotes,
          strokeEvidence,
          step
        )
      : undefined;
  notes.length = 0;
  notes.push(
    ...groupDetectedStrumNotes(kept, rawTimes, strumming),
    ...strokes.flatMap((note) => {
      if (edits?.discarded.has(note.start)) return [];
      const end = edits?.sustainUntil.get(note.end);
      const start = edits?.earlierEntry.get(note.start);
      return start === undefined && end === undefined
        ? [note]
        : [{ ...note, start: start ?? note.start, end: end ?? note.end }];
    })
  );
}

function regularPickingPassages(notes: readonly DetectedPitch[]) {
  const { pitches } = indexedGuitarOnsets(notes);
  const attacks: { time: number; pitchClass: number | undefined }[] = [];
  for (const note of pitches) {
    if (note.continuing) continue;
    const last = attacks.at(-1);
    const pitchClass = note.midi % 12;
    if (last && note.start - last.time <= 0.045) {
      if (last.pitchClass !== pitchClass) last.pitchClass = undefined;
    } else attacks.push({ time: note.start, pitchClass });
  }
  const passages: { start: number; end: number }[] = [];
  let first = 0;
  let gap = 0;
  const classes = new Set<number>();
  const closePassage = (end: number) => {
    if (end - first < 5 || classes.size < 3) return;
    passages.push({
      start: attacks[first].time - 0.045,
      end: attacks[end - 1].time + 0.045
    });
  };
  for (const [index, attack] of attacks.entries()) {
    const interval = attack.time - (attacks[index - 1]?.time ?? -Infinity);
    if (
      attack.pitchClass === undefined ||
      interval < 0.12 ||
      interval > 0.55 ||
      (gap && Math.abs(interval - gap) > 0.25 * gap)
    ) {
      closePassage(index);
      first = attack.pitchClass === undefined ? index + 1 : index;
      gap = 0;
      classes.clear();
    } else if (index > first) {
      gap = interval;
    }
    if (attack.pitchClass !== undefined) classes.add(attack.pitchClass);
  }
  closePassage(attacks.length);
  return passages;
}

function groupDetectedStrumNotes(
  notes: readonly DetectedPitch[],
  transients: readonly number[],
  sections: SongAccompaniment["sections"]
) {
  const maxSpread = 0.028;
  const impactTolerance = 0.022;
  const result: DetectedPitch[] = [];
  let index = 0;
  let sectionIndex = 0;
  while (index < notes.length) {
    const first = notes[index];
    while (sections[sectionIndex]?.end <= first.start) sectionIndex++;
    const section = sections[sectionIndex];
    if (!section || first.start < section.start) {
      result.push(first);
      index++;
      continue;
    }
    let next = index + 1;
    const pitches = new Set([first.midi]);
    while (
      next < notes.length &&
      notes[next].start <= first.start + maxSpread &&
      notes[next].start < section.end &&
      !pitches.has(notes[next].midi)
    ) {
      pitches.add(notes[next].midi);
      next++;
    }
    const last = notes[next - 1];
    const impact = firstAtOrAfter(transients, first.start - impactTolerance);
    if (
      pitches.size <= TAB_TUNING.length &&
      last.start > first.start &&
      transients[impact] <= last.start + impactTolerance &&
      !(transients[impact + 1] <= last.start + impactTolerance)
    ) {
      for (; index < next; index++)
        result.push({ ...notes[index], start: first.start });
    } else {
      result.push(first);
      index++;
    }
  }
  return result;
}

function isSharedNoteRelease(
  panned: ReturnType<typeof indexedGuitarOnsets>,
  side: ReturnType<typeof indexedGuitarOnsets>,
  time: number,
  step: number,
  allowUncorroboratedPitch = false
) {
  const recent = ({ pitches, times }: typeof panned) =>
    pitches.slice(
      firstAtOrAfter(times, time - 4 * step),
      firstAtOrAfter(
        times,
        time + (allowUncorroboratedPitch ? -step / 4 : step / 2)
      )
    );
  const left = recent(panned);
  const right = recent(side);
  if ([...left, ...right].some(({ end }) => end > time - step / 4))
    return false;
  // A repeat in the mix after both guitar views agree that the last note
  // ended supplies no evidence for synthesizing a new chord.
  return left.some(
    (note) =>
      note.end >= time - (allowUncorroboratedPitch ? 2.5 : 0.65) * step &&
      note.end - note.start <= 1.4 * step &&
      right.some(
        (other) =>
          note.midi === other.midi &&
          Math.abs(note.start - other.start) <= step / 8 &&
          Math.abs(note.end - other.end) <= step / 8
      )
  );
}

function isBetweenGuitarNotes(
  panned: ReturnType<typeof indexedGuitarOnsets>,
  side: ReturnType<typeof indexedGuitarOnsets>,
  mixedTransients: readonly number[],
  pannedTransients: readonly number[],
  sideTransients: readonly number[],
  time: number,
  step: number
) {
  if (
    !measuredAt(mixedTransients, time, step / 12) ||
    !measuredAt(pannedTransients, time, step / 12) ||
    measuredAt(sideTransients, time, step / 5)
  )
    return false;
  // A coincident mix/pan transient can be a drum while the decorrelated
  // guitar channel stays quiet. Require nearby guitar evidence so dropout
  // across a whole passage does not suppress a potentially valid pattern.
  return (
    guitarPitchNear(panned, time, step, 1.3, 1.3) &&
    !guitarPitchNear(panned, time, step, 0.2, 0.65) &&
    !guitarPitchNear(side, time, step, 0.85, 0.85)
  );
}

function guitarPitchNear(
  { pitches, times }: ReturnType<typeof indexedGuitarOnsets>,
  time: number,
  step: number,
  before: number,
  after: number
) {
  return pitches
    .slice(
      firstAtOrAfter(times, time - 6 * step),
      firstAtOrAfter(times, time + after * step)
    )
    .some(({ end }) => end > time - before * step);
}

function guitarOctavesAgainstSuspension(
  channels: readonly ReturnType<typeof indexedGuitarOnsets>[],
  time: number,
  step: number,
  chord: string,
  bass: readonly DetectedPitch[],
  stereoBass: readonly StereoGuitarNote[]
) {
  const root = pitchClasses.indexOf(/^[A-G]#?/.exec(chord)?.[0] ?? "");
  const nearby = channels.map(({ pitches, times }) =>
    pitches.slice(
      firstAtOrAfter(times, time - step * 0.4),
      firstAtOrAfter(times, time + step * 0.48)
    )
  );
  const low = nearby[0].filter(({ midi }) => midi < TAB_TUNING[1]);
  if (!low.length && !nearby[0].length && !nearby[1].length) {
    const heard = nearby[2];
    const pitch = heard[0]?.midi;
    if (pitch === undefined) return;
    const bassAnchor = pitch - 12;
    // Bass below the guitar range can confirm the root but is not itself
    // part of the guitar tablature.
    if (
      bassAnchor < TAB_TUNING[0] &&
      pitch % 12 !== root &&
      heard.every(({ midi }) => midi === pitch) &&
      bass.some(
        ({ midi, start }) =>
          midi === bassAnchor && Math.abs(start - time) <= step * 0.4
      ) &&
      stereoBass.some(
        ({ midi, start, onset }) =>
          midi === bassAnchor &&
          onset >= 0.52 &&
          Math.abs(start - time) <= step * 0.4
      )
    )
      return [pitch];
  }
  if (low.length !== 1 || low[0].midi % 12 === root) return;
  const bassNote = low[0].midi;
  if (
    !nearby[1].some(({ midi }) => midi === bassNote) ||
    !nearby
      .slice(1)
      .some((notes) => notes.some(({ midi }) => midi === bassNote + 12)) ||
    nearby.flat().some(({ midi }) => midi % 12 !== bassNote % 12)
  )
    return;
  return [bassNote, bassNote + 12];
}

function hasOnlyHeldOctaves(
  panned: readonly DetectedPitch[],
  side: readonly DetectedPitch[],
  chord: string
) {
  const root = pitchClasses.indexOf(/^[A-G]#?/.exec(chord)?.[0] ?? "");
  const low = panned.find(({ midi }) => midi < TAB_TUNING[1])?.midi;
  return (
    low !== undefined &&
    low % 12 !== root &&
    side.some(({ midi }) => midi === low + 12) &&
    [...panned, ...side].every(({ midi }) => midi % 12 === low % 12)
  );
}

function matchingStereoFingering(
  current: (number | null)[],
  shapes: readonly (readonly (number | null)[])[],
  panned: readonly DetectedPitch[],
  side: readonly DetectedPitch[]
) {
  const left = new Set(panned.map(({ midi }) => midi));
  const right = new Set(side.map(({ midi }) => midi));
  const both = new Set([...left].filter((pitch) => right.has(pitch)));
  if (both.size < 3) return current;
  const anchorCount = current.filter(
    (fret, string) => fret !== null && both.has(TAB_TUNING[string] + fret)
  ).length;
  if (anchorCount < 2) return current;
  const options = shapes.filter((shape) => {
    const changed = shape.flatMap((fret, string) =>
      fret !== current[string] ? [string] : []
    );
    if (changed.length !== 1) return false;
    const string = changed[0];
    const from = current[string];
    const to = shape[string];
    if (from === null || to === null || Math.abs(to - from) > 4) return false;
    const oldPitch = TAB_TUNING[string] + from;
    const newPitch = TAB_TUNING[string] + to;
    if (
      current.some(
        (fret, index) => fret !== null && TAB_TUNING[index] + fret === newPitch
      )
    )
      return false;
    return !left.has(oldPitch) && !right.has(oldPitch) && both.has(newPitch);
  });
  return options.length === 1 ? [...options[0]] : current;
}

function localGuitarVoicing(
  time: number,
  step: number,
  chord: string,
  panned: ReturnType<typeof indexedGuitarOnsets>,
  side: ReturnType<typeof indexedGuitarOnsets>,
  bass: readonly DetectedPitch[]
) {
  const current = pitchClasses.indexOf(/^[A-G]#?/.exec(chord)?.[0] ?? "");
  if (current < 0) return;
  const ringing = ({ pitches, times }: typeof panned) =>
    pitches
      .slice(
        firstAtOrAfter(times, time - 2 * step),
        firstAtOrAfter(times, time + step / 4)
      )
      .filter(({ midi, end }) => midi <= 62 && end >= time + 0.012);
  const left = ringing(panned);
  const right = ringing(side);
  if (
    [...left, ...right].some(({ midi }) => midi <= 55 && midi % 12 === current)
  )
    return;
  const roots = new Set<number>();
  for (const note of left) {
    if (note.midi > 55) continue;
    const root = note.midi % 12;
    const fifth = (root + 7) % 12;
    const support = right.filter(
      ({ start }) => Math.abs(start - note.start) <= step
    );
    if (
      support.some(({ midi }) => midi % 12 === fifth) ||
      (support.some(({ midi }) => midi % 12 === root) &&
        left.some(({ midi }) => midi % 12 === fifth) &&
        bass.some(
          ({ midi, start, end }) =>
            midi % 12 === root && start <= time && end >= time
        ))
    )
      roots.add(root);
  }
  if (roots.size !== 1) return;
  const root = [...roots][0];
  // Keep the octave heard in the guitar evidence. A default chord shape can
  // place the same root and fifth on unrelated higher strings.
  return [
    ...new Set(
      [...left, ...right]
        .filter(
          ({ midi }) => midi % 12 === root || midi % 12 === (root + 7) % 12
        )
        .map(({ midi }) => midi)
    )
  ];
}

function fillAudibleStrumGaps(
  attacks: readonly number[],
  transientChannels: readonly number[][],
  pitchChannels: readonly ReturnType<typeof indexedGuitarOnsets>[],
  segments: readonly ChordSegment[],
  step: number
) {
  if (transientChannels.some((channel) => channel.length < 8)) return attacks;
  const result: number[] = [];
  let chordIndex = 0;
  for (const [i, time] of attacks.entries()) {
    result.push(time);
    const next = attacks[i + 1];
    if (next === undefined || Math.abs(next - time - 2 * step) > step / 4)
      continue;
    const middle = (time + next) / 2;
    while (
      chordIndex + 1 < segments.length &&
      segments[chordIndex + 1].start <= time
    )
      chordIndex++;
    const chord = segments[chordIndex];
    if (
      !chord ||
      chord.chord === "N" ||
      next > chord.end ||
      transientChannels.some(
        (channel) => !measuredAt(channel, middle, step / 3)
      )
    )
      continue;
    const heard = pitchChannels.map(({ pitches, times }) =>
      pitches.slice(
        firstAtOrAfter(times, middle - 0.37 * step),
        firstAtOrAfter(times, middle + 0.37 * step)
      )
    );
    if (
      heard[1].length &&
      heard[2].length &&
      new Set(heard.flat().map(({ midi }) => midi % 12)).size >= 2
    )
      result.push(middle);
  }
  return result;
}

function filterRepeatedStrumExtras(
  attacks: readonly number[],
  sections: SongAccompaniment["sections"],
  channels: readonly ReturnType<typeof indexedGuitarOnsets>[],
  step: number
) {
  if (channels.slice(1).some(({ times }) => times.length < 8)) return attacks;
  const radius = step / 3;
  const heardPitches = (
    { pitches, times }: ReturnType<typeof indexedGuitarOnsets>,
    time: number,
    allowRearticulation: boolean
  ) =>
    pitches
      .slice(
        firstAtOrAfter(times, time - radius),
        firstAtOrAfter(times, time + radius)
      )
      .filter(({ continuing }) => allowRearticulation || !continuing)
      .map(({ midi }) => midi);
  return attacks.filter((time) => {
    const section = sections.find(
      ({ start, end }) => time >= start && time < end
    );
    const meter = rhythms.find(({ id }) => id === section?.preset)?.meter;
    if (!section || !meter) return true;
    const [mix, panned, side] = channels.map((channel, index) =>
      heardPitches(channel, time, index > 0)
    );
    if (
      mix.length ||
      new Set(panned).size >= 2 ||
      new Set(side).size >= 2 ||
      side.some((midi) => panned.includes(midi))
    )
      return true;
    const bar = meter * 4 * step;
    const neighbors = attacks
      .slice(
        firstAtOrAfter(attacks, time - 5 * step),
        firstAtOrAfter(attacks, time + 5 * step)
      )
      .filter((attack) => attack !== time);
    const first = neighbors[0];
    const last = neighbors[neighbors.length - 1];
    if (neighbors.length < 4 || first >= time || last <= time) return true;
    // Compare the surrounding figure before treating the corresponding slot
    // as a rest. A matching pulse alone does not establish a guitar attack.
    const repeats = [-2, -1, 1, 2].filter((bars) => {
      const offset = bars * bar;
      const matches = neighbors.filter((attack) =>
        measuredAt(attacks, attack + offset, radius)
      ).length;
      return (
        first + offset >= section.start &&
        last + offset < section.end &&
        matches * 3 >= neighbors.length * 2
      );
    });
    // One spurious onset in another bar should not turn a recurring rest
    // into a stroke. Require at least two agreeing omissions.
    const occupied = repeats.filter((bars) =>
      measuredAt(attacks, time + bars * bar, radius)
    ).length;
    return repeats.length - occupied < 2 || occupied * 2 >= repeats.length;
  });
}

function unsupportedPhraseEdits(
  strokes: readonly { time: number; chord: string }[],
  main: readonly DetectedPitch[],
  bass: readonly DetectedPitch[],
  stereo: readonly StereoGuitarNote[],
  side: readonly StereoGuitarNote[],
  transients: readonly number[][],
  step: number
) {
  const channels = [main, stereo, side].map(indexedGuitarOnsets);
  const evidence = channels.flatMap(({ times }) => times).sort((a, b) => a - b);
  const times = strokes.map(({ time }) => time);
  const discarded = new Set<number>();
  const sustainUntil = new Map<number, number>();
  const earlierEntry = new Map<number, number>();
  for (let i = 2; i < strokes.length; i++) {
    const { time, chord } = strokes[i];
    const previous = strokes[i - 1];
    if (
      previous.chord !== chord ||
      strokes[i - 2].chord === chord ||
      time - previous.time > 1.35 * step
    )
      continue;
    const [mixed, panned, sideWindow] = channels.map(({ pitches, times }) =>
      pitches.slice(
        firstAtOrAfter(times, time - step / 4),
        firstAtOrAfter(times, time + step / 4)
      )
    );
    // A split in the recorded chord immediately after its first attack is
    // not enough evidence for a second stroke. Keep any genuinely new note.
    if (
      !sideWindow.length &&
      mixed.length &&
      panned.length &&
      [...mixed, ...panned].every(({ continuing }) => continuing)
    ) {
      discarded.add(time);
      const next = strokes[i + 1];
      if (next?.chord === chord && next.time - previous.time <= 4.25 * step)
        sustainUntil.set(time, next.time);
    }
  }
  let nextChange = Infinity;
  let following: string | undefined;
  let supportedEntry = Infinity;
  for (let i = strokes.length - 1; i >= 0; i--) {
    const { time, chord } = strokes[i];
    if (following && following !== chord) nextChange = strokes[i + 1].time;
    following = chord;
    const root = pitchClasses.indexOf(/^[A-G]#?/.exec(chord)?.[0] ?? "");
    const agreementOnRoot = channels
      .slice(0, 2)
      .every(({ pitches, times }) =>
        pitches
          .slice(
            firstAtOrAfter(times, time - step / 4),
            firstAtOrAfter(times, time + step / 2)
          )
          .some(({ midi }) => midi <= 52 && midi % 12 === root)
      );
    const pitchedEntry =
      measuredAt(evidence, time, step / 4) || agreementOnRoot;
    // A change in the estimated harmony can appear shortly before the first
    // pitched guitar attack. Do not turn that anticipation into a stroke.
    if (
      !pitchedEntry &&
      strokes[i - 1]?.chord !== chord &&
      supportedEntry - time <= 2.15 * step
    ) {
      // String pitches can resolve after the first impact of a sweep. Move
      // the following voicing to that impact when stereo confirms the earlier
      // transient and neither stereo view hears a new impact at the later one.
      if (
        strokes[i + 1]?.time === supportedEntry &&
        strokes[i + 1].chord === chord &&
        supportedEntry - time <= 1.35 * step &&
        transients.every((channel) => measuredAt(channel, time, step / 4)) &&
        transients
          .slice(1)
          .every((channel) => !measuredAt(channel, supportedEntry, step / 4)) &&
        measuredAt(evidence, time, step / 2)
      )
        earlierEntry.set(supportedEntry, time);
      discarded.add(time);
      continue;
    }
    if (pitchedEntry) supportedEntry = time;
    if (
      nextChange - time > 2.15 * step ||
      measuredAt(evidence, time, step / 3) ||
      strokes[i - 1]?.chord !== chord
    )
      continue;
    if (
      bass.some(
        (note) =>
          note.midi % 12 === root && note.start <= time && note.end >= time
      )
    )
      continue;
    const repeats = [8, 16, 32].some((offset) => {
      const expected = time - offset * step;
      const candidate = firstAtOrAfter(times, expected - step / 4);
      return (
        times[candidate] <= expected + step / 4 &&
        strokes[candidate].chord === chord &&
        measuredAt(evidence, times[candidate], step / 3)
      );
    });
    if (!repeats) discarded.add(time);
  }
  return { discarded, sustainUntil, earlierEntry };
}

function indexedGuitarOnsets(notes: readonly DetectedPitch[]) {
  const guitarRange = ({ midi }: DetectedPitch) =>
    midi >= TAB_TUNING[0] && midi <= TAB_TUNING[5] + 12;
  const priorEnd = new Map<number, number>();
  const pitches = notes
    .filter(guitarRange)
    .sort((a, b) => a.start - b.start)
    .map((note) => {
      const previous = priorEnd.get(note.midi) ?? -Infinity;
      priorEnd.set(note.midi, Math.max(previous, note.end));
      return { ...note, continuing: previous >= note.start - 0.015 };
    });
  return { pitches, times: pitches.map(({ start }) => start) };
}

function narrowStrumVoicingDetector(
  notes: readonly DetectedPitch[],
  stereoNotes: readonly StereoGuitarNote[],
  sideNotes: readonly StereoGuitarNote[],
  step: number
) {
  const channels = [
    notes,
    stereoNotes.filter(({ onset }) => onset >= 0.48)
  ].map((source) => {
    const pitched = source
      .filter(({ midi }) => midi >= TAB_TUNING[0])
      .sort((a, b) => a.start - b.start);
    return {
      pitched,
      starts: pitched.map(({ start }) => start),
      bass: pitched.filter(({ midi }) => midi < TAB_TUNING[2]),
      bassCursor: 0,
      bassEnd: -Infinity
    };
  });
  const readPair = (time: number, shape: readonly (number | null)[]) => {
    if (!stereoNotes.length) return;
    const pair: number[] = [];
    for (const channel of channels) {
      while (
        channel.bassCursor < channel.bass.length &&
        channel.bass[channel.bassCursor].start <= time - 0.08
      )
        channel.bassEnd = Math.max(
          channel.bassEnd,
          channel.bass[channel.bassCursor++].end
        );
      if (channel.bassEnd < time + 0.022) return;
      const start = firstAtOrAfter(channel.starts, time - 0.028);
      const end = firstAtOrAfter(channel.starts, time + 0.028);
      const onsets = new Set(
        channel.pitched.slice(start, end).map(({ midi }) => midi)
      );
      if (onsets.size !== 1) return;
      const pitch = channel.pitched[start].midi;
      let string = shape.length - 1;
      while (
        string >= 2 &&
        (shape[string] === null ||
          TAB_TUNING[string] + (shape[string] ?? 0) !== pitch)
      )
        string--;
      if (string < 2) return;
      pair.push(string);
    }
    // The low strings are already ringing in both views; only two new upper
    // pitches are supported, so preserve that articulation in the score.
    return pair[0] !== pair[1] ? pair : undefined;
  };
  const treble = sideNotes.filter(
    ({ midi, start, end }) =>
      midi >= TAB_TUNING[5] && midi <= TAB_TUNING[5] + 7 && end - start >= 0.07
  );
  let held:
    | {
        chord: string;
        time: number;
        phase: number;
        alternating: boolean;
        pair: number[];
      }
    | undefined;
  let cursor = 0;
  return (
    time: number,
    chord: string,
    shape: readonly (number | null)[],
    beginsRun: boolean
  ) => {
    if (beginsRun) held = undefined;
    const pair = readPair(time, shape);
    if (pair) {
      held = { chord, time, phase: time, alternating: false, pair };
      return shape.map((fret, string) => (pair.includes(string) ? fret : null));
    }
    if (
      held?.chord !== chord ||
      time - held.time > 5 * step ||
      held.pair.includes(5)
    ) {
      held = undefined;
      return;
    }
    while (cursor < treble.length && treble[cursor].end < time - 0.04) cursor++;
    const note = treble[cursor];
    if (
      !note ||
      note.start > time + 0.055 ||
      !shape.some(
        (fret, string) =>
          fret !== null && (TAB_TUNING[string] + fret) % 12 === note.midi % 12
      )
    )
      return;
    // A narrow opening gesture can continue on the same held strings. The
    // side channel supplies the added highest pitch, including its octave.
    const { pair: heldStrings, phase } = held;
    const subdivision = Math.round((time - phase) / step);
    const onPulse = Math.abs(time - phase - subdivision * step) <= step / 4;
    held.alternating ||=
      onPulse && Math.abs(time - held.time - step) <= step / 4;
    held.time = time;
    const frets = shape.map((fret, string) =>
      string === 5
        ? note.midi - TAB_TUNING[5]
        : heldStrings.includes(string)
          ? fret
          : null
    );
    if (held.alternating && onPulse && subdivision % 2 === 0) {
      // On a downstroke through an alternating narrow figure, the
      // lowest pitch can begin one string lower within the same hand span.
      const lowest = Math.min(...heldStrings);
      const lowerFret =
        TAB_TUNING[lowest] + (frets[lowest] ?? 0) - TAB_TUNING[lowest - 1];
      const fretted = [
        ...frets
          .slice(lowest + 1)
          .filter((fret): fret is number => fret !== null && fret > 0),
        lowerFret
      ];
      if (
        frets[lowest - 1] === null &&
        lowerFret <= 24 &&
        Math.max(...fretted) - Math.min(...fretted) <= 4
      ) {
        frets[lowest - 1] = lowerFret;
        frets[lowest] = null;
      }
    }
    return frets;
  };
}

function sortedTransientTimes(value: unknown, duration: number) {
  if (!Array.isArray(value) || value.length > 15000) return [];
  return value
    .filter(
      (time): time is number =>
        typeof time === "number" && time >= 0 && time < duration
    )
    .sort((a, b) => a - b)
    .filter(
      (time, index, all) => index === 0 || time - all[index - 1] >= 0.015
    );
}

function firstAtOrAfter(times: readonly number[], target: number) {
  let left = 0;
  let right = times.length;
  while (left < right) {
    const middle = Math.floor((left + right) / 2);
    if (times[middle] < target) left = middle + 1;
    else right = middle;
  }
  return left;
}

function measuredAt(
  times: readonly number[],
  target: number,
  tolerance: number
) {
  return times[firstAtOrAfter(times, target - tolerance)] <= target + tolerance;
}

function corroborateStrumAttacks(
  attacks: readonly number[],
  notes: readonly DetectedPitch[],
  stereoTransients: readonly number[],
  stereoNotes: readonly StereoGuitarNote[],
  sideTransients: readonly number[],
  sideNotes: readonly StereoGuitarNote[],
  step: number
) {
  if (stereoTransients.length < 8) return attacks;
  const guitarRange = ({ midi }: DetectedPitch) =>
    midi >= TAB_TUNING[0] && midi <= TAB_TUNING[5] + 12;
  const channels = [
    notes,
    stereoNotes.filter(({ onset }) => onset >= 0.48)
  ].map(indexedGuitarOnsets);
  const guitarNotes = channels
    .flatMap(({ times }) => times)
    .sort((a, b) => a - b);
  const bassOnsets = notes
    .filter(({ midi }) => midi < TAB_TUNING[0])
    .sort((a, b) => a.start - b.start);
  const bassTimes = bassOnsets.map(({ start }) => start);
  const sidePitchTimes = sideNotes
    .filter(guitarRange)
    .map(({ start }) => start);
  const sideIsInformative =
    sideTransients.length >= 8 &&
    stereoTransients.filter((time) =>
      measuredAt(sideTransients, time, step * 0.43)
    ).length >=
      0.7 * stereoTransients.length;
  const bassOnly = (time: number) => {
    const [mixed, stereo] = channels.map(({ pitches, times }) =>
      pitches.slice(
        firstAtOrAfter(times, time - 0.42 * step),
        firstAtOrAfter(times, time + 0.42 * step)
      )
    );
    // A delayed octave above the same low fundamental is evidence of the
    // bass harmonic developing, rather than a new multi-string guitar sweep.
    const fundamental = mixed.find(({ midi }) => midi <= 43);
    if (!fundamental || !stereo.some(({ midi }) => midi === fundamental.midi))
      return false;
    const octave = fundamental.midi + 12;
    return (
      mixed.some(
        (note) => note.midi === octave && note.start - fundamental.start >= 0.04
      ) &&
      [...mixed, ...stereo].every(
        ({ midi }) => midi === fundamental.midi || midi === octave
      )
    );
  };
  return attacks.filter((time) => {
    if (bassOnly(time)) return false;
    const leadBass = bassOnsets[firstAtOrAfter(bassTimes, time - step / 4)];
    if (leadBass && leadBass.start <= time + step / 4) {
      const radius = step / 4;
      const [mixed, stereo] = channels.map(({ pitches, times }) =>
        pitches.slice(
          firstAtOrAfter(times, time - radius),
          firstAtOrAfter(times, time + radius)
        )
      );
      // A bass note and its octave can start together. Without a pitched
      // onset in either stereo view, this is not a new guitar sweep.
      if (
        mixed.length &&
        mixed.every(
          ({ midi, start }) =>
            midi === leadBass.midi + 12 &&
            Math.abs(start - leadBass.start) <= 0.012
        ) &&
        !stereo.length &&
        !measuredAt(sidePitchTimes, time, radius)
      )
        return false;
    }
    if (
      sideIsInformative &&
      !measuredAt(sideTransients, time, step * 0.43) &&
      !measuredAt(sidePitchTimes, time, step / 4)
    ) {
      const [mixed, panned] = channels.map(({ pitches, times }) =>
        pitches.slice(
          firstAtOrAfter(times, time - step / 4),
          firstAtOrAfter(times, time + step / 4)
        )
      );
      // An onset in the mix can be percussion or a split in a ringing note.
      // Use the side view as a veto only when it agrees on most attacks.
      if (
        !measuredAt(stereoTransients, time, step / 2) ||
        !panned.length ||
        [...mixed, ...panned].every(({ continuing }) => continuing)
      )
        return false;
    }
    const pitched =
      firstAtOrAfter(guitarNotes, time + step / 3) -
      firstAtOrAfter(guitarNotes, time - step / 3);
    if (pitched >= 2) return true;
    // A transient shared by the mix and the stereo channel may still be a
    // drum hit. Require either an onset on a guitar pitch or a recurring
    // stroke at this subdivision before assigning it a guitar fingering.
    const repeats = [-32, -16, -8, 8, 16, 32].filter((offset) =>
      measuredAt(attacks, time + offset * step, step / 4)
    );
    if (measuredAt(stereoTransients, time, step / 2))
      return pitched > 0 || repeats.length > 0;
    return repeats.length >= 2;
  });
}

function restoreRepeatedStrumAttacks(
  attacks: readonly number[],
  rawTimes: readonly number[],
  bass: readonly DetectedPitch[],
  step: number
) {
  const restored: number[] = [];
  let bassIndex = 0;
  for (let i = 1; i < attacks.length; i++) {
    const left = attacks[i - 1];
    const right = attacks[i];
    if (Math.abs(right - left - 2 * step) > 0.3 * step) continue;
    const time = (left + right) / 2;
    while (bassIndex < bass.length && bass[bassIndex].start < time) bassIndex++;
    const nearby = (steps: number) =>
      measuredAt(attacks, time + step * steps, 0.25 * step);
    if (!nearby(-8) || !nearby(-16)) continue;
    // Fill a single hole only where the same attack repeats. If there is no
    // acoustic attack near the grid, require repetition on both sides and
    // independent evidence of a new bass note before the next beat.
    if (
      measuredAt(rawTimes, time, 0.38 * step) ||
      (nearby(8) && nearby(16) && bass[bassIndex]?.start <= time + 2 * step)
    )
      restored.push(time);
  }
  return [...attacks, ...restored].sort((a, b) => a - b);
}

function bassVoicingAnchors(bass: DetectedPitch[], notes: DetectedPitch[]) {
  const guitar = notes
    .filter((note) => note.midi >= TAB_TUNING[0])
    .sort((a, b) => a.start - b.start);
  const latestEnd = Array<number>(12).fill(-Infinity);
  let next = 0;
  const stable: DetectedPitch[] = [];
  for (const note of bass.sort((a, b) => a.start - b.start)) {
    const previous = stable.at(-1);
    if (previous?.midi === note.midi && note.start <= previous.end + 0.035)
      previous.end = Math.max(previous.end, note.end);
    else stable.push({ ...note });
  }
  return stable.filter((anchor) => {
    if (anchor.end - anchor.start < 0.22) return false;
    const root = anchor.midi % 12;
    // Bass alone is ambiguous. Require support on the guitar near the attack.
    while (next < guitar.length && guitar[next].start <= anchor.start + 0.08) {
      const note = guitar[next++];
      const pitch = note.midi % 12;
      latestEnd[pitch] = Math.max(latestEnd[pitch], note.end);
    }
    return (
      Math.max(latestEnd[root], latestEnd[(root + 7) % 12]) >=
      anchor.start - 0.08
    );
  });
}

function anchoredStrumVoicings(
  segments: readonly ChordSegment[],
  anchors: readonly DetectedPitch[],
  notes: readonly DetectedPitch[],
  establishedTriads: ReadonlyMap<string, string>
) {
  const ordered = notes
    .filter(({ midi }) => midi >= TAB_TUNING[0])
    .sort((a, b) => a.start - b.start);
  const releasedAt = Array<number>(12).fill(-Infinity);
  const result: { start: number; end: number; chord: string }[] = [];
  let index = 0;
  let noteIndex = 0;
  for (const anchor of anchors) {
    while (
      index + 1 < segments.length &&
      segments[index + 1].start <= anchor.start
    )
      index++;
    while (
      noteIndex < ordered.length &&
      ordered[noteIndex].start < anchor.start
    ) {
      const note = ordered[noteIndex++];
      const pitch = note.midi % 12;
      releasedAt[pitch] = Math.max(releasedAt[pitch], note.end);
    }
    const segment = segments[index];
    if (
      !segment ||
      !/^[A-G]#?sus[24]$/.test(segment.chord) ||
      segment.confidence >= 0.55 ||
      anchor.start >= segment.end
    )
      continue;
    const root = pitchClasses.indexOf(segment.chord.replace(/sus[24]$/, ""));
    const bass = anchor.midi % 12;
    if (root < 0 || bass === root || bass === (root + 7) % 12) continue;
    const name = pitchClasses[bass];
    const known = establishedTriads.get(name);
    const chord = known ?? name + "5";
    const previous = result.at(-1);
    if (previous?.chord === chord && previous.end >= anchor.start - 0.06) {
      previous.end = Math.max(previous.end, anchor.end);
      continue;
    }
    // A renewed upper-string voicing can precede its bass note. Use a nearby
    // release of the old fifth only when the new fingering was heard elsewhere.
    const release = releasedAt[(root + 7) % 12];
    const start =
      known && release >= anchor.start - 0.32 && release < anchor.start
        ? Math.max(segment.start, release)
        : Math.max(segment.start, anchor.start - 0.05);
    result.push({
      chord,
      start: Math.max(start, previous?.end ?? 0),
      end: anchor.end
    });
  }
  let nextSegment = 0;
  for (const [index, voicing] of result.entries()) {
    while (
      nextSegment < segments.length &&
      segments[nextSegment].start <= voicing.end
    )
      nextSegment++;
    const crossing = segments[nextSegment - 1];
    if (
      crossing &&
      crossing.start > voicing.start &&
      crossing.confidence < 0.53 &&
      establishedTriads.get(voicing.chord.replace(/m$/, "")) === voicing.chord
    )
      voicing.end = Math.min(
        voicing.end + 0.16,
        crossing.end,
        result[index + 1]?.start ?? Infinity
      );
  }
  return result;
}

function confirmedThirdRuns(
  segments: readonly ChordSegment[],
  notes: readonly DetectedPitch[]
) {
  const byPitch = Array.from({ length: 12 }, (_, pitch) =>
    notes
      .filter((note) => note.midi % 12 === pitch)
      .sort((a, b) => a.start - b.start)
  );
  const starts = byPitch.map((pitch) => pitch.map(({ start }) => start));
  const result: { start: number; end: number; chord: string }[] = [];
  const onsetBetween = (pitch: number, from: number, to: number) =>
    firstAtOrAfter(starts[pitch], from) < firstAtOrAfter(starts[pitch], to);
  for (let i = 0; i < segments.length; i++) {
    const segment = segments[i];
    if (!/^[A-G]#?m?$/.test(segment.chord) || segment.confidence >= 0.53)
      continue;
    const root = segment.chord.replace(/m$/, "");
    const minor = segment.chord.endsWith("m");
    const other = root + (minor ? "" : "m");
    let last = i;
    while (
      last + 1 < segments.length &&
      segments[last + 1].chord === segment.chord &&
      Math.abs(segments[last].end - segments[last + 1].start) < 0.001 &&
      segments[last + 1].confidence < 0.53
    )
      last++;
    const end = segments[last].end;
    const earlier = segments[i - 1]?.chord === other;
    const later = segments[last + 1]?.chord === other;
    i = last;
    if (!earlier && !later) continue;
    const pitch = pitchClasses.indexOf(root);
    const proposedThird = (pitch + (minor ? 4 : 3)) % 12;
    const originalThird = (pitch + (minor ? 3 : 4)) % 12;
    const from = earlier ? segment.start : Math.max(segment.start, end - 0.7);
    const to = earlier ? Math.min(end, segment.start + 0.4) : end;
    for (
      let j = firstAtOrAfter(starts[proposedThird], from);
      j < byPitch[proposedThird].length && byPitch[proposedThird][j].start < to;
      j++
    ) {
      const note = byPitch[proposedThird][j];
      if (
        note.end - note.start < 0.13 ||
        onsetBetween(originalThird, note.start - 0.16, note.end) ||
        !onsetBetween((pitch + 7) % 12, note.start - 0.24, note.end)
      )
        continue;
      const low = byPitch[pitch]
        .slice(
          firstAtOrAfter(starts[pitch], note.start - 0.24),
          firstAtOrAfter(starts[pitch], note.start + 0.04)
        )
        .find(({ midi }) => midi <= 52);
      if (!low) continue;
      result.push({
        start: earlier
          ? segment.start
          : Math.max(segment.start, low.start - 0.09),
        end: earlier ? Math.min(end, note.end + 0.06) : end,
        chord: other
      });
      break;
    }
  }
  return result;
}

function recurringStrumVoicings(
  segments: readonly ChordSegment[],
  notes: readonly DetectedPitch[],
  stereo: readonly ReturnType<typeof indexedGuitarOnsets>[]
) {
  const result = new Map<number, string>();
  const groups: { root: string; first: number; last: number }[] = [];
  segments.forEach(({ chord }, index) => {
    const root = /^[A-G]#?/.exec(chord)?.[0] ?? "";
    const previous = groups.at(-1);
    if (previous?.root === root) previous.last = index;
    else groups.push({ root, first: index, last: index });
  });
  const examples = new Map<string, [major: number, minor: number]>();
  const wholeSong = new Map<string, [major: number, minor: number]>();
  const context = (index: number) => {
    const before = groups[index - 1]?.root;
    const current = groups[index]?.root;
    const after = groups[index + 1]?.root;
    return before && current && after ? [before, current, after].join("/") : "";
  };
  groups.forEach(({ root, first, last }, index) => {
    const key = context(index);
    if (!root) return;
    const counts = examples.get(key) ?? [0, 0];
    const seen = [false, false];
    for (let i = first; i <= last; i++) {
      const segment = segments[i];
      if (segment.confidence < 0.46 || segment.end - segment.start < 0.35)
        continue;
      if (segment.chord === root) seen[0] = true;
      if (segment.chord === root + "m") seen[1] = true;
    }
    if (seen[0] !== seen[1]) {
      const quality = seen[0] ? 0 : 1;
      counts[quality]++;
      const total = wholeSong.get(root) ?? [0, 0];
      total[quality]++;
      wholeSong.set(root, total);
    }
    if (key) examples.set(key, counts);
  });
  const establishedTriads = new Map<string, string>();
  for (const [root, [major, minor]] of wholeSong)
    if (Math.max(major, minor) >= 2 && Math.min(major, minor) === 0)
      establishedTriads.set(root, root + (minor ? "m" : ""));
  const ordered = [...notes].sort((a, b) => a.start - b.start);
  let next = 0;
  const lastEnd = Array<number>(12).fill(-Infinity);
  const lastStart = Array<number>(12).fill(-Infinity);
  groups.forEach(({ root, first, last }, index) => {
    const counts = examples.get(context(index));
    const pitch = pitchClasses.indexOf(root);
    if (pitch < 0) return;
    const recurring =
      counts && Math.max(...counts) >= 3 && Math.min(...counts) === 0;
    const known = establishedTriads.get(root);
    if (!recurring && !known) return;
    const minor =
      recurring && counts ? counts[1] > counts[0] : known?.endsWith("m");
    const wanted = (pitch + (minor ? 3 : 4)) % 12;
    const opposite = (pitch + (minor ? 4 : 3)) % 12;
    for (let i = first; i <= last; i++) {
      const segment = segments[i];
      const suffix = segment.chord.slice(root.length);
      const suspended = /^sus[24]$/.test(suffix);
      const conflictingExtension =
        recurring &&
        (minor ? /^(6|7|maj7|add9)$/ : /^m(6|7|add9)$/).test(suffix);
      const conflictingTriad = recurring && suffix === (minor ? "" : "m");
      if (
        segment.confidence >= 0.52 ||
        (!conflictingExtension && !conflictingTriad && !(suspended && known))
      )
        continue;
      const end = Math.min(
        segment.start + (suspended ? 0.5 : 0.3),
        segment.end
      );
      while (next < ordered.length && ordered[next].start < end) {
        const note = ordered[next++];
        if (note.midi < TAB_TUNING[0]) continue;
        const pitchClass = note.midi % 12;
        lastEnd[pitchClass] = Math.max(lastEnd[pitchClass], note.end);
        lastStart[pitchClass] = note.start;
      }
      const suspension = (pitch + (suffix === "sus2" ? 2 : 5)) % 12;
      if (
        suspended &&
        known &&
        lastStart[suspension] < segment.start &&
        lastEnd[pitch] > segment.start + 0.1 &&
        lastEnd[(pitch + 7) % 12] > segment.start + 0.1 &&
        lastStart[opposite] < segment.start
      )
        result.set(i, known);
      if (
        conflictingExtension &&
        lastEnd[wanted] >= segment.start + 0.02 &&
        lastEnd[opposite] <= segment.start
      )
        result.set(i, root + (minor ? "m" : ""));
      // Repeated harmony can resolve a masked third when both stereo views
      // still hear the root and fifth and neither hears a conflicting third.
      if (
        (conflictingExtension || conflictingTriad) &&
        lastEnd[opposite] <= segment.start &&
        stereo.every(({ times, pitches }) => {
          const heard = new Set(
            pitches
              .slice(
                firstAtOrAfter(times, segment.start - 0.05),
                firstAtOrAfter(times, segment.end)
              )
              .filter(({ continuing }) => !continuing)
              .map(({ midi }) => midi % 12)
          );
          return (
            heard.has(pitch) &&
            heard.has((pitch + 7) % 12) &&
            !heard.has(opposite)
          );
        })
      )
        result.set(i, root + (minor ? "m" : ""));
    }
  });
  return { recurringTriads: result, establishedTriads };
}

function corroboratedStrumTransitions(
  segments: readonly ChordSegment[],
  notes: readonly DetectedPitch[],
  stereo: readonly StereoGuitarNote[],
  recurringVoicings: ReadonlyMap<number, string>
) {
  if (!stereo.length) return [];
  const groups: {
    root: string;
    start: number;
    end: number;
    labels: Set<string>;
  }[] = [];
  segments.forEach((segment, index) => {
    const root = /^[A-G]#?/.exec(segment.chord)?.[0] ?? "";
    const previous = groups.at(-1);
    if (
      previous?.root === root &&
      Math.abs(previous.end - segment.start) < 0.001
    ) {
      previous.end = segment.end;
    } else {
      groups.push({
        root,
        start: segment.start,
        end: segment.end,
        labels: new Set()
      });
    }
    const corroborated = recurringVoicings.get(index);
    const label = corroborated ?? segment.chord;
    if (
      (corroborated || segment.confidence >= 0.46) &&
      segment.end - segment.start >= 0.35 &&
      (label === root || label === root + "m")
    )
      groups.at(-1)?.labels.add(label);
  });
  const progressions = new Map<string, Map<string, number>>();
  const earlierOffsets = new Map<string, { at: number; length: number }[]>();
  for (let i = 1; i < groups.length - 1; i++) {
    const [before, middle, after] = groups.slice(i - 1, i + 2);
    if (
      !before.root ||
      !middle.labels.size ||
      !after.root ||
      middle.end - middle.start > 2 ||
      Math.abs(before.end - middle.start) > 0.001 ||
      Math.abs(middle.end - after.start) > 0.001
    )
      continue;
    const key = before.root + "/" + after.root;
    const choices = progressions.get(key) ?? new Map<string, number>();
    for (const chord of middle.labels) {
      choices.set(chord, (choices.get(chord) ?? 0) + 1);
      const positionKey = key + "/" + chord;
      const offsets = earlierOffsets.get(positionKey) ?? [];
      offsets.push({ at: after.start, length: after.start - middle.start });
      earlierOffsets.set(positionKey, offsets);
    }
    progressions.set(key, choices);
  }
  const bass = notes
    .filter(({ midi }) => midi >= 40 && midi <= 47)
    .sort((a, b) => a.start - b.start);
  const support = stereo.filter(({ midi }) => midi <= 71);
  const result: { start: number; end: number; chord: string }[] = [];
  let bassIndex = 0;
  let stereoIndex = 0;
  for (let i = 1; i < groups.length; i++) {
    const before = groups[i - 1];
    const after = groups[i];
    if (
      !before.root ||
      !after.root ||
      Math.abs(before.end - after.start) > 0.001
    )
      continue;
    const choices = [
      ...(progressions.get(before.root + "/" + after.root) ?? [])
    ].filter(([, count]) => count >= 3);
    if (choices.length !== 1) continue;
    const chord = choices[0][0];
    const root = pitchClasses.indexOf(chord.replace(/m$/, ""));
    const lookback = Math.max(before.start + 0.3, before.end - 1.15);
    while (bassIndex < bass.length && bass[bassIndex].start < lookback)
      bassIndex++;
    while (
      stereoIndex < support.length &&
      support[stereoIndex].end < lookback - 0.12
    )
      stereoIndex++;
    for (
      let j = bassIndex;
      j < bass.length && bass[j].start < before.end - 0.3;
      j++
    ) {
      const attack = bass[j];
      if (attack.midi % 12 !== root || attack.end - attack.start < 0.12)
        continue;
      let agrees = false;
      let fifth = false;
      for (
        let k = stereoIndex;
        k < support.length && support[k].start < before.end;
        k++
      ) {
        const note = support[k];
        agrees ||=
          note.midi === attack.midi &&
          Math.abs(note.start - attack.start) <= 0.05 &&
          note.end >= attack.start + 0.08;
        fifth ||=
          note.midi % 12 === (root + 7) % 12 &&
          note.midi >= 48 &&
          note.start >= attack.start - 0.08 &&
          note.start <= attack.start + 0.3 &&
          note.end - note.start >= 0.12;
        if (agrees && fifth) break;
      }
      if (agrees && fifth) {
        const offsets = earlierOffsets.get(
          before.root + "/" + after.root + "/" + chord
        );
        const recent = offsets
          ?.filter(({ at }) => at < after.start && after.start - at <= 8)
          .at(-1);
        const expected = recent ? after.start - recent.length : attack.start;
        const start =
          expected <= attack.start && expected >= attack.start - 0.23
            ? expected
            : attack.start;
        result.push({ start, end: before.end, chord });
        break;
      }
    }
  }
  return result;
}

type StereoGuitarNote = DetectedPitch & { onset: number };

function stereoGuitarNotes(
  value: unknown,
  duration: number,
  minPitch: number = TAB_TUNING[0],
  maxPitch = TAB_TUNING[5] + 12
): StereoGuitarNote[] {
  if (
    !record(value) ||
    value.noteEventsVersion !== 1 ||
    value.noteEventsTruncated === true ||
    !Array.isArray(value.noteEvents) ||
    value.noteEvents.length > 24000
  )
    return [];
  return value.noteEvents
    .flatMap((note) =>
      record(note) &&
      typeof note.start === "number" &&
      note.start >= 0 &&
      note.start < duration &&
      typeof note.midi === "number" &&
      note.midi >= minPitch &&
      note.midi <= maxPitch &&
      typeof note.onsetEvidence === "number" &&
      note.onsetEvidence >= 0.35 &&
      note.onsetEvidence <= 1 &&
      typeof note.noteEvidence === "number" &&
      note.noteEvidence >= 0.4 &&
      note.noteEvidence <= 1
        ? [
            {
              start: note.start,
              end:
                typeof note.end === "number" &&
                note.end > note.start &&
                note.end <= duration + 0.001
                  ? note.end
                  : note.start,
              midi: note.midi,
              onset: note.onsetEvidence,
              strength: note.noteEvidence
            }
          ]
        : []
    )
    .sort((a, b) => a.start - b.start);
}

function pulseAlignedAttacks(
  times: readonly number[],
  step: number,
  guitarAttacks: readonly number[],
  radiusInSteps: number
) {
  // Estimate phase locally so a transient can be accepted after a rest and
  // small changes in tempo do not invalidate the rest of the song.
  const radius = step * radiusInSteps;
  const played: number[] = [];
  const unitPhase = (time: number) => {
    const radians = (2 * Math.PI * (time % step)) / step;
    return { real: Math.cos(radians), imaginary: Math.sin(radians) };
  };
  const phase = times.map(unitPhase);
  let left = 0;
  let right = 0;
  let real = 0;
  let imaginary = 0;
  const phaseAgreement = (
    time: number,
    phaseAtAttack: ReturnType<typeof unitPhase>
  ) => {
    while (times[right] <= time + radius) {
      real += phase[right].real;
      imaginary += phase[right++].imaginary;
    }
    while (times[left] < time - radius) {
      real -= phase[left].real;
      imaginary -= phase[left++].imaginary;
    }
    const support = right - left;
    const magnitude = Math.hypot(real, imaginary);
    return support >= 5 && magnitude >= 0.35 * support
      ? (real * phaseAtAttack.real + imaginary * phaseAtAttack.imaginary) /
          magnitude
      : -1;
  };
  for (const [index, time] of times.entries()) {
    if (
      phaseAgreement(time, phase[index]) >= 0 &&
      time - (played.at(-1) ?? -Infinity) >= step * 0.5
    )
      played.push(time);
  }
  // The secondary channel can supply a missed attack, but only on a stable
  // pulse and well away from an attack that has already been counted.
  left = 0;
  right = 0;
  real = 0;
  imaginary = 0;
  let alreadyPlayed = 0;
  const recovered: number[] = [];
  for (const time of guitarAttacks) {
    while (played[alreadyPlayed] < time - step * 0.65) alreadyPlayed++;
    if (
      played[alreadyPlayed] <= time + step * 0.65 ||
      time - (recovered.at(-1) ?? -Infinity) < step * 0.65 ||
      phaseAgreement(time, unitPhase(time)) < 0.5
    )
      continue;
    recovered.push(time);
  }
  return [...played, ...recovered].sort((a, b) => a - b);
}
