import { usePreferences } from "../src/components/preferences";
import { defaultMetronome } from "../src/components/metronome-settings";
import { yamahaGrooveWave } from "../src/components/yamaha-groove";
import React from "react";
import Renderer, { act } from "react-test-renderer";
import {
  TablatureTransport,
  useTablature,
  useTablaturePosition
} from "../src/screens/play/use-tablature";
import {
  performanceAudio,
  type ScheduledScoreNote
} from "../src/components/performance-audio";
import { warmGuitar } from "../src/components/guitar-audio";
import { defaultTabPractice } from "../src/components/tablature-practice";
import {
  emptyTablature,
  normalizeTablature,
  tabNotesByString,
  tablatureLength,
  TAB_MAX_BARS,
  TAB_MAX_NOTES,
  TAB_TICKS_PER_BEAT,
  Tablature
} from "../src/components/tablature";

jest.mock("../src/components/guitar-audio", () => ({
  ...jest.requireActual("../src/components/guitar-audio"),
  warmGuitar: jest.fn().mockResolvedValue(undefined)
}));
jest.mock("../src/components/performance-audio", () => ({
  performanceAudio: {
    scoreSchedulingSupported: false,
    multiTrackScoreSupported: false,
    scheduleScoreNotes: jest.fn(),
    listenScoreDelay: jest.fn(),
    cancelScoreNotes: jest.fn(),
    releaseScoreString: jest.fn(),
    guitarString: jest.fn(),
    stopGuitarString: jest.fn(),
    metronomeBeat: jest.fn(),
    stopMetronomeBeats: jest.fn(),
    hasMetronomeVoice: false,
    drumGrooveLoopSupported: false,
    prepareGuitar: jest.fn(),
    dynamicGuitarString: jest.fn(),
    prepareGuitarHaptics: jest.fn(),
    startDrumGroove: jest.fn(),
    updateDrumGroove: jest.fn(),
    stopDrumGroove: jest.fn()
  }
}));

const score = (notes: Tablature["notes"]): Tablature =>
  normalizeTablature({ ...emptyTablature(), notes })!;
const timerClock = () =>
  (globalThis as typeof globalThis & { performance: { now: () => number } })
    .performance;
let transport: TablatureTransport;
let onNotes: jest.Mock;

test.each([
  { transpose: 0, extended: false },
  { transpose: 2, extended: false },
  { transpose: 0, extended: true },
  { transpose: 2, extended: true }
])("guitar and bass keep independent samples at transpose $transpose (extended: $extended)", async ({ transpose, extended }) => {
  performanceAudio.extendedScoreQueue = extended;
  performanceAudio.multiTrackScoreSupported = true;
  performanceAudio.scoreSchedulingSupported = true;
  const part = score([{ string: 0, fret: 0, tick: 0, duration: 24 }]);
  const bass = { ...part, instrument: "bass" as const, tuning: [26, 33, 38, 43] };
  expect(transport.replaceTab({ ...part, tracks: [bass] }, undefined, transpose)).toBe(true);
  await transport.play();
  const events = jest.mocked(performanceAudio.scheduleScoreNotes).mock.calls.flatMap(call => call[2]);
  const rate = Math.round(48000 * 2 ** ((transpose - 2) / 12));
  if (!extended) {
    // A full beat exceeds the original bridge's 250 ms gate limit.
    expect(events).toHaveLength(0);
    expect(performanceAudio.guitarString).toHaveBeenCalledWith(`440:${40 + transpose}:string0`, 0);
    expect(performanceAudio.guitarString).toHaveBeenCalledWith(`bass:finger:0:0:${rate}:1`, 7);
    return;
  }
  expect(events).toHaveLength(2);
  expect(events).toEqual(expect.arrayContaining([
    expect.objectContaining({ string: 0, atMs: 0, key: `440:${40 + transpose}:string0` }),
    expect.objectContaining({ string: 7, atMs: 0, key: `bass:finger:0:0:${rate}:1` })
  ]));
  expect(transport.getSnapshot().tab.tracks?.[0].tuning).toEqual(bass.tuning);
});

test.each(["js", "native", "extended"])("live mix changes keep time and route subsequent attacks (%s)", async (queue) => {
  const native = queue !== "js";
  performanceAudio.extendedScoreQueue = queue === "extended";
  performanceAudio.multiTrackScoreSupported = true;
  performanceAudio.scoreSchedulingSupported = native;
  const part = score(Array.from({length:16}, (_,i) => ({
    fret: 0, tick: i*6, duration: 3, string: 0
  })));
  transport.replaceTab({...part, tempo:120, tracks:[{...part,trackName:"Вокал"}]});
  await transport.play();
  const clock=transport.getPlaybackMotion(96)?.clock;
  expect(clock).toBeDefined();
  const scheduled=jest.mocked(performanceAudio.scheduleScoreNotes);
  const direct=jest.mocked(performanceAudio.guitarString);
  const keys=()=>native ? scheduled.mock.calls.flatMap(call=>call[2].map(e=>e.key)) : direct.mock.calls.map(call=>call[0]);
  expect(keys()).toEqual(expect.arrayContaining(["440:40:string0:v70","440:40:string0"]));
  await jest.advanceTimersByTimeAsync(60);
  for(const [track,mode,expected] of [
    [0,"muted",["440:40:string0"]],
    [0,"solo",["440:40:string0:v70"]],
    [0,"solo",["440:40:string0"]],
    [0,"muted",["440:40:string0:v70","440:40:string0"]]
  ] as const){
    scheduled.mockClear();
    direct.mockClear();
    const before=transport.getPlaybackPosition();
    transport.toggleTrackMix(track,mode);
    expect(transport.getPlaybackMotion(96)?.clock).toBe(clock);
    await jest.advanceTimersByTimeAsync(125);
    expect(transport.getSnapshot().status).toBe("playing");
    expect(transport.getPlaybackPosition()-before).toBeCloseTo(6);
    expect([...new Set(keys())]).toEqual(expected);
  }
});

test("track levels follow score slots without shifting attacks or changing notes", async () => {
  performanceAudio.multiTrackScoreSupported = true;
  performanceAudio.scoreSchedulingSupported = true;
  const part = score([{ fret: 0, tick: 0, duration: 3, string: 0 }]);
  transport.replaceTab({
    ...part,
    tracks: [{ ...part, instrument: "drums" }, part]
  });
  const original = transport.getSnapshot().tab;
  transport.setPractice({ ...defaultTabPractice(), trackVolumes: [50, 0, 75] });
  await transport.play();
  const events = jest.mocked(performanceAudio.scheduleScoreNotes).mock.calls.flatMap(call => call[2]);
  expect(events.map(event => event.key)).toEqual([
    "440:40:string0:v50", "score:drum:kick:v0", "440:40:string0:v75"
  ]);
  expect(new Set(events.map(event => event.atMs)).size).toBe(1);
  expect(transport.getSnapshot().tab).toBe(original);
});

test.each([false, true])("song transposition follows pitched tracks only and resets on a normal load (extended %s)", async (extended) => {
  performanceAudio.multiTrackScoreSupported = true;
  performanceAudio.scoreSchedulingSupported = true;
  performanceAudio.extendedScoreQueue = extended;
  const part = score([{ tick: 0, string: 0, fret: 0, duration: 24 }]);
  const tab = {
    ...part,
    tracks: [
      { ...part, instrument: "drums" as const },
      { ...part, tuning: [24, 33, 38, 43, 47, 52] }
    ]
  };
  const queue = jest.mocked(performanceAudio.scheduleScoreNotes);
  const attacks = jest.mocked(performanceAudio.guitarString);
  for (const shift of [-11, 11, undefined]) {
    queue.mockClear();
    attacks.mockClear();
    expect(transport.replaceTab(tab, undefined, shift)).toBe(true);
    await transport.play();
    const keys = extended
      ? queue.mock.calls.flatMap(call => call[2].map(event => event.key))
      : attacks.mock.calls.map(call => call[0]);
    expect(keys).toEqual([
      `440:${40 + (shift ?? 0)}:string0`,
      "score:drum:kick",
      `440:${24 + (shift ?? 0)}:string0`
    ]);
    expect(transport.getSnapshot().tab.tracks?.[1].tuning?.[0]).toBe(24);
  }
});

test("a closed hat cuts the ringing open hat on its own drum track", async () => {
  performanceAudio.multiTrackScoreSupported = true;
  performanceAudio.scoreSchedulingSupported = true;
  performanceAudio.extendedScoreQueue = true;
  const hit = { fret: 0, tick: 0, duration: 3 };
  const drums = {
    ...emptyTablature(120),
    instrument: "drums" as const,
    notes: [{ ...hit, string: 4 }, { ...hit, string: 3, tick: 6 }]
  };
  transport.replaceTab({ ...emptyTablature(120), tracks: [drums] });
  await transport.play();
  const events = jest.mocked(performanceAudio.scheduleScoreNotes)
    .mock.calls.flatMap(call => call[2]);
  const open = events.find(e => e.key === "score:drum:hatOpen")!;
  const close = events.find(e => e.key === "score:drum:hat")!;
  expect(open.endMs).toBeCloseTo(close.atMs);
  expect(open.endMs).toBeGreaterThan(open.atMs);
});

test("drum hits are prepared and scheduled on their own lanes alongside guitar", async () => {
  performanceAudio.multiTrackScoreSupported = true;
  performanceAudio.scoreSchedulingSupported = true;
  const hit = { fret: 0, tick: 0, duration: 3 };
  const guitar = { ...hit, string: 0 };
  const drums = {
    ...emptyTablature(),
    instrument: "drums" as const,
    notes: [
      { ...hit, string: 0 },
      { ...hit, string: 3 }
    ]
  };
  expect(transport.replaceTab({ ...score([guitar]), tracks: [drums] })).toBe(
    true
  );
  await transport.play();
  expect(performanceAudio.prepareGuitar).toHaveBeenCalledWith(
    "score:drum:kick",
    expect.stringMatching(/^UklGR/)
  );
  expect(performanceAudio.prepareGuitar).toHaveBeenCalledWith(
    "score:drum:hat",
    expect.stringMatching(/^UklGR/)
  );
  const events = jest
    .mocked(performanceAudio.scheduleScoreNotes)
    .mock.calls.flatMap((call) => call[2]);
  expect(events).toEqual([
    expect.objectContaining({ key: "440:40:string0", string: 0 }),
    expect.objectContaining({ key: "score:drum:kick", string: 7 }),
    expect.objectContaining({ key: "score:drum:hat", string: 10 })
  ]);
  expect(new Set(events.map(({ atMs }) => atMs)).size).toBe(1);
  expect(onNotes).toHaveBeenCalledWith([expect.objectContaining(guitar)]);

  transport.pause();
  transport.replaceTab({
    ...score([guitar]),
    tracks: [{ ...drums, solo: true }]
  });
  jest.mocked(performanceAudio.scheduleScoreNotes).mockClear();
  transport.rewind();
  await transport.play();
  expect(
    jest
      .mocked(performanceAudio.scheduleScoreNotes)
      .mock.calls.flatMap((call) => call[2])
      .map(({ key }) => key)
  ).toEqual(["score:drum:kick", "score:drum:hat"]);
});
beforeEach(() => {
  jest.useFakeTimers();
  usePreferences.setState({ metronome: defaultMetronome });
  jest.clearAllMocks();
  jest.mocked(warmGuitar).mockResolvedValue(undefined);
  onNotes = jest.fn();
  transport = new TablatureTransport(onNotes);
  transport.setActive(true);
});
afterEach(() => {
  transport.setActive(false);
  performanceAudio.scoreSchedulingSupported = false;
  performanceAudio.extendedScoreQueue = false;
  performanceAudio.multiTrackScoreSupported = false;
  performanceAudio.hasMetronomeVoice = false;
  performanceAudio.drumGrooveLoopSupported = false;
  jest.mocked(performanceAudio.scheduleScoreNotes).mockReset();
  jest.mocked(performanceAudio.guitarString).mockReset();
  performanceAudio.setScoreSampleCount = undefined;
  jest.restoreAllMocks();
  jest.useRealTimers();
});

test.each([
  [137, 3], // 32nd notes at a common practice tempo
  [200, 0.75] // 128th notes, shorter than the playhead refresh interval
])(
  "schedules every written attack in a fast run at %s BPM (%s ticks)",
  async (tempo, duration) => {
    const notes = Array.from({ length: 32 }, (_, index) => ({
      string: 0,
      fret: index % 2,
      tick: index * duration,
      duration
    }));
    expect(
      transport.replaceTab({ ...emptyTablature(tempo), version: 3, notes })
    ).toBe(true);
    const attacks: number[] = [];
    jest.mocked(performanceAudio.guitarString).mockImplementation(() => {
      attacks.push(timerClock().now());
    });
    const start = timerClock().now();
    const msPerTick = 60000 / (tempo * TAB_TICKS_PER_BEAT);
    await transport.play();
    await jest.advanceTimersByTimeAsync(
      Math.ceil(notes.length * duration * msPerTick)
    );
    expect(attacks).toHaveLength(notes.length);
    notes.forEach((note, index) => {
      const lateness = attacks[index] - start - note.tick * msPerTick;
      expect(lateness).toBeGreaterThanOrEqual(-0.00001);
      expect(lateness).toBeLessThan(1.00001);
    });
    jest.mocked(performanceAudio.guitarString).mockReset();
  }
);

const fastScore = (): Tablature => ({
  ...emptyTablature(200),
  version: 3,
  notes: Array.from({ length: 32 }, (_, index) => ({
    string: 0,
    fret: index % 2,
    tick: index * 0.75,
    duration: 0.75
  }))
});

test.each([false, true])(
  "JS callbacks delayed 75 ms across a fast phrase (native queue %s)",
  async (enabled) => {
    let clock = 0;
    jest.spyOn(timerClock(), "now").mockImplementation(() => clock);
    performanceAudio.scoreSchedulingSupported = enabled;
    const attacks: number[] = [];
    const batch = jest.mocked(performanceAudio.scheduleScoreNotes);
    batch.mockImplementation((_session, elapsed, events) => {
      for (const { atMs, endMs } of events) {
        expect(atMs - elapsed).toBeLessThanOrEqual(240);
        expect(endMs).toBeGreaterThan(atMs);
        attacks.push(clock - elapsed + atMs);
      }
    });
    jest
      .mocked(performanceAudio.guitarString)
      .mockImplementation(() => attacks.push(clock));
    transport.replaceTab(fastScore());
    await transport.play();
    // The audio thread can consume only commands it has already received.
    // Reserve the first 8 attacks before JS is allowed another callback.
    if (enabled)
      expect(attacks.slice(0, 8)).toEqual(
        Array.from({ length: 8 }, (_, i) => i * 9.375)
      );
    for (clock = 75; clock <= 300; clock += 75)
      await jest.advanceTimersByTimeAsync(25);
    expect(attacks).toEqual(
      enabled
        ? Array.from({ length: 32 }, (_, i) => i * 9.375)
        : [0, 75, 150, 225]
    );
    if (enabled) expect(performanceAudio.guitarString).not.toHaveBeenCalled();
    jest.mocked(performanceAudio.guitarString).mockReset();
  }
);

test("cached playback skips the transient preparation render", async () => {
  transport.replaceTab(score([{ string: 0, fret: 3, tick: 0 }]));
  transport.primePlay();
  transport.releasePlayPress();
  const statuses: string[] = [];
  const unsubscribe = transport.subscribe(() =>
    statuses.push(transport.getSnapshot().status)
  );
  const playing = transport.play();
  expect(transport.getSnapshot().status).toBe("preparing");
  await playing;
  await jest.advanceTimersByTimeAsync(64);
  unsubscribe();
  expect(statuses[0]).toBe("playing");
  expect(statuses).not.toContain("preparing");
});

test("slow preparation remains visible and cancellable", async () => {
  transport.replaceTab(score([{ string: 0, fret: 3, tick: 0 }]));
  transport.primePlay();
  transport.releasePlayPress();
  let ready!: () => void;
  jest.mocked(warmGuitar).mockImplementationOnce(
    () => new Promise<void>((resolve) => (ready = resolve))
  );
  const statuses: string[] = [];
  const unsubscribe = transport.subscribe(() =>
    statuses.push(transport.getSnapshot().status)
  );
  const playing = transport.play();
  await jest.advanceTimersByTimeAsync(64);
  expect(statuses).toEqual(["preparing"]);
  transport.pause();
  ready();
  await playing;
  unsubscribe();
  expect(statuses).toEqual(["preparing", "idle"]);
  expect(performanceAudio.guitarString).not.toHaveBeenCalled();
});

test("the first native attacks are ready before Playing subscribers can block JS", async () => {
  let clock = 0;
  jest.spyOn(timerClock(), "now").mockImplementation(() => clock);
  performanceAudio.scoreSchedulingSupported = true;
  const submitted: number[] = [];
  jest
    .mocked(performanceAudio.scheduleScoreNotes)
    .mockImplementation((_session, elapsed, events) => {
      submitted.push(...events.map(({ atMs }) => clock - elapsed + atMs));
    });
  transport.replaceTab(fastScore());
  const unsubscribe = transport.subscribe(() => {
    if (transport.getSnapshot().status === "playing") clock = 75;
  });
  await transport.play();
  unsubscribe();
  expect(submitted.slice(0, 9)).toEqual(
    Array.from({ length: 9 }, (_, i) => i * 9.375)
  );
  expect(performanceAudio.guitarString).not.toHaveBeenCalled();
});

test("opening queue setup does not consume the first note or advance the cursor", async () => {
  let clock = 0;
  jest.spyOn(timerClock(), "now").mockImplementation(() => clock);
  performanceAudio.scoreSchedulingSupported = true;
  performanceAudio.extendedScoreQueue = true;
  jest.mocked(performanceAudio.listenScoreDelay).mockImplementationOnce(() => {
    clock += 45;
    return { remove: jest.fn() };
  });
  transport.replaceTab({
    ...emptyTablature(120),
    notes: [
      { string: 2, fret: 1, tick: 0, duration: 3 },
      { string: 1, fret: 4, tick: 12, duration: 3 }
    ]
  });
  await transport.play();
  const [, elapsed, notes] = jest.mocked(performanceAudio.scheduleScoreNotes).mock.calls[0];
  expect(notes[0].endMs - elapsed).toBeCloseTo(62.5);
  expect(notes[1].atMs - elapsed).toBeCloseTo(250);
  expect(transport.getPlaybackPosition()).toBeCloseTo(0);
  clock += 250;
  expect(transport.getPlaybackPosition()).toBeCloseTo(12);
});

test("opening queue setup preserves the downbeat established by the count-in", async () => {
  let clock = 0;
  jest.spyOn(timerClock(), "now").mockImplementation(() => clock);
  performanceAudio.scoreSchedulingSupported = true;
  performanceAudio.extendedScoreQueue = true;
  jest.mocked(performanceAudio.listenScoreDelay).mockImplementationOnce(() => {
    clock += 15;
    return { remove: jest.fn() };
  });
  transport.replaceTab({
    ...emptyTablature(120),
    notes: [
      { string: 2, fret: 1, tick: 0, duration: 3 },
      { string: 1, fret: 4, tick: 12, duration: 3 }
    ]
  });
  transport.setPractice({ ...defaultTabPractice(), countInBars: 1 });
  await transport.play();
  expect(performanceAudio.scheduleScoreNotes).not.toHaveBeenCalled();
  clock = 2005;
  // Run the overdue pulse with the simulated audio clock already advanced.
  await jest.advanceTimersToNextTimerAsync();
  const [, elapsed, notes] = jest.mocked(performanceAudio.scheduleScoreNotes).mock.calls[0];
  expect(notes[0].endMs - elapsed).toBeCloseTo(42.5);
  expect(notes[1].atMs - elapsed).toBeCloseTo(230);
  clock = 2250;
  expect(transport.getPlaybackPosition()).toBeCloseTo(12);
});

test("independent sixteenth notes at 66 BPM use the native score clock", async () => {
  let clock = 0;
  jest.spyOn(timerClock(), "now").mockImplementation(() => clock);
  performanceAudio.scoreSchedulingSupported = true;
  transport.replaceTab({
    ...emptyTablature(66),
    notes: [
      { string: 4, fret: 2, tick: 0, duration: 6 },
      { string: 4, fret: 5, tick: 6, duration: 6 }
    ]
  });
  await transport.play();
  clock = 150;
  await jest.advanceTimersByTimeAsync(25);

  const scheduled = jest
    .mocked(performanceAudio.scheduleScoreNotes)
    .mock.calls.flatMap(([, , notes]) => notes);
  expect(scheduled).toHaveLength(2);
  expect(scheduled[0].endMs).toBeCloseTo(60000 / 66 / 4);
  expect(scheduled[1].atMs).toBeCloseTo(scheduled[0].endMs);
  expect(scheduled[1].endMs - scheduled[1].atMs).toBeCloseTo(
    scheduled[0].endMs
  );
  expect(performanceAudio.guitarString).not.toHaveBeenCalled();
});

test.each([false, true])(
  "a held opening chord reaches audio before rendering Playing (native queue %s)",
  async (scheduled) => {
    let clock = 0;
    const attacks: number[] = [];
    jest.spyOn(timerClock(), "now").mockImplementation(() => clock);
    performanceAudio.scoreSchedulingSupported = scheduled;
    jest.mocked(performanceAudio.guitarString).mockImplementation(() => {
      attacks.push(clock);
    });
    const scoreWithChord = score(
      [0, 1, 2].map((string) => ({ string, fret: 2, duration: 24, tick: 0 }))
    );
    transport.replaceTab(scoreWithChord);
    const unsubscribe = transport.subscribe(() => {
      if (transport.getSnapshot().status === "playing") clock = 80;
    });
    await transport.play();
    unsubscribe();
    expect(attacks).toEqual([0, 0, 0]);
    jest.mocked(performanceAudio.guitarString).mockReset();
  }
);

test("idle preload covers the extended opening queue and switches to the final solo", async () => {
  performanceAudio.scoreSchedulingSupported = true;
  performanceAudio.extendedScoreQueue = true;
  performanceAudio.multiTrackScoreSupported = true;
  const part = (fret: number) => score([0, 96, 192, 198].map((tick, index) => ({
    tick, duration: 3, string: 0, fret: fret + index
  })));
  transport.replaceTab({ ...part(0), tempo: 120, tracks: [{ ...part(5), muted: true }] });
  const warmed = new Set<number>();
  jest.mocked(warmGuitar).mockImplementation(async ([pitch]) => { warmed.add(pitch); });
  transport.primePlay();
  await jest.advanceTimersByTimeAsync(100);
  expect([...warmed]).toEqual([40, 41, 42]);
  transport.toggleTrackMix(1, "muted");
  transport.toggleTrackMix(1, "solo");
  transport.primePlay();
  await jest.advanceTimersByTimeAsync(100);
  expect([...warmed]).toEqual([40, 41, 42, 45, 46, 47]);
  expect(performanceAudio.scheduleScoreNotes).not.toHaveBeenCalled();
  expect(performanceAudio.guitarString).not.toHaveBeenCalled();
  await transport.play();
  const notes = jest.mocked(performanceAudio.scheduleScoreNotes).mock.calls.flatMap(call => call[2]);
  expect(notes.map(n => [n.string, n.atMs])).toEqual([[7, 0], [7, 2000], [7, 4000]]);
});

test("a Play press prepares silently, and the accepted release adopts its live work", async () => {
  const pending = new Map<number, Promise<void>>();
  const finish: (() => void)[] = [];
  const signals = new Set<AbortSignal>();
  jest.mocked(warmGuitar).mockImplementation(([midi], _a, signal) => {
    signals.add(signal);
    let task = pending.get(midi);
    if (!task) {
      task = new Promise<void>((resolve) => finish.push(resolve));
      pending.set(midi, task);
    }
    return task;
  });
  transport.replaceTab(
    score([0, 1].map((string) => ({ string, fret: 2, duration: 24, tick: 0 })))
  );
  transport.primePlay();
  expect(warmGuitar).toHaveBeenCalledTimes(1);
  expect(transport.getSnapshot().status).toBe("idle");
  expect(performanceAudio.guitarString).not.toHaveBeenCalled();
  transport.releasePlayPress();
  const playing = transport.play();
  jest.runAllTicks();
  expect(signals.size).toBe(1);
  expect([...signals][0].aborted).toBe(false);
  expect(finish).toHaveLength(2);
  finish.forEach((resolve) => resolve());
  await playing;
  expect(performanceAudio.guitarString).toHaveBeenCalledTimes(2);
});

test("accepting a long Play press rechecks a sample evicted from the native cache", async () => {
  let resident = false;
  jest.mocked(warmGuitar).mockImplementation(async () => {
    resident = true;
  });
  transport.replaceTab(score([{ string: 0, fret: 2, tick: 0, duration: 24 }]));
  transport.primePlay();
  await Promise.resolve();
  expect(resident).toBe(true);
  resident = false;
  let heard = false;
  jest.mocked(performanceAudio.guitarString).mockImplementationOnce(() => {
    heard = resident;
  });
  transport.releasePlayPress();
  await transport.play();
  expect(heard).toBe(true);
});

test.each(["drag", "blur", "seek", "tempo"] as const)(
  "a canceled Play press stops preparing without sounding (%s)",
  async (action) => {
    let finish!: () => void;
    jest.mocked(warmGuitar).mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        })
    );
    transport.replaceTab(
      score([0, 1].map((string) => ({ string, fret: 2, tick: 0 })))
    );
    transport.primePlay();
    const signal = jest.mocked(warmGuitar).mock.calls[0][2];
    if (action === "drag") {
      transport.releasePlayPress();
      jest.runAllTicks();
    }
    if (action === "blur") transport.setActive(false);
    if (action === "seek") transport.seek(5);
    if (action === "tempo") transport.setSpeed(0.5);
    expect(signal.aborted).toBe(true);
    finish();
    await Promise.resolve();
    expect(warmGuitar).toHaveBeenCalledTimes(1);
    expect(transport.getSnapshot().status).toBe("idle");
    expect(performanceAudio.guitarString).not.toHaveBeenCalled();
  }
);

test("a clock change during a JS stall hands off only the latest sounding attack on a repeated string", async () => {
  let clock = 0;
  jest.spyOn(timerClock(), "now").mockImplementation(() => clock);
  performanceAudio.scoreSchedulingSupported = true;
  transport.replaceTab(fastScore());
  await transport.play();
  const session = jest.mocked(performanceAudio.scheduleScoreNotes).mock
    .calls[0][0];
  clock = 21;
  transport.setSpeed(0.5);
  expect(performanceAudio.cancelScoreNotes).toHaveBeenCalledWith(
    session,
    [18.75, -1, -1, -1, -1, -1]
  );
  const future = jest
    .mocked(performanceAudio.scheduleScoreNotes)
    .mock.calls.at(-1)!;
  expect(future[0]).toBeGreaterThan(session);
  expect(future[2][0].atMs).toBeCloseTo(14.25);
  clock = 36;
  await jest.advanceTimersByTimeAsync(15);
  expect(performanceAudio.releaseScoreString).toHaveBeenCalledWith(
    session,
    0,
    18.75
  );
});

test("a stall longer than the native horizon never replays the expired part as a burst", async () => {
  let clock = 0;
  jest.spyOn(timerClock(), "now").mockImplementation(() => clock);
  performanceAudio.scoreSchedulingSupported = true;
  transport.replaceTab(fastScore());
  await transport.play();
  const batch = jest.mocked(performanceAudio.scheduleScoreNotes);
  expect(batch.mock.calls[0][2].at(-1)!.atMs).toBe(234.375);
  clock = 243.75;
  await jest.advanceTimersByTimeAsync(1 + 9);
  expect(performanceAudio.guitarString).not.toHaveBeenCalled();
  expect(batch).toHaveBeenCalledTimes(2);
  const resumed = batch.mock.calls[1][2];
  expect(resumed[0].atMs).toBe(clock);
  expect(resumed.every(({ atMs }) => atMs >= clock)).toBe(true);
});

test("seeking cancels the old window before a different range starts, and backgrounding clears the replacement", async () => {
  performanceAudio.scoreSchedulingSupported = true;
  transport.replaceTab(fastScore());
  const batch = jest.mocked(performanceAudio.scheduleScoreNotes);
  const cancel = jest.mocked(performanceAudio.cancelScoreNotes);
  await transport.play();
  const first = batch.mock.calls[0][0];
  await jest.advanceTimersByTimeAsync(5);
  transport.seek(6.75);
  expect(cancel).toHaveBeenCalledWith(first, []);
  transport.setRange({ start: 6.75, end: 9 });
  await transport.play();
  const [second, , events] = batch.mock.calls.at(-1)!;
  expect(second).toBeGreaterThan(first);
  expect(events.map(({ atMs, endMs, key }) => [atMs, endMs, key])).toEqual([
    [0, 9.375, "440:41:string0"],
    [9.375, 18.75, "440:40:string0"],
    [18.75, 28.125, "440:41:string0"]
  ]);
  transport.setActive(false);
  expect(cancel).toHaveBeenLastCalledWith(second, []);
  const calls = batch.mock.calls.length;
  await jest.advanceTimersByTimeAsync(150);
  expect(batch).toHaveBeenCalledTimes(calls);
});

test("a tempo change preserves an already sounding queued note and replaces future attacks at the new tempo", async () => {
  performanceAudio.scoreSchedulingSupported = true;
  transport.replaceTab({
    ...emptyTablature(200),
    version: 3,
    notes: [
      { string: 0, fret: 2, tick: 0, duration: 3 },
      { string: 1, fret: 4, tick: 6, duration: 0.75 }
    ]
  });
  const batch = jest.mocked(performanceAudio.scheduleScoreNotes);
  await transport.play();
  expect(
    batch.mock.calls[0][2].map(({ atMs, endMs }) => [atMs, endMs])
  ).toEqual([
    [0, 37.5],
    [75, 84.375]
  ]);
  await jest.advanceTimersByTimeAsync(25);
  jest.mocked(performanceAudio.stopGuitarString).mockClear();
  transport.setSpeed(0.5);
  expect(performanceAudio.cancelScoreNotes).toHaveBeenCalledWith(
    batch.mock.calls[0][0],
    [0, -1, -1, -1, -1, -1]
  );
  expect(
    batch.mock.calls.at(-1)![2].map(({ atMs, endMs }) => [atMs, endMs])
  ).toEqual([[100, 118.75]]);
  expect(performanceAudio.guitarString).not.toHaveBeenCalled();
  await jest.advanceTimersByTimeAsync(24);
  expect(performanceAudio.stopGuitarString).not.toHaveBeenCalled();
  await jest.advanceTimersByTimeAsync(1);
  expect(performanceAudio.stopGuitarString).not.toHaveBeenCalled();
  expect(performanceAudio.releaseScoreString).toHaveBeenCalledWith(
    batch.mock.calls[0][0],
    0,
    0
  );
});

