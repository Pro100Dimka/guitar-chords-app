import React from "react";
import Renderer, { act } from "react-test-renderer";
import { NativeModules, Platform } from "react-native";
import {
  cancelLocalSong,
  devChordPreviewURL,
  recognizeDevSong,
  decodeLocalChords,
  localChordDraft,
  localSongChordsSupported,
  recognizeLocalSong
} from "../src/components/local-song-chords";
import LocalSongChords from "../src/screens/library/local-song-chords";
import { Action } from "../src/screens/song/tools";
import * as lyricsService from "../src/components/song-lyrics-service";
import { usePreferences } from "../src/components/preferences";
import { recordedGuitarTablature } from "../src/components/recorded-guitar-tablature";

jest.mock("react-i18next", () => ({ useTranslation: () => ({ t: String }) }));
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
  releaseSong: jest.fn(),
  cancelSelection: jest.fn()
};
const analyzer = { analyzeFile: jest.fn(), cancel: jest.fn() };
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

test("changes a strum voicing on a sustained bass note supported by guitar", () => {
  const tempo = 120;
  const tab = recordedGuitarTablature(
    {
      tempo,
      transients: [2, 2.125, 2.25, 2.375, 2.5],
      noteEventsVersion: 1,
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

test("drops a non-repeating broadband transient with no pitched guitar onset", () => {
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
  expect(mono?.notes.some(({ tick }) => tick === 102)).toBe(true);
  const stereo = recordedGuitarTablature(
    {
      ...input,
      pannedChannelNoteEvidence: {
        noteEventsVersion: 1,
        noteEvents: [],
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
  usePreferences.setState({ lyricsCloudConsent: 0 });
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
  await Promise.resolve();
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

test("import waits for audio-upload consent instead of opening the picker", async () => {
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
  const choose = screen!.root
    .findAllByType(Action)
    .find((node) => node.props.label === "LocalChordsCloudChoose")!;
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
  expect(picker.pickSong).toHaveBeenCalledTimes(2);
  expect(
    screen!.root
      .findAllByType(Action)
      .some((node) => node.props.label === "LocalChordsCloudChoose")
  ).toBe(false);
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

test("the Dev preview uses only the desktop endpoint and opens the editor directly", async () => {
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
    const edit = jest.fn();
    await act(async () => {
      screen = Renderer.create(<LocalSongChords previewOnPC onEdit={edit} />);
    });
    expect(request).toHaveBeenCalledWith(
      expect.stringContaining("/__freetune_chords/analyze-local"),
      expect.objectContaining({ method: "POST", credentials: "omit" })
    );
    expect(picker.pickSong).not.toHaveBeenCalled();
    expect(analyzer.analyzeFile).not.toHaveBeenCalled();
    expect(edit).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Desktop song" }),
      undefined
    );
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
