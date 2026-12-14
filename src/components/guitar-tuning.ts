import type { GuitarSourceMap } from "./stereo-guitar-parts";
import { TAB_TUNING } from "./tablature";

type Pitch = {
  midi: number;
  start: number;
  end: number;
  strength?: number;
  onset?: number;
};
type Voicing = {
  pitches: number[];
  count: number;
  picked: number;
  last: number;
};
type Candidate = { tuning: readonly number[]; capo: number };

// These are effective open pitches (lowest to highest), not chord shapes.
// Tuning down and then fitting a capo can be indistinguishable from another
// setup. Keep one representative of each acoustically equivalent set.
const candidates: Candidate[] = [
  ...Array.from({ length: 18 }, (_, i) => ({
    tuning: TAB_TUNING.map((n) => n + i - 5), // B standard through capo 12
    capo: Math.max(0, i - 5)
  })),
  ...Array.from({ length: 4 }, (_, i) => ({
    tuning: TAB_TUNING.map((n, s) => n - i - (s === 0 ? 2 : 0)), // Drop D to B
    capo: 0
  })),
  { tuning: [38, 45, 50, 55, 57, 62], capo: 0 }, // DADGAD
  { tuning: [38, 43, 50, 55, 59, 62], capo: 0 }, // Open G
  { tuning: [38, 45, 50, 54, 57, 62], capo: 0 } // Open D
];

// For each observed voicing try all ascending assignments to distinct strings.
// This costs at most C(6,3) complete fingerings, once per distinct voicing.
// Do not silently omit a difficult note when comparing two tunings.
function positionCost(pitches: number[], { tuning, capo }: Candidate) {
  let best = Infinity,
    open = 0,
    strings = 0,
    solutions = 0;
  function place(
    i: number,
    from: number,
    lo: number,
    hi: number,
    cost: number,
    mask: number,
    occupied: number
  ) {
    if (i === pitches.length) {
      solutions++;
      cost += Math.max(0, hi - lo) * 0.4;
      if (cost < best) {
        best = cost;
        open = mask;
        strings = occupied;
      }
      return;
    }
    for (let s = from; s <= tuning.length - pitches.length + i; s++) {
      const fret = pitches[i] - tuning[s];
      if (fret < 0) break;
      if (fret > 24 - capo) continue;
      const min = fret ? Math.min(lo, fret) : lo;
      const max = Math.max(hi, fret);
      if (max - min > 5) continue;
      const next = cost + (fret ? 1 + fret / 6 : 0) + (i ? (s - from) / 4 : 0);
      place(
        i + 1,
        s + 1,
        min,
        max,
        next,
        fret ? mask : mask | (1 << s),
        occupied | (1 << s)
      );
    }
  }
  place(0, 0, Infinity, 0, 0, 0, 0);
  return { cost: best / pitches.length, open, strings, solutions };
}

/** A swept chord can span several written attacks. Reserve the strings
 * together only when there is one physically feasible ordered assignment.
 * Repeated plucks that release before the next attack remain independent. */
export function assignRingingPositions(
  groups: readonly { attack: (Pitch & { string?: number })[] }[],
  setup: Candidate
) {
  // A re-entrant user tuning need not follow pitch order.
  if (setup.tuning.some((p, s) => s > 0 && p <= setup.tuning[s - 1])) return;
  for (let i = 0; i < groups.length; i++) {
    const start = groups[i].attack[0].start;
    let stop = Infinity;
    let j = i;
    const notes: (Pitch & { string?: number })[] = [];
    for (; j < groups.length; j++) {
      const row = groups[j].attack;
      const last = row[row.length - 1].start;
      if (last > stop - 0.055 || last - start > 1.6) break;
      if (notes.length + row.length > 6) {
        notes.length = 0;
        break;
      }
      for (const n of row) stop = Math.min(stop, n.end);
      if (last > stop - 0.055) break;
      notes.push(...row);
    }
    if (notes.length < 4 || j <= i + 1) continue;
    const lastAttack = notes[notes.length - 1].start;
    if (i && groups[i - 1].attack.some((n) => n.end >= lastAttack + 0.055))
      continue;
    const ascending = notes[0].midi < notes[notes.length - 1].midi;
    if (!ascending) notes.reverse();
    if (notes.some((n, k) => k && n.midi < notes[k - 1].midi)) continue;
    const pitches = notes.map((n) => n.midi);
    if (new Set(pitches).size < pitches.length - 1) continue;
    const fit = positionCost(pitches, setup);
    if (fit.solutions !== 1) continue;
    let cursor = 0;
    for (let s = 0; s < 6; s++)
      if (fit.strings & (1 << s)) notes[cursor++].string = s;
    i = j - 1;
  }
}

