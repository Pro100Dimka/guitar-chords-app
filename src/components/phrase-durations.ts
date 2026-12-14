import { audioTick, audioTime } from "./score-grid";
import { roundTabTick, tabNoteDuration, type TabNote } from "./tablature";
import type { ScoreClock } from "./transcription-grid";
import { isWrittenDuration, writtenTuplet } from "./note-values";

// A player can allow a string to resonate across subsequent plucks without
// writing it as a separate sustained line. Infer articulation over a sequence
// of gestures *after* string assignment and all physical release constraints.
// Independent keeps the single-event estimate, including genuine polyphony.
enum Mode {
  Independent,
  Connected,
  Detached,
  Ring
}
const modes = 4;

type Gesture = {
  first: number;
  stop: number;
  gap: number;
  gate: number;
  chord: boolean;
  common: boolean;
  picking: boolean;
  resonant: boolean;
};

function gesture(
  notes: TabNote[],
  first: number,
  stop: number,
  clock: ScoreClock,
  end: number
): Gesture {
  const note = notes[first];
  const gap = roundTabTick((notes[stop]?.tick ?? end) - note.tick);
  let earliest = Infinity,
    last = -Infinity,
    firstRelease = Infinity,
    total = 0;
  for (let j = first; j < stop; j++) {
    const n = notes[j];
    const start = n.attackSeconds ?? NaN;
    const release = start + (n.soundingSeconds ?? NaN);
    earliest = Math.min(earliest, start);
    firstRelease = Math.min(firstRelease, release);
    last = Math.max(last, release);
    total += release;
  }
  const span = audioTime(clock, note.tick + gap) - audioTime(clock, note.tick);
  const chord = stop - first > 1;
  const gate = (total / (stop - first) - earliest) / span;
  return {
    first,
    stop,
    gap,
    gate,
    chord,
    // A sustained bass starting with a short chord is a separate voice.
    common:
      gap > 0 &&
      gap <= 48 &&
      isWrittenDuration(gap) &&
      Number.isFinite(gate) &&
      (!chord || last - firstRelease <= Math.min(0.055, 0.22 * span)),
    resonant: false,
    picking:
      !chord &&
      (note.attackKind === "arpeggio" || note.attackKind === "picking")
  };
}

function costs(g: Gesture) {
  if (!g.common) return [0, 4, 4, 4];
  const { gate, chord, gap, picking } = g;
  // Compare release with gesture onset, including brush spread. A short
  // single note surrounded by ordinary attacks must still leave a rest.
  const connected = gate >= (chord ? 0.55 : 0.68) && gate <= 1.18;
  const detached =
    !chord && isWrittenDuration(gap / 2) && Math.abs(gate - 0.5) <= 0.12;
  // Require recurring overlapping plucks across three strings to enter Ring. Tolerate
  // a shortened tail at a reattack, but don't collapse two legato voices.
  const ring =
    picking && gate > 1.2
      ? g.resonant
        ? gate > 2.3
          ? -0.95
          : -0.65
        : 0.22
      : 1.15;
  return [0, connected ? -0.72 : 1.2, detached ? -0.7 : 1.2, ring];
}

