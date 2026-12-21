import React from "react";
import { Alert, DeviceEventEmitter } from "react-native";
import { pick } from "@react-native-documents/picker";
import Renderer, { act } from "react-test-renderer";
import { NativeModules, Platform, TextInput } from "react-native";
import {
  cancelLocalSong,
  devChordPreviewURL,
  recognizeDevSong,
  decodeLocalChords,
  localChordDraft,
  localSongChordsSupported,
  recognizeLocalSong,
  recognizeMatchedLocalSong
} from "../src/components/local-song-chords";
import LocalSongChords from "../src/screens/library/local-song-chords";
import MicrophoneStream from "../src/screens/tuner/MicrophoneStream";
import { Action } from "../src/screens/song/tools";
import * as lyricsService from "../src/components/song-lyrics-service";
import * as diagnostics from "../src/components/recognition-diagnostics";
import {
  normalizeSongPreferences,
  usePreferences
} from "../src/components/preferences";
import {
  recordedGuitarScore,
  recordedGuitarTablature
} from "../src/components/recorded-guitar-tablature";
import {
  chordSection,
  parseChordRange
} from "../src/components/offline-chord-section";
import { localSongFragment } from "../src/components/local-song-fragment";
import { TAB_TUNING } from "../src/components/tablature";

jest.mock("react-i18next", () => ({ useTranslation: () => ({ t: String }) }));
jest.mock("../src/screens/tuner/MicrophoneStream", () => ({
  setKeepAwake: jest.fn()
}));
jest.mock("react-native-safe-area-context", () => ({
  SafeAreaView: require("react-native").View,
  useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 })
}));
const selected = {
  token: "owned-token",
  uri: "file:///cache/song.m4a",
  title: "My song",
  artist: "Artist"
};
const result = {
  engine: "chroma-v2",
  duration: 4,
  segments: [
    { start: 0, end: 2, chord: "Am", confidence: 0.8 },
    { start: 2, end: 4, chord: "N", confidence: 0 }
  ],
  notes: { ignored: true },
  tempo: 120
};
const picker = {
  pickSong: jest.fn(),
  matchSongForAnalysis: jest.fn(),
  releaseSong: jest.fn(),
  cancelSelection: jest.fn()
};
const analyzer = { analyzeFile: jest.fn(), cancel: jest.fn() };
test("keeps the on-device stem score, pickup and second guitar through the draft", async () => {
  const note = {
    tick: 24,
    string: 0,
    fret: 3,
    duration: 12,
    attackSeconds: 0.62,
    soundingSeconds: 0.81
  };
  const part = {
    version: 3,
    tempo: 100,
    beatsPerBar: 3,
    beatUnit: 4,
    grid: [
      { tick: 0, numerator: 3, denominator: 4, beats: [0, 0.6], pickup: true },
      { tick: 24, numerator: 3, denominator: 4, beats: [0.6, 1.2, 1.8, 2.4] }
    ],
    notes: [note]
  };
  analyzer.analyzeFile.mockResolvedValue(
    JSON.stringify({
      ...result,
      stemScore: {
        ...part,
        tracks: [{ ...part, notes: [{ ...note, string: 4 }] }]
      }
    })
  );
  const imported = await recognizeLocalSong(jest.fn());
  expect(imported.tempo).toBe(100);
  const draft = localChordDraft(imported, "Untitled");
  expect(JSON.parse(JSON.stringify(draft)).tablature).toMatchObject({
    ...part,
    tracks: [{ notes: [{ ...note, string: 4 }] }]
  });
});
test("imports an isolated rhythm while keeping the original chart and tempo", async () => {
  const duration = 24;
  const segments = [{ start: 0, end: duration, chord: "Am", confidence: 0.8 }];
  const noteEvents = Array.from({ length: 96 }, (_, index) => {
    const start = 0.02 + index * 0.25;
    return [45, 52, 60].map((midi) => ({
      start,
      end: start + 0.08,
      midi,
      noteEvidence: 0.85,
      onsetEvidence: 0.9
    }));
  }).flat();
  analyzer.analyzeFile.mockResolvedValue({
    ...result,
    duration,
    segments,
    guitarEvidence: {
      ...result,
      duration,
      segments,
      tempo: 80,
      noteEventsVersion: 1,
      noteEvents
    }
  });
  const found = await recognizeLocalSong(jest.fn());
  expect(found.segments).toEqual(segments);
  expect(found.accompaniment).toMatchObject({
    tempo: 120,
    sections: [{ start: 0, end: duration, preset: "eighth" }]
  });
  expect(
    localChordDraft(found, "Untitled").rhythm?.rhythmSections
  ).toMatchObject({
    "part 1": { strumPreset: "eighth" }
  });
  const tab = localChordDraft(found, "Untitled").tablature;
  expect(tab?.notes).toHaveLength(288);
  expect(
    tab?.notes.slice(0, 3).map(({ string, fret }) => [string, fret])
  ).toEqual([
    [1, 0],
    [2, 2],
    [4, 1]
  ]);
  for (const note of tab?.notes.slice(0, 3) ?? [])
    expect(note.tick).toBeCloseTo(0.96);
});

test("imports separate guitar evidence on the song timeline", async () => {
  const duration = 8;
  const evidence = (
    midi: number,
    start: number,
    sourceDuration = duration
  ) => ({
    duration: sourceDuration,
    noteEventsVersion: 1,
    noteEvents: [
      { start, end: start + 0.25, midi, noteEvidence: 0.85, onsetEvidence: 0.9 }
    ]
  });
  const raw = {
    ...result,
    ...evidence(48, 1),
    segments: [{ start: 0, end: duration, chord: "N", confidence: 0 }]
  };
  analyzer.analyzeFile.mockResolvedValue({
    ...raw,
    guitarParts: [evidence(40, 1), evidence(64, 1), evidence(45, 2, 9)]
  });
  const found = await recognizeLocalSong(jest.fn());
  const tab = localChordDraft(found, "Untitled").tablature;
  expect(tab?.notes).toEqual([{ tick: 48, string: 0, fret: 0, duration: 12 }]);
  expect(tab?.tracks).toHaveLength(1);
  expect(tab?.tracks?.[0].notes).toEqual([
    { tick: 48, string: 5, fret: 0, duration: 12 }
  ]);

  analyzer.analyzeFile.mockResolvedValue({
    ...raw,
    guitarParts: [evidence(40, 1), evidence(45, 2, 9)]
  });
  const fallback = await recognizeLocalSong(jest.fn());
  expect(fallback.tablature).toEqual(recordedGuitarTablature(raw, duration));
});

test("uses vocal-cleaned notes on the original import timeline", async () => {
  const duration = 8;
  const note = (midi: number) => ({
    start: 1,
    end: 1.25,
    midi,
    noteEvidence: 0.85,
    onsetEvidence: 0.9
  });
  const raw = {
    ...result,
    duration,
    tempo: 120,
    segments: [{ start: 0, end: duration, chord: "N", confidence: 0 }],
    noteEventsVersion: 1,
    noteEvents: [note(45)]
  };
  const cleaned = {
    duration,
    tempo: 160,
    noteEventsVersion: 1,
    noteEvents: [note(40)]
  };
  analyzer.analyzeFile.mockResolvedValue({
    ...raw,
    noteEvidenceWithoutVocals: cleaned
  });
  const imported = await recognizeLocalSong(jest.fn());
  expect(imported.tablature?.tempo).toBe(120);
  expect(imported.tablature?.notes).toEqual([
    { tick: 48, string: 0, fret: 0, duration: 12 }
  ]);

  analyzer.analyzeFile.mockResolvedValue({
    ...raw,
    noteEvidenceWithoutVocals: { ...cleaned, duration: 9 }
  });
  const fallback = await recognizeLocalSong(jest.fn());
  expect(fallback.tablature).toEqual(recordedGuitarTablature(raw, duration));
});

test("writes a muted picking hit when a transient coincides with a joint release", () => {
  const evidence = {
    noteEventsVersion: 1,
    transients: [0.1, 0.6],
    noteEvents: [40, 56, 64].map((midi) => ({
      start: 0.1,
      end: 0.6,
      midi,
      noteEvidence: 0.9,
      onsetEvidence: 0.9
    }))
  };
  const input = {
    ...evidence,
    tempo: 120,
    pannedChannelNoteEvidence: evidence,
    stereoNoteEvidence: evidence
  };
  const accompaniment = {
    tempo: 120,
    sections: [
      {
        start: 0,
        end: 2,
        preset: "pick-four",
        kind: "picking" as const,
        phase: 0.1,
        fit: 0.8
      }
    ]
  };
  const tab = recordedGuitarTablature(input, 2, [], accompaniment);
  expect(tab?.notes.filter(({ accent }) => accent === "dead")).toEqual([
    { string: 0, fret: 0, tick: 28.8, duration: 12, accent: "dead" },
    { string: 3, fret: 1, tick: 28.8, duration: 12, accent: "dead" },
    { string: 5, fret: 0, tick: 28.8, duration: 12, accent: "dead" }
  ]);
  const unconfirmed = recordedGuitarTablature(
    {
      ...input,
      stereoNoteEvidence: { ...evidence, transients: [0.1] },
      pannedChannelNoteEvidence: { ...evidence, transients: [0.1] }
    },
    2,
    [],
    accompaniment
  );
  expect(unconfirmed?.notes.some(({ accent }) => accent === "dead")).toBe(
    false
  );
});

test("uses a guitar part's own release evidence without shifting the other part", () => {
  const duration = 2;
  const first = {
    duration,
    noteEventsVersion: 1,
    transients: [0.1, 0.6],
    noteEvents: [40, 56].map((midi) => ({
      start: 0.1,
      end: 0.6,
      midi,
      noteEvidence: 0.9,
      onsetEvidence: 0.9
    }))
  };
  const second = {
    duration,
    noteEventsVersion: 1,
    noteEvents: [{ ...first.noteEvents[0], start: 1, end: 1.25, midi: 64 }]
  };
  const score = recordedGuitarScore(
    {
      tempo: 120,
      guitarParts: [
        {
          ...first,
          pannedChannelNoteEvidence: first,
          stereoNoteEvidence: first
        },
        second
      ]
    },
    duration,
    [],
    {
      tempo: 120,
      sections: [
        {
          start: 0,
          end: duration,
          preset: "pick-four",
          kind: "picking",
          phase: 0.1,
          fit: 0.8
        }
      ]
    }
  );
  expect(score?.notes.filter(({ accent }) => accent === "dead")).toEqual([
    { string: 0, fret: 0, tick: 28.8, duration: 12, accent: "dead" },
    { string: 3, fret: 1, tick: 28.8, duration: 12, accent: "dead" }
  ]);
  expect(score?.tracks?.[0].notes).toEqual([
    { string: 5, fret: 0, tick: 48, duration: 12 }
  ]);
});