function chooseTuning(
  voicings: Voicing[],
  fallback: Candidate,
  lowest: number,
  highest: number
) {
  const repeated = voicings.filter((v) => v.count >= 2);
  // A single transposable grip (e.g. a recurring power chord) cannot
  // distinguish a barre from a capo, even across hundreds of repeats.
  if (repeated.length < 3) return fallback;
  const low = Math.min(...repeated.map((v) => v.pitches[0]));
  const options = [
    fallback,
    ...candidates.filter(
      ({ tuning, capo }) =>
        tuning[0] === low &&
        tuning[0] <= lowest &&
        tuning[5] + 24 - capo >= highest &&
        !tuning.every((n, s) => n === fallback.tuning[s])
    )
  ];
  if (options.length === 1) return fallback;
  const ranked = options
    .map((candidate) => {
      let cost = 0,
        weight = 0,
        open = 0,
        grips = 0;
      for (const v of repeated) {
        const fit = positionCost(v.pitches, candidate);
        const w = Math.sqrt(Math.min(v.count, 16));
        weight += w;
        cost += w * Math.min(4, fit.cost);
        if (fit.open) grips++;
        open |= fit.open;
      }
      const strings = candidate.tuning.filter((_, s) => open & (1 << s));
      return { candidate, cost: cost / weight, strings, grips };
    })
    .sort((a, b) => a.cost - b.cost);
  const best = ranked[0];
  if (best.candidate === fallback) return fallback;
  // Lowering only the sixth string always makes more low notes playable.
  // Upper chord tones are identical under both hypotheses, so they cannot
  // establish whether a low doubling came from the bass player. When the
  // simultaneous-pluck test failed, require independent picked evidence.
  const lower = best.candidate.tuning;
  if (
    lower[0] < fallback.tuning[0] &&
    lower.slice(1).every((pitch, i) => pitch === fallback.tuning[i + 1]) &&
    repeated.filter((v) => v.pitches[0] === lower[0] && v.picked >= 2).length <
      2
  )
    return fallback;
  const baseline = ranked.find((r) => r.candidate === fallback)!;
  const capo = best.candidate.capo;
  // Frequency of a repeated grip must not justify throwing away a different
  // but playable passage. Include single occurrences in this veto.
  if (
    voicings.some(
      ({ pitches }) =>
        !Number.isFinite(positionCost(pitches, best.candidate).cost) &&
        Number.isFinite(positionCost(pitches, fallback).cost)
    )
  )
    return fallback;
  if (capo) {
    // Upper-register triads, parallel barre shapes and solo phrases fit an
    // apparent capo at the lowest heard pitch. Require independent, broad
    // voicings that actually constrain the lower AND upper strings.
    const broad = repeated.filter(({ pitches }) => {
      if (pitches.length < 5 || pitches[pitches.length - 1] - pitches[0] < 19)
        return false;
      const { open } = positionCost(pitches, best.candidate);
      return (
        best.candidate.tuning.filter((_, i) => open & (1 << i)).length >= 2
      );
    });
    // On a five-string grip it is ambiguous which outside string is
    // missing. Require both extremes to change on complete grips, so the
    // apparent nut isn't established from a single movable barre shape.
    const full = broad.filter(({ pitches }) => pitches.length === 6);
    if (
      broad.length < 3 ||
      new Set(full.map(({ pitches }) => pitches[0])).size < 2 ||
      new Set(full.map(({ pitches }) => pitches[5])).size < 2 ||
      !full.some(
        ({ pitches }) =>
          pitches[0] === low && pitches[5] === best.candidate.tuning[5]
      )
    )
      return fallback;
  }
  if (
    best.grips < 3 ||
    best.strings.length < (capo ? 4 : 3) ||
    !best.strings.includes(low) ||
    baseline.cost - best.cost < 0.18 ||
    ranked[1].cost - best.cost < 0.06
  )
    return fallback;
  return best.candidate;
}

/** Infer one setup per instrument from observed attacks and overlapping plucks.
 * Source maps are keyed by native event identity, even after a part split.
 * Only an explicitly isolated guitar can supply evidence without source masks. */
