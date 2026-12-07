export type StringAttack = { index: number; strength: number };

export function recoverStrokeStart(
  attacks: StringAttack[],
  pressed: number,
  direction: 1 | -1,
  frets: ReadonlyArray<number | null>
) {
  "worklet";
  if (!attacks.length || pressed < 0) return attacks;
  let first = direction === 1 ? 0 : frets.length - 1;
  while (first >= 0 && first < frets.length && frets[first] === null)
    first += direction;
  if (pressed !== first) return attacks;
  let next = first + direction;
  while (next >= 0 && next < frets.length && frets[next] === null)
    next += direction;
  if (attacks[0].index !== next) return attacks;
  return [{ index: first, strength: attacks[0].strength }, ...attacks];
}

export function recoverStrokeEnd(
  last: StringAttack,
  position: number,
  direction: 1 | -1,
  frets: ReadonlyArray<number | null>
) {
  "worklet";
  let next = last.index + direction;
  while (next >= 0 && next < frets.length && frets[next] === null)
    next += direction;
  if (next < 0 || next >= frets.length || Math.abs(position - next) > 0.38)
    return;
  for (
    let index = next + direction;
    index >= 0 && index < frets.length;
    index += direction
  ) {
    if (frets[index] !== null) return;
  }
  return { index: next, strength: last.strength };
}

export function stringHapticIntensity(
  level: number,
  strength: number,
  ios: boolean
) {
  const response = ios ? 0.38 + 0.8 * strength : 0.28 + 0.72 * strength;
  return Math.min(1, level * response);
}

export function stringReleaseDistance(tension: number) {
  "worklet";
  return 0.05 + 0.36 * Math.pow(tension, 1.4);
}

export function stringAttackStrength(attack: number, sensitivity: number) {
  "worklet";
  return Math.pow(attack, 1 + (0.75 - sensitivity) * 2.4);
}

export function stringSweepStrength(
  distance: number,
  elapsed: number,
  sensitivity: number
) {
  "worklet";
  const speed = Math.abs(distance) / Math.max(elapsed, 8);
  const attack = 0.22 + 0.78 * (speed / (speed + 0.38));
  return stringAttackStrength(attack, sensitivity);
}

export function sweepStrings(
  from: number,
  to: number,
  spacing: number,
  elapsed: number,
  release: number,
  frets: ReadonlyArray<number | null>,
  sensitivity = 0.75
): StringAttack[] {
  "worklet";
  if (from === to) return [];
  const direction = to > from ? 1 : -1;
  const strength = stringSweepStrength(
    (to - from) * spacing,
    elapsed,
    sensitivity
  );
  const attacks: StringAttack[] = [];
  for (let step = 0; step < 6; step++) {
    const index = direction === 1 ? step : 5 - step;
    const edge = index + direction * release;
    if (
      frets[index] !== null &&
      (edge - from) * direction > 0 &&
      (to - edge) * direction >= 0
    ) {
      attacks.push({ index, strength });
    }
  }
  return attacks;
}
