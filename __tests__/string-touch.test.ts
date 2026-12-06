import {
  stringHapticIntensity,
  stringReleaseDistance,
  sweepStrings
} from "../src/screens/play/string-touch";

const frets = [0, 2, 2, 1, 0, 0];
const release = stringReleaseDistance(0.35);

test("iPhone uses stronger impulses without losing dynamics or exceeding full scale", () => {
  const soft = stringHapticIntensity(0.85, 0.3, true);
  const hard = stringHapticIntensity(0.85, 1, true);
  expect(soft).toBeGreaterThan(stringHapticIntensity(0.85, 0.3, false));
  expect(hard).toBeGreaterThan(soft);
  expect(hard).toBe(1);
  expect(stringHapticIntensity(0, 1, true)).toBe(0);
});

test("slow motion away from a string does not pluck before the release distance", () => {
  expect(sweepStrings(2, 2 + release / 2, 40, 20, release, frets)).toEqual([]);
  expect(sweepStrings(2.1, 2.3, 40, 30, release, frets)).toEqual([
    { index: 2, strength: expect.any(Number) }
  ]);
});

test("fast swipes catch every crossed playable string in the direction of the stroke", () => {
  const muted = [0, null, 2, 1, 0, 0];
  expect(
    sweepStrings(-0.2, 5.2, 40, 16, release, muted).map(({ index }) => index)
  ).toEqual([0, 2, 3, 4, 5]);
  expect(
    sweepStrings(5.2, -0.2, 40, 16, release, muted).map(({ index }) => index)
  ).toEqual([5, 4, 3, 2, 0]);
});

test("a faster attack is stronger and tighter strings require a longer pull", () => {
  const [slow] = sweepStrings(2, 2.25, 40, 100, release, frets);
  const [fast] = sweepStrings(2, 2.25, 40, 8, release, frets);
  expect(fast.strength).toBeGreaterThan(slow.strength);
  expect(sweepStrings(2, 2.25, 40, 8, stringReleaseDistance(1), frets)).toEqual(
    []
  );
  expect(
    sweepStrings(2, 2.25, 40, 8, stringReleaseDistance(0), frets)
  ).toHaveLength(1);
});

test("sensitivity differentiates both gentle and quick swipes without clipping", () => {
  const slowLow = sweepStrings(2, 2.25, 40, 100, release, frets, 0)[0];
  const slowHigh = sweepStrings(2, 2.25, 40, 100, release, frets, 1)[0];
  const fastLow = sweepStrings(2, 2.5, 40, 8, release, frets, 0)[0];
  const fastHigh = sweepStrings(2, 2.5, 40, 8, release, frets, 1)[0];
  expect(slowHigh.strength).toBeGreaterThan(slowLow.strength);
  expect(fastLow.strength).toBeGreaterThan(slowLow.strength);
  expect(fastHigh.strength).toBeGreaterThan(fastLow.strength);
  expect(fastHigh.strength).toBeLessThan(1);
});