test.each([0, 1])("a written repeat at bar %i wraps the cursor on the audible downbeat", async startBar => {
  performanceAudio.scoreSchedulingSupported = true;
  performanceAudio.extendedScoreQueue = true;
  const start = startBar * 24;
  transport.replaceTab({
    ...emptyTablature(120, 1, 4),
    version: 3,
    barCount: startBar + 2,
    repeats: [{ startBar, endBar: startBar }],
    notes: [
      { string: 0, fret: 1, tick: start, duration: 12 },
      { string: 0, fret: 2, tick: start + 24, duration: 12 }
    ]
  });
  transport.seek(start);
  await transport.play();
  const schedule = jest.mocked(performanceAudio.scheduleScoreNotes);
  const session = schedule.mock.calls[0][0];
  jest.mocked(performanceAudio.listenScoreDelay).mock.lastCall![0]({ session, delayMs: 85 });
  await jest.advanceTimersByTimeAsync(500);
  expect(schedule).toHaveBeenCalledTimes(2);
  expect(transport.getPlaybackPosition()).toBeCloseTo(start + 19.92);
  // A single staff can show the repeated bar and the following one.
  const motion = transport.getPlaybackMotion(start + 48)!;
  expect(motion.until - performance.now()).toBeCloseTo(85);
  expect(motion.tickAt(motion.until)).toBeCloseTo(start + 24);
  await jest.advanceTimersByTimeAsync(85);
  expect(transport.getPosition()).toBeCloseTo(start);
  await jest.advanceTimersByTimeAsync(125);
  expect(transport.getPlaybackPosition()).toBeCloseTo(start + 6);
  await jest.advanceTimersByTimeAsync(375);
  expect(transport.getPlaybackPosition()).toBeCloseTo(start + 24);
});

test("a revised output timestamp cannot rewind the cursor just before a pending wrap", async () => {
  performanceAudio.scoreSchedulingSupported = true;
  performanceAudio.extendedScoreQueue = true;
  transport.replaceTab({
    ...emptyTablature(120, 1, 4),
    notes: [{ string: 0, fret: 1, tick: 0, duration: 12 }]
  });
  transport.setRange({ start: 0, end: 24 });
  transport.setLoop(true);
  await transport.play();
  const schedule = jest.mocked(performanceAudio.scheduleScoreNotes);
  const listen = jest.mocked(performanceAudio.listenScoreDelay);
  listen.mock.lastCall![0]({ session: schedule.mock.calls[0][0], delayMs: 24 });
  await jest.advanceTimersByTimeAsync(520);
  const before = transport.getPlaybackPosition();
  const time = performance.now();
  // The timestamp arrives after the predicted downbeat but before the timer runs.
  const clock = jest.spyOn(performance, "now").mockReturnValue(time + 7);
  listen.mock.lastCall![0]({ session: schedule.mock.lastCall![0], delayMs: 141 });
  expect(transport.getPlaybackPosition()).toBeGreaterThanOrEqual(before);
  clock.mockRestore();
  await jest.advanceTimersByTimeAsync(121);
  expect(transport.getPlaybackPosition()).toBeCloseTo(0);
});

test("pausing before a buffered written repeat preserves the unheard pass on resume", async () => {
  performanceAudio.scoreSchedulingSupported = true;
  performanceAudio.extendedScoreQueue = true;
  transport.replaceTab({
    ...emptyTablature(120, 1, 4),
    version: 3,
    barCount: 2,
    repeats: [{ startBar: 0, endBar: 0 }],
    notes: [
      { string: 0, fret: 1, tick: 0, duration: 12 },
      { string: 0, fret: 2, tick: 24, duration: 12 }
    ]
  });
  await transport.play();
  const schedule = jest.mocked(performanceAudio.scheduleScoreNotes);
  const session = schedule.mock.calls[0][0];
  jest.mocked(performanceAudio.listenScoreDelay).mock.lastCall![0]({ session, delayMs: 85 });
  await jest.advanceTimersByTimeAsync(525);
  transport.pause();
  expect(transport.getPosition()).toBeCloseTo(21.12);
  schedule.mockClear();
  await transport.play();
  await jest.advanceTimersByTimeAsync(61);
  expect(schedule.mock.calls[0][2][0].key).toBe("440:41:string0");
});

test.each([2, 3, 4])("resuming in the second pass of a %i-pass repeat queues only the remaining attacks", async passes => {
  performanceAudio.scoreSchedulingSupported = true;
  performanceAudio.extendedScoreQueue = true;
  performanceAudio.multiTrackScoreSupported = true;
  transport.replaceTab({
    ...emptyTablature(120, 1, 4),
    version: 3, barCount: 2,
    repeats: [{ startBar: 0, endBar: 0, passes }],
    tracks: [{
      ...emptyTablature(120, 1, 4),
      notes: [
        { string: 0, fret: 3, tick: 0, duration: 24 },
        { string: 0, fret: 4, tick: 24, duration: 12 }
      ]
    }],
    notes: [
      { string: 0, fret: 1, tick: 0, duration: 6 },
      { string: 0, fret: 2, tick: 24, duration: 6 }
    ]
  });
  await transport.play();
  const schedule = jest.mocked(performanceAudio.scheduleScoreNotes);
  const session = schedule.mock.calls[0][0];
  jest.mocked(performanceAudio.listenScoreDelay).mock.lastCall![0]({ session, delayMs: 85 });
  await jest.advanceTimersByTimeAsync(835);
  transport.pause();
  expect(transport.getPosition()).toBeCloseTo(12);
  schedule.mockClear();
  await transport.play();
  await jest.advanceTimersByTimeAsync(250 + (passes - 1) * 500);
  const events = schedule.mock.calls.flatMap(([, , notes]) => notes);
  expect(events.filter(e => e.string === 0).map(e => e.key)).toEqual([
    ...Array(passes - 2).fill("440:41:string0"), "440:42:string0"
  ]);
  const sustained = events.filter(e => e.string === 7);
  expect(sustained).toHaveLength(passes);
  expect(sustained[0]).toMatchObject({ atMs: 0, endMs: 250 });
  expect(sustained[1].atMs).toBe(250);
  expect(transport.getSnapshot().status).toBe("idle");
});

test.each([2, 3])("pausing before a buffered loop does not replay an exhausted %i-pass repeat", async passes => {
  performanceAudio.scoreSchedulingSupported = true;
  performanceAudio.extendedScoreQueue = true;
  transport.replaceTab({
    ...emptyTablature(120, 1, 4),
    version: 3,
    barCount: 1,
    repeats: [{ startBar: 0, endBar: 0, passes }],
    notes: [{ string: 0, fret: 1, tick: 0, duration: 12 }]
  });
  transport.setLoop(true);
  await transport.play();
  const session = jest.mocked(performanceAudio.scheduleScoreNotes).mock.calls[0][0];
  jest.mocked(performanceAudio.listenScoreDelay).mock.lastCall![0]({ session, delayMs: 85 });
  await jest.advanceTimersByTimeAsync(passes * 500 + 25);
  transport.pause();
  expect(transport.getPosition()).toBeCloseTo(21.12);
  expect(transport.getSnapshot().completedLoops).toBe(0);
  await transport.play();
  await jest.advanceTimersByTimeAsync(100);
  expect(transport.getSnapshot().completedLoops).toBe(1);
  await jest.advanceTimersByTimeAsync((passes - 1) * 500);
  expect(transport.getSnapshot().completedLoops).toBe(1);
  await jest.advanceTimersByTimeAsync(500);
  expect(transport.getSnapshot().completedLoops).toBe(2);
});

test.each([330, 480])("pause at %i ms unwinds a buffered range wrap and written repeat in order", async pauseAt => {
  performanceAudio.scoreSchedulingSupported = true;
  performanceAudio.extendedScoreQueue = true;
  transport.replaceTab({
    ...emptyTablature(200, 1, 8),
    version: 3,
    barCount: 1,
    repeats: [{ startBar: 0, endBar: 0 }],
    notes: [{ string: 0, fret: 1, tick: 0, duration: 6 }]
  });
  transport.setLoop(true);
  await transport.play();
  const session = jest.mocked(performanceAudio.scheduleScoreNotes).mock.calls[0][0];
  jest.mocked(performanceAudio.listenScoreDelay).mock.lastCall![0]({ session, delayMs: 240 });
  await jest.advanceTimersByTimeAsync(pauseAt);
  transport.pause();
  // Both pauses land 90 ms into the bar, on opposite sides of the repeat.
  expect(transport.getPosition()).toBeCloseTo(7.2);
  await transport.play();
  await jest.advanceTimersByTimeAsync(100);
  expect(transport.getSnapshot().completedLoops).toBe(pauseAt === 330 ? 0 : 1);
});

test.each([2, 3])("extended playback queues a written repeat on the same sample clock (%i passes)", async passes => {
  performanceAudio.scoreSchedulingSupported = true;
  performanceAudio.extendedScoreQueue = true;
  transport.replaceTab({
    ...emptyTablature(120, 1, 4),
    version: 3, barCount: 2, repeats: [{ startBar: 0, endBar: 0, passes }],
    notes: [0, 12, 24, 36].map((tick, fret) => ({ string: 0, fret, tick, duration: 6 }))
  });
  await transport.play();
  const schedule = jest.mocked(performanceAudio.scheduleScoreNotes);
  const attacks = () => schedule.mock.calls.flatMap(([, , events]) => events.map(event => event.atMs));
  await jest.advanceTimersByTimeAsync(350);
  // At 150 ms of rendered lookahead it is already too late to append the downbeat.
  expect(attacks()).toContain(500);
  await jest.advanceTimersByTimeAsync(passes * 500 + 150);
  expect(new Set(schedule.mock.calls.map(([session]) => session)).size).toBe(1);
  expect(attacks()).toEqual(Array.from({ length: 2 * (passes + 1) }, (_, i) => i * 250));
  expect(performanceAudio.guitarString).not.toHaveBeenCalled();
  expect(transport.getSnapshot().status).toBe("idle");
});

test("a speed change cancels the queued pass and retimes its downbeat", async () => {
  performanceAudio.scoreSchedulingSupported = true;
  performanceAudio.extendedScoreQueue = true;
  transport.replaceTab({
    ...emptyTablature(120, 1, 4),
    version: 3, barCount: 2, repeats: [{ startBar: 0, endBar: 0 }],
    notes: [0, 12, 24].map((tick, fret) => ({ string: 0, fret, tick, duration: 3 }))
  });
  await transport.play();
  const schedule = jest.mocked(performanceAudio.scheduleScoreNotes);
  const original = schedule.mock.calls[0][0];
  await jest.advanceTimersByTimeAsync(125);
  expect(schedule.mock.calls.flatMap(([, , events]) => events.map(event => event.atMs))).toContain(500);
  transport.setSpeed(0.5);
  expect(performanceAudio.cancelScoreNotes).toHaveBeenCalledWith(original, []);
  await jest.advanceTimersByTimeAsync(750);
  const replacement = schedule.mock.calls.filter(([id]) => id !== original);
  expect(replacement.flatMap(([, , events]) => events.map(event => event.atMs))).toEqual([250, 750, 1250, 1750]);
  transport.pause();
  expect(performanceAudio.cancelScoreNotes).toHaveBeenLastCalledWith(replacement[0][0], []);
});

test("consecutive written repeats keep chords together and stop at the selected range", async () => {
  performanceAudio.scoreSchedulingSupported = true;
  performanceAudio.extendedScoreQueue = true;
  transport.replaceTab({
    ...emptyTablature(120, 1, 4),
    version: 3, barCount: 4,
    repeats: [{ startBar: 1, endBar: 1 }, { startBar: 2, endBar: 2 }],
    notes: [0, 24, 48, 72].flatMap((tick, fret) =>
      [0, 1].map(string => ({ string, fret, tick, duration: 24 })))
  });
  transport.setRange({ start: 24, end: 72 });
  await transport.play();
  await jest.advanceTimersByTimeAsync(2000);
  const schedule = jest.mocked(performanceAudio.scheduleScoreNotes);
  const events = schedule.mock.calls.flatMap(([, , batch]) => batch);
  expect(events.map(({ atMs }) => atMs)).toEqual([0, 0, 500, 500, 1000, 1000, 1500, 1500]);
  expect(events.map(({ endMs }) => endMs)).toEqual([500, 500, 1000, 1000, 1500, 1500, 2000, 2000]);
  expect(events.filter(({ string }) => string === 0).map(({ key }) => key)).toEqual([
    "440:41:string0", "440:41:string0", "440:42:string0", "440:42:string0"
  ]);
  expect(transport.getSnapshot().status).toBe("idle");
});

test("refreshing the transport module never reuses a cancelled native score session", async () => {
  performanceAudio.scoreSchedulingSupported = true;
  performanceAudio.extendedScoreQueue = true;
  const tab = {
    ...emptyTablature(120),
    notes: [{ string: 0, fret: 2, tick: 0, duration: 24 }]
  };
  transport.replaceTab(tab);
  await transport.play();
  transport.pause();
  const cancelled = jest.mocked(performanceAudio.cancelScoreNotes).mock.lastCall![0];
  const schedule = jest.mocked(performanceAudio.scheduleScoreNotes);
  schedule.mockClear();
  jest.isolateModules(() => {
    const fresh = jest.requireActual<typeof import("../src/screens/play/use-tablature")>(
      "../src/screens/play/use-tablature"
    );
    transport = new fresh.TablatureTransport(onNotes);
  });
  transport.setActive(true);
  transport.replaceTab(tab);
  await transport.play();
  expect(schedule).toHaveBeenCalledTimes(1);
  expect(schedule.mock.calls[0][0]).toBeGreaterThan(cancelled);
});

test("native lookahead ends at a written repeat and starts a fresh session for its second pass", async () => {
  performanceAudio.scoreSchedulingSupported = true;
  transport.replaceTab({
    ...emptyTablature(200, 1, 8),
    version: 3,
    barCount: 2,
    repeats: [{ startBar: 0, endBar: 0 }],
    notes: [
      { string: 0, fret: 1, tick: 0, duration: 0.75 },
      { string: 0, fret: 2, tick: 11.25, duration: 0.75 },
      { string: 0, fret: 3, tick: 12, duration: 0.75 }
    ]
  });
  const batches = jest.mocked(performanceAudio.scheduleScoreNotes);
  await transport.play();
  await jest.advanceTimersByTimeAsync(149);
  const initial = batches.mock.calls[0][0];
  const keys = (id: number) =>
    batches.mock.calls
      .filter(([session]) => session === id)
      .flatMap(([, , events]) => events.map(({ key }) => key));
  expect(keys(initial)).toEqual(["440:41:string0", "440:42:string0"]);
  await jest.advanceTimersByTimeAsync(151);
  const repeated = batches.mock.calls.at(-1)![0];
  expect(repeated).toBeGreaterThan(initial);
  expect(keys(repeated)).toEqual([
    "440:41:string0",
    "440:42:string0",
    "440:43:string0"
  ]);
});

test("native playback of an entire selected loop counts when its JS playhead wakes at the boundary", async () => {
  let clock = 0;
  jest.spyOn(timerClock(), "now").mockImplementation(() => clock);
  performanceAudio.scoreSchedulingSupported = true;
  transport.replaceTab(fastScore());
  transport.setRange({ start: 0, end: 6 });
  transport.setLoop(true);
  await transport.play();
  clock = 75;
  await jest.advanceTimersByTimeAsync(10);
  expect(transport.getSnapshot().completedLoops).toBe(1);
  const batch = jest.mocked(performanceAudio.scheduleScoreNotes);
  const [first, , original] = batch.mock.calls[0];
  const [second, , repeated] = batch.mock.calls.at(-1)!;
  expect(second).toBeGreaterThan(first);
  expect(original).toHaveLength(8);
  expect(repeated).toEqual(original);
});

test.each(["pause", "seek", "tempo"])("%s cancels the long queue before the next measure", async (action) => {
  performanceAudio.scoreSchedulingSupported = true;
  performanceAudio.extendedScoreQueue = true;
  transport.replaceTab({
    ...emptyTablature(120),
    version: 3,
    barCount: 2,
    notes: [
      { string: 0, fret: 0, tick: 0, duration: 96 },
      { string: 0, fret: 2, tick: 144, duration: 24 }
    ]
  });
  await transport.play();
  const batch = jest.mocked(performanceAudio.scheduleScoreNotes);
  const [session, , events] = batch.mock.calls[0];
  expect(events.map((event) => event.atMs)).toEqual([0, 3000]);
  await jest.advanceTimersByTimeAsync(100);
  if (action === "pause") transport.pause();
  if (action === "seek") transport.seek(24);
  if (action === "tempo") transport.setSpeed(0.5);
  expect(performanceAudio.cancelScoreNotes).toHaveBeenCalledWith(session, expect.any(Array));
  await jest.advanceTimersByTimeAsync(3100);
  expect(batch.mock.calls.slice(1).every(([id]) => id !== session)).toBe(true);
});

test("a bass ringing over more than 32 other attacks does not block the queue", async () => {
  performanceAudio.scoreSchedulingSupported = true;
  performanceAudio.extendedScoreQueue = true;
  transport.replaceTab({
    ...emptyTablature(120),
    version: 3,
    barCount: 3,
    notes: [
      { string: 0, fret: 0, tick: 0, duration: 6, techniques: ["letRing"] },
      ...Array.from({ length: 40 }, (_, i) => ({
        string: 1, fret: 0, tick: (i + 1) * 6, duration: 6
      })),
      { string: 0, fret: 2, tick: 252, duration: 6 }
    ]
  });
  await transport.play();
  const events = jest.mocked(performanceAudio.scheduleScoreNotes).mock.calls[0][2];
  expect(events[0]).toMatchObject({ string: 0, atMs: 0, endMs: 5250 });
  expect(events.length).toBeGreaterThan(8);
  expect(performanceAudio.guitarString).not.toHaveBeenCalled();
});

test("the extended queue covers repeated 2100 ms UI stalls across 88 bars", async () => {
  let clock = 0;
  jest.spyOn(timerClock(), "now").mockImplementation(() => clock);
  performanceAudio.scoreSchedulingSupported = true;
  performanceAudio.extendedScoreQueue = true;
  const notes = Array.from({ length: 88 * 16 }, (_, index) => ({
    tick: index * 6, duration: 6, fret: 0, string: index % 4,
    techniques: ["letRing" as const]
  }));
  transport.replaceTab({ ...emptyTablature(67), version: 3, barCount: 88, notes });
  await transport.play();
  for (clock = 2100; clock < 318000; clock += 2100)
    await jest.advanceTimersByTimeAsync(25);
  const batches = jest.mocked(performanceAudio.scheduleScoreNotes).mock.calls;
  const events = batches.flatMap(([, elapsed, batch]) => {
    expect(batch.every(({ atMs }) => atMs >= elapsed && atMs <= elapsed + 4100)).toBe(true);
    return batch;
  });
  expect(events).toHaveLength(notes.length);
  expect(events.every(({ atMs }, i) => Math.abs(atMs - i * 15000 / 67) < 0.01)).toBe(true);
  expect(performanceAudio.guitarString).not.toHaveBeenCalled();
});

test("a long ringing chord and its successor are handed off before a staff scroll", async () => {
  performanceAudio.scoreSchedulingSupported = true;
  performanceAudio.extendedScoreQueue = true;
  transport.replaceTab({
    ...emptyTablature(120),
    version: 3,
    notes: [
      { string: 0, fret: 0, tick: 0, duration: 6, techniques: ["letRing"] },
      { string: 1, fret: 1, tick: 0, duration: 24 },
      { string: 0, fret: 2, tick: 36, duration: 24 }
    ]
  });
  await transport.play();
  const batch = jest.mocked(performanceAudio.scheduleScoreNotes);
  expect(batch.mock.calls[0][2].map(({ atMs, endMs }) => [atMs, endMs])).toEqual([
    [0, 750], [0, 500], [750, 1250]
  ]);
  await jest.advanceTimersByTimeAsync(800);
  expect(performanceAudio.guitarString).not.toHaveBeenCalled();
  expect(batch).toHaveBeenCalledTimes(1);
});

test("let-ring uses the native queue only when its sounding tail fits the gate", async () => {
  performanceAudio.scoreSchedulingSupported = true;
  transport.replaceTab({
    ...emptyTablature(120),
    version: 3,
    notes: [
      { string: 0, fret: 0, tick: 0, duration: 3, techniques: ["letRing"] },
      { string: 0, fret: 2, tick: 6, duration: 3, techniques: ["letRing"] },
      { string: 0, fret: 3, tick: 30, duration: 3 }
    ]
  });
  await transport.play();
  const batch = jest.mocked(performanceAudio.scheduleScoreNotes);
  expect(batch.mock.calls[0][2]).toEqual([
    { key: "440:40:string0", string: 0, atMs: 0, endMs: 125 }
  ]);
  await jest.advanceTimersByTimeAsync(130);
  expect(performanceAudio.guitarString).toHaveBeenCalledWith("440:42:string0", 0);
});

test.each([260, 400])("a native tie still counts when JS wakes at %i ms after the release", async wake => {
  let clock = 0;
  jest.spyOn(timerClock(), "now").mockImplementation(() => clock);
  performanceAudio.scoreSchedulingSupported = true;
  performanceAudio.extendedScoreQueue = true;
  transport.replaceTab({ ...score([
    { string: 0, fret: 2, tick: 0, duration: 6, tie: true },
    { string: 0, fret: 2, tick: 6, duration: 6 }
  ]), tempo: 120 });
  transport.setRange({ start: 0, end: 24 });
  transport.setLoop(true);
  await transport.play();
  const first = jest.mocked(performanceAudio.scheduleScoreNotes).mock.calls[0][2];
  expect(first.map(e => [e.atMs, e.endMs])).toEqual([[0, 250]]);
  clock = wake;
  await jest.advanceTimersByTimeAsync(30);
  clock = 500;
  await jest.advanceTimersByTimeAsync(30);
  expect(transport.getSnapshot().completedLoops).toBe(1);
  expect(performanceAudio.guitarString).not.toHaveBeenCalled();
});

test("a cross-bar tie stays one native voice across batches and leaves the other tracks queued", async () => {
  performanceAudio.scoreSchedulingSupported = true;
  performanceAudio.extendedScoreQueue = true;
  performanceAudio.multiTrackScoreSupported = true;
  const lead = score([
    { string: 0, fret: 2, tick: 0, duration: 96, tie: true },
    { string: 0, fret: 2, tick: 96, duration: 96, tie: true },
    { string: 0, fret: 2, tick: 192, duration: 24 },
    { string: 0, fret: 2, tick: 216, duration: 6 }
  ]);
  const rhythm = score(Array.from({length: 40}, (_, i) => ({
    string: 1, fret: 3, tick: i * 6, duration: 6
  })));
  expect(transport.replaceTab({ ...lead, tempo: 100, tracks: [rhythm] })).toBe(true);
  await transport.play();
  const events = () => jest.mocked(performanceAudio.scheduleScoreNotes).mock.calls.flatMap(call => call[2]);
  expect(events()[0]).toMatchObject({string: 0, atMs: 0, endMs: 5400});
  expect(events().some(event => event.string === 8 && event.atMs === 3900)).toBe(true);
  await jest.advanceTimersByTimeAsync(5600);
  expect(events().filter(event => event.string === 0).map(event => event.atMs)).toEqual([0, 5400]);
  expect(events().filter(event => event.string === 8)).toHaveLength(40);
  expect(performanceAudio.guitarString).not.toHaveBeenCalled();
});

test("an ordinary sustain can span over 32 other attacks without blocking their scheduling", async () => {
  performanceAudio.scoreSchedulingSupported = true;
  performanceAudio.extendedScoreQueue = true;
  const notes = [
    { tick: 0, string: 0, fret: 5, duration: 72 },
    ...Array.from({length: 40}, (_, i) => ({
      tick: i * 1.5, string: 1, fret: 3, duration: 1.5
    }))
  ];
  expect(transport.replaceTab({ ...emptyTablature(120), version: 3, notes })).toBe(true);
  await transport.play();
  const events = jest.mocked(performanceAudio.scheduleScoreNotes).mock.calls.flatMap(call => call[2]);
  expect(events).toHaveLength(41);
  expect(events[0]).toMatchObject({string: 0, endMs: 1500});
  expect(performanceAudio.guitarString).not.toHaveBeenCalled();
});

test("a tied chain and its final note use one sustained voice alongside queued short notes", async () => {
  performanceAudio.scoreSchedulingSupported = true;
  transport.replaceTab({
    ...emptyTablature(200),
    version: 3,
    notes: [
      { string: 0, fret: 2, tick: 0, duration: 1.5, tie: true },
      { string: 0, fret: 2, tick: 1.5, duration: 1.5 },
      { string: 1, fret: 3, tick: 3, duration: 0.75 }
    ]
  });
  await transport.play();
  await jest.advanceTimersByTimeAsync(75);
  expect(jest.mocked(performanceAudio.guitarString).mock.calls).toEqual([
    ["440:42:string0", 0]
  ]);
  const queued: ScheduledScoreNote[] = jest
    .mocked(performanceAudio.scheduleScoreNotes)
    .mock.calls.flatMap(([, , events]) => events);
  expect(queued.map(({ key }) => key)).toEqual(["440:48:string1"]);
});

test("a fermata holds the score and delays the following attack", async () => {
  transport.setTab(
    normalizeTablature({
      ...emptyTablature(),
      version: 3,
      notes: [
        { string: 0, fret: 0, tick: 0, duration: 24, fermata: true },
        { string: 0, fret: 3, tick: 24, duration: 24 }
      ]
    })!
  );
  await transport.play();
  jest.advanceTimersByTime(1000);
  expect(performanceAudio.guitarString).toHaveBeenCalledTimes(1);
  jest.advanceTimersByTime(600);
  expect(performanceAudio.guitarString).toHaveBeenCalledTimes(2);
});

test("successive fermatas schedule the next chord once, after the longest simultaneous hold", async () => {
  transport.replaceTab({
    ...emptyTablature(120),
    version: 3,
    notes: [
      { string: 0, tick: 0, fret: 0, duration: 6, fermata: true },
      { string: 1, tick: 3, fret: 2, duration: 3, fermata: true },
      { string: 2, tick: 6, fret: 4, duration: 6, fermata: true },
      { string: 3, tick: 12, fret: 1, duration: 6 }
    ]
  });
  const times: number[] = [];
  onNotes.mockImplementation((notes) => {
    if (notes.length) times.push(timerClock().now());
  });
  await transport.play();
  await jest.advanceTimersByTimeAsync(510);
  expect(times).toEqual([0, 63, 250, 500]);
});

test("changing speed halfway through a fermata keeps the elapsed part of the hold", async () => {
  transport.replaceTab({
    ...emptyTablature(120),
    version: 3,
    notes: [
      { string: 0, fret: 0, tick: 0, duration: 24, fermata: true },
      { string: 1, fret: 2, tick: 24, duration: 24 }
    ]
  });
  await transport.play();
  await jest.advanceTimersByTimeAsync(750);
  transport.setSpeed(2);
  await jest.advanceTimersByTimeAsync(124);
  expect(performanceAudio.guitarString).toHaveBeenCalledTimes(1);
  await jest.advanceTimersByTimeAsync(1);
  expect(performanceAudio.guitarString).toHaveBeenCalledTimes(2);
});

test.each(["play", "record"])(
  "keeps offbeat metronome clicks on time during %s",
  async (mode) => {
    const tempo = 137;
    usePreferences.setState({
      metronome: { ...defaultMetronome, division: 4 }
    });
    transport.replaceTab({
      ...emptyTablature(tempo),
      rests: [{ tick: 0, duration: 96 }]
    });
    transport.setPractice({ ...defaultTabPractice(), metronome: true });
    const clicks: number[] = [];
    jest.mocked(performanceAudio.metronomeBeat).mockImplementation(() => {
      clicks.push(timerClock().now());
    });
    try {
      if (mode === "play") await transport.play();
      else transport.startRecording();
      await jest.advanceTimersByTimeAsync(900);
      expect(clicks).toHaveLength(9);
      clicks.forEach((time, i) => {
        expect(Math.abs(time - (i * 60000) / tempo / 4)).toBeLessThan(1.00001);
      });
    } finally {
      jest.mocked(performanceAudio.metronomeBeat).mockReset();
    }
  }
);

test.each([0, 24, 36, 54])("a tied ringing part lasts until its own rest from tick %i", async (start) => {
  performanceAudio.multiTrackScoreSupported = true;
  transport.replaceTab({
    ...emptyTablature(120),
    version: 3,
    rests: [{ tick: 48, duration: 24 }],
    tracks: [{
      ...emptyTablature(120),
      version: 3,
      notes: [
        { string: 0, fret: 3, tick: 0, duration: 24, tie: true, techniques: ["letRing"] },
        { string: 0, fret: 3, tick: 24, duration: 24 }
      ],
      rests: [{ tick: 72, duration: 24 }]
    }]
  });
  if (start) transport.setRange({ start, end: 96 });
  await transport.play();
  const stop = jest.mocked(performanceAudio.stopGuitarString).mockClear();
  await jest.advanceTimersByTimeAsync((72 - start) * 500 / 24 - 10);
  expect(performanceAudio.guitarString).toHaveBeenCalledTimes(1);
  expect(stop).not.toHaveBeenCalledWith(7);
  await jest.advanceTimersByTimeAsync(20);
  expect(stop).toHaveBeenCalledWith(7);
});

