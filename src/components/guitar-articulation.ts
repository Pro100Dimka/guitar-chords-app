import type { TabNote } from "./tablature";

type Attack = { start: number; end: number; midi: number };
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
  if (choices.length >= 2) {
    const damped =
      short && next != null && next - start > 0.15 && spread < 0.02;
    const strings = attack
      .map(
        (n) => choices.find((c) => tuning[c.string] + c.fret === n.midi)?.string
      )
      .filter((s): s is number => s !== undefined);
    const direction =
      spread >= 0.008 && strings.length >= 3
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
