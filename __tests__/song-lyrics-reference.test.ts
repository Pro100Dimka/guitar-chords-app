import {
  completeLyricsFromReferences,
  completeLyricsFromReferencesAsync,
  lyricSearchIdentity,
  openingTimingClipStart,
  reanchorEstimatedLyricPrefix,
  refineOpeningBoundaryWord,
  refineEstimatedLyricTiming
} from "../src/components/song-lyrics-reference";

test("long lyric alignment releases the event loop and can be cancelled between rows", async () => {
  const words = Array.from({ length: 480 }, (_, index) => ({
    word: ["венец", "вітер", "sun", "雨"][index % 4],
    start: index / 4,
    end: (index + 1) / 4
  }));
  const reference = [
    { content: words.map(({ word }) => word).join(" "), duration: 120 }
  ];
  const controller = new AbortController();
  jest.useFakeTimers();
  let clock = 0;
  const now = jest.spyOn(Date, "now").mockImplementation(() => ++clock);
  try {
    const running = completeLyricsFromReferencesAsync(
      words,
      reference,
      120,
      controller.signal
    );
    expect(jest.getTimerCount()).toBeGreaterThan(0);
    controller.abort();
    await expect(running).rejects.toMatchObject({ name: "AbortError" });
    expect(jest.getTimerCount()).toBe(0);
  } finally {
    now.mockRestore();
    jest.useRealTimers();
  }
  await expect(
    completeLyricsFromReferencesAsync(words, reference, 120)
  ).resolves.toEqual(completeLyricsFromReferences(words, reference, 120));
});

test("realigns a phrase late in the song without moving adjacent measured words", () => {
  const words = [
    { word: "раньше", start: 45, end: 45.4 },
    { word: "новая", start: 46, end: 46.3, timingEstimated: true as const },
    { word: "строка", start: 46.3, end: 46.6, timingEstimated: true as const },
    { word: "звучит", start: 46.6, end: 46.9, timingEstimated: true as const },
    { word: "снова", start: 51, end: 51.4 }
  ];
  const evidence = words.slice(1, 4).map(({ word }, index) => ({
    word,
    start: 48 + index * 0.3,
    end: 48.25 + index * 0.3
  }));
  const fixed = reanchorEstimatedLyricPrefix(words, evidence, 47);
  expect(fixed.map(({ start }) => start)).toEqual([45, 48, 48.3, 48.6, 51]);
  expect(fixed[0]).toBe(words[0]);
  expect(fixed[4]).toBe(words[4]);
});

test("repairs a long word pinned to the transcription window with a matching short clip", () => {
  const words = [
    { word: "Вже", start: 30, end: 34.7 },
    { word: "надворі", start: 34.7, end: 35.2 },
    { word: "світає", start: 35.2, end: 36 }
  ];
  const sameOpening = [{ ...words[0], start: 34 }, ...words.slice(1)];
  expect(openingTimingClipStart(words)).toBe(34);
  expect(refineOpeningBoundaryWord(words, sameOpening)).toEqual(sameOpening);
  expect(
    refineOpeningBoundaryWord(words, [
      ...sameOpening.slice(0, 2),
      { ...sameOpening[2], word: "темніє" }
    ])
  ).toBe(words);
});

test("moves a delayed phrase even when its estimated words block one another", () => {
  const evidence = ["тихий", "вечір", "настає"].map((word, index) => ({
    word,
    start: 2 + index * 0.3,
    end: 2.2 + index * 0.3
  }));
  const estimated = evidence.map((word) => ({
    ...word,
    start: word.start - 0.6,
    end: word.end - 0.6,
    timingEstimated: true as const
  }));
  expect(refineEstimatedLyricTiming(estimated, evidence)).toEqual(evidence);
});

test("uses a short clip with one skipped word without renumbering the phrase", () => {
  const words = [
    { word: "Тихий", start: 1, end: 1.28 },
    { word: "вечір", start: 1.3, end: 1.5, timingEstimated: true as const },
    { word: "вже", start: 1.8, end: 1.95 },
    { word: "настає", start: 2, end: 2.2 }
  ];
  const heardWord = { word: "вечір", start: 1.55, end: 1.72 };
  const clip = [words[0], heardWord, words[3]];
  expect(refineEstimatedLyricTiming(words, clip)).toEqual([
    words[0],
    heardWord,
    words[2],
    words[3]
  ]);
  expect(refineEstimatedLyricTiming(words, clip, [], [1.57])).toEqual(words);
});