test("writes a regular muted picking bar with exact values and tied held strings", () => {
  const evidence = {
    noteEventsVersion: 1,
    transients: [0, 0.505, 1.505],
    noteEvents: [
      [0.01, 0.52, 40],
      [0.009, 0.52, 56],
      [0.26, 0.514, 52],
      [0.765, 1.514, 43],
      [0.77, 1.509, 59],
      [1.26, 1.51, 55],
      [1.76, 1.999, 57]
    ].map(([start, end, midi]) => ({
      start,
      end,
      midi,
      noteEvidence: 0.9,
      onsetEvidence: 0.9
    }))
  };
  const score = recordedGuitarTablature(
    {
      ...evidence,
      tempo: 120,
      pannedChannelNoteEvidence: evidence,
      stereoNoteEvidence: evidence
    },
    2,
    [],
    {
      tempo: 120,
      sections: [
        {
          start: 0,
          end: 2,
          preset: "pick-four",
          kind: "picking",
          phase: 0,
          fit: 0.8
        }
      ]
    }
  );
  expect(
    score?.notes
      .filter(({ tie }) => tie)
      .map(({ tick, string }) => [tick, string])
  ).toEqual([
    [0, 0],
    [0, 3],
    [36, 0],
    [36, 4]
  ]);
  expect(
    score?.notes.every(
      ({ tick, duration }) =>
        tick % 12 === 0 && (duration === 12 || duration === 24)
    )
  ).toBe(true);
});

test.each([
  [0.74, 0.7, false],
  [0.94, 0.9, true]
])(
  "distinguishes a weak octave shadow from a played octave (%s)",
  (onset, strength, played) => {
    const evidence = {
      noteEventsVersion: 1,
      transients: [0.01, 0.26, 0.505, 1.505],
      noteEvents: [
        [0.01, 0.52, 40],
        [0.009, 0.52, 56],
        [0.26, 0.514, 52],
        [0.765, 1.514, 43],
        [0.77, 1.509, 59],
        [1.26, 1.51, 55],
        [1.76, 1.999, 57]
      ].map(([start, end, midi]) => ({
        start,
        end,
        midi,
        noteEvidence: 0.9,
        onsetEvidence: 0.9
      }))
    };
    evidence.noteEvents.push({
      start: 0.01,
      end: 0.26,
      midi: 52,
      noteEvidence: strength,
      onsetEvidence: onset
    });
    const score = recordedGuitarTablature(
      {
        ...evidence,
        tempo: 120,
        pannedChannelNoteEvidence: evidence,
        stereoNoteEvidence: evidence
      },
      2,
      [],
      {
        tempo: 120,
        sections: [
          {
            start: 0,
            end: 2,
            preset: "pick-four",
            kind: "picking",
            phase: 0,
            fit: 0.8
          }
        ]
      }
    );
    expect(
      score?.notes.some(
        ({ tick, string, fret }) => tick === 0 && string === 2 && fret === 2
      )
    ).toBe(played);
    expect(
      score?.notes.some(
        ({ tick, string, fret }) => tick === 12 && string === 2 && fret === 2
      )
    ).toBe(true);
  }
);

test("preserves a ringing bass through a higher onset but keeps a strong bass reattack", () => {
  const analyze = (bassOnset: number) => {
    const evidence = {
      noteEventsVersion: 1,
      transients: [0.1, 0.6],
      noteEvents: [
        {
          start: 0.1,
          end: 0.6,
          midi: 43,
          noteEvidence: 0.9,
          onsetEvidence: 0.86
        },
        {
          start: 0.6,
          end: 0.85,
          midi: 43,
          noteEvidence: 0.8,
          onsetEvidence: bassOnset
        },
        {
          start: 0.6,
          end: 0.85,
          midi: 55,
          noteEvidence: 0.9,
          onsetEvidence: 0.91
        }
      ]
    };
    return recordedGuitarTablature(
      {
        ...evidence,
        tempo: 120,
        pannedChannelNoteEvidence: evidence,
        stereoNoteEvidence: evidence
      },
      2
    )?.notes.filter(({ string }) => string === 0);
  };
  expect(analyze(0.6)).toEqual([
    { string: 0, fret: 3, tick: 4.8, duration: 36 }
  ]);
  expect(analyze(0.85)).toHaveLength(2);
});

test("starts a consistently delayed opening on the score and keeps its audio time", () => {
  const result = recordedGuitarTablature(
    {
      tempo: 120,
      noteEventsVersion: 1,
      noteEvents: Array.from({ length: 24 }, (_, index) => {
        const start = 0.225 + index / 4;
        return {
          start,
          end: start + 0.125,
          midi: 52,
          noteEvidence: 0.9,
          onsetEvidence: 0.9
        };
      })
    },
    6.25,
    [],
    { tempo: 120, sections: [] }
  );
  expect(result?.audioOffset).toBeCloseTo(0.225);
  expect(result?.notes[0]).toMatchObject({ tick: 0, duration: 6 });
  expect(result?.notes[8]).toMatchObject({ tick: 96, duration: 6 });
});

test("writes rests in complete gaps without cutting a note at a bar line", () => {
  const tab = recordedGuitarTablature(
    {
      tempo: 120,
      noteEventsVersion: 1,
      noteEvents: [
        {
          start: 1.75,
          end: 2.25,
          midi: 52,
          noteEvidence: 0.9,
          onsetEvidence: 0.9
        },
        { start: 2.75, end: 3, midi: 55, noteEvidence: 0.9, onsetEvidence: 0.9 }
      ]
    },
    4
  );
  expect(tab?.notes.map(({ tick, duration }) => [tick, duration])).toEqual([
    [84, 24],
    [132, 12]
  ]);
  expect(tab?.rests).toEqual([
    { tick: 0, duration: 48 },
    { tick: 48, duration: 24 },
    { tick: 72, duration: 12 },
    { tick: 108, duration: 12 },
    { tick: 120, duration: 12 },
    { tick: 144, duration: 48 }
  ]);
});

test("imports measured notes and trailing silence when tempo is unavailable", async () => {
  const { tempo: _tempo, ...withoutTempo } = result;
  analyzer.analyzeFile.mockResolvedValue({
    ...withoutTempo,
    duration: 900,
    segments: [{ start: 0, end: 900, chord: "N", confidence: 0 }],
    noteEventsVersion: 1,
    noteEvents: [
      {
        start: 890.5,
        end: 891,
        midi: 52,
        noteEvidence: 0.85,
        onsetEvidence: 0.9
      }
    ]
  });
  const found = await recognizeLocalSong(jest.fn());
  expect(found.tempo).toBeUndefined();
  expect(found.accompaniment).toBeUndefined();
  const tab = localChordDraft(found, "Untitled").tablature!;
  expect(tab.notes).toHaveLength(1);
  const ticksPerSecond = (tab.tempo * 24) / 60;
  expect(tab.notes[0].tick / ticksPerSecond).toBeCloseTo(890.5, 3);
  expect(tab.notes[0].duration! / ticksPerSecond).toBeCloseTo(0.5, 3);
  expect((tab.barCount! * 96) / ticksPerSecond).toBeGreaterThanOrEqual(900);
});

test("places all simultaneous pitches when one needs a specific string", () => {
  const tab = recordedGuitarTablature(
    {
      tempo: 120,
      noteEventsVersion: 1,
      noteEvents: [64, 84].map((midi) => ({
        start: 1,
        end: 1.5,
        midi,
        noteEvidence: 0.8,
        onsetEvidence: 0.8
      }))
    },
    3
  );
  expect(tab?.notes.map(({ string, fret }) => [string, fret])).toEqual([
    [4, 5],
    [5, 20]
  ]);
});

test("rearticulates a sustained chord and recovers an on-beat attack from stereo", () => {
  const transients = [2, 2.125, 2.25, 2.5, 2.625];
  const tab = recordedGuitarTablature(
    {
      tempo: 120,
      transients: [...transients, 2.56],
      noteEventsVersion: 1,
      filteredStereoNoteEvidence: {
        noteEventsVersion: 1,
        noteEvents: [
          { start: 2.375, midi: 52, noteEvidence: 0.8, onsetEvidence: 0.85 },
          { start: 2.56, midi: 52, noteEvidence: 0.8, onsetEvidence: 0.85 }
        ]
      },
      noteEvents: [
        {
          start: 0.5,
          end: 0.75,
          midi: 40,
          noteEvidence: 0.9,
          onsetEvidence: 0.9
        },
        { start: 2, end: 2.6, midi: 40, noteEvidence: 0.9, onsetEvidence: 0.9 }
      ]
    },
    8,
    [{ start: 0, end: 8, chord: "E", confidence: 0.8 }],
    {
      tempo: 120,
      sections: [
        {
          start: 2,
          end: 8,
          kind: "strum",
          preset: "eighth",
          fit: 0.7,
          phase: 2
        }
      ]
    }
  );
  expect(tab?.notes.filter((note) => note.tick < 96)).toHaveLength(1);
  for (const time of [...transients, 2.375]) {
    expect(tab?.notes.filter((note) => note.tick === time * 48)).toHaveLength(
      6
    );
  }
  expect(tab?.notes).toHaveLength(37);
});

test("does not expand a ringing stereo pitch and unrelated mix onset to a chord", () => {
  const tempo = 120;
  const transients = Array.from({ length: 13 }, (_, index) => 2 + index / 8);
  const pitch = (start: number, end: number, midi: number) => ({
    start,
    end,
    midi,
    noteEvidence: 0.8,
    onsetEvidence: 0.8
  });
  const raw = {
    tempo,
    transients,
    noteEventsVersion: 1,
    noteEvents: [pitch(2, 2.3, 47), pitch(2.24, 2.4, 68)],
    pannedChannelNoteEvidence: {
      transients,
      noteEventsVersion: 1,
      noteEvents: [pitch(2.08, 2.28, 47), pitch(2.28, 2.45, 47)]
    },
    stereoNoteEvidence: {
      transients: transients.filter((time) => time !== 2.25),
      noteEventsVersion: 1,
      noteEvents: [pitch(2.22, 2.45, 47)]
    }
  };
  const render = (input: typeof raw) =>
    recordedGuitarTablature(
      input,
      4,
      [{ start: 0, end: 4, chord: "E", confidence: 0.8 }],
      {
        tempo,
        sections: [
          {
            start: 2,
            end: 4,
            kind: "strum",
            preset: "eighth",
            fit: 0.8,
            phase: 2
          }
        ]
      }
    )?.notes.filter(({ tick }) => tick === 108);
  expect(render(raw)).toHaveLength(0);
  const pluck = render({
    ...raw,
    stereoNoteEvidence: { ...raw.stereoNoteEvidence, transients }
  });
  expect(pluck).toHaveLength(1);
  expect(
    (pluck ?? []).map(({ string, fret }) => TAB_TUNING[string] + fret)
  ).toEqual([47]);
  expect(
    render({
      ...raw,
      noteEvents: [...raw.noteEvents, pitch(2.25, 2.4, 56)]
    })
  ).toHaveLength(6);
});

