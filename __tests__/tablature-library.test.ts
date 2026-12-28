import type { SQLResultSet, SQLTransaction } from "react-native-sqlite-2";
import { db } from "../src/components/database";
import { getAllItems } from "../src/components/database/crud";
import {
  defaultSongPreferences,
  flushPreferences,
  usePreferences
} from "../src/components/preferences";
import {
  getTablatureSong,
  listTablatureSongs,
  saveTablature,
  TAB_LIBRARY_PAGE_SIZE
} from "../src/components/tablature-library";
import {
  emptyTablature,
  legacyTablatureText,
  normalizeTablature,
  tablatureText
} from "../src/components/tablature";
import { defaultTabPractice } from "../src/components/tablature-practice";

jest.mock("../src/components/database", () => ({
  db: { transaction: jest.fn() }
}));
jest.mock("../src/components/database/crud", () => ({
  getAllItems: jest.fn()
}));

const tab = normalizeTablature({
  version: 1,
  tempo: 90,
  beatsPerBar: 4,
  notes: [
    { string: 0, fret: 0, tick: 0 },
    { string: 5, fret: 12, tick: 24 }
  ]
})!;
const changed = normalizeTablature({
  ...tab,
  notes: [{ string: 1, fret: 3, tick: 12 }]
})!;
let content: string;
let missing: boolean;
let autoCommit: boolean;
let executeSql: jest.MockedFunction<SQLTransaction["executeSql"]>;

beforeEach(async () => {
  jest.useFakeTimers();
  jest.resetAllMocks();
  content = "Am C\nOriginal lyrics";
  missing = false;
  autoCommit = true;
  executeSql = jest.fn((sql, _args, success) => {
    const rows =
      sql.startsWith("SELECT content") && !missing ? [{ content }] : [];
    success?.({ executeSql }, {
      insertId: 42,
      rowsAffected: missing ? 0 : 1,
      rows: { length: rows.length, item: (index: number) => rows[index] }
    } as SQLResultSet);
  });
  jest.mocked(db.transaction).mockImplementation((body, error, success) => {
    try {
      body({ executeSql });
      if (autoCommit) success?.();
    } catch (reason) {
      error?.(Object.assign(reason as Error, { code: 1 }));
    }
  });
  await flushPreferences();
  usePreferences.setState({ songs: {}, saveError: false });
  jest.mocked(db.transaction).mockClear();
  executeSql.mockClear();
});
afterEach(() => {
  jest.clearAllTimers();
  jest.useRealTimers();
});

test("saving a new score validates its notes once for both preview and storage", async () => {
  const normalize = jest.spyOn(
    require("../src/components/tablature"),
    "normalizeTablature"
  );
  try {
    const score = { ...tab, notes: [...tab.notes].reverse() };
    const pending = saveTablature({ title: "Phrase", tablature: score });
    score.notes[0] = { ...score.notes[0], fret: 9 };
    const id = await pending;
    expect(usePreferences.getState().songs[id].tablature).toEqual(tab);
    expect(normalize.mock.calls.filter(([input]) => input)).toHaveLength(1);
  } finally {
    normalize.mockRestore();
  }
});

test("editor saves reuse validated scores and never replace edits to the generated text", async () => {
  const value = normalizeTablature(tab)!;
  const first = { source: "editor" as const, title: "Phrase", tablature: value };
  const id = await saveTablature(first);
  expect(usePreferences.getState().songs[id].tablature).toBe(value);
  content = tablatureText(value);
  const format = jest.spyOn(
    require("../src/components/tablature"),
    "normalizedTablatureText"
  );
  try {
    await saveTablature({ ...first, id, title: "Renamed" });
    expect(format).not.toHaveBeenCalled();
    content += "\nNotes from rehearsal";
    executeSql.mockClear();
    await saveTablature({ ...first, id, tablature: changed });
    const update = executeSql.mock.calls.find(([sql]) => sql.startsWith("UPDATE songs"));
    expect(update?.[1]?.[1]).toBe(content);
    expect(format).not.toHaveBeenCalled();
    await expect(saveTablature({ ...first, id, tablature: { ...value, tempo: -1 } }))
      .rejects.toThrow("TablatureInvalid");
  } finally {
    format.mockRestore();
  }
});

test("an unmetered score owns the tempo in memory and on disk", async () => {
  const id = await saveTablature({
    title: "Free time",
    tablature: { ...tab, unmetered: true, tempo: 109 }
  });
  const row = executeSql.mock.calls.find(
    ([sql, args]) =>
      sql.startsWith("INSERT OR REPLACE") && args?.[0] === `song:${id}:0`
  )!;
  expect(usePreferences.getState().songs[id].tempo).toBe(109);
  expect(JSON.parse(String(row[1]?.[1])).tempo).toBe(109);
});

