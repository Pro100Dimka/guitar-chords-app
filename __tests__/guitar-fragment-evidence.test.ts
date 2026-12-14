import { recordedGuitarScore } from "../src/components/recorded-guitar-tablature";

test.each([13, 35])(
  "an upper ringing string uses physical attack evidence %i to distinguish a split from a repluck",
  (pluck) => {
    const noteEvents = [
      { start: 0.5, end: 0.9, midi: 40, onsetEvidence: 0.9 },
      { start: 1, end: 1.24, midi: 58, onsetEvidence: 0.84 },
      { start: 1.24, end: 1.7, midi: 58, onsetEvidence: 0.55 },
      { start: 1.24, end: 1.52, midi: 65, onsetEvidence: 0.9 },
      { start: 1.7, end: 1.94, midi: 58, onsetEvidence: 0.84 },
      { start: 2.2, end: 2.5, midi: 64, onsetEvidence: 0.85 }
    ].map((n) => ({ ...n, noteEvidence: 0.8 }));
    const transients = noteEvents.map((n) => n.start);
    const view = {
      noteEventsVersion: 1,
      noteEvents: noteEvents.map((n) => ({ ...n })),
      transients
    };
    const heldView = {
      ...view,
      noteEvents: noteEvents
        .filter((n) => !(n.start === 1.24 && n.midi === 58))
        .map((n) =>
          n.start === 1 && n.midi === 58 ? { ...n, end: 1.7 } : { ...n }
        )
    };
    const raw = {
      tempo: 120,
      duration: 3,
      noteEventsVersion: 1,
      noteEvents,
      transients,
      rhythmGrid: {
        bars: [
          { numerator: 3, denominator: 4, beats: [0, 0.5, 1, 1.5] },
          { numerator: 3, denominator: 4, beats: [1.5, 2, 2.5, 3] }
        ]
      },
      stereoNoteEvidence: view,
      filteredStereoNoteEvidence: heldView,
      sourceEvidence: {
        version: 1,
        masks: noteEvents.map((n) => [
          85,
          n.start === 1.24 && n.midi === 58 ? pluck : n.midi === 58 ? 23 : 65,
          0,
          0
        ])
      },
      separation: {
        version: 1,
        route: 3,
        events: noteEvents.map(() => [0, 0, 0, 95, 0, 5, 60])
      }
    };
    const stages: { stage: string; value: any }[] = [];
    recordedGuitarScore(raw, 3, [], undefined, (stage, value) => {
      stages.push({ stage, value: JSON.parse(JSON.stringify(value ?? null)) });
    });
    const accepted = stages.find((s) => s.stage === "accepted-events")!.value
      .events;
    const playable = stages.find((s) => s.stage === "playable-events")!.value
      .events;
    expect(accepted.filter((n: any) => n.midi === 58)).toHaveLength(3);
    expect(playable.filter((n: any) => n.midi === 58)).toHaveLength(
      pluck === 13 ? 2 : 3
    );
    expect(
      playable.filter((n: any) => n.midi === 58).map((n: any) => n.start)
    ).toEqual(pluck === 13 ? [1, 1.7] : [1, 1.24, 1.7]);
    if (pluck === 13)
      expect(playable.find((n: any) => n.midi === 58)!.end).toBe(1.7);
  }
);
