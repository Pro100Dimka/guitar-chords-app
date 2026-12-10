import {
  inferSongAccompaniment,
  inferSongAccompanimentAsync
} from "../src/components/song-accompaniment";

function fixture(firstTempo: number, secondTempo: number) {
  const bars = [];
  const noteEvents = [];
  let time = 0.375;
  let boundary = 0;
  for (let i = 0; i < 9; i++) {
    const tempo = i < 5 ? firstTempo : secondTempo;
    const numerator = i < 5 ? 3 : 4;
    if (i === 5) boundary = time;
    const beats = [time];
    for (let b = 0; b < (i === 0 ? 1 : numerator); b++) {
      for (let j = 0; j < 2; j++) {
        for (const midi of [45, 52, 60]) {
          noteEvents.push({
            midi,
            start: time,
            end: time + 0.07,
            noteEvidence: 0.95,
            onsetEvidence: 0.95
          });
        }
        time += 30 / tempo;
      }
      beats.push(time);
    }
    bars.push({
      numerator,
      denominator: 4,
      beats,
      ...(i === 0 ? { pickup: true } : {})
    });
  }
  const raw = {
    tempo: firstTempo,
    rhythmGrid: { bars },
    noteEvents,
    noteEventsVersion: 1,
    segments: [{ start: 0, end: time, chord: "Am", confidence: 0.95 }]
  };
  return { raw, duration: time, boundary };
}

test("keeps an opening pickup and real bar changes in the pattern matcher", async () => {
  const { raw, duration, boundary } = fixture(115.3, 168.5);
  const actual = inferSongAccompaniment(raw, duration);
  expect(actual?.sections.map(({ start, end }) => [start, end])).toEqual([
    [0.375, boundary],
    [boundary, duration]
  ]);
  expect(await inferSongAccompanimentAsync(raw, duration, () => false)).toEqual(
    actual
  );
});

test.each([30, 225, 300])(
  "accepts measured %i BPM only with a valid grid",
  (bpm) => {
    const { raw, duration } = fixture(bpm, bpm);
    expect(inferSongAccompaniment(raw, duration)?.tempo).toBe(bpm);
    expect(
      inferSongAccompaniment({ ...raw, rhythmGrid: { bars: [] } }, duration)
    ).toBeUndefined();
  }
);

test("silent padding after the final grid edge keeps the measured pattern windows", () => {
  const { raw, duration } = fixture(225, 188);
  expect(inferSongAccompaniment(raw, duration + 8)).toEqual(
    inferSongAccompaniment(raw, duration)
  );
});