test("keeps a recurring rest unless a new pitch confirms a variation", () => {
  const tempo = 120;
  const step = 0.125;
  const played = Array.from({ length: 5 }, (_, bar) =>
    [0, 2, 4, 6, 7, 8, 10, 12, 14, 15].map((slot) => 1 + bar * 2 + slot * step)
  ).flat();
  const extra = 5 + 5 * step;
  const note = (start: number) => ({
    start,
    end: start + 0.09,
    midi: 47,
    onsetEvidence: 0.8,
    noteEvidence: 0.8
  });
  const transients = [...played, extra];
  const stereo = {
    transients,
    noteEventsVersion: 1,
    noteEvents: played.map(note)
  };
  const render = (noteEvents: typeof stereo.noteEvents) =>
    recordedGuitarTablature(
      {
        ...stereo,
        tempo,
        noteEvents,
        pannedChannelNoteEvidence: stereo,
        stereoNoteEvidence: stereo
      },
      12,
      [{ start: 0, end: 12, chord: "E", confidence: 0.8 }],
      {
        tempo,
        sections: [
          {
            start: 1,
            end: 11,
            kind: "strum",
            preset: "eighth",
            fit: 0.8,
            phase: 1
          }
        ]
      }
    );
  const hasAttack = (tab: ReturnType<typeof render>, time: number) =>
    tab?.notes.some(({ tick }) => tick === time * 48);
  const tab = render(stereo.noteEvents);
  expect(played.every((time) => hasAttack(tab, time))).toBe(true);
  expect(hasAttack(tab, extra)).toBe(false);
  expect(hasAttack(render([...stereo.noteEvents, note(extra)]), extra)).toBe(
    true
  );
});

test("recovers supported pitches around a chord gap without filling the gap", () => {
  const tempo = 120;
  const transients = Array.from({ length: 17 }, (_, index) => 1 + index / 4);
  const pitch = (start: number, midi: number) => ({
    start,
    end: start + 0.11,
    midi,
    noteEvidence: 0.8,
    onsetEvidence: 0.8
  });
  const evidence = {
    transients,
    noteEventsVersion: 1,
    noteEvents: [pitch(1.5, 52), pitch(3.5, 59)]
  };
  const tab = recordedGuitarTablature(
    {
      tempo,
      transients,
      noteEventsVersion: 1,
      noteEvents: [pitch(2.5, 55)],
      pannedChannelNoteEvidence: evidence,
      stereoNoteEvidence: evidence
    },
    6,
    [
      { start: 0, end: 2, chord: "E", confidence: 0.8 },
      { start: 2, end: 3, chord: "N", confidence: 0 },
      { start: 3, end: 6, chord: "E", confidence: 0.8 }
    ],
    {
      tempo,
      sections: [
        {
          start: 1,
          end: 6,
          kind: "strum",
          preset: "eighth",
          fit: 0.8,
          phase: 1
        }
      ]
    }
  );
  const pitchesAt = (time: number) =>
    tab?.notes
      .filter(({ tick }) => tick === time * 48)
      .map(({ string, fret }) => TAB_TUNING[string] + fret);
  expect(pitchesAt(1.5)).toEqual([52]);
  expect(pitchesAt(2.25)).toEqual([]);
  expect(pitchesAt(2.5)).toEqual([55]);
  expect(pitchesAt(3.5)).toEqual([59]);
});

test("uses repeated chord quality for a masked third but keeps an audible minor third", () => {
  const tempo = 120;
  const chordStart = 8;
  const segments = Array.from({ length: 12 }, (_, index) => ({
    start: index + 1,
    end: index + 2,
    chord: index === 7 ? "Gm" : ["E", "G", "A"][index % 3],
    confidence: index === 7 ? 0.4 : 0.8
  }));
  const transients = Array.from({ length: 48 }, (_, index) => 1 + index / 4);
  const pitch = (midi: number) => ({
    midi,
    start: chordStart + 0.018,
    end: chordStart + 0.22,
    onsetEvidence: 0.8,
    noteEvidence: 0.8
  });
  const atChange = (pitches: number[]) => {
    const evidence = { noteEventsVersion: 1, noteEvents: pitches.map(pitch) };
    const tab = recordedGuitarTablature(
      {
        ...evidence,
        tempo,
        transients,
        pannedChannelNoteEvidence: evidence,
        stereoNoteEvidence: evidence
      },
      13,
      segments,
      {
        tempo,
        sections: [
          {
            start: 1,
            end: 13,
            kind: "strum",
            preset: "eighth",
            fit: 0.8,
            phase: 1
          }
        ]
      }
    );
    return tab?.notes
      .filter(({ tick }) => tick === chordStart * 48)
      .map(({ string, fret }) => TAB_TUNING[string] + fret);
  };
  expect(atChange([43, 50])).toContain(47);
  expect(atChange([43, 46, 50])?.map((midi) => midi % 12)).toContain(10);
});

test("joins split note activity only when both stereo views sustain the original attack", () => {
  const note = (start: number, end: number) => ({
    start,
    end,
    midi: 52,
    noteEvidence: 0.8,
    onsetEvidence: 0.8
  });
  const held = {
    noteEventsVersion: 1,
    noteEvents: [note(1, 1.45)],
    transients: [1]
  };
  const input = {
    tempo: 120,
    noteEventsVersion: 1,
    noteEvents: [note(1, 1.2), note(1.2, 1.42)],
    transients: [1],
    filteredStereoNoteEvidence: held,
    stereoNoteEvidence: held
  };
  expect(recordedGuitarTablature(input, 3)?.notes).toEqual([
    { tick: 48, duration: expect.closeTo(20.16, 2), string: 2, fret: 2 }
  ]);
  expect(
    recordedGuitarTablature({ ...input, transients: [1, 1.2] }, 3)?.notes
  ).toHaveLength(2);
  expect(
    recordedGuitarTablature(
      {
        ...input,
        stereoNoteEvidence: { ...held, noteEvents: [note(1.08, 1.45)] }
      },
      3
    )?.notes
  ).toHaveLength(2);
});

test("recovers a low guitar fundamental with stereo spectral support while keeping the later octave pluck", () => {
  const noteEvents = [
    { start: 1, end: 1.25, midi: 52, noteEvidence: 0.73, onsetEvidence: 0.74 },
    {
      start: 1.25,
      end: 1.55,
      midi: 52,
      noteEvidence: 0.85,
      onsetEvidence: 0.89
    }
  ];
  const lowOctaveSupport = [[1, 40]];
  const input = {
    noteEventsVersion: 1,
    tempo: 120,
    noteEvents,
    transients: [1, 1.25],
    lowOctaveSupport,
    stereoNoteEvidence: { lowOctaveSupport }
  };
  const accompaniment = {
    tempo: 120,
    sections: [
      {
        start: 0,
        end: 2,
        preset: "pick-four",
        kind: "picking" as const,
        phase: 0,
        fit: 0.8
      }
    ]
  };
  const notes = (
    raw: Omit<typeof input, "stereoNoteEvidence"> & {
      stereoNoteEvidence?: typeof input.stereoNoteEvidence;
    }
  ) =>
    recordedGuitarTablature(raw, 2, [], accompaniment)?.notes.map(
      ({ string, fret, tick }) => [TAB_TUNING[string] + fret, tick]
    );
  expect(notes(input)).toEqual([
    [40, 48],
    [52, 60]
  ]);
  expect(notes({ ...input, stereoNoteEvidence: undefined })).toEqual([
    [52, 48],
    [52, 60]
  ]);
  expect(
    notes({
      ...input,
      noteEvents: [{ ...noteEvents[0], onsetEvidence: 0.9 }, noteEvents[1]]
    })
  ).toEqual([
    [52, 48],
    [52, 60]
  ]);
});

test("keeps a held bass under a new treble pluck when one stereo view hears no bass reattack", () => {
  const pitch = (
    midi: number,
    start: number,
    end: number,
    onsetEvidence: number
  ) => ({
    midi,
    start,
    end,
    noteEvidence: 0.85,
    onsetEvidence
  });
  const first = pitch(45, 1, 1.25, 0.85);
  const reattack = pitch(45, 1.25, 1.51, 0.55);
  const treble = pitch(57, 1.25, 1.52, 0.9);
  const evidence = {
    noteEventsVersion: 1,
    transients: [1, 1.25],
    noteEvents: [first, reattack, treble]
  };
  const inspectBass = (side: typeof evidence) =>
    recordedGuitarTablature(
      {
        ...evidence,
        tempo: 120,
        pannedChannelNoteEvidence: evidence,
        stereoNoteEvidence: side
      },
      3
    )?.notes.filter(({ string, fret }) => TAB_TUNING[string] + fret === 45);
  expect(
    inspectBass({
      ...evidence,
      noteEvents: [pitch(45, 1, 1.51, 0.9), treble]
    })
  ).toEqual([
    { tick: 48, duration: expect.closeTo(24.48, 2), string: 1, fret: 0 }
  ]);
  expect(
    inspectBass({
      ...evidence,
      noteEvents: [first, { ...reattack, onsetEvidence: 0.9 }, treble]
    })
  ).toHaveLength(2);
});

test("keeps a run of single plucks inside an estimated strumming section", () => {
  const tempo = 120;
  const transients = Array.from({ length: 24 }, (_, index) => 1 + index / 4);
  const melody = [40, 47, 52, 56, 59, 64, 40, 47];
  const pitch = (start: number, midi: number) => ({
    start,
    end: start + 0.2,
    midi,
    noteEvidence: 0.8,
    onsetEvidence: 0.8
  });
  const tab = recordedGuitarTablature(
    {
      tempo,
      transients,
      noteEventsVersion: 1,
      noteEvents: [
        pitch(1, 40),
        pitch(1, 47),
        pitch(1, 52),
        ...melody.map((midi, index) => pitch(2 + index / 4, midi)),
        pitch(4, 40),
        pitch(4, 47),
        pitch(4, 52)
      ]
    },
    8,
    [{ start: 0, end: 8, chord: "E", confidence: 0.8 }],
    {
      tempo,
      sections: [
        {
          start: 1,
          end: 8,
          kind: "strum",
          preset: "eighth",
          fit: 0.8,
          phase: 1
        }
      ]
    }
  );
  const notesAt = (time: number) =>
    tab?.notes.filter(({ tick }) => tick === time * 48) ?? [];
  for (const [index, midi] of melody.entries())
    expect(
      notesAt(2 + index / 4).map(
        ({ string, fret }) => TAB_TUNING[string] + fret
      )
    ).toEqual([midi]);
  expect(notesAt(4).length).toBeGreaterThan(1);
});

test("groups staggered pitches under one impact without merging two plucks", () => {
  const tempo = 120;
  const pitches = [
    [1.01, 50],
    [1.022, 57],
    [2.01, 52],
    [2.032, 59]
  ];
  const tab = recordedGuitarTablature(
    {
      tempo,
      transients: [1.016, 2.006, 2.034],
      noteEventsVersion: 1,
      noteEvents: pitches.map(([start, midi]) => ({
        start,
        end: start + 0.15,
        midi,
        noteEvidence: 0.8,
        onsetEvidence: 0.8
      }))
    },
    4,
    [{ start: 0, end: 4, chord: "D", confidence: 0.8 }],
    {
      tempo,
      sections: [
        {
          start: 0,
          end: 4,
          kind: "strum",
          preset: "eighth",
          fit: 0.8,
          phase: 0
        }
      ]
    }
  );
  const ticks = tab?.notes.map(({ tick }) => tick);
  expect(ticks?.[0]).toBe(ticks?.[1]);
  expect(ticks?.[2]).not.toBe(ticks?.[3]);
});

