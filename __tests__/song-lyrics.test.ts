import {
  decodeLyricWords,
  lyricChordContent
} from "../src/components/song-lyrics";
import { songChordSequence } from "../src/screens/song/chords";

const segments = [
  { start: 0, end: 2, chord: "Am", confidence: 0.8 },
  { start: 2, end: 4, chord: "G", confidence: 0.8 },
  { start: 4, end: 6, chord: "N", confidence: 0 }
];
test("joins words at chord changes and preserves lyrics over unknown chords", () => {
  const words = decodeLyricWords(
    [
      { word: "One", start: 0.5, end: 1 },
      { word: "two", start: 2, end: 2.5 },
      { word: "three", start: 4.5, end: 5 }
    ],
    6
  );
  expect(lyricChordContent(segments, words, 0, 6)).toBe(
    "[Am]One [G]two\nthree"
  );
});
test("does not duplicate boundary words between accompaniment sections", () => {
  const words = decodeLyricWords([{ word: "Boundary", start: 2, end: 2.5 }], 6);
  expect(lyricChordContent(segments, words, 0, 2)).toBe("[Am]");
  expect(lyricChordContent(segments, words, 2, 6)).toBe("[G]Boundary");
});
test("keeps reference line breaks before a chord even without a pause", () => {
  expect(lyricChordContent(segments, [
    { word: "First", start: 1.7, end: 2 },
    { word: "Second", start: 2, end: 2.4, lineStart: true }
  ], 0, 6)).toBe("[Am]First\n[G]Second");
});
test("puts a chord in a short breath above the incoming reference line", () => {
  const words = [
    { word: "First", start: 1, end: 1.8 },
    { word: "Second", start: 2.35, end: 2.6, lineStart: true as const }
  ];
  expect(lyricChordContent(segments, words, 0, 6)).toBe("[Am]First\n[G]Second");
  words[1] = { ...words[1], start: 3, end: 3.4 };
  expect(lyricChordContent(segments, words, 0, 6)).toBe("[Am]First [G]\nSecond");
});
test("keeps instrumental chord changes without inventing lyrics", () => {
  expect(lyricChordContent(segments, [], 0, 6)).toBe("[Am][G]");
});
test("preserves reference lines across pauses and ignores chord markup when wrapping raw lyrics", () => {
  const sameLine = Array.from({ length: 10 }, (_, index) => ({
    word: "wordword",
    start: index / 2,
    end: index / 2 + 0.2
  }));
  const chords = sameLine.map(({ start }, index) => ({
    start,
    end: start + 0.5,
    chord: index % 2 ? "F#m7" : "Am",
    confidence: 0.9
  }));
  expect(
    lyricChordContent(
      chords,
      [
        { ...sameLine[0], lineStart: true },
        ...sameLine.slice(1),
        { word: "Next", start: 7, end: 7.3, lineStart: true }
      ],
      0,
      8
    ).split("\n")
  ).toHaveLength(2);
  const raw = lyricChordContent(chords, sameLine.slice(0, 8), 0, 8);
  expect(raw).not.toContain("\n");
  expect(lyricChordContent(chords, sameLine, 0, 8).split("\n")[1]).toBe(
    "[F#m7]wordword"
  );
});
test("keeps raw words but prevents imported text from becoming directives", () => {
  const words = decodeLyricWords(
    [{ word: "{start_of_verse:X}[C]\nhello", start: 1, end: 1.5 }],
    6
  );
  expect(words[0].word).toContain("{start_of_verse");
  expect(lyricChordContent([], words, 0, 6)).toBe("start_of_verse:XC hello");
});
test.each([
  null,
  {},
  [{ word: "x", start: NaN, end: 1 }],
  [{ word: "x", start: 1, end: Infinity }],
  [{ word: "x", start: 2, end: 1 }],
  [{ word: "x", start: 0, end: 8 }],
  [{ word: "x", start: -1, end: 1 }],
  [{ word: "", start: 0, end: 1 }]
])("rejects malformed transcript %p", (value) => {
  expect(() => decodeLyricWords(value, 6)).toThrow("InvalidLyrics");
});
test("orders overlapping decoder windows without modifying caller data", () => {
  const raw = [
    { word: "later", start: 2, end: 3 },
    { word: "first", start: 1, end: 2.1 }
  ];
  expect(decodeLyricWords(raw, 6).map((w) => w.word)).toEqual([
    "first",
    "later"
  ]);
  expect(raw[0].word).toBe("later");
});

