import {
  audioTick,
  audioTime,
  barAt,
  barStart,
  readGrid,
  type ScoreBar
} from "./score-grid";
import {
  TAB_MAX_BARS,
  roundTabTick,
  tabTickEnd,
  tabNoteDuration,
  type TabNote,
  type TabRest,
  type Tablature
} from "./tablature";
import { resolvePhraseDurations } from "./phrase-durations";
import { writtenTuplet } from "./note-values";
import type { ChordSegment } from "./local-song-chords";

type Pitch = {
  start: number;
  end: number;
  midi: number;
  onset?: number;
  strength?: number;
  guitarLevel?: number;
  offsetEvidence?: number;
  string?: number;
};
export type ScoreClock = Pick<
  Tablature,
  "grid" | "tempo" | "beatsPerBar" | "beatUnit" | "audioOffset"
> & { grid: ScoreBar[] };
const quarter = 24;

/** For older builds without a full-mix detector, only trust repeated attacks.
 * Inter-onset intervals alone do not distinguish an eighth from a quarter.
 * Use a supplied pulse when possible, and require a clear repeating accent
 * before changing the default written meter. */
function regularPulse(notes: readonly Pitch[], duration: number, bpm?: number) {
  const times: number[] = [],
    weights: number[] = [];
  for (const n of notes) {
    if (n.start - (times.at(-1) ?? -Infinity) < 0.035) {
      weights[weights.length - 1] += n.onset ?? 0;
    } else {
      times.push(n.start);
      weights.push(n.onset ?? 0);
    }
  }
  if (times.length < 6) return;
  const gaps = times
    .slice(1)
    .map((t, i) => t - times[i])
    .sort((a, b) => a - b);
  const step = gaps[Math.floor(gaps.length / 2)];
  if (
    step < 0.055 ||
    step > 1.5 ||
    gaps.filter((g) => Math.abs(g / step - 1) < 0.075).length <
      gaps.length * 0.8
  )
    return;
  let pulse = bpm ? 60 / bpm : step;
  if (!bpm) {
    while (pulse < 0.3) pulse *= 2;
    while (pulse > 1.5) pulse /= 2;
  }
  const origin = times[0];
  if (
    times.filter(
      (t) =>
        Math.abs((t - origin) / step - Math.round((t - origin) / step)) < 0.1
    ).length <
    times.length * 0.85
  )
    return;
  // Look at accents on the pulse, not a ranking by the number of bars.
  let best = 0.075,
    meter = 4;
  for (const size of [2, 3, 4, 5]) {
    let sum = 0,
      other = 0,
      n = 0,
      m = 0;
    times.forEach((t, i) => {
      const beat = (t - origin) / pulse;
      if (Math.abs(beat - Math.round(beat)) > 0.1) return;
      if (Math.round(beat) % size) {
        other += weights[i];
        m++;
      } else {
        sum += weights[i];
        n++;
      }
    });
    const strength = (sum / n - other / m) / (sum / n + other / m);
    if (n >= 3 && m >= 2 && strength > best) {
      best = strength;
      meter = size;
    }
  }
  const count = Math.ceil((duration - origin) / (meter * pulse) - 0.000001);
  if (count < 1 || count > TAB_MAX_BARS) return;
  const bars = Array.from({ length: count }, (_, i) => ({
    numerator: meter,
    denominator: 4 as const,
    tick: i * quarter * meter,
    beats: Array.from(
      { length: meter + 1 },
      (_, b) => origin + (i * meter + b) * pulse
    )
  }));
  return { grid: bars, tempo: bpm ?? 60 / pulse };
}

export function transcriptionClock(
  raw: Record<string, unknown>,
  notes: readonly Pitch[],
  duration: number
): ScoreClock | undefined {
  const bpm =
    typeof raw.tempo === "number" && raw.tempo >= 30 && raw.tempo <= 300
      ? raw.tempo
      : undefined;
  const rhythm = raw.rhythmGrid;
  const bars =
    rhythm && typeof rhythm === "object" && "bars" in rhythm
      ? readGrid(rhythm.bars, TAB_MAX_BARS)
      : undefined;
  // The tracker may omit silent padding, but not measured attacks. A pulse
  // starting after a pickup would clamp its notes onto tick zero. Check both
  // edges against acoustic events before allowing this clock to quantize them.
  const edge = bars?.at(-1)?.beats.at(-1);
  const pulse =
    bars &&
    bpm &&
    bars[0].beats[0] < duration &&
    notes.every(({ start }) => start >= bars[0].beats[0] - 0.035) &&
    edge !== undefined &&
    (edge >= duration ||
      notes.every(({ start, end }) => start < edge && end <= edge + 0.15))
      ? { grid: bars, tempo: bpm }
      : rhythm != null
        ? undefined
        : regularPulse(notes, duration, bpm);
  if (!pulse) return;
  const { grid, tempo } = pulse;
  const first = grid[0];
  return {
    grid,
    tempo,
    beatsPerBar: first.numerator,
    beatUnit: first.denominator,
    audioOffset: first.beats[0]
  };
}

