import { audioTick, audioTime } from "./score-grid";
import { roundTabTick, tabNoteDuration, type TabNote } from "./tablature";
import type { ScoreClock } from "./transcription-grid";

const values = [1, 2, 4, 8, 16, 32, 64, 128];
const near = (a: number, b: number) => Math.abs(a - b) < 0.002;
export function writtenTuplet(ticks: number, division?: number) {
  for (const [actual, normal] of [
    [3, 2],
    [5, 4]
  ]) {
    if (division && division % actual !== 0) continue;
    const denominator = Math.round((96 * normal) / (ticks * actual));
    if (
      values.includes(denominator) &&
      near(ticks * actual, (96 * normal) / denominator)
    )
      return { actual, normal, denominator };
  }
}
const musical = (ticks: number) =>
  values.some((d) => near(ticks, 96 / d) || near(ticks, 144 / d)) ||
  !!writtenTuplet(ticks);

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
      musical(gap) &&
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
  const detached = !chord && musical(gap / 2) && Math.abs(gate - 0.5) <= 0.12;
  // Require recurring three-way overlaps to enter Ring. Smoothly tolerate
  // a shortened tail at a reattack, but don't collapse two legato voices.
  const ring =
    picking && gate > 1.2
      ? g.resonant
        ? gate > 2.3
          ? -0.95
          : -0.12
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
  // Three successive plucks must coexist on three different strings.
  // A second independent line, or a long detector tail after a repeated
  // attack of one pitch, does not establish a let-ring texture.
  for (let i = 2; i < gestures.length; i++) {
    const a = gestures[i - 2],
      b = gestures[i - 1],
      c = gestures[i];
    if (a.chord || b.chord || c.chord) continue;
    const x = notes[a.first],
      y = notes[b.first],
      z = notes[c.first];
    if (x.string === y.string || y.string === z.string || x.string === z.string)
      continue;
    if (
      x.tick + tabNoteDuration(x) <= z.tick ||
      y.tick + tabNoteDuration(y) <= z.tick
    )
      continue;
    a.resonant = b.resonant = c.resonant = true;
  }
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
      musical(gap / 2);
    const connected =
      mode === Mode.Connected && gate >= (chord ? 0.48 : 0.61) && gate <= 1.18;
    if (!ring && !detached && !connected) continue;
    const duration = roundTabTick(detached ? gap / 2 : gap);
    for (let j = g.first; j < g.stop; j++) {
      const note = notes[j];
      if (ring) {
        const release = audioTick(
          clock,
          note.attackSeconds! + note.soundingSeconds!
        );
        const sustain = roundTabTick(
          Math.min(tabNoteDuration(note), release - note.tick)
        );
        if (sustain <= duration) continue;
        note.ringTicks = sustain;
        note.techniques = [...(note.techniques ?? []), "letRing"];
      }
      // The entire brush is stopped together; the attack spread of its
      // individual strings must not be reinterpreted as staggered rests.
      if (connected && chord && gate < 1)
        note.gateRatio = Math.round(gate * 1000) / 1000;
      note.duration = duration;
      const tuplet = writtenTuplet(duration);
      if (tuplet) note.tuplet = tuplet;
      else delete note.tuplet;
    }
  }
}
