import {
  AcousticInstrument,
  prepareAcousticInstrument,
  songSampleUsage,
  strokeVariants,
  transferAcousticInstrument
} from "../src/components/acoustic-instrument";
import * as acoustic from "../src/components/acoustic-player";

const tuning = [40, 45, 50, 55, 59, 64];
const notesFor = (chord: string) =>
  acoustic.recordedChordFrets[chord].flatMap((fret, string) =>
    fret === null
      ? []
      : [
          {
            string,
            frequency: 440 * 2 ** ((tuning[string] + fret - 69) / 12)
          }
        ]
  );
const digest = (value: string) =>
  require("node:crypto").createHash("sha256").update(value).digest("hex");

beforeEach(() => jest.useFakeTimers());
afterEach(() => {
  jest.restoreAllMocks();
  jest.useRealTimers();
});

test.each([false, true])(
  "chunked instrument preserves all samples and recorded strokes, preview=%s",
  async (preview) => {
    const chords = [...Object.keys(acoustic.recordedChordFrets)].reverse();
    const frequencies = chords.map(notesFor);
    frequencies.push(frequencies[0], [{ string: 0, frequency: 70 }]);
    const spec: AcousticInstrument = {
      chords,
      frequencies,
      previewKeys: [],
      preview
    };
    const task = prepareAcousticInstrument(spec, new AbortController().signal);
    await jest.runAllTimersAsync();
    const chunks = (await task)!;
    expect(chunks.length).toBeGreaterThan(10);
    expect(chunks.every((chunk) => chunk.length <= 64 * 1024)).toBe(true);
    const expected = JSON.stringify({
      chords,
      frequencies,
      previewKeys: [],
      bank: acoustic.acousticBank(frequencies.flat(), frequencies, preview)
    });
    const received = JSON.parse(chunks.join(""));
    for (const recording of received.bank.recordings) {
      if (!preview) {
        expect(recording.down).toHaveLength(strokeVariants);
        expect(recording.up).toHaveLength(strokeVariants);
      }
      for (const stroke of [...recording.down, ...recording.up]) {
        expect(/[^A-Za-z0-9+/=]/.test(stroke.audio)).toBe(false);
        expect(Number.isFinite(stroke.level)).toBe(true);
      }
    }
    expect(received.frequencies[chords.length]).toBe(0);
    received.frequencies[chords.length] = received.frequencies[0];
    expect(digest(JSON.stringify(received))).toBe(digest(expected));
  }
);

test("repeated voicings use the first matching notes even under different names", async () => {
  const first = notesFor("Am");
  const second = notesFor("Am");
  second[0].frequency *= 2;
  const task = prepareAcousticInstrument(
    {
      chords: ["Am", "Am", "Amin", "Am", "Am"],
      frequencies: [first, second, notesFor("Am"), second, first],
      previewKeys: [],
      preview: true
    },
    new AbortController().signal
  );
  await jest.runAllTimersAsync();
  const received = JSON.parse((await task)!.join(""));
  expect(received.frequencies).toEqual([first, second, 0, 1, 0]);
});

test("native previews send only the downstroke layer without changing the bank", async () => {
  const notes = notesFor("Am");
  notes[0].frequency *= 2;
  const task = prepareAcousticInstrument(
    { chords: ["Am"], frequencies: [notes], previewKeys: ["key"], preview: true },
    new AbortController().signal
  );
  await jest.runAllTimersAsync();
  const received = JSON.parse((await task)!.join("")).bank;
  const full = acoustic.acousticBank(notes, [notes], true);
  expect(received.samples).toHaveLength(full.samples.length);
  full.samples.forEach((sample, index) => {
    expect(sample.soft.length).toBeGreaterThan(0);
    expect(received.samples[index].soft).toBeUndefined();
    expect(received.samples[index].medium === sample.medium).toBe(true);
  });
  expect(digest(JSON.stringify(received.recordings))).toBe(digest(JSON.stringify(full.recordings)));
});

test("recorded previews skip unused string layers even on a mixed page", async () => {
  const notes = notesFor("Am");
  const other = [{ string: 0, frequency: 100 }];
  for (const frequencies of [[notes], [notes, other]]) {
    const task = prepareAcousticInstrument({
      chords: frequencies.map(() => "Am"), frequencies,
      previewKeys: frequencies.map((_, i) => String(i)), preview: true
    }, new AbortController().signal);
    await jest.runAllTimersAsync();
    const bank = JSON.parse((await task)!.join("")).bank;
    expect(bank.samples.map((s: {string: number}) => s.string))
      .toEqual(frequencies.length === 1 ? [] : [0]);
    expect(digest(JSON.stringify(bank.recordings))).toBe(
      digest(JSON.stringify(acoustic.acousticBank(notes, [notes], true).recordings))
    );
  }
});

