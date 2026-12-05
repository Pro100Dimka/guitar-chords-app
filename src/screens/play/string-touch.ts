export type StringAttack = { index: number; strength: number };

export function stringHapticIntensity(
  level: number,
  strength: number,
  ios: boolean
) {
  const response = ios ? 0.68 + 0.5 * strength : 0.28 + 0.72 * strength;
  return Math.min(1, level * response);
}

export function stringReleaseDistance(tension: number, sensitivity: number) {
  "worklet";
  return 0.06 + 0.16 * tension + 0.08 * (1 - sensitivity);
}

export function sweepStrings(
  from: number,
  to: number,
  spacing: number,
  elapsed: number,
  release: number,
  frets: ReadonlyArray<number | null>
): StringAttack[] {
  "worklet";
  if (from === to) return [];
  const direction = to > from ? 1 : -1;
  const speed = (Math.abs(to - from) * spacing) / Math.max(elapsed, 8);
  const strength = Math.min(1, 0.28 + speed * 0.48);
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
