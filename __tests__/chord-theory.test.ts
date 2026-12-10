import {
  diatonicTriads,
  theoryChordDraft,
  type TheoryChord
} from "../src/components/chord-theory";
const chord = (name: string, confidence = 0.45, start = 0): TheoryChord => ({
  start,
  end: start + 3,
  chord: name,
  confidence
});
test("triads are derived from scale intervals in every major and minor key", () => {
  const names = [
    "C",
    "C#",
    "D",
    "D#",
    "E",
    "F",
    "F#",
    "G",
    "G#",
    "A",
    "A#",
    "B"
  ];
  names.forEach((root, i) => {
    expect(diatonicTriads(root).get(i)).toBe(root);
    expect(diatonicTriads(root + "m").get(i)).toBe(root + "m");
    expect(diatonicTriads(root).get((i + 2) % 12)).toBe(
      names[(i + 2) % 12] + "m"
    );
    expect(diatonicTriads(root + "m").get((i + 5) % 12)).toBe(
      names[(i + 5) % 12] + "m"
    );
  });
  expect(diatonicTriads("E#").size).toBe(0);
  expect(diatonicTriads(null).size).toBe(0);
});
test("contextual chord estimates retain their original labels and do not mutate source data", () => {
  const input = [
    chord("Dm7", 0.45, 0),
    chord("Dm", 0.5, 3),
    chord("D5", 0.48, 6)
  ];
  const original = JSON.stringify(input);
  const output = theoryChordDraft(input, "Am");
  expect(output.map((s) => s.chord)).toEqual(["Dm7", "Dm", "Dm"]);
  expect(output[0]).toEqual(input[0]);
  expect(output[2]).toMatchObject({
    observedChord: "D5",
    theoryAdjusted: true,
    confidence: 0.45
  });
  expect(JSON.stringify(input)).toBe(original);
});
test("an isolated power chord, strong suspensions and borrowed harmonies remain unchanged", () => {
  expect(theoryChordDraft([chord("E5")], "Am")[0].chord).toBe("E5");
  const input = [
    chord("Am", 0.5),
    chord("Am", 0.5),
    chord("Asus4", 0.8),
    chord("E7", 0.4),
    chord("Fm", 0.4),
    chord("Bdim", 0.4)
  ];
  expect(theoryChordDraft(input, "Am").map((s) => s.chord)).toEqual(
    input.map((s) => s.chord)
  );
});
test("conflicting third evidence prevents a theory replacement", () => {
  const input = [chord("Am"), chord("Am"), chord("A"), chord("A5")];
  expect(theoryChordDraft(input, "Am")[3].chord).toBe("A5");
  expect(theoryChordDraft(input, null)).toBe(input);
});

test("a weak isolated alteration needs repeated support while diatonic diminished chords stay intact", () => {
  const input = [
    chord("Am", 0.5),
    chord("Am", 0.5),
    chord("Adim", 0.28),
    chord("Adim", 0.8),
    chord("Bdim", 0.28)
  ];
  const output = theoryChordDraft(input, "Am");
  expect(output[2]).toMatchObject({
    chord: "Am",
    observedChord: "Adim",
    theoryAdjusted: true,
    confidence: 0.28
  });
  expect(output[3].chord).toBe("Adim");
  expect(output[4].chord).toBe("Bdim");
});
