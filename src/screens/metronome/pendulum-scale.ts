import {
  clampBpm,
  MAX_METRONOME_BPM,
  MIN_METRONOME_BPM
} from "../../components/metronome-settings";

// Positions are in pixels along the illustrated pendulum, in its 120 × 393 image.
export const tempoMarks = [
  [MIN_METRONOME_BPM, 30],
  [40, 59],
  [60, 90],
  [80, 121],
  [100, 152],
  [120, 183],
  [144, 214],
  [168, 245],
  [192, 276],
  [208, 307],
  [240, 336],
  [MAX_METRONOME_BPM, 365]
] as const;

function interpolate(value: number, axis: 0 | 1) {
  const output = axis === 0 ? 1 : 0;
  for (let i = 1; i < tempoMarks.length; i++) {
    const previous = tempoMarks[i - 1];
    const next = tempoMarks[i];
    if (value <= next[axis]) {
      const ratio = Math.max(
        0,
        (value - previous[axis]) / (next[axis] - previous[axis])
      );
      return previous[output] + ratio * (next[output] - previous[output]);
    }
  }
  return tempoMarks[tempoMarks.length - 1][output];
}

export const weightPosition = (bpm: number) => interpolate(bpm, 0);
export const tempoAtWeight = (position: number) =>
  clampBpm(interpolate(position, 1));