test.each([[24, 4], [30, 3]])("a fresh attack at tick %i fret %i ends a ringing tie", async (tick, fret) => {
  transport.replaceTab({
    ...emptyTablature(120),
    version: 3,
    notes: [
      { string: 0, fret: 3, tick: 0, duration: 24, tie: true, techniques: ["letRing"] },
      { string: 0, fret, tick, duration: 12 }
    ]
  });
  await transport.play();
  await jest.advanceTimersByTimeAsync(700);
  expect(performanceAudio.guitarString).toHaveBeenCalledTimes(2);
  jest.mocked(performanceAudio.stopGuitarString).mockClear();
  await jest.advanceTimersByTimeAsync(200);
  expect(performanceAudio.stopGuitarString).toHaveBeenCalledWith(0);
});

test.each([false, true])("a new voice and a dead note retain their attacks (native queue %s)", async (native) => {
  performanceAudio.scoreSchedulingSupported = native;
  performanceAudio.extendedScoreQueue = native;
  transport.replaceTab({
    ...emptyTablature(120),
    version: 3,
    notes: [
      { string: 0, fret: 3, tick: 0, duration: 12, tie: true },
      { string: 0, fret: 3, tick: 12, duration: 12, voice: 2, tie: true },
      { string: 0, fret: 3, tick: 24, duration: 12, voice: 2, accent: "dead" }
    ]
  });
  await transport.play();
  await jest.advanceTimersByTimeAsync(800);
  const queued = jest.mocked(performanceAudio.scheduleScoreNotes).mock.calls
    .flatMap(([, , events]) => events);
  if (native) {
    expect(queued.map(({ atMs, endMs }) => [atMs, endMs])).toEqual([
      [0, 250], [250, 500], [500, 750]
    ]);
    expect(performanceAudio.guitarString).not.toHaveBeenCalled();
  } else expect(performanceAudio.guitarString).toHaveBeenCalledTimes(3);
});

test("a tied note continues without a second string attack", async () => {
  transport.setTab(
    normalizeTablature({
      ...emptyTablature(),
      version: 3,
      notes: [
        { string: 0, fret: 0, tick: 0, duration: 24, tie: true },
        { string: 0, fret: 0, tick: 24, duration: 24 }
      ]
    })!
  );
  await transport.play();
  jest.mocked(performanceAudio.stopGuitarString).mockClear();
  jest.advanceTimersByTime(1000);
  expect(performanceAudio.guitarString).toHaveBeenCalledTimes(1);
  expect(performanceAudio.stopGuitarString).not.toHaveBeenCalled();
});

test.each([undefined, 4])(
  "a written repeat with %s passes advances to the following bar",
  async (passes) => {
    transport.setTab({
      ...emptyTablature(),
      beatsPerBar: 1,
      repeats: [{ startBar: 0, endBar: 0, passes }],
      notes: [
        { string: 0, fret: 0, tick: 0, duration: 24 },
        { string: 0, fret: 3, tick: 24, duration: 24 }
      ]
    });
    await transport.play();
    await jest.advanceTimersByTimeAsync((1 + (passes ?? 2)) * 800);
    expect(
      onNotes.mock.calls.flatMap(([notes]) =>
        notes.map(({ fret }: { fret: number }) => fret)
      )
    ).toEqual([...Array(passes ?? 2).fill(0), 3]);
    expect(transport.getSnapshot().status).toBe("idle");
  }
);

test.each(["tempo change", "pause and resume"])(
  "a %s after a delayed timer still takes the pending repeat",
  async (action) => {
    let clock = 0;
    jest.spyOn(performance, "now").mockImplementation(() => clock);
    transport.setTab({
      ...emptyTablature(80, 1),
      repeats: [{ startBar: 0, endBar: 0 }],
      notes: [
        { string: 0, fret: 0, tick: 0, duration: 24 },
        { string: 0, fret: 3, tick: 24, duration: 24 }
      ]
    });
    await transport.play();
    clock = 755;
    if (action === "tempo change") transport.setPlaybackTempo(120);
    else {
      transport.pause();
      await transport.play();
    }
    await jest.advanceTimersByTimeAsync(10);
    expect(transport.getSnapshot()).toMatchObject({
      status: "playing",
      tick: 0,
      practiceBpm: action === "tempo change" ? 120 : 80
    });
    expect(
      onNotes.mock.calls.flatMap(([notes]) =>
        notes.map(({ fret }: { fret: number }) => fret)
      )
    ).toEqual([0, 0]);
  }
);

test("selecting a practice loop while playing resumes at the new range and wraps", async () => {
  transport.setTab({
    ...emptyTablature(120),
    notes: [0, 24, 36, 48].map((tick) => ({
      tick, string: 0, fret: tick / 12, duration: 12
    }))
  });
  await transport.play();
  await jest.advanceTimersByTimeAsync(100);
  expect(transport.getSnapshot()).toMatchObject({ status: "playing", loop: false });
  onNotes.mockClear();
  transport.setRange({ start: 24, end: 48 }, true);
  await jest.advanceTimersByTimeAsync(550);
  expect(transport.getSnapshot()).toMatchObject({ status: "playing", loop: true });
  expect(transport.getPlaybackPosition()).toBeCloseTo(26.4);
  expect(onNotes.mock.calls.flatMap(([notes]) =>
    notes.map(({ tick }: { tick: number }) => tick)
  )).toEqual([24, 36, 24]);
});

test.each([1, 5, 16])("clearing a range restarts written repeats on %i queued tracks", async count => {
  performanceAudio.scoreSchedulingSupported = true;
  performanceAudio.multiTrackScoreSupported = true;
  performanceAudio.extendedScoreQueue = true;
  const part = {
    ...emptyTablature(120, 1, 4),
    barCount: 3,
    notes: [0, 24, 48].map((tick, fret) => ({ string: 0, fret, tick, duration: 24 }))
  };
  transport.replaceTab({
    ...part,
    tracks: Array.from({ length: count - 1 }, () => part),
    repeats: [{ startBar: 0, endBar: 0 }]
  });
  transport.setRange({ start: 0, end: 48 });
  await transport.play();
  const schedule = jest.mocked(performanceAudio.scheduleScoreNotes);
  await jest.advanceTimersByTimeAsync(750);
  schedule.mockClear();
  transport.setRange(null);
  await jest.advanceTimersByTimeAsync(2100);
  const events = schedule.mock.calls.flatMap(([, , batch]) => batch);
  expect(events.filter(e => e.string === 0).map(e => e.key)).toEqual([
    "440:40:string0", "440:40:string0", "440:41:string0", "440:42:string0"
  ]);
  expect(events).toHaveLength(count * 4);
});

test.each([false, true])("a new range restarts written repeats after the first pass (paused: %s)", async paused => {
  transport.setTab({
    ...emptyTablature(120, 1, 4),
    barCount: 3,
    repeats: [{ startBar: 0, endBar: 0 }],
    notes: [0, 24, 48].map((tick, fret) => ({ string: 0, fret, tick, duration: 24 }))
  });
  const frets = () => onNotes.mock.calls.flatMap(([notes]) =>
    notes.map(({ fret }: { fret: number }) => fret)
  );
  await transport.play();
  await jest.advanceTimersByTimeAsync(750);
  expect(frets()).toEqual([0, 0]);
  if (paused) transport.pause();
  onNotes.mockClear();
  transport.setRange({ start: 0, end: 48 });
  if (paused) await transport.play();
  await jest.advanceTimersByTimeAsync(1600);
  expect(frets()).toEqual([0, 0, 1]);
  expect(transport.getSnapshot().status).toBe("idle");
});

test("a partial playback range skips clipped repeats and plays each complete repeat twice", async () => {
  transport.setTab({
    ...emptyTablature(120, 1),
    barCount: 6,
    repeats: [
      { startBar: 0, endBar: 1 },
      { startBar: 2, endBar: 2 },
      { startBar: 3, endBar: 3 },
      { startBar: 4, endBar: 5 }
    ],
    notes: Array.from({ length: 6 }, (_, fret) => ({
      string: 0,
      fret,
      tick: fret * 24,
      duration: 24
    }))
  });
  transport.setRange({ start: 24, end: 120 });
  await transport.play();
  await jest.advanceTimersByTimeAsync(3100);
  expect(
    onNotes.mock.calls.flatMap(([notes]) =>
      notes.map(({ fret }: { fret: number }) => fret)
    )
  ).toEqual([1, 2, 2, 3, 3, 4]);
  expect(transport.getSnapshot().status).toBe("idle");
});

test("fractional attacks are not skipped when playback pauses between them", async () => {
  transport.replaceTab({
    ...emptyTablature(),
    version: 3,
    notes: [
      { string: 0, fret: 0, tick: 0, duration: 0.6 },
      { string: 0, fret: 3, tick: 0.6, duration: 24 }
    ]
  });
  await transport.play();
  await jest.advanceTimersByTimeAsync(4);
  transport.pause();
  await transport.play();
  await jest.advanceTimersByTimeAsync(25);
  expect(performanceAudio.guitarString).toHaveBeenLastCalledWith(
    "440:43:string0",
    0
  );
  expect(onNotes.mock.calls.at(-1)![0][0].tick).toBe(0.6);
});

test("simultaneous fractional fermata releases create one hold, not two", async () => {
  transport.replaceTab({
    ...emptyTablature(),
    version: 3,
    notes: [
      { string: 1, fret: 0, tick: 0, duration: 57.6, fermata: true },
      { string: 0, fret: 0, tick: 38.4, duration: 19.2, fermata: true },
      { string: 2, fret: 0, tick: 57.6, duration: 24 }
    ]
  });
  await transport.play();
  await jest.advanceTimersByTimeAsync(3599);
  expect(performanceAudio.guitarString).toHaveBeenCalledTimes(2);
  await jest.advanceTimersByTimeAsync(51);
  expect(onNotes.mock.calls.at(-1)![0][0].tick).toBe(57.6);
  expect(performanceAudio.guitarString).toHaveBeenCalledTimes(3);
});

test("a running seek between notes cancels the previous queue and preserves the rest",async()=>{
  performanceAudio.scoreSchedulingSupported = true;
  performanceAudio.extendedScoreQueue = true;
  transport.replaceTab({...emptyTablature(120),barCount:2,notes:[
    {tick:0,string:0,fret:0,duration:6},
    {tick:144,string:0,fret:2,duration:6}
  ]});
  await transport.play();
  const scheduled=jest.mocked(performanceAudio.scheduleScoreNotes);
  const firstSession=scheduled.mock.calls[0][0];
  scheduled.mockClear();
  transport.seek(132,true);
  await jest.advanceTimersByTimeAsync(0);
  expect(transport.getSnapshot().status).toBe("playing");
  expect(transport.getPlaybackPosition()).toBe(132);
  expect(performanceAudio.cancelScoreNotes).toHaveBeenCalledWith(firstSession,[]);
  expect(scheduled.mock.calls[0][0]).not.toBe(firstSession);
  expect(scheduled.mock.calls[0][2][0]).toMatchObject({key:"440:42:string0",atMs:250});
});

test("seeking to an exact fractional onset preserves that position", () => {
  transport.replaceTab({
    ...emptyTablature(),
    version: 3,
    notes: [{ string: 0, fret: 0, tick: 2.05, duration: 24 }]
  });
  transport.seek(2.05);
  expect(transport.getSnapshot().tick).toBe(2.05);
  transport.setRange({ start: 0.6, end: 2.4 });
  expect(transport.getSnapshot().tick).toBe(0.6);
});

test.each([0, 47, 125])("the cursor reaches the range end with the last audible beat (delay %i ms)", async delayMs => {
  performanceAudio.scoreSchedulingSupported = true;
  performanceAudio.extendedScoreQueue = true;
  transport.replaceTab({
    ...emptyTablature(120),
    notes: [0, 21, 24].map(tick => ({ string: 0, fret: 2, tick, duration: 3 }))
  });
  transport.setRange({ start: 0, end: 24 });
  await transport.play();
  const schedule = jest.mocked(performanceAudio.scheduleScoreNotes);
  const session = schedule.mock.calls[0][0];
  jest.mocked(performanceAudio.listenScoreDelay).mock.lastCall![0]({ session, delayMs });
  await jest.advanceTimersByTimeAsync(500);
  expect(transport.getPlaybackPosition()).toBeCloseTo(24 - delayMs * 0.048);
  if (delayMs) {
    expect(transport.getSnapshot().status).toBe("playing");
    await jest.advanceTimersByTimeAsync(delayMs - 1);
    expect(transport.getPlaybackPosition()).toBeCloseTo(23.952);
    await jest.advanceTimersByTimeAsync(1);
  }
  expect(transport.getPosition()).toBe(24);
  expect(transport.getSnapshot().status).toBe("idle");
  expect(schedule.mock.calls.flatMap(call => call[2]).map(event => event.endMs)).toEqual([62.5, 500]);
});

test.each([
  [20, 0.72],
  [60, 4.8]
])("a timestamp before a delayed loop timer publishes only the audible tick (delay %i ms)", async (delayMs, expected) => {
  performanceAudio.scoreSchedulingSupported = true;
  performanceAudio.extendedScoreQueue = true;
  transport.replaceTab({
    ...emptyTablature(120),
    notes: [{ string: 0, fret: 2, tick: 0, duration: 6 }]
  });
  transport.setRange({ start: 0, end: 6 });
  transport.setLoop(true);
  await transport.play();
  const session = jest.mocked(performanceAudio.scheduleScoreNotes).mock.calls[0][0];
  const report = jest.mocked(performanceAudio.listenScoreDelay).mock.lastCall![0];
  report({ session, delayMs: 150 });
  await jest.advanceTimersByTimeAsync(100);
  const positions: number[] = [];
  const counts: number[] = [];
  const unsubscribe = transport.subscribe(() => {
    positions.push(transport.getPosition());
    counts.push(transport.getControlsSnapshot().completedLoops);
  });
  const clock = jest.spyOn(performance, "now").mockReturnValue(performance.now() + 60);
  try {
    report({ session, delayMs });
    expect(positions).toEqual([expect.closeTo(expected)]);
    expect(counts).toEqual([delayMs < 35 ? 1 : 0]);
    expect(transport.getPlaybackPosition()).toBeCloseTo(expected);
    expect(transport.getSnapshot().completedLoops).toBe(1);
  } finally {
    clock.mockRestore();
    unsubscribe();
  }
});

test("a revised timestamp can finish a short range before a delayed end timer runs", async () => {
  performanceAudio.scoreSchedulingSupported = true;
  performanceAudio.extendedScoreQueue = true;
  transport.replaceTab({
    ...emptyTablature(120),
    notes: [{ string: 0, fret: 2, tick: 0, duration: 6 }]
  });
  transport.setRange({ start: 0, end: 6 });
  await transport.play();
  const session = jest.mocked(performanceAudio.scheduleScoreNotes).mock.calls[0][0];
  const report = jest.mocked(performanceAudio.listenScoreDelay).mock.lastCall![0];
  report({ session, delayMs: 150 });
  await jest.advanceTimersByTimeAsync(100);
  const clock = jest.spyOn(performance, "now").mockReturnValue(performance.now() + 60);
  try {
    report({ session, delayMs: 20 });
    expect(transport.getPosition()).toBe(6);
    expect(transport.getSnapshot().status).toBe("idle");
  } finally {
    clock.mockRestore();
  }
  await jest.advanceTimersByTimeAsync(300);
  expect(performanceAudio.cancelScoreNotes).toHaveBeenCalledTimes(1);
});

test.each([20, 60])("a shorter output delay while draining ends the range at its revised deadline (%i ms)", async delayMs => {
  performanceAudio.scoreSchedulingSupported = true;
  performanceAudio.extendedScoreQueue = true;
  transport.replaceTab({
    ...emptyTablature(120),
    notes: [{ string: 0, fret: 2, tick: 0, duration: 24 }]
  });
  transport.setRange({ start: 0, end: 24 });
  await transport.play();
  const session = jest.mocked(performanceAudio.scheduleScoreNotes).mock.calls[0][0];
  const report = jest.mocked(performanceAudio.listenScoreDelay).mock.lastCall![0];
  report({ session, delayMs: 150 });
  await jest.advanceTimersByTimeAsync(550);
  expect(transport.getPosition()).toBeCloseTo(19.2);
  const positions: number[] = [];
  const unsubscribe = transport.subscribe(() => positions.push(transport.getPosition()));
  report({ session, delayMs });
  if (delayMs > 50) {
    await jest.advanceTimersByTimeAsync(delayMs - 51);
    expect(transport.getSnapshot().status).toBe("playing");
    await jest.advanceTimersByTimeAsync(1);
  }
  expect(Math.max(...positions)).toBe(24);
  expect(transport.getSnapshot().status).toBe("idle");
  expect(transport.getPlaybackPosition()).toBe(24);
  expect(performanceAudio.scheduleScoreNotes).toHaveBeenCalledTimes(1);
  unsubscribe();
});

test("an output underrun moves the finish deadline without cancelling the last queued note", async () => {
  performanceAudio.scoreSchedulingSupported = true;
  performanceAudio.extendedScoreQueue = true;
  transport.replaceTab({
    ...emptyTablature(120),
    notes: [0, 21].map(tick => ({ string: 0, fret: 2, tick, duration: 3 }))
  });
  transport.setRange({ start: 0, end: 24 });
  await transport.play();
  const schedule = jest.mocked(performanceAudio.scheduleScoreNotes);
  const session = schedule.mock.calls[0][0];
  const report = jest.mocked(performanceAudio.listenScoreDelay).mock.lastCall![0];
  report({ session, delayMs: 50 });
  await jest.advanceTimersByTimeAsync(200);
  const before = transport.getPlaybackPosition();
  report({ session, delayMs: 400 });
  expect(transport.getPlaybackPosition()).toBe(before);
  await jest.advanceTimersByTimeAsync(350);
  expect(transport.getSnapshot().status).toBe("playing");
  expect(performanceAudio.cancelScoreNotes).not.toHaveBeenCalled();
  await jest.advanceTimersByTimeAsync(349);
  expect(transport.getPlaybackPosition()).toBeCloseTo(23.952);
  await jest.advanceTimersByTimeAsync(1);
  expect(transport.getSnapshot().status).toBe("idle");
  expect(schedule.mock.calls.flatMap(call => call[2].map(note => note.endMs))).toEqual([62.5, 500]);
});

test("a tempo change near the end preserves the old beat until it leaves the audio buffer", async () => {
  performanceAudio.scoreSchedulingSupported = true;
  transport.replaceTab({
    ...emptyTablature(120),
    notes: [{ string: 0, fret: 1, tick: 0, duration: 6 }]
  });
  transport.setRange({ start: 0, end: 24 });
  await transport.play();
  const session = jest.mocked(performanceAudio.scheduleScoreNotes).mock.calls[0][0];
  jest.mocked(performanceAudio.listenScoreDelay).mock.lastCall![0]({ session, delayMs: 100 });
  await jest.advanceTimersByTimeAsync(450);
  transport.setSpeed(0.5);
  await jest.advanceTimersByTimeAsync(100);
  expect(transport.getPlaybackPosition()).toBeCloseTo(21.6);
  await jest.advanceTimersByTimeAsync(50);
  expect(transport.getPlaybackPosition()).toBeCloseTo(22.8);
  await jest.advanceTimersByTimeAsync(50);
  expect(transport.getPosition()).toBe(24);
  expect(transport.getSnapshot().status).toBe("idle");
});

test.each([0, 24])("loop at tick %i wraps when the downbeat reaches the output", async start => {
  performanceAudio.scoreSchedulingSupported = true;
  performanceAudio.extendedScoreQueue = true;
  transport.replaceTab({
    ...emptyTablature(120),
    notes: [{ string: 0, fret: 2, tick: start, duration: 12 }]
  });
  transport.setRange({ start, end: start + 24 });
  transport.setLoop(true);
  await transport.play();
  const schedule = jest.mocked(performanceAudio.scheduleScoreNotes);
  const session = schedule.mock.calls[0][0];
  jest.mocked(performanceAudio.listenScoreDelay).mock.lastCall![0]({ session, delayMs: 85 });
  await jest.advanceTimersByTimeAsync(500);
  expect(schedule).toHaveBeenCalledTimes(2);
  expect(transport.getPlaybackPosition()).toBeCloseTo(start + 19.92);
  const motion = transport.getPlaybackMotion(start + 24)!;
  expect(motion.until - performance.now()).toBeCloseTo(85);
  expect(motion.tickAt(motion.until)).toBeCloseTo(start + 24);
  expect(transport.getControlsSnapshot()).toMatchObject({ completedLoops: 0, practiceBpm: 120 });
  await jest.advanceTimersByTimeAsync(85);
  expect(transport.getPosition()).toBeCloseTo(start);
  expect(transport.getControlsSnapshot()).toMatchObject({ completedLoops: 1, practiceBpm: 120 });
  expect(transport.getPlaybackPosition()).toBeCloseTo(start);
  await jest.advanceTimersByTimeAsync(125);
  expect(transport.getPlaybackPosition()).toBeCloseTo(start + 6);
  await jest.advanceTimersByTimeAsync(375);
  expect(transport.getPlaybackPosition()).toBeCloseTo(start);
  expect(schedule).toHaveBeenCalledTimes(3);
});

test.each(["disable", "speed"])("a loop subscriber can %s and pause without leaving an old timer", async action => {
  performanceAudio.scoreSchedulingSupported = true;
  performanceAudio.extendedScoreQueue = true;
  jest.mocked(performanceAudio.listenScoreDelay).mockReturnValueOnce({ remove: jest.fn() });
  transport.replaceTab({
    ...emptyTablature(120),
    notes: [{ string: 0, fret: 2, tick: 0, duration: 3 }]
  });
  transport.setRange({ start: 0, end: 3 }, true);
  await transport.play();
  let changed = false;
  const unsubscribe = transport.subscribe(() => {
    if (changed || transport.getControlsSnapshot().completedLoops !== 1) return;
    changed = true;
    if (action === "disable") transport.setLoop(false);
    else transport.setSpeed(0.5);
  });
  await jest.advanceTimersByTimeAsync(65);
  unsubscribe();
  expect(changed).toBe(true);
  transport.pause();
  expect(jest.getTimerCount()).toBe(0);
});

test("only an explicit pause discards buffered audio on supported players", async () => {
  performanceAudio.scoreSchedulingSupported = true;
  performanceAudio.extendedScoreQueue = true;
  const original = performanceAudio.pauseScoreNotes;
  const pause = jest.fn();
  performanceAudio.pauseScoreNotes = pause;
  try {
    transport.replaceTab({
      ...emptyTablature(120),
      notes: [{ string: 2, fret: 1, tick: 0, duration: 3 }]
    });
    transport.setRange({ start: 0, end: 12 }, true);
    await transport.play();
    const schedule = jest.mocked(performanceAudio.scheduleScoreNotes);
    const session = schedule.mock.calls[0][0];
    await jest.advanceTimersByTimeAsync(215);
    transport.pause();
    transport.pause();
    expect(pause.mock.calls).toEqual([[session]]);
    expect(performanceAudio.cancelScoreNotes).not.toHaveBeenCalled();
    transport.rewind();
    transport.setLoop(false);
    await transport.play();
    await jest.advanceTimersByTimeAsync(260);
    expect(transport.getSnapshot().status).toBe("idle");
    expect(pause).toHaveBeenCalledTimes(1);
    expect(performanceAudio.cancelScoreNotes).toHaveBeenCalledTimes(1);
  } finally {
    performanceAudio.pauseScoreNotes = original;
  }
});

test("a trainer advances its queued tempo while the initial output timestamp is pending", async () => {
  performanceAudio.scoreSchedulingSupported = true;
  performanceAudio.extendedScoreQueue = true;
  jest.mocked(performanceAudio.listenScoreDelay).mockReturnValueOnce({ remove: jest.fn() });
  transport.replaceTab(score([{ string: 0, fret: 2, tick: 0, duration: 6 }]));
  transport.setRange({ start: 0, end: 6 });
  transport.setPractice({
    ...defaultTabPractice(),
    trainer: { enabled: true, startBpm: 100, targetBpm: 140, stepBpm: 20, repeats: 1 }
  });
  await transport.play();
  await jest.advanceTimersByTimeAsync(151);
  const schedule = jest.mocked(performanceAudio.scheduleScoreNotes);
  const notes = schedule.mock.calls.flatMap(([, , batch]) => batch);
  expect(notes.map(note => note.atMs)).toEqual([0, 150, 275]);
  expect(notes[2].endMs).toBeCloseTo(275 + 15000 / 140);
  transport.setLoop(false);
  expect(performanceAudio.cancelScoreNotes).toHaveBeenCalledTimes(1);
  transport.pause();
  expect(jest.getTimerCount()).toBe(0);
});

test.each([76, 170])("a short loop retains the native clock until the first output timestamp at %i ms", async arrival => {
  performanceAudio.scoreSchedulingSupported = true;
  performanceAudio.extendedScoreQueue = true;
  const remove = jest.fn();
  const listen = jest.mocked(performanceAudio.listenScoreDelay);
  listen.mockReturnValueOnce({ remove });
  transport.replaceTab({
    ...emptyTablature(120),
    notes: [{ string: 0, fret: 2, tick: 0, duration: 3 }]
  });
  transport.setRange({ start: 0, end: 3 }, true);
  const start = performance.now();
  await transport.play();
  const schedule = jest.mocked(performanceAudio.scheduleScoreNotes);
  const session = schedule.mock.calls[0][0];
  await jest.advanceTimersByTimeAsync(arrival);
  expect(remove).not.toHaveBeenCalled();
  expect(new Set(schedule.mock.calls.map(([id]) => id))).toEqual(new Set([session]));
  const passes = Math.floor(arrival / 62.5);
  expect(schedule.mock.calls.flatMap(([, , batch]) => batch.map(note => note.atMs)))
    .toEqual(Array.from({ length: passes + 3 }, (_, i) => i * 62.5));
  const before = transport.getPlaybackPosition();
  listen.mock.calls[0][0]({ session, delayMs: 75 });
  expect(transport.getPlaybackPosition()).toBeCloseTo(before);
  expect(transport.getPlaybackMotion(3)!.until - start).toBeCloseTo((passes + 1) * 62.5 + 75);
  await jest.advanceTimersByTimeAsync(350);
  expect(remove).not.toHaveBeenCalled();
  expect(new Set(schedule.mock.calls.map(([id]) => id))).toEqual(new Set([session]));
  const attacks = schedule.mock.calls.flatMap(([, elapsed, batch]) =>
    batch.map(note => [elapsed, note.atMs])
  );
  expect(attacks.slice(0, 3)).toEqual([[0, 0], [0, 62.5], [0, 125]]);
  expect(attacks.length).toBeGreaterThanOrEqual(7);
  attacks.forEach(([elapsed, at], index) => {
    expect(at).toBe(index * 62.5);
    if (elapsed > 0) expect(at - elapsed).toBeGreaterThanOrEqual(75);
  });
  transport.pause();
  expect(remove).toHaveBeenCalledTimes(1);
  expect(performanceAudio.cancelScoreNotes).toHaveBeenCalledTimes(1);
  expect(jest.getTimerCount()).toBe(0);
});

test.each([0, 12])("a buffered practice loop starting at tick %i queues the downbeat before the mixer renders it", async start => {
  performanceAudio.scoreSchedulingSupported = true;
  performanceAudio.extendedScoreQueue = true;
  transport.replaceTab({
    ...emptyTablature(120),
    notes: [0, 12, 24, 36].map((tick, fret) => ({ string: 0, fret, tick, duration: 6 }))
  });
  transport.setRange({ start, end: start + 24 }, true);
  await transport.play();
  const schedule = jest.mocked(performanceAudio.scheduleScoreNotes);
  const session = schedule.mock.calls[0][0];
  const attacks = () => schedule.mock.calls.flatMap(([, , events]) => events.map(event => event.atMs));
  await jest.advanceTimersByTimeAsync(175);
  jest.mocked(performanceAudio.listenScoreDelay).mock.lastCall![0]({ session, delayMs: 80 });
  await jest.advanceTimersByTimeAsync(225);
  expect(attacks()).toEqual([0, 250, 500, 750]);
  await jest.advanceTimersByTimeAsync(150);
  expect(transport.getPlaybackPosition()).toBeCloseTo(start + 22.56);
  await jest.advanceTimersByTimeAsync(30);
  expect(transport.getPlaybackPosition()).toBeCloseTo(start);
  await jest.advanceTimersByTimeAsync(500);
  expect(transport.getControlsSnapshot().completedLoops).toBe(2);
  expect(attacks().slice(0, 6)).toEqual([0, 250, 500, 750, 1000, 1250]);
  expect(new Set(schedule.mock.calls.map(([id]) => id))).toEqual(new Set([session]));
  expect(performanceAudio.guitarString).not.toHaveBeenCalled();
  transport.pause();
  expect(performanceAudio.cancelScoreNotes).toHaveBeenCalledTimes(1);
  expect(jest.getTimerCount()).toBe(0);
});

test.each(["disable", "retime"])("%s a buffered practice loop discards its staged pass", async action => {
  performanceAudio.scoreSchedulingSupported = true;
  performanceAudio.extendedScoreQueue = true;
  transport.replaceTab({
    ...emptyTablature(120),
    notes: [0, 12].map(tick => ({ string: 0, fret: 2, tick, duration: 3 }))
  });
  transport.setRange({ start: 0, end: 24 }, true);
  await transport.play();
  const schedule = jest.mocked(performanceAudio.scheduleScoreNotes);
  const session = schedule.mock.calls[0][0];
  jest.mocked(performanceAudio.listenScoreDelay).mock.lastCall![0]({ session, delayMs: 80 });
  await jest.advanceTimersByTimeAsync(125);
  expect(schedule.mock.calls.flatMap(([, , batch]) => batch.map(event => event.atMs))).toEqual([0, 250, 500, 750]);
  if (action === "disable") transport.setLoop(false);
  else transport.setSpeed(0.5);
  expect(performanceAudio.cancelScoreNotes).toHaveBeenCalledWith(session, []);
  await jest.advanceTimersByTimeAsync(500);
  const replacement = schedule.mock.calls.filter(([id]) => id !== session);
  expect(replacement.flatMap(([, , events]) => events.map(event => event.atMs)))
    .toEqual(action === "disable" ? [125] : [250, 750, 1250]);
  if (action === "disable") expect(transport.getSnapshot().status).toBe("idle");
  transport.pause();
  expect(jest.getTimerCount()).toBe(0);
});