test("a clip that omits the opening cannot drag the first line forward", () => {
  const words = ["ранок", "почався", "тихо", "і", "місто", "прокинулось"].map(
    (word, index) => ({
      word,
      start: 1 + index * 0.4,
      end: 1.4 + index * 0.4,
      timingEstimated: true as const
    })
  );
  const clip = words.slice(3).map(({ word }, index) => ({
    word,
    start: 7 + index * 0.4,
    end: 7.3 + index * 0.4
  }));
  expect(reanchorEstimatedLyricPrefix(words, clip)).toEqual([
    ...words.slice(0, 3),
    ...clip
  ]);
});

const lines = [
  "Я повернуся додому коли стихне дощ",
  "На старій зупинці світло ще горить",
  "Ми залишили вікно відчиненим до світанку",
  "І останній трамвай мовчки їде далі"
];
const words = lines.join(" ").split(" ");
const transcript = words
  .map((word, index) => ({ word, start: 5 + index, end: 5.5 + index }))
  .filter(({ word }) => !["Я", "зупинці", "відчиненим", "далі"].includes(word));

test("restores missing words in sequence and preserves recognized timestamps", () => {
  const content = lines
    .map((line, index) => `[Куплет ${index + 1}]:Am G\n[Am]${line}`)
    .join("\n");
  const result = completeLyricsFromReferences(
    transcript,
    [{ content, duration: 40 }],
    40
  );
  expect(result.map(({ word }) => word)).toEqual(words);
  expect(result).toEqual(
    expect.arrayContaining(
      transcript.map((word) => expect.objectContaining(word))
    )
  );
  expect(
    result.filter((word) => word.lineStart).map(({ word }) => word)
  ).toEqual(["На", "Ми", "І"]);
  expect(
    result.every(({ start }, index) => start >= (result[index - 1]?.start ?? 0))
  ).toBe(true);
});

test("leaves the recording alone when the reference does not match", () => {
  expect(
    completeLyricsFromReferences(
      transcript,
      [
        { content: words.join(" "), duration: 55 },
        { content: "Край ріки ростуть дерева ".repeat(20), duration: 40 }
      ],
      40
    )
  ).toBe(transcript);
});

test("a lone false early anchor cannot compress an entire opening phrase", () => {
  const content = words.join(" ");
  const later = words.slice(8).map((word, index) => ({
    word,
    start: 10 + index,
    end: 10.4 + index
  }));
  const result = completeLyricsFromReferences(
    [{ word: words[7], start: 0.15, end: 0.4 }, ...later],
    [{ content, duration: 40 }],
    40
  );
  expect(result[7].start).toBeGreaterThan(5);
  expect(result[7].timingEstimated).toBe(true);
  expect(result.slice(8)).toEqual(later);
  const first = { word: words[0], start: 0, end: 0.5 };
  const mixed = completeLyricsFromReferences(
    [first, { word: words[7], start: 0.15, end: 0.4 }, ...later],
    [{ content: words.join(" "), duration: 40 }],
    40
  );
  expect(mixed[0]).toEqual(first);
  expect(mixed[7].start).toBeGreaterThan(5);
  expect(mixed[7].timingEstimated).toBe(true);
});

test("a unique measured opening phrase can repair a drift larger than 1.5 seconds", () => {
  const opening = [
    { word: "Ранком", start: 1, end: 1.2, timingEstimated: true as const },
    { word: "відчиню", start: 1.2, end: 1.4, timingEstimated: true as const },
    { word: "вікно", start: 1.4, end: 1.6, timingEstimated: true as const },
    { word: "пізніше", start: 9, end: 9.4 }
  ];
  const recording = opening.slice(0, 3).map(({ word }, index) => ({
    word,
    start: 4 + index * 0.3,
    end: 4.2 + index * 0.3
  }));
  expect(reanchorEstimatedLyricPrefix(opening, recording)).toEqual([
    ...recording,
    opening[3]
  ]);
  expect(
    reanchorEstimatedLyricPrefix(
      [...opening.slice(0, 3), ...opening],
      recording
    )
  ).toEqual([...opening.slice(0, 3), ...opening]);
  const measured = { ...recording[0], end: 4.28 };
  expect(
    reanchorEstimatedLyricPrefix([measured, ...opening.slice(1)], recording)
  ).toEqual([measured, ...recording.slice(1), opening[3]]);
});

test("retains short spoken variants and expands percentages confirmed by the audio", () => {
  const recording = [
    ...words,
    "Він",
    "готовий",
    "на",
    "сто",
    "відсотків",
    "сьогодні"
  ].map((word, index) => ({ word, start: index, end: index + 0.5 }));
  const content = [
    "Intro: E G A D }x4",
    ...lines,
    "Він готовай на 100% сьогодні"
  ].join("\n");
  expect(
    completeLyricsFromReferences(recording, [{ content, duration: 40 }], 40)
  ).toMatchObject(recording);
});