test("keeps an agreed upper note without replacing a sweep for lower bass evidence", () => {
  const tempo = 120;
  const attack = 2.25;
  const transients = Array.from({ length: 17 }, (_, index) => 2 + index / 8);
  const pitch = (start: number, midi: number) => ({
    start,
    end: start + 0.1,
    midi,
    noteEvidence: 0.85,
    onsetEvidence: 0.85
  });
  const pitchesAtAttack = (midi: number) =>
    recordedGuitarTablature(
      {
        tempo,
        transients,
        noteEventsVersion: 1,
        noteEvents: [pitch(2, 45)],
        pannedChannelNoteEvidence: {
          transients,
          noteEventsVersion: 1,
          noteEvents: [pitch(attack, midi)]
        },
        stereoNoteEvidence: {
          transients: transients.filter((time) => time !== attack),
          noteEventsVersion: 1,
          noteEvents: [pitch(attack, midi)]
        }
      },
      4.25,
      [{ start: 0, end: 4.25, chord: "A", confidence: 0.8 }],
      {
        tempo,
        sections: [
          {
            start: 2,
            end: 4.25,
            kind: "strum",
            preset: "eighth",
            fit: 0.8,
            phase: 2
          }
        ]
      }
    )
      ?.notes.filter(({ tick }) => tick === attack * 48)
      .map(({ string, fret }) => TAB_TUNING[string] + fret);

  expect(pitchesAtAttack(66)).toEqual([66]);
  expect(pitchesAtAttack(43)).toEqual([45, 52, 57, 61, 64]);
});

test("uses the shared impact when the pitches of a new sweep arrive late", () => {
  const tempo = 120;
  const change = 3;
  const delayed = change + 0.125;
  const transients = Array.from({ length: 32 }, (_, index) => 1 + index / 8);
  const pitch = (start: number, midi: number) => ({
    midi,
    start,
    end: start + 0.09,
    onsetEvidence: 0.8,
    noteEvidence: 0.8
  });
  const noteEvents = [
    pitch(change + 0.05, 52),
    pitch(delayed, 45),
    pitch(delayed, 57)
  ];
  const stereo = {
    transients: transients.filter((time) => time !== delayed),
    noteEventsVersion: 1,
    noteEvents
  };
  const render = (stereoTransients: number[]) =>
    recordedGuitarTablature(
      {
        ...stereo,
        tempo,
        transients,
        pannedChannelNoteEvidence: { ...stereo, transients: stereoTransients },
        stereoNoteEvidence: { ...stereo, transients: stereoTransients }
      },
      6,
      [
        { start: 0, end: change, chord: "E", confidence: 0.8 },
        { start: change, end: 6, chord: "A", confidence: 0.8 }
      ],
      {
        tempo,
        sections: [
          {
            start: 1,
            end: 6,
            kind: "strum",
            preset: "eighth",
            fit: 0.8,
            phase: 1
          }
        ]
      }
    );
  const at = (tab: ReturnType<typeof render>, time: number) =>
    tab?.notes.filter(({ tick }) => tick === time * 48);
  expect(at(render(stereo.transients), change)).toHaveLength(5);
  expect(at(render(stereo.transients), delayed)).toHaveLength(0);
  expect(at(render(transients), delayed)).toHaveLength(5);
});

test("changes a strum voicing on a sustained bass note supported by guitar", () => {
  const tempo = 120;
  const tab = recordedGuitarTablature(
    {
      tempo,
      transients: [2, 2.125, 2.25, 2.375, 2.5],
      noteEventsVersion: 1,
      filteredStereoNoteEvidence: {
        noteEventsVersion: 1,
        noteEvents: [
          {
            start: 2.25,
            end: 2.8,
            midi: 48,
            noteEvidence: 0.8,
            onsetEvidence: 0.8
          }
        ]
      },
      noteEvents: [
        {
          start: 2.26,
          end: 2.8,
          midi: 29,
          noteEvidence: 0.8,
          onsetEvidence: 0.3
        },
        {
          start: 2.25,
          end: 2.8,
          midi: 48,
          noteEvidence: 0.8,
          onsetEvidence: 0.8
        }
      ]
    },
    8,
    [{ start: 0, end: 8, chord: "Esus4", confidence: 0.48 }],
    {
      tempo,
      sections: [
        {
          start: 2,
          end: 8,
          kind: "strum",
          preset: "eighth",
          fit: 0.7,
          phase: 2
        }
      ]
    }
  );
  const tuning = [40, 45, 50, 55, 59, 64];
  const pitches = (tick: number) =>
    new Set(
      tab?.notes
        .filter((note) => note.tick === tick)
        .map((note) => (tuning[note.string] + note.fret) % 12)
    );
  expect(pitches(96)).toEqual(new Set([4, 9, 11]));
  expect(pitches(108)).toEqual(new Set([5, 0]));
});

test("uses a new bass note to recover a gap in an otherwise repeating strum", () => {
  const tempo = 120;
  const transients = Array.from(
    { length: 39 },
    (_, index) => 1 + index / 8
  ).filter((time) => time !== 3.5 && time !== 3.875);
  const tab = recordedGuitarTablature(
    {
      tempo,
      transients,
      noteEventsVersion: 1,
      filteredStereoNoteEvidence: {
        noteEventsVersion: 1,
        noteEvents: [
          {
            start: 3.65,
            end: 3.94,
            midi: 47,
            noteEvidence: 0.8,
            onsetEvidence: 0.8
          }
        ]
      },
      noteEvents: [
        {
          start: 3.65,
          end: 3.94,
          midi: 28,
          noteEvidence: 0.8,
          onsetEvidence: 0.3
        },
        {
          start: 3.65,
          end: 3.94,
          midi: 47,
          noteEvidence: 0.8,
          onsetEvidence: 0.8
        }
      ]
    },
    8,
    [{ start: 0, end: 8, chord: "E", confidence: 0.8 }],
    {
      tempo,
      sections: [
        {
          start: 1,
          end: 8,
          kind: "strum",
          preset: "eighth",
          fit: 0.7,
          phase: 1
        }
      ]
    }
  );
  expect(tab?.notes.filter((note) => note.tick === 3.5 * 48)).toHaveLength(6);
  expect(tab?.notes.filter((note) => note.tick === 3.875 * 48)).toHaveLength(0);
});

test("selects an alternate fingering when both stereo views hear its distinct note", () => {
  const tempo = 120;
  const transients = Array.from({ length: 16 }, (_, index) => 1 + index / 8);
  const evidence = (upper: number) => ({
    noteEventsVersion: 1,
    transients,
    noteEvents: transients.flatMap((start) =>
      [43, 50, upper].map((midi) => ({
        start,
        end: start + 0.06,
        midi,
        noteEvidence: 0.8,
        onsetEvidence: 0.9
      }))
    )
  });
  const recognize = (upper: number) =>
    recordedGuitarTablature(
      {
        ...evidence(62),
        tempo,
        pannedChannelNoteEvidence: evidence(62),
        stereoNoteEvidence: evidence(upper)
      },
      3,
      [{ start: 0, end: 3, chord: "G", confidence: 0.8 }],
      {
        tempo,
        sections: [
          {
            start: 1,
            end: 3,
            kind: "strum",
            preset: "eighth",
            fit: 0.8,
            phase: 1
          }
        ]
      }
    )?.notes.find(({ tick, string }) => tick === 48 && string === 4)?.fret;
  expect(recognize(62)).toBe(3);
  expect(recognize(59)).toBe(0);
});

test("does not retrigger a full chord under a ringing treble note", () => {
  const tempo = 120;
  const transients = Array.from({ length: 24 }, (_, index) => 1 + index / 8);
  const note = (start: number, midi: number, duration: number) => ({
    start,
    end: start + duration,
    midi,
    noteEvidence: 0.8,
    onsetEvidence: 0.88
  });
  const noteEvents = [
    ...transients
      .filter((time) => time !== 2)
      .flatMap((time) => [48, 55, 64].map((midi) => note(time, midi, 0.07))),
    note(1.88, 68, 0.19)
  ];
  const stereo = { noteEventsVersion: 1, noteEvents, transients };
  const tab = recordedGuitarTablature(
    {
      ...stereo,
      tempo,
      pannedChannelNoteEvidence: stereo,
      stereoNoteEvidence: stereo
    },
    4,
    [{ start: 0, end: 4, chord: "C", confidence: 0.8 }],
    {
      tempo,
      sections: [
        {
          start: 1,
          end: 4,
          kind: "strum",
          preset: "eighth",
          fit: 0.8,
          phase: 1
        }
      ]
    }
  );
  expect(tab?.notes.filter(({ tick }) => tick === 2 * 48)).toHaveLength(0);
  expect(tab?.notes.filter(({ tick }) => tick === 2.125 * 48)).toHaveLength(5);
});

test("recovers a masked strumming passage from agreeing stereo attacks", () => {
  const tempo = 120;
  const opening = Array.from({ length: 24 }, (_, index) => 1 + index / 8);
  const later = Array.from({ length: 8 }, (_, index) => 6 + index / 8);
  const competingPulse = [
    ...Array.from({ length: 22 }, (_, index) => 3.04 + index / 8),
    ...Array.from({ length: 28 }, (_, index) => 7.04 + index / 8)
  ];
  const attacks = [...opening, ...later];
  const stereo = {
    noteEventsVersion: 1,
    transients: attacks,
    noteEvents: attacks.flatMap((start) =>
      [48, 55, 64].map((midi) => ({
        start,
        end: start + 0.07,
        midi,
        noteEvidence: 0.8,
        onsetEvidence: 0.88
      }))
    )
  };
  const input = {
    ...stereo,
    tempo,
    transients: [...attacks, ...competingPulse],
    pannedChannelNoteEvidence: stereo,
    stereoNoteEvidence: stereo
  };
  const segments = [{ start: 0, end: 19, chord: "C", confidence: 0.9 }];
  const accompaniment = {
    tempo,
    sections: [
      {
        start: 1,
        end: 4,
        kind: "strum" as const,
        preset: "eighth",
        fit: 0.8,
        phase: 1
      }
    ]
  };
  const result = recordedGuitarTablature(input, 19, segments, accompaniment);
  for (const time of later)
    expect(result?.notes.filter(({ tick }) => tick === time * 48)).toHaveLength(
      5
    );

  const pluck = opening[12];
  const singlePitch = {
    ...stereo,
    noteEvents: stereo.noteEvents.filter(
      ({ start, midi }) => start !== pluck || midi === 48
    )
  };
  const withPluck = recordedGuitarTablature(
    {
      ...input,
      noteEvents: singlePitch.noteEvents,
      pannedChannelNoteEvidence: singlePitch,
      stereoNoteEvidence: singlePitch
    },
    19,
    segments,
    accompaniment
  );
  expect(
    withPluck?.notes
      .filter(({ tick }) => tick === pluck * 48)
      .map(({ string, fret }) => [40, 45, 50, 55, 59, 64][string] + fret)
  ).toEqual([48]);
});