test("practice preferences commit with a saved tab and survive later score-only saves", async () => {
  const practice = {
    ...defaultTabPractice(),
    metronome: true,
    trackVolumes: [42, 100, 0],
    countInBars: 1 as const
  };
  const id = await saveTablature({
    title: "Practice riff",
    tablature: tab,
    practice
  });
  const row = executeSql.mock.calls.find(
    ([sql, args]) =>
      sql.startsWith("INSERT OR REPLACE") && args?.[0] === `song:${id}:0`
  )!;
  expect(JSON.parse(String(row[1]?.[1])).tabPractice).toEqual(practice);
  await saveTablature({ id, title: "Practice riff", tablature: changed });
  jest.mocked(getAllItems).mockResolvedValue([{ id, title: "Practice riff" }]);
  expect(await getTablatureSong(id)).toEqual({
    id,
    title: "Practice riff",
    tablature: changed,
    practice
  });
});

test.each([false, true])(
  "new tabs publish only after commit and retain the draft on failure (%s)",
  async (fail) => {
    autoCommit = false;
    const pending = saveTablature({ title: " My riff ", tablature: tab });
    const transaction = jest.mocked(db.transaction).mock.calls.at(-1)!;
    expect(usePreferences.getState().songs[42]).toBeUndefined();
    const insert = executeSql.mock.calls.find(([sql]) =>
      sql.startsWith("INSERT INTO songs")
    )!;
    expect(insert[1]).toEqual([
      "My riff",
      tablatureText(tab),
      null,
      "",
      "",
      "my riff"
    ]);
    const settings = executeSql.mock.calls.find(
      ([sql, args]) =>
        sql.startsWith("INSERT OR REPLACE") && args?.[0] === "song:42:0"
    )!;
    expect(JSON.parse(String(settings[1]?.[1])).tablature).toEqual(tab);
    autoCommit = true;
    if (fail) {
      const error = Object.assign(new Error("disk full"), { code: 1 });
      transaction[1]?.(error);
      await expect(pending).rejects.toBe(error);
      expect(usePreferences.getState().songs[42]).toBeUndefined();
    } else {
      transaction[2]?.();
      await expect(pending).resolves.toBe(42);
      expect(usePreferences.getState().songs[42].tablature).toEqual(tab);
    }
  }
);

test("editing a migrated riff refreshes its legacy generated preview", async () => {
  content = legacyTablatureText(tab);
  usePreferences.setState({
    songs: { 7: { ...defaultSongPreferences, tablature: tab } }
  });
  await saveTablature({ id: 7, title: "Riff", tablature: changed });
  const update = executeSql.mock.calls.find(([sql]) =>
    sql.startsWith("UPDATE songs")
  )!;
  expect(update[1]?.[1]).toBe(tablatureText(changed));
});

test("saving migrated note releases updates their old generated text after preferences reload", async () => {
  const migrated = normalizeTablature({
    ...emptyTablature(),
    notes: [
      { string: 0, fret: 0, tick: 0, duration: 96 },
      { string: 0, fret: 3, tick: 24, duration: 12 }
    ],
    rests: [{ tick: 36, duration: 12 }]
  })!;
  content = tablatureText(migrated).replace("E0@1=1/4", "E0@1=1");
  usePreferences.setState({
    songs: { 7: { ...defaultSongPreferences, tablature: migrated } }
  });
  await saveTablature({ id: 7, title: "Riff", tablature: changed });
  const update = executeSql.mock.calls.find(([sql]) =>
    sql.startsWith("UPDATE songs")
  )!;
  expect(update[1]?.[1]).toBe(tablatureText(changed));
});

test("a rest-only part can be saved and is listed with other tabs", async () => {
  const rest = normalizeTablature({
    ...emptyTablature(),
    rests: [{ tick: 0, duration: 96 }],
    barCount: 2
  })!;
  await expect(
    saveTablature({ title: "Tacit intro", tablature: rest })
  ).resolves.toBe(42);
  expect(usePreferences.getState().songs[42].tablature).toEqual(rest);
  executeSql.mockClear();
  await listTablatureSongs();
  expect(executeSql.mock.calls[0][0]).toContain("s.id IN (42)");
});

