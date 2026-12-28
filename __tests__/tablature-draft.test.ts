import type { SQLTransaction } from "react-native-sqlite-2";
import { db } from "../src/components/database";
import {
  DraftBaseline,
  readTablatureDraft,
  TablatureDraft,
  writeTablatureDraft
} from "../src/components/tablature-draft";
import {
  emptyTablature,
  normalizeTablature
} from "../src/components/tablature";
import { defaultTabPractice } from "../src/components/tablature-practice";

jest.mock("../src/components/database", () => ({
  db: { transaction: jest.fn() }
}));

let rows: Map<string, string>;
let autoCommit: boolean;
let insertStatements: number;
let insertedKeys: string[];
let deletedKeys: string[];
let readPageSizes: number[];
let commits: Array<{ commit: () => void; fail: () => void }>;
const draft = (fret = 3): TablatureDraft => ({
  version: 1,
  tab: {
    version: 1,
    tempo: 90,
    beatsPerBar: 4,
    notes: [{ string: 0, fret, tick: 0 }]
  },
  savedTab: emptyTablature(),
  song: { id: 7, title: "My riff 🎸" }
});
const canonical = (value: TablatureDraft): TablatureDraft => ({
  ...value,
  tab: normalizeTablature(value.tab)!,
  savedTab: normalizeTablature(value.savedTab)!,
  song: value.song && { ...value.song }
});
const tick = async () => {
  for (let index = 0; index < 6; index++) await Promise.resolve();
};

beforeEach(async () => {
  rows = new Map();
  autoCommit = true;
  insertStatements = 0;
  insertedKeys = [];
  deletedKeys = [];
  readPageSizes = [];
  commits = [];
  jest.mocked(db.transaction).mockReset();
  jest.mocked(db.transaction).mockImplementation((body, error, success) => {
    const transactionRows = new Map(rows);
    const tx: SQLTransaction = {
      executeSql: (sql, args = [], callback) => {
        let result: Array<{ key: string; value: string | null }> = [];
        if (sql.startsWith("SELECT")) {
          result = [...transactionRows.entries()]
            .filter(
              ([key]) =>
                key.toLowerCase() >= String(args[1]).toLowerCase() &&
                key.toLowerCase() < String(args[2]) &&
                key !== args[3]
            )
            .sort(([left], [right]) => (left < right ? -1 : 1))
            .slice(0, Number(args.at(-1)))
            .map(([key, value]) => ({
              key,
              value: Buffer.byteLength(value) <= Number(args[0]) ? value : null
            }));
          readPageSizes.push(result.length);
        } else if (sql.startsWith("DELETE")) {
          const keys = sql.includes("key IN")
            ? args.map(String)
            : [...transactionRows.keys()].filter((key) =>
                key.startsWith("tablature-draft:")
              );
          for (const key of keys) {
            if (transactionRows.delete(key)) deletedKeys.push(key);
          }
        } else if (sql.startsWith("INSERT")) {
          insertStatements++;
          for (let index = 0; index < args.length; index += 2) {
            const key = String(args[index]);
            insertedKeys.push(key);
            transactionRows.set(key, String(args[index + 1]));
          }
        }
        callback?.(tx, {
          insertId: 0,
          rowsAffected: 1,
          rows: {
            length: result.length,
            item: (index: number) => result[index]
          }
        });
      }
    };
    try {
      body(tx);
      const control = {
        commit: () => {
          rows = transactionRows;
          success?.();
        },
        fail: () => error?.(Object.assign(new Error("disk full"), { code: 1 }))
      };
      if (autoCommit) control.commit();
      else commits.push(control);
    } catch (reason) {
      error?.(Object.assign(reason as Error, { code: 1 }));
    }
  });
  await readTablatureDraft();
  readPageSizes = [];
});

test("clearing an already empty draft does not open a write transaction", async () => {
  const before = jest.mocked(db.transaction).mock.calls.length;
  await writeTablatureDraft(null);
  expect(db.transaction).toHaveBeenCalledTimes(before);
});

test("restores a canonical document and its saved baseline without changing song settings", async () => {
  rows.set("song:7:0", "keep song preferences");
  await expect(readTablatureDraft()).resolves.toBeNull();
  const value = draft();
  await writeTablatureDraft(value);
  await expect(readTablatureDraft()).resolves.toEqual(canonical(value));
  expect(rows.get("song:7:0")).toBe("keep song preferences");
  await writeTablatureDraft(null);
  await expect(readTablatureDraft()).resolves.toBeNull();
  expect(rows.get("song:7:0")).toBe("keep song preferences");
});