test("restores a repeated transition when stereo corroborates the root and fifth", () => {
  const tempo = 120;
  const segments = ["C", "G", "A", "C", "G", "A", "C", "G", "A"].map(
    (chord, index) => ({ start: index, end: index + 1, chord, confidence: 0.8 })
  );
  segments.push(
    { start: 9, end: 11, chord: "C", confidence: 0.5 },
    { start: 11, end: 12, chord: "A", confidence: 0.8 }
  );
  const bass = {
    start: 10.33,
    end: 10.57,
    midi: 43,
    noteEvidence: 0.9,
    onsetEvidence: 0.8
  };
  const input = {
    tempo,
    transients: Array.from({ length: 20 }, (_, index) => 9 + index / 8),
    noteEventsVersion: 1,
    noteEvents: [bass],
    pannedChannelNoteEvidence: {
      noteEventsVersion: 1,
      noteEvents: [bass, { ...bass, start: 10.45, end: 10.8, midi: 50 }]
    }
  };
  const accompaniment = {
    tempo,
    sections: [
      {
        start: 9,
        end: 12,
        kind: "strum" as const,
        preset: "eighth",
        fit: 0.8,
        phase: 9
      }
    ]
  };
  const tab = recordedGuitarTablature(input, 12, segments, accompaniment);
  expect(
    tab?.notes.some(
      (note) => note.tick === 10.5 * 48 && note.string === 1 && note.fret === 2
    )
  ).toBe(true);
});

test("reuses a recurring strum fingering only when the suspension lacks an attack", () => {
  const tempo = 120;
  const segments = ["G", "C", "G", "C", "Gsus4"].map((chord, index) => ({
    start: index,
    end: index + 1,
    chord,
    confidence: index === 4 ? 0.48 : 0.8
  }));
  const fifth = {
    start: 4.03,
    end: 4.5,
    midi: 50,
    noteEvidence: 0.8,
    onsetEvidence: 0.8
  };
  const input = {
    tempo,
    transients: Array.from({ length: 8 }, (_, index) => 4 + index / 8),
    noteEventsVersion: 1,
    filteredStereoNoteEvidence: {
      noteEventsVersion: 1,
      noteEvents: [{ ...fifth, midi: 43 }, fifth]
    },
    noteEvents: [{ ...fifth, midi: 43 }, fifth]
  };
  const accompaniment = {
    tempo,
    sections: [
      {
        start: 4,
        end: 5,
        kind: "strum" as const,
        preset: "eighth",
        fit: 0.8,
        phase: 4
      }
    ]
  };
  const resolve = (raw: typeof input) =>
    recordedGuitarTablature(raw, 5, segments, accompaniment);
  const pitchClasses = (tab: ReturnType<typeof resolve>) =>
    (tab?.notes.filter(({ tick }) => tick === 198) ?? []).map(
      ({ string, fret }) => ([40, 45, 50, 55, 59, 64][string] + fret) % 12
    );
  expect(pitchClasses(resolve(input))).toContain(11);
  const heardSuspension = resolve({
    ...input,
    noteEvents: [...input.noteEvents, { ...fifth, midi: 60 }]
  });
  expect(pitchClasses(heardSuspension)).toContain(0);
  expect(pitchClasses(heardSuspension)).not.toContain(11);
});

test("does not create a guitar chord from mono transients and one bass pitch", () => {
  const tempo = 120;
  const played = Array.from({ length: 13 }, (_, index) => 1 + index / 4);
  const input = {
    tempo,
    transients: [...played, 2.125],
    noteEventsVersion: 1,
    noteEvents: [
      { start: 1, end: 1.2, midi: 40, noteEvidence: 0.8, onsetEvidence: 0.8 }
    ]
  };
  const segments = [{ start: 0, end: 5, chord: "E", confidence: 0.8 }];
  const accompaniment = {
    tempo,
    sections: [
      {
        start: 1,
        end: 5,
        kind: "strum" as const,
        preset: "eighth",
        fit: 0.8,
        phase: 1
      }
    ]
  };
  const mono = recordedGuitarTablature(input, 5, segments, accompaniment);
  expect(mono?.notes).toEqual([
    { tick: 48, duration: expect.closeTo(9.6, 2), string: 0, fret: 0 }
  ]);
  const stereo = recordedGuitarTablature(
    {
      ...input,
      pannedChannelNoteEvidence: {
        noteEventsVersion: 1,
        noteEvents: input.noteEvents,
        transients: [...played, 2.125]
      }
    },
    5,
    segments,
    accompaniment
  );
  expect(stereo?.notes.some(({ tick }) => tick === 102)).toBe(false);
  expect(stereo?.notes).toHaveLength(played.length * 6);
});

test("preserves a narrow guitar figure as its highest note enters", () => {
  const tempo = 120;
  const bass = {
    start: 2.05,
    end: 2.42,
    midi: 40,
    noteEvidence: 0.85,
    onsetEvidence: 0.8
  };
  const upper = { ...bass, start: 2.25, end: 2.5, midi: 59 };
  const other = { ...upper, midi: 52 };
  const tab = recordedGuitarTablature(
    {
      tempo,
      transients: [2, 2.125, 2.25, 2.375, 2.5],
      noteEventsVersion: 1,
      noteEvents: [bass, upper],
      pannedChannelNoteEvidence: {
        noteEventsVersion: 1,
        noteEvents: [bass, other]
      },
      stereoNoteEvidence: {
        noteEventsVersion: 1,
        noteEvents: [{ ...upper, start: 2.39, end: 2.65, midi: 67 }]
      }
    },
    5,
    [{ start: 0, end: 5, chord: "Em", confidence: 0.8 }],
    {
      tempo,
      sections: [
        {
          start: 2,
          end: 5,
          phase: 2,
          kind: "strum",
          preset: "eighth",
          fit: 0.8
        }
      ]
    }
  );
  expect(
    tab?.notes
      .filter((note) => note.tick === 108)
      .map(({ string, fret }) => [string, fret])
  ).toEqual([
    [2, 2],
    [4, 0]
  ]);
  expect(
    tab?.notes
      .filter((note) => note.tick === 114)
      .map(({ string, fret }) => [string, fret])
  ).toEqual([
    [2, 2],
    [4, 0],
    [5, 3]
  ]);
  expect(
    tab?.notes
      .filter((note) => note.tick === 120)
      .map(({ string, fret }) => [string, fret])
  ).toEqual([
    [1, 7],
    [4, 0],
    [5, 3]
  ]);
});

test("timed lyrics are imported with chords and keep section rhythm settings", () => {
  const draft = localChordDraft(
    {
      title: "Test",
      artist: "",
      duration: 4,
      segments: result.segments,
      lyricWords: [
        { word: "First", start: 1, end: 1.5 },
        { word: "Second", start: 2, end: 2.5 }
      ],
      accompaniment: {
        tempo: 120,
        sections: [
          {
            start: 0,
            end: 1,
            preset: "six",
            kind: "strum",
            fit: 0.8,
            phase: 0
          },
          {
            start: 1,
            end: 2,
            preset: "six",
            kind: "strum",
            fit: 0.8,
            phase: 0
          },
          {
            start: 2,
            end: 4,
            preset: "pick-eight",
            kind: "picking",
            fit: 0.8,
            phase: 0
          }
        ]
      }
    },
    "Untitled"
  );
  expect(draft.content).toContain("[Am]First");
  expect(draft.content).toContain("{start_of_verse:Part 2}\nSecond");
  expect(draft.content!.match(/Second/g)).toHaveLength(1);
  expect(Object.keys(draft.rhythm!.rhythmSections)).toEqual([
    "part 1",
    "part 2"
  ]);
  expect(draft.rhythm!.rhythmSections["part 2"].strumPreset).toBe("pick-eight");
});

test.each([200, 240, 300])(
  "a full-length chord survives storage at %i BPM",
  (tempo) => {
    const duration = 900;
    const draft = localChordDraft(
      {
        title: "Test",
        artist: "",
        duration,
        tempo,
        segments: [{ start: 0, end: duration, chord: "Am", confidence: 0.9 }]
      },
      "Untitled"
    );
    expect(draft.chordTiming?.cues).toEqual([
      { chord: "Am", beats: (duration * tempo) / 60 }
    ]);
    expect(normalizeSongPreferences(draft).chordTiming).toEqual(draft.chordTiming);
  }
);

test("preserves the introductory chord timeline before the first measured vocal", () => {
  const song = {
    title: "Test",
    artist: "",
    duration: 12,
    tempo: 120,
    segments: [{ start: 0, end: 12, chord: "Am", confidence: 0.9 }],
    lyricWords: [
      { word: "Музика", start: 0.02, end: 0.28 },
      { word: "Hello", start: 6, end: 7 }
    ]
  };
  const draft = localChordDraft(song, "Untitled");
  expect(draft.content).toBe(
    "{start_of_verse:Intro}\n[Am]\n\n{start_of_verse:Part 1}\n[Am]Hello"
  );
  expect(draft.chordTiming?.cues).toEqual([
    { chord: "Am", beats: 12 },
    { chord: "Am", beats: 12 }
  ]);
  expect(
    localChordDraft(
      { ...song, lyricWords: [{ word: "Hello", start: 0.2, end: 1 }] },
      "Untitled"
    ).content
  ).not.toContain("Intro");
});

test("keeps one accompaniment per verse and recurring chorus", () => {
  const lines = [
    "starts the first verse",
    "a different second line",
    "the refrain returns again",
    "we sing it together",
    "starts the second verse",
    "yet another different line",
    "the refrain returns again",
    "we sing it together"
  ];
  const lyricWords = lines.flatMap((line, index) =>
    line.split(" ").map((word, offset) => ({
      word,
      start: 4 + index * 2 + offset * 0.25,
      end: 4.2 + index * 2 + offset * 0.25,
      ...(offset === 0 && { lineStart: true as const })
    }))
  );
  const draft = localChordDraft(
    {
      title: "Playthrough",
      artist: "",
      duration: 20,
      segments: [{ start: 0, end: 20, chord: "Am", confidence: 1 }],
      lyricWords,
      accompaniment: {
        tempo: 120,
        sections: [
          {
            start: 0,
            end: 4,
            preset: "pick-four",
            kind: "picking",
            phase: 0,
            fit: 0.8
          },
          {
            start: 4,
            end: 9,
            preset: "six",
            kind: "strum",
            phase: 4,
            fit: 0.8
          },
          {
            start: 9,
            end: 20,
            preset: "eighth",
            kind: "strum",
            phase: 9,
            fit: 0.8
          }
        ]
      }
    },
    "Untitled",
    "Part",
    "Intro",
    { verse: "Verse", chorus: "Chorus", interlude: "Interlude", outro: "Outro" }
  );
  expect(draft.content?.match(/{start_of_(?:verse|chorus):[^}]+}/g)).toEqual([
    "{start_of_verse:Intro}",
    "{start_of_verse:Verse}",
    "{start_of_chorus:Chorus}",
    "{start_of_verse:Verse 2}",
    "{start_of_chorus:Chorus 2}"
  ]);
  expect(draft.rhythm?.rhythmSections).toMatchObject({
    intro: { strumPreset: "pick-four" },
    verse: { strumPreset: "six" },
    chorus: { strumPreset: "eighth" }
  });
});
let screen: Renderer.ReactTestRenderer | undefined;
beforeEach(() => {
  jest.clearAllMocks();
  jest.spyOn(lyricsService, "lyricsServiceURL").mockReturnValue(null);
  usePreferences.setState({ lyricsCloudConsent: 0, modalAnalysis: "ask" });
  jest
    .spyOn(usePreferences.getState(), "update")
    .mockImplementation((patch) => usePreferences.setState(patch));
  jest.replaceProperty(Platform, "OS", "ios");
  NativeModules.LocalMusicPicker = picker;
  NativeModules.OfflineChordAnalysis = analyzer;
  picker.pickSong.mockResolvedValue(selected);
  analyzer.analyzeFile.mockResolvedValue(result);
  analyzer.cancel.mockResolvedValue(undefined);
});
afterEach(async () => {
  if (screen) await act(async () => screen?.unmount());
  screen = undefined;
  await cancelLocalSong();
  delete NativeModules.LocalMusicPicker;
  delete NativeModules.OfflineChordAnalysis;
  jest.restoreAllMocks();
});