test.each([1, 5, 16])("a buffered loop restarts the written repeat on all %i tracks", async count => {
  performanceAudio.scoreSchedulingSupported = true;
  performanceAudio.multiTrackScoreSupported = true;
  performanceAudio.extendedScoreQueue = true;
  const part = {
    ...emptyTablature(120, 1, 4),
    barCount: 2,
    notes: [0, 24].map((tick, fret) => ({ string: 0, fret, tick, duration: 24 }))
  };
  transport.replaceTab({
    ...part,
    tracks: Array.from({ length: count - 1 }, () => part),
    repeats: [{ startBar: 0, endBar: 0 }]
  });
  transport.setLoop(true);
  await transport.play();
  const schedule = jest.mocked(performanceAudio.scheduleScoreNotes);
  const session = schedule.mock.calls[0][0];
  jest.mocked(performanceAudio.listenScoreDelay).mock.lastCall![0]({ session, delayMs: 80 });
  await jest.advanceTimersByTimeAsync(2700);
  const events = schedule.mock.calls.flatMap(([, , batch]) => batch).filter(event => event.atMs < 3000);
  expect(new Set(schedule.mock.calls.map(([id]) => id))).toEqual(new Set([session]));
  expect(events).toHaveLength(count * 6);
  for (let i = 0; i < 6; i++) {
    const attack = events.filter(event => event.atMs === i * 500);
    expect(new Set(attack.map(event => event.string)).size).toBe(count);
    expect(attack.find(event => event.string === 0)?.key).toBe("440:" + (i % 3 === 2 ? 41 : 40) + ":string0");
  }
  transport.pause();
});

test.each([77, 147])("disabling a live loop cancels the staged attack and keeps the current voice (%i ms)", async delayMs => {
  performanceAudio.scoreSchedulingSupported = true;
  performanceAudio.extendedScoreQueue = true;
  const listen = jest.mocked(performanceAudio.listenScoreDelay);
  listen.mockReturnValueOnce({ remove: jest.fn() });
  transport.replaceTab({
    ...emptyTablature(125),
    notes: [{ string: 0, fret: 2, tick: 0, duration: 3 }]
  });
  transport.setRange({ start: 0, end: 3 }, true);
  await transport.play();
  const schedule = jest.mocked(performanceAudio.scheduleScoreNotes);
  const session = schedule.mock.calls[0][0];
  listen.mock.lastCall![0]({ session, delayMs });
  await jest.advanceTimersByTimeAsync(130);
  const expected = delayMs === 77 ? [0, 60, 120, 180] : [0, 60, 120, 180, 240];
  expect(schedule.mock.calls.flatMap(([, , batch]) => batch.map(note => note.atMs)))
    .toEqual(expected);
  transport.setLoop(false);
  expect(performanceAudio.cancelScoreNotes).toHaveBeenCalledWith(session, [120, -1, -1, -1, -1, -1]);
  await jest.advanceTimersByTimeAsync(50 + delayMs);
  expect(schedule).toHaveBeenCalledTimes(expected.length);
  expect(transport.getSnapshot()).toMatchObject({ status: "idle", tick: 3 });
});

test.each([77, 147])("turning off a short loop presents every buffered pass (%i ms)", async delayMs => {
  performanceAudio.scoreSchedulingSupported = true;
  performanceAudio.extendedScoreQueue = true;
  transport.replaceTab({
    ...emptyTablature(125),
    notes: [{ string: 0, fret: 2, tick: 0, duration: 3 }]
  });
  transport.setRange({ start: 0, end: 3 });
  transport.setLoop(true);
  await transport.play();
  const schedule = jest.mocked(performanceAudio.scheduleScoreNotes);
  const session = schedule.mock.calls[0][0];
  jest.mocked(performanceAudio.listenScoreDelay).mock.lastCall![0]({ session, delayMs });
  await jest.advanceTimersByTimeAsync(130);
  expect(schedule).toHaveBeenCalledTimes(3);
  transport.setLoop(false);
  await jest.advanceTimersByTimeAsync(120 + delayMs - 130);
  expect(transport.getSnapshot().status).toBe("playing");
  expect(transport.getPosition()).toBeCloseTo(0);
  expect(transport.getPlaybackMotion(3)!.until - performance.now()).toBeCloseTo(60);
  await jest.advanceTimersByTimeAsync(59);
  expect(transport.getPlaybackPosition()).toBeCloseTo(2.95);
  await jest.advanceTimersByTimeAsync(1);
  expect(transport.getSnapshot()).toMatchObject({ status: "idle", tick: 3 });
});

test.each([
  [false, false],
  [true, false],
  [false, true],
  [true, true]
])("a pause from the loop notification cannot start another attack (scheduled %s, count-in %s)", async (scheduled, countIn) => {
  performanceAudio.scoreSchedulingSupported = scheduled;
  performanceAudio.extendedScoreQueue = scheduled;
  transport.replaceTab({
    ...emptyTablature(120, 1),
    notes: [{ string: 0, fret: 2, tick: 0, duration: 6 }]
  });
  transport.setRange({ start: 0, end: 6 });
  transport.setLoop(true);
  if (countIn) transport.setPractice({
    ...defaultTabPractice(),
    countInBars: 1,
    countInBetweenLoops: true
  });
  await transport.play();
  if (countIn) await jest.advanceTimersByTimeAsync(500);
  const attack = scheduled ? performanceAudio.scheduleScoreNotes : performanceAudio.guitarString;
  expect(attack).toHaveBeenCalledTimes(1);
  const unsubscribe = transport.subscribe(() => {
    const { status, completedLoops } = transport.getSnapshot();
    if (status === "playing" && completedLoops === 1) transport.pause();
  });
  await jest.advanceTimersByTimeAsync(250);
  unsubscribe();
  expect(transport.getSnapshot().status).toBe("idle");
  expect(attack).toHaveBeenCalledTimes(1);
  await transport.play();
  if (countIn) await jest.advanceTimersByTimeAsync(500);
  expect(attack).toHaveBeenCalledTimes(2);
});

test.each([550, 600, 650])("pausing at %i ms only credits audible trainer loops", async pauseAt => {
  performanceAudio.scoreSchedulingSupported = true;
  performanceAudio.extendedScoreQueue = true;
  transport.replaceTab({
    ...emptyTablature(120),
    notes: [{ string: 0, fret: 2, tick: 0, duration: 24 }]
  });
  transport.setRange({ start: 0, end: 24 });
  transport.setPractice({
    ...defaultTabPractice(),
    trainer: { enabled: true, startBpm: 120, targetBpm: 160, stepBpm: 20, repeats: 1 }
  });
  await transport.play();
  const session = jest.mocked(performanceAudio.scheduleScoreNotes).mock.calls[0][0];
  jest.mocked(performanceAudio.listenScoreDelay).mock.lastCall![0]({ session, delayMs: 100 });
  await jest.advanceTimersByTimeAsync(pauseAt);
  const audible = transport.getPlaybackPosition();
  transport.pause();
  expect(transport.getPosition()).toBeCloseTo(audible);
  expect(transport.getSnapshot()).toMatchObject({
    completedLoops: pauseAt < 600 ? 0 : 1,
    practiceBpm: pauseAt < 600 ? 120 : 140
  });
  await transport.play();
  await jest.advanceTimersByTimeAsync(150);
  expect(transport.getSnapshot()).toMatchObject({ completedLoops: 1, practiceBpm: 140 });
});

test.each(["pause", "seek", "reset"])("%s during multiple buffered passes preserves audible practice progress", async action => {
  performanceAudio.scoreSchedulingSupported = true;
  performanceAudio.extendedScoreQueue = true;
  transport.replaceTab({
    ...emptyTablature(125),
    notes: [{ string: 0, fret: 2, tick: 0, duration: 3 }]
  });
  transport.setRange({ start: 0, end: 3 });
  transport.setPractice({
    ...defaultTabPractice(),
    trainer: { enabled: true, startBpm: 125, targetBpm: 165, stepBpm: 10, repeats: 1 }
  });
  await transport.play();
  const session = jest.mocked(performanceAudio.scheduleScoreNotes).mock.calls[0][0];
  jest.mocked(performanceAudio.listenScoreDelay).mock.lastCall![0]({ session, delayMs: 147 });
  await jest.advanceTimersByTimeAsync(220);
  expect(transport.getSnapshot().completedLoops).toBeGreaterThanOrEqual(3);
  expect(transport.getControlsSnapshot()).toMatchObject({ completedLoops: 1, practiceBpm: 135 });
  if (action === "reset") transport.setSpeed(0.5);
  if (action === "seek") transport.seek(1, true);
  else transport.pause();
  expect(transport.getSnapshot()).toMatchObject({
    completedLoops: action === "reset" ? 0 : 1,
    practiceBpm: action === "reset" ? 62.5 : 135
  });
});

test.each([1, 2])("a buffered trainer loop plans attacks and releases at the tempo due after %i passes", async repeats => {
  performanceAudio.scoreSchedulingSupported = true;
  performanceAudio.extendedScoreQueue = true;
  transport.replaceTab({
    ...emptyTablature(120),
    notes: [12, 24].map(tick => ({ string: 0, fret: 2, tick, duration: 6 }))
  });
  transport.setRange({ start: 12, end: 36 });
  transport.setPractice({
    ...defaultTabPractice(),
    trainer: { enabled: true, startBpm: 100, targetBpm: 120, stepBpm: 20, repeats }
  });
  await transport.play();
  const schedule = jest.mocked(performanceAudio.scheduleScoreNotes);
  const session = schedule.mock.calls[0][0];
  jest.mocked(performanceAudio.listenScoreDelay).mock.lastCall![0]({ session, delayMs: 80 });
  const change = 600 * repeats;
  await jest.advanceTimersByTimeAsync(change - 150);
  const queued = () => schedule.mock.calls.flatMap(([, , batch]) => batch.map(({ atMs, endMs }) => [atMs, endMs]));
  expect(queued().slice(-2)).toEqual([[change, change + 125], [change + 250, change + 375]]);
  await jest.advanceTimersByTimeAsync(229);
  expect(transport.getControlsSnapshot().practiceBpm).toBe(100);
  await jest.advanceTimersByTimeAsync(1);
  expect(transport.getControlsSnapshot()).toMatchObject({ completedLoops: repeats, practiceBpm: 120 });
  await jest.advanceTimersByTimeAsync(250);
  expect(transport.getPlaybackPosition()).toBeCloseTo(24);
  expect(queued().slice(-2)).toEqual([[change + 500, change + 625], [change + 750, change + 875]]);
  expect(new Set(schedule.mock.calls.map(([id]) => id))).toEqual(new Set([session]));
  transport.pause();
  expect(jest.getTimerCount()).toBe(0);
});

test("starting halfway through a buffered trainer loop keeps the first full pass at the initial tempo", async () => {
  performanceAudio.scoreSchedulingSupported = true;
  performanceAudio.extendedScoreQueue = true;
  transport.replaceTab({
    ...emptyTablature(120),
    notes: [0, 12].map(tick => ({ string: 0, fret: 2, tick, duration: 6 }))
  });
  transport.setRange({ start: 0, end: 24 });
  transport.setPractice({
    ...defaultTabPractice(),
    trainer: { enabled: true, startBpm: 100, targetBpm: 120, stepBpm: 20, repeats: 1 }
  });
  transport.seek(12);
  await transport.play();
  const schedule = jest.mocked(performanceAudio.scheduleScoreNotes);
  const session = schedule.mock.calls[0][0];
  jest.mocked(performanceAudio.listenScoreDelay).mock.lastCall![0]({ session, delayMs: 80 });
  await jest.advanceTimersByTimeAsync(700);
  expect(transport.getControlsSnapshot()).toMatchObject({ completedLoops: 0, practiceBpm: 100 });
  expect(schedule.mock.calls.flatMap(([, , events]) => events.map(event => event.atMs)))
    .toEqual([0, 300, 600, 900, 1150]);
  await jest.advanceTimersByTimeAsync(280);
  expect(transport.getControlsSnapshot()).toMatchObject({ completedLoops: 1, practiceBpm: 120 });
  transport.pause();
});

test.each([
  [100, 125, 4600, 20],
  [150, 90, 3080, 105]
])("queued downbeats and cursor deadlines stay aligned across two loops at %i → %i BPM", async (tempo, next, change, delayMs) => {
  performanceAudio.scoreSchedulingSupported = true;
  performanceAudio.extendedScoreQueue = true;
  transport.replaceTab({
    ...emptyTablature(tempo),
    barCount: 3,
    notes: [1, 3, 5].map((string, i) => ({ string, fret: 0, tick: 96 * i, duration: 12 }))
  });
  transport.setLoop(true);
  await transport.play();
  const start = performance.now();
  const schedule = jest.mocked(performanceAudio.scheduleScoreNotes);
  const report = () => jest.mocked(performanceAudio.listenScoreDelay).mock.lastCall![0]({
    session: schedule.mock.lastCall![0], delayMs
  });
  report();
  await jest.advanceTimersByTimeAsync(change);
  transport.setPlaybackTempo(next);
  const session = schedule.mock.lastCall![0];
  report();
  for (const pass of [1, 2]) {
    const downbeat = (pass * 12 * 60000 - change * tempo) / next;
    const deadline = start + change + downbeat + delayMs;
    await jest.advanceTimersByTimeAsync(Math.floor(deadline - performance.now() - 10));
    const attacks = schedule.mock.calls.filter(([id]) => id === session)
      .flatMap(([, , batch]) => batch.filter(note => note.string === 1));
    expect(attacks).toHaveLength(pass);
    expect(attacks[pass - 1].atMs).toBeCloseTo(downbeat);
    const motion = transport.getPlaybackMotion(288)!;
    expect(motion.until).toBeCloseTo(deadline);
    expect(motion.continuation!.tickAt(deadline)).toBeCloseTo(0);
    await jest.advanceTimersByTimeAsync(35);
    expect(transport.getPlaybackPosition()).toBeCloseTo((performance.now() - deadline) * next * 24 / 60000);
  }
  transport.pause();
});

test("a queued return to an earlier row is available before the last audio buffer", async () => {
  performanceAudio.scoreSchedulingSupported = true;
  performanceAudio.extendedScoreQueue = true;
  transport.replaceTab({
    ...emptyTablature(125),
    barCount: 3,
    notes: [1, 3, 5].map((string, i) => ({ string, fret: 0, tick: 96 * i, duration: 12 }))
  });
  transport.setLoop(true);
  await transport.play();
  const schedule = jest.mocked(performanceAudio.scheduleScoreNotes);
  const session = schedule.mock.calls[0][0];
  jest.mocked(performanceAudio.listenScoreDelay).mock.lastCall![0]({ session, delayMs: 20 });
  await jest.advanceTimersByTimeAsync(5660);
  expect(schedule.mock.calls.flatMap(([, , notes]) => notes.map(n => n.atMs))).toContain(5760);
  expect(transport.getQueuedLoop(192)).toMatchObject({ start: 0, end: 288 });
  expect(transport.getQueuedLoop(288)).toBeUndefined();
  const planned = transport.getPlaybackMotion(288)!;
  expect(planned.until - performance.now()).toBeCloseTo(120);
  expect(planned.continuation!.tickAt(planned.until + 100)).toBeCloseTo(5);
  await jest.advanceTimersByTimeAsync(100);
  const motion = transport.getPlaybackMotion(288)!;
  expect(motion.until - performance.now()).toBeCloseTo(20);
  expect(motion.continuation!.tickAt(motion.until + 100)).toBeCloseTo(5);
  transport.pause();
  expect(transport.getQueuedLoop(192)).toBeUndefined();
});

test("the native playhead can sample a buffered trainer wrap while the JS clock is stalled", async () => {
  performanceAudio.scoreSchedulingSupported = true;
  performanceAudio.extendedScoreQueue = true;
  transport.replaceTab(score([{ string: 0, fret: 2, tick: 0, duration: 12 }]));
  transport.setRange({ start: 0, end: 24 });
  transport.setPractice({
    ...defaultTabPractice(),
    trainer: { enabled: true, startBpm: 100, targetBpm: 120, stepBpm: 20, repeats: 1 }
  });
  await transport.play();
  const session = jest.mocked(performanceAudio.scheduleScoreNotes).mock.calls[0][0];
  jest.mocked(performanceAudio.listenScoreDelay).mock.lastCall![0]({ session, delayMs: 80 });
  await jest.advanceTimersByTimeAsync(600);
  const motion = transport.getPlaybackMotion(96)!;
  expect(transport.getQueuedLoop()).toMatchObject({ start: 0, end: 24 });
  expect(motion.until - performance.now()).toBeCloseTo(80);
  expect(motion.tickAt(motion.until)).toBe(24);
  const next = motion.continuation!;
  expect(next).toBeDefined();
  expect(next.start).toBe(0);
  expect(next.until - motion.until).toBeCloseTo(500);
  expect(next.tickAt(motion.until)).toBeCloseTo(0);
  expect(next.tickAt(motion.until + 100)).toBeCloseTo(4.8);
  expect(next.tickAt(next.until)).toBe(24);
  expect(transport.getPlaybackMotion(23)?.continuation).toBeUndefined();
  expect(transport.getControlsSnapshot().completedLoops).toBe(0);
  await jest.advanceTimersByTimeAsync(180);
  expect(transport.getPlaybackPosition()).toBeCloseTo(4.8);
  expect(transport.getQueuedLoop()).toBeUndefined();
  expect(transport.getControlsSnapshot().completedLoops).toBe(1);
  transport.pause();
});

test("a trainer step changes cursor speed at the audible downbeat", async () => {
  performanceAudio.scoreSchedulingSupported = true;
  performanceAudio.extendedScoreQueue = true;
  transport.replaceTab(score([{ string: 0, fret: 2, tick: 0, duration: 12 }]));
  transport.setRange({ start: 0, end: 24 });
  transport.setPractice({
    ...defaultTabPractice(),
    trainer: { enabled: true, startBpm: 60, targetBpm: 80, stepBpm: 20, repeats: 1 }
  });
  await transport.play();
  const session = jest.mocked(performanceAudio.scheduleScoreNotes).mock.calls[0][0];
  jest.mocked(performanceAudio.listenScoreDelay).mock.lastCall![0]({ session, delayMs: 100 });
  await jest.advanceTimersByTimeAsync(1050);
  expect(transport.getSnapshot().practiceBpm).toBe(80);
  expect(transport.getPlaybackPosition()).toBeCloseTo(22.8);
  const controls = transport.getControlsSnapshot();
  expect(controls).toMatchObject({ practiceBpm: 60, completedLoops: 0 });
  await jest.advanceTimersByTimeAsync(49);
  expect(transport.getControlsSnapshot()).toBe(controls);
  await jest.advanceTimersByTimeAsync(1);
  expect(transport.getControlsSnapshot()).toMatchObject({ practiceBpm: 80, completedLoops: 1 });
  await jest.advanceTimersByTimeAsync(125);
  expect(transport.getPlaybackPosition()).toBeCloseTo(4);
});

test.each([24, 48])("pause keeps the audible position and resumes pending attacks (range end %i)", async end => {
  performanceAudio.scoreSchedulingSupported = true;
  performanceAudio.extendedScoreQueue = true;
  transport.replaceTab({
    ...emptyTablature(120),
    notes: [0, 21, 24].map(tick => ({ string: 0, fret: 2, tick, duration: 3 }))
  });
  transport.setRange({ start: 0, end });
  transport.setPractice({ ...defaultTabPractice(), metronome: true });
  await transport.play();
  const schedule = jest.mocked(performanceAudio.scheduleScoreNotes);
  const session = schedule.mock.calls[0][0];
  jest.mocked(performanceAudio.listenScoreDelay).mock.lastCall![0]({ session, delayMs: 100 });
  await jest.advanceTimersByTimeAsync(525);
  expect(transport.getPlaybackPosition()).toBeCloseTo(20.4);
  transport.pause();
  expect(transport.getPosition()).toBeCloseTo(20.4);
  schedule.mockClear();
  jest.mocked(performanceAudio.metronomeBeat).mockClear();
  await transport.play();
  const attacks = schedule.mock.calls.flatMap(call => call[2]).map(note => note.atMs);
  expect(attacks).toHaveLength(end === 24 ? 1 : 2);
  expect(attacks[0]).toBeCloseTo(12.5);
  if (end === 48) expect(attacks[1]).toBeCloseTo(75);
  await jest.advanceTimersByTimeAsync(76);
  expect(performanceAudio.metronomeBeat).toHaveBeenCalledTimes(end === 24 ? 0 : 1);
});

test("rewinding during the last buffered beat cancels the old cursor deadline", async () => {
  performanceAudio.scoreSchedulingSupported = true;
  transport.replaceTab({
    ...emptyTablature(120),
    notes: [{ string: 0, fret: 1, tick: 0, duration: 6 }]
  });
  transport.setRange({ start: 0, end: 24 });
  await transport.play();
  const session = jest.mocked(performanceAudio.scheduleScoreNotes).mock.calls[0][0];
  jest.mocked(performanceAudio.listenScoreDelay).mock.lastCall![0]({ session, delayMs: 100 });
  await jest.advanceTimersByTimeAsync(525);
  expect(transport.getPosition()).toBeCloseTo(20.4);
  transport.rewind();
  await transport.play();
  await jest.advanceTimersByTimeAsync(100);
  expect(transport.getSnapshot().status).toBe("playing");
  expect(transport.getPlaybackPosition()).toBeCloseTo(4.8);
});

test.each([450, 550])("a shorter output delay updates both cursor readers before notifying listeners at %i ms", async time => {
  performanceAudio.scoreSchedulingSupported = true;
  performanceAudio.extendedScoreQueue = true;
  transport.replaceTab({
    ...emptyTablature(120),
    notes: [{ string: 0, fret: 2, tick: 0, duration: 12 }]
  });
  transport.setRange({ start: 0, end: 24 });
  transport.setLoop(true);
  await transport.play();
  const schedule = jest.mocked(performanceAudio.scheduleScoreNotes);
  const listen = jest.mocked(performanceAudio.listenScoreDelay);
  listen.mock.lastCall![0]({ session: schedule.mock.lastCall![0], delayMs: 150 });
  await jest.advanceTimersByTimeAsync(time);
  const calls = schedule.mock.calls.length;
  const positions: number[] = [];
  const unsubscribe = transport.subscribe(() => positions.push(transport.getPosition()));
  listen.mock.lastCall![0]({ session: schedule.mock.lastCall![0], delayMs: 20 });
  unsubscribe();
  const audibleMs = (time - 20) % 500;
  expect(transport.getPlaybackPosition()).toBeCloseTo(audibleMs * 0.048);
  expect(positions).toEqual([expect.closeTo(audibleMs * 0.048)]);
  expect(transport.getPlaybackMotion(24)!.until - performance.now()).toBeCloseTo(500 - audibleMs);
  expect(schedule).toHaveBeenCalledTimes(calls);
});

test("a route change during a rest retimes the cursor but leaves queued attacks intact", async () => {
  performanceAudio.scoreSchedulingSupported = true;
  performanceAudio.extendedScoreQueue = true;
  transport.replaceTab({
    ...emptyTablature(120),
    notes: [0, 144].map(tick => ({ string: 0, fret: 0, tick, duration: 6 }))
  });
  await transport.play();
  const schedule = jest.mocked(performanceAudio.scheduleScoreNotes);
  const session = schedule.mock.calls[0][0];
  const report = jest.mocked(performanceAudio.listenScoreDelay).mock.lastCall![0];
  report({ session, delayMs: 25 });
  await jest.advanceTimersByTimeAsync(500);
  const before = transport.getPlaybackPosition();
  report({ session, delayMs: 150 });
  expect(transport.getPlaybackPosition()).toBeCloseTo(before);
  await jest.advanceTimersByTimeAsync(500);
  expect(transport.getPlaybackPosition()).toBeCloseTo(40.8);
  expect(transport.getPlaybackMotion(144)!.until - performance.now()).toBeCloseTo(2150);
  expect(schedule.mock.calls.flatMap(call => call[2]).map(event => event.atMs)).toEqual([0, 3000]);
});

test("a short final bar enters the display while the mixer drains the output buffer", async () => {
  performanceAudio.scoreSchedulingSupported = true;
  performanceAudio.extendedScoreQueue = true;
  transport.replaceTab({
    ...emptyTablature(200, 1, 8),
    barCount: 2,
    notes: [{ string: 0, fret: 0, tick: 0, duration: 6 }]
  });
  await transport.play();
  const session = jest.mocked(performanceAudio.scheduleScoreNotes).mock.calls[0][0];
  jest.mocked(performanceAudio.listenScoreDelay).mock.lastCall![0]({ session, delayMs: 217 });
  await jest.advanceTimersByTimeAsync(366);
  expect(transport.getPosition()).toBeLessThan(12);
  await jest.advanceTimersByTimeAsync(1);
  expect(transport.getPosition()).toBe(12);
  await jest.advanceTimersByTimeAsync(150);
  expect(transport.getSnapshot().status).toBe("idle");
});

test.each([0, 17.9, 85])("the next staff is notified on the audible bar line with %s ms output delay", async delayMs => {
  performanceAudio.scoreSchedulingSupported = true;
  performanceAudio.extendedScoreQueue = true;
  transport.replaceTab({
    ...emptyTablature(137, 1, 4),
    barCount: 3,
    notes: [{ string: 0, fret: 0, tick: 0, duration: 12 }]
  });
  await transport.play();
  const session = jest.mocked(performanceAudio.scheduleScoreNotes).mock.calls[0][0];
  jest.mocked(performanceAudio.listenScoreDelay).mock.lastCall![0]({ session, delayMs });
  const start = performance.now();
  const crossings: number[] = [];
  const unsubscribe = transport.subscribe(() => {
    if (transport.getPosition() >= (crossings.length + 1) * 24)
      crossings.push(performance.now() - start);
  });
  await jest.advanceTimersByTimeAsync(1100);
  unsubscribe();
  expect(crossings).toEqual([1, 2].map(bar => Math.ceil(bar * 60000 / 137 + delayMs)));
  expect(performanceAudio.scheduleScoreNotes).toHaveBeenCalledTimes(1);
});

async function playStaffWithRest(metronome = false) {
  performanceAudio.scoreSchedulingSupported = true;
  performanceAudio.extendedScoreQueue = true;
  transport.replaceTab({
    ...emptyTablature(120, 1, 4),
    barCount: 3,
    notes: [{ string: 0, fret: 0, tick: 0, duration: 12 }]
  });
  if (metronome) transport.setPractice({ ...defaultTabPractice(), metronome });
  await transport.play();
  const session = jest.mocked(performanceAudio.scheduleScoreNotes).mock.calls[0][0];
  const report = jest.mocked(performanceAudio.listenScoreDelay).mock.lastCall![0];
  report({ session, delayMs: 100 });
  return { report, session };
}

test.each([499, 501, 507])("a shorter output delay at %i ms retimes the next staff during a rest", async time => {
  const { report, session } = await playStaffWithRest();
  const start = performance.now();
  await jest.advanceTimersByTimeAsync(time);
  const crossings: number[] = [];
  const unsubscribe = transport.subscribe(() => {
    if (transport.getPosition() >= 24 && !crossings.length)
      crossings.push(performance.now() - start);
  });
  report({ session, delayMs: 8 });
  await jest.advanceTimersByTimeAsync(50);
  unsubscribe();
  expect(crossings).toEqual([508]);
  expect(performanceAudio.scheduleScoreNotes).toHaveBeenCalledTimes(1);
});

test.each([499, 500])("retiming a staff at %i ms leaves a pending metronome pulse on the mixer clock", async time => {
  const { report, session } = await playStaffWithRest(true);
  setTimeout(() => report({ session, delayMs: 8 }), time);
  await jest.advanceTimersByTimeAsync(499);
  expect(performanceAudio.metronomeBeat).toHaveBeenCalledTimes(1);
  await jest.advanceTimersByTimeAsync(1);
  expect(performanceAudio.metronomeBeat).toHaveBeenCalledTimes(2);
  await jest.advanceTimersByTimeAsync(8);
  expect(transport.getPosition()).toBe(24);
  expect(performanceAudio.metronomeBeat).toHaveBeenCalledTimes(2);
});

test.each(["pause", "speed"])("a synchronous %s at the retimed bar leaves no stale timer", async action => {
  const { report, session } = await playStaffWithRest();
  await jest.advanceTimersByTimeAsync(501);
  let handled = false;
  const unsubscribe = transport.subscribe(() => {
    if (handled || transport.getPosition() < 24) return;
    handled = true;
    if (action === "speed") transport.setSpeed(0.5);
    else transport.pause();
  });
  for (const delayMs of [20, 15, 8]) report({ session, delayMs });
  await jest.advanceTimersByTimeAsync(7);
  unsubscribe();
  expect(handled).toBe(true);
  if (action === "speed") {
    expect(transport.getSnapshot().speed).toBe(0.5);
    expect(jest.getTimerCount()).toBe(1);
    transport.pause();
  }
  expect(transport.getSnapshot().status).toBe("idle");
  expect(transport.getPosition()).toBe(24);
  expect(jest.getTimerCount()).toBe(0);
});

test("native presentation time shifts the playhead without rescheduling the music", async () => {
  performanceAudio.scoreSchedulingSupported = true;
  const remove = jest.fn();
  const listen = jest.mocked(performanceAudio.listenScoreDelay);
  listen.mockReturnValueOnce({ remove });
  transport.replaceTab({
    ...emptyTablature(120),
    notes: [0, 24].map(tick => ({ string: 0, fret: 0, tick, duration: 12 }))
  });
  await transport.play();
  const schedule = jest.mocked(performanceAudio.scheduleScoreNotes);
  const session = schedule.mock.calls[0][0];
  const initial = transport.getPlaybackMotion(24)!;
  expect(listen).toHaveBeenCalled();
  const report = listen.mock.lastCall![0];
  report({ session: session + 1, delayMs: 40 });
  expect(transport.getPlaybackMotion(24)?.clock).toBe(initial.clock);
  report({ session, delayMs: 75 });
  const motion = transport.getPlaybackMotion(24)!;
  expect(motion.clock).not.toBe(initial.clock);
  expect(motion.until - initial.until).toBeCloseTo(75);
  expect(motion.tickAt(performance.now())).toBe(0);
  expect(motion.tickAt(performance.now() + 325)).toBeCloseTo(12);
  await jest.advanceTimersByTimeAsync(325);
  expect(transport.getPlaybackPosition()).toBeCloseTo(12);
  expect(transport.getPosition()).toBeCloseTo(12);
  expect(schedule.mock.calls.flatMap(call => call[2]).map(event => event.atMs)).toEqual([0, 500]);
  transport.pause();
  expect(remove).toHaveBeenCalledTimes(1);
  const paused = transport.getPosition();
  report({ session, delayMs: 200 });
  expect(transport.getPosition()).toBe(paused);
});

