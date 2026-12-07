/** Index the score once so each playhead update or seek can find its lyric line. */
export function scorePlaybackCursor(
  chords: readonly { tick: number }[],
  lines: readonly number[],
  endTick: number
) {
  if (!chords.length) return;
  const spans = new Map<number, { start: number; end: number }>();
  if (lines.length === chords.length) {
    lines.forEach((line, index) => {
      const end = chords[index + 1]?.tick ?? endTick;
      const span = spans.get(line);
      if (span) span.end = end;
      else spans.set(line, { start: chords[index].tick, end });
    });
  }
  const progress = (tick: number, start: number, end: number) =>
    Math.min(0.99999, Math.max(0, (tick - start) / (end - start)));
  return (tick: number) => {
    let low = 0,
      high = chords.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (chords[middle].tick <= tick) low = middle + 1;
      else high = middle;
    }
    const index = Math.max(0, low - 1);
    const span = spans.get(lines[index]);
    return [
      index +
        progress(tick, chords[index].tick, chords[index + 1]?.tick ?? endTick),
      span ? progress(tick, span.start, span.end) : undefined
    ] as const;
  };
}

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
