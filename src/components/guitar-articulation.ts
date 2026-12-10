import type { TabNote } from "./tablature";

type Attack = {
  start: number;
  end: number;
  midi: number;
  guitarLevel?: number;
};
type Group = { tick: number; attack: Attack[] };

// A detector frame can contain adjacent strings hit too close together
// to order. Require three distinct frame times with non-interleaved
// string ranges. MIDI sort order within a frame is not pick direction.
function brushDirection(
  choices: TabNote[],
  attack: Attack[],
  tuning: readonly number[]
) {
  if (choices.length < 3) return;
  const frames: { time: number; low: number; high: number }[] = [];
  for (const note of attack) {
    const string = choices.find(
      (n) => tuning[n.string] + n.fret === note.midi
    )?.string;
    if (string === undefined) continue;
    const last = frames.at(-1);
    if (last && last.time === note.start) {
      last.low = Math.min(string, last.low);
      last.high = Math.max(string, last.high);
    } else frames.push({ time: note.start, low: string, high: string });
  }
  if (frames.length < 3 || frames.at(-1)!.time - frames[0].time < 0.008) return;
  if (frames.every((f, i) => !i || f.low > frames[i - 1].high))
    return "downBrush";
  if (frames.every((f, i) => !i || f.high < frames[i - 1].low))
    return "upBrush";
}

/** Classify actual attacks without prescribing a repeating pattern. Simultaneous
 * pitches alone do not reveal pick direction. Only mark a brush when their
 * order in the original (unquantized) recording supports it. */
export function markAttack(
  choices: TabNote[],
  groups: readonly Group[],
  index: number,
  tuning: readonly number[]
) {
  if (!choices.length) return;
  const { attack } = groups[index];
  const start = attack[0].start;
  const spread = attack.at(-1)!.start - start;
  const short = attack.every((n) => n.end - n.start < 0.085);
  const next = groups[index + 1]?.attack[0].start;
  const level = (g: Group) =>
    g.attack.reduce((l, n) => Math.max(l, n.guitarLevel ?? 0), 0);
  const energy = level(groups[index]);
  if (energy > 0) {
    const around = groups
      .slice(Math.max(0, index - 5), index + 6)
      .filter(
        (g) => g !== groups[index] && Math.abs(g.attack[0].start - start) <= 2.5
      )
      .map(level)
      .filter((v) => v > 0)
      .sort((a, b) => a - b);
    if (around.length >= 3) {
      const ratio = energy / around[Math.floor(around.length / 2)];
      for (const note of choices) {
        if (ratio >= 1.8) note.accent = "accent";
        else if (ratio < 0.55) note.velocity = 48;
      }
    }
  }
  if (choices.length >= 2) {
    const damped =
      short && next != null && next - start > 0.15 && spread < 0.02;
    const direction = brushDirection(choices, attack, tuning);
    for (const note of choices) {
      note.attackKind = damped ? "muted" : "strum";
      if (damped) note.techniques = ["palmMute"];
      if (direction) note.pick = direction;
    }
    return;
  }
  const note = choices[0];
  note.attackKind = "single";
  // Use adjacent gestures on the local score clock. A fixed window in
  // seconds loses slow phrases and crosses rests in fast ones.
  const connected = (a: Group, b: Group) =>
    b.tick - a.tick <= 24 && b.attack[0].start - a.attack[0].start <= 1.5;
  let first = index,
    last = index;
  while (
    first > 0 &&
    index - first < 3 &&
    connected(groups[first - 1], groups[first])
  )
    first--;
  while (
    last + 1 < groups.length &&
    last - index < 3 &&
    connected(groups[last], groups[last + 1])
  )
    last++;
  // Fingerpicking can alternate individual plucks with pinches.
  // Only single attacks contribute pitch direction, but a pinch does
  // not constitute a rest in the surrounding figure.
  const run = groups
    .slice(first, last + 1)
    .filter((g) => g.attack.length === 1)
    .map((g) => g.attack[0]);
  if (run.length < 3) return;
  let leaps = 0,
    overlap = 0,
    asc = 0,
    desc = 0;
  for (let j = 1; j < run.length; j++) {
    if (run[j].start < run[j - 1].end - 0.035) overlap++;
    if (Math.abs(run[j].midi - run[j - 1].midi) >= 3) leaps++;
    if (run[j].midi > run[j - 1].midi) asc++;
    if (run[j].midi < run[j - 1].midi) desc++;
  }
  const span =
    Math.max(...run.map((n) => n.midi)) - Math.min(...run.map((n) => n.midi));
  if (span >= 7 && overlap >= 2 && Math.max(asc, desc) >= run.length - 2) {
    note.attackKind = "arpeggio";
    note.pick = "arpeggio";
  } else if (
    span >= 5 &&
    (overlap >= 1 || (asc && desc) || (span >= 7 && leaps >= 2))
  )
    note.attackKind = "picking";
}