test.each(["mute", "speed", "loop"])("a live %s change keeps the audible cursor continuous while replacing the queue", async change => {
  performanceAudio.scoreSchedulingSupported = true;
  performanceAudio.extendedScoreQueue = true;
  performanceAudio.multiTrackScoreSupported = true;
  const part = score([0, 24, 48, 72].map(tick => ({ string: 0, fret: 0, tick, duration: 24 })));
  transport.replaceTab({ ...part, tempo: 120, tracks: [part] });
  await transport.play();
  const schedule = jest.mocked(performanceAudio.scheduleScoreNotes);
  const session = schedule.mock.calls[0][0];
  const listen = jest.mocked(performanceAudio.listenScoreDelay);
  const first = listen.mock.lastCall![0];
  first({ session, delayMs: 100 });
  await jest.advanceTimersByTimeAsync(550);
  expect(transport.getPlaybackPosition()).toBeCloseTo(21.6);
  if (change === "mute") transport.toggleTrackMix(1, "muted");
  else if (change === "speed") transport.setSpeed(0.5);
  else transport.setLoop(true);
  const replacement = schedule.mock.lastCall![0];
  expect(replacement).not.toBe(session);
  expect(transport.getPlaybackPosition()).toBeCloseTo(21.6);
  expect(transport.getPosition()).toBeCloseTo(21.6);
  const edge = transport.getPlaybackMotion(24)!;
  expect(edge.until - performance.now()).toBeCloseTo(50);
  expect(edge.tickAt(edge.until)).toBeCloseTo(24);
  await jest.advanceTimersByTimeAsync(25);
  first({ session, delayMs: 250 });
  listen.mock.lastCall![0]({ session: replacement, delayMs: 100 });
  expect(transport.getPlaybackPosition()).toBeCloseTo(22.8);
  if (change === "speed") transport.setSpeed(1.5);
  await jest.advanceTimersByTimeAsync(75);
  expect(transport.getPlaybackPosition()).toBeCloseTo(26.4);
  await jest.advanceTimersByTimeAsync(25);
  expect(transport.getPlaybackPosition()).toBeCloseTo(change === "speed" ? 27 : 27.6);
  await jest.advanceTimersByTimeAsync(50);
  expect(transport.getPlaybackPosition()).toBeCloseTo(change === "speed" ? 30.6 : 30);
});

test("cursor motion follows the sound clock across a tempo change and stops at the row edge", async () => {
  transport.replaceTab({
    ...emptyTablature(120),
    notes: [{ string: 0, fret: 0, tick: 0, duration: 48 }]
  });
  expect(transport.getPlaybackMotion(24)).toBeUndefined();
  await transport.play();
  const first = transport.getPlaybackMotion(24)!;
  expect(first.until - performance.now()).toBeCloseTo(500);
  expect(first.tickAt(performance.now() + 250)).toBeCloseTo(12);
  expect(first.tickAt(first.until + 10)).toBe(24);
  await jest.advanceTimersByTimeAsync(250);
  expect(transport.getPlaybackMotion(24)?.clock).toBe(first.clock);
  transport.setSpeed(0.5);
  const slower = transport.getPlaybackMotion(24)!;
  expect(slower.clock).not.toBe(first.clock);
  expect(slower.tickAt(performance.now())).toBeCloseTo(12);
  expect(slower.until - performance.now()).toBeCloseTo(500);
  await jest.advanceTimersByTimeAsync(125);
  expect(slower.tickAt(performance.now())).toBeCloseTo(transport.getPlaybackPosition());
  transport.pause();
  expect(transport.getPlaybackMotion(24)).toBeUndefined();
});

test("the published playhead reaches a fractional attack before the next whole tick", async () => {
  transport.replaceTab({
    ...emptyTablature(200),
    version: 3,
    notes: [
      { string: 0, fret: 0, tick: 0, duration: 0.75 },
      { string: 1, fret: 2, tick: 0.75, duration: 0.75 }
    ]
  });
  await transport.play();
  await jest.advanceTimersByTimeAsync(10);
  expect(onNotes.mock.calls.at(-1)?.[0][0].tick).toBe(0.75);
  expect(transport.getPosition()).toBeGreaterThanOrEqual(0.75);
  expect(transport.getPosition()).toBeLessThan(1);
  const playing = transport.getPosition();
  transport.pause();
  expect(transport.getPosition()).toBe(playing);
});

test("changing practice speed refreshes time-dependent expression samples", async () => {
  transport.setTab(
    normalizeTablature({
      ...emptyTablature(),
      version: 3,
      notes: [
        { string: 0, fret: 0, tick: 0, duration: 48, fade: "out" },
        { string: 1, fret: 3, tick: 48, duration: 24, techniques: ["bend"] }
      ]
    })!
  );
  await transport.play();
  transport.setSpeed(0.5);
  await jest.advanceTimersByTimeAsync(50);
  const expressions = jest.mocked(warmGuitar).mock.calls.map((call) => call[4]);
  expect(expressions.some((expression) => expression?.seconds === 3)).toBe(
    true
  );
  expect(expressions.some((expression) => expression?.seconds === 1.5)).toBe(
    true
  );
});

test.each([40, 63, 80])("recording at %i BPM wakes only for new cursor ticks", tempo => {
  transport.replaceTab(emptyTablature(tempo));
  transport.startRecording();
  const wake = jest.spyOn(transport as any, "recordProgress");
  transport.capture([{ string: 0, fret: 3 }]);
  const ticks: number[] = [];
  const unsubscribe = transport.subscribe(() => ticks.push(transport.getPosition()));
  jest.advanceTimersByTime(3000);
  unsubscribe();
  const count = Math.floor(3 * tempo * TAB_TICKS_PER_BEAT / 60);
  expect(wake).toHaveBeenCalledTimes(count);
  expect(ticks).toEqual(Array.from({ length: count }, (_, i) => i + 1));
  transport.stopRecording();
  expect(jest.getTimerCount()).toBe(0);
});

test.each([40, 63, 100, 197, 200])("recording at %i BPM keeps fractional pulse deadlines", tempo => {
  transport.replaceTab(emptyTablature(tempo, 6, 8));
  usePreferences.setState({ metronome: { ...defaultMetronome, division: 3 } });
  transport.setPractice({ ...defaultTabPractice(), metronome: true });
  const attacks: number[] = [];
  const beat = jest.mocked(performanceAudio.metronomeBeat);
  beat.mockImplementation(() => { attacks.push(timerClock().now()); });
  try {
    transport.startRecording();
    const interval = 60000 / (tempo * 2 * 3);
    jest.advanceTimersByTime(Math.ceil(interval * 18));
    expect(attacks).toHaveLength(19);
    attacks.forEach((at, i) => {
      expect(Math.abs(at - i * interval)).toBeLessThanOrEqual(1);
    });
    transport.stopRecording();
    expect(jest.getTimerCount()).toBe(0);
  } finally {
    beat.mockReset();
  }
});

test("stopping from a recording cursor listener leaves no late timer", () => {
  transport.startRecording();
  transport.capture([{ string: 0, fret: 3 }]);
  const unsubscribe = transport.subscribe(() => {
    if (transport.getPosition() > 0) transport.stopRecording();
  });
  jest.advanceTimersByTime(52);
  unsubscribe();
  expect(transport.getSnapshot().status).toBe("idle");
  expect(jest.getTimerCount()).toBe(0);
});

test("recording starts on the first touch and keeps string, fret and musical time", () => {
  transport.startRecording();
  jest.advanceTimersByTime(2000);
  transport.capture([
    { string: 0, fret: 3 },
    { string: 5, fret: 7 }
  ]);
  jest.advanceTimersByTime(750);
  transport.capture([{ string: 2, fret: 4 }]);
  transport.stopRecording();
  expect(transport.getSnapshot()).toMatchObject({ status: "idle", tick: 0 });
  expect(transport.getSnapshot().tab.notes).toEqual([
    { string: 0, fret: 3, tick: 0, duration: 24 },
    { string: 5, fret: 7, tick: 0, duration: 24 },
    { string: 2, fret: 4, tick: 24, duration: 24 }
  ]);
  expect(jest.getTimerCount()).toBe(0);
  expect(performanceAudio.guitarString).not.toHaveBeenCalled();
});

test("same-tick string changes replace the note and invalid input starts no timer", () => {
  transport.startRecording();
  transport.capture([
    { string: 6, fret: 0 },
    { string: 0, fret: NaN }
  ]);
  expect(jest.getTimerCount()).toBe(0);
  transport.capture([
    { string: 0, fret: 2 },
    { string: 5, fret: 0 }
  ]);
  transport.capture([{ string: 0, fret: 4 }]);
  expect(transport.getSnapshot().tab.notes).toEqual([
    { string: 0, fret: 4, tick: 0, duration: 24 },
    { string: 5, fret: 0, tick: 0, duration: 24 }
  ]);
});

test("recording limits keep the completed take and stop timers", () => {
  transport.startRecording();
  for (let group = 0; group < Math.ceil(TAB_MAX_NOTES / 6); group++) {
    transport.capture(
      Array.from({ length: 6 }, (_, string) => ({ string, fret: 2 }))
    );
    jest.advanceTimersByTime(40);
  }
  expect(transport.getSnapshot()).toMatchObject({
    status: "idle",
    error: "TabRecordingLimit"
  });
  expect(transport.getSnapshot().tab.notes.length).toBe(
    Math.floor(TAB_MAX_NOTES / 6) * 6
  );
  expect(jest.getTimerCount()).toBe(0);
});

test("duration limit is enforced even when no further strings are touched", () => {
  let clock = 0;
  jest
    .spyOn(
      (globalThis as typeof globalThis & { performance: { now: () => number } })
        .performance,
      "now"
    )
    .mockImplementation(() => clock);
  transport.startRecording();
  transport.capture([{ string: 3, fret: 0 }]);
  clock = TAB_MAX_BARS * 4 * 750;
  jest.advanceTimersByTime(50);
  expect(transport.getSnapshot()).toMatchObject({
    status: "idle",
    error: "TabRecordingLimit"
  });
  expect(transport.getSnapshot().tab.notes).toHaveLength(1);
  expect(jest.getTimerCount()).toBe(0);
});

test("playback uses the recorded string sample and emits simultaneous notes together", async () => {
  transport.setTab(
    score([
      { string: 0, fret: 3, tick: 0 },
      { string: 5, fret: 7, tick: 0 },
      { string: 2, fret: 4, tick: 24 }
    ])
  );
  await transport.play();
  expect(warmGuitar).toHaveBeenCalledWith(
    [43],
    440,
    expect.any(AbortSignal),
    0,
    undefined,
    true,
    true,
    100
  );
  expect(performanceAudio.guitarString).toHaveBeenCalledWith(
    "440:43:string0",
    0
  );
  expect(performanceAudio.guitarString).toHaveBeenCalledWith(
    "440:71:string5",
    5
  );
  expect(onNotes.mock.calls[0][0]).toHaveLength(2);
  await jest.advanceTimersByTimeAsync(750);
  expect(performanceAudio.guitarString).toHaveBeenLastCalledWith(
    "440:54:string2",
    2
  );
});

test("pause and resume preserve the cursor without repeating expired notes", async () => {
  transport.setTab(
    score([
      { string: 0, fret: 0, tick: 0, duration: 6 },
      { string: 1, fret: 2, tick: 12, duration: 6 },
      { string: 2, fret: 2, tick: 24 }
    ])
  );
  await transport.play();
  await jest.advanceTimersByTimeAsync(625);
  expect(performanceAudio.guitarString).toHaveBeenCalledTimes(2);
  transport.pause();
  await jest.advanceTimersByTimeAsync(2000);
  expect(jest.getTimerCount()).toBe(0);
  await transport.play();
  expect(performanceAudio.guitarString).toHaveBeenCalledTimes(2);
  await jest.advanceTimersByTimeAsync(125);
  expect(performanceAudio.guitarString).toHaveBeenCalledTimes(3);
});

test("slower playback and a selected repeating bar exclude surrounding notes", async () => {
  transport.setTab(
    score([
      { string: 0, fret: 0, tick: 0 },
      { string: 1, fret: 2, tick: 96 },
      { string: 2, fret: 3, tick: 120 },
      { string: 3, fret: 4, tick: 192 }
    ])
  );
  transport.setRange({ start: 96, end: 192 });
  transport.setSpeed(0.5);
  transport.setLoop(true);
  await transport.play();
  expect(jest.mocked(performanceAudio.guitarString).mock.calls).toEqual([
    ["440:47:string1", 1]
  ]);
  await jest.advanceTimersByTimeAsync(1490);
  expect(performanceAudio.guitarString).toHaveBeenCalledTimes(1);
  await jest.advanceTimersByTimeAsync(4510);
  expect(jest.mocked(performanceAudio.guitarString).mock.calls).toEqual([
    ["440:47:string1", 1],
    ["440:53:string2", 2],
    ["440:47:string1", 1]
  ]);
});

test("preparation is cancelled on blur and cannot start audio after resolving", async () => {
  let finish!: () => void;
  jest.mocked(warmGuitar).mockImplementation(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      })
  );
  transport.setTab(score([{ string: 5, fret: 2, tick: 0 }]));
  const pending = transport.play();
  expect(transport.getSnapshot().status).toBe("preparing");
  const signal = jest.mocked(warmGuitar).mock.calls[0][2];
  transport.setActive(false);
  expect(signal.aborted).toBe(true);
  finish();
  await pending;
  expect(transport.getSnapshot().status).toBe("idle");
  expect(performanceAudio.guitarString).not.toHaveBeenCalled();
  expect(jest.getTimerCount()).toBe(0);
});

test("changing a score cancels old preparation and retains the replacement", async () => {
  let finish!: () => void;
  jest.mocked(warmGuitar).mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      })
  );
  transport.setTab(score([{ string: 5, fret: 2, tick: 0 }]));
  const old = transport.play();
  const replacement = score([{ string: 0, fret: 3, tick: 0 }]);
  transport.setTab(replacement);
  await transport.play();
  finish();
  await old;
  expect(transport.getSnapshot().tab).toEqual(replacement);
  expect(jest.mocked(performanceAudio.guitarString).mock.calls).toEqual([
    ["440:43:string0", 0]
  ]);
});

test("a stalled frame skips obsolete notes instead of playing a catch-up burst", async () => {
  let clock = 0;
  jest
    .spyOn(
      (globalThis as typeof globalThis & { performance: { now: () => number } })
        .performance,
      "now"
    )
    .mockImplementation(() => clock);
  transport.setTab(
    score(
      Array.from({ length: 10 }, (_, index) => ({
        string: 0,
        fret: index,
        tick: index * 6
      }))
    )
  );
  await transport.play();
  clock = 1500;
  await jest.advanceTimersByTimeAsync(25);
  expect(jest.mocked(performanceAudio.guitarString).mock.calls).toEqual([
    ["440:40:string0", 0],
    ["440:48:string0", 0]
  ]);
});

test("a repeating bass remains resident while more than 32 other samples pass through the native cache", async () => {
  const cache = new Set<string>();
  jest.mocked(warmGuitar).mockImplementation(async ([pitch], _, _signal, string) => {
    const key = `440:${pitch}:string${string}`;
    cache.delete(key);
    cache.add(key);
    if (cache.size > 32) cache.delete(cache.values().next().value!);
  });
  const missed: string[] = [];
  const play = jest.spyOn(performanceAudio, "guitarString").mockImplementation(key => {
    if (!cache.has(key)) missed.push(key);
  });
  const notes = Array.from({ length: 48 }, (_, i) => [
    { tick: i * 6, string: 0, fret: 0, duration: 6 },
    { tick: i * 6, string: 1 + Math.floor(i / 16), fret: i % 16, duration: 6 }
  ]).flat();
  expect(transport.replaceTab({ ...emptyTablature(120), version: 3, notes })).toBe(true);
  await transport.play();
  await jest.advanceTimersByTimeAsync(6100);
  expect(play).toHaveBeenCalledTimes(notes.length);
  play.mockReset();
  expect(missed).toEqual([]);
});

test("warmup starts the first attack while later samples prepare in the background", async () => {
  let finishLaterSample!: () => void;
  jest.mocked(warmGuitar).mockImplementationOnce(async () => undefined);
  jest.mocked(warmGuitar).mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        finishLaterSample = resolve;
      })
  );
  transport.setTab(
    score(
      Array.from({ length: 50 }, (_, index) => ({
        string: index % 6,
        fret: Math.floor(index / 6),
        tick: index * 24
      }))
    )
  );
  await transport.play();
  await Promise.resolve();
  expect(jest.mocked(warmGuitar).mock.calls.length).toBeLessThanOrEqual(13);
  expect(jest.mocked(warmGuitar).mock.calls.length).toBeGreaterThan(1);
  expect(jest.mocked(warmGuitar).mock.calls.map((call) => call[5])).toEqual([
    true,
    false
  ]);
  expect(transport.getSnapshot().status).toBe("playing");
  expect(performanceAudio.guitarString).toHaveBeenCalledTimes(1);
  finishLaterSample();
});

test("a slow sample holds the score cursor and resumes without toggling playback controls", async () => {
  const pending: (() => void)[] = [];
  jest
    .mocked(warmGuitar)
    .mockImplementation(([midi]) =>
      midi === 42
        ? new Promise<void>((resolve) => pending.push(resolve))
        : Promise.resolve()
    );
  transport.replaceTab(
    score([
      { string: 0, fret: 0, tick: 0, duration: 6 },
      { string: 0, fret: 2, tick: 24, duration: 6 }
    ])
  );
  await transport.play();
  const controls = transport.getControlsSnapshot();
  await jest.advanceTimersByTimeAsync(1000);
  expect(transport.getPlaybackPosition()).toBe(24);
  expect(transport.getPlaybackMotion(96)).toBeUndefined();
  expect(transport.getControlsSnapshot()).toBe(controls);
  expect(pending).toHaveLength(2);
  pending.forEach((resolve) => resolve());
  await jest.advanceTimersByTimeAsync(1);
  expect(transport.getControlsSnapshot()).toBe(controls);
  expect(performanceAudio.guitarString).toHaveBeenLastCalledWith(
    "440:42:string0",
    0
  );
});

test("an end-of-bar callback stops without emitting a note whose duration already ended", async () => {
  let time = 0;
  jest.spyOn(timerClock(), "now").mockImplementation(() => time);
  transport.setTab({
    ...score([
      { string: 0, fret: 0, tick: 0 },
      { string: 5, fret: 7, tick: 95, duration: 1 }
    ]),
    tempo: 200
  });
  transport.setSpeed(2);
  await transport.play();
  time = 600;
  await jest.advanceTimersByTimeAsync(25);
  expect(jest.mocked(performanceAudio.guitarString).mock.calls).toEqual([
    ["440:40:string0", 0]
  ]);
  expect(transport.getSnapshot().status).toBe("idle");
  expect(jest.getTimerCount()).toBe(0);
});

test("long looping scores rewarm evicted samples without exceeding native capacity", async () => {
  const cached = new Set<string>();
  jest
    .mocked(warmGuitar)
    .mockImplementation(async (notes, _reference, _signal, string) => {
      const key = `440:${notes[0]}:string${string}`;
      cached.delete(key);
      cached.add(key);
      if (cached.size > 32) cached.delete(cached.values().next().value!);
    });
  jest.mocked(performanceAudio.guitarString).mockImplementation((key) => {
    if (!cached.has(key)) throw new Error("sample evicted");
  });
  transport.setTab(
    score(
      Array.from({ length: 50 }, (_, index) => ({
        string: index % 6,
        fret: Math.floor(index / 6),
        tick: index * 12
      }))
    )
  );
  transport.setLoop(true);
  await transport.play();
  await jest.advanceTimersByTimeAsync(
    tablatureLength(transport.getSnapshot().tab) * 31.25 * 2
  );
  expect(transport.getSnapshot()).toMatchObject({
    status: "playing",
    error: null
  });
  expect(performanceAudio.guitarString).toHaveBeenCalledTimes(101);
  expect(cached.size).toBeLessThanOrEqual(32);
  jest.mocked(performanceAudio.guitarString).mockReset();
});

test.each(["current", "replaced", "replaced past attack"])(
  "a failed background sample only stops its own queue (%s)",
  async (queue) => {
    performanceAudio.scoreSchedulingSupported = true;
    performanceAudio.extendedScoreQueue = true;
    transport.replaceTab({
      ...emptyTablature(120),
      notes: [
        { string: 0, fret: 0, tick: 0, duration: 24 },
        { string: 0, fret: 2, tick: 216, duration: 24 }
      ]
    });
    let rejectSample!: (error: Error) => void;
    const pending = new Promise<void>((_, reject) => {
      rejectSample = reject;
    });
    const warm = jest.mocked(warmGuitar);
    warm.mockImplementation((...args) =>
      args[0][0] === 42 && args[7] === 100 ? pending : Promise.resolve()
    );
    await transport.play();
    await jest.advanceTimersByTimeAsync(100);
    expect(warm.mock.calls.some(([notes]) => notes[0] === 42)).toBe(true);
    if (queue !== "current")
      transport.setPractice({ ...defaultTabPractice(), trackVolumes: [50] });
    if (queue === "replaced past attack") {
      await jest.advanceTimersByTimeAsync(4500);
      expect(transport.getPlaybackPosition()).toBeCloseTo(220.8);
      const schedule = jest.mocked(performanceAudio.scheduleScoreNotes);
      expect(schedule.mock.calls.flatMap((call) => call[2].map((note) => note.key)))
        .toEqual(["440:40:string0", "440:42:string0:v50"]);
    }
    rejectSample(new Error("Guitar preparation failed"));
    await jest.advanceTimersByTimeAsync(100);
    if (queue === "current") {
      expect(transport.getSnapshot()).toMatchObject({
        status: "idle",
        error: "TabPlaybackFailed"
      });
      return;
    }
    expect(transport.getSnapshot()).toMatchObject({
      status: "playing",
      error: null
    });
    expect(warm.mock.calls.some((call) => call[0][0] === 42 && call[7] === 50))
      .toBe(true);
  }
);

test("preparation failures remain recoverable and leave no running timer", async () => {
  transport.setTab(score([{ string: 5, fret: 2, tick: 0 }]));
  jest.mocked(warmGuitar).mockRejectedValueOnce(new Error("audio"));
  await transport.play();
  expect(transport.getSnapshot()).toMatchObject({
    status: "idle",
    error: "TabPlaybackFailed"
  });
  expect(jest.getTimerCount()).toBe(0);
  await transport.play();
  expect(transport.getSnapshot().status).toBe("playing");
});

test("hook stops transport when unfocused or unmounted and keeps the recorded draft", async () => {
  let hook!: ReturnType<typeof useTablature>;
  function Host({ active }: { active: boolean }) {
    hook = useTablature(active, onNotes);
    return null;
  }
  let screen!: Renderer.ReactTestRenderer;
  await act(async () => {
    screen = Renderer.create(<Host active />);
  });
  await act(async () => {
    hook.startRecording();
    hook.capture([{ string: 0, fret: 3 }]);
  });
  await act(async () => {
    screen.update(<Host active={false} />);
  });
  expect(hook.status).toBe("idle");
  expect(hook.tab.notes).toHaveLength(1);
  await act(async () => {
    await jest.advanceTimersByTimeAsync(100);
  });
  const afterBlur = jest.mocked(performanceAudio.guitarString).mock.calls
    .length;
  await act(async () => {
    await jest.advanceTimersByTimeAsync(1000);
  });
  expect(performanceAudio.guitarString).toHaveBeenCalledTimes(afterBlur);
  await act(async () => {
    screen.update(<Host active />);
    await hook.play();
  });
  await act(async () => {
    await hook.play();
  });
  expect(hook.status).toBe("playing");
  await act(async () => {
    screen.unmount();
    await jest.advanceTimersByTimeAsync(100);
  });
  expect(jest.getTimerCount()).toBe(0);
  expect(performanceAudio.stopGuitarString).toHaveBeenCalled();
});

test("edited notes release independently at their musical duration and speed", async () => {
  transport.replaceTab(
    score([
      { string: 0, fret: 0, tick: 0, duration: 12 },
      { string: 5, fret: 7, tick: 0, duration: 24 }
    ])
  );
  transport.setSpeed(0.5);
  await transport.play();
  jest.mocked(performanceAudio.stopGuitarString).mockClear();
  await jest.advanceTimersByTimeAsync(749);
  expect(performanceAudio.stopGuitarString).not.toHaveBeenCalled();
  await jest.advanceTimersByTimeAsync(1);
  expect(jest.mocked(performanceAudio.stopGuitarString).mock.calls).toEqual([
    [0]
  ]);
  await jest.advanceTimersByTimeAsync(749);
  expect(performanceAudio.stopGuitarString).toHaveBeenCalledTimes(1);
  await jest.advanceTimersByTimeAsync(1);
  expect(jest.mocked(performanceAudio.stopGuitarString).mock.calls).toEqual([
    [0],
    [5]
  ]);
});

test("an old note release cannot cut off a newer attack on the same string", async () => {
  transport.replaceTab(
    score([
      { string: 0, fret: 0, tick: 0, duration: 24 },
      { string: 0, fret: 3, tick: 12, duration: 48 }
    ])
  );
  await transport.play();
  await jest.advanceTimersByTimeAsync(375);
  expect(performanceAudio.guitarString).toHaveBeenCalledTimes(2);
  jest.mocked(performanceAudio.stopGuitarString).mockClear();
  await jest.advanceTimersByTimeAsync(375);
  expect(performanceAudio.stopGuitarString).not.toHaveBeenCalled();
  await jest.advanceTimersByTimeAsync(1125);
  expect(jest.mocked(performanceAudio.stopGuitarString).mock.calls).toEqual([
    [0]
  ]);
});

test("pause, document replacement and blur cancel outstanding note releases", async () => {
  transport.replaceTab(score([{ string: 0, fret: 0, tick: 0, duration: 96 }]));
  await transport.play();
  transport.pause();
  jest.mocked(performanceAudio.stopGuitarString).mockClear();
  await jest.advanceTimersByTimeAsync(4000);
  expect(performanceAudio.stopGuitarString).not.toHaveBeenCalled();
  expect(jest.getTimerCount()).toBe(0);
  transport.rewind();
  await transport.play();
  transport.replaceTab(score([{ string: 5, fret: 7, tick: 0, duration: 12 }]));
  jest.mocked(performanceAudio.stopGuitarString).mockClear();
  await jest.advanceTimersByTimeAsync(4000);
  expect(performanceAudio.stopGuitarString).not.toHaveBeenCalled();
  await transport.play();
  transport.setActive(false);
  jest.mocked(performanceAudio.stopGuitarString).mockClear();
  await jest.advanceTimersByTimeAsync(4000);
  expect(performanceAudio.stopGuitarString).not.toHaveBeenCalled();
  expect(jest.getTimerCount()).toBe(0);
});

test("an explicit rest and empty ending bars remain silent while time advances", async () => {
  transport.replaceTab({
    ...emptyTablature(80, 6, 8),
    barCount: 2,
    rests: [{ tick: 0, duration: 72 }]
  });
  await transport.play();
  expect(warmGuitar).not.toHaveBeenCalled();
  await jest.advanceTimersByTimeAsync(3000);
  expect(transport.getSnapshot()).toMatchObject({
    status: "playing",
    tick: 96
  });
  expect(performanceAudio.guitarString).not.toHaveBeenCalled();
  await jest.advanceTimersByTimeAsync(1500);
  expect(transport.getSnapshot()).toMatchObject({ status: "idle", tick: 144 });
  expect(jest.getTimerCount()).toBe(0);
});

test("replacing a paused score releases its merged notes and sample indexes", async () => {
  performanceAudio.multiTrackScoreSupported = true;
  const part = score(Array.from({ length: 256 }, (_, i) => ({
    tick: i * 6, duration: 6, string: i % 6, fret: 3
  })));
  transport.replaceTab({ ...part, tracks: [part] });
  await transport.play();
  await jest.advanceTimersByTimeAsync(100);
  transport.pause();
  const merged = Reflect.get(transport, "playbackDocument");
  expect(merged.notes).toHaveLength(512);
  expect(Reflect.get(transport, "notesByKey").size).toBeGreaterThan(0);
  transport.replaceTab(emptyTablature());
  expect(transport.getSnapshot().canUndo).toBe(false);
  for (const name of [
    "playbackSource", "playbackDocument", "boundedTab", "fermataTab", "indexedTab", "keyScore"
  ]) expect(Reflect.get(transport, name)).toBeUndefined();
  expect(Reflect.get(transport, "notesByKey").size).toBe(0);
  expect(Reflect.get(transport, "lastPluck").size).toBe(0);
  expect(jest.getTimerCount()).toBe(0);
});

test("playback at the end of a long score releases the last note and clears timers", async () => {
  const end = 128 * 96;
  transport.replaceTab({
    ...emptyTablature(),
    barCount: 128,
    notes: Array.from({ length: 4096 }, (_, index) => ({
      string: 0,
      fret: index % 12,
      tick: index * 3,
      duration: 3
    }))
  });
  transport.seek(end - 3);
  await transport.play();
  expect(performanceAudio.guitarString).toHaveBeenCalledTimes(1);
  await jest.advanceTimersByTimeAsync(250);
  expect(transport.getSnapshot()).toMatchObject({ status: "idle", tick: end });
  expect(performanceAudio.guitarString).toHaveBeenCalledTimes(1);
  expect(jest.getTimerCount()).toBe(0);
});