export function inferGuitarTuning(
  events: readonly Pitch[],
  packetNotes: unknown[],
  source?: GuitarSourceMap,
  isolated = false
) {
  if (!source?.stems.size && !isolated) return;
  const strong: Pitch[] = [];
  const supported = new Map<number, Set<number>>();
  const confidentLow = new Set<Pitch>();
  const lows = new Map<
    number,
    { observations: number; joined: number; last: number }
  >();
  const remember = (n: Pitch) => {
    if (n.midi < 40) {
      const starts = supported.get(n.midi) ?? new Set<number>();
      starts.add(n.start);
      supported.set(n.midi, starts);
    }
  };
  if (source?.stems.size) {
    const selected = new Set(packetNotes);
    for (const [lateral, original] of source.projectedByLateral ?? []) {
      if (selected.has(lateral)) selected.add(original);
    }
    for (const n of source.notes) {
      if (!selected.has(n) || n.midi < 35 || n.midi > 88) continue;
      const [voice, drums, bass, guitar, keys, other] = source.stems.get(n)!;
      const pluck = source.masks.get(n)![1];
      if (n.midi < 40) {
        // A range extension must not admit the bass player on other beats.
        if (guitar < 25 || guitar <= Math.max(bass, drums, voice, keys, other))
          continue;
        remember(n);
        if (guitar >= 40 && pluck >= 30 && n.end - n.start >= 0.1)
          confidentLow.add(n);
        if (n.noteEvidence < 0.55 || n.onsetEvidence < 0.6 || pluck < 18)
          continue;
      } else if (source.roles.get(n) !== "guitar" || guitar < 20) continue;
      if (
        n.noteEvidence >= 0.5 &&
        n.onsetEvidence >= 0.48 &&
        n.end - n.start >= 0.09
      )
        strong.push(n);
    }
  } else {
    for (const n of events) {
      if (n.midi < 35 || n.midi > 88) continue;
      remember(n);
      if (
        (n.strength ?? 0) >= 0.55 &&
        (n.onset ?? 0) >= 0.6 &&
        n.end - n.start >= 0.09
      )
        strong.push(n);
    }
  }
  if (strong.length < 12) return;
  const voicings = new Map<string, Voicing>();
  const held = new Map<number, Pitch>();
  for (let i = 0; i < strong.length; ) {
    const start = strong[i].start;
    for (const [pitch, n] of held)
      if (n.end < start + 0.055 || start - n.start > 1.6) held.delete(pitch);
    const chord = new Set<number>();
    while (i < strong.length && strong[i].start - start <= 0.055) {
      const n = strong[i++];
      chord.add(n.midi);
      held.set(n.midi, n);
    }
    for (const pitch of chord) {
      if (
        pitch >= 40 ||
        (source?.stems.size && !confidentLow.has(held.get(pitch)!))
      )
        continue;
      const low = lows.get(pitch) ?? {
        observations: 0,
        joined: 0,
        last: -Infinity
      };
      if (start - low.last < 0.09) continue;
      low.observations++;
      low.last = start;
      if ([...chord].filter((p) => p >= 45).length >= 2) low.joined++;
      lows.set(pitch, low);
    }
    if (held.size < 3 || held.size > 6) continue;
    // Count a picking gesture at maximal overlap, not once per prefix.
    const next = strong[i]?.start;
    if (
      next !== undefined &&
      held.size < 6 &&
      !held.has(strong[i].midi) &&
      [...held.values()].every(
        (n) => n.end >= next + 0.055 && next - n.start <= 1.6
      )
    )
      continue;
    const pitches = [...held.keys()].sort((a, b) => a - b);
    const key = pitches.join(",");
    const shape = voicings.get(key) ?? {
      pitches,
      count: 0,
      picked: 0,
      last: -Infinity
    };
    if (start - shape.last >= 0.09) {
      if (
        pitches[0] < 40 &&
        held.size >= 4 &&
        (isolated || confidentLow.has(held.get(pitches[0])!))
      ) {
        const times = [...held.values()]
          .map((n) => n.start)
          .sort((a, b) => a - b);
        let plucks = 1;
        for (let k = 1; k < times.length; k++)
          if (times[k] - times[k - 1] > 0.055) plucks++;
        if (plucks >= 4) shape.picked++;
      }
      shape.count++;
      shape.last = start;
      voicings.set(key, shape);
    }
  }
  // Preserve the established single-string inference when there is too
  // little independent evidence of any change to the other five strings.
  let bottom: number = TAB_TUNING[0];
  for (const [pitch, low] of lows)
    if (low.joined >= 4 && low.joined >= 0.8 * low.observations)
      bottom = Math.min(bottom, pitch);
  const fallback: Candidate = {
    tuning: bottom < 40 ? [bottom, ...TAB_TUNING.slice(1)] : TAB_TUNING,
    capo: 0
  };
  let lowest = bottom < 40 ? bottom : Infinity,
    highest = 0;
  for (const n of events) {
    if (n.midi < 40 || n.midi > 88) continue;
    lowest = Math.min(lowest, n.midi);
    highest = Math.max(highest, n.midi);
  }
  const setup = chooseTuning([...voicings.values()], fallback, lowest, highest);
  if (setup.tuning === TAB_TUNING) return;
  return {
    ...setup,
    playable: (n: Pitch) =>
      n.midi >= 40 ||
      (n.midi >= setup.tuning[0] && supported.get(n.midi)?.has(n.start))
  };
}