test("practice settings survive draft storage while older drafts remain readable", async () => {
  const practice = {
    ...defaultTabPractice(),
    metronome: true,
    countInBars: 2 as const,
    trainer: {
      enabled: true,
      startBpm: 55,
      targetBpm: 90,
      stepBpm: 5,
      repeats: 4
    }
  };
  const value = { ...draft(), practice };
  await writeTablatureDraft(value);
  expect(await readTablatureDraft()).toEqual(canonical(value));
  await writeTablatureDraft(draft());
  expect((await readTablatureDraft())?.practice).toBeUndefined();
});

test("existing legacy song titles do not prevent autosaving musical edits", async () => {
  const value: TablatureDraft = {
    ...draft(),
    song: { id: 7, title: "Старая песня 🎸 ".repeat(100) }
  };
  expect(value.song!.title.length).toBeGreaterThan(1000);
  await writeTablatureDraft(value);
  await expect(readTablatureDraft()).resolves.toEqual(canonical(value));
});

test("a long four-track draft preserves both scores and writes only edited fragments", async () => {
  const part = {
    ...draft().tab,
    notes: Array.from({ length: 4096 }, (_, tick) => ({
      string: tick % 6,
      fret: tick % 25,
      tick,
      duration: 1,
      velocity: 90
    }))
  };
  const savedTab = { ...part, tracks: [part, part, part] };
  const tab = { ...savedTab, tempo: 95 };
  const value = { ...draft(), tab, savedTab };
  await writeTablatureDraft(value);
  const chunks = rows.size - 1;
  expect(chunks).toBeGreaterThan(16);
  expect(insertStatements).toBe(Math.ceil((chunks + 1) / 4));
  await expect(readTablatureDraft()).resolves.toEqual(canonical(value));
  expect(readPageSizes.length).toBeGreaterThan(1);
  expect(Math.max(...readPageSizes)).toBeLessThanOrEqual(8);
  expect(readPageSizes.reduce((count, size) => count + size, 0)).toBe(
    chunks + 1
  );
  const edit = { ...value, tab: { ...tab, tempo: 96 } };
  insertedKeys = [];
  deletedKeys = [];
  await writeTablatureDraft(canonical(edit), {});
  expect(insertedKeys).toHaveLength(4);
  expect(deletedKeys).toEqual([]);
  await expect(readTablatureDraft()).resolves.toEqual(canonical(edit));

  // Removing a note shifts every subsequent byte, including all the
  // untouched tracks and the saved score. Only its row and metadata change.
  const removed = {
    ...edit,
    tab: { ...edit.tab, notes: tab.notes.filter((_, i) => i !== 1400) }
  };
  for (const document of [removed, edit]) {
    insertedKeys = [];
    await writeTablatureDraft(canonical(document), {});
    expect(insertedKeys).toHaveLength(2);
    expect(insertedKeys).toContain("tablature-draft:meta");
    expect(deletedKeys).toEqual([]);
    await expect(readTablatureDraft()).resolves.toEqual(canonical(document));
  }

  autoCommit = false;
  const undo = writeTablatureDraft(value);
  const failed = expect(undo).rejects.toThrow("disk full");
  await tick();
  commits.shift()!.fail();
  await failed;
  autoCommit = true;
  insertedKeys = [];
  await writeTablatureDraft(value);
  expect(insertedKeys).toHaveLength(4);
  await expect(readTablatureDraft()).resolves.toEqual(canonical(value));

  deletedKeys = [];
  await writeTablatureDraft(draft());
  expect(deletedKeys).toHaveLength(chunks - 1);
  expect(rows.size).toBe(2);
  await expect(readTablatureDraft()).resolves.toEqual(canonical(draft()));
});

test("editor autosaves reuse only the matching baseline and preserve the draft format", async () => {
  const baseline: DraftBaseline = {};
  const savedTab = normalizeTablature(draft(2).tab)!;
  const original = { ...draft(), savedTab, tab: savedTab };
  await writeTablatureDraft(original, baseline);
  const first = baseline.current;
  expect(first?.score).toBe(savedTab);
  const edit = {
    ...original,
    tab: normalizeTablature(draft(6).tab)!,
    practice: defaultTabPractice()
  };
  await writeTablatureDraft(edit, baseline);
  expect(baseline.current).toBe(first);
  await expect(readTablatureDraft()).resolves.toEqual(canonical(edit));
  insertedKeys = [];
  await writeTablatureDraft(edit);
  expect(insertedKeys).toEqual([]);
  const next = { ...edit, savedTab: edit.tab, song: { id: 8, title: "New" } };
  await writeTablatureDraft(next, baseline);
  expect(baseline.current?.score).toBe(edit.tab);
  await expect(readTablatureDraft()).resolves.toEqual(canonical(next));
});