test("microphone identification analyzes and releases the matching full Music file without opening a picker", async () => {
  const identity = {
    title: "My song",
    artist: "Artist",
    album: "Album",
    duration: 182
  };
  const owned = { ...selected, analysisUri: "file:///cache/full.caf" };
  picker.matchSongForAnalysis.mockResolvedValueOnce(owned);
  const analysis = await recognizeMatchedLocalSong(
    identity,
    jest.fn(),
    new AbortController().signal
  );

  expect(picker.matchSongForAnalysis).toHaveBeenCalledWith(identity);
  expect(picker.pickSong).not.toHaveBeenCalled();
  expect(analyzer.analyzeFile).toHaveBeenCalledWith(owned.analysisUri);
  expect(picker.releaseSong).toHaveBeenCalledWith(owned.token);
  expect(analysis?.segments[0].chord).toBe("Am");
});

test("microphone recognition can fall back to a chord chart when Music has no matching file", async () => {
  picker.matchSongForAnalysis.mockResolvedValueOnce(null);
  await expect(
    recognizeMatchedLocalSong(
      { title: "My song", artist: "Artist" },
      jest.fn(),
      new AbortController().signal
    )
  ).resolves.toBeNull();
  expect(analyzer.analyzeFile).not.toHaveBeenCalled();
  expect(picker.pickSong).not.toHaveBeenCalled();
});

test("cloud transcription is opt-in and retains chords when the service fails", async () => {
  const upload = jest
    .spyOn(lyricsService, "transcribeSelectedSong")
    .mockRejectedValue(new Error("LyricsQuota"));
  const local = await recognizeLocalSong(jest.fn());
  expect(upload).not.toHaveBeenCalled();
  expect(local.lyricWords).toBeUndefined();
  const cloud = await recognizeLocalSong(jest.fn(), true);
  expect(cloud.lyricsError).toBe("LyricsQuota");
  expect(cloud.segments).toHaveLength(2);
  expect(picker.releaseSong).toHaveBeenCalledTimes(2);
});

test("analyzes the original stereo signal and uploads the compact copy only with consent", async () => {
  const analysisUri = "file:///original-stereo.caf";
  const pickSongForAnalysis = jest
    .fn()
    .mockResolvedValueOnce({ ...selected, uri: analysisUri })
    .mockResolvedValueOnce({ ...selected, analysisUri });
  NativeModules.LocalMusicPicker = { ...picker, pickSongForAnalysis };
  const upload = jest
    .spyOn(lyricsService, "transcribeSelectedSong")
    .mockResolvedValue([]);

  await recognizeLocalSong(jest.fn());
  expect(pickSongForAnalysis).toHaveBeenNthCalledWith(1, false);
  expect(analyzer.analyzeFile).toHaveBeenNthCalledWith(1, analysisUri);
  expect(upload).not.toHaveBeenCalled();

  await recognizeLocalSong(jest.fn(), true);
  expect(pickSongForAnalysis).toHaveBeenNthCalledWith(2, true);
  expect(analyzer.analyzeFile).toHaveBeenNthCalledWith(2, analysisUri);
  expect(upload.mock.calls[0]?.[0]).toBe(selected.uri);
  expect(picker.releaseSong).toHaveBeenCalledTimes(2);
});

test.each([true, false])(
  "withdrawing lyrics permission during file selection (upload: %s)",
  async (uploadAudio) => {
    usePreferences.setState({
      modalAnalysis: "device",
      lyricsCloudConsent: lyricsService.LYRICS_CONSENT_VERSION
    });
    const upload = jest
      .spyOn(lyricsService, "transcribeSelectedSong")
      .mockResolvedValue([]);
    const task = recognizeLocalSong(jest.fn(), uploadAudio, undefined, false);
    usePreferences.setState({ lyricsCloudConsent: 0 });
    if (uploadAudio) await expect(task).rejects.toThrow("Cancelled");
    else await expect(task).resolves.toMatchObject({ duration: 4 });
    expect(upload).not.toHaveBeenCalled();
    expect(picker.releaseSong).toHaveBeenCalledWith(selected.token);
  }
);

test("starts cloud transcription before local chord analysis finishes", async () => {
  let finish!: (value: typeof result) => void;
  analyzer.analyzeFile.mockReturnValue(
    new Promise<typeof result>((resolve) => {
      finish = resolve;
    })
  );
  const upload = jest
    .spyOn(lyricsService, "transcribeSelectedSong")
    .mockResolvedValue([{ word: "Hello", start: 1, end: 1.5 }]);
  const importSong = recognizeLocalSong(jest.fn(), true);
  // Let the picker and diagnostic setup settle while analysis stays pending.
  await new Promise<void>((resolve) => setImmediate(resolve));
  try {
    expect(upload).toHaveBeenCalledTimes(1);
  } finally {
    finish(result);
    await importSong;
  }
  await expect(importSong).resolves.toMatchObject({
    lyricWords: [{ word: "Hello", start: 1, end: 1.5 }]
  });
});

test.each(["finish", "error", "close"] as const)(
  "keeps the screen awake during recognition and releases it on %s",
  async (exit) => {
    let complete!: () => void;
    analyzer.analyzeFile.mockImplementationOnce(
      () =>
        new Promise((resolve, reject) => {
          complete = () =>
            exit === "error" ? reject(new Error("Failed")) : resolve(result);
        })
    );
    await act(async () => {
      screen = Renderer.create(<LocalSongChords onEdit={jest.fn()} />);
    });
    const awake = jest.mocked(MicrophoneStream.setKeepAwake);
    expect(awake).toHaveBeenCalledTimes(1);
    const owner = awake.mock.calls[0][1];
    expect(awake).toHaveBeenLastCalledWith(true, owner);
    if (exit === "close") {
      await act(async () => screen?.unmount());
      screen = undefined;
    }
    await act(async () => complete());
    expect(awake.mock.calls).toEqual([
      [true, owner],
      [false, owner]
    ]);
  }
);

test.each(["ios", "android"] as const)("a previous device choice still offers Premium on %s, including after picker cancellation", async os => {
  jest.replaceProperty(Platform, "OS", os);
  jest.spyOn(lyricsService, "lyricsServiceURL").mockReturnValue("https://example.test");
  usePreferences.setState({ modalAnalysis: "device", lyricsCloudConsent: lyricsService.LYRICS_CONSENT_VERSION });
  const chooseFile = os === "android" ? (pick as jest.Mock) : picker.pickSong;
  chooseFile.mockRejectedValueOnce(new Error("Cancelled"));
  await act(async () => { screen = Renderer.create(<LocalSongChords onEdit={jest.fn()} />); });
  const buttons = () => screen!.root.findAllByType(Action);
  expect(chooseFile).not.toHaveBeenCalled();
  expect(buttons().some(b => b.props.label === "Premium · chords and tabs")).toBe(true);
  await act(async () => { buttons().find(b => b.props.label === "LocalChordsOnDeviceChoose")!.props.onPress(); });
  expect(chooseFile).toHaveBeenCalledTimes(1);
  expect(buttons().some(b => b.props.label === "Premium · with lyrics")).toBe(true);
});

test.each([
  ["LocalChordsOnDeviceChoose", "Premium · with lyrics", "ask", 0],
  ["Premium · chords and tabs", "Premium · with lyrics", "cloud", 0],
  ["Premium · with lyrics", "Premium · chords and tabs", "cloud", lyricsService.LYRICS_CONSENT_VERSION]
] as const)("only the accepted import choice %s can update consent before %s", async (first, second, mode, consent) => {
  jest.spyOn(lyricsService, "lyricsServiceURL").mockReturnValue("https://example.test");
  picker.pickSong.mockRejectedValueOnce(new Error("Cancelled"));
  await act(async () => {
    screen = Renderer.create(<LocalSongChords onEdit={jest.fn()} />);
  });
  const buttons = screen!.root.findAllByType(Action);
  const press = (label: string) => buttons.find(b => b.props.label === label)!.props.onPress;
  const choose = press(first);
  const duplicate = press(second);
  await act(async () => {
    choose();
    duplicate();
  });
  expect(picker.pickSong).toHaveBeenCalledTimes(1);
  expect(usePreferences.getState()).toMatchObject({
    modalAnalysis: mode,
    lyricsCloudConsent: consent
  });
});

test("allows import on device without giving audio-upload consent", async () => {
  jest
    .spyOn(lyricsService, "lyricsServiceURL")
    .mockReturnValue("http://localhost/transcribe");
  const upload = jest.spyOn(lyricsService, "transcribeSelectedSong");
  const initialConsent = usePreferences.getState().lyricsCloudConsent;
  const edit = jest.fn();
  await act(async () => {
    screen = Renderer.create(<LocalSongChords onEdit={edit} />);
  });
  const choose = screen!.root
    .findAllByType(Action)
    .find((node) => node.props.label === "LocalChordsOnDeviceChoose")!;
  await act(async () => {
    choose.props.onPress();
  });
  expect(analyzer.analyzeFile).toHaveBeenCalledWith(selected.uri);
  expect(edit).toHaveBeenCalledTimes(1);
  expect(upload).not.toHaveBeenCalled();
  expect(usePreferences.getState().lyricsCloudConsent).toBe(initialConsent);
});

test("opens the editor for a note-only multipart import without a chord chart", async () => {
  const duration = 8;
  const part = (midi: number) => ({
    duration,
    noteEventsVersion: 1,
    noteEvents: [
      { start: 1, end: 1.25, midi, noteEvidence: 0.85, onsetEvidence: 0.9 }
    ]
  });
  analyzer.analyzeFile.mockResolvedValue({
    ...result,
    ...part(48),
    segments: [{ start: 0, end: duration, chord: "N", confidence: 0 }],
    guitarParts: [part(40), part(64), part(45)]
  });
  const edit = jest.fn();
  await act(async () => {
    screen = Renderer.create(<LocalSongChords onEdit={edit} />);
  });
  expect(edit).toHaveBeenCalledTimes(1);
  const [draft] = edit.mock.calls[0];
  expect(draft.content).toMatch(/^TAB · /);
  expect(draft.tablature.notes).toEqual([
    { tick: 48, string: 0, fret: 0, duration: 12 }
  ]);
  expect(
    draft.tablature.tracks.map(({ notes }: { notes: unknown }) => notes)
  ).toEqual([
    [{ tick: 48, string: 5, fret: 0, duration: 12 }],
    [{ tick: 48, string: 1, fret: 0, duration: 12 }]
  ]);
});