type Cluster = { time: number; tick: number; notes: Pitch[] };
const divisions = [1, 2, 3, 4, 5, 6, 8, 12, 16, 32];
// Select the simplest subdivision explaining the nearby attacks. Compare
// residuals in seconds, not in fractions of the proposed subdivision.
function family(group: Cluster[], i: number, rate: number) {
  let best = Infinity,
    chosen = 1;
  const start = Math.max(0, i - 4),
    end = Math.min(group.length, i + 5);
  const tolerance = Math.min(0.12 * quarter, 0.04 * rate);
  for (const division of divisions) {
    const step = quarter / division;
    let error = 0;
    for (let j = start; j < end; j++) {
      const p = group[j].tick;
      const residual = Math.abs(p - Math.round(p / step) * step) / tolerance;
      error += Math.min(5, residual * residual) * (i === j ? 2 : 1);
    }
    const cost =
      error / (end - start) +
      0.24 * Math.log2(division) +
      (division % 3 === 0 || division === 5 ? 0.09 : 0);
    if (cost < best) {
      chosen = division;
      best = cost;
    }
  }
  return chosen;
}
function snap(tick: number, division: number, limit: number) {
  const step = quarter / division;
  const aligned = Math.round(tick / step) * step;
  if (Math.abs(aligned - tick) <= limit) return roundTabTick(aligned);
  // A genuine syncopation outside this family should not move to another beat.
  return roundTabTick(Math.round((tick * 4) / 3) * 0.75);
}

const lengths = [96, 48, 24, 12, 6, 3, 1.5, 0.75]
  .flatMap((n) => [n, n * 1.5, (n * 2) / 3, (n * 4) / 5])
  .sort((a, b) => a - b);