test("attaching tabs preserves lyrics, song metadata and later preference edits", async () => {
  usePreferences.setState({
    songs: {
      7: {
        ...defaultSongPreferences,
        favorite: false,
        capo: 3,
        sourceTuning: "D A D G B E",
        shapes: { Am: 2 }
      }
    }
  });
  autoCommit = false;
  const pending = saveTablature({ id: 7, title: "Existing", tablature: tab });
  const transaction = jest.mocked(db.transaction).mock.calls.at(-1)!;
  const update = executeSql.mock.calls.find(([sql]) =>
    sql.startsWith("UPDATE songs")
  )!;
  expect(update[0]).not.toMatch(/band_id|youtube_music|youtobe_lesson/);
  expect(update[1]).toEqual(["Existing", content, "existing", 7]);
  usePreferences.getState().updateSong(7, { favorite: true });
  autoCommit = true;
  transaction[2]?.();
  await expect(pending).resolves.toBe(7);
  await flushPreferences();
  expect(usePreferences.getState().songs[7]).toMatchObject({
    favorite: true,
    capo: 3,
    sourceTuning: "D A D G B E",
    shapes: { Am: 2 },
    tablature: tab
  });
});

test.each([false, true])(
  "editing a riff refreshes only its unchanged generated preview (custom text: %s)",
  async (customText) => {
    content = customText ? "My own text" : tablatureText(tab);
    usePreferences.setState({
      songs: { 7: { ...defaultSongPreferences, tablature: tab } }
    });
    await saveTablature({ id: 7, title: "Riff", tablature: changed });
    const update = executeSql.mock.calls.find(([sql]) =>
      sql.startsWith("UPDATE songs")
    )!;
    expect(update[1]?.[1]).toBe(customText ? content : tablatureText(changed));
    expect(usePreferences.getState().songs[7].tablature).toEqual(changed);
  }
);

test("saving tabs over song lyrics skips formatting an unused preview", async () => {
  const format = jest.spyOn(
    require("../src/components/tablature"),
    "normalizedTablatureText"
  );
  try {
    content = "Original lyrics";
    usePreferences.setState({
      songs: { 7: { ...defaultSongPreferences, tablature: tab } }
    });
    await saveTablature({ id: 7, title: "Riff", tablature: changed });
    expect(format).not.toHaveBeenCalled();
  } finally {
    format.mockRestore();
  }
});

test("saving a deleted song rejects without creating a replacement or orphan preferences", async () => {
  missing = true;
  await expect(
    saveTablature({ id: 7, title: "Deleted", tablature: tab })
  ).rejects.toThrow("SongMissing");
  expect(
    executeSql.mock.calls.some(([sql]) =>
      /^(INSERT|UPDATE|DELETE)/.test(String(sql))
    )
  ).toBe(false);
  expect(usePreferences.getState().songs[7]).toBeUndefined();
});

test("empty or invalid notes never start a database transaction", async () => {
  await expect(
    saveTablature({ title: "Empty", tablature: { ...tab, notes: [] } })
  ).rejects.toThrow("TablatureInvalid");
  await expect(
    saveTablature({
      title: "Invalid",
      tablature: { ...tab, notes: [{ string: 6, fret: 0, tick: 0 }] }
    })
  ).rejects.toThrow("TablatureInvalid");
  expect(db.transaction).not.toHaveBeenCalled();
});

test("tab library uses literal bound search, stable pagination and more than 999 tab IDs", async () => {
  usePreferences.setState({
    songs: Object.fromEntries(
      Array.from({ length: 1001 }, (_, index) => [
        index + 1,
        { ...defaultSongPreferences, tablature: tab }
      ])
    )
  });
  const rows = [{ id: 1001, title: "100%_! Love", band_name: "Artist" }];
  executeSql.mockImplementation((_sql, _args, success) =>
    success?.(
      { executeSql },
      {
        insertId: 0,
        rowsAffected: 0,
        rows: { length: rows.length, item: (index: number) => rows[index] }
      }
    )
  );
  await expect(listTablatureSongs("100%_! Love", true, 30)).resolves.toEqual(
    rows
  );
  const [sql, args] = executeSql.mock.calls[0];
  expect(sql).toContain("s.id IN (1,2,3,");
  expect(sql).toContain(
    "ORDER BY s.title COLLATE NOCASE, s.id LIMIT ? OFFSET ?"
  );
  expect(sql).toContain("INSTR(");
  expect(args).toEqual(["100%_! love", TAB_LIBRARY_PAGE_SIZE, 30]);
  expect(sql).not.toContain("100%_! Love");
});