test("selected loops stop a crossing note at the range end and restart cleanly", async () => {
  transport.replaceTab(score([{ string: 0, fret: 0, tick: 0, duration: 144 }]));
  transport.setRange({ start: 0, end: 96 });
  transport.setLoop(true);
  await transport.play();
  await jest.advanceTimersByTimeAsync(3000);
  expect(performanceAudio.guitarString).toHaveBeenCalledTimes(2);
  jest.mocked(performanceAudio.stopGuitarString).mockClear();
  await jest.advanceTimersByTimeAsync(1500);
  expect(performanceAudio.stopGuitarString).not.toHaveBeenCalled();
});

test("undo and redo preserve exact notes, rests, durations and bar edits", () => {
  const initial = score([{ string: 0, fret: 0, tick: 0, duration: 12 }]);
  transport.replaceTab(initial);
  const edited = {
    ...initial,
    barCount: 3,
    rests: [{ tick: 24, duration: 12 }]
  };
  expect(transport.setTab(edited)).toBe(true);
  expect(transport.getSnapshot()).toMatchObject({
    canUndo: true,
    canRedo: false
  });
  transport.undo();
  expect(transport.getSnapshot().tab).toEqual(initial);
  expect(transport.getSnapshot()).toMatchObject({
    canUndo: false,
    canRedo: true
  });
  transport.redo();
  expect(transport.getSnapshot().tab).toEqual(edited);
  transport.undo();
  transport.setTab({ ...initial, tempo: 90 });
  expect(transport.getSnapshot().canRedo).toBe(false);
  transport.redo();
  expect(transport.getSnapshot().tab.tempo).toBe(90);
});

test("unchanged and rejected documents create no extra undo entries", () => {
  const initial = score([{ string: 0, fret: 0, tick: 0, duration: 12 }]);
  transport.replaceTab(initial);
  expect(transport.setTab(initial)).toBe(true);
  expect(
    transport.setTab({ ...initial, rests: [{ tick: 0, duration: 24 }] })
  ).toBe(false);
  expect(transport.getSnapshot().tab).toEqual(initial);
  expect(transport.getSnapshot().canUndo).toBe(false);
  transport.setTab({ ...initial, tempo: 90 });
  transport.replaceTab(initial);
  expect(transport.getSnapshot()).toMatchObject({
    canUndo: false,
    canRedo: false,
    error: null
  });
});

test("editing one part retains unchanged normalized tracks for undo and other edits", () => {
  const initial = score([{ string: 0, fret: 0, tick: 0, duration: 12 }]);
  transport.replaceTab({ ...initial, tracks: [initial, initial] });
  const before = transport.getSnapshot().tab;
  const [changed, untouched] = before.tracks!;
  const untouchedNote = untouched.notes[0];
  const readUnchangedNote = jest.fn(() => untouchedNote);
  Object.defineProperty(untouched.notes, 0, { get: readUnchangedNote });
  expect(
    transport.setTab({
      ...before,
      tracks: [
        { ...changed, notes: [{ ...changed.notes[0], fret: 3 }] },
        untouched
      ]
    })
  ).toBe(true);
  const after = transport.getSnapshot().tab;
  expect(after.tracks![0].notes[0].fret).toBe(3);
  expect(after.tracks![1]).toBe(untouched);
  expect(readUnchangedNote).not.toHaveBeenCalled();
  expect(transport.setTab({ ...after, tempo: 130 })).toBe(true);
  expect(transport.getSnapshot().tab.tracks![1].tempo).toBe(130);
  transport.undo();
  expect(transport.getSnapshot().tab).toBe(after);
});

test("a complete replacement recording is one undo operation and preserves its meter", () => {
  const original = {
    ...emptyTablature(80, 6, 8),
    notes: [{ string: 5, fret: 12, tick: 0, duration: 48 }],
    rests: [{ tick: 48, duration: 12 }]
  };
  transport.replaceTab(original);
  transport.startRecording();
  transport.capture([{ string: 0, fret: 0 }]);
  jest.advanceTimersByTime(250);
  transport.capture([{ string: 0, fret: 3 }]);
  jest.advanceTimersByTime(2250);
  transport.stopRecording();
  const recorded = transport.getSnapshot().tab;
  expect(recorded).toMatchObject({
    beatUnit: 8,
    beatsPerBar: 6,
    tempo: 80,
    barCount: 2,
    rests: []
  });
  expect(recorded.notes).toEqual([
    { string: 0, fret: 0, tick: 0, duration: 8 },
    { string: 0, fret: 3, tick: 8, duration: 24 }
  ]);
  transport.undo();
  expect(transport.getSnapshot().tab).toEqual(original);
  expect(transport.getSnapshot().canUndo).toBe(false);
  transport.redo();
  expect(transport.getSnapshot().tab).toEqual(recorded);
});

test("recording a replacement take preserves 2/2 and its bar duration", () => {
  const original = {
    ...emptyTablature(80, 2, 2),
    beatUnit: 2 as const,
    notes: [{ string: 5, fret: 12, tick: 0, duration: 48 }]
  };
  transport.replaceTab(original);
  transport.startRecording();
  transport.capture([{ string: 0, fret: 0 }]);
  jest.advanceTimersByTime(2500);
  transport.stopRecording();
  expect(transport.getSnapshot().tab).toMatchObject({
    beatUnit: 2,
    beatsPerBar: 2,
    tempo: 80,
    barCount: 1
  });
  transport.undo();
  expect(transport.getSnapshot().tab).toEqual(original);
});

test("undo cancels audio and the bounded history retains the latest fifty edits", async () => {
  const initial = score([{ string: 0, fret: 0, tick: 0, duration: 24 }]);
  transport.replaceTab(initial);
  for (let edit = 1; edit <= 60; edit++)
    transport.setTab({ ...initial, tempo: 80 + edit });
  await transport.play();
  transport.undo();
  expect(transport.getSnapshot()).toMatchObject({
    status: "idle",
    canRedo: true
  });
  expect(jest.getTimerCount()).toBe(0);
  for (let edit = 0; edit < 60; edit++) transport.undo();
  expect(transport.getSnapshot().tab.tempo).toBe(90);
  expect(transport.getSnapshot().canUndo).toBe(false);
});

test("live speed changes preserve sustained voices and rebase their remaining release", async () => {
  transport.replaceTab(
    score([
      { string: 0, fret: 0, tick: 0, duration: 96 },
      { string: 5, fret: 7, tick: 48, duration: 24 }
    ])
  );
  await transport.play();
  await jest.advanceTimersByTimeAsync(375);
  jest.mocked(performanceAudio.stopGuitarString).mockClear();
  transport.setSpeed(0.5);
  expect(transport.getSnapshot()).toMatchObject({
    status: "playing",
    tick: 12,
    speed: 0.5
  });
  expect(performanceAudio.stopGuitarString).not.toHaveBeenCalled();
  expect(performanceAudio.guitarString).toHaveBeenCalledTimes(1);
  await jest.advanceTimersByTimeAsync(2250);
  expect(performanceAudio.guitarString).toHaveBeenCalledTimes(2);
  expect(transport.getSnapshot().tick).toBe(48);
  transport.setSpeed(1);
  expect(performanceAudio.stopGuitarString).not.toHaveBeenCalled();
  expect(performanceAudio.guitarString).toHaveBeenCalledTimes(2);
  await jest.advanceTimersByTimeAsync(749);
  expect(performanceAudio.stopGuitarString).not.toHaveBeenCalled();
  await jest.advanceTimersByTimeAsync(1);
  expect(jest.mocked(performanceAudio.stopGuitarString).mock.calls).toEqual([
    [5]
  ]);
  await jest.advanceTimersByTimeAsync(749);
  expect(performanceAudio.stopGuitarString).toHaveBeenCalledTimes(1);
  await jest.advanceTimersByTimeAsync(1);
  expect(transport.getSnapshot().status).toBe("idle");
  expect(performanceAudio.guitarString).toHaveBeenCalledTimes(2);
});

test("changing accompaniment BPM keeps a sustained note sounding", async () => {
  transport.replaceTab(score([{ string: 0, fret: 0, tick: 0, duration: 96 }]));
  await transport.play();
  await jest.advanceTimersByTimeAsync(375);
  jest.mocked(performanceAudio.stopGuitarString).mockClear();
  transport.setPlaybackTempo(160);
  expect(transport.getSnapshot()).toMatchObject({
    status: "playing",
    practiceBpm: 160,
    tick: 12
  });
  expect(performanceAudio.stopGuitarString).not.toHaveBeenCalled();
  expect(performanceAudio.guitarString).toHaveBeenCalledTimes(1);
  await jest.advanceTimersByTimeAsync(1312);
  expect(performanceAudio.stopGuitarString).not.toHaveBeenCalled();
  await jest.advanceTimersByTimeAsync(2);
  expect(performanceAudio.stopGuitarString).toHaveBeenCalledWith(0);
  expect(performanceAudio.guitarString).toHaveBeenCalledTimes(1);
});

test("resuming a ringing voice queues its successor and the other strings before a JS stall", async () => {
  performanceAudio.scoreSchedulingSupported = true;
  performanceAudio.extendedScoreQueue = true;
  let clock = 0;
  jest.spyOn(timerClock(), "now").mockImplementation(() => clock);
  transport.replaceTab({
    ...emptyTablature(120),
    version: 3,
    notes: [
      { tick: 0, string: 0, fret: 1, duration: 6, techniques: ["letRing"] },
      { tick: 36, string: 0, fret: 3, duration: 12 },
      { tick: 42, string: 1, fret: 2, duration: 6 }
    ]
  });
  transport.seek(12);
  await transport.play();
  const queued = jest.mocked(performanceAudio.scheduleScoreNotes);
  const events = () => queued.mock.calls.flatMap(([, , batch]) =>
    batch.map(({ string, atMs, endMs }) => [string, atMs, endMs])
  );
  expect(events()).toEqual([[0, 0, 500], [0, 500, 750], [1, 625, 750]]);
  clock = 1050;
  await jest.advanceTimersByTimeAsync(25);
  expect(events()).toHaveLength(3);
  expect(performanceAudio.guitarString).not.toHaveBeenCalled();
});

test.each([12, 18, 30])("a loop starting at tick %i restores one tied voice and clips it to the range", async start => {
  performanceAudio.scoreSchedulingSupported = true;
  performanceAudio.extendedScoreQueue = true;
  transport.replaceTab({
    ...emptyTablature(120),
    version: 3,
    notes: [
      { tick: 0, string: 1, fret: 2, duration: 24, tie: true },
      { tick: 24, string: 1, fret: 2, duration: 24 }
    ]
  });
  transport.setRange({ start, end: start + 12 });
  transport.setLoop(true);
  await transport.play();
  await jest.advanceTimersByTimeAsync(260);
  const calls = jest.mocked(performanceAudio.scheduleScoreNotes).mock.calls;
  expect(calls).toHaveLength(2);
  expect(calls[0][0]).not.toBe(calls[1][0]);
  for (const [, , events] of calls)
    expect(events).toEqual([expect.objectContaining({ string: 1, atMs: 0, endMs: 250 })]);
  expect(performanceAudio.guitarString).not.toHaveBeenCalled();
});

test("seeking reuses indexed strings and keeps the score's first-attack order", async () => {
  transport.replaceTab(score([
    { string: 5, fret: 2, tick: 0, duration: 48 },
    { string: 1, fret: 3, tick: 6, duration: 42 },
    { string: 0, fret: 4, tick: 192, duration: 12 }
  ]));
  const { notes } = transport.getSnapshot().tab;
  tabNotesByString(notes);
  const distantString = jest.fn(() => 0);
  Object.defineProperty(notes[2], "string", { get: distantString });
  transport.setRange({ start: 12, end: 48 });
  await transport.play();
  expect(jest.mocked(performanceAudio.guitarString).mock.calls.map((call) => call[1]))
    .toEqual([5, 1]);
  expect(distantString).not.toHaveBeenCalled();
});

test("resume rearticulates only the latest still-sustaining note for its remaining time", async () => {
  transport.replaceTab(
    score([
      { string: 0, fret: 0, tick: 0, duration: 96 },
      { string: 0, fret: 3, tick: 12, duration: 6 },
      { string: 5, fret: 7, tick: 0, duration: 48 }
    ])
  );
  await transport.play();
  await jest.advanceTimersByTimeAsync(750);
  transport.pause();
  await jest.advanceTimersByTimeAsync(2000);
  jest.mocked(performanceAudio.guitarString).mockClear();
  await transport.play();
  expect(jest.mocked(performanceAudio.guitarString).mock.calls).toEqual([
    ["440:71:string5", 5]
  ]);
  jest.mocked(performanceAudio.stopGuitarString).mockClear();
  await jest.advanceTimersByTimeAsync(749);
  expect(performanceAudio.stopGuitarString).not.toHaveBeenCalled();
  await jest.advanceTimersByTimeAsync(1);
  expect(jest.mocked(performanceAudio.stopGuitarString).mock.calls).toEqual([
    [5]
  ]);
});

test("resume inside an explicit rest does not resurrect an earlier clipped sustain", async () => {
  transport.replaceTab({
    ...emptyTablature(),
    notes: [
      { string: 0, fret: 0, tick: 0, duration: 96 },
      { string: 0, fret: 3, tick: 12, duration: 12 }
    ],
    rests: [{ tick: 24, duration: 24 }]
  });
  await transport.play();
  await jest.advanceTimersByTimeAsync(1000);
  transport.pause();
  jest.mocked(performanceAudio.guitarString).mockClear();
  await transport.play();
  expect(performanceAudio.guitarString).not.toHaveBeenCalled();
  await jest.advanceTimersByTimeAsync(500);
  expect(performanceAudio.guitarString).not.toHaveBeenCalled();
});

test("a range and its loop restore a note attacked before the range starts", async () => {
  transport.replaceTab(score([{ string: 0, fret: 3, tick: 72, duration: 96 }]));
  transport.setRange({ start: 96, end: 192 });
  transport.setLoop(true);
  await transport.play();
  expect(warmGuitar).toHaveBeenCalledWith(
    [43],
    440,
    expect.any(AbortSignal),
    0,
    undefined,
    true,
    true,
    100
  );
  expect(jest.mocked(performanceAudio.guitarString).mock.calls).toEqual([
    ["440:43:string0", 0]
  ]);
  jest.mocked(performanceAudio.stopGuitarString).mockClear();
  await jest.advanceTimersByTimeAsync(2249);
  expect(performanceAudio.stopGuitarString).not.toHaveBeenCalled();
  await jest.advanceTimersByTimeAsync(1);
  expect(jest.mocked(performanceAudio.stopGuitarString).mock.calls).toEqual([
    [0]
  ]);
  await jest.advanceTimersByTimeAsync(750);
  expect(performanceAudio.guitarString).toHaveBeenCalledTimes(2);
  jest.mocked(performanceAudio.stopGuitarString).mockClear();
  await jest.advanceTimersByTimeAsync(2249);
  expect(performanceAudio.stopGuitarString).not.toHaveBeenCalled();
  await jest.advanceTimersByTimeAsync(1);
  expect(jest.mocked(performanceAudio.stopGuitarString).mock.calls).toEqual([
    [0]
  ]);
});

test("count-in starts only after preparation and starts playback on the following downbeat", async () => {
  let ready!: () => void;
  jest
    .mocked(warmGuitar)
    .mockImplementationOnce(
      () => new Promise<void>((resolve) => (ready = resolve))
    );
  transport.replaceTab(score([{ string: 0, fret: 3, tick: 0 }]));
  transport.setPractice({ ...defaultTabPractice(), countInBars: 1 });
  const preparing = transport.play();
  await jest.advanceTimersByTimeAsync(1000);
  expect(transport.getSnapshot().status).toBe("preparing");
  expect(performanceAudio.metronomeBeat).not.toHaveBeenCalled();
  ready();
  await preparing;
  expect(transport.getSnapshot()).toMatchObject({
    status: "countingIn",
    tick: 0,
    countIn: { bar: 1, beat: 1, bars: 1, target: "play" }
  });
  expect(performanceAudio.metronomeBeat).toHaveBeenCalledWith(2, 0.69);
  await jest.advanceTimersByTimeAsync(2999);
  expect(performanceAudio.guitarString).not.toHaveBeenCalled();
  expect(transport.getSnapshot().countIn?.beat).toBe(4);
  await jest.advanceTimersByTimeAsync(1);
  expect(transport.getSnapshot()).toMatchObject({
    status: "playing",
    tick: 0,
    countIn: null
  });
  expect(performanceAudio.guitarString).toHaveBeenCalledTimes(1);
  expect(performanceAudio.metronomeBeat).toHaveBeenCalledTimes(4);
});

test.each([
  ["click", 1],
  ["wood", 3],
  ["electric", 2]
] as const)("count-in prepares only the selected %s bank when playback begins", async (sound, count) => {
  performanceAudio.hasMetronomeVoice = true;
  usePreferences.setState({ metronome: { ...defaultMetronome, sound } });
  transport.replaceTab(score([{ string: 0, fret: 0, tick: 0, duration: 24 }]));
  transport.setPractice({ ...defaultTabPractice(), metronome: true, countInBars: 1 });
  expect(performanceAudio.prepareGuitar).not.toHaveBeenCalled();
  await transport.play();
  expect(transport.getSnapshot().status).toBe("countingIn");
  expect(performanceAudio.prepareGuitar).toHaveBeenCalledTimes(count);
  expect(performanceAudio.prepareGuitarHaptics).not.toHaveBeenCalled();
  const [key] = jest.mocked(performanceAudio.dynamicGuitarString).mock.calls[0];
  expect(key).toBe(
    sound === "click" ? "metronome:wood:accent:guitar-click"
      : sound === "wood" ? "metronome:wood:accent" : "metronome:wood:recorded-accent"
  );
});

test("count-in sleeps between pulses and follows live subdivision changes", async () => {
  transport.replaceTab(score([{ string: 0, fret: 0, tick: 0, duration: 24 }]));
  transport.setPractice({ ...defaultTabPractice(), countInBars: 2 });
  const wake = jest.spyOn(transport as any, "advanceCountIn");
  await transport.play();
  await jest.advanceTimersByTimeAsync(3000);
  expect(wake).toHaveBeenCalledTimes(5);
  expect(performanceAudio.metronomeBeat).toHaveBeenCalledTimes(5);
  await jest.advanceTimersByTimeAsync(150);
  usePreferences.setState({ metronome: { ...defaultMetronome, division: 3 } });
  await jest.advanceTimersByTimeAsync(99);
  expect(performanceAudio.metronomeBeat).toHaveBeenCalledTimes(5);
  await jest.advanceTimersByTimeAsync(1);
  expect(performanceAudio.metronomeBeat).toHaveBeenCalledTimes(6);
  await jest.advanceTimersByTimeAsync(2750);
  expect(transport.getSnapshot().status).toBe("playing");
  expect(performanceAudio.metronomeBeat).toHaveBeenCalledTimes(16);
});

test("two-bar count-in follows eighth-note beats and the shared settings", async () => {
  transport.replaceTab({
    ...emptyTablature(80, 6, 8),
    notes: [{ string: 0, fret: 0, tick: 0, duration: 72 }]
  });
  transport.setPractice({
    ...defaultTabPractice(),
    metronome: true,
    volume: 0.9,
    countInBars: 2
  });
  await transport.play();
  await jest.advanceTimersByTimeAsync(2250);
  expect(transport.getSnapshot().countIn).toEqual({
    bar: 2,
    beat: 1,
    bars: 2,
    target: "play"
  });
  await jest.advanceTimersByTimeAsync(2250);
  expect(transport.getSnapshot().status).toBe("playing");
  expect(jest.mocked(performanceAudio.metronomeBeat).mock.calls).toEqual(
    [2, 1, 1, 1, 1, 1, 2, 1, 1, 1, 1, 1, 2].map((accent) => [accent, 0.69])
  );
  await jest.advanceTimersByTimeAsync(1125);
  expect(performanceAudio.metronomeBeat).toHaveBeenLastCalledWith(1, 0.69);
  expect(transport.getSnapshot().tick).toBe(36);
});

test.each(["pause", "blur", "replace", "settings"] as const)(
  "%s cancels count-in with no late notes or clicks",
  async (cancel) => {
    transport.replaceTab(score([{ string: 0, fret: 3, tick: 0 }]));
    transport.setPractice({ ...defaultTabPractice(), countInBars: 2 });
    await transport.play();
    await jest.advanceTimersByTimeAsync(750);
    if (cancel === "pause") transport.pause();
    if (cancel === "blur") transport.setActive(false);
    if (cancel === "replace") transport.replaceTab(emptyTablature());
    if (cancel === "settings")
      transport.setPractice({ ...defaultTabPractice(), countInBars: 1 });
    const clicks = jest.mocked(performanceAudio.metronomeBeat).mock.calls
      .length;
    await jest.advanceTimersByTimeAsync(10000);
    expect(transport.getSnapshot()).toMatchObject({
      status: "idle",
      countIn: null
    });
    expect(performanceAudio.guitarString).not.toHaveBeenCalled();
    expect(performanceAudio.metronomeBeat).toHaveBeenCalledTimes(clicks);
    expect(performanceAudio.stopMetronomeBeats).toHaveBeenCalled();
    expect(jest.getTimerCount()).toBe(0);
  }
);

test("drums follow the time signature and exact position of the score being played", async () => {
  performanceAudio.hasMetronomeVoice = true;
  performanceAudio.drumGrooveLoopSupported = true;
  usePreferences.setState({
    metronome: { ...defaultMetronome, meter: "4/4", sound: "drums" }
  });
  transport.replaceTab({
    ...emptyTablature(120, 6, 8),
    rests: [{ tick: 0, duration: 72 }]
  });
  transport.setPractice({ ...defaultTabPractice(), metronome: true });
  transport.seek(36);
  await transport.play();
  expect(performanceAudio.startDrumGroove).toHaveBeenCalledWith(
    yamahaGrooveWave("original", 250, false, undefined, "6/8", 6, 3),
    defaultMetronome.volume * 0.85
  );
  transport.pause();
  expect(performanceAudio.stopDrumGroove).toHaveBeenCalledTimes(1);
  expect(usePreferences.getState().metronome.meter).toBe("4/4");
});

test("count-in follows the selected measure after a change from 3/4 to 6/8", async () => {
  expect(
    transport.replaceTab({
      ...emptyTablature(120, 3, 4),
      version: 3,
      grid: [
        { tick: 0, numerator: 3, denominator: 4, beats: [0, 0.5, 1, 1.5] },
        {
          tick: 72,
          numerator: 6,
          denominator: 8,
          beats: [1.5, 1.75, 2, 2.25, 2.5, 2.75, 3]
        }
      ],
      notes: [{ string: 1, fret: 2, tick: 72, duration: 12 }]
    })
  ).toBe(true);
  transport.seek(72);
  transport.setPractice({ ...defaultTabPractice(), countInBars: 2 });
  await transport.play();
  await jest.advanceTimersByTimeAsync(1250);
  expect(transport.getSnapshot().countIn).toMatchObject({ bar: 1, beat: 6 });
  expect(performanceAudio.metronomeBeat).toHaveBeenCalledTimes(6);
  await jest.advanceTimersByTimeAsync(250);
  expect(transport.getSnapshot().countIn).toMatchObject({ bar: 2, beat: 1 });
  expect(performanceAudio.metronomeBeat).toHaveBeenLastCalledWith(
    2,
    defaultMetronome.volume
  );
  await jest.advanceTimersByTimeAsync(1500);
  expect(transport.getSnapshot()).toMatchObject({
    status: "playing",
    tick: 72
  });
  expect(performanceAudio.metronomeBeat).toHaveBeenCalledTimes(12);
});

test("drum playback starts at the selected score beat after a full count-in", async () => {
  performanceAudio.hasMetronomeVoice = true;
  performanceAudio.drumGrooveLoopSupported = true;
  usePreferences.setState({
    metronome: { ...defaultMetronome, sound: "drums" }
  });
  transport.replaceTab({
    ...emptyTablature(120, 6, 8),
    rests: [{ tick: 0, duration: 72 }]
  });
  transport.setPractice({
    ...defaultTabPractice(),
    metronome: true,
    countInBars: 1
  });
  transport.seek(36);
  await transport.play();
  expect(transport.getSnapshot().status).toBe("countingIn");
  expect(performanceAudio.startDrumGroove).toHaveBeenCalledTimes(1);
  await jest.advanceTimersByTimeAsync(1500);
  expect(transport.getSnapshot().status).toBe("playing");
  expect(performanceAudio.startDrumGroove).toHaveBeenCalledTimes(2);
  expect(performanceAudio.startDrumGroove).toHaveBeenLastCalledWith(
    yamahaGrooveWave("original", 250, false, undefined, "6/8", 6, 3),
    defaultMetronome.volume * 0.85
  );
});

test.each(["play", "record"])(
  "drums used only for count-in stop when entering %s",
  async (target) => {
    performanceAudio.hasMetronomeVoice = true;
    performanceAudio.drumGrooveLoopSupported = true;
    usePreferences.setState({
      metronome: { ...defaultMetronome, sound: "drums" }
    });
    transport.replaceTab({
      ...emptyTablature(120, 4, 4),
      rests: [{ tick: 0, duration: 96 }]
    });
    transport.setPractice({
      ...defaultTabPractice(),
      countInBars: 1,
      metronome: false
    });
    if (target === "play") await transport.play();
    else transport.startRecording();
    expect(transport.getSnapshot().status).toBe("countingIn");
    expect(performanceAudio.startDrumGroove).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(1999);
    expect(performanceAudio.stopDrumGroove).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(1);
    expect(transport.getSnapshot().status).toBe(
      target === "play" ? "playing" : "recording"
    );
    expect(performanceAudio.stopDrumGroove).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(500);
    expect(performanceAudio.startDrumGroove).toHaveBeenCalledTimes(1);
  }
);

test("cancelled recording count-in retains the exact original document and history", async () => {
  const original = score([{ string: 5, fret: 7, tick: 24, duration: 48 }]);
  transport.replaceTab(original);
  const edited = { ...original, tempo: 90 };
  transport.setTab(edited);
  transport.setPractice({ ...defaultTabPractice(), countInBars: 1 });
  transport.startRecording();
  transport.capture([{ string: 0, fret: 3 }]);
  expect(transport.getSnapshot()).toMatchObject({
    status: "countingIn",
    countIn: { target: "record" },
    tab: edited,
    canUndo: true,
    canRedo: false
  });
  await jest.advanceTimersByTimeAsync(1000);
  transport.stopRecording();
  expect(transport.getSnapshot().tab).toEqual(edited);
  expect(jest.getTimerCount()).toBe(0);
  transport.undo();
  expect(transport.getSnapshot().tab).toEqual(original);
  expect(transport.getSnapshot().canUndo).toBe(false);
});

test("counted recording includes leading silence at score tempo and remains one undo operation", async () => {
  const original = score([{ string: 5, fret: 7, tick: 0, duration: 24 }]);
  transport.replaceTab(original);
  transport.setSpeed(2);
  transport.setPractice({
    ...defaultTabPractice(),
    countInBars: 1,
    trainer: {
      enabled: true,
      startBpm: 160,
      targetBpm: 200,
      stepBpm: 10,
      repeats: 1
    }
  });
  transport.startRecording();
  expect(transport.getSnapshot().practiceBpm).toBe(80);
  await jest.advanceTimersByTimeAsync(2999);
  expect(transport.getSnapshot().tab).toEqual(original);
  await jest.advanceTimersByTimeAsync(1);
  expect(transport.getSnapshot()).toMatchObject({
    status: "recording",
    practiceBpm: 80,
    tick: 0
  });
  await jest.advanceTimersByTimeAsync(750);
  transport.capture([{ string: 0, fret: 3 }]);
  transport.stopRecording();
  expect(transport.getSnapshot().tab.notes).toEqual([
    { string: 0, fret: 3, tick: 24, duration: 24 }
  ]);
  expect(transport.getSnapshot().practiceBpm).toBe(160);
  transport.undo();
  expect(transport.getSnapshot().tab).toEqual(original);
  expect(transport.getSnapshot().canUndo).toBe(false);
});

test("recording with only metronome enabled starts a clock before the first touch", async () => {
  transport.setSpeed(0.25);
  transport.setPractice({ ...defaultTabPractice(), metronome: true });
  transport.startRecording();
  expect(performanceAudio.metronomeBeat).toHaveBeenCalledWith(2, 0.69);
  await jest.advanceTimersByTimeAsync(1500);
  expect(transport.getSnapshot()).toMatchObject({ tick: 48, practiceBpm: 80 });
  transport.capture([{ string: 2, fret: 5 }]);
  expect(transport.getSnapshot().tab.notes[0].tick).toBe(48);
  expect(jest.mocked(performanceAudio.metronomeBeat).mock.calls).toEqual([
    [2, 0.69],
    [1, 0.69],
    [1, 0.69]
  ]);
  transport.stopRecording();
  expect(jest.getTimerCount()).toBe(0);
});

test("metronome skips stale beats rather than emitting a stalled-frame burst", async () => {
  let time = 0;
  jest.spyOn(timerClock(), "now").mockImplementation(() => time);
  transport.replaceTab({
    ...emptyTablature(),
    barCount: 4,
    rests: [{ tick: 0, duration: 24 }]
  });
  transport.setPractice({ ...defaultTabPractice(), metronome: true });
  await transport.play();
  time = 2250;
  await jest.advanceTimersByTimeAsync(25);
  expect(performanceAudio.metronomeBeat).toHaveBeenCalledTimes(2);
  time = 4900;
  await jest.advanceTimersByTimeAsync(25);
  expect(performanceAudio.metronomeBeat).toHaveBeenCalledTimes(2);
  time = 5250;
  await jest.advanceTimersByTimeAsync(25);
  expect(performanceAudio.metronomeBeat).toHaveBeenCalledTimes(3);
});

