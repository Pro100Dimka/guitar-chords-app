import type { TabNote } from "./tablature";

type Attack = {
  start: number;
  end: number;
  midi: number;
  guitarLevel?: number;
};
type Group = { tick: number; attack: Attack[] };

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
    const strings = attack
      .map(
        (n) => choices.find((c) => tuning[c.string] + c.fret === n.midi)?.string
      )
      .filter((s): s is number => s !== undefined);
    const direction =
      spread >= 0.008 &&
      strings.length >= 3 &&
      attack.every((n, i) => !i || n.start > attack[i - 1].start)
        ? strings.every((s, i) => !i || s > strings[i - 1])
          ? "downBrush"
          : strings.every((s, i) => !i || s < strings[i - 1])
            ? "upBrush"
            : undefined
        : undefined;
    for (const note of choices) {
      note.attackKind = damped ? "muted" : "strum";
      if (damped) note.techniques = ["palmMute"];
      if (direction) note.pick = direction;
    }
    return;
  }
  const note = choices[0];
  note.attackKind = "single";
  const run: Attack[] = [];
  for (
    let i = Math.max(0, index - 3);
    i <= Math.min(groups.length - 1, index + 3);
    i++
  ) {
    const a = groups[i].attack;
    if (a.length !== 1 || Math.abs(a[0].start - start) > 1.1) continue;
    run.push(a[0]);
  }
  if (run.length < 3) return;
  let overlap = 0,
    asc = 0,
    desc = 0;
  for (let j = 1; j < run.length; j++) {
    if (run[j].start < run[j - 1].end - 0.035) overlap++;
    if (run[j].midi > run[j - 1].midi) asc++;
    if (run[j].midi < run[j - 1].midi) desc++;
  }
  const span =
    Math.max(...run.map((n) => n.midi)) - Math.min(...run.map((n) => n.midi));
  if (span >= 7 && overlap >= 2 && Math.max(asc, desc) >= run.length - 2) {
    note.attackKind = "arpeggio";
    note.pick = "arpeggio";
  } else if (span >= 5 && (overlap >= 1 || (asc && desc)))
    note.attackKind = "picking";
}
