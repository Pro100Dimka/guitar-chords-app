export interface TimedRhythmPart {
  start: number;
  end: number;
  pattern: string;
  meter: number;
  division: number;
  phase?: number;
}

/** Keep the pulse independent of the spacing between detected chords. */
export function timedRhythmSlots(
  parts: readonly TimedRhythmPart[],
  chordStarts: readonly number[],
  beat: number,
  strokeGap = 0
) {
  const slots: {
    time: number;
    chordIndex: number;
    position: number;
    pattern: string;
    hit: string;
  }[] = [];
  let activeChord = -1;
  for (const part of parts) {
    if (!part.pattern) continue;
    const measure = part.meter * part.division;
    const pattern = part.pattern.padEnd(
      Math.ceil(part.pattern.length / measure) * measure,
      "-"
    );
    const step = beat / part.division;
    const phase = part.phase ?? part.start;
    for (
      let stepIndex = Math.max(
        0,
        Math.ceil((part.start - phase) / step - 1e-8)
      );
      phase + stepIndex * step < part.end - 1e-8;
      stepIndex++
    ) {
      const time = phase + stepIndex * step;
      const position = stepIndex % pattern.length;
      const hit = pattern[position];
      // Round a detected change to the nearest subdivision, without
      // lengthening or shortening any of the subdivisions themselves.
      const limit = Math.min(time + step / 2, part.end - 1e-8);
      while (
        activeChord + 1 < chordStarts.length &&
        chordStarts[activeChord + 1] <= limit
      )
        activeChord++;
      if (/[DUX]/.test(hit) && time < part.end && part.end - time < strokeGap)
        continue;
      slots.push({ time, chordIndex: activeChord, position, pattern, hit });
      if (slots.length >= 16000) return slots;
    }
  }
  return slots;
}