test.each([
  ["BA123456", true, false, false],
  ["D", false, true, false],
  ["X", false, true, false],
  ["U", false, false, true],
  ["DU", false, true, true],
  ["1UX", true, true, true]
] as const)("song hits %s transfer only playable layers with the full rotation", async (hits, strings, down, up) => {
  const notes = notesFor("C");
  const other = [{ string: 0, frequency: 100 }];
  const frequencies = [notes, other, notes];
  const task = prepareAcousticInstrument({
    chords: ["C", "C", "C"], frequencies,
    previewKeys: [], preview: false, usage: songSampleUsage(frequencies, () => hits.repeat(4))
  }, new AbortController().signal);
  await jest.runAllTimersAsync();
  const received = JSON.parse((await task)!.join("")).bank;
  const full = acoustic.acousticBank([...notes, ...other], [notes, other]);
  const expected = strings ? full.samples : acoustic.acousticBank(other).samples;
  expect(digest(JSON.stringify(received.samples))).toBe(digest(JSON.stringify(expected)));
  expect(received.recordings).toHaveLength(down || up ? 1 : 0);
  for (const direction of ["down", "up"] as const) {
    const used = direction === "down" ? down : up;
    expect(digest(JSON.stringify(received.recordings[0]?.[direction] ?? [])))
      .toBe(digest(JSON.stringify(used ? full.recordings[0][direction] : [])));
  }
});

test("a one-pass song loads just the rotations needed by each voicing", async () => {
  const c = notesFor("C"), am = notesFor("Am");
  const frequencies = [c, am, notesFor("C")];
  const task = prepareAcousticInstrument({
    chords: ["C", "Am", "C"], frequencies,
    previewKeys: [], preview: false,
    usage: songSampleUsage(frequencies, () => "DU", [
      { chordIndex: 0, hit: "D" },
      { chordIndex: 1, hit: "U" },
      { chordIndex: 2, hit: "X" }
    ])
  }, new AbortController().signal);
  await jest.runAllTimersAsync();
  const bank = JSON.parse((await task)!.join("")).bank;
  expect(bank.recordings.map((r: any) => [r.down.length, r.up.length]))
    .toEqual([[2, 0], [0, 1]]);
  const originals = acoustic.acousticBank([...c, ...am], [c, am]).recordings;
  expect(digest(JSON.stringify(bank.recordings))).toBe(digest(JSON.stringify([
    {...originals[0], down: originals[0].down.slice(0, 2), up: []},
    {...originals[1], down: [], up: originals[1].up.slice(0, 1)}
  ])));
});

test("closing bank preparation cancels the next voicing", async () => {
  const bank = jest.spyOn(acoustic, "acousticBank");
  const controller = new AbortController();
  const task = prepareAcousticInstrument(
    {
      chords: ["Am", "C", "G"],
      frequencies: ["Am", "C", "G"].map(notesFor),
      previewKeys: [],
      preview: false
    },
    controller.signal
  );
  expect(bank).not.toHaveBeenCalled();
  await jest.advanceTimersByTimeAsync(0);
  expect(bank).toHaveBeenCalledTimes(1);
  controller.abort();
  await expect(task).resolves.toBeUndefined();
  await jest.runAllTimersAsync();
  expect(bank).toHaveBeenCalledTimes(1);
});

test("chunk transfers preserve order and finish atomically", async () => {
  const input = ["first", 'second "quoted"', "third\nline", "fourth\\", "fifth"];
  const pending = [...input];
  const received: string[] = [];
  let completed = false;
  const runtime = {
    beginInstrument: jest.fn(),
    appendInstrument: (token: number, chunk: string) => {
      expect(token).toBe(17);
      expect(completed).toBe(false);
      expect(pending.slice(0, received.length).join("")).toBe("");
      received.push(chunk);
    },
    finishInstrument: (token: number) => {
      expect(token).toBe(17);
      expect(received).toEqual(input);
      expect(pending.join("")).toBe("");
      completed = true;
    }
  };
  const inject = (script: string) =>
    require("node:vm").runInNewContext(script, { window: runtime });
  const task = transferAcousticInstrument(
    pending,
    17,
    inject,
    new AbortController().signal
  );
  expect(received).toEqual([]);
  await jest.runAllTimersAsync();
  await task;
  expect(completed).toBe(true);
});

test("input can cancel between batches even when the full bank is ready", async () => {
  const scheduler = require("scheduler");
  const controller = new AbortController();
  const received: string[] = [];
  const task = transferAcousticInstrument(
    Array(20).fill("payload"),
    1,
    (script) => {
      received.push(script);
      if (received.length === 2)
        scheduler.unstable_scheduleCallback(
          scheduler.unstable_UserBlockingPriority,
          () => controller.abort()
        );
    },
    controller.signal
  );
  await jest.runAllTimersAsync();
  await task;
  expect(controller.signal.aborted).toBe(true);
  expect(received.filter((script) => script.includes("appendInstrument"))).toHaveLength(4);
  expect(received.some((script) => script.includes("finishInstrument"))).toBe(false);
});

test("canceling transfer drops remaining chunks and commit", async () => {
  const controller = new AbortController();
  const scripts: string[] = [];
  const task = transferAcousticInstrument(
    Array(20).fill("payload"),
    1,
    (script) => {
      scripts.push(script);
      if (script.startsWith("window.appendInstrument")) controller.abort();
    },
    controller.signal
  );
  await jest.runAllTimersAsync();
  await task;
  expect(
    scripts.filter((script) => script.includes("appendInstrument"))
  ).toHaveLength(1);
  expect(scripts.some((script) => script.includes("finishInstrument"))).toBe(
    false
  );
});