test("takes an immutable snapshot before a pending database write", async () => {
  autoCommit = false;
  const value = draft();
  const expected = canonical(value);
  const writing = writeTablatureDraft(value);
  value.tab.notes[0].fret = 19;
  value.song!.title = "Later title";
  await tick();
  expect(rows.size).toBe(0);
  expect(commits).toHaveLength(1);
  commits.shift()!.commit();
  await writing;
  autoCommit = true;
  await expect(readTablatureDraft()).resolves.toEqual(expected);
});

test("a late old save cannot overwrite a newer save or clear, and failure does not block the queue", async () => {
  autoCommit = false;
  const first = writeTablatureDraft(draft(3));
  const second = writeTablatureDraft(draft(7));
  const failed = expect(second).rejects.toThrow("disk full");
  const clear = writeTablatureDraft(null);
  await tick();
  expect(commits).toHaveLength(1);
  commits.shift()!.commit();
  await first;
  await tick();
  expect(commits).toHaveLength(1);
  commits.shift()!.fail();
  await failed;
  await tick();
  expect(commits).toHaveLength(1);
  commits.shift()!.commit();
  await clear;
  autoCommit = true;
  await expect(readTablatureDraft()).resolves.toBeNull();
});

test("a restore waits for an already requested write to commit", async () => {
  autoCommit = false;
  const writing = writeTablatureDraft(draft());
  const reading = readTablatureDraft();
  await tick();
  expect(commits).toHaveLength(1);
  commits.shift()!.commit();
  await writing;
  await tick();
  expect(commits).toHaveLength(1);
  commits.shift()!.commit();
  await expect(reading).resolves.toEqual(canonical(draft()));
});

test("a score at the bar and note limits survives bounded chunk storage", async () => {
  const tab = {
    ...emptyTablature(),
    barCount: 256,
    notes: Array.from({ length: 8192 }, (_, index) => ({
      string: index % 6,
      fret: index % 25,
      tick: index * 3,
      duration: 3
    }))
  };
  expect(normalizeTablature(tab)?.notes).toHaveLength(8192);
  const value: TablatureDraft = {
    version: 1,
    tab,
    savedTab: tab,
    song: { id: 7, title: "🎸".repeat(500) }
  };
  await writeTablatureDraft(value);
  const chunks = [...rows.entries()].filter(([key]) => /:\d+$/.test(key));
  insertedKeys = [];
  await writeTablatureDraft(value, {});
  expect(insertedKeys).toEqual([]);
  expect(chunks.length).toBeGreaterThan(1);
  expect(chunks.every(([, chunk]) => chunk.length <= 65536)).toBe(true);
  expect(
    chunks.every(
      ([, chunk]) =>
        !/^[\uDC00-\uDFFF]/.test(chunk) && !/[\uD800-\uDBFF]$/.test(chunk)
    )
  ).toBe(true);
  const restored = await readTablatureDraft();
  expect(restored).toEqual(canonical(value));
  expect(restored!.tab).toBe(restored!.savedTab);
});

test("restoring a track edit shares matching events but keeps distinct techniques and rests", async () => {
  const part = {
    ...emptyTablature(),
    version: 3 as const,
    grid: [{ tick: 0, numerator: 4, denominator: 4 as const, beats: [0, 0.5, 1, 1.5, 2] }],
    notes: [{ string: 0, fret: 3, tick: 0, duration: 12, techniques: ["vibrato" as const] }],
    rests: [{ tick: 24, duration: 12 }]
  };
  const savedTab = { ...part, tracks: [part, part, part] };
  const value = {
    ...draft(),
    song: { id: 1, title: "界".repeat(70000) },
    savedTab,
    tab: {
      ...part,
      tracks: [
        { ...part, notes: [{ ...part.notes[0], techniques: ["letRing" as const] }] },
        part,
        { ...part, rests: [{ tick: 48, duration: 12 }] }
      ]
    }
  };
  await writeTablatureDraft(value);
  const restored = (await readTablatureDraft())!;
  expect(restored).toEqual(canonical(value));
  const { tab, savedTab: original } = restored;
  expect(tab.grid).toBe(original.grid);
  expect(tab.notes).toBe(original.notes);
  expect(tab.tracks![0].notes).not.toBe(original.tracks![0].notes);
  expect(tab.tracks![1].notes).toBe(original.tracks![1].notes);
  expect(tab.tracks![2].rests).not.toBe(original.tracks![2].rests);
});