function writtenLength(
  start: number,
  length: number,
  untilNext: number,
  rate: number,
  division: number,
  gates: readonly number[],
  sweepDelay: number,
  chord: boolean
) {
  // Evidence for articulation is the recurrence of the attack spacing,
  // not the decay of one string. Treat the spread of a brush as part of
  // the gesture, but keep isolated short notes and independent voices.
  const step = quarter / division;
  const span = length + sweepDelay;
  if (
    gates.length >= 2 &&
    length >= untilNext * 0.5 &&
    ((length >= untilNext * 0.68 && length <= untilNext * 1.12) ||
      (span >= untilNext * (chord ? 0.58 : 0.68) &&
        span <= untilNext * 1.37 &&
        gates.filter((g) => Math.abs(g - span / untilNext) < 0.23).length >= 2))
  )
    return untilNext;
  const tolerance = Math.min(rate * 0.045, length * 0.22);
  // A nearby reattack is a better release boundary than a short envelope dip.
  if (
    untilNext > 0 &&
    Math.abs(length - untilNext) <= tolerance &&
    lengths.some((n) => Math.abs(n - untilNext) < 0.002)
  )
    return untilNext;
  let chosen = length,
    cost = Infinity;
  for (const value of lengths) {
    const delta = Math.abs(value - length);
    if (delta > tolerance) continue;
    const regular = Number.isInteger(Math.log2(quarter / value));
    const onGrid = Math.abs(start / value - Math.round(start / value)) < 0.001;
    const onSubdivision =
      Math.abs(value / step - Math.round(value / step)) < 0.001;
    const score =
      delta / (tolerance || 1) +
      (regular ? 0 : 0.18) +
      (onGrid ? 0 : 0.12) +
      (onSubdivision ? 0 : 0.16);
    if (score < cost) {
      chosen = value;
      cost = score;
    }
  }
  return roundTabTick(
    cost < Infinity ? chosen : Math.max(0.75, Math.round(length / 0.75) * 0.75)
  );
}
export function quantizeAttacks(notes: readonly Pitch[], clock: ScoreClock) {
  const localRate = (tick: number) => {
    const bar = clock.grid[Math.min(clock.grid.length - 1, barAt(clock, tick))];
    const unit = 96 / bar.denominator;
    const start =
      bar.tick +
      Math.min(bar.beats.length - 2, Math.floor((tick - bar.tick) / unit)) *
        unit;
    return unit / (audioTime(clock, start + unit) - audioTime(clock, start));
  };
  const rate = (clock.tempo * quarter) / 60;
  const groups: Cluster[] = [];
  const total = barStart(clock, clock.grid.length);
  for (const note of notes) {
    const last = groups.at(-1);
    // Do not merge a second attack of the same pitch into a brush.
    if (
      last &&
      note.start - last.time < Math.min(0.026, 1.35 / rate) &&
      !last.notes.some((n) => n.midi === note.midi)
    )
      last.notes.push(note);
    else
      groups.push({
        time: note.start,
        tick: Math.max(0, audioTick(clock, note.start)),
        notes: [note]
      });
  }
  const ticks: number[] = [];
  const families: number[] = [];
  groups.forEach((group, i) => {
    const rate = localRate(group.tick);
    const div = family(groups, i, rate);
    families.push(div);
    const previous = ticks[i - 1] ?? -Infinity;
    const next = groups[i + 1]?.tick ?? Infinity;
    const shift = Math.min(
      rate * 0.055,
      (quarter / div) * 0.22,
      (next - group.tick) * 0.45,
      (group.tick - previous) * 0.45
    );
    let tick = snap(group.tick, div, Math.max(0, shift));
    if (tick <= previous && group.tick - previous > 0.05)
      tick = roundTabTick(group.tick);
    ticks.push(Math.min(total - 0.75, Math.max(tick, previous)));
  });
  // Measure each gesture's typical gate once. Adjacent chords may have
  // different numbers of ringing strings; each attack gets one vote.
  const gates = groups.map((group, i) => {
    const gap = (ticks[i + 1] ?? total) - ticks[i];
    if (gap <= 0) return 0;
    const notes = group.notes;
    const release =
      notes.length === 1
        ? notes[0].end
        : notes.map((n) => n.end).sort((a, b) => a - b)[
            Math.floor(notes.length / 2)
          ];
    return (audioTick(clock, release) - group.tick) / gap;
  });
  const attacks = groups.map((group, i) => {
    const tick = ticks[i],
      div = families[i];
    const rate = localRate(tick);
    const gap = (ticks[i + 1] ?? total) - tick;
    const nearby: number[] = [];
    if (
      gap > 0 &&
      gap <= quarter * 2 &&
      lengths.some((n) => Math.abs(n - gap) < 0.002)
    ) {
      const tolerance = Math.min(0.15 * gap, rate * 0.035);
      for (
        let j = Math.max(0, i - 4);
        j <= Math.min(i + 4, groups.length - 1);
        j++
      ) {
        const interval = (ticks[j + 1] ?? total) - ticks[j];
        if (j !== i && Math.abs(interval - gap) < tolerance)
          nearby.push(gates[j]);
      }
    }
    const attack = group.notes.map((note) => {
      const onsetTick = audioTick(clock, note.start);
      const raw = audioTick(clock, note.end) - onsetTick;
      const duration = roundTabTick(
        Math.min(
          total - tick,
          writtenLength(
            tick,
            raw,
            gap,
            rate,
            div,
            nearby,
            Math.max(0, onsetTick - group.tick),
            group.notes.length > 1
          )
        )
      );
      // A triplet quarter in a long-short figure spans two triplet
      // eighths. Its denominator follows the written duration, not the
      // finest subdivision observed in the neighborhood.
      const tuplet =
        div === 5 || div % 3 === 0 ? writtenTuplet(duration, div) : undefined;
      return {
        ...note,
        duration,
        attackSeconds: note.start,
        soundingSeconds: note.end - note.start,
        ...(tuplet ? { tuplet } : {})
      };
    });
    return { tick, attack };
  });
  // Resolve colliding pickup or final attacks in the same hand position.
  const merged: typeof attacks = [];
  for (const group of attacks) {
    const last = merged.at(-1);
    if (last?.tick === group.tick) last.attack.push(...group.attack);
    else merged.push(group);
  }
  return merged;
}

/** Tie each string independently. Rests are silence across all voices,
 * never the envelope gap of one string while another is ringing. */
