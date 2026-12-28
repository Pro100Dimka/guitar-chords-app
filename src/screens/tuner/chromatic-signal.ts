import { INote } from "@/@interfaces";
import { noteNames } from "./tunings";

export function calibratedNote(pitch: number, reference: number): INote | null {
  if (
    !Number.isFinite(pitch) ||
    pitch <= 0 ||
    !Number.isFinite(reference) ||
    reference <= 0
  )
    return null;
  const midi = Math.round(69 + 12 * Math.log2(pitch / reference));
  const refFreq = reference * 2 ** ((midi - 69) / 12);
  const cents = 1200 * Math.log2(pitch / refFreq);
  return {
    name: noteNames[((midi % 12) + 12) % 12],
    octave: Math.floor(midi / 12) - 1,
    pitch,
    refFreq,
    direction: Math.abs(cents) <= 5 ? "=" : cents < 0 ? "<" : ">"
  };
}

const maxVisualizationSamples = 2048;
let spectrumPlan:
  | {
      length: number;
      rate: number;
      window: Float64Array;
      coefficients: Float64Array;
      samples: number[];
    }
  | undefined;

const cleanSample = (sample: number) =>
  Number.isFinite(sample) ? Math.max(-1, Math.min(1, sample)) : 0;

export function signalLevels(
  samples: number[],
  rate: number,
  spectrum: boolean
) {
  if (!samples.length || !Number.isFinite(rate) || rate <= 0) return [];
  // Only the latest visual frame is needed. Native pitch detection uses the
  // original audio; a delayed or oversized event must not block its display.
  const length = Math.min(samples.length, maxVisualizationSamples);
  const offset = samples.length - length;
  if (!spectrum) {
    let peak = 0.02;
    for (let i = offset; i < samples.length; i++)
      peak = Math.max(peak, Math.abs(cleanSample(samples[i])));
    const waveform = new Array<number>(128);
    for (let i = 0; i < waveform.length; i++) {
      const index = offset + Math.floor((i * length) / waveform.length);
      waveform[i] = cleanSample(samples[index]) / peak;
    }
    return waveform;
  }
  if (length === 1) return Array(32).fill(0) as number[];
  if (spectrumPlan?.length !== length || spectrumPlan.rate !== rate) {
    spectrumPlan = {
      length,
      rate,
      window: Float64Array.from(
        { length },
        (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (length - 1))
      ),
      coefficients: Float64Array.from({ length: 32 }, (_, i) => {
        const frequency = 55 * (Math.min(5000, rate * 0.45) / 55) ** (i / 31);
        return 2 * Math.cos((2 * Math.PI * frequency) / rate);
      }),
      samples: new Array<number>(length)
    };
  }
  const { samples: windowed, window, coefficients } = spectrumPlan;
  for (let i = 0; i < length; i++)
    windowed[i] = cleanSample(samples[offset + i]) * window[i];
  // The independent Goertzel recurrences can share each windowed sample read.
  const levels: number[] = [];
  for (let band = 0; band < coefficients.length; band += 4) {
    const first = coefficients[band];
    const second = coefficients[band + 1];
    const third = coefficients[band + 2];
    const fourth = coefficients[band + 3];
    let previousA = 0;
    let beforeA = 0;
    let previousB = 0;
    let beforeB = 0;
    let previousC = 0;
    let beforeC = 0;
    let previousD = 0;
    let beforeD = 0;
    for (let j = 0; j < length; j++) {
      const sample = windowed[j];
      const nextA = sample + first * previousA - beforeA;
      const nextB = sample + second * previousB - beforeB;
      const nextC = sample + third * previousC - beforeC;
      const nextD = sample + fourth * previousD - beforeD;
      beforeA = previousA;
      previousA = nextA;
      beforeB = previousB;
      previousB = nextB;
      beforeC = previousC;
      previousC = nextC;
      beforeD = previousD;
      previousD = nextD;
    }
    levels.push(
      spectrumLevel(previousA, beforeA, first, length),
      spectrumLevel(previousB, beforeB, second, length),
      spectrumLevel(previousC, beforeC, third, length),
      spectrumLevel(previousD, beforeD, fourth, length)
    );
  }
  return levels;
}

function spectrumLevel(
  previous: number,
  before: number,
  coefficient: number,
  length: number
) {
  const power = Math.max(
    0,
    previous ** 2 + before ** 2 - coefficient * previous * before
  );
  const amplitude = (4 * Math.sqrt(power)) / length;
  return Math.max(
    0,
    Math.min(1, (20 * Math.log10(Math.max(0.00001, amplitude)) + 70) / 70)
  );
}
