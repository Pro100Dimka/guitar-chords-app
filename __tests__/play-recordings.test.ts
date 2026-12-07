import { playRecordingsSong } from "../src/components/play-recordings";
import { db } from "../src/components/database";
jest.mock("../src/components/database", () => ({
  db: { transaction: jest.fn() }
}));

function database(existing?: number, failed = false) {
  const query = jest.fn((sql, _params, done) => {
    done(
      null,
      sql.startsWith("SELECT")
        ? { rows: { length: existing ? 1 : 0, item: () => ({ id: existing }) } }
        : { insertId: 32 }
    );
  });
  (db.transaction as jest.Mock).mockImplementation((run, reject, commit) => {
    if (failed) {
      reject(new Error("disk full"));
      return;
    }
    run({ executeSql: query });
    commit();
  });
  return query;
}
afterEach(() => jest.clearAllMocks());
test("audio takes belong to a real song so library backup and export include them", async () => {
  const query = database();
  await expect(playRecordingsSong("Play recordings")).resolves.toBe(32);
  expect(query).toHaveBeenCalledWith(
    expect.stringContaining("INSERT INTO songs"),
    expect.arrayContaining(["Play recordings"]),
    expect.any(Function)
  );
});
test("reuses the existing collection after a restart or restore", async () => {
  const query = database(19);
  await expect(playRecordingsSong("Play recordings")).resolves.toBe(19);
  expect(query).toHaveBeenCalledTimes(1);
});
test("a deleted collection is recreated instead of retaining a stale song id", async () => {
  database(19);
  await playRecordingsSong("Play recordings");
  database();
  await expect(playRecordingsSong("Play recordings")).resolves.toBe(32);
});
test("a database failure prevents starting a recording against an invented id", async () => {
  database(undefined, true);
  await expect(playRecordingsSong("Play recordings")).rejects.toThrow(
    "disk full"
  );
});