test.each(["android", "ios"] as const)(
  "%s fills the track only as native analysis reports work",
  async (os) => {
    jest.replaceProperty(Platform, "OS", os);
    if (os === "android")
      (pick as jest.Mock).mockResolvedValueOnce([
        { uri: selected.uri, name: "audio.mp3" }
      ]);
    let finish!: (value: typeof result) => void;
    analyzer.analyzeFile.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      })
    );
    await act(async () => {
      screen = Renderer.create(<LocalSongChords onEdit={jest.fn()} />);
    });
    for (const [value, expected] of [
      [0, 0],
      [36, 36],
      [12, 36],
      [101, 36],
      [100, 100]
    ]) {
      await act(async () => {
        DeviceEventEmitter.emit("FreeTuneAnalysisProgress", value);
      });
      const bar = screen!.root.findAllByProps({
        accessibilityRole: "progressbar"
      })[0];
      expect(bar.props.accessibilityValue).toEqual({
        min: 0,
        max: 100,
        now: expected
      });
      expect(
        bar.findAll(
          (element) => element.props.style?.[1]?.width === expected + "%"
        ).length
      ).toBeGreaterThan(0);
    }
    await act(async () => finish(result));
  }
);

test("recognition shows its current stage without the upload explanation", async () => {
  let finish!: (value: typeof result) => void;
  analyzer.analyzeFile.mockReturnValueOnce(
    new Promise<typeof result>((resolve) => {
      finish = resolve;
    })
  );
  const edit = jest.fn();
  await act(async () => {
    screen = Renderer.create(<LocalSongChords onEdit={edit} />);
  });
  const progress = screen!.root.findAllByProps({
    accessibilityRole: "progressbar"
  })[0];
  expect(progress.props.accessibilityLabel).toBe("LocalChordsFindingChords");
  expect(progress.props.accessibilityValue).toEqual({
    min: 0,
    max: 100,
    now: 0
  });
  expect(
    screen!.root.findAll(
      (node) => node.props.children === "LocalChordsCloudHint"
    )
  ).toHaveLength(0);
  await act(async () => finish(result));
  expect(edit).toHaveBeenCalledTimes(1);
});

test("import waits for audio-upload consent instead of opening the picker", async () => {
  // This fixture has no cloud transport. Explicitly accept local processing.
  jest.spyOn(Alert, "alert").mockImplementation((_title, _message, buttons) => {
    buttons?.[1].onPress?.();
  });
  jest
    .spyOn(lyricsService, "lyricsServiceURL")
    .mockReturnValue("http://localhost/transcribe");
  const upload = jest
    .spyOn(lyricsService, "transcribeSelectedSong")
    .mockResolvedValue([{ word: "Hello", start: 1, end: 1.5 }]);
  const edit = jest.fn();
  await act(async () => {
    screen = Renderer.create(<LocalSongChords onEdit={edit} />);
  });
  expect(picker.pickSong).not.toHaveBeenCalled();
  expect(screen!.root.findAllByType(Action).map(node => node.props.label)).toEqual(
    expect.arrayContaining(["Premium · chords and tabs", "LocalChordsOnDeviceChoose"])
  );
  expect(screen!.root.findAllByProps({
    children: "Free for now. Premium will become a paid feature."
  }).length).toBeGreaterThan(0);
  const choose = screen!.root
    .findAllByType(Action)
    .find((node) => node.props.label === "Premium · with lyrics")!;
  await act(async () => {
    await choose.props.onPress();
  });
  expect(upload).toHaveBeenCalledWith(
    selected.uri,
    expect.any(Promise),
    expect.anything(),
    undefined,
    undefined,
    undefined,
    expect.any(Function)
  );
  await expect(upload.mock.calls[0][1]).resolves.toBe(4);
  expect(edit).toHaveBeenCalledWith(
    expect.objectContaining({ content: "[Am]Hello" }),
    undefined
  );
  expect(usePreferences.getState().lyricsCloudConsent).toBe(
    lyricsService.LYRICS_CONSENT_VERSION
  );
  await act(async () => screen!.unmount());
  await act(async () => {
    screen = Renderer.create(<LocalSongChords onEdit={jest.fn()} />);
  });
  expect(picker.pickSong).toHaveBeenCalledTimes(1);
  expect(
    screen!.root
      .findAllByType(Action)
      .some((node) => node.props.label === "Premium · with lyrics")
  ).toBe(true);
});
test("uses the picked local file and keeps detected timing without inventing rhythm or tabs", async () => {
  const phases = jest.fn();
  const found = await recognizeLocalSong(phases);
  expect(analyzer.analyzeFile).toHaveBeenCalledWith(selected.uri);
  expect(picker.releaseSong).toHaveBeenCalledWith(selected.token);
  expect(phases.mock.calls.map(([phase]) => phase)).toEqual([
    "selecting",
    "analyzing"
  ]);
  const draft = localChordDraft(found, "Untitled");
  expect(draft.title).toBe("My song");
  expect(draft.fk_band?.name).toBe("Artist");
  expect(draft.content).toBe("[Am]");
  expect(draft.content).not.toContain("[N]");
  expect(draft.tempo).toBe(120);
  expect(draft.chordTiming?.cues).toEqual([{ chord: "Am", beats: 4 }]);
  expect(draft.rhythm).toBeUndefined();
  expect(draft.tablature).toBeUndefined();
});
test.each(["ProtectedSong", "MusicPermissionDenied", "Cancelled"])(
  "preserves picker failure %s and never starts analysis",
  async (code) => {
    picker.pickSong.mockRejectedValue({ code });
    await expect(recognizeLocalSong(jest.fn())).rejects.toEqual({ code });
    expect(analyzer.analyzeFile).not.toHaveBeenCalled();
    expect(picker.releaseSong).not.toHaveBeenCalled();
  }
);
test("cleans temporary audio after decode failure", async () => {
  analyzer.analyzeFile.mockRejectedValue(new Error("AudioDecodeFailed"));
  await expect(recognizeLocalSong(jest.fn())).rejects.toThrow(
    "AudioDecodeFailed"
  );
  expect(picker.releaseSong).toHaveBeenCalledWith(selected.token);
});
test("rejects remote URIs instead of downloading music", async () => {
  picker.pickSong.mockResolvedValue({
    ...selected,
    uri: "https://example.test/audio.m4a"
  });
  await expect(recognizeLocalSong(jest.fn())).rejects.toThrow(
    "MusicSongUnavailable"
  );
  expect(analyzer.analyzeFile).not.toHaveBeenCalled();
  expect(picker.releaseSong).toHaveBeenCalledWith(selected.token);
});
test.each([
  { ...result, duration: 901 },
  { ...result, engine: "other" },
  { ...result, segments: [{ ...result.segments[0], chord: "[Am]\ntext" }] },
  { ...result, segments: [{ ...result.segments[0], confidence: NaN }] },
  { ...result, segments: [{ ...result.segments[0], end: 5 }] },
  {
    ...result,
    segments: [result.segments[0], { ...result.segments[1], start: 1 }]
  }
])("rejects malformed analyzer output %#", (value) => {
  expect(() => decodeLocalChords(value)).toThrow("AudioAnalysisFailed");
});
test("cancel during diagnostic setup releases the file without starting native analysis", async () => {
  let resume!: () => void;
  const pending = new Promise<void>((resolve) => {
    resume = resolve;
  });
  const settingUp = new Promise<void>((started) => {
    jest.spyOn(diagnostics, "beginRecognitionDiagnostics").mockImplementationOnce(async () => {
      started();
      await pending;
      return undefined;
    });
  });
  const task = recognizeLocalSong(jest.fn());
  await settingUp;
  await cancelLocalSong();
  resume();
  await expect(task).rejects.toThrow("Cancelled");
  expect(analyzer.analyzeFile).not.toHaveBeenCalled();
  expect(picker.releaseSong).toHaveBeenCalledWith(selected.token);
  await expect(recognizeLocalSong(jest.fn())).resolves.toMatchObject({ duration: 4 });
  expect(analyzer.analyzeFile).toHaveBeenCalledTimes(1);
});

test("cancelled analysis cannot publish a late result or allow a concurrent request", async () => {
  let finish!: (value: unknown) => void;
  analyzer.analyzeFile.mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      })
  );
  const request = recognizeLocalSong(jest.fn());
  const rejected = expect(request).rejects.toThrow("Cancelled");
  await Promise.resolve();
  await expect(recognizeLocalSong(jest.fn())).rejects.toThrow("Busy");
  await cancelLocalSong();
  finish(result);
  await rejected;
  expect(picker.cancelSelection).toHaveBeenCalledTimes(1);
  expect(analyzer.cancel).toHaveBeenCalledTimes(1);
  expect(picker.releaseSong).toHaveBeenCalledWith(selected.token);
});
test("local recognition requires the platform native analyzer and the iOS Music picker", () => {
  delete NativeModules.LocalMusicPicker;
  expect(localSongChordsSupported()).toBe(false);
  NativeModules.LocalMusicPicker = picker;
  jest.replaceProperty(Platform, "OS", "android");
  expect(localSongChordsSupported()).toBe(true);
  delete NativeModules.OfflineChordAnalysis;
  expect(localSongChordsSupported()).toBe(false);
});
test.each([
  ["Lumen - Гореть", "", "Lumen", "Гореть"],
  ["А-Студио — Джулия", "", "А-Студио", "Джулия"],
  ["Рассвет - Закат", "Группа", "Группа", "Рассвет - Закат"],
  ["Нервы – Моя Леди", "Нервы", "Нервы", "Моя Леди"]
])(
  "recognition fills artist and title for %s",
  async (title, artist, band, song) => {
    picker.pickSong.mockResolvedValueOnce({ ...selected, title, artist });
    const edit = jest.fn();
    await act(async () => {
      screen = Renderer.create(<LocalSongChords onEdit={edit} />);
    });
    expect(edit.mock.calls[0][0]).toMatchObject({
      title: song,
      fk_band: { name: band, search_text_lower: band.toLowerCase() }
    });
  }
);

