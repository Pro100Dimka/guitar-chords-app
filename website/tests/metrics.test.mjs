import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { route } from "../src/locale-router.js";
test("metrics only increment approved anonymous counters", async () => {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE daily(day TEXT,lang TEXT,page TEXT,source TEXT,views INTEGER DEFAULT 0,ios INTEGER DEFAULT 0,android INTEGER DEFAULT 0,PRIMARY KEY(day,lang,page,source)) WITHOUT ROWID;");
  const env = {FT_METRICS:{prepare:sql=>({bind:(...args)=>({run:()=>db.prepare(sql).run(...args)})})}};
  const host = "https://freetune.pp.ua";
  const send = (field,origin=host) => route(new Request(host+"/_metrics/uk/tuner/google/"+field,{method:"POST",headers:{origin}}),env,["uk"]);
  for (const key of ["views","views","ios","android"]) assert.equal((await send(key)).status,204);
  for (const key of ["custom","ios/path","views?query"]) assert.equal((await send(key)).status,404);
  assert.equal((await send("ios","https://example.org")).status,404);
  assert.deepEqual({...db.prepare("SELECT views,ios,android FROM daily").get()},{views:2,ios:1,android:1});
});