export function resolvePhraseDurations(
  notes: TabNote[],
  clock: ScoreClock,
  end: number
) {
  if (notes.length < 3) return;
  const gestures: Gesture[] = [];
  for (let first = 0, stop = 0; first < notes.length; first = stop) {
    while (stop < notes.length && notes[stop].tick === notes[first].tick)
      stop++;
    gestures.push(gesture(notes, first, stop, clock, end));
  }
  // Successive plucks must overlap on three different strings.
  // A second independent line, or a long detector tail after a repeated
  // attack of one pitch, does not establish a let-ring texture.
  for (let i = 2; i < gestures.length; i++) {
    const a = gestures[i - 2],
      b = gestures[i - 1],
      c = gestures[i];
    if (
      [a, b, c].every((g) => g.chord) ||
      [a, b, c].some((g) => g.stop - g.first > 3)
    )
      continue;
    const threeStrings = notes
      .slice(a.first, a.stop)
      .some((x) =>
        notes
          .slice(b.first, b.stop)
          .some((y) =>
            notes
              .slice(c.first, c.stop)
              .some(
                (z) =>
                  x.string !== y.string &&
                  y.string !== z.string &&
                  x.string !== z.string &&
                  x.tick + tabNoteDuration(x) >= y.tick &&
                  y.tick + tabNoteDuration(y) >= z.tick
              )
          )
      );
    if (!threeStrings) continue;
    for (const g of [a, b, c]) {
      g.resonant = g.picking = true;
      if (g.gate > 1.2 && g.gap > 0 && g.gap <= 24 && isWrittenDuration(g.gap))
        g.common = true;
    }
  }
  // Once three independently ringing strings establish a picked texture,
  // a pinch must not break its duration model. Require the surrounding
  // gestures to keep the same written spacing and at least three strings;
  // two interleaved lines and an isolated sustained chord are insufficient.
  const established = gestures.map((g) => g.resonant);
  gestures.forEach((g, i) => {
    if (!(g.gate > 1.2) || !isWrittenDuration(g.gap) || g.gap > 24) return;
    const around = gestures.slice(Math.max(0, i - 4), i + 5);
    if (g.stop - g.first > 3) return;
    const regular = around.filter(
      (other) => other.gap === g.gap && other.stop - other.first <= 3
    );
    if (
      regular.length < 5 ||
      !established.slice(Math.max(0, i - 4), i + 5).some(Boolean)
    )
      return;
    const strings = new Set<number>();
    let singles = 0;
    for (const other of regular) {
      if (!other.chord) singles++;
      for (let j = other.first; j < other.stop; j++)
        strings.add(notes[j].string);
    }
    if (strings.size < 3 || singles < 2) return;
    // A pinch with a genuinely short component retains its individual
    // articulation. Every changed note must still sound past the next pluck.
    const nextTime = audioTime(clock, notes[g.first].tick + g.gap);
    for (let j = g.first; j < g.stop; j++)
      if (
        notes[j].attackSeconds! + notes[j].soundingSeconds! <
        nextTime + 0.035
      )
        return;
    g.resonant = g.picking = g.common = true;
  });
  // Viterbi with an entry/exit cost on either end of a phrase. Four bytes
  // per attack for traceback; no quadratic comparison of possible phrases.
  const back = new Uint8Array(modes * gestures.length);
  let prev = [0, 1, 1, 1];
  gestures.forEach((g, i) => {
    const next = costs(g);
    for (let to = 0; to < modes; to++) {
      let best = Infinity;
      for (let from = 0; from < modes; from++) {
        const value = prev[from] + (to === from ? 0 : 1);
        if (value < best) {
          best = value;
          back[i * modes + to] = from;
        }
      }
      next[to] += best;
    }
    prev = next;
  });
  let state: Mode = Mode.Independent;
  for (let j = 1; j < modes; j++)
    if (prev[j] + 1 < prev[state] + Number(state !== Mode.Independent))
      state = j;
  for (let i = gestures.length - 1; i >= 0; i--) {
    const g = gestures[i],
      mode: Mode = state;
    state = back[i * modes + state];
    if (!g.common || mode === Mode.Independent) continue;
    const { gap, gate, chord, picking } = g;
    const ring = mode === Mode.Ring && g.resonant && picking && gate > 1.2;
    const detached =
      mode === Mode.Detached &&
      !chord &&
      Math.abs(gate - 0.5) <= 0.18 &&
      isWrittenDuration(gap / 2);
    const connected =
      mode === Mode.Connected && gate >= (chord ? 0.48 : 0.61) && gate <= 1.18;
    if (!ring && !detached && !connected) continue;
    const duration = roundTabTick(detached ? gap / 2 : gap);
    const surrounding = gestures.slice(Math.max(0, i - 4), i + 5);
    const gates = surrounding
      .flatMap((g) => {
        const span =
          audioTime(clock, notes[g.first].tick + g.gap) -
          audioTime(clock, notes[g.first].tick);
        return span > 0
          ? notes
              .slice(g.first, g.stop)
              .map((n) => (n.soundingSeconds ?? 0) / span)
          : [];
      })
      .filter((v) => Number.isFinite(v) && v > 0)
      .sort((a, b) => a - b);
    const typicalGate = gates[Math.floor(gates.length / 2)] ?? 0;
    for (let j = g.first; j < g.stop; j++) {
      const note = notes[j];
      if (ring) {
        const span =
          audioTime(clock, note.tick + gap) - audioTime(clock, note.tick);
        // A pedal bass lasting far longer than the surrounding gestures is
        // an independent voice, even while other strings form an arpeggio.
        const heardGate = (note.soundingSeconds ?? 0) / span;
        if (
          heardGate > Math.max(4, typicalGate * 2) ||
          (typicalGate < 1.6 && heardGate > typicalGate * 1.45)
        )
          continue;
        const release = audioTick(
          clock,
          note.attackSeconds! + note.soundingSeconds!
        );
        const sustain = roundTabTick(
          Math.min(tabNoteDuration(note), release - note.tick)
        );
        if (sustain > duration) {
          note.ringTicks = sustain;
          note.techniques = [...(note.techniques ?? []), "letRing"];
        } else {
          if (heardGate < 0.6 || heardGate > 1.18) continue;
          if (heardGate < 1)
            note.gateRatio = Math.round(heardGate * 1000) / 1000;
        }
      }
      // Preserve the heard release even if a regular picked phrase is
      // written legato. A brush has one common stop across all strings.
      if (connected && gate < 1)
        note.gateRatio = Math.round(gate * 1000) / 1000;
      note.duration = duration;
      const tuplet = writtenTuplet(duration);
      if (tuplet) note.tuplet = tuplet;
      else delete note.tuplet;
    }
  }
}
