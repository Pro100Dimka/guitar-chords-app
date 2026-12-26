// Normalized autocorrelation over a fixed window, with sub-sample peak interpolation.
export function pitch(samples, rate) {
  const limit = Math.min(Math.ceil(rate / 37), Math.floor(samples.length / 2));
  const n = samples.length - limit;
  if (n < limit) return null;
  let energy = 0;
  for (let j = 0; j < n; j++) energy += samples[j] ** 2;
  if (energy / n < 0.00001) return null;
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
    if (b > 0.86 && b > a && b >= c && lag > Math.floor(rate / 2400) + 2) {
      return rate / (lag - 1 + (0.5 * (a - c)) / (a - 2 * b + c));
    }
    a = b;
    b = c;
  }
  return null;
}