test("the picker seeks through equal titles and keeps the literal artist filter on SQLite", async () => {
  const cursor = { id: 2, title: "O'ne" };
  await listTablatureSongs("A_B", false, cursor, true);
  const [sql, args] = executeSql.mock.calls[0];
  expect(args).toEqual([cursor.title, 2, "a_b", TAB_LIBRARY_PAGE_SIZE + 1, 0]);
  const script = `
    const db = new (require('node:sqlite').DatabaseSync)(':memory:');
    db.exec("CREATE TABLE songs(id INTEGER PRIMARY KEY,title TEXT,band_id INTEGER,search_text_lower TEXT);" +
      "CREATE TABLE bands(id INTEGER PRIMARY KEY,name TEXT,search_text_lower TEXT);" +
      "CREATE INDEX songs_title_order ON songs(title COLLATE NOCASE,id,band_id,search_text_lower);" +
      "INSERT INTO bands VALUES(1,'A_B','a_b'),(2,'AXB','axb')");
    ["O'NE","O'ne","o'ne","Test","Test","Before"].forEach((title, i) =>
      db.prepare("INSERT INTO songs VALUES(?,?,?,?)").run(i+1,title,i===3?2:1,title.toLowerCase()));
    const rows = db.prepare(${JSON.stringify(sql)}).all(...${JSON.stringify(args)});
    process.stdout.write(JSON.stringify(rows.map(row=>row.id)));
  `;
  expect(JSON.parse(require("node:child_process").execFileSync(
    require("node:process").execPath, ["-e", script], { encoding: "utf8", timeout: 4000 }
  ))).toEqual([3, 5]);
});

test("empty tab collections avoid a query while all-song selection remains available", async () => {
  await expect(listTablatureSongs()).resolves.toEqual([]);
  expect(db.transaction).not.toHaveBeenCalled();
  await listTablatureSongs("", false);
  expect(executeSql.mock.calls[0][0]).not.toContain("IN (");
});

test("the picker scans tabs only once per library snapshot and skips empty searches", async () => {
  const readTab = jest.fn(() => tab);
  const song = {
    ...defaultSongPreferences,
    get tablature() {
      return readTab();
    }
  };
  usePreferences.setState({ songs: { 7: song } });
  await listTablatureSongs("  ", false, 30, true);
  expect(readTab).not.toHaveBeenCalled();
  expect(executeSql.mock.calls[0][0]).not.toContain("WHERE");
  expect(executeSql.mock.calls[0][1]).toEqual([TAB_LIBRARY_PAGE_SIZE + 1, 30]);
  await listTablatureSongs();
  await listTablatureSongs("riff", true, 30);
  expect(readTab).toHaveBeenCalledTimes(1);
  expect(executeSql.mock.calls[1][0]).toContain("WHERE s.id IN (7)");
  expect(executeSql.mock.calls[2][0]).toContain("AND s.id IN (7)");
  usePreferences.setState({ songs: { 8: song } });
  await listTablatureSongs();
  expect(executeSql.mock.calls[3][0]).toContain("WHERE s.id IN (8)");
  usePreferences.setState({ songs: {} });
  await expect(listTablatureSongs()).resolves.toEqual([]);
  expect(executeSql).toHaveBeenCalledTimes(4);
});

test("title refresh skips the score and only the editor shares a validated snapshot", async () => {
  const readTab = jest.fn(() => tab);
  const song = {
    ...defaultSongPreferences,
    get tablature() {
      return readTab();
    }
  };
  usePreferences.setState({ songs: { 7: song } });
  jest.mocked(getAllItems).mockResolvedValue([{ id: 7, title: "Riff" }]);
  await expect(getTablatureSong(7, "title")).resolves.toEqual({ id: 7, title: "Riff" });
  expect(readTab).not.toHaveBeenCalled();
  expect((await getTablatureSong(7, "editor"))?.tablature).toBe(tab);
  const copy = (await getTablatureSong(7))!.tablature!;
  expect(copy.notes).not.toBe(tab.notes);
  expect(copy).toEqual(tab);
  readTab.mockReturnValue({ ...tab, tempo: -1 });
  expect((await getTablatureSong(7, "editor"))?.tablature).toBeUndefined();
});

test("opening a library song returns its saved tabs and rejects stale IDs", async () => {
  usePreferences.setState({
    songs: { 7: { ...defaultSongPreferences, tablature: tab } }
  });
  jest.mocked(getAllItems).mockResolvedValue([{ id: 7, title: "Riff" }]);
  await expect(getTablatureSong(7)).resolves.toMatchObject({
    id: 7,
    title: "Riff",
    tablature: tab
  });
  jest.mocked(getAllItems).mockResolvedValue([]);
  await expect(getTablatureSong(7)).resolves.toBeUndefined();
  await expect(getTablatureSong(-1)).rejects.toThrow("SongMissing");
});
