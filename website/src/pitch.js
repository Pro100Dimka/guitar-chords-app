// Beyond half an octave the adjacent octave is closer to the target.
// Don't give string tension advice for such an ambiguous reading.
export function stringCents(frequency, target) {
  const cents = 1200 * Math.log2(frequency / target);
  return Math.abs(cents) < 600 ? cents : null;
}

// Normalized autocorrelation over a fixed window, with sub-sample peak interpolation.
export function pitch(samples, rate) {
  const limit = Math.min(Math.ceil(rate / 37), Math.floor(samples.length / 2));
  const n = samples.length - limit;
  if (n < limit) return null;
  let energy = 0;
  for (let j = 0; j < n; j++) energy += samples[j] ** 2;
  if (energy / n < 1e-8) return null;
  let a = 0,
    b = 0;
  for (let lag = Math.floor(rate / 2400); lag <= limit; lag++) {
    let sum = 0,
      power = 0;
    for (let j = 0; j < n; j++) {
      const x = samples[j + lag];
      sum += samples[j] * x;
      power += x * x;
    }
    const c = (2 * sum) / (energy + power);
    if (b > 0.8 && b > a && b >= c && lag > Math.floor(rate / 2400) + 2) {
      return rate / (lag - 1 + (0.5 * (a - c)) / (a - 2 * b + c));
    }
    a = b;
    b = c;
  }
  return null;
}
