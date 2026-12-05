import {
  decodeLyricWords,
  lyricChordContent
} from "../src/components/song-lyrics";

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
test("keeps instrumental chord changes without inventing lyrics", () => {
  expect(lyricChordContent(segments, [], 0, 6)).toBe("[Am][G]");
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
      [{ start: 1.09, end: 3, chord: "Am", confidence: 0.8 }],
      [
        { word: "Onset", start: 1, end: 1.4 },
        { word: "next", start: 2, end: 2.3 }
      ],
      0,
      3
    )
  ).toBe("[Am]Onset next");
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