test("moves an estimated word across a chord boundary when a second recording window matches its context", () => {
  const words = [
    { word: "За", start: 1, end: 1.2 },
    { word: "дуже", start: 1.28, end: 1.55, timingEstimated: true as const },
    { word: "і", start: 1.8, end: 1.92 }
  ];
  const evidence = [
    words[0],
    { word: "дуже", start: 1.55, end: 1.77 },
    words[2]
  ];
  expect(refineEstimatedLyricTiming(words, evidence)).toEqual(evidence);
  expect(refineEstimatedLyricTiming(words, [evidence[1]])).toEqual(words);
  expect(refineEstimatedLyricTiming(words, [...evidence, ...evidence])).toEqual(
    words
  );
});

test("keeps an estimated placement when either timing lands on the chord boundary", () => {
  const words = [
    { word: "За", start: 1, end: 1.2 },
    { word: "дуже", start: 1.28, end: 1.55, timingEstimated: true as const },
    { word: "і", start: 1.8, end: 1.92 }
  ];
  const evidence = [
    words[0],
    { word: "дуже", start: 1.55, end: 1.77 },
    words[2]
  ];
  const secondPass = [{ word: "дуже", start: 1.4, end: 1.65 }];
  expect(
    refineEstimatedLyricTiming(words, evidence, secondPass, [1.42])
  ).toEqual(words);
  expect(refineEstimatedLyricTiming(words, evidence, [], [1.53])).toEqual(
    words
  );
  expect(
    refineEstimatedLyricTiming(
      words,
      evidence,
      [{ word: "дуже", start: 1.61, end: 1.79 }],
      [1.51]
    )
  ).toEqual(evidence);
});

test("keeps the end of a lyric line before a long instrumental gap", () => {
  const reference = [
    ...lines,
    "Пісня звучить до кінця",
    "Далі лунає інша мелодія"
  ];
  const missing = new Set(["до", "кінця"]);
  const audio = reference.flatMap((line, lineIndex) =>
    line.split(" ").flatMap((word, index) => {
      if (lineIndex === 4 && missing.has(word)) return [];
      const start = (lineIndex === 5 ? 60 : lineIndex * 8) + index;
      return [{ word, start, end: start + 0.4 }];
    })
  );
  const result = completeLyricsFromReferences(
    audio,
    [{ content: reference.join("\n"), duration: 70 }],
    70
  );
  expect(result.map(({ word }) => word)).toEqual(
    reference.join(" ").split(" ")
  );
  expect(result.find(({ word }) => word === "кінця")?.end).toBeLessThan(35);
  expect(result.find(({ word }) => word === "Далі")?.start).toBe(60);
});

test("does not move a line past a continuous misrecognized vocal phrase", () => {
  const prefix = lines.join(" ").split(" ");
  const audio = prefix.map((word, index) => ({
    word,
    start: index,
    end: index + 0.35
  }));
  audio.push(
    { word: "музика", start: 28, end: 29 },
    { word: "замовкла", start: 29, end: 30.4 },
    { word: "високо", start: 30.4, end: 31.9 },
    { word: "зорі", start: 32, end: 32.4 },
    { word: "встають", start: 32.4, end: 33 }
  );
  const result = completeLyricsFromReferences(
    audio,
    [
      {
        content: [...lines, "музика", "Тихо світять зорі встають"].join("\n"),
        duration: 40
      }
    ],
    40
  );
  expect(result[prefix.length + 1]).toMatchObject({
    word: "Тихо",
    start: 29,
    timingEstimated: true
  });
});

test("uses the heard interval of a short misheard word before a matching phrase", () => {
  const prefix = lines.join(" ").split(" ");
  const audio = prefix.map((word, index) => ({
    word,
    start: index,
    end: index + 0.35
  }));
  audio.push(
    { word: "він", start: 29, end: 29.3 },
    { word: "на", start: 29.3, end: 29.55 },
    { word: "сто", start: 29.55, end: 29.8 },
    { word: "відсотків", start: 29.8, end: 30.4 }
  );
  const result = completeLyricsFromReferences(
    audio,
    [{ content: [...lines, "твій на сто відсотків"].join("\n"), duration: 40 }],
    40
  );
  expect(result[prefix.length]).toEqual({
    word: "твій",
    start: 29,
    end: 29.3,
    lineStart: true,
    timingEstimated: true
  });
});

test("extracts a lookup artist from a filename with missing or combined metadata", () => {
  expect(lyricSearchIdentity("Мій гурт-Нова пісня", "")).toEqual({
    title: "Нова пісня",
    artist: "Мій гурт"
  });
  expect(lyricSearchIdentity("Ранок - Вечір", "Мій гурт")).toEqual({
    title: "Ранок - Вечір",
    artist: "Мій гурт"
  });
});