test("recognition opens the normal editor with the filled draft", async () => {
  const edit = jest.fn();
  await act(async () => {
    screen = Renderer.create(<LocalSongChords onEdit={edit} />);
  });
  expect(picker.pickSong).toHaveBeenCalledTimes(1);
  expect(edit).toHaveBeenCalledWith(
    expect.objectContaining({
      title: "My song",
      content: expect.stringContaining("[Am]")
    }),
    undefined
  );
});
test("closing the preview cancels work and suppresses late navigation", async () => {
  let finish!: (value: unknown) => void;
  analyzer.analyzeFile.mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      })
  );
  const edit = jest.fn();
  await act(async () => {
    screen = Renderer.create(<LocalSongChords onEdit={edit} />);
  });
  await act(async () => screen!.unmount());
  screen = undefined;
  await act(async () => finish(result));
  expect(analyzer.cancel).toHaveBeenCalled();
  expect(edit).not.toHaveBeenCalled();
  expect(picker.releaseSong).toHaveBeenCalledWith(selected.token);
});

test("a cancelled picker cannot start another request before native cancellation finishes", async () => {
  let rejectPick!: (error: Error) => void;
  let acknowledge!: () => void;
  picker.pickSong.mockImplementationOnce(
    () =>
      new Promise((_, reject) => {
        rejectPick = reject;
      })
  );
  picker.cancelSelection.mockImplementationOnce(() =>
    rejectPick(new Error("Cancelled"))
  );
  analyzer.cancel.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        acknowledge = resolve;
      })
  );
  const request = recognizeLocalSong(jest.fn());
  const rejected = expect(request).rejects.toThrow("Cancelled");
  const cancellation = cancelLocalSong();
  await rejected;
  await expect(recognizeLocalSong(jest.fn())).rejects.toThrow("Busy");
  acknowledge();
  await cancellation;
  await expect(recognizeLocalSong(jest.fn())).resolves.toMatchObject({
    title: "My song"
  });
});

test("an unknown-only chart offers another song instead of saving invented chords", async () => {
  analyzer.analyzeFile.mockResolvedValueOnce({
    ...result,
    segments: [{ start: 0, end: 4, chord: "N", confidence: 0 }]
  });
  await act(async () => {
    screen = Renderer.create(<LocalSongChords onEdit={jest.fn()} />);
  });
  expect(
    screen!.root
      .findAllByType(Action)
      .some((node) => node.props.label === "LocalChordsEdit")
  ).toBe(false);
  expect(
    screen!.root
      .findAllByType(Action)
      .some((node) => node.props.label === "LocalChordsChoose")
  ).toBe(true);
});

test("the Dev analysis helper uses only the desktop endpoint", async () => {
  const source = NativeModules.SourceCode;
  NativeModules.SourceCode = {
    scriptURL: "http://192.168.0.234:8081/index.bundle?dev=true"
  };
  const request = jest.spyOn(globalThis, "fetch").mockResolvedValue({
    ok: true,
    status: 200,
    json: async () => ({
      ...result,
      key: "Am",
      title: "Desktop song",
      artist: "Artist"
    })
  } as Response);
  try {
    expect(devChordPreviewURL()).toBe(
      "http://192.168.0.234:8081/__freetune_chords/analyze-local"
    );
    const analysis = await recognizeDevSong(jest.fn());
    expect(request).toHaveBeenCalledWith(
      expect.stringContaining("/__freetune_chords/analyze-local"),
      expect.objectContaining({ method: "POST", credentials: "omit" })
    );
    expect(picker.pickSong).not.toHaveBeenCalled();
    expect(analyzer.analyzeFile).not.toHaveBeenCalled();
    expect(analysis.title).toBe("Desktop song");
  } finally {
    NativeModules.SourceCode = source;
  }
});

test("a production bundle cannot contact the desktop preview", async () => {
  const source = NativeModules.SourceCode;
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, "__DEV__")!;
  NativeModules.SourceCode = {
    scriptURL: "http://192.168.0.234:8081/index.bundle"
  };
  Object.defineProperty(globalThis, "__DEV__", { ...descriptor, value: false });
  const request = jest.spyOn(globalThis, "fetch");
  try {
    expect(devChordPreviewURL()).toBeNull();
    await expect(recognizeDevSong(jest.fn())).rejects.toThrow(
      "AnalysisUnsupported"
    );
    expect(request).not.toHaveBeenCalled();
  } finally {
    Object.defineProperty(globalThis, "__DEV__", descriptor);
    NativeModules.SourceCode = source;
  }
});

test("cancelling a desktop preview aborts transport and rejects a late result", async () => {
  const source = NativeModules.SourceCode;
  NativeModules.SourceCode = {
    scriptURL: "http://192.168.0.234:8081/index.bundle"
  };
  let finish!: (response: Response) => void;
  const request = jest.spyOn(globalThis, "fetch").mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      })
  );
  try {
    const pending = recognizeDevSong(jest.fn());
    const rejected = expect(pending).rejects.toThrow("Cancelled");
    await cancelLocalSong();
    expect(request.mock.calls[0][1]?.signal?.aborted).toBe(true);
    finish({ ok: true, status: 200, json: async () => result } as Response);
    await rejected;
  } finally {
    NativeModules.SourceCode = source;
  }
});

test("the fragment path validates the range and opens only its chords without another audio request", async () => {
  analyzer.analyzeFile.mockResolvedValueOnce({
    ...result,
    segments: [
      { start: 0, end: 2, chord: "Am", confidence: 0.9 },
      { start: 2, end: 4, chord: "C", confidence: 0.9 }
    ]
  });
  const edit = jest.fn();
  await act(async () => {
    screen = Renderer.create(<LocalSongChords onEdit={edit} selectFragment />);
  });
  const inputs = screen!.root.findAllByType(TextInput);
  const open = () =>
    screen!.root
      .findAllByType(Action)
      .find((node) => node.props.label === "LocalChordsFragmentOpen")!;
  expect(edit).not.toHaveBeenCalled();
  await act(async () => inputs[0].props.onChangeText("4"));
  expect(open().props.disabled).toBe(true);
  await act(async () => inputs[0].props.onChangeText("0:02.5"));
  expect(open().props.disabled).toBe(false);
  await act(async () => open().props.onPress());
  expect(edit).toHaveBeenCalledWith(
    expect.objectContaining({ content: expect.stringContaining("[C]") }),
    undefined
  );
  expect(edit.mock.calls[0][0].content).not.toContain("[Am]");
  expect(analyzer.analyzeFile).toHaveBeenCalledTimes(1);
});

test("a note-only fragment opens for a ringing second guitar but not an empty gap", async () => {
  const part = (start: number, midi: number) => ({
    duration: result.duration,
    noteEventsVersion: 1,
    noteEvents: [
      { start, end: start + 0.25, midi, noteEvidence: 0.85, onsetEvidence: 0.9 }
    ]
  });
  analyzer.analyzeFile.mockResolvedValueOnce({
    ...result,
    ...part(1, 48),
    segments: [{ start: 0, end: 4, chord: "N", confidence: 0 }],
    guitarParts: [part(1, 40), part(3, 64)]
  });
  const edit = jest.fn();
  await act(async () => {
    screen = Renderer.create(<LocalSongChords onEdit={edit} selectFragment />);
  });
  const inputs = screen!.root.findAllByType(TextInput);
  const open = () =>
    screen!.root
      .findAllByType(Action)
      .find((node) => node.props.label === "LocalChordsFragmentOpen")!;
  await act(async () => {
    inputs[0].props.onChangeText("1.25");
    inputs[1].props.onChangeText("3");
  });
  expect(open().props.disabled).toBe(true);
  await act(async () => open().props.onPress());
  expect(edit).not.toHaveBeenCalled();
  await act(async () => {
    inputs[0].props.onChangeText("3.125");
    inputs[1].props.onChangeText("4");
  });
  expect(open().props.disabled).toBe(false);
  await act(async () => open().props.onPress());
  expect(edit.mock.calls[0][0].tablature).toMatchObject({
    notes: [],
    tracks: [{ notes: [{ tick: 0, duration: 6, string: 5, fret: 0 }] }]
  });
  expect(analyzer.analyzeFile).toHaveBeenCalledTimes(1);
});

test("fragment boundaries preserve source timestamps for preview and trim aligned editor data", () => {
  const data = {
    title: "Song",
    artist: "",
    duration: 4.004,
    segments: [
      { start: 0, end: 2, chord: "Am", confidence: 1 },
      { start: 3, end: 4.004, chord: "C", confidence: 1 }
    ],
    lyricWords: [
      { start: 0, end: 1.5, word: "before" },
      { start: 2.25, end: 3.75, word: "inside" }
    ],
    accompaniment: {
      tempo: 60,
      sections: [
        {
          start: 1,
          end: 4,
          phase: 1,
          preset: "preset",
          kind: "strum" as const,
          fit: 1
        }
      ]
    },
    tablature: {
      version: 3 as const,
      tempo: 60,
      beatsPerBar: 4,
      notes: [{ tick: 24, duration: 48, string: 5, fret: 3 }],
      rests: [{ tick: 72, duration: 24 }],
      chords: [{ tick: 72, name: "C" }]
    }
  };
  expect(parseChordRange("0:00", "0:04.00", data.duration)).toEqual({
    start: 0,
    end: data.duration
  });
  expect(parseChordRange("2", "1", data.duration)).toBeNull();
  const range = { start: 1.5, end: 3.5 };
  expect(chordSection(data, range).rows).toMatchObject([
    {
      kind: "chord",
      chord: "Am",
      start: 1.5,
      end: 2,
      sourceStart: 0,
      startClipped: true
    },
    { kind: "gap", start: 2, end: 3 },
    { kind: "chord", chord: "C", start: 3, end: 3.5, endClipped: true }
  ]);
  const fragment = localSongFragment(data, range);
  expect(fragment.duration).toBe(2);
  expect(fragment.segments).toMatchObject([
    { start: 0, end: 0.5, chord: "Am" },
    { start: 1.5, end: 2, chord: "C" }
  ]);
  expect(fragment.lyricWords).toEqual([
    { start: 0.75, end: 2, word: "inside" }
  ]);
  expect(fragment.accompaniment?.sections[0]).toMatchObject({
    start: 0,
    end: 2,
    phase: -0.5
  });
  expect(fragment.tablature).toMatchObject({
    notes: [{ tick: 0, duration: 36, string: 5, fret: 3 }],
    rests: [{ tick: 36, duration: 12 }],
    chords: [{ tick: 36, name: "C" }]
  });
  expect(data.tablature.notes[0].tick).toBe(24);
});

test("accepts native extensions and slash bass without rounding a fractional source tempo", () => {
  const chords = [
    "Am9/E",
    "Bm7b5",
    "D7sus4/A",
    "Gmaj9/B",
    "F7#9",
    "GmMaj7",
    "Cdim7",
    "A7b5"
  ];
  const raw = {
    ...result,
    duration: chords.length,
    tempo: 119.625,
    segments: chords.map((chord, i) => ({
      start: i,
      end: i + 1,
      chord,
      confidence: 0.7
    }))
  };
  const chart = decodeLocalChords(raw);
  expect(chart.segments.map((s) => s.chord)).toEqual(chords);
  expect(() =>
    decodeLocalChords({
      ...raw,
      segments: [{ ...raw.segments[0], chord: "A9/invalid" }]
    })
  ).toThrow();
  expect(
    localChordDraft(
      { ...chart, tempo: raw.tempo, title: "", artist: "" },
      "Test"
    ).tempo
  ).toBe(raw.tempo);
});
