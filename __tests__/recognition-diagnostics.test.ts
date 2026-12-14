import { Dirs, FileSystem } from "react-native-file-access";
import { recordedGuitarScore } from "../src/components/recorded-guitar-tablature";
import {
  beginRecognitionDiagnostics,
  RECOGNITION_DIAGNOSTIC_MARKER
} from "../src/components/recognition-diagnostics";

jest.mock("react-native-file-access", () => ({
  Dirs: { DocumentDir: "/documents" },
  FileSystem: {
    exists: jest.fn(),
    mkdir: jest.fn(),
    unlink: jest.fn(),
    writeFile: jest.fn()
  }
}));

beforeEach(() => {
  delete (
    globalThis as typeof globalThis & {
      __FREETUNE_DIAGNOSTIC_BUNDLE__?: string;
    }
  ).__FREETUNE_DIAGNOSTIC_BUNDLE__;
  jest.clearAllMocks();
  jest.mocked(FileSystem.mkdir).mockResolvedValue(undefined as never);
  jest.mocked(FileSystem.unlink).mockResolvedValue(undefined);
  jest.mocked(FileSystem.writeFile).mockResolvedValue(undefined);
});

afterEach(() => {
  delete (
    globalThis as typeof globalThis & {
      __FREETUNE_DIAGNOSTIC_BUNDLE__?: string;
    }
  ).__FREETUNE_DIAGNOSTIC_BUNDLE__;
});

test("a diagnostic preview arms itself once in a fresh installed container", async () => {
  const token = "a".repeat(64);
  (
    globalThis as typeof globalThis & {
      __FREETUNE_DIAGNOSTIC_BUNDLE__?: string;
    }
  ).__FREETUNE_DIAGNOSTIC_BUNDLE__ = token;
  const files = new Set<string>();
  jest
    .mocked(FileSystem.exists)
    .mockImplementation(async (path) => files.has(path));
  jest.mocked(FileSystem.mkdir).mockImplementation(async (path) => {
    files.add(path);
    return undefined as never;
  });
  jest.mocked(FileSystem.writeFile).mockImplementation(async (path) => {
    files.add(path);
  });
  const run = await beginRecognitionDiagnostics();
  expect(run).toBeDefined();
  run!.trace("native", {});
  await run!.finish("complete");
  expect(await beginRecognitionDiagnostics()).toBeUndefined();
  expect(FileSystem.unlink).not.toHaveBeenCalled();
  const manifest = jest
    .mocked(FileSystem.writeFile)
    .mock.calls.find(([path]) => path.endsWith("/manifest.json"));
  expect(JSON.parse(manifest![1])).toMatchObject({
    diagnosticBundle: token,
    status: "complete"
  });
});

test("normal imports do not create diagnostic files", async () => {
  jest.mocked(FileSystem.exists).mockResolvedValue(false);
  expect(await beginRecognitionDiagnostics()).toBeUndefined();
  expect(FileSystem.mkdir).not.toHaveBeenCalled();
  expect(FileSystem.writeFile).not.toHaveBeenCalled();
});

test("observing score stages preserves recognition and captures written durations", () => {
  const raw = {
    tempo: 120,
    rhythmGrid: {
      bars: [{ numerator: 4, denominator: 4, beats: [0, 0.5, 1, 1.5, 2] }]
    },
    noteEventsVersion: 1,
    noteEvents: [0.1, 0.6, 1.1].map((start, i) => ({
      start,
      end: start + 0.2,
      midi: 52 + i,
      noteEvidence: 0.9,
      onsetEvidence: 0.9
    }))
  };
  const stages: { stage: string; value: unknown }[] = [];
  const baseline = recordedGuitarScore(raw, 2, []);
  const observed = recordedGuitarScore(
    raw,
    2,
    [],
    undefined,
    (stage, value) => {
      stages.push({ stage, value: JSON.parse(JSON.stringify(value ?? null)) });
    }
  );
  expect(observed).toEqual(baseline);
  expect(stages.map(({ stage }) => stage)).toEqual([
    "sources",
    "accepted-events",
    "rhythm",
    "playable-events",
    "groups",
    "articulation",
    "durations-and-voices",
    "final-tablature"
  ]);
  expect(stages.at(-1)?.value).toEqual(observed);
  expect(stages.find(({ stage }) => stage === "groups")?.value).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        attack: expect.arrayContaining([
          expect.objectContaining({
            attackSeconds: 0.1,
            soundingSeconds: expect.closeTo(0.2, 6)
          })
        ])
      })
    ])
  );
});

test("one-run diagnostics snapshot each stage before later mutation", async () => {
  let armed = true;
  jest
    .mocked(FileSystem.exists)
    .mockImplementation(async (path) =>
      path.endsWith(RECOGNITION_DIAGNOSTIC_MARKER) ? armed : true
    );
  jest.mocked(FileSystem.unlink).mockImplementation(async () => {
    armed = false;
  });
  const run = (await beginRecognitionDiagnostics())!;
  const events = [{ midi: 43 }];
  run.trace("native", { noteEvents: events });
  events.push({ midi: 67 });
  run.trace("groups", events);
  const path = await run.finish("complete");
  expect(path.startsWith(`${Dirs.DocumentDir}/recognition-diagnostics/`)).toBe(
    true
  );
  const writes = jest.mocked(FileSystem.writeFile).mock.calls;
  expect(JSON.parse(writes[0][1])).toEqual({ noteEvents: [{ midi: 43 }] });
  expect(JSON.parse(writes[1][1])).toEqual([{ midi: 43 }, { midi: 67 }]);
  expect(JSON.parse(writes[2][1])).toMatchObject({
    status: "complete",
    errors: []
  });
  expect(await beginRecognitionDiagnostics()).toBeUndefined();
});

test("failed diagnostic writes are recorded without aborting the import", async () => {
  jest.mocked(FileSystem.exists).mockResolvedValue(true);
  jest
    .mocked(FileSystem.writeFile)
    .mockRejectedValueOnce(new Error("disk full"));
  const run = (await beginRecognitionDiagnostics())!;
  run.trace("native", {});
  await run.finish("failed");
  const manifest = JSON.parse(
    jest.mocked(FileSystem.writeFile).mock.calls.at(-1)![1]
  );
  expect(manifest).toMatchObject({
    status: "failed",
    errors: ["000-native.json"]
  });
});