test("trainer accelerates only after the requested complete loops and caps at target", async () => {
  transport.replaceTab({
    ...emptyTablature(80, 1),
    notes: [{ string: 0, fret: 0, tick: 0, duration: 12 }]
  });
  transport.setPractice({
    ...defaultTabPractice(),
    metronome: true,
    trainer: {
      enabled: true,
      startBpm: 60,
      targetBpm: 70,
      stepBpm: 7,
      repeats: 2
    }
  });
  expect(transport.getSnapshot()).toMatchObject({
    loop: true,
    practiceBpm: 60,
    completedLoops: 0
  });
  await transport.play();
  await jest.advanceTimersByTimeAsync(1999);
  expect(transport.getSnapshot()).toMatchObject({
    completedLoops: 1,
    practiceBpm: 60
  });
  await jest.advanceTimersByTimeAsync(1);
  expect(transport.getSnapshot()).toMatchObject({
    completedLoops: 2,
    practiceBpm: 67
  });
  await jest.advanceTimersByTimeAsync(1800);
  expect(transport.getSnapshot()).toMatchObject({
    completedLoops: 4,
    practiceBpm: 70
  });
  await jest.advanceTimersByTimeAsync(2600);
  expect(transport.getSnapshot()).toMatchObject({
    completedLoops: 7,
    practiceBpm: 70
  });
  expect(transport.getSnapshot().tab.tempo).toBe(80);
  expect(transport.getSnapshot().canUndo).toBe(false);
  expect(performanceAudio.metronomeBeat).toHaveBeenCalledTimes(8);
  expect(performanceAudio.guitarString).toHaveBeenCalledTimes(8);
});

test("pause and counted resume retain trainer progress and sustained musical position", async () => {
  transport.replaceTab(score([{ string: 0, fret: 3, tick: 0, duration: 96 }]));
  transport.setPractice({
    ...defaultTabPractice(),
    countInBars: 1,
    trainer: {
      enabled: true,
      startBpm: 60,
      targetBpm: 120,
      stepBpm: 20,
      repeats: 1
    }
  });
  await transport.play();
  await jest.advanceTimersByTimeAsync(8000);
  expect(transport.getSnapshot()).toMatchObject({
    completedLoops: 1,
    practiceBpm: 80,
    tick: 0
  });
  await jest.advanceTimersByTimeAsync(750);
  transport.pause();
  expect(transport.getSnapshot()).toMatchObject({
    completedLoops: 1,
    practiceBpm: 80,
    tick: 24
  });
  await jest.advanceTimersByTimeAsync(5000);
  await transport.play();
  expect(transport.getSnapshot()).toMatchObject({
    status: "countingIn",
    tick: 24
  });
  await jest.advanceTimersByTimeAsync(3000);
  expect(transport.getSnapshot()).toMatchObject({
    status: "playing",
    completedLoops: 1,
    practiceBpm: 80,
    tick: 24
  });
  await jest.advanceTimersByTimeAsync(2250);
  expect(transport.getSnapshot()).toMatchObject({
    completedLoops: 2,
    practiceBpm: 100,
    tick: 0
  });
});

test.each(["continue", "pause", "tempo", "latency"])("inter-loop count-in waits for the audible end of the previous bar (%s)", async action => {
  performanceAudio.scoreSchedulingSupported = true;
  performanceAudio.extendedScoreQueue = true;
  transport.replaceTab({
    ...emptyTablature(120, 1),
    notes: [{ string: 0, fret: 3, tick: 0, duration: 24 }]
  });
  transport.setLoop(true);
  transport.setPractice({
    ...defaultTabPractice(),
    countInBars: 1,
    countInBetweenLoops: true
  });
  await transport.play();
  await jest.advanceTimersByTimeAsync(500);
  const session = jest.mocked(performanceAudio.scheduleScoreNotes).mock.calls[0][0];
  jest.mocked(performanceAudio.listenScoreDelay).mock.lastCall![0]({ session, delayMs: 100 });
  await jest.advanceTimersByTimeAsync(500);
  expect(transport.getPlaybackPosition()).toBeCloseTo(19.2);
  expect(transport.getSnapshot()).toMatchObject({ status: "playing", completedLoops: 0 });
  if (action === "pause") {
    transport.pause();
    await jest.advanceTimersByTimeAsync(600);
    expect(transport.getSnapshot()).toMatchObject({ status: "idle", completedLoops: 0 });
    expect(transport.getPosition()).toBeCloseTo(19.2);
    expect(jest.getTimerCount()).toBe(0);
    return;
  }
  await jest.advanceTimersByTimeAsync(50);
  if (action === "tempo") transport.setSpeed(0.5);
  if (action === "latency")
    jest.mocked(performanceAudio.listenScoreDelay).mock.lastCall![0]({ session, delayMs: 65 });
  await jest.advanceTimersByTimeAsync(action === "latency" ? 14 : 49);
  expect(transport.getPlaybackPosition()).toBeCloseTo(23.952);
  await jest.advanceTimersByTimeAsync(1);
  expect(transport.getSnapshot()).toMatchObject({ status: "countingIn", completedLoops: 1 });
  await jest.advanceTimersByTimeAsync(action === "tempo" ? 999 : 499);
  expect(transport.getSnapshot().status).toBe("countingIn");
  await jest.advanceTimersByTimeAsync(1);
  expect(transport.getSnapshot().status).toBe("playing");
  transport.pause();
  expect(jest.getTimerCount()).toBe(0);
});

test("inter-loop count-in uses the next trainer tempo and keeps note release gates stopped", async () => {
  transport.replaceTab({
    ...emptyTablature(80, 1),
    notes: [{ string: 0, fret: 3, tick: 0, duration: 24 }]
  });
  transport.setPractice({
    ...defaultTabPractice(),
    countInBars: 1,
    countInBetweenLoops: true,
    trainer: {
      enabled: true,
      startBpm: 60,
      targetBpm: 80,
      stepBpm: 20,
      repeats: 1
    }
  });
  await transport.play();
  await jest.advanceTimersByTimeAsync(1000);
  expect(performanceAudio.guitarString).toHaveBeenCalledTimes(1);
  await jest.advanceTimersByTimeAsync(1000);
  expect(transport.getSnapshot()).toMatchObject({
    status: "countingIn",
    completedLoops: 1,
    practiceBpm: 80
  });
  await jest.advanceTimersByTimeAsync(749);
  expect(performanceAudio.guitarString).toHaveBeenCalledTimes(1);
  await jest.advanceTimersByTimeAsync(1);
  expect(performanceAudio.guitarString).toHaveBeenCalledTimes(2);
  expect(transport.getSnapshot().status).toBe("playing");
  transport.pause();
  expect(jest.getTimerCount()).toBe(0);
});

test("trainer seek, range and rewind reset cycles while manual speed and loop-off disable training", async () => {
  transport.replaceTab(score([{ string: 0, fret: 0, tick: 0, duration: 192 }]));
  const practice = {
    ...defaultTabPractice(),
    trainer: {
      enabled: true,
      startBpm: 60,
      targetBpm: 80,
      stepBpm: 20,
      repeats: 1
    }
  };
  transport.setPractice(practice);
  transport.setRange({ start: 0, end: 96 });
  await transport.play();
  await jest.advanceTimersByTimeAsync(4000);
  expect(transport.getSnapshot().practiceBpm).toBe(80);
  transport.seek(48);
  expect(transport.getSnapshot()).toMatchObject({
    status: "idle",
    tick: 48,
    completedLoops: 0,
    practiceBpm: 60
  });
  await transport.play();
  await jest.advanceTimersByTimeAsync(2000);
  expect(transport.getSnapshot().completedLoops).toBe(0);
  await jest.advanceTimersByTimeAsync(4000);
  expect(transport.getSnapshot().completedLoops).toBe(1);
  transport.setRange({ start: 96, end: 192 });
  expect(transport.getSnapshot()).toMatchObject({
    tick: 96,
    completedLoops: 0,
    practiceBpm: 60
  });
  transport.seek(0);
  expect(transport.getSnapshot().tick).toBe(96);
  transport.seek(150);
  transport.rewind();
  expect(transport.getSnapshot().tick).toBe(96);
  transport.setSpeed(1);
  expect(transport.getSnapshot()).toMatchObject({
    practiceBpm: 80,
    practice: { trainer: { enabled: false } }
  });
  transport.setPractice(practice);
  transport.setLoop(false);
  expect(transport.getSnapshot()).toMatchObject({
    loop: false,
    practiceBpm: 80,
    practice: { trainer: { enabled: false } }
  });
});

test("pausing after an unprocessed loop boundary resumes clicks at the wrapped beat", async () => {
  let time = 0;
  jest.spyOn(timerClock(), "now").mockImplementation(() => time);
  transport.replaceTab(score([{ string: 0, fret: 3, tick: 0 }]));
  transport.setLoop(true);
  transport.setPractice({ ...defaultTabPractice(), metronome: true });
  await transport.play();
  time = 2250;
  await jest.advanceTimersByTimeAsync(25);
  expect(performanceAudio.metronomeBeat).toHaveBeenCalledTimes(2);
  time = 3100;
  transport.pause();
  expect(transport.getSnapshot()).toMatchObject({
    tick: 3.2,
    completedLoops: 0
  });
  await transport.play();
  time = 3750;
  await jest.advanceTimersByTimeAsync(25);
  expect(performanceAudio.metronomeBeat).toHaveBeenCalledTimes(3);
  expect(transport.getSnapshot().tick).toBe(24);
  time = 6000;
  await jest.advanceTimersByTimeAsync(25);
  expect(transport.getSnapshot().completedLoops).toBe(0);
});

test("trainer boundary rebases both note releases and metronome beats to the new tempo", async () => {
  transport.replaceTab(score([{ string: 0, fret: 3, tick: 0, duration: 24 }]));
  transport.setPractice({
    ...defaultTabPractice(),
    metronome: true,
    trainer: {
      enabled: true,
      startBpm: 60,
      targetBpm: 80,
      stepBpm: 20,
      repeats: 1
    }
  });
  await transport.play();
  await jest.advanceTimersByTimeAsync(4000);
  expect(transport.getSnapshot()).toMatchObject({
    completedLoops: 1,
    practiceBpm: 80
  });
  jest.mocked(performanceAudio.stopGuitarString).mockClear();
  jest.mocked(performanceAudio.metronomeBeat).mockClear();
  await jest.advanceTimersByTimeAsync(749);
  expect(performanceAudio.stopGuitarString).not.toHaveBeenCalled();
  expect(performanceAudio.metronomeBeat).not.toHaveBeenCalled();
  await jest.advanceTimersByTimeAsync(1);
  expect(jest.mocked(performanceAudio.stopGuitarString).mock.calls).toEqual([
    [0]
  ]);
  expect(jest.mocked(performanceAudio.metronomeBeat).mock.calls).toEqual([
    [1, 0.69]
  ]);
});

test("a fast looping boundary emits only the new beat after a stalled frame", async () => {
  let time = 0;
  jest.spyOn(timerClock(), "now").mockImplementation(() => time);
  transport.replaceTab({
    ...emptyTablature(200, 6, 8),
    rests: [{ tick: 0, duration: 72 }]
  });
  transport.setSpeed(2);
  transport.setLoop(true);
  transport.setPractice({ ...defaultTabPractice(), metronome: true });
  await transport.play();
  jest.mocked(performanceAudio.metronomeBeat).mockClear();
  time = 450;
  await jest.advanceTimersByTimeAsync(25);
  expect(jest.mocked(performanceAudio.metronomeBeat).mock.calls).toEqual([
    [2, 0.69]
  ]);
});

test("inter-loop count-in waits for the next sample window without resetting trainer progress", async () => {
  let ready!: () => void;
  jest
    .mocked(warmGuitar)
    .mockResolvedValueOnce(undefined)
    .mockImplementationOnce(
      () => new Promise<void>((resolve) => (ready = resolve))
    );
  transport.replaceTab({
    ...emptyTablature(80, 1),
    notes: [{ string: 0, fret: 3, tick: 0, duration: 24 }]
  });
  transport.setPractice({
    ...defaultTabPractice(),
    countInBars: 1,
    countInBetweenLoops: true,
    trainer: {
      enabled: true,
      startBpm: 60,
      targetBpm: 80,
      stepBpm: 20,
      repeats: 1
    }
  });
  await transport.play();
  await jest.advanceTimersByTimeAsync(2000);
  expect(transport.getSnapshot()).toMatchObject({
    status: "preparing",
    completedLoops: 1,
    practiceBpm: 80
  });
  expect(performanceAudio.metronomeBeat).toHaveBeenCalledTimes(1);
  await jest.advanceTimersByTimeAsync(1000);
  expect(performanceAudio.metronomeBeat).toHaveBeenCalledTimes(1);
  ready();
  await jest.advanceTimersByTimeAsync(0);
  expect(transport.getSnapshot()).toMatchObject({
    status: "countingIn",
    completedLoops: 1,
    practiceBpm: 80
  });
  await jest.advanceTimersByTimeAsync(749);
  expect(performanceAudio.guitarString).toHaveBeenCalledTimes(1);
  await jest.advanceTimersByTimeAsync(1);
  expect(performanceAudio.guitarString).toHaveBeenCalledTimes(2);
});

test("live metronome, volume and count-in preferences preserve trainer progress and sounding notes", async () => {
  transport.replaceTab(score([{ string: 0, fret: 3, tick: 0, duration: 96 }]));
  const practice = {
    ...defaultTabPractice(),
    trainer: {
      enabled: true,
      startBpm: 60,
      targetBpm: 100,
      stepBpm: 20,
      repeats: 1
    }
  };
  transport.setPractice(practice);
  await transport.play();
  await jest.advanceTimersByTimeAsync(4250);
  expect(transport.getSnapshot()).toMatchObject({
    completedLoops: 1,
    practiceBpm: 80,
    tick: 8
  });
  jest.mocked(performanceAudio.stopGuitarString).mockClear();
  transport.setPractice({
    ...practice,
    metronome: true,
    volume: 0.3,
    countInBars: 1
  });
  expect(transport.getSnapshot()).toMatchObject({
    status: "playing",
    completedLoops: 1,
    practiceBpm: 80,
    tick: 8
  });
  expect(performanceAudio.stopGuitarString).not.toHaveBeenCalled();
  expect(performanceAudio.guitarString).toHaveBeenCalledTimes(2);
  await jest.advanceTimersByTimeAsync(500);
  expect(performanceAudio.metronomeBeat).toHaveBeenLastCalledWith(1, 0.69);
  usePreferences.setState({ metronome: { ...defaultMetronome, volume: 0.3 } });
  await jest.advanceTimersByTimeAsync(750);
  expect(performanceAudio.metronomeBeat).toHaveBeenLastCalledWith(1, 0.3);
  await jest.advanceTimersByTimeAsync(1500);
  expect(transport.getSnapshot()).toMatchObject({
    completedLoops: 2,
    practiceBpm: 100
  });
});

test("a skipped reattack cannot leave the earlier string sounding through a rest", async () => {
  let time = 0;
  jest.spyOn(timerClock(), "now").mockImplementation(() => time);
  transport.replaceTab({
    ...emptyTablature(),
    notes: [
      { string: 0, fret: 0, tick: 0, duration: 96 },
      { string: 0, fret: 3, tick: 24, duration: 12 }
    ],
    rests: [{ tick: 36, duration: 24 }]
  });
  await transport.play();
  jest.mocked(performanceAudio.stopGuitarString).mockClear();
  time = 1500;
  await jest.advanceTimersByTimeAsync(750);
  expect(performanceAudio.guitarString).toHaveBeenCalledTimes(1);
  expect(performanceAudio.stopGuitarString).toHaveBeenCalledWith(0);
  expect(transport.getSnapshot()).toMatchObject({
    status: "playing",
    tick: 48
  });
});

test("a trainer loop with skipped attacks is not credited or accelerated", async () => {
  let time = 0;
  jest.spyOn(timerClock(), "now").mockImplementation(() => time);
  transport.replaceTab(
    score(
      [0, 24, 48, 72].map((tick, fret) => ({
        string: 0,
        fret,
        tick,
        duration: 12
      }))
    )
  );
  transport.setPractice({
    ...defaultTabPractice(),
    trainer: {
      enabled: true,
      startBpm: 60,
      targetBpm: 100,
      stepBpm: 20,
      repeats: 1
    }
  });
  await transport.play();
  time = 4000;
  await jest.advanceTimersByTimeAsync(25);
  expect(performanceAudio.guitarString).toHaveBeenCalledTimes(2);
  expect(transport.getSnapshot()).toMatchObject({
    completedLoops: 0,
    practiceBpm: 60
  });
});

test("recorded note quantization cannot move the live recording cursor backwards", async () => {
  transport.setPractice({ ...defaultTabPractice(), metronome: true });
  transport.startRecording();
  await jest.advanceTimersByTimeAsync(20);
  transport.capture([{ string: 0, fret: 3 }]);
  expect(transport.getSnapshot().tab.notes[0].tick).toBe(1);
  const before = transport.getSnapshot().tick;
  await jest.advanceTimersByTimeAsync(5);
  expect(transport.getSnapshot().tick).toBeGreaterThanOrEqual(before);
});

test("a late count-in callback starts the first note instead of skipping the piece", async () => {
  let time = 0;
  jest.spyOn(timerClock(), "now").mockImplementation(() => time);
  transport.replaceTab(score([{ string: 0, fret: 3, tick: 0, duration: 24 }]));
  transport.setPractice({ ...defaultTabPractice(), countInBars: 1 });
  await transport.play();
  time = 6500;
  await jest.advanceTimersToNextTimerAsync();
  expect(transport.getSnapshot()).toMatchObject({ status: "playing", tick: 0 });
  expect(performanceAudio.guitarString).toHaveBeenCalledTimes(1);
});

test("a stalled frame does not burst multiple overdue attacks on one string", async () => {
  let time = 0;
  jest.spyOn(timerClock(), "now").mockImplementation(() => time);
  transport.replaceTab({
    ...emptyTablature(200),
    notes: [
      ...[0, 6, 12, 18].map((tick, fret) => ({
        string: 0,
        fret,
        tick,
        duration: 6
      })),
      { string: 5, fret: 7, tick: 6, duration: 36 }
    ]
  });
  transport.setSpeed(2);
  await transport.play();
  time = 112.5;
  await jest.advanceTimersByTimeAsync(25);
  expect(jest.mocked(performanceAudio.guitarString).mock.calls).toEqual([
    ["440:40:string0", 0],
    ["440:71:string5", 5],
    ["440:43:string0", 0]
  ]);
});

test("recording after a stalled count-in starts at actual entry and still keeps later silence", async () => {
  let time = 0;
  jest.spyOn(timerClock(), "now").mockImplementation(() => time);
  const original = score([{ string: 5, fret: 7, tick: 0, duration: 24 }]);
  transport.replaceTab(original);
  transport.setPractice({ ...defaultTabPractice(), countInBars: 1 });
  transport.startRecording();
  expect(transport.getSnapshot().tab).toEqual(original);
  time = 6500;
  await jest.advanceTimersToNextTimerAsync();
  expect(transport.getSnapshot()).toMatchObject({
    status: "recording",
    tick: 0
  });
  time = 7250;
  transport.capture([{ string: 0, fret: 3 }]);
  expect(transport.getSnapshot().tab.notes[0].tick).toBe(24);
  transport.stopRecording();
  transport.undo();
  expect(transport.getSnapshot().tab).toEqual(original);
});

test("a short note discovered after its release never attacks inside the following rest", async () => {
  let time = 0;
  jest.spyOn(timerClock(), "now").mockImplementation(() => time);
  transport.replaceTab({
    ...emptyTablature(200),
    notes: [{ string: 0, fret: 3, tick: 6, duration: 1 }],
    rests: [{ tick: 7, duration: 89 }]
  });
  transport.setSpeed(2);
  await transport.play();
  time = 50;
  await jest.advanceTimersByTimeAsync(25);
  expect(transport.getSnapshot()).toMatchObject({ status: "playing", tick: 8 });
  expect(performanceAudio.guitarString).not.toHaveBeenCalled();
});

test("an expired short attack cannot earn trainer credit at the loop boundary", async () => {
  let time = 0;
  jest.spyOn(timerClock(), "now").mockImplementation(() => time);
  transport.replaceTab({
    ...emptyTablature(80, 1),
    notes: [{ string: 0, fret: 3, tick: 4, duration: 1 }],
    rests: [{ tick: 5, duration: 19 }]
  });
  transport.setPractice({
    ...defaultTabPractice(),
    trainer: {
      enabled: true,
      startBpm: 280,
      targetBpm: 300,
      stepBpm: 20,
      repeats: 1
    }
  });
  await transport.play();
  time = 50;
  await jest.advanceTimersByTimeAsync(25);
  time = 225;
  await jest.advanceTimersByTimeAsync(25);
  expect(performanceAudio.guitarString).not.toHaveBeenCalled();
  expect(transport.getSnapshot()).toMatchObject({
    completedLoops: 0,
    practiceBpm: 280
  });
});

test("an expired chord voice is skipped while its still-sustaining simultaneous voice plays", async () => {
  let time = 0;
  jest.spyOn(timerClock(), "now").mockImplementation(() => time);
  transport.replaceTab({
    ...emptyTablature(200),
    notes: [
      { string: 0, fret: 3, tick: 6, duration: 1 },
      { string: 5, fret: 7, tick: 6, duration: 18 }
    ]
  });
  transport.setSpeed(2);
  await transport.play();
  time = 50;
  await jest.advanceTimersByTimeAsync(25);
  expect(jest.mocked(performanceAudio.guitarString).mock.calls).toEqual([
    ["440:71:string5", 5]
  ]);
  expect(onNotes).toHaveBeenLastCalledWith([
    { string: 5, fret: 7, tick: 6, duration: 18 }
  ]);
});

test("clock-only updates refresh the playhead without rebuilding guitar controls", async () => {
  let hook!: ReturnType<typeof useTablature>;
  let position = 0;
  let controlRenders = 0;
  function Position({ value }: { value: ReturnType<typeof useTablature> }) {
    position = useTablaturePosition(value);
    return null;
  }
  function Controls() {
    controlRenders++;
    hook = useTablature(true, onNotes, false);
    return <Position value={hook} />;
  }
  let screen!: Renderer.ReactTestRenderer;
  await act(async () => {
    screen = Renderer.create(<Controls />);
  });
  try {
    await act(async () => {
      hook.setTab(
        score([
          { string: 0, fret: 0, tick: 0, duration: 24 },
          { string: 0, fret: 3, tick: 96, duration: 24 }
        ])
      );
      await hook.play();
    });
    const before = controlRenders;
    await act(async () => {
      await jest.advanceTimersByTimeAsync(500);
    });
    expect(position).toBeGreaterThan(0);
    expect(controlRenders).toBe(before);
    await act(async () => hook.pause());
    expect(hook.status).toBe("idle");
    expect(hook.tick).toBe(position);
    expect(controlRenders).toBeGreaterThan(before);
  } finally {
    await act(async () => screen.unmount());
  }
});

test("practice controls render the new tempo and count together on the audible beat", async () => {
  performanceAudio.scoreSchedulingSupported = true;
  performanceAudio.extendedScoreQueue = true;
  let hook!: ReturnType<typeof useTablature>;
  function Controls() {
    hook = useTablature(true, onNotes, false);
    return null;
  }
  let screen!: Renderer.ReactTestRenderer;
  await act(async () => { screen = Renderer.create(<Controls />); });
  try {
    await act(async () => {
      hook.setTab(score([{ string: 0, fret: 2, tick: 0, duration: 12 }]));
      hook.setRange({ start: 0, end: 24 });
      hook.setPractice({
        ...defaultTabPractice(),
        trainer: { enabled: true, startBpm: 120, targetBpm: 140, stepBpm: 20, repeats: 1 }
      });
      await hook.play();
      const session = jest.mocked(performanceAudio.scheduleScoreNotes).mock.calls[0][0];
      jest.mocked(performanceAudio.listenScoreDelay).mock.lastCall![0]({ session, delayMs: 85 });
      await jest.advanceTimersByTimeAsync(584);
    });
    expect(hook).toMatchObject({ completedLoops: 0, practiceBpm: 120 });
    await act(async () => { await jest.advanceTimersByTimeAsync(1); });
    expect(hook).toMatchObject({ completedLoops: 1, practiceBpm: 140 });
  } finally {
    await act(async () => screen.unmount());
  }
});

test("waiting between attacks does not rescan a maximum-size score each frame", async () => {
  transport.setTab(
    score([
      { string: 0, fret: 0, tick: 0, duration: 1 },
      ...Array.from({ length: TAB_MAX_NOTES - 1 }, (_, index) => ({
        string: 0,
        fret: 0,
        tick: 4000 + index * 2,
        duration: 1
      }))
    ])
  );
  let reads = 0;
  for (const note of transport.getSnapshot().tab.notes) {
    const tick = note.tick;
    Object.defineProperty(note, "tick", {
      get: () => {
        reads++;
        return tick;
      }
    });
  }
  await transport.play();
  await jest.advanceTimersByTimeAsync(25);
  reads = 0;
  await jest.advanceTimersByTimeAsync(500);
  expect(transport.getSnapshot().status).toBe("playing");
  expect(reads).toBeLessThan(200);
  expect(warmGuitar).toHaveBeenCalledTimes(1);
  expect(performanceAudio.guitarString).toHaveBeenCalledTimes(1);
});

test("playing a long expressive score prepares the opening phrase before reading distant sample expressions", async () => {
  transport.replaceTab({
    ...emptyTablature(120),
    version: 3,
    notes: Array.from({ length: TAB_MAX_NOTES }, (_, i) => ({
      tick: i * 2,
      duration: 2,
      string: i % 6,
      fret: i % 25,
      velocity: 1 + (i % 125),
      techniques: ["vibrato"]
    }))
  });
  const later = transport.getSnapshot().tab.notes[1000];
  const velocity = later.velocity;
  const readVelocity = jest.fn(() => velocity);
  Object.defineProperty(later, "velocity", { get: readVelocity });
  await transport.play();
  expect(performanceAudio.guitarString).toHaveBeenCalledTimes(1);
  expect(readVelocity).not.toHaveBeenCalled();
});

test.each(["range", "seek", "start"])(
  "a repeated phrase only indexes playable upcoming samples on %s",
  async (mode) => {
    const start = mode === "start" ? 0 : 2048;
    transport.replaceTab({
      ...emptyTablature(120),
      version: 3,
      notes: Array.from({ length: 4096 }, (_, i) => ({
        string: i % 6, tick: i * 2, duration: 2, fret: 0,
        velocity: i >= start && i < start + 256 ? 80 : 1 + (i % 127)
      }))
    });
    const notes = transport.getSnapshot().tab.notes;
    const distant = jest.fn(() => 50);
    for (const index of [start ? 100 : 1600, start + (mode === "range" ? 180 : 600)])
      Object.defineProperty(notes[index], "velocity", { get: distant });
    if (mode === "range") transport.setRange({ start: start * 2, end: start * 2 + 300 });
    if (mode === "seek") transport.seek(start * 2);
    await transport.play();
    await jest.advanceTimersByTimeAsync(100);
    expect(transport.getSnapshot().status).toBe("playing");
    expect(distant).not.toHaveBeenCalled();
  }
);

test("repeated plucks share keys while changes in dynamics and techniques stay audible", async () => {
  transport.replaceTab({
    ...emptyTablature(120),
    version: 3,
    notes: Array.from({ length: 1024 }, (_, i) => ({
      string: i % 2, fret: 3, tick: i * 2, duration: 2,
      velocity: i < 256 ? 80 : 96,
      pick: "arpeggio", attackKind: "arpeggio",
      ...(i < 768 ? { attackSeconds: i / 24 } : {}),
      techniques: [i < 512 ? "vibrato" : "slide"]
    }))
  });
  const keys = jest.spyOn(require("../src/components/guitar-audio"), "guitarNoteKey");
  try {
    await transport.play();
    await jest.advanceTimersByTimeAsync(100);
    expect(transport.getSnapshot().status).toBe("playing");
    // Two strings, two expressive changes, then a manually rolled attack.
    expect(new Set(keys.mock.results.map((result) => result.value)).size).toBe(8);
    expect(keys).toHaveBeenCalledTimes(8);
  } finally {
    keys.mockRestore();
  }
});

test("a fully cached phrase reuses its sample window across attacks", async () => {
  transport.setTab({
    ...emptyTablature(120),
    notes: Array.from({ length: 512 }, (_, index) => ({
      string: index % 3,
      fret: 2,
      tick: index * 6,
      duration: 6
    }))
  });
  const windows = jest.spyOn(
    transport as unknown as { window: () => unknown },
    "window"
  );
  try {
    await transport.play();
    await jest.advanceTimersByTimeAsync(4000);
    expect(performanceAudio.guitarString).toHaveBeenCalledTimes(33);
    expect(warmGuitar).toHaveBeenCalledTimes(3);
    expect(windows).toHaveBeenCalledTimes(2);
  } finally {
    windows.mockRestore();
  }
});

test("advancing attacks searches sample occurrences without scanning the remaining score", async () => {
  transport.setTab({
    ...emptyTablature(200, 8),
    notes: Array.from({ length: TAB_MAX_NOTES }, (_, index) => ({
      string: 0,
      fret: 0,
      tick: index * 6,
      duration: 6
    }))
  });
  let reads = 0;
  for (const note of transport.getSnapshot().tab.notes) {
    const tick = note.tick;
    Object.defineProperty(note, "tick", {
      get: () => {
        reads++;
        return tick;
      }
    });
  }
  await transport.play();
  await jest.advanceTimersByTimeAsync(25);
  reads = 0;
  await jest.advanceTimersByTimeAsync(1000);
  expect(transport.getSnapshot().status).toBe("playing");
  expect(performanceAudio.guitarString).toHaveBeenCalledTimes(14);
  expect(warmGuitar).toHaveBeenCalledTimes(1);
  expect(reads).toBeLessThan(1500);
});