test("large legacy drafts accept reordered fields and reject a damaged second score", async () => {
  const value = draft();
  value.song!.title = "界".repeat(70000);
  const install = (text: string) => {
    rows.clear();
    rows.set("tablature-draft:0", text.slice(0, 65536));
    rows.set("tablature-draft:1", text.slice(65536));
    rows.set("tablature-draft:meta", JSON.stringify({ version: 1, length: text.length, parts: 2 }));
  };
  const { song, ...scores } = canonical(value);
  install(JSON.stringify({ song, ...scores }));
  await expect(readTablatureDraft()).resolves.toEqual(canonical(value));
  install(JSON.stringify({ ...value, savedTab: { ...value.savedTab, tempo: -1 } }));
  await expect(readTablatureDraft()).rejects.toThrow("TabDraftInvalid");
});

test.each([
  (data: Map<string, string>) => data.delete("tablature-draft:meta"),
  (data: Map<string, string>) => data.delete("tablature-draft:0"),
  (data: Map<string, string>) => data.set("tablature-draft:meta", "{}"),
  (data: Map<string, string>) => data.set("tablature-draft:extra", "stale"),
  (data: Map<string, string>) => data.set("TABLATURE-DRAFT:0", "stale"),
  (data: Map<string, string>) =>
    data.set("tablature-draft:0", "x".repeat(65537)),
  (data: Map<string, string>) => {
    const header = JSON.parse(data.get("tablature-draft:meta")!);
    data.set(
      "tablature-draft:meta",
      JSON.stringify({ ...header, parts: 1025 })
    );
  }
])(
  "rejects incomplete or oversized stored drafts without deleting them (%#)",
  async (damage) => {
    await writeTablatureDraft(draft());
    damage(rows);
    const damaged = [...rows.entries()];
    await expect(readTablatureDraft()).rejects.toThrow("TabDraftInvalid");
    expect([...rows.entries()]).toEqual(damaged);
  }
);

test.each([
  { version: 2 },
  { savedTab: {} },
  { song: { id: 0, title: "Riff" } },
  { song: { id: 7, title: " " } },
  { song: { id: 7, title: "x".repeat(1048577) } },
  { song: undefined }
])(
  "invalid new draft never replaces the recoverable version (%#)",
  async (patch) => {
    const value = draft();
    await writeTablatureDraft(value);
    const persisted = [...rows.entries()];
    await expect(
      writeTablatureDraft({ ...value, ...patch } as TablatureDraft)
    ).rejects.toThrow("TabDraftInvalid");
    expect([...rows.entries()]).toEqual(persisted);
    await expect(readTablatureDraft()).resolves.toEqual(canonical(value));
  }
);

test.each(["tuning", "techniques", "beats"])(
  "a gap in %s cannot replace a readable draft with JSON nulls",
  async (field) => {
    const original = draft();
    await writeTablatureDraft(original);
    const persisted = [...rows.entries()];
    const edit = draft(7);
    edit.tab.version = 3;
    if (field === "tuning") {
      edit.tab.tuning = [40, 45, 50, 55, 59];
      edit.tab.tuning.length = 6;
    } else if (field === "techniques") {
      const note = edit.tab.notes[0];
      note.techniques = ["letRing"];
      note.techniques.length = 2;
    } else {
      const beats = [0, 0.5, 1, 1.5];
      beats.length = 5;
      edit.tab.grid = [{ tick: 0, numerator: 4, denominator: 4, beats }];
    }
    await expect(writeTablatureDraft(edit)).rejects.toThrow("TabDraftInvalid");
    expect([...rows.entries()]).toEqual(persisted);
    await expect(readTablatureDraft()).resolves.toEqual(canonical(original));
  }
);

test("valid JSON with corrupt musical data fails restoration without being discarded", async () => {
  await writeTablatureDraft(draft());
  const value = JSON.parse(rows.get("tablature-draft:0")!);
  value.tab.notes[0].fret = 999;
  const text = JSON.stringify(value);
  rows.set("tablature-draft:0", text);
  rows.set(
    "tablature-draft:meta",
    JSON.stringify({ version: 1, parts: 1, length: text.length })
  );
  await expect(readTablatureDraft()).rejects.toThrow("TabDraftInvalid");
  expect(rows.get("tablature-draft:0")).toBe(text);
});