export function writeMeasures(
  notes: readonly TabNote[],
  clock:
    | ScoreClock
    | {
        tempo: number;
        beatsPerBar: number;
        barCount: number;
        grid?: undefined;
      },
  segments: readonly ChordSegment[]
) {
  const end = barStart(clock, clock.grid ? clock.grid.length : clock.barCount);
  const written: TabNote[] = [];
  const rests: TabRest[] = [];
  let sounding = 0;
  const fill = (until: number) => {
    while (sounding < until) {
      const next = Math.min(until, barStart(clock, barAt(clock, sounding) + 1));
      rests.push({ tick: sounding, duration: roundTabTick(next - sounding) });
      sounding = next;
    }
  };
  for (const note of notes) {
    fill(note.tick);
    const release = Math.min(end, tabTickEnd(note.tick, tabNoteDuration(note)));
    let tick = note.tick;
    while (tick < release) {
      const next = Math.min(release, barStart(clock, barAt(clock, tick) + 1));
      const part = { ...note, tick, duration: roundTabTick(next - tick) };
      if (next < release) part.tie = true;
      if (tick !== note.tick) {
        delete part.attackSeconds;
        delete part.soundingSeconds;
        delete part.offsetEvidence;
        if (note.ringTicks !== undefined)
          part.ringTicks = roundTabTick(
            Math.max(part.duration, note.ringTicks + note.tick - tick)
          );
        delete part.attackKind;
        delete part.pick;
        delete part.accent;
      }
      if (tick !== note.tick || next < release) {
        const tuplet =
          note.tuplet && writtenTuplet(part.duration, note.tuplet.actual);
        if (tuplet) part.tuplet = tuplet;
        else delete part.tuplet;
        delete part.gateRatio;
      }
      written.push(part);
      tick = next;
    }
    sounding = Math.max(sounding, release);
  }
  fill(end);
  const chords: { tick: number; name: string }[] = [];
  for (const segment of segments) {
    if (segment.chord === "N" || segment.end <= (clock.grid?.[0].beats[0] ?? 0))
      continue;
    const tick = Math.max(0, roundTabTick(audioTick(clock, segment.start)));
    if (tick >= end) continue;
    if (chords.at(-1)?.tick === tick) chords.pop();
    if (chords.at(-1)?.name !== segment.chord)
      chords.push({ tick, name: segment.chord });
  }
  return {
    notes: written.sort((a, b) => a.tick - b.tick || a.string - b.string),
    rests,
    chords
  };
}

// String identity is only known after fingering. Revisit releases backwards
// so a lead note above a ringing bass is not treated as a bass reattack.
export function resolveStringVoices(notes: TabNote[], clock: ScoreClock) {
  const next: (TabNote | undefined)[] = [];
  const end = barStart(clock, clock.grid.length);
  const handLimit = Array<number>(25).fill(end);
  for (let i = notes.length - 1; i >= 0; i--) {
    const note = notes[i],
      following = next[note.string];
    next[note.string] = note;
    // A restoration to the next attack on this string must not undo a
    // release forced by a position shift on another string.
    if (note.fret > 0) {
      for (let fret = 1; fret < handLimit.length; fret++)
        if (Math.abs(note.fret - fret) > 5) handLimit[fret] = note.tick;
    }
    if (note.attackSeconds === undefined || note.soundingSeconds === undefined)
      continue;
    const available = (following?.tick ?? end) - note.tick;
    const observedEnd = note.attackSeconds + note.soundingSeconds;
    const written = tabNoteDuration(note);
    const delta = audioTime(clock, note.tick + available) - observedEnd;
    if (
      following &&
      following.tick <= handLimit[note.fret] &&
      available > 0 &&
      Math.abs(delta) <= Math.min(0.045, note.soundingSeconds * 0.2) &&
      lengths.some((n) => Math.abs(n - available) < 0.002) &&
      !note.tuplet &&
      Math.abs(written - available) <= 0.23 * available
    )
      note.duration = roundTabTick(available);
    if (tabNoteDuration(note) > available)
      note.duration = roundTabTick(available);
    if (
      note.tuplet &&
      Math.abs(
        tabNoteDuration(note) * note.tuplet.actual -
          (96 / note.tuplet.denominator) * note.tuplet.normal
      ) > 0.002
    )
      delete note.tuplet;
  }
  resolvePhraseDurations(notes, clock, end);
  // Simultaneous equal spans form chords. Give overlapping, independently
  // ending lines a consistent voice for notation and tied continuations.
  const busy: number[] = [],
    preferred: number[] = [];
  let start = -1;
  const chord = new Map<number, number>();
  for (const n of notes) {
    if (n.tick !== start) {
      chord.clear();
      start = n.tick;
    }
    const stop = tabTickEnd(n.tick, tabNoteDuration(n));
    const prior = preferred[n.string];
    let voice = chord.get(stop);
    if (voice === undefined && prior !== undefined && busy[prior] <= start)
      voice = prior;
    if (voice === undefined) {
      const idle = busy.findIndex((t) => t <= start);
      voice = idle >= 0 ? idle : busy.length;
    }
    if (voice >= 4) continue;
    busy[voice] = stop;
    preferred[n.string] = voice;
    chord.set(stop, voice);
    if (voice > 0) n.voice = voice + 1;
  }
}