test("selection ranges preserve fractional tuplets and reject non-musical or nonfinite positions", () => {
  transport.setTab(score([{ string: 5, fret: 3, tick: 0, duration: 24 }]));
  transport.setRange({ start: 0.5, end: 12.5 });
  expect(transport.getSnapshot().range).toEqual({ start: 0.5, end: 12.5 });
  for (const range of [
    { start: NaN, end: 12 },
    { start: 0, end: Infinity },
    { start: 0, end: 1 / 7 }
  ]) {
    transport.setRange(range);
    expect(transport.getSnapshot().error).toBe("TabInvalidRange");
    expect(transport.getSnapshot().range).toEqual({ start: 0.5, end: 12.5 });
  }
});
test("count-in and recording use live shared subdivisions, accent and volume", () => {
  usePreferences.setState({
    metronome: { ...defaultMetronome, division: 2, accent: false, volume: 0.31 }
  });
  transport.replaceTab(emptyTablature(120, 2, 4));
  transport.setPractice({
    ...defaultTabPractice(),
    countInBars: 1,
    metronome: true
  });
  transport.startRecording();
  jest.advanceTimersByTime(999);
  expect(transport.getSnapshot().countIn?.beat).toBe(2);
  expect(jest.mocked(performanceAudio.metronomeBeat).mock.calls).toEqual([
    [1, 0.31],
    [0, 0.31],
    [1, 0.31],
    [0, 0.31]
  ]);
  jest.advanceTimersByTime(1);
  expect(transport.getSnapshot().status).toBe("recording");
  usePreferences.setState({
    metronome: { ...defaultMetronome, division: 2, volume: 0.42 }
  });
  jest.advanceTimersByTime(250);
  expect(performanceAudio.metronomeBeat).toHaveBeenLastCalledWith(0, 0.42);
  jest.advanceTimersByTime(750);
  expect(performanceAudio.metronomeBeat).toHaveBeenLastCalledWith(2, 0.42);
});

test.each([false, true])(
  "two guitars play the same string independently (native scheduling %s)",
  async (scheduled) => {
    performanceAudio.multiTrackScoreSupported = true;
    performanceAudio.scoreSchedulingSupported = scheduled;
    const first = { string: 0, fret: 0, tick: 0, duration: 3 };
    const second = { string: 0, fret: 2, tick: 0, duration: 3 };
    expect(
      transport.replaceTab({
        ...emptyTablature(120),
        notes: [first],
        tracks: [{ ...emptyTablature(120), notes: [second] }]
      })
    ).toBe(true);
    await transport.play();
    if (scheduled) {
      expect(
        jest
          .mocked(performanceAudio.scheduleScoreNotes)
          .mock.calls.flatMap(([, , notes]) => notes)
          .map(({ string, key }) => [string, key])
      ).toEqual([
        [0, "440:40:string0"],
        [7, "440:42:string0"]
      ]);
    } else {
      expect(
        jest.mocked(performanceAudio.guitarString).mock.calls.slice(-2)
      ).toEqual([
        ["440:40:string0", 0],
        ["440:42:string0", 7]
      ]);
    }
    transport.pause();
    expect(performanceAudio.stopGuitarString).toHaveBeenCalledWith(7);
    expect(performanceAudio.stopGuitarString).not.toHaveBeenCalledWith(6);
  }
);

test("a stalled frame crossing a loop boundary stops a still-sounding second guitar", async () => {
  performanceAudio.multiTrackScoreSupported = true;
  let elapsed = 0;
  jest.spyOn(timerClock(), "now").mockImplementation(() => elapsed);
  const tab = emptyTablature(120);
  transport.replaceTab({
    ...tab,
    tracks: [{ ...tab, notes: [{ string: 0, fret: 2, tick: 6, duration: 24 }] }]
  });
  transport.setRange({ start: 0, end: 12 });
  transport.setLoop(true);
  await transport.play();
  elapsed = 125;
  await jest.advanceTimersByTimeAsync(25);
  expect(performanceAudio.guitarString).toHaveBeenCalledWith(
    "440:42:string0",
    7
  );
  jest.mocked(performanceAudio.stopGuitarString).mockClear();
  elapsed = 250;
  await jest.advanceTimersByTimeAsync(25);
  expect(transport.getSnapshot().completedLoops).toBe(1);
  expect(jest.mocked(performanceAudio.stopGuitarString).mock.calls).toEqual([
    [7]
  ]);
});

test("cursor reads near the end of a long score skip earlier repeat ranges", async () => {
  const tab = emptyTablature(120);
  transport.replaceTab({
    ...tab,
    barCount: TAB_MAX_BARS,
    rests: [{ tick: 0, duration: 24 }],
    repeats: Array.from({ length: TAB_MAX_BARS }, (_, bar) => ({
      startBar: bar,
      endBar: bar
    }))
  });
  let inspected = 0;
  for (const repeat of transport.getSnapshot().tab.repeats!) {
    const ending = repeat.endBar;
    Object.defineProperty(repeat, "endBar", {
      get: () => {
        inspected++;
        return ending;
      }
    });
  }
  const position = 230 * 96;
  transport.seek(position);
  await transport.play();
  inspected = 0;
  expect(transport.getPlaybackPosition()).toBe(position);
  expect(inspected).toBeLessThan(20);
});

test("recording the second guitar replaces only that track and is undoable", () => {
  const first = { string: 1, fret: 2, tick: 0, duration: 24 };
  const second = { string: 3, fret: 4, tick: 0, duration: 24 };
  transport.replaceTab({
    ...emptyTablature(),
    notes: [first],
    tracks: [{ ...emptyTablature(), notes: [second] }]
  });
  transport.startRecording(1);
  transport.capture([{ string: 5, fret: 7 }]);
  transport.stopRecording();
  expect(transport.getSnapshot().tab.notes).toEqual([first]);
  expect(transport.getSnapshot().tab.tracks?.[0].notes).toEqual([
    { string: 5, fret: 7, tick: 0, duration: 24 }
  ]);
  transport.undo();
  expect(transport.getSnapshot().tab.tracks?.[0].notes).toEqual([second]);
});

test("follows measured beat times through a meter change and does not reattack a tie", async () => {
  const tab: Tablature = {
    ...emptyTablature(120, 3),
    version: 3,
    tempo: 119.6,
    sourceTempo: 119.6,
    grid: [
      { tick: 0, numerator: 3, denominator: 4, beats: [2, 2.5, 3.01, 3.6] },
      {
        tick: 72,
        numerator: 6,
        denominator: 8,
        beats: [3.6, 3.91, 4.2, 4.44, 4.69, 4.91, 5.16]
      }
    ],
    notes: [
      { string: 1, fret: 0, tick: 0, duration: 24 },
      { string: 1, fret: 2, tick: 48, duration: 24, tie: true },
      { string: 1, fret: 2, tick: 72, duration: 12 },
      { string: 1, fret: 0, tick: 84, duration: 12 },
      { string: 2, fret: 0, tick: 120, duration: 12 }
    ]
  };
  expect(transport.replaceTab(tab)).toBe(true);
  const hits: number[] = [];
  const start = timerClock().now();
  jest.mocked(performanceAudio.guitarString).mockImplementation(() => {
    hits.push(timerClock().now() - start);
  });
  await transport.play();
  await jest.advanceTimersByTimeAsync(3300);
  expect(hits.length).toBe(4);
  [0, 1010, 1910, 2690].forEach((deadline, i) =>
    expect(Math.abs(hits[i] - deadline)).toBeLessThanOrEqual(1)
  );
  expect(transport.getSnapshot().status).toBe("idle");
  jest.mocked(performanceAudio.guitarString).mockReset();
});

test.each([false, true])(
  "a short brush stops at its measured gate without moving the next attack (native %s)",
  async (native) => {
    performanceAudio.scoreSchedulingSupported = native;
    transport.replaceTab({
      ...emptyTablature(120),
      version: 3,
      notes: [
        { string: 1, fret: 0, tick: 0, duration: 6, gateRatio: 0.6 },
        { string: 2, fret: 2, tick: 0, duration: 6, gateRatio: 0.6 },
        { string: 1, fret: 3, tick: 6, duration: 12 }
      ]
    });
    await transport.play();
    if (native) {
      const calls = jest.mocked(performanceAudio.scheduleScoreNotes).mock.calls;
      const first = calls[0][2];
      expect(first.map((n) => [n.string, n.atMs])).toEqual([
        [1, 0],
        [2, 0],
        [1, 125]
      ]);
      for (const n of first.slice(0, 2))
        expect(n.endMs - n.atMs).toBeCloseTo(75, 3);
    } else {
      const stop = jest.mocked(performanceAudio.stopGuitarString);
      stop.mockClear();
      await jest.advanceTimersByTimeAsync(74);
      expect(stop).not.toHaveBeenCalled();
      await jest.advanceTimersByTimeAsync(1);
      expect(stop.mock.calls).toEqual([[1], [2]]);
      await jest.advanceTimersByTimeAsync(49);
      expect(performanceAudio.guitarString).toHaveBeenCalledTimes(2);
      await jest.advanceTimersByTimeAsync(1);
      expect(performanceAudio.guitarString).toHaveBeenCalledTimes(3);
    }
  }
);

test("stopping a sparse arrangement does not visit every empty part's six slots", async () => {
  performanceAudio.multiTrackScoreSupported = true;
  const blank = emptyTablature();
  transport.replaceTab({
    ...blank,
    notes: [],
    tracks: Array.from({ length: 120 }, (_, index) => ({
      ...blank,
      notes:
        index === 119 ? [{ string: 0, fret: 0, tick: 0, duration: 24 }] : []
    }))
  });
  await transport.play();
  expect(performanceAudio.guitarString).toHaveBeenCalledWith(
    expect.any(String),
    721
  );
  jest.mocked(performanceAudio.stopGuitarString).mockClear();
  transport.pause();
  expect(performanceAudio.stopGuitarString).toHaveBeenCalledWith(721);
  expect(performanceAudio.stopGuitarString).toHaveBeenCalledTimes(7);
});

test.each([29, 36, 60])("the first chord with %i distinct samples attacks together", async count => {
  performanceAudio.setScoreSampleCount = jest.fn();
  performanceAudio.scoreSchedulingSupported = true;
  performanceAudio.multiTrackScoreSupported = true;
  performanceAudio.extendedScoreQueue = true;
  const parts = Array.from({ length: Math.ceil(count / 6) }, (_, fret) =>
    score(Array.from({ length: Math.min(6, count - fret * 6) }, (_, string) => ({
      string, tick: 0, duration: 3, fret
    }))));
  expect(transport.replaceTab({ ...parts[0], tempo: 120, tracks: parts.slice(1) })).toBe(true);
  const attacks = new Map<number, number[]>();
  const start = performance.now();
  const record = (slot: number, time: number) => {
    attacks.set(time, [...(attacks.get(time) ?? []), slot]);
  };
  jest.mocked(performanceAudio.guitarString).mockImplementation((_key, slot) => record(slot, performance.now() - start));
  jest.mocked(performanceAudio.scheduleScoreNotes).mockImplementation((_id, elapsed, batch) => {
    batch.forEach(note => record(note.string, performance.now() - start - elapsed + note.atMs));
  });
  await transport.play();
  const clock = transport.getPlaybackMotion(96)!.clock;
  await jest.advanceTimersByTimeAsync(100);
  expect(transport.getPlaybackMotion(96)!.clock).toBe(clock);
  expect(transport.getPlaybackPosition()).toBeCloseTo(4.8);
  expect([...attacks].map(([time, slots]) => [time, slots.length])).toEqual([[0, count]]);
  expect(performanceAudio.setScoreSampleCount).toHaveBeenNthCalledWith(1, count);
  expect(performanceAudio.setScoreSampleCount).toHaveBeenLastCalledWith(28);
  expect(performanceAudio.guitarString).not.toHaveBeenCalled();
});

test("an older sampler never restarts preparation indefinitely for an oversized chord", async () => {
  performanceAudio.scoreSchedulingSupported = true;
  performanceAudio.multiTrackScoreSupported = true;
  performanceAudio.extendedScoreQueue = false;
  const parts = Array.from({ length: 6 }, (_, fret) =>
    score(Array.from({ length: 6 }, (_, string) => ({ string, tick: 0, duration: 12, fret }))));
  transport.replaceTab({ ...parts[0], tempo: 120, tracks: parts.slice(1) });
  jest.mocked(warmGuitar).mockImplementation(() => new Promise(resolve => setTimeout(resolve, 1)));
  const opening = transport.play();
  await jest.advanceTimersByTimeAsync(100);
  await opening;
  expect(transport.getPlaybackPosition()).toBeGreaterThan(0);
  expect(performanceAudio.guitarString).toHaveBeenCalledTimes(36);
  expect(warmGuitar).toHaveBeenCalledTimes(36);
});

test("legacy rebuffering counts sustaining strings and new notes together", async () => {
  performanceAudio.scoreSchedulingSupported = true;
  performanceAudio.multiTrackScoreSupported = true;
  performanceAudio.extendedScoreQueue = false;
  const parts = Array.from({ length: 6 }, (_, fret) =>
    score(Array.from({ length: 6 }, (_, string) => ({
      string, tick: fret < 4 ? 0 : 6, duration: 24, fret
    }))));
  transport.replaceTab({ ...parts[0], tempo: 120, tracks: parts.slice(1) });
  jest.mocked(warmGuitar).mockImplementation(() => new Promise(resolve => setTimeout(resolve, 1)));
  const opening = transport.play();
  await jest.advanceTimersByTimeAsync(350);
  await opening;
  expect(transport.getPlaybackPosition()).toBeGreaterThan(10);
  expect(performanceAudio.guitarString).toHaveBeenCalledTimes(36);
});

test("canceling a large chord during preparation releases the extra sample slots", async () => {
  performanceAudio.setScoreSampleCount = jest.fn();
  performanceAudio.scoreSchedulingSupported = true;
  performanceAudio.multiTrackScoreSupported = true;
  performanceAudio.extendedScoreQueue = true;
  const parts = Array.from({ length: 6 }, (_, fret) =>
    score(Array.from({ length: 6 }, (_, string) => ({ string, tick: 0, duration: 6, fret }))));
  expect(transport.replaceTab({ ...parts[0], tracks: parts.slice(1) })).toBe(true);
  transport.primePlay();
  await jest.advanceTimersByTimeAsync(100);
  expect(warmGuitar).toHaveBeenCalledTimes(28);
  expect(performanceAudio.setScoreSampleCount).not.toHaveBeenCalled();
  let release!: () => void;
  jest.mocked(warmGuitar).mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
  const opening = transport.play();
  transport.pause();
  release();
  await opening;
  expect(jest.mocked(performanceAudio.setScoreSampleCount).mock.calls).toEqual([[36], [28]]);
  expect(performanceAudio.scheduleScoreNotes).not.toHaveBeenCalled();
  expect(performanceAudio.guitarString).not.toHaveBeenCalled();
});

test.each([24, 25, 28])("a downbeat with %i different samples fits the score cache as a unit", async count => {
  performanceAudio.scoreSchedulingSupported = true;
  performanceAudio.multiTrackScoreSupported = true;
  performanceAudio.extendedScoreQueue = true;
  const parts = Array.from({ length: Math.ceil(count / 6) }, (_, fret) =>
    score(Array.from({ length: Math.min(6, count - fret * 6) }, (_, string) => ({
      string, tick: 0, duration: 12, fret
    }))));
  expect(transport.replaceTab({ ...parts[0], tracks: parts.slice(1) })).toBe(true);
  await transport.play();
  const events = jest.mocked(performanceAudio.scheduleScoreNotes).mock.calls.flatMap(call => call[2]);
  expect(new Set(events.map(e => e.key)).size).toBe(count);
  expect(events.map(e => e.atMs)).toEqual(Array(count).fill(0));
  expect(performanceAudio.guitarString).not.toHaveBeenCalled();
});

test("dense downbeats stay together across cache replacement after a muted pickup", async () => {
  performanceAudio.scoreSchedulingSupported = true;
  performanceAudio.multiTrackScoreSupported = true;
  performanceAudio.extendedScoreQueue = true;
  const tracks = Array.from({ length: 7 }, (_, fret) =>
    score(Array.from({ length: 16 }, (_, n) => ({
      string: n % 4, tick: (1 + Math.floor(n / 4)) * 24, duration: 12, fret: fret + 7 * (Math.floor(n / 4) % 2)
    }))));
  const pickup = score([{ string: 0, tick: 0, duration: 6, fret: 0 }]);
  expect(transport.replaceTab({ ...pickup, muted: true, tempo: 120, tracks })).toBe(true);
  const start = performance.now();
  const times: number[] = [];
  jest.mocked(performanceAudio.scheduleScoreNotes).mockImplementation((_id, elapsed, batch) => {
    const epoch = performance.now() - start - elapsed;
    times.push(...batch.map(event => epoch + event.atMs));
  });
  await transport.play();
  expect(times).toHaveLength(28);
  await jest.advanceTimersByTimeAsync(2150);
  const events = jest.mocked(performanceAudio.scheduleScoreNotes).mock.calls.flatMap(call => call[2]);
  expect(events).toHaveLength(112);
  for (const time of [500, 1000, 1500, 2000])
    expect(new Set(events.filter((_, i) => times[i] === time).map(e => e.key)).size).toBe(28);
  expect(performanceAudio.guitarString).not.toHaveBeenCalled();
});

test.each([8, 24])("solo on the last of %i tracks queues every opening string before Play returns", async count => {
  performanceAudio.scoreSchedulingSupported = true;
  performanceAudio.multiTrackScoreSupported = true;
  performanceAudio.extendedScoreQueue = true;
  const parts = Array.from({ length: count }, (_, i) => ({
    ...score(Array.from({ length: 12 }, (_, n) => ({
      string: n % 6, tick: n < 6 ? 0 : 24, duration: 12, fret: i % 12
    }))),
    solo: i === count - 1
  }));
  expect(transport.replaceTab({ ...parts[0], tempo: 120, tracks: parts.slice(1) })).toBe(true);
  await transport.play();
  const schedule = jest.mocked(performanceAudio.scheduleScoreNotes);
  const events = schedule.mock.calls.flatMap(call => call[2]);
  expect(events.map(e => e.atMs)).toEqual([...Array(6).fill(0), ...Array(6).fill(500)]);
  expect(events.slice(0, 6).map(e => e.string)).toEqual(
    Array.from({ length: 6 }, (_, i) => 1 + 6 * (count - 1) + i)
  );
  expect(performanceAudio.guitarString).not.toHaveBeenCalled();
  await jest.advanceTimersByTimeAsync(600);
  expect(transport.getPlaybackPosition()).toBeCloseTo(28.8);
  expect(schedule.mock.calls.flatMap(call => call[2])).toEqual(events);
});

test.each([false, true])("unmuting during preparation respects the final mix on the first downbeat (rapid solo changes %s)", async solo => {
  performanceAudio.scoreSchedulingSupported = true;
  performanceAudio.multiTrackScoreSupported = true;
  performanceAudio.extendedScoreQueue = true;
  const part = (fret: number) => score([{ string: 0, tick: 0, duration: 6, fret }]);
  transport.replaceTab({ ...part(0), tracks: [{ ...part(3), muted: true }] });
  let ready!: () => void;
  jest.mocked(warmGuitar).mockImplementationOnce(() => new Promise(resolve => { ready = resolve; }));
  const opening = transport.play();
  transport.toggleTrackMix(1, "muted");
  if (solo) {
    transport.toggleTrackMix(0, "solo");
    transport.toggleTrackMix(1, "solo");
    transport.toggleTrackMix(0, "solo");
  }
  ready();
  await opening;
  const events = jest.mocked(performanceAudio.scheduleScoreNotes).mock.calls.flatMap(call => call[2]);
  expect(events.map(e => [e.string, e.atMs])).toEqual(solo ? [[7, 0]] : [[0, 0], [7, 0]]);
  expect(performanceAudio.guitarString).not.toHaveBeenCalled();
});

test("a part enabled during the count-in is ready on the downbeat", async () => {
  performanceAudio.scoreSchedulingSupported = true;
  performanceAudio.multiTrackScoreSupported = true;
  performanceAudio.extendedScoreQueue = true;
  const part = (fret: number) => score([{ string: 0, tick: 0, duration: 6, fret }]);
  transport.replaceTab({ ...part(0), tempo: 120, tracks: [{ ...part(3), muted: true }] });
  transport.setPractice({ ...defaultTabPractice(), countInBars: 1 });
  await transport.play();
  await jest.advanceTimersByTimeAsync(500);
  transport.toggleTrackMix(1, "muted");
  await jest.advanceTimersByTimeAsync(1500);
  expect(transport.getSnapshot().status).toBe("playing");
  const events = jest.mocked(performanceAudio.scheduleScoreNotes).mock.calls.flatMap(call => call[2]);
  expect(events.map(e => [e.string, e.atMs])).toEqual([[0, 0], [7, 0]]);
  expect(performanceAudio.guitarString).not.toHaveBeenCalled();
});

test.each([8, 16])("all %i six-string tracks play without missing or double attacks across queue refills", async count => {
  performanceAudio.scoreSchedulingSupported = true;
  performanceAudio.multiTrackScoreSupported = true;
  performanceAudio.extendedScoreQueue = true;
  const part = (fret: number) => score(Array.from({ length: 96 }, (_, n) => ({
    string: n % 6, tick: Math.floor(n / 6) * 6, duration: 3, fret
  })));
  const tracks = Array.from({ length: count - 1 }, (_, i) => part((i + 1) % 4));
  expect(transport.replaceTab({ ...part(0), tempo: 120, tracks })).toBe(true);
  await transport.play();
  const clock = transport.getPlaybackMotion(96)!.clock;
  await jest.advanceTimersByTimeAsync(1950);
  expect(transport.getPlaybackMotion(96)!.clock).toBe(clock);
  expect(transport.getPlaybackPosition()).toBeCloseTo(93.6);
  const events = jest.mocked(performanceAudio.scheduleScoreNotes).mock.calls.flatMap(call => call[2]);
  expect(events).toHaveLength(96 * count);
  const slots = Array.from({ length: count * 6 }, (_, i) => i < 6 ? i : i + 1);
  for (let i = 0; i < 16; i++)
    expect(events.filter(e => e.atMs === i * 125).map(e => e.string)).toEqual(slots);
  expect(performanceAudio.guitarString).not.toHaveBeenCalled();
});

test.each([10, 11, 16, 21])("queues two full chords on %i tracks before a 200 ms JS stall", async count => {
  performanceAudio.scoreSchedulingSupported = true;
  performanceAudio.multiTrackScoreSupported = true;
  performanceAudio.extendedScoreQueue = true;
  let clock = 0;
  jest.spyOn(timerClock(), "now").mockImplementation(() => clock);
  const part = () => score(Array.from({ length: 12 }, (_, n) => ({
    string: n % 6, tick: Math.floor(n / 6) * 6, duration: 3, fret: 0
  })));
  transport.replaceTab({ ...part(), tempo: 120, tracks: Array.from({ length: count - 1 }, part) });
  await transport.play();
  clock = 200;
  await jest.advanceTimersByTimeAsync(30);
  const events = jest.mocked(performanceAudio.scheduleScoreNotes).mock.calls.flatMap(call => call[2]);
  const slots = Array.from({ length: count * 6 }, (_, i) => i < 6 ? i : i + 1);
  expect(events.filter(e => e.atMs === 0).map(e => e.string)).toEqual(slots);
  expect(events.filter(e => e.atMs === 125).map(e => e.string)).toEqual(slots);
  expect(performanceAudio.guitarString).not.toHaveBeenCalled();
});

test("dense mix keeps one clock as the native cache rolls over", async () => {
  performanceAudio.scoreSchedulingSupported = true;
  performanceAudio.multiTrackScoreSupported = true;
  performanceAudio.extendedScoreQueue = true;
  const part = (string: number) => score(Array.from({ length: 128 }, (_, i) => ({
    string, tick: i * 6, duration: 3, fret: i % 16
  })));
  expect(transport.replaceTab({ ...part(0), tempo: 150, tracks: [part(1), part(2), part(3)] })).toBe(true);
  jest.mocked(warmGuitar).mockImplementation(() => new Promise(resolve => setTimeout(resolve, 18)));
  const opening = transport.play();
  await jest.advanceTimersByTimeAsync(226);
  await opening;
  const clock = transport.getPlaybackMotion(768)?.clock;
  expect(clock).toBeDefined();
  await jest.advanceTimersByTimeAsync(12000);
  const scheduled = jest.mocked(performanceAudio.scheduleScoreNotes).mock.calls.flatMap(call => call[2]);
  expect(performanceAudio.cancelScoreNotes).not.toHaveBeenCalled();
  expect(performanceAudio.guitarString).not.toHaveBeenCalled();
  expect(transport.getPlaybackMotion(768)?.clock).toBe(clock);
  expect(transport.getPlaybackPosition()).toBeCloseTo(720.6);
  expect(scheduled.length).toBeGreaterThanOrEqual(484);
  expect(jest.mocked(warmGuitar).mock.calls.length).toBeLessThanOrEqual(512);
});

test.each([30, 160])("a sample delayed by %i ms never pauses neighbouring voices or replays stale notes", async delay => {
  performanceAudio.scoreSchedulingSupported = true;
  performanceAudio.extendedScoreQueue = true;
  const notes = [
    { tick: 0, string: 0, fret: 0, duration: 6 },
    { tick: 198, string: 0, fret: 0, duration: 6 },
    { tick: 198, string: 1, fret: 2, duration: 6 },
    { tick: 204, string: 1, fret: 0, duration: 6 }
  ];
  transport.replaceTab({ ...score(notes), tempo: 120 });
  let finish!: () => void;
  jest.mocked(warmGuitar).mockImplementation(([pitch]) =>
    pitch === 47 ? new Promise(resolve => { finish=resolve; }) : Promise.resolve()
  );
  await transport.play();
  const clock = transport.getPlaybackMotion(288)?.clock;
  await jest.advanceTimersByTimeAsync(4125 + delay);
  expect(transport.getPlaybackMotion(288)?.clock).toBe(clock);
  expect(performanceAudio.cancelScoreNotes).not.toHaveBeenCalled();
  expect(performanceAudio.guitarString).toHaveBeenCalledWith("440:40:string0",0);
  finish();
  await jest.advanceTimersByTimeAsync(60);
  const attacks = jest.mocked(performanceAudio.guitarString).mock.calls.map(call=>call[0]);
  expect(attacks.filter(key=>key === "440:47:string1")).toHaveLength(delay===30 ? 1 : 0);
});

test.each([false, true])("a pending chord cannot starve the next independent track (ready before deadline: %s)", async ready => {
  performanceAudio.scoreSchedulingSupported = true;
  performanceAudio.multiTrackScoreSupported = true;
  performanceAudio.extendedScoreQueue = true;
  let clock = 0;
  jest.spyOn(timerClock(), "now").mockImplementation(() => clock);
  let finish!: () => void;
  jest.mocked(warmGuitar).mockImplementation(([pitch]) =>
    pitch === 47 ? new Promise(resolve => { finish = resolve; }) : Promise.resolve()
  );
  const primary = score([
    { tick: 0, string: 0, fret: 0, duration: 6 },
    { tick: 198, string: 0, fret: 0, duration: 6 },
    { tick: 198, string: 1, fret: 2, duration: 6 },
    { tick: 207, string: 0, fret: 0, duration: 3 }
  ]);
  const other = score([0, 204, 210].map(tick => ({ tick, string: 2, fret: 0, duration: 3 })));
  transport.replaceTab({ ...primary, tempo: 120, tracks: [other] });
  await transport.play();
  clock = 3900;
  await jest.advanceTimersByTimeAsync(60);
  expect(finish).toBeDefined();
  const attacks = () => jest.mocked(performanceAudio.scheduleScoreNotes).mock.calls.flatMap(call => call[2]);
  expect(attacks().filter(e => e.atMs === 4125)).toHaveLength(0);
  expect(attacks().filter(e => e.string === 0).map(e => e.atMs)).toEqual([0]);
  if (ready) {
    finish();
    await jest.advanceTimersByTimeAsync(60);
  }
  clock = 4500;
  await jest.advanceTimersByTimeAsync(60);
  if (!ready) finish();
  await jest.advanceTimersByTimeAsync(60);
  expect(attacks().filter(e => e.string === 9).map(e => e.atMs)).toEqual([0, 4250, 4375]);
  expect(attacks().filter(e => e.atMs === 4125)).toHaveLength(ready ? 2 : 0);
  expect(attacks().filter(e => e.string === 0).map(e => e.atMs)).toEqual(ready ? [0, 4125, 4312.5] : [0]);
  expect(performanceAudio.guitarString).not.toHaveBeenCalled();
});

test.each([73, 157])("queues every attack through repeated screen stalls on four parts at %i BPM", async tempo => {
  performanceAudio.scoreSchedulingSupported = true;
  performanceAudio.multiTrackScoreSupported = true;
  performanceAudio.extendedScoreQueue = true;
  let clock = 0;
  jest.spyOn(timerClock(), "now").mockImplementation(() => clock);
  const part = (string: number) => score(Array.from({ length: 1024 }, (_, i) => ({
    string, tick: i * 6, duration: 3, fret: i % 16
  })));
  transport.replaceTab({ ...part(0), tempo, tracks: [part(1), part(2), part(3)] });
  await transport.play();
  const duration = 1024 * 15000 / tempo;
  for (let i = 0; clock < duration; i++) {
    await jest.advanceTimersByTimeAsync(26);
    clock += i % 30 === 20 ? 1200 : 80;
  }
  const scheduled = jest.mocked(performanceAudio.scheduleScoreNotes).mock.calls.flatMap(call => call[2]);
  expect(scheduled).toHaveLength(4096);
  expect(performanceAudio.cancelScoreNotes).not.toHaveBeenCalled();
  expect(new Set(scheduled.map(e => e.string + "/" + e.atMs)).size).toBe(4096);
});

test("a dense changing chord stays queued while sample preparation takes most of a subdivision", async () => {
  performanceAudio.scoreSchedulingSupported = true;
  performanceAudio.extendedScoreQueue = true;
  const notes = Array.from({ length: 128 }, (_, i) =>
    [0, 1, 2, 3].map(string => ({
      string, tick: i * 6, duration: 6, fret: i % 14
    }))
  ).flat();
  transport.replaceTab({ ...emptyTablature(120), version: 3, notes });
  jest.mocked(warmGuitar).mockImplementation(async () => {
    await new Promise<void>(resolve => setTimeout(resolve, 80));
  });
  const started = transport.play();
  await jest.advanceTimersByTimeAsync(2000);
  await started;
  await jest.advanceTimersByTimeAsync(17000);
  const events = jest.mocked(performanceAudio.scheduleScoreNotes).mock.calls.flatMap(call => call[2]);
  expect(events).toHaveLength(notes.length);
  expect(performanceAudio.guitarString).not.toHaveBeenCalled();
  expect(events.map(event => event.atMs)).toEqual(notes.map(note => note.tick * 125 / 6));
});