test("keeps a slightly late chord on the syllable that has already started", () => {
  expect(
    lyricChordContent(
      [{ start: 1.03, end: 3, chord: "Am", confidence: 0.8 }],
      [
        { word: "Onset", start: 1, end: 1.4 },
        { word: "next", start: 2, end: 2.3 }
      ],
      0,
      3
    )
  ).toBe("[Am]Onset next");
});

test("preserves lyric and chord order when recognition windows overlap", () => {
  const content = lyricChordContent(
    [
      { start: 0, end: 1.11, chord: "Am", confidence: 0.9 },
      { start: 1.11, end: 3, chord: "G", confidence: 0.9 }
    ],
    [
      { word: "до", start: 0.7, end: 0.9 },
      { word: "кінця", start: 1, end: 1.1 },
      { word: "Далі", start: 0.96, end: 1.35, lineStart: true },
      { word: "співаю", start: 1.5, end: 2 }
    ],
    0,
    3
  );
  expect(content.replace(/\[[^\]]+\]/g, "")).toBe("до кінця\nДалі співаю");
  expect(songChordSequence(content)).toEqual(["Am", "G"]);
});

test("does not split a long boundary-stamped first word for the initial chord", () => {
  const words = [
    { word: "Пришла", start: 0, end: 1.54 },
    { word: "пора", start: 1.54, end: 1.86 }
  ];
  const first = { start: 0.16, end: 3, chord: "Cm", confidence: 0.8 };
  expect(lyricChordContent([first], words, 0, 3)).toBe("[Cm]Пришла пора");
  expect(lyricChordContent([{ ...first, start: 0.7 }], words, 0, 3)).toBe(
    "При[Cm]шла пора"
  );
});

test("keeps a mid-word change inside the original word and preserves playback order", () => {
  const content = lyricChordContent(
    [
      { start: 0, end: 1.5, chord: "Am", confidence: 0.9 },
      { start: 1.5, end: 1.75, chord: "G", confidence: 0.9 },
      { start: 1.75, end: 3, chord: "C", confidence: 0.9 }
    ],
    [
      { word: "самостоятельно", start: 1, end: 2 },
      { word: "играю", start: 2, end: 2.5 }
    ],
    0,
    3
  );
  expect(content).toBe("[Am]самосто[G]ятел[C]ьно играю");
  expect(content.replace(/\[[^\]]+\]/g, "")).toBe("самостоятельно играю");
  expect(songChordSequence(content)).toEqual(["Am", "G", "C"]);
});

test("keeps an estimated word intact without pulling a later chord before its onset", () => {
  const content = lyricChordContent(
    [
      { start: 0, end: 1.14, chord: "Gm", confidence: 0.9 },
      { start: 1.14, end: 3, chord: "F", confidence: 0.9 }
    ],
    [
      { word: "За", start: 1, end: 1.32, timingEstimated: true },
      { word: "дуже", start: 1.32, end: 1.7, timingEstimated: true }
    ],
    0,
    3
  );
  expect(content).toBe("[Gm]За [F]дуже");
});

test.each(["windows-1251", "windows-1252", "latin1-bytes"])(
  "restores Russian and Ukrainian text misread as %s without moving timestamps",
  (encoding) => {
    const { TextDecoder, TextEncoder } = require("@sinonjs/text-encoding");
    const original = [
      "Привіт",
      "Україна",
      "ґанок",
      "поёт",
      "съешь",
      "rock-н-ролл"
    ];
    const broken = original.map((word) => {
      const bytes: Uint8Array = new TextEncoder().encode(word);
      return encoding === "latin1-bytes"
        ? String.fromCharCode(...bytes)
        : new TextDecoder(encoding).decode(bytes);
    });
    expect(
      decodeLyricWords(
        broken.map((word, index) => ({
          word,
          start: index,
          end: index + 0.5
        })),
        8
      )
    ).toEqual(
      original.map((word, index) => ({
        word,
        start: index,
        end: index + 0.5
      }))
    );
  }
);

test("preserves genuine mixed-language lyrics and retains words around corrupt bytes", () => {
  const words = [
    "Росла",
    "сосна",
    "Сонце",
    "її",
    "rock-н-ролл",
    "možná",
    "�",
    "після"
  ];
  expect(
    decodeLyricWords(
      words.map((word, index) => ({
        word,
        start: index,
        end: index + 0.5
      })),
      9
    ).map((word) => word.word)
  ).toEqual(words.filter((word) => word !== "�"));
});
