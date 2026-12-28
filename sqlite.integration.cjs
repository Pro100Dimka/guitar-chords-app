// Run with Node 22.13+ to exercise the application against SQLite in memory.
const assert = require("node:assert/strict");
const { DatabaseSync } = require("node:sqlite");
const path = require("node:path");
const fs = require("node:fs");
const vm = require("node:vm");
const babel = require("@babel/core");
const WebSQLDatabase = require("websql/lib/websql/WebSQLDatabase");
const root = __dirname;
const alerts=[];
let deletionResult;
const recordingFiles = new Map();
let publishWave;
const exportFiles = new Map();
const exportedBackups = [];
const audio = { stop:async()=>{},stopPlayback(){},list:async(id)=>[...recordingFiles.values()].filter(take=>take.path.includes(`song-${id}-`)),remove:async(path)=>recordingFiles.delete(path) };
const sqlite = new DatabaseSync(":memory:");
let failure;
let observedQueries;
const adapter = {
  exec(queries, readOnly, callback) {
    // react-native-sqlite-2 delivers each batch through a Promise. Calling back
    // inline makes WebSQL recurse for every dependent query in a transaction.
    if (observedQueries) observedQueries.push(...queries);
    if (queries.some(({ sql }) => sql === failure)) {
      const error = new Error(`Injected failure: ${failure}`);
      queueMicrotask(() => callback(error));
      return;
    }
    const results = queries.map(({ sql, args }) => {
      try {
        const statement = sqlite.prepare(sql);
        if (statement.columns().length) {
          const rows = statement.all(...args);
          if (rows.some(row => Object.values(row).reduce((size,value) => size + (typeof value === "string" ? Buffer.byteLength(value) : value == null ? 0 : 8),0) > 2 * 1024 * 1024)) throw new Error("CursorWindow row too large");
          return {rows, rowsAffected:0};
        }
        const result = statement.run(...args);
        return { rows: [], rowsAffected: Number(result.changes), insertId: Number(result.lastInsertRowid) };
      } catch (error) {
        return { error };
      }
    });
    queueMicrotask(() => callback(null, results));
  }
};
const db = new WebSQLDatabase("1", adapter);
const modules = new Map();
function load(relative) {
  const filename = path.resolve(root, relative);
  if (modules.has(filename)) return modules.get(filename);
  const code = babel.transformFileSync(filename, {
    configFile: false, babelrc: false,
    presets: [require.resolve("@babel/preset-typescript")],
    plugins: [require.resolve("@babel/plugin-transform-modules-commonjs")]
  }).code;
  const module = { exports: {} };
  vm.runInNewContext(code, {
    module, exports: module.exports, console,
    setTimeout, clearTimeout,
    require: (name) => {
      if (name === "react-native-file-access") return {Dirs:{DocumentDir:"/private",CacheDir:process.env.TEMP || process.env.RUNNER_TEMP || "/tmp"},FileSystem:{
        async exists(file){return file === "/private/performances" || exportFiles.has(file) || recordingFiles.has(file);},
        async writeFile(file,text,encoding){exportFiles.set(file,text);if(encoding !== "base64") exportedBackups.push(text);},
        async mv(source,target){await publishWave();recordingFiles.set(target,{path:target,date:1,bytes:exportFiles.get(source).length});exportFiles.delete(source);},
        async stat(file){return {size:Buffer.byteLength(exportFiles.get(file))};},
        async unlink(file){exportFiles.delete(file);}
      }};
      if (name === "@react-native-documents/picker") return {saveDocuments:async()=>[{error:null}]};
      if (["../index", "./database", "@/components/database"].includes(name)) return {db};
      if (["react-native", "react-native-file-access", "@react-native-documents/picker", "@bam.tech/react-native-image-resizer"].includes(name)) return name === "react-native" ? {Alert:{alert(...args){alerts.push(args); if(deletionResult) {
        if(args[0] === "DeleteSongError") { deletionResult(false); deletionResult=undefined; }
        else args[2]?.find(button=>button.style === "destructive")?.onPress?.();
      }}}} : {};
      if (name.endsWith("locales")) return {t:key=>key};
      if (name === "./performance-audio") return {performanceAudio:audio};
      if (name.startsWith("@/")) { const target=path.join(root,"src",name.slice(2)); return load(fs.existsSync(target+".ts")?target+".ts":path.join(target,"index.ts")); }
      if (!name.startsWith(".")) return require(name);
      const target = path.resolve(path.dirname(filename), name);
      return load(fs.existsSync(`${target}.ts`) ? `${target}.ts` : fs.existsSync(`${target}.tsx`) ? `${target}.tsx` : path.join(target,"index.ts"));
    }
  });
  modules.set(filename, module.exports);
  return module.exports;
}
async function main() {
  const migrate = load("src/components/database/initTables.ts").default;
  const create = load("src/components/database/crud/create-item.ts").default;
  const read = load("src/components/database/crud/get-all-items.ts").default;
  const update = load("src/components/database/crud/update-item.ts").default;
  const remove = load("src/components/database/crud/delete-item.ts").default;
  failure = "END;";
  await assert.rejects(migrate(db), /Injected failure/);
  assert.equal(sqlite.prepare("PRAGMA user_version").get().user_version, 0);
  assert.equal(sqlite.prepare("SELECT count(*) AS n FROM sqlite_master WHERE name = 'songs'").get().n, 0);
  failure = undefined;
  await migrate(db);
  const { insertId } = await create({ tableName: "bands", data: { name: "Guns N' Roses", search_text_lower: "guns n' roses" } });
  const rows = await read({ tableName: "bands", filters: "name LIKE ?", parameters: ["%N' Roses%"] });
  await assert.rejects(read({tableName:"songs; DROP TABLE bands"}),/Invalid database query/);
  await assert.rejects(update({tableName:"bands",data:{"name = NULL; --":"bad"},filters:"id = ?",parameters:[insertId]}),/Invalid database query/);
  await assert.rejects(remove({tableName:"bands",filters:"id = 1 OR 1 = 1"}),/Invalid database query/);
  await remove({tableName:"bands",filters:"id = ?",parameters:["1 OR 1 = 1"]});
  assert.equal((await read({tableName:"bands"})).length,1);
  console.log("SQL boundary rejects unsafe syntax and binds hostile predicate values without affecting records.");
  const collectionIds=Array.from({length:1001},(_,index)=>index+1);
  const selectedRows=await read({tableName:"bands b",fields:"b.id",ids:collectionIds,filters:"b.name LIKE ?",parameters:["%N' Roses%"]});
  assert.equal(selectedRows.length,1);
  assert.equal(selectedRows[0].id,insertId);
  observedQueries=[];
  assert.equal((await read({tableName:"bands b",ids:[]})).length,0);
  assert.equal(observedQueries.length,0,"An empty selection should not enter the SQLite queue");
  observedQueries=undefined;
  await assert.rejects(read({tableName:"bands",ids:JSON.parse('["1) OR 1=1 --"]')}),/Invalid record identifiers/);
  console.log("Large numeric record selections, empty selections and bound text filters passed actual SQLite.");

  assert.equal(rows[0].id, insertId);
  assert.equal(rows[0].name, "Guns N' Roses");
  await update({ tableName: "bands", data: { name: "Updated" }, filters:"id = ?",parameters:[insertId] });
  assert.equal((await read({ tableName: "bands" }))[0].name, "Updated");
  sqlite.exec("PRAGMA user_version = 0");
  await migrate(db);
  assert.equal((await read({ tableName: "bands" })).length, 1);
  await migrate(db);
  assert.equal(sqlite.prepare("PRAGMA user_version").get().user_version, 5);
  // Adopt an existing version-one library atomically, including failed upgrades.
  sqlite.exec("DROP INDEX songs_title_order; DROP INDEX songs_title_match; DROP INDEX bands_name_match; DROP INDEX settings_key_nocase; PRAGMA user_version = 1");
  failure = "CREATE INDEX IF NOT EXISTS songs_title_order ON songs(title COLLATE NOCASE, id)";
  await assert.rejects(migrate(db), /Injected failure/);
  assert.equal(sqlite.prepare("PRAGMA user_version").get().user_version, 1);
  assert.equal((await read({tableName:"bands"})).length, 1);
  failure = undefined;
  await migrate(db);
  assert.equal(sqlite.prepare("PRAGMA user_version").get().user_version, 5);
  sqlite.exec("DROP INDEX settings_key_nocase; PRAGMA user_version = 3");
  failure = "CREATE INDEX IF NOT EXISTS settings_key_nocase ON settings(key COLLATE NOCASE)";
  await assert.rejects(migrate(db), /Injected failure/);
  assert.equal(sqlite.prepare("PRAGMA user_version").get().user_version, 3);
  failure = undefined;
  await migrate(db);
  assert.equal(sqlite.prepare("PRAGMA user_version").get().user_version, 5);
  const chunkPlan = sqlite.prepare("EXPLAIN QUERY PLAN DELETE FROM settings WHERE key LIKE ?").all("song:123:%");
  assert.match(chunkPlan.map(row => row.detail).join("\n"), /SEARCH settings USING INDEX settings_key_nocase/);
  const recent = load("src/screens/library/recent-songs.ts");
  const orderBy = "s.title COLLATE NOCASE, s.id";
  const pageTitles = ["Waltz", "waltz", "WALTZ", "Waltz 2"];
  const ids = pageTitles.map(title => Number(sqlite.prepare(
    "INSERT INTO songs(title,content,search_text_lower) VALUES (?,?,?)"
  ).run(title, "Words", title.toLowerCase()).lastInsertRowid));
  // A failed index replacement must restore the v4 index as well as the data.
  sqlite.exec("DROP INDEX songs_title_order; CREATE INDEX songs_title_order ON songs(title COLLATE NOCASE, id); PRAGMA user_version = 4");
  const storedSongs = () => sqlite.prepare("SELECT * FROM songs ORDER BY id").all();
  const beforeUpgrade = storedSongs();
  failure = "CREATE INDEX songs_title_order ON songs(title COLLATE NOCASE, id, band_id, search_text_lower)";
  await assert.rejects(migrate(db), /Injected failure/);
  assert.equal(sqlite.prepare("PRAGMA user_version").get().user_version, 4);
  assert.deepEqual(sqlite.prepare("PRAGMA index_info(songs_title_order)").all().map(row => row.name), ["title","id"]);
  assert.deepEqual(storedSongs(), beforeUpgrade);
  failure = undefined;
  await migrate(db);
  assert.equal(sqlite.prepare("PRAGMA user_version").get().user_version, 5);
  assert.deepEqual(storedSongs(), beforeUpgrade);
  const first = await read({...recent.libraryQuery("wal"), ids, orderBy, limit:2});
  const last = first.at(-1);
  // Deleting a row before the cursor must not skip the next case-insensitive tie.
  sqlite.prepare("DELETE FROM songs WHERE id=?").run(ids[0]);
  observedQueries=[];
  const next = await read({...recent.libraryQuery("wal",last), orderBy, limit:2});
  const pageRead = observedQueries.find(({sql})=>sql.startsWith("SELECT"));
  assert.equal(observedQueries.length,1,"A library page should submit only its SELECT to SQLite");
  observedQueries=undefined;
  assert.deepEqual(Array.from(first,s=>s.id),ids.slice(0,2));
  assert.deepEqual(Array.from(next,s=>s.id),ids.slice(2));
  const listPlan = sqlite.prepare("EXPLAIN QUERY PLAN "+pageRead.sql).all(...pageRead.args).map(row=>row.detail).join("\n");
  assert.match(listPlan, /SEARCH s USING COVERING INDEX songs_title_order/);
  assert.doesNotMatch(listPlan, /TEMP B-TREE/);
  for (const id of ids) sqlite.prepare("DELETE FROM songs WHERE id=?").run(id);
  const restorePlan = sqlite.prepare("EXPLAIN QUERY PLAN SELECT songs.id FROM songs LEFT JOIN bands ON bands.id = songs.band_id WHERE title = ? AND content = ? AND COALESCE(bands.name, '') = ? AND COALESCE(youtube_music, '') = ? AND COALESCE(youtobe_lesson, '') = ? ORDER BY songs.id").all("Title","Words","Band","","").map(row=>row.detail).join("\n");
  assert.match(restorePlan, /songs_title_match/);
  assert.match(sqlite.prepare("EXPLAIN QUERY PLAN SELECT id FROM bands WHERE name = ? LIMIT 1").all("Band").map(row=>row.detail).join("\n"), /bands_name_match/);
  console.log("SQLite migration and query plans passed: paged library avoids sorting; restore and artist lookup use indexes.");
  // Version-two databases may contain legacy songs and artists without search keys.
  sqlite.exec("PRAGMA user_version = 2");
  sqlite.prepare("INSERT INTO bands(id,name,search_text_lower) VALUES (?,?,?)").run(20001,"СКРЯБІН","");
  sqlite.prepare("INSERT INTO songs(id,title,content,band_id) VALUES (?,?,?,?)").run(20001,"Старі фотографії","Am\\nWords",20001);
  failure = "UPDATE songs SET search_text_lower = ? WHERE id = ?";
  await assert.rejects(migrate(db), /Injected failure/);
  assert.equal(sqlite.prepare("PRAGMA user_version").get().user_version, 2);
  assert.equal(sqlite.prepare("SELECT search_text_lower FROM songs WHERE id = 20001").get().search_text_lower,null);
  failure = undefined;
  await migrate(db);
  assert.equal(sqlite.prepare("PRAGMA user_version").get().user_version, 5);
  for (const term of ["ФОТОГРАФІЇ", "скрябін", "СКРЯБІН СТАРІ"]) {
    const matches = await read(recent.libraryQuery(term));
    assert.equal(matches.length, 1);
    assert.equal(matches[0].id, 20001);
  }
  sqlite.exec("DELETE FROM songs WHERE id = 20001; DELETE FROM bands WHERE id = 20001");
  console.log("Legacy Unicode library search and migration rollback passed.");
  sqlite.exec("BEGIN");
  const insertRecent = sqlite.prepare("INSERT INTO songs(id,title,content,search_text_lower) VALUES (?,?,?,?)");
  for (let id=1;id<=10000;id++) insertRecent.run(id,`Song ${id}`,"Am\nWords",id%173===0?"needle":"other");
  sqlite.exec("COMMIT");
  const recentIds = [10001,10002,...Array.from({length:10000},(_,index)=>(index*7919)%10000+1)];
  observedQueries=[];
  const firstRecent = await recent.recentSongPage(recentIds,"",{offset:0,buffered:[]},10,()=>true);
  const secondRecent = await recent.recentSongPage(recentIds,"",firstRecent.cursor,10,()=>true);
  assert.deepEqual(Array.from([...firstRecent.songs,...secondRecent.songs],song=>song.id),recentIds.filter(id=>id<=10000).slice(0,20));
  const recentReads = observedQueries.filter(({sql})=>sql.startsWith("SELECT"));
  assert.equal(recentReads.length,1,"Later recent pages reuse the bounded result buffer");
  assert.ok(recentReads[0].sql.length<2000,"Recent queries stay bounded for a 10,000-song collection");
  assert.doesNotMatch(recentReads[0].sql,/CASE|ORDER BY/);
  const recentPlan=sqlite.prepare("EXPLAIN QUERY PLAN "+recentReads[0].sql).all(...recentReads[0].args).map(row=>row.detail).join("\n");
  assert.match(recentPlan,/SEARCH s USING INTEGER PRIMARY KEY/);
  assert.doesNotMatch(recentPlan,/TEMP B-TREE/);
  observedQueries=[];
  const filteredRecent=[];
  let recentCursor={offset:0,buffered:[]};
  for (;;) {
    const page=await recent.recentSongPage(recentIds,"needle",recentCursor,10,()=>true);
    filteredRecent.push(...page.songs.map(song=>song.id));
    recentCursor=page.cursor;
    if(page.songs.length<10) break;
  }
  assert.deepEqual(filteredRecent,recentIds.filter(id=>id<=10000&&id%173===0),"Sparse recent search preserves ordering across all pages and missing IDs");
  const filteredReads = observedQueries.filter(({sql})=>sql.startsWith("SELECT"));
  const batches = filteredReads.map(({sql}) => sql.match(/s\.id IN \(([\d,]+)\)/)[1].split(",").map(Number));
  assert.deepEqual(batches.flat(),recentIds,"Filtered pagination scans every candidate only once");
  assert.ok(batches.every(batch => batch.length <= 400));
  assert.ok(batches.length < Math.ceil(recentIds.length/100),"Empty ranges need fewer SQLite reads");
  observedQueries=undefined;
  sqlite.exec("DELETE FROM songs");
  console.log("Recent library pagination passed actual SQLite: 10,000 ordered IDs, bounded primary-key reads, sparse filters, missing songs and buffered later pages.");
  for (const stage of ["BEGIN;", "END;"]) {
    failure = stage;
    await assert.rejects(create({ tableName: "bands", data: { name: "Must not persist" } }), /Injected failure/);
    failure = undefined;
    assert.equal((await read({ tableName: "bands" })).length, 1);
  }
  await remove({ tableName: "bands", filters:"id = ?",parameters:[insertId] });
  assert.equal((await read({ tableName: "bands" })).length, 0);
  const preferences = load("src/components/preferences.ts");

  const library=load("src/components/library-files.ts");

  const plainSong=await create({tableName:"songs",data:{title:"No audio",content:"Am\nWords"}});
  const plainKey=`song:${plainSong.insertId}:0`;
  sqlite.prepare("INSERT INTO settings(key,value) VALUES (?,?)").run(plainKey,JSON.stringify({favorite:true}));
  const plainCount=()=>sqlite.prepare("SELECT count(*) AS n FROM settings WHERE key = ?").get(plainKey).n;
  failure="DELETE FROM settings WHERE key LIKE ?";
  const plainFailed=await new Promise(resolve=>{deletionResult=resolve;library.requestSongDeletion(plainSong.insertId,()=>{deletionResult=undefined;resolve(true);},()=>{});});
  failure=undefined;
  assert.equal(plainFailed,false);
  assert.equal(plainCount(),1,"Failed metadata removal preserves preferences");
  assert.equal((await read({tableName:"songs",filters:"id = ?",parameters:[plainSong.insertId]})).length,1,"Song deletion rolls back with metadata");
  const plainCommitted=await new Promise(resolve=>{deletionResult=resolve;library.requestSongDeletion(plainSong.insertId,()=>{deletionResult=undefined;resolve(plainCount());},()=>{});});
  assert.equal(plainCommitted,0,"Song metadata is removed before UI reports success, even without recordings");
  assert.equal((await read({tableName:"songs",filters:"id = ?",parameters:[plainSong.insertId]})).length,0);

  const {saveGuitarTake} = load("src/components/guitar-take.ts");
  const {playRecordingsSong} = load("src/components/play-recordings.ts");
  const playId = await playRecordingsSong("Play takes");
  let publish, writing;
  const ready = new Promise(resolve => { writing = resolve; });
  publishWave = () => new Promise(resolve => { publish = resolve; writing(); });
  const saving = saveGuitarTake(playId, "UklGRg==");
  await ready;
  assert.equal((await audio.list(playId)).length, 0);
  const confirmDeletion = id => new Promise(resolve => {
    deletionResult = resolve;
    library.requestSongDeletion(id, () => {deletionResult=undefined;resolve(true);}, () => {});
  });
  const other = await create({tableName:"songs",data:{title:"Independent",content:"C"}});
  assert.equal(await confirmDeletion(other.insertId), true, "Other songs remain independent");
  const removedDuringWrite = await confirmDeletion(playId);
  publish();
  await saving;
  assert.equal((await audio.list(playId)).length, 1);
  assert.equal(removedDuringWrite, false, "An unpublished WAV still needs its library song");
  assert.equal(await playRecordingsSong("Play takes"), playId);
  assert.equal(await confirmDeletion(playId), true);
  await library.finishPendingRecordingDeletions();
  assert.equal(recordingFiles.size, 0);

  const nativeList = audio.list;
  const nextPlayId = await playRecordingsSong("Play takes");
  publishWave = async () => {};
  try {
    audio.list = async id => {
      const snapshot = await nativeList(id);
      audio.list = nativeList;
      await saveGuitarTake(id, "UklGRg==");
      return snapshot;
    };
    assert.equal(await confirmDeletion(nextPlayId), false, "A WAV published during the list read invalidates the empty snapshot");
    assert.equal(await playRecordingsSong("Play takes"), nextPlayId);
    assert.equal((await nativeList(nextPlayId)).length, 1);
  } finally {
    audio.list = nativeList;
  }
  assert.equal(await confirmDeletion(nextPlayId), true);
  await library.finishPendingRecordingDeletions();
  assert.equal(recordingFiles.size, 0);

  const failedPlayId = await playRecordingsSong("Play takes");
  publishWave = async () => { throw new Error("move failed"); };
  await assert.rejects(saveGuitarTake(failedPlayId, "UklGRg=="), /move failed/);
  assert.equal(exportFiles.size, 0, "Failed WAV publication cleans the partial file");
  assert.equal(await confirmDeletion(failedPlayId), true, "A failed save must release the song");

  const takeSong=await create({tableName:"songs",data:{title:"Recorded",content:"Am\nWords"}});
  const takePath=`/private/performances/song-${takeSong.insertId}-1.m4a`;
  recordingFiles.set(takePath,{path:takePath,date:1,bytes:100});
  const newPath = `/private/performances/song-${takeSong.insertId}-2.wav`;
  try {
    audio.list = async id => {
      const snapshot = await nativeList(id);
      // A Play export finishes after the initial list, before confirmation.
      recordingFiles.set(newPath, {path:newPath,date:2,bytes:120});
      return snapshot;
    };
    const removed = await new Promise(resolve => {
      deletionResult = resolve;
      library.requestSongDeletion(takeSong.insertId, () => resolve(true), () => {});
    });
    assert.equal(removed, false, "A stale confirmation must not orphan a new recording");
    assert.equal((await read({tableName:"songs",filters:"id = ?",parameters:[takeSong.insertId]})).length, 1);
    assert.equal(recordingFiles.has(takePath) && recordingFiles.has(newPath), true);
    assert.equal(sqlite.prepare("SELECT count(*) AS n FROM settings WHERE key LIKE 'recording-delete:%'").get().n, 0);
  } finally {
    audio.list = nativeList;
    deletionResult = undefined;
    recordingFiles.delete(newPath);
  }
  try {
    audio.list=async id=>[...(await nativeList(id)),{path:`song-${id+1}-1.wav`,bytes:120,date:1}];
    const invalidDelete=await new Promise(resolve=>{
      deletionResult=resolve;
      library.requestSongDeletion(takeSong.insertId,()=>resolve(true),()=>{});
    });
    assert.equal(invalidDelete,false,"An unrelated recording must reject the entire deletion");
    assert.equal(recordingFiles.has(takePath),true);
    assert.equal((await read({tableName:"songs",filters:"id = ?",parameters:[takeSong.insertId]})).length,1,"WebSQL still accepts queries after invalid recording metadata");
    assert.equal(sqlite.prepare("SELECT count(*) AS n FROM settings WHERE key LIKE 'recording-delete:%'").get().n,0);
  } finally {
    audio.list=nativeList;
    deletionResult=undefined;
  }
  failure="DELETE FROM songs WHERE id = ?";
  const deleted=await new Promise(resolve=>{deletionResult=resolve;library.requestSongDeletion(takeSong.insertId,()=>{deletionResult=undefined;resolve(true);},()=>{});});
  failure=undefined;
  assert.equal(deleted,false);
  assert.equal(recordingFiles.size,1,"Failed SQL deletion must preserve recordings");
  assert.equal((await read({tableName:"songs",filters:"id = ?",parameters:[takeSong.insertId]})).length,1);
  assert.equal(sqlite.prepare("SELECT count(*) AS n FROM settings WHERE key LIKE 'recording-delete:%'").get().n,0,"Failed SQL deletion rolls back the cleanup journal");
  await remove({tableName:"songs",filters:"id = ?",parameters:[takeSong.insertId]});
  sqlite.prepare("INSERT INTO settings(key,value) VALUES (?,?)").run(`recording-delete:${takeSong.insertId}`,JSON.stringify([takePath]));
  await library.finishPendingRecordingDeletions();
  assert.equal(recordingFiles.size,0,"Committed deletion resumes file cleanup after restart");
  assert.equal(sqlite.prepare("SELECT count(*) AS n FROM settings WHERE key LIKE 'recording-delete:%'").get().n,0);

  for (const journalPath of ["/OLD/Documents/performances/song-900003-100.m4a", "song-900003-100.m4a"]) {
    const relocated = "/NEW/Documents/performances/song-900003-100.m4a";
    recordingFiles.set(relocated,{path:relocated,date:100,bytes:100});
    sqlite.prepare("INSERT INTO settings(key,value) VALUES (?,?)").run("recording-delete:900003",JSON.stringify([journalPath]));
    await library.finishPendingRecordingDeletions();
    assert.equal(recordingFiles.has(relocated),false,"Relocated iOS recording must be deleted using its current native path");
    assert.equal(sqlite.prepare("SELECT count(*) AS n FROM settings WHERE key = 'recording-delete:900003'").get().n,0);
  }
  const retainedPath="/NEW/Documents/performances/song-900004-100.m4a";
  recordingFiles.set(retainedPath,{path:retainedPath,date:100,bytes:100});
  sqlite.prepare("INSERT INTO settings(key,value) VALUES (?,?)").run("recording-delete:900004",JSON.stringify(["song-900004-100.m4a"]));
  const independentPath="/NEW/Documents/performances/song-900005-100.m4a";
  recordingFiles.set(independentPath,{path:independentPath,date:100,bytes:100});
  sqlite.prepare("INSERT INTO settings(key,value) VALUES (?,?)").run("recording-delete:900005",JSON.stringify(["song-900005-100.m4a"]));
  const actualRemove=audio.remove;
  audio.remove=async(path)=>path===retainedPath?true:actualRemove(path);
  await assert.rejects(library.finishPendingRecordingDeletions(),/RecordingDeleteFailed/);
  assert.equal(recordingFiles.has(independentPath),false,"One failed recording must not block other songs' cleanup");
  assert.equal(sqlite.prepare("SELECT count(*) AS n FROM settings WHERE key = 'recording-delete:900005'").get().n,0);
  assert.equal(sqlite.prepare("SELECT count(*) AS n FROM settings WHERE key = 'recording-delete:900004'").get().n,1,"Cleanup journal must remain while the native list still contains its target");
  audio.remove=actualRemove;
  await library.finishPendingRecordingDeletions();
  assert.equal(recordingFiles.size,0);
  console.log("Relocated recording cleanup passed: legacy paths and relative names resolve through the native list; incomplete deletions keep their journal.");
  let releaseCleanup, cleanupStarted;
  const startedCleanup=new Promise(resolve=>{cleanupStarted=resolve;});
  const firstCleanupPath="/private/performances/song-900001-1.m4a";
  const secondCleanupPath="/private/performances/song-900002-1.m4a";
  recordingFiles.set(firstCleanupPath,{path:firstCleanupPath,date:1,bytes:100});
  sqlite.prepare("INSERT INTO settings(key,value) VALUES (?,?)").run("recording-delete:900001",JSON.stringify([firstCleanupPath]));
  const originalRemove=audio.remove;
  audio.remove=async(path)=>{if(path===firstCleanupPath)await new Promise(resolve=>{releaseCleanup=resolve;cleanupStarted();});return originalRemove(path);};
  const firstCleanup=library.finishPendingRecordingDeletions();
  await startedCleanup;
  recordingFiles.set(secondCleanupPath,{path:secondCleanupPath,date:1,bytes:100});
  sqlite.prepare("INSERT INTO settings(key,value) VALUES (?,?)").run("recording-delete:900002",JSON.stringify([secondCleanupPath]));
  const secondCleanup=library.finishPendingRecordingDeletions();
  releaseCleanup();
  await Promise.all([firstCleanup,secondCleanup]);
  audio.remove=originalRemove;
  assert.equal(recordingFiles.size,0,"Concurrent cleanup caller must process its newly committed journal");
  assert.equal(sqlite.prepare("SELECT count(*) AS n FROM settings WHERE key LIKE 'recording-delete:%'").get().n,0);
  console.log("Concurrent recording cleanup passed against actual SQLite: new journals arriving during an active pass are drained before their caller completes.");
  // Startup found a journal for a surviving song. A real deletion can replace
  // it with exactly the same file names before the stale cleanup write runs.
  {
    const id=(await create({tableName:"songs",data:{title:"Pending deletion",content:"Am"}})).insertId;
    const name=`song-${id}-100.m4a`;
    const path=`/private/performances/${name}`;
    const key=`recording-delete:${id}`;
    recordingFiles.set(path,{path,date:100,bytes:100});
    sqlite.prepare("INSERT INTO settings(key,value) VALUES (?,?)").run(key,JSON.stringify([name]));
    await library.finishPendingRecordingDeletions();
    assert.equal(recordingFiles.has(path),true,"A surviving song keeps its recordings");
    assert.equal(sqlite.prepare("SELECT value FROM settings WHERE key=?").get(key),undefined);
    sqlite.prepare("INSERT INTO settings(key,value) VALUES (?,?)").run(key,JSON.stringify([name]));
    const write=db.transaction;
    let release;
    const pendingWrite=new Promise(resolve=>{
      db.transaction=function(...args){
        db.transaction=write;
        release=()=>write.apply(db,args);
        resolve();
      };
    });
    const startup=library.finishPendingRecordingDeletions();
    await pendingWrite;
    const removed=await new Promise(resolve=>{
      deletionResult=resolve;
      library.requestSongDeletion(id,()=>{deletionResult=undefined;resolve(true);},()=>{});
    });
    assert.equal(removed,true);
    assert.equal(sqlite.prepare("SELECT value FROM settings WHERE key=?").get(key).value,JSON.stringify([name]));
    release();
    await startup;
    await library.finishPendingRecordingDeletions();
    assert.equal(recordingFiles.has(path),false,"Stale startup cleanup must not erase a newly committed recording deletion");
    assert.equal(sqlite.prepare("SELECT value FROM settings WHERE key=?").get(key),undefined);
  }
  const arrangement=(tempo,capo)=>({title:"Two arrangements",content:"Am\nWords",band_name:"Updated",youtube_music:"",youtobe_lesson:"",preferences:{tempo,capo}});
  const backup=library.parseLibraryBackup(JSON.stringify({format:"freetune-library",version:1,songs:[arrangement(80,0),arrangement(120,2)]}));
  observedQueries=[];
  const imported=await library.restoreLibrary(backup);
  assert.equal(observedQueries.filter(({sql})=>sql==="SELECT id FROM bands WHERE name = ? LIMIT 1").length,1);
  observedQueries=undefined;
  assert.equal(imported.added,2,"Distinct arrangements in one backup must both restore");
  const copies=await read({tableName:"songs",filters:"title = ?",parameters:["Two arrangements"]});
  assert.equal(copies.length,2);
  observedQueries=[];
  preferences.usePreferences.getState().updateSong(copies[0].id,{position:42});
  await preferences.flushPreferences();
  const rewritten=observedQueries.filter(({sql})=>sql==="DELETE FROM settings WHERE key LIKE ?").map(({args})=>args[0]);
  observedQueries=undefined;
  assert.deepEqual(rewritten,[`song:${copies[0].id}:%`],"First edit after restore must write only the edited song");
  const repeated=await library.restoreLibrary(backup);
  assert.equal(repeated.added,0,"Reimport must not multiply arrangements");
  assert.deepEqual(Array.from(copies,song=>preferences.usePreferences.getState().songs[song.id].tempo),[80,120]);
  preferences.usePreferences.getState().updateSong(copies[1].id,{tempo:95});
  await library.restoreLibrary(backup);
  assert.equal(preferences.usePreferences.getState().songs[copies[1].id].tempo,120,"Restoration applies backup preferences to existing records");

  const identified = backup.map((song,index)=>({...song,preferences:{...song.preferences,backupId:`test-origin-${index}`}}));
  await library.restoreLibrary(identified);
  assert.equal((await library.restoreLibrary([identified[0]])).added,0);
  assert.equal((await library.restoreLibrary([identified[1]])).added,0);
  // A corrupt second arrangement must not erase saved timing or partially apply the first.
  const timing = {tempo: 96, cues: [{chord: "Am", beats: 2.5}]};
  const timed = chordTiming => ({
    ...identified[1], preferences: {...identified[1].preferences, chordTiming}
  });
  for (const version of [1, 2]) {
    const encode = songs => JSON.stringify({format: "freetune-library", version, songs});
    await library.restoreLibrary(await library.parseLibraryBackupAsync(encode([timed(timing)])));
    const changed = {...identified[0], preferences: {...identified[0].preferences, tempo: 135}};
    const damaged = encode([changed, timed({...timing, cues: [{chord: "Am", beats: 0}]})]);
    await assert.rejects(library.parseLibraryBackupAsync(damaged).then(library.restoreLibrary), /BackupInvalid/);
    assert.throws(() => library.parseLibraryBackup(damaged), /BackupInvalid/);
    await preferences.loadPreferences();
    const stored = preferences.usePreferences.getState().songs;
    assert.equal(stored[copies[0].id].tempo, 80);
    assert.deepEqual(structuredClone(stored[copies[1].id].chordTiming), timing);
  }
  // A damaged identity must not turn an arrangement into an anonymous match.
  for (const version of [1, 2]) {
    for (const invalid of [null, [], "lost", 0, {backupId: []}, {backupId: ""}, {backupId: "bad id"}]) {
      const text = JSON.stringify({
        format: "freetune-library", version,
        songs: [identified[1], {...arrangement(145, 2), preferences: invalid}]
      });
      assert.throws(() => library.parseLibraryBackup(text), /BackupInvalid/);
      await assert.rejects(library.parseLibraryBackupAsync(text).then(library.restoreLibrary), /BackupInvalid/);
    }
  }
  assert.deepEqual(Array.from(copies, song => preferences.usePreferences.getState().songs[song.id].backupId), ["test-origin-0", "test-origin-1"]);
  const legacyArrangements = library.parseLibraryBackup(JSON.stringify({
    format: "freetune-library", version: 1,
    songs: [arrangement(95, 1), arrangement(110, 3)]
  }));
  assert.equal((await library.restoreLibrary(legacyArrangements)).added, 0);
  assert.deepEqual(Array.from(copies, song => preferences.usePreferences.getState().songs[song.id].tempo), [95, 110]);
  await library.exportLibrary();
  const exported = exportedBackups.splice(0).flatMap(text => library.parseLibraryBackup(text));
  const restoredIds = exported.filter(song => song.title === "Two arrangements").map(song => song.preferences.backupId);
  assert.deepEqual(restoredIds.sort(), ["test-origin-0", "test-origin-1"]);
  const mixedArrangements = library.parseLibraryBackup(JSON.stringify({
    format: "freetune-library", version: 2,
    songs: [undefined, "test-origin-0"].map((backupId, index) => ({
      ...arrangement(100, 0),
      preferences: {backupId, tablature: {version:1, tempo:100, beatsPerBar:4,
        notes:[{string:1, tick:0, fret:index ? 7 : 3}]}}
    }))
  }));
  const restoreMixed = async entries => {
    const result = await library.restoreLibrary(entries);
    await preferences.loadPreferences();
    const frets = Array.from(copies, song => preferences.usePreferences.getState().songs[song.id].tablature.notes[0].fret);
    assert.deepEqual([result.added, result.skipped, ...frets], [0, 2, 7, 3],
      "A legacy entry must leave the exact backup identity available regardless of file order");
  };
  failure = "END;";
  try {
    await assert.rejects(library.restoreLibrary(mixedArrangements), /Injected failure/);
  } finally {
    failure = undefined;
  }
  await preferences.loadPreferences();
  assert.deepEqual(Array.from(copies, song => preferences.usePreferences.getState().songs[song.id].tempo), [95, 110]);
  await restoreMixed([...mixedArrangements].reverse());
  await restoreMixed(mixedArrangements);
  await restoreMixed(mixedArrangements);
  // Two local copies can share one origin. A single exact match needs only one row.
  preferences.usePreferences.getState().updateSong(copies[1].id, {backupId:"test-origin-0"});
  await preferences.flushPreferences();
  await restoreMixed(mixedArrangements);
  await restoreMixed([...mixedArrangements].reverse());
  preferences.usePreferences.getState().updateSong(copies[1].id, {backupId:"test-origin-1"});
  await preferences.flushPreferences();
  // Only the first local row can accept the incoming identified arrangement.
  for (const entries of [[...mixedArrangements].reverse(), mixedArrangements]) {
    preferences.usePreferences.getState().removeSong(copies[0].id);
    await preferences.flushPreferences();
    await restoreMixed(entries);
    assert.deepEqual(Array.from(copies, song => preferences.usePreferences.getState().songs[song.id].backupId), ["test-origin-0", "test-origin-1"]);
    await restoreMixed(entries);
  }
  assert.equal((await library.restoreLibrary(identified)).added, 0);
  assert.equal((await read({tableName:"songs",filters:"title = ?",parameters:["Two arrangements"]})).length,2,"Numbered parts retain distinct record identities on reimport");
  for(const row of copies) { await remove({tableName:"songs",filters:"id = ?",parameters:[row.id]}); preferences.usePreferences.getState().removeSong(row.id); }
  await preferences.flushPreferences();
  await new Promise(resolve => db.transaction(()=>{},undefined,resolve));
  const experience = () => sqlite.prepare("SELECT value FROM settings WHERE key = 'experience'").get().value;
  const initialZoom = preferences.usePreferences.getState().playGuitarZoom;
  const zoom = initialZoom === 1 ? 1.1 : 1;
  preferences.usePreferences.getState().update({playGuitarZoom:zoom});
  await preferences.flushPreferences();
  assert.equal(JSON.parse(experience()).playGuitarZoom,zoom);
  const globalRow = () => sqlite.prepare("SELECT rowid FROM settings WHERE key='experience'").get().rowid;
  const beforeSongEdit = globalRow();
  preferences.usePreferences.getState().updateSong(copies[0].id,{position:5});
  await preferences.flushPreferences();
  assert.equal(globalRow(),beforeSongEdit,"Song edits must not replace unchanged global settings");
  preferences.usePreferences.getState().removeSong(copies[0].id);
  preferences.usePreferences.getState().update({playGuitarZoom:initialZoom});
  await preferences.flushPreferences();
  assert.equal(JSON.parse(experience()).playGuitarZoom,initialZoom);
  const damagedRows = () => sqlite.prepare("SELECT value FROM settings WHERE key LIKE 'experience:damaged:%' ORDER BY rowid").all().map(row => row.value);
  const originals = [];
  for (const raw of ['{"songs":{"17":{"tempo":105}}', "null", "[]", "", '{"songs":[{"tempo":105}]}']) {
    sqlite.prepare("INSERT OR REPLACE INTO settings (key,value) VALUES ('experience',?)").run(raw);
    await preferences.loadPreferences();
    await preferences.flushPreferences();
    await preferences.flushPreferences();
    assert.equal(experience(), raw);
    assert.equal(preferences.usePreferences.getState().saveError, true);
    if (!originals.length) {
      failure = "END;";
      await preferences.flushPreferences(true);
      failure = undefined;
      assert.equal(experience(), raw);
      assert.deepEqual(damagedRows(), []);
      assert.equal(preferences.usePreferences.getState().saveError, true);
    } else {
      preferences.usePreferences.getState().update({ tunerReference: 442 });
    }
    await preferences.flushPreferences();
    assert.equal(JSON.parse(experience()).tunerReference, originals.length ? 442 : 440);
    assert.equal(preferences.usePreferences.getState().saveError, false);
    originals.push(raw);
    assert.deepEqual(damagedRows(), originals);
    await preferences.loadPreferences();
    assert.equal(preferences.usePreferences.getState().saveError, false);
  }
  for (const invalidId of ["bad", "019", "0", "9007199254740993"]) {
    const raw = JSON.stringify({tunerReference:441, songs:{19:{tempo:117}, [invalidId]:{tempo:88}}});
    sqlite.prepare("INSERT OR REPLACE INTO settings (key,value) VALUES ('experience',?)").run(raw);
    failure = "END;";
    await assert.rejects(preferences.loadPreferences(), /Injected failure/);
    failure = undefined;
    assert.equal(experience(), raw);
    assert.deepEqual(damagedRows(), originals);
    assert.equal(preferences.usePreferences.getState().songs[19], undefined);
    await preferences.loadPreferences();
    const state = preferences.usePreferences.getState();
    assert.equal(state.tunerReference, 441);
    assert.equal(state.songs[19].tempo, 117);
    assert.equal(state.songs[invalidId], undefined);
    assert.equal(state.saveError, true);
    originals.push(raw);
    assert.deepEqual(damagedRows(), originals);
    state.update({tunerReference:445});
    await preferences.flushPreferences();
    await preferences.loadPreferences();
    assert.equal(preferences.usePreferences.getState().songs[19].tempo, 117);
    assert.equal(preferences.usePreferences.getState().saveError, false);
    assert.deepEqual(damagedRows(), originals);
    preferences.usePreferences.getState().removeSong(19);
    await preferences.flushPreferences();
  }
  // A mixed database may contain two arrangements for the same SQLite ID.
  const oldArrangement = {tempo:91, backupId:"original:17", chordTiming:timing};
  for (const current of [oldArrangement, {tempo:135}, {...oldArrangement, backupId:"other:17"}]) {
    const raw = JSON.stringify({songs:{17:oldArrangement, 18:{tempo:122}}});
    const insert = sqlite.prepare("INSERT OR REPLACE INTO settings (key,value) VALUES (?,?)");
    insert.run("experience", raw);
    const document = JSON.stringify(current);
    insert.run("song:17:0", document.slice(0, 5));
    insert.run("song:17:1", document.slice(5));
    failure = "END;";
    await assert.rejects(preferences.loadPreferences(), /Injected failure/);
    failure = undefined;
    assert.equal(experience(), raw);
    assert.deepEqual(damagedRows(), originals);
    if (current !== oldArrangement) originals.push(raw);
    for (let attempt = 0; attempt < 2; attempt++) {
      await preferences.loadPreferences();
      const state = preferences.usePreferences.getState();
      assert.equal(state.songs[17].tempo, current.tempo);
      assert.equal(state.songs[17].backupId, current.backupId);
      assert.equal(state.songs[18].tempo, 122);
      assert.equal(state.saveError, false);
      assert.deepEqual(damagedRows(), originals);
    }
    preferences.usePreferences.getState().removeSong(17);
    preferences.usePreferences.getState().removeSong(18);
    await preferences.flushPreferences();
  }
  for (const storage of ["legacy", "chunks"]) for (const duplicate of [false, true]) {
    const padded = {tempo:88, opened:9, favorite:true, backupId:"padded:19"};
    const source = {"0019":padded};
    if (duplicate) source[19] = {tempo:117, opened:5};
    const insert = sqlite.prepare("INSERT OR REPLACE INTO settings (key,value) VALUES (?,?)");
    const raw = JSON.stringify(storage === "legacy" ? {songs:source} : {tunerReference:441});
    insert.run("experience", raw);
    if (storage === "chunks") {
      const text = JSON.stringify(padded);
      insert.run("song:0019:0", text.slice(0, 6));
      insert.run("song:0019:1", text.slice(6));
      if (duplicate) insert.run("song:19:0", JSON.stringify(source[19]));
    }
    const readRows = () => sqlite.prepare("SELECT key,value FROM settings ORDER BY key").all();
    const before = readRows();
    failure = "END;";
    await assert.rejects(preferences.loadPreferences(), /Injected failure/);
    failure = undefined;
    assert.deepEqual(readRows(), before);
    for (let attempt = 0; attempt < 2; attempt++) {
      await preferences.loadPreferences();
      const saved = preferences.usePreferences.getState().songs;
      assert.equal(saved["0019"], undefined);
      assert.equal(saved[19].tempo, duplicate ? 117 : 88);
      assert.equal(saved[19].backupId, duplicate ? undefined : padded.backupId);
      assert.equal(saved[19].opened, 9);
      assert.equal(saved[19].favorite, true);
      if (storage === "chunks") assert.equal(experience(), raw);
    }
    if (duplicate && storage === "chunks") {
      const parts = sqlite.prepare("SELECT value FROM settings WHERE key LIKE 'conflict:%:song:0019:%' ORDER BY key").all();
      assert.deepEqual(JSON.parse(parts.map(part => part.value).join("")), padded);
    }
    if (duplicate && storage === "legacy") assert.ok(damagedRows().includes(raw));
    preferences.usePreferences.getState().removeSong(19);
    await preferences.flushPreferences();
    await preferences.loadPreferences();
    assert.deepEqual(Object.keys(preferences.usePreferences.getState().songs), []);
  }
  const beforeMigration = preferences.usePreferences.getState().songs;
  for (const invalid of [
    null, [{ tempo: 70 }], 123, "unreadable",
    { backupId: "invalid id" },
    { chordTiming: { ...timing, cues: [...timing.cues, { chord: "F", beats: 0 }] } }
  ]) {
    const damaged = JSON.stringify({ songs: { 1: { tempo: 105 }, 17: invalid } });
    sqlite.prepare("INSERT OR REPLACE INTO settings (key,value) VALUES (?,?)").run("experience", damaged);
    await assert.rejects(preferences.loadPreferences(), /PreferenceReadFailed/);
    assert.equal(sqlite.prepare("SELECT value FROM settings WHERE key = 'experience'").get().value, damaged);
    assert.equal(preferences.usePreferences.getState().songs, beforeMigration);
    assert.equal(preferences.usePreferences.getState().saveError, true);
  }
  const legacy = JSON.stringify({instrument:"chromatic",songs:Object.fromEntries(Array.from({length:144},(_,i)=>[i+1,{cover:"data:image/jpeg;base64,"+"a".repeat(15000),favorite:true,capo:2}]))});
  sqlite.prepare("INSERT OR REPLACE INTO settings (key,value) VALUES (?,?)").run("experience",legacy);
  await assert.rejects(read({tableName:"settings",filters:"key = ?",parameters:["experience"]}), /CursorWindow/);
  failure="END;";
  await assert.rejects(preferences.loadPreferences(), /Injected failure/);
  failure=undefined;
  assert.equal(sqlite.prepare("SELECT value FROM settings WHERE key = 'experience'").get().value,legacy);
  assert.equal(Object.keys(preferences.usePreferences.getState().songs).length,0);
  await preferences.loadPreferences();
  assert.equal(Object.keys(preferences.usePreferences.getState().songs).length,144);
  assert.equal(preferences.usePreferences.getState().saveError, false, "Successful reload clears the read error");
  assert.equal(preferences.usePreferences.getState().songs[144].capo,2);
  assert.equal(sqlite.prepare("SELECT count(*) AS n FROM settings WHERE key LIKE 'song:%'").get().n,144);
  assert.ok(sqlite.prepare("SELECT length(value) AS n FROM settings WHERE key = 'experience'").get().n < 4096);
  preferences.usePreferences.getState().updateSong(144,{cover:"data:image/jpeg;base64,"+"z".repeat(290000)});
  preferences.flushPreferences();
  await new Promise((resolve,reject)=>db.transaction(()=>{},reject,resolve));
  observedQueries = [];
  preferences.usePreferences.getState().updateSong(144, { position: 420 });
  await preferences.flushPreferences();
  const updatedChunks = observedQueries.filter(({ args, sql }) =>
    sql.startsWith("INSERT") && /^song:144:\d+$/.test(args?.[0])
  );
  observedQueries = undefined;
  assert.equal(updatedChunks.length, 1, "A reading position should update one SQLite chunk");
  const loadSong144 = () => JSON.parse(sqlite.prepare(
    "SELECT value FROM settings WHERE key LIKE 'song:144:%' ORDER BY CAST(substr(key, 10) AS INTEGER)"
  ).all().map(({ value }) => value).join(""));
  failure = "END;";
  preferences.usePreferences.getState().updateSong(144, { position: 600 });
  await preferences.flushPreferences();
  assert.equal(preferences.usePreferences.getState().saveError, true);
  assert.equal(loadSong144().position, 420);
  failure = undefined;
  await preferences.flushPreferences();
  assert.equal(loadSong144().position, 600);
  preferences.usePreferences.setState({songs:{}});
  await preferences.loadPreferences();
  assert.equal(preferences.usePreferences.getState().songs[144].cover.length,290023);
  assert.equal(preferences.usePreferences.getState().songs[144].position,600);
  preferences.usePreferences.getState().updateSong(144, { position: 610 });
  await preferences.flushPreferences();
  preferences.usePreferences.getState().updateSong(144, { cover: "" });
  await preferences.flushPreferences();
  assert.equal(sqlite.prepare("SELECT count(*) AS n FROM settings WHERE key LIKE 'song:144:%'").get().n, 1);
  assert.equal(loadSong144().position, 610);
  assert.equal(preferences.usePreferences.getState().songs[1].favorite,true);
  console.log("SQLite preference migration passed: oversized legacy read reproduced, rollback preserved legacy data, chunked migration and multi-part cover reload passed.");
  const reviewFailures=[];
  try {
    sqlite.exec("DELETE FROM settings; DELETE FROM songs;");
    sqlite.prepare("INSERT INTO settings (key,value) VALUES (?,?)").run("experience",JSON.stringify({songs:{}}));
    await preferences.loadPreferences();
    const library=load("src/components/library-files.ts");
    const imported=library.parseLibraryBackup(JSON.stringify({format:"freetune-library",version:1,songs:[{title:"Restored",content:"Am\nWords",band_name:"",youtube_music:"",youtobe_lesson:"",preferences:{cover:"data:image/jpeg;base64,/9j/2Q=="}}]}));
    await library.restoreLibrary(imported);
    const id=(await read({tableName:"songs"}))[0].id;
    await remove({tableName:"songs",filters:"id = ?",parameters:[id]});
    preferences.usePreferences.getState().removeSong(id);
    preferences.flushPreferences();
    await new Promise((resolve,reject)=>db.transaction(()=>{},reject,resolve));
    assert.equal(sqlite.prepare("SELECT count(*) AS n FROM settings WHERE key LIKE ?").get(`song:${id}:%`).n,0);
    await preferences.loadPreferences();
    assert.equal(preferences.usePreferences.getState().songs[id],undefined);
  } catch(error) {reviewFailures.push(`restore/delete: ${error.message}`);}
  try {
    const saved=await create({tableName:"songs",data:{title:"Legacy",content:"Am\nWords",youtube_music:null,youtobe_lesson:null,search_text_lower:"legacy"}});
    const legacy=(await read({tableName:"songs",filters:"id = ?",parameters:[saved.insertId]}))[0];
    assert.equal(legacy.youtube_music,null);assert.equal(legacy.youtobe_lesson,null);
    const submit=load("src/screens/create-song-chords/formik/on-sabmit.tsx").default;
    await submit({}, {...legacy,title:"Edited legacy",fk_band:{id:"",name:"",search_text_lower:""},cover:""},{replace(){}});
    const edited=(await read({tableName:"songs",filters:"id = ?",parameters:[saved.insertId]}))[0];
    assert.equal(edited.title,"Edited legacy");assert.equal(edited.youtube_music,null);assert.equal(edited.youtobe_lesson,null);
  } catch(error) {reviewFailures.push(`nullable edit: ${error.message}`);}
  try {
    const name="x".repeat(1001);
    const backup=library.parseLibraryBackup(JSON.stringify({format:"freetune-library",version:1,songs:[{title:"Restored long performer",content:"Am\nWords",band_name:name,youtube_music:"",youtobe_lesson:""}]}));
    await library.restoreLibrary(backup);
    const row=sqlite.prepare("SELECT s.*, b.name AS band_name FROM songs s LEFT JOIN bands b ON b.id=s.band_id WHERE s.title = ?").get("Restored long performer");
    const original={...row,cover:"",fk_band:{id:String(row.band_id),name:row.band_name,search_text_lower:row.band_name.toLowerCase()}};
    const submit=load("src/screens/create-song-chords/formik/on-sabmit.tsx").default;
    assert.equal(await submit({}, {...original,title:"Renamed restored song"},{replace(){}},undefined,original),true);
    assert.equal(sqlite.prepare("SELECT s.title, b.name FROM songs s JOIN bands b ON b.id=s.band_id WHERE s.id = ?").get(row.id).name,name);
    assert.equal(sqlite.prepare("SELECT title FROM songs WHERE id = ?").get(row.id).title,"Renamed restored song");
  } catch(error) {reviewFailures.push(`legacy field edit: ${error.message}`);}
  assert.deepEqual(reviewFailures,[]);
  console.log("SQLite review regressions passed: real NULL video fields edit successfully; restored/deleted covers and preferences stay deleted after reload.");
  const submit=load("src/screens/create-song-chords/formik/on-sabmit.tsx").default;
  const padded="\n".repeat(2100000)+"Words";
  const rowsBefore=sqlite.prepare("SELECT count(*) AS n FROM songs").get().n;
  const previousError=console.error;
  let paddedSaved;
  try {
    console.error=()=>{};
    paddedSaved=await submit({}, {id:0,title:"Padded",content:padded,youtube_music:"",youtobe_lesson:"",cover:"",fk_band:{id:"",name:"",search_text_lower:""}}, {replace(){}});
  } finally {console.error=previousError;}
  assert.equal(paddedSaved,false,"Raw whitespace must not bypass the save size check");
  assert.equal(sqlite.prepare("SELECT count(*) AS n FROM songs").get().n,rowsBefore);
  const aligned="\n  C      G\n  Hello  world  \n\n";
  assert.equal(await submit({}, {id:0,title:"Aligned whitespace",content:aligned,youtube_music:"",youtobe_lesson:"",cover:"",fk_band:{id:"",name:"",search_text_lower:""}}, {replace(){}}),true);
  const alignedSaved=sqlite.prepare("SELECT content FROM songs WHERE title = ?").get("Aligned whitespace");
  assert.equal(alignedSaved.content,aligned,"Validation must preserve stored chord indentation and blank lines");
  assert.equal(library.parseLibraryBackup(JSON.stringify({format:"freetune-library",version:2,songs:[{title:"Aligned whitespace",content:alignedSaved.content,band_name:"",youtube_music:"",youtobe_lesson:""}]}))[0].content,aligned);
  console.log("Raw save size and whitespace-preserving backup round trip passed against SQLite.");
  for (const editing of [false,true]) {
    sqlite.exec("DELETE FROM settings; DELETE FROM songs; DELETE FROM bands;");
    sqlite.prepare("INSERT INTO settings (key,value) VALUES (?,?)").run("experience",JSON.stringify({songs:{}}));
    await preferences.loadPreferences();preferences.usePreferences.setState({saveError:false});
    let id=0;
    if(editing) id=(await create({tableName:"songs",data:{title:"Before",content:"Am\nOriginal",youtube_music:"",youtobe_lesson:""}})).insertId;
    const values={id,title:"Atomic",content:"F#m\nWords",youtube_music:"",youtobe_lesson:"",cover:"data:image/jpeg;base64,/9j/2Q==",capo:2,sourceTuning:"D A D G B E",contentSource:{name:"Shazam",url:"https://www.shazam.com/track/123",credit:"Attribution"},fk_band:{id:"",name:"Atomic artist",search_text_lower:"atomic artist"}};
    let navigated=false,closed=false;alerts.length=0;
    failure="INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)";
    await submit({},values,{replace(){navigated=true;}},()=>{closed=true;});
    preferences.flushPreferences();await new Promise((resolve,reject)=>db.transaction(()=>{},reject,resolve));
    failure=undefined;
    assert.equal(navigated,false);assert.equal(closed,false);
    assert.ok(!alerts.some(args=>["ElementAdded","ElementChanged"].includes(args[0])));
    const rows=await read({tableName:"songs"});
    assert.equal(rows.length,editing?1:0);if(editing)assert.equal(rows[0].title,"Before");
    assert.equal((await read({tableName:"bands"})).length,0);
    assert.equal(preferences.usePreferences.getState().songs[id]?.capo,undefined);
    await submit({},values,{replace(){navigated=true;}},()=>{closed=true;});
    const savedRows=await read({tableName:"songs"});assert.equal(savedRows.length,1);assert.equal(savedRows[0].title,"Atomic");
    preferences.usePreferences.setState({songs:{}});await preferences.loadPreferences();
    assert.equal(preferences.usePreferences.getState().songs[savedRows[0].id].capo,2);
    assert.equal(preferences.usePreferences.getState().songs[savedRows[0].id].contentSource.credit,"Attribution");
  }
  console.log("Atomic song saves passed: settings failures roll back song, artist and metadata; retry commits both create and edit completely.");
  sqlite.exec("DELETE FROM settings; DELETE FROM songs; DELETE FROM bands;");
  sqlite.prepare("INSERT INTO settings (key,value) VALUES (?,?)").run("experience",JSON.stringify({songs:{}}));
  await preferences.loadPreferences();
  const concurrentId=(await create({tableName:"songs",data:{title:"Concurrent",content:"Am\nWords"}})).insertId;
  preferences.usePreferences.getState().updateSong(concurrentId,{favorite:false});
  await preferences.flushPreferences();
  const originalTransaction=db.transaction;
  db.transaction=function(body,error,success){
    return originalTransaction.call(db,body,error,()=>{
      db.transaction=originalTransaction;
      preferences.usePreferences.getState().updateSong(concurrentId,{favorite:true,tempo:140,transpose:3});
      success?.();
    });
  };
  await submit({}, {id:concurrentId,tempo:100,title:"Concurrent edited",content:"Am\nWords",youtube_music:"",youtobe_lesson:"",cover:"",fk_band:{id:"",name:"",search_text_lower:""}}, {replace(){}});
  await preferences.flushPreferences();
  assert.equal(preferences.usePreferences.getState().songs[concurrentId].favorite,true,"Editor commit must preserve the later favorite change");
  preferences.usePreferences.setState({songs:{}});await preferences.loadPreferences();
  assert.equal(preferences.usePreferences.getState().songs[concurrentId].favorite,true,"Later favorite change must persist in SQLite");
  assert.equal(preferences.usePreferences.getState().songs[concurrentId].tempo,140);
  assert.equal(preferences.usePreferences.getState().songs[concurrentId].transpose,3);
  console.log("Concurrent editor favorite, tempo and transpose regression passed in state and actual SQLite.");
  const restoreSettings = library.parseLibraryBackup(JSON.stringify({format:"freetune-library",version:2,songs:[{title:"Concurrent edited",content:"Am\nWords",band_name:"",youtube_music:"",youtobe_lesson:"",preferences:{tempo:90,favorite:false,capo:2}}]}));
  db.transaction=function(body,error,success){
    return originalTransaction.call(db,body,error,()=>{
      db.transaction=originalTransaction;
      preferences.usePreferences.getState().updateSong(concurrentId,{favorite:false,tempo:155,transpose:4});
      success?.();
    });
  };
  const restoredSettings=await library.restoreLibrary(restoreSettings);
  assert.equal(restoredSettings.added,0);
  assert.equal(restoredSettings.skipped,1);
  await preferences.flushPreferences();
  for (const reload of [false,true]) {
    if(reload){preferences.usePreferences.setState({songs:{}});await preferences.loadPreferences();}
    const current=preferences.usePreferences.getState().songs[concurrentId];
    assert.equal(current.tempo,155,"Restore must retain tempo changed after its write");
    assert.equal(current.favorite,false);
    assert.equal(current.transpose,4);
    assert.equal(current.capo,2,"Unchanged fields still restore from backup");
  }
  console.log("Concurrent backup restore preserves newer settings in state and actual SQLite after reload.");
  const restoring = library.restoreLibrary(restoreSettings);
  preferences.usePreferences.getState().updateSong(concurrentId,{tempo:165,favorite:true});
  await restoring;
  await preferences.flushPreferences();
  for (const reload of [false,true]) {
    if (reload) { preferences.usePreferences.setState({songs:{}}); await preferences.loadPreferences(); }
    const current = preferences.usePreferences.getState().songs[concurrentId];
    assert.equal(current.tempo,165,"Restore must retain edits made while matching songs");
    assert.equal(current.favorite,true);
    assert.equal(current.transpose,0,"Untouched fields must still come from backup");
  }
  db.transaction=function(body,error,success){
    db.transaction=originalTransaction;
    return originalTransaction.call(db,tx=>{
      body(tx);
      preferences.usePreferences.getState().updateSong(concurrentId,{tempo:175,transpose:5});
    },error,success);
  };
  await submit({}, {id:concurrentId,tempo:100,capo:3,title:"Concurrent edited",content:"Am\nWords",youtube_music:"",youtobe_lesson:"",cover:"",fk_band:{id:"",name:"",search_text_lower:""}}, {replace(){}});
  await preferences.flushPreferences();
  for (const reload of [false,true]) {
    if (reload) { preferences.usePreferences.setState({songs:{}}); await preferences.loadPreferences(); }
    const current = preferences.usePreferences.getState().songs[concurrentId];
    assert.equal(current.tempo,175,"Editor must retain edits made while updating the song");
    assert.equal(current.transpose,5);
    assert.equal(current.capo,3);
  }
  preferences.usePreferences.getState().removeSong(concurrentId);
  await preferences.flushPreferences();
  const firstRestore = library.restoreLibrary(restoreSettings);
  preferences.usePreferences.getState().updateSong(concurrentId,{favorite:true});
  await firstRestore;
  await preferences.flushPreferences();
  preferences.usePreferences.setState({songs:{}});await preferences.loadPreferences();
  assert.equal(preferences.usePreferences.getState().songs[concurrentId].favorite,true);
  assert.equal(preferences.usePreferences.getState().songs[concurrentId].tempo,90,"First favorite edit must not reset restored tempo");
  db.transaction=function(body,error,success){
    return originalTransaction.call(db,body,error,()=>{
      db.transaction=originalTransaction;
      // Delete the song after its restore transaction writes the metadata.
      sqlite.prepare("DELETE FROM songs WHERE id=?").run(concurrentId);
      preferences.usePreferences.getState().removeSong(concurrentId);
      success?.();
    });
  };
  await library.restoreLibrary(restoreSettings);
  assert.equal(preferences.usePreferences.getState().songs[concurrentId],undefined,"Restore must not republish preferences deleted during commit");
  await preferences.flushPreferences();
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM settings WHERE key LIKE ?").get(`song:${concurrentId}:%`).n,0);
  await preferences.loadPreferences();
  assert.equal(preferences.usePreferences.getState().songs[concurrentId],undefined,"Reload must not resurrect deleted preferences");

  const staleId=(await create({tableName:"songs",data:{title:"Deleted",content:"Am\nWords"}})).insertId;
  await remove({tableName:"songs",filters:"id = ?",parameters:[staleId]});
  alerts.length=0;let staleClosed=false;
  const staleSaved=await submit({}, {id:staleId,title:"Draft after deletion",content:"Am\nNew words",youtube_music:"",youtobe_lesson:"",cover:"",fk_band:{id:"",name:"Missing-row artist",search_text_lower:"missing-row artist"}}, {replace(){}},()=>{staleClosed=true;});
  assert.equal(staleSaved,false,"Updating a missing song must not report success");
  assert.equal(staleClosed,false,"Missing-row save must keep the draft open");
  assert.ok(!alerts.some(args=>args[0]==="ElementChanged"));
  assert.equal((await read({tableName:"bands"})).length,0,"Missing-row save must roll back artist insertion");
  assert.equal(sqlite.prepare("SELECT count(*) AS n FROM settings WHERE key LIKE ?").get(`song:${staleId}:%`).n,0);
  console.log("Missing-row save regression passed: real SQLite zero-row update rejects and preserves the editor without orphan metadata.");
  sqlite.exec("DELETE FROM settings; DELETE FROM songs; DELETE FROM bands;");
  preferences.usePreferences.setState({songs:{}});
  const exportId=(await create({tableName:"songs",data:{title:"Concurrent export",content:"Am\nWords"}})).insertId;
  const originalReadTransaction=db.readTransaction;
  let releaseSnapshot;
  const snapshotReady=new Promise(resolve=>{
    db.readTransaction=function(body,error,success){
      db.readTransaction=originalReadTransaction;
      return originalReadTransaction.call(db,body,error,()=>{releaseSnapshot=success;resolve();});
    };
  });
  const editingExport=library.exportLibrary();
  await snapshotReady;
  await submit({}, {id:exportId,tempo:137,title:"New title",content:"G\nNew words",youtube_music:"",youtobe_lesson:"",cover:"",fk_band:{id:"",name:"",search_text_lower:""}}, {replace(){}});
  assert.equal(preferences.usePreferences.getState().songs[exportId].tempo,137);
  releaseSnapshot();
  await assert.rejects(editingExport,/FileSaveError/);
  assert.equal(exportedBackups.length,0);
  await library.exportLibrary();
  const [afterEdit]=library.parseLibraryBackup(exportedBackups.pop());
  assert.equal(afterEdit.content,"G\nNew words");
  assert.equal(afterEdit.preferences.tempo,137);
  preferences.usePreferences.getState().removeSong(exportId);
  await preferences.flushPreferences();
  const exporting=library.exportLibrary().then(()=>true, error=>{
    assert.equal(error.message,"FileSaveError");
    return false;
  });
  const removedDuringExport=await new Promise(resolve=>{
    deletionResult=resolve;
    library.requestSongDeletion(exportId,()=>{deletionResult=undefined;resolve(true);},()=>{});
  });
  assert.equal(removedDuringExport,true);
  const savedDuringDeletion=await exporting;
  await preferences.flushPreferences();
  assert.equal(sqlite.prepare("SELECT count(*) AS n FROM settings WHERE key LIKE ?").get(`song:${exportId}:%`).n,0,"Export must not recreate deleted settings");
  assert.equal(preferences.usePreferences.getState().songs[exportId],undefined);
  assert.equal(savedDuringDeletion,false);
  assert.equal(exportedBackups.length,0);
  await preferences.loadPreferences();
  assert.equal(preferences.usePreferences.getState().songs[exportId],undefined);
  {
    const links={youtube_music:"https://youtu.be/dQw4w9WgXcQ",youtobe_lesson:"https://youtu.be/abcdefghijk"};
    const boundary={title:"Am",content:"歌".repeat(400000-2-links.youtube_music.length-links.youtobe_lesson.length),band_name:"",...links};
    await library.restoreLibrary(library.parseLibraryBackup(JSON.stringify({format:"freetune-library",version:1,songs:[boundary]})));
    const songRow=sqlite.prepare("SELECT * FROM songs WHERE title='Am'").get();
    const form={...songRow,cover:"",fk_band:{id:"",name:"",search_text_lower:""}};
    const smallTab={version:1,tempo:90,beatsPerBar:4,notes:[{string:0,fret:0,tick:0}]};
    const {songFormValidator}=load("src/screens/create-song-chords/formik/validation-schema.tsx");
    const validate=songFormValidator(String,form);
    assert.deepEqual(Object.keys(await validate({...form,title:"Dm"})),[]);
    assert.equal((await validate({...form,title:"Am7"})).title,"FileTooLarge");
    assert.equal(await submit({}, {...form,title:"Dm"},{replace(){}},undefined,form),true);
    assert.equal(await submit({}, {...form,title:"Am7"},{replace(){}},undefined,form),false);
    const tabApi=load("src/components/tablature-library.ts");
    await assert.rejects(tabApi.saveTablature({id:form.id,title:"Am9",tablature:smallTab}),/FileTooLarge/);
    assert.equal(sqlite.prepare("SELECT title FROM songs WHERE id=?").get(form.id).title,"Dm");
    assert.equal(preferences.usePreferences.getState().songs[form.id].tablature,undefined);
    await library.exportLibrary();
    const [roundTrip]=library.parseLibraryBackup(exportedBackups.pop());
    assert.equal(roundTrip.title,"Dm");
    assert.equal(roundTrip.youtube_music,links.youtube_music);
    assert.equal(roundTrip.youtobe_lesson,links.youtobe_lesson);
    const ascii="E|---0---\nB|-------\nG|-------\nD|-------\nA|-------\nE|-------";
    const scoreRow={...boundary,title:"Em",content:ascii,band_name:"界".repeat(boundary.content.length-ascii.length)};
    await library.restoreLibrary(library.parseLibraryBackup(JSON.stringify({format:"freetune-library",version:1,songs:[scoreRow]})));
    const scoreSong=sqlite.prepare("SELECT * FROM songs WHERE title='Em'").get();
    const withScore={...scoreSong,cover:"",fk_band:{id:String(scoreSong.band_id),name:scoreRow.band_name,search_text_lower:scoreRow.band_name}};
    assert.deepEqual(Object.keys(await songFormValidator(String,withScore)(withScore)),[]);
    assert.equal(await submit({},withScore,{replace(){}},undefined,withScore),false,"Generated preview must still fit the backup row");
    assert.equal(sqlite.prepare("SELECT content FROM songs WHERE id=?").get(scoreSong.id).content,ascii);
    await remove({tableName:"songs",filters:"id = ?",parameters:[scoreSong.id]});
    preferences.usePreferences.getState().removeSong(scoreSong.id);
    await remove({tableName:"songs",filters:"id = ?",parameters:[form.id]});
    preferences.usePreferences.getState().removeSong(form.id);
    await preferences.flushPreferences();
  }
  const largeTitle="界".repeat(399000);
  const legacyExport=library.parseLibraryBackup(JSON.stringify({format:"freetune-library",version:1,songs:[{title:largeTitle,content:"Am\nWords",band_name:"",youtube_music:"",youtobe_lesson:""}]}));
  await library.restoreLibrary(legacyExport);
  await library.exportLibrary();
  assert.equal(exportedBackups.length,1,"Legacy export must produce one valid backup");
  assert.equal(library.parseLibraryBackup(exportedBackups[0])[0].title.length,399000);
  const legacyTabs=load("src/components/tablature-library.ts");
  for(const term of [largeTitle.slice(0,16666),largeTitle.slice(0,16667),largeTitle]) {
    const matches=await read(recent.libraryQuery(term));
    assert.equal(matches.length,1);
    assert.equal(matches[0].title,largeTitle);
    assert.deepEqual(Array.from(await legacyTabs.listTablatureSongs(term,false),song=>song.id),[matches[0].id]);
  }
  assert.equal((await read(recent.libraryQuery("!".repeat(30000)))).length,0);
  assert.equal((await legacyTabs.listTablatureSongs("%_".repeat(15000),false)).length,0);
  assert.equal(exportFiles.size,0,"Export must clean its temporary file");
  console.log("Legacy CJK export passed under the aggregate 2 MiB row budget; backup round trip preserves the title.");
  await preferences.flushPreferences();
  sqlite.exec("DELETE FROM settings; DELETE FROM songs; DELETE FROM bands;");
  sqlite.prepare("INSERT INTO settings (key,value) VALUES (?,?)").run("experience",JSON.stringify({songs:{}}));
  await preferences.loadPreferences();
  const tabs = load("src/components/tablature-library.ts");
  const pageIds = Array.from({length:31},(_,i)=>Number(sqlite.prepare(
    "INSERT INTO songs(title,content,search_text_lower) VALUES (?,?,?)"
  ).run(i===30?"Page B":"Page A","Am",i===30?"page b":"page a").lastInsertRowid));
  assert.equal((await tabs.listTablatureSongs("Page",false)).length,30);
  assert.equal((await tabs.listTablatureSongs("Page A",false,0,true)).length,30);
  const withNext = await tabs.listTablatureSongs("Page",false,0,true);
  assert.deepEqual(Array.from(withNext,row=>row.id),pageIds);
  assert.deepEqual(Array.from(await tabs.listTablatureSongs("Page",false,30,true),row=>row.id),[pageIds[30]]);
  for(const id of pageIds) sqlite.prepare("DELETE FROM songs WHERE id = ?").run(id);
  const tabModel = load("src/components/tablature.ts");
  const practice = {...load("src/components/tablature-practice.ts").defaultTabPractice(),metronome:true,countInBars:2,trainer:{enabled:true,startBpm:55,targetBpm:90,stepBpm:5,repeats:4}};
  const legacyTab = {version:1,tempo:90,beatsPerBar:4,notes:[{string:0,fret:0,tick:0},{string:5,fret:7,tick:24}]};
  const tab = tabModel.normalizeTablature(legacyTab);
  const scoreForm = {title:"Мелодия 🎸",cover:"",fk_band:{id:"",name:"",search_text_lower:""}};
  const scoreOnly = "E|---0---\nB|-------\nG|-------\nD|-------\nA|-------\nE|-------";
  assert.equal(await submit({}, {...scoreForm,content:scoreOnly},{replace(){}}),true);
  const importedRow = sqlite.prepare("SELECT id,content FROM songs WHERE title=?").get(scoreForm.title);
  const importedScore = preferences.usePreferences.getState().songs[importedRow.id].tablature;
  assert.equal(importedScore.sourceText,scoreOnly);
  assert.equal(importedRow.content,tabModel.tablatureText(importedScore),"A score without lyrics needs a nonempty library preview");
  sqlite.prepare("UPDATE songs SET content='' WHERE id=?").run(importedRow.id);
  const beforeRepair = preferences.usePreferences.getState().songs;
  failure="UPDATE songs SET content = ? WHERE id = ? AND content = ''";
  try {
    await assert.rejects(preferences.loadPreferences(),/Injected failure/);
    assert.equal(preferences.usePreferences.getState().songs,beforeRepair);
    assert.equal(sqlite.prepare("SELECT content FROM songs WHERE id=?").get(importedRow.id).content,"");
  } finally {
    failure=undefined;
  }
  await preferences.loadPreferences();
  assert.equal(sqlite.prepare("SELECT content FROM songs WHERE id=?").get(importedRow.id).content,importedRow.content,"Recover empty text from an older score-only save");
  exportedBackups.length=0;
  await library.exportLibrary();
  const scoreBackup = library.parseLibraryBackup(exportedBackups.pop());
  assert.equal(scoreBackup[0].content,importedRow.content);
  assert.equal(scoreBackup[0].preferences.tablature.sourceText,scoreOnly);
  assert.equal((await library.restoreLibrary(scoreBackup)).added,0);
  const words="Первая строка 🎵\n[Am]Приспів";
  assert.equal(await submit({}, {...scoreForm,id:importedRow.id,content:words},{replace(){}}),true);
  await preferences.loadPreferences();
  assert.equal(sqlite.prepare("SELECT content FROM songs WHERE id=?").get(importedRow.id).content,words);
  assert.equal(preferences.usePreferences.getState().songs[importedRow.id].tablature.sourceText,scoreOnly);
  {
    const id=importedRow.id;
    const currentTab=()=>preferences.usePreferences.getState().songs[id].tablature;
    const currentWords=()=>sqlite.prepare("SELECT content FROM songs WHERE id=?").get(id).content;
    const before=currentTab();
    const expanded="Am\n\n"+words;
    failure="INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)";
    try {
      await assert.rejects(tabs.refreshSongArrangement(id,words,before,expanded,tab),/Injected failure/);
    } finally {failure=undefined;}
    assert.equal(currentTab(),before);
    assert.equal(currentWords(),words,"Failed score write must roll back refreshed lyrics");
    await assert.rejects(tabs.refreshSongArrangement(id,words,{...before,tempo:117},expanded,tab),/SongChanged/);
    await assert.rejects(tabs.refreshSongArrangement(id,"Older lyrics",before,expanded,tab),/SongMissing/);
    assert.equal(currentWords(),words);
    await tabs.refreshSongArrangement(id,words,before,expanded,tab);
    await preferences.loadPreferences();
    assert.equal(currentWords(),expanded);
    assert.equal(JSON.stringify(currentTab()),JSON.stringify(tab));
  }
  assert.equal(await submit({}, {...scoreForm,id:importedRow.id,content:scoreOnly,tablature:tab},{replace(){}}),true);
  assert.equal(sqlite.prepare("SELECT content FROM songs WHERE id=?").get(importedRow.id).content,tabModel.tablatureText(tab),"The preview must use the explicitly supplied score when it overrides the ASCII notes");
  await remove({tableName:"songs",filters:"id = ?",parameters:[importedRow.id]});
  preferences.usePreferences.getState().removeSong(importedRow.id);
  await preferences.flushPreferences();
  failure="INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)";
  await assert.rejects(tabs.saveTablature({title:"Riff",tablature:tab}),/Injected failure/);
  failure=undefined;
  assert.equal(sqlite.prepare("SELECT count(*) AS n FROM songs").get().n,0,"Failed tablature metadata must roll back the song insertion");
  assert.equal(Object.keys(preferences.usePreferences.getState().songs).length,0);
  const tabId=await tabs.saveTablature({title:"Original riff",tablature:legacyTab,practice});
  const preview = tabModel.tablatureText(tab);
  assert.equal(await submit({}, {...scoreForm,id:tabId,content:preview,title:"100%_! Riff"},{replace(){}}),true);
  assert.equal(sqlite.prepare("SELECT title FROM songs WHERE id = ?").get(tabId).title,"100%_! Riff");
  assert.equal(JSON.stringify((await tabs.getTablatureSong(tabId)).tablature),JSON.stringify(tab),"Renaming a preview must preserve exact tick positions and durations");
  assert.equal(sqlite.prepare("SELECT content FROM songs WHERE id = ?").get(tabId).content,tabModel.tablatureText(tab));
  preferences.usePreferences.setState({songs:{}});await preferences.loadPreferences();
  assert.equal(JSON.stringify((await tabs.getTablatureSong(tabId)).tablature),JSON.stringify(tab));
  assert.equal(JSON.stringify((await tabs.getTablatureSong(tabId)).practice),JSON.stringify(practice),"Practice count-in and trainer settings survive SQLite reload");
  assert.equal((await tabs.listTablatureSongs("100%_! Riff"))[0].id,tabId,"Literal wildcard characters must stay searchable");
  assert.equal((await tabs.listTablatureSongs("100%_! Riff",true,30)).length,0);
  const saveTempo = tempo => tabs.saveTablature({id:tabId,title:"100%_! Riff",tablature:{...tab,tempo}});
  const savedTabRow = () => sqlite.prepare("SELECT value FROM settings WHERE key=?").get(`song:${tabId}:0`).value;
  const intactTabRow = savedTabRow();
  const brokenScore = {...tab, notes: [{string: 0, fret: 99, tick: 0, duration: 24}]};
  // An orphan preference is absent from the export query but shares its write.
  const orphanId = tabId + 100;
  preferences.usePreferences.getState().updateSong(orphanId, {tablature: brokenScore});
  await assert.rejects(library.exportLibrary(), /TablatureInvalid/);
  assert.equal(savedTabRow(), intactTabRow);
  preferences.usePreferences.getState().removeSong(orphanId);
  await preferences.flushPreferences();
  assert.equal(preferences.usePreferences.getState().saveError, false);
  const invalidEdit = {
    id: tabId, title: "Broken edit", content: "Am\nWords", tablature: brokenScore,
    youtube_music: "", youtobe_lesson: "", cover: "",
    fk_band: {id: "", name: "Rollback band", search_text_lower: "rollback band"}
  };
  const originalRow = sqlite.prepare("SELECT * FROM songs WHERE id=?").get(tabId);
  assert.equal(await submit({}, invalidEdit, {replace(){}}), false);
  const badTiming = {tempo: 110, cues: [{chord:"Am", beats:4}, {chord:"G", beats:0}]};
  assert.equal(await submit({}, {...invalidEdit, tablature:undefined, chordTiming:badTiming}, {replace(){}}), false);
  assert.deepEqual(sqlite.prepare("SELECT * FROM songs WHERE id=?").get(tabId), originalRow);
  assert.equal(savedTabRow(), intactTabRow);
  assert.equal(await submit({}, {...invalidEdit, id: 0}, {replace(){}}), false);
  assert.equal(sqlite.prepare("SELECT count(*) AS n FROM songs WHERE title='Broken edit'").get().n, 0);
  assert.equal(sqlite.prepare("SELECT count(*) AS n FROM bands WHERE name='Rollback band'").get().n, 0);
  const savedArrangement = {backupId:"test:17", chordTiming:{tempo:300, cues:[{chord:"Am", beats:4500}]}};
  preferences.usePreferences.getState().updateSong(tabId, savedArrangement);
  await preferences.flushPreferences();
  const arrangedRow = savedTabRow();
  assert.deepEqual(JSON.parse(arrangedRow).chordTiming, savedArrangement.chordTiming);
  const sparseCues = [{chord:"Am",beats:4}];
  sparseCues[2] = {chord:"G",beats:3};
  for (const patch of [
    {backupId:"bad id"},
    {chordTiming:badTiming},
    {chordTiming:{tempo:110,cues:sparseCues}},
    {chordTiming:{tempo:300,cues:[{chord:"Am",beats:4501}]}}
  ]) {
    preferences.usePreferences.getState().updateSong(tabId, {...savedArrangement, ...patch});
    await preferences.flushPreferences();
    assert.equal(preferences.usePreferences.getState().saveError, true);
    assert.equal(savedTabRow(), arrangedRow);
    await assert.rejects(tabs.saveTablature({id:tabId,title:"Rejected",tablature:tab}), /SongPreferencesInvalid/);
    assert.equal(savedTabRow(), arrangedRow);
    assert.deepEqual(sqlite.prepare("SELECT * FROM songs WHERE id=?").get(tabId), originalRow);
  }
  preferences.usePreferences.getState().updateSong(tabId, {backupId:undefined, chordTiming:undefined});
  await preferences.flushPreferences();
  assert.equal(savedTabRow(), intactTabRow);
  for (const invalid of [null, {...tab, version: 4}, brokenScore]) {
    preferences.usePreferences.getState().updateSong(tabId, {tablature: invalid, position: 321});
    await preferences.flushPreferences();
    assert.equal(preferences.usePreferences.getState().saveError, true, "Invalid score must fail the save");
    assert.equal(savedTabRow(), intactTabRow, "Invalid score must not replace the last committed score with metadata alone");
  }
  preferences.usePreferences.getState().updateSong(tabId, {tablature: tab});
  await preferences.flushPreferences();
  assert.equal(preferences.usePreferences.getState().saveError, false);
  assert.equal(JSON.parse(savedTabRow()).position, 321);
  preferences.usePreferences.setState({songs:{}});
  await preferences.loadPreferences();
  assert.equal(JSON.stringify((await tabs.getTablatureSong(tabId)).tablature), JSON.stringify(tab));
  const validSave = saveTempo(101);
  preferences.usePreferences.getState().updateSong(tabId, {tablature: brokenScore});
  await validSave;
  await preferences.flushPreferences();
  assert.equal(preferences.usePreferences.getState().saveError, true, "A queued invalid edit must not silently remove the committed score");
  assert.equal(JSON.parse(savedTabRow()).tablature.tempo, 101);
  preferences.usePreferences.setState({songs:{}});
  await preferences.loadPreferences();
  assert.equal((await tabs.getTablatureSong(tabId)).tablature.tempo, 101);
  for (const [before, after] of [[true,true],[true,false],[false,true]]) {
    const saveFret = (fret,unmetered) => tabs.saveTablature({
      id:tabId,title:"100%_! Riff",
      tablature:{...tab,unmetered,notes:[{...tab.notes[0],fret}]}
    });
    await saveFret(3,before);
    const savingScore = saveFret(8,after);
    preferences.usePreferences.getState().updateSong(tabId,{tempo:115});
    preferences.usePreferences.getState().updateSong(tabId,{tempo:122});
    await savingScore;
    await preferences.flushPreferences();
    for (const reload of [false,true]) {
      if (reload) { preferences.usePreferences.setState({songs:{}}); await preferences.loadPreferences(); }
      const current = preferences.usePreferences.getState().songs[tabId];
      assert.equal(current.tablature.notes[0].fret,8,"A tempo edit must not restore the previous notes");
      assert.equal(Boolean(current.tablature.unmetered),after);
      assert.equal(current.tempo,122);
      assert.equal(current.tablature.tempo,after ? 122 : tab.tempo);
    }
  }
  const savingBeforeManualEdit = saveTempo(100);
  preferences.usePreferences.getState().updateSong(tabId,{
    tablature:{...tab,unmetered:true,notes:[{...tab.notes[0],fret:6}]}
  });
  preferences.usePreferences.getState().updateSong(tabId,{tempo:125});
  await savingBeforeManualEdit;
  await preferences.flushPreferences();
  preferences.usePreferences.setState({songs:{}});
  await preferences.loadPreferences();
  const manualScore = preferences.usePreferences.getState().songs[tabId].tablature;
  assert.equal(manualScore.notes[0].fret,6,"Explicit notes entered during the save still win");
  assert.equal(manualScore.tempo,125);
  const firstSave = saveTempo(105);
  const secondSave = saveTempo(138);
  preferences.usePreferences.getState().updateSong(tabId,{favorite:true});
  await Promise.all([firstSave,secondSave]);
  await preferences.flushPreferences();
  for (const reload of [false,true]) {
    if (reload) { preferences.usePreferences.setState({songs:{}}); await preferences.loadPreferences(); }
    const current = preferences.usePreferences.getState().songs[tabId];
    assert.equal(current.tablature.tempo,138,"Last queued score must win");
    assert.equal(current.favorite,true,"A newer manual edit must survive both saves");
  }
  sqlite.exec("CREATE TEMP TRIGGER reject_save BEFORE UPDATE ON songs WHEN NEW.title='Rejected' BEGIN SELECT RAISE(ABORT,'Rejected save'); END");
  try {
    const accepted = saveTempo(112);
    const rejected = tabs.saveTablature({id:tabId,title:"Rejected",tablature:tab});
    preferences.usePreferences.getState().updateSong(tabId,{favorite:false});
    await Promise.all([accepted,assert.rejects(rejected,/Rejected save/)]);
    await preferences.flushPreferences();
    preferences.usePreferences.setState({songs:{}});await preferences.loadPreferences();
    const current = preferences.usePreferences.getState().songs[tabId];
    assert.equal(current.tablature.tempo,112);
    assert.equal(current.favorite,false,"Rollback must release the pending manual edit");
  } finally {
    sqlite.exec("DROP TRIGGER reject_save");
  }
  const savingTab = tabs.saveTablature({id:tabId,title:"100%_! Riff",tablature:tab,practice});
  preferences.usePreferences.getState().updateSong(tabId,{tabPractice:{...practice,metronome:false}});
  await savingTab;
  await preferences.flushPreferences();
  assert.equal((await tabs.getTablatureSong(tabId)).practice.metronome,false);
  preferences.usePreferences.setState({songs:{}});await preferences.loadPreferences();
  assert.equal((await tabs.getTablatureSong(tabId)).practice.metronome,false);
  await tabs.saveTablature({id:tabId,title:"100%_! Riff",tablature:tab,practice});
  const nextTab=tabModel.normalizeTablature({version:3,tempo:90,beatsPerBar:6,beatUnit:8,barCount:3,notes:[{string:2,fret:5,tick:0,duration:18,velocity:82,techniques:["bend","vibrato"],bend:1.5,leftFinger:3,voice:2},{string:5,fret:7,tick:36.75,duration:1.5,accent:"ghost",fade:"out"}],rests:[{tick:24,duration:12}]});
  sqlite.prepare("UPDATE songs SET content = ? WHERE id = ?").run(tabModel.legacyTablatureText(tab),tabId);
  await tabs.saveTablature({id:tabId,title:"Edited riff",tablature:nextTab});
  assert.equal(sqlite.prepare("SELECT content FROM songs WHERE id = ?").get(tabId).content,tabModel.tablatureText(nextTab));
  const overlappingTake={...tabModel.emptyTablature(),notes:[{string:0,fret:0,tick:0,duration:96},{string:0,fret:3,tick:24,duration:12}],rests:[{tick:36,duration:12}]};
  const oldRhythmPreview=tabModel.tablatureText(overlappingTake).replace("E0@1=1/4","E0@1=1");
  const oldTabPreferences={...preferences.usePreferences.getState().songs[tabId],tablature:overlappingTake};
  sqlite.prepare("DELETE FROM settings WHERE key LIKE ?").run(`song:${tabId}:%`);
  sqlite.prepare("INSERT INTO settings (key,value) VALUES (?,?)").run(`song:${tabId}:0`,JSON.stringify(oldTabPreferences));
  sqlite.prepare("UPDATE songs SET content = ? WHERE id = ?").run(oldRhythmPreview,tabId);
  preferences.usePreferences.setState({songs:{}});await preferences.loadPreferences();
  assert.equal(preferences.usePreferences.getState().songs[tabId].tablature.notes[0].duration,24,"Loaded same-string tails end at their next attack");
  await tabs.saveTablature({id:tabId,title:"Edited riff",tablature:nextTab});
  assert.equal(sqlite.prepare("SELECT content FROM songs WHERE id = ?").get(tabId).content,tabModel.tablatureText(nextTab),"Old generated rhythm previews still update after clipping legacy hidden tails");
  const artistId=(await create({tableName:"bands",data:{name:"Tab artist",search_text_lower:"tab artist"}})).insertId;
  const lyricId=(await create({tableName:"songs",data:{title:"Song with lyrics",content:"Am\nKeep my lyrics",band_id:artistId,youtube_music:"https://youtube.com/watch?v=AbCdEfGhI12",search_text_lower:"song with lyrics"}})).insertId;
  preferences.usePreferences.getState().updateSong(lyricId,{capo:3,favorite:true,shapes:{Am:2}});
  observedQueries = [];
  await preferences.flushPreferences();
  await tabs.saveTablature({id:lyricId,title:"Song with lyrics",tablature:tab});
  assert.ok(!observedQueries.some(({sql,args}) =>
    /^(INSERT|DELETE|UPDATE)/.test(sql) && args.some(value => String(value).startsWith(`song:${tabId}:`))
  ),"Saving a different song must not rewrite the last committed score");
  observedQueries = undefined;
  const lyricRow=sqlite.prepare("SELECT * FROM songs WHERE id = ?").get(lyricId);
  assert.equal(lyricRow.content,"Am\nKeep my lyrics");
  assert.equal(lyricRow.band_id,artistId);
  assert.equal(lyricRow.youtube_music,"https://youtube.com/watch?v=AbCdEfGhI12");
  assert.equal(preferences.usePreferences.getState().songs[lyricId].capo,3);
  assert.equal(preferences.usePreferences.getState().songs[lyricId].favorite,true);
  failure="END;";
  await assert.rejects(tabs.saveTablature({id:lyricId,title:"Must roll back",tablature:nextTab}),/Injected failure/);
  failure=undefined;
  assert.equal(sqlite.prepare("SELECT title FROM songs WHERE id = ?").get(lyricId).title,"Song with lyrics");
  assert.equal(JSON.stringify(preferences.usePreferences.getState().songs[lyricId].tablature),JSON.stringify(tab));
  const restTab=tabModel.normalizeTablature({...tabModel.emptyTablature(),barCount:2,rests:[{tick:0,duration:96}]});
  const restId=await tabs.saveTablature({title:"Tacit intro",tablature:restTab});
  assert.ok((await tabs.listTablatureSongs()).some(song=>song.id===restId),"A part made of rests remains discoverable");
  exportedBackups.length=0;
  await library.exportLibrary();
  const tabBackup=library.parseLibraryBackup(exportedBackups[0]);
  assert.equal(tabBackup.length,3);
  assert.ok(tabBackup.every(song=>song.preferences.tablature?.notes.length||song.preferences.tablature?.rests.length));
  sqlite.exec("DELETE FROM settings; DELETE FROM songs; DELETE FROM bands;");
  sqlite.prepare("INSERT INTO settings (key,value) VALUES (?,?)").run("experience",JSON.stringify({songs:{}}));
  await preferences.loadPreferences();
  assert.equal((await library.restoreLibrary(tabBackup)).added,3);
  preferences.usePreferences.setState({songs:{}});await preferences.loadPreferences();
  const restoredTabs=await tabs.listTablatureSongs();
  assert.equal(restoredTabs.length,3);
  assert.equal(JSON.stringify((await tabs.getTablatureSong(restoredTabs.find(song=>song.title==="Song with lyrics").id)).tablature),JSON.stringify(tab));
  assert.equal(JSON.stringify((await tabs.getTablatureSong(restoredTabs.find(song=>song.title==="Edited riff").id)).tablature),JSON.stringify(nextTab),"Backup restoration preserves durations, rests, 6/8 meter and trailing bars");
  assert.equal(JSON.stringify((await tabs.getTablatureSong(restoredTabs.find(song=>song.title==="Edited riff").id)).practice),JSON.stringify(practice),"Score-only edits and backup restoration preserve per-song practice settings");
  assert.equal(JSON.stringify((await tabs.getTablatureSong(restoredTabs.find(song=>song.title==="Tacit intro").id)).tablature),JSON.stringify(restTab));
  await assert.rejects(tabs.saveTablature({id:999999,title:"Deleted",tablature:tab}),/SongMissing/);
  assert.equal((await tabs.listTablatureSongs()).length,3);
  console.log("Tablature SQLite checks passed: atomic rollback, lyrics preservation, expressive notes, fractional timing, pagination, reload, draft and backup round trip.");
  const drafts=load("src/components/tablature-draft.ts");
  const draft={version:1,tab:nextTab,savedTab:tab,song:{id:restoredTabs.find(song=>song.title==="Edited riff").id,title:"Edited riff"},practice};
  assert.equal(await drafts.readTablatureDraft(),null);
  await drafts.writeTablatureDraft(draft);
  assert.equal(JSON.stringify(await drafts.readTablatureDraft()),JSON.stringify(draft));
  const maximumTab=tabModel.normalizeTablature({...tabModel.emptyTablature(),barCount:128,notes:Array.from({length:2048},(_,index)=>({string:index%6,fret:index%25,tick:index*6,duration:6}))});
  const largeDraft={...draft,tab:maximumTab,savedTab:maximumTab,song:{...draft.song,title:largeTitle+"🎸".repeat(500)}};
  await drafts.writeTablatureDraft(largeDraft);
  observedQueries = [];
  assert.equal(JSON.stringify(await drafts.readTablatureDraft()),JSON.stringify(largeDraft));
  const draftPages = observedQueries.filter(({sql}) => sql.startsWith("SELECT key, CASE WHEN length(CAST(value AS BLOB))"));
  observedQueries = undefined;
  assert.ok(draftPages.length > 1);
  const draftPage = draftPages[1];
  const draftPlan = sqlite.prepare("EXPLAIN QUERY PLAN " + draftPage.sql)
    .all(...draftPage.args).map(row => row.detail).join("\n");
  assert.match(draftPlan, /settings_key_nocase/);
  assert.doesNotMatch(draftPlan, /TEMP B-TREE/);
  // A duplicate immediately after the last row of page one must be detected.
  const duplicateKey = draftPage.args[3].toUpperCase();
  sqlite.prepare("INSERT INTO settings(key, value) VALUES (?, ?)").run(duplicateKey, "bad");
  await assert.rejects(drafts.readTablatureDraft(), /TabDraftInvalid/);
  sqlite.prepare("DELETE FROM settings WHERE key = ?").run(duplicateKey);
  assert.equal(JSON.stringify(await drafts.readTablatureDraft()),JSON.stringify(largeDraft));
  const draftChunks=sqlite.prepare("SELECT key,value FROM settings WHERE key GLOB 'tablature-draft:[0-9]*'").all();
  assert.ok(draftChunks.length>1,"A full composition is persisted across bounded chunks");
  assert.ok(draftChunks.every(row=>row.value.length<=65536&&!/[\uD800-\uDBFF]$/.test(row.value)));
  sqlite.exec(`
    CREATE TEMP TRIGGER fail_draft_chunk BEFORE INSERT ON settings
    WHEN NEW.key = 'tablature-draft:0'
    BEGIN
      SELECT RAISE(ABORT, 'Injected failure: draft chunk');
    END;
  `);
  try {
    await assert.rejects(drafts.writeTablatureDraft(draft), /Injected failure/);
  } finally {
    sqlite.exec("DROP TRIGGER fail_draft_chunk");
  }
  assert.equal(JSON.stringify(await drafts.readTablatureDraft()),JSON.stringify(largeDraft),"Failed autosave keeps the previous complete recoverable draft");
  failure="END;";
  await assert.rejects(drafts.writeTablatureDraft(null),/Injected failure/);
  failure=undefined;
  assert.equal(JSON.stringify(await drafts.readTablatureDraft()),JSON.stringify(largeDraft),"Failed clearing rolls back atomically");
  await drafts.writeTablatureDraft(draft);
  sqlite.prepare("DELETE FROM settings WHERE key = ?").run("tablature-draft:0");
  await assert.rejects(drafts.readTablatureDraft(),/TabDraftInvalid/);
  assert.equal(sqlite.prepare("SELECT count(*) AS n FROM settings WHERE key LIKE 'tablature-draft:%'").get().n,1,"Corrupt drafts are reported, not silently discarded");
  await Promise.all([drafts.writeTablatureDraft(largeDraft),drafts.writeTablatureDraft(draft),drafts.writeTablatureDraft(null)]);
  assert.equal(await drafts.readTablatureDraft(),null);
  assert.equal((await tabs.listTablatureSongs()).length,3,"Draft cleanup leaves library songs untouched");
  console.log("Tablature draft SQLite checks passed: canonical restore, legacy song titles, bounded Unicode chunks, atomic rollback, corrupt-data rejection and ordered save/clear.");
  // Older ASCII imports could leave an empty song body. The surviving score
  // can have been edited since then, including moving notes to another part.
  const legacyScores = [
    {...restTab, sourceText:scoreOnly},
    {...tabModel.emptyTablature(), sourceText:scoreOnly, tracks:[tab,restTab]}
  ].map(score => tabModel.normalizeTablature(score));
  for (const [index, score] of legacyScores.entries()) {
    const id = await tabs.saveTablature({title:`Legacy score ${index}`, tablature:score});
    if (index === 1) {
      const stored = await tabs.getTablatureSong(id);
      assert.equal(stored.tablature.tracks[0].notes.length, 2);
      const preview = sqlite.prepare("SELECT content FROM songs WHERE id=?").get(id).content;
      assert.match(preview, /E0@1=.*e7@2=/);
      const emptyPreview = tabModel.tablatureText({...score, tracks:undefined});
      sqlite.prepare("UPDATE songs SET content=? WHERE id=?").run(emptyPreview, id);
      await tabs.saveTablature({id, title:stored.title, tablature:score});
      assert.equal(sqlite.prepare("SELECT content FROM songs WHERE id=?").get(id).content, preview);
    }
    sqlite.prepare("UPDATE songs SET content='' WHERE id=?").run(id);
  }
  await preferences.loadPreferences();
  exportedBackups.length = 0;
  await library.exportLibrary();
  const recovered = exportedBackups.flatMap(text => library.parseLibraryBackup(text));
  assert.equal(recovered.length, 5);
  assert.equal(recovered.find(song => song.title === "Song with lyrics").content, "Am\nKeep my lyrics");
  sqlite.exec("DELETE FROM settings; DELETE FROM songs; DELETE FROM bands;");
  await preferences.loadPreferences();
  assert.equal((await library.restoreLibrary(recovered)).added, 5);
  await preferences.loadPreferences();
  assert.equal((await library.restoreLibrary(recovered)).added, 0);
  await preferences.loadPreferences();
  const reloaded = await tabs.listTablatureSongs();
  assert.equal(reloaded.length, 5);
  for (const [index, score] of legacyScores.entries()) {
    const row = recovered.find(song => song.title === `Legacy score ${index}`);
    assert.equal(row.content, tabModel.tablatureText(score));
    const {id} = reloaded.find(song => song.title === row.title);
    assert.equal(JSON.stringify((await tabs.getTablatureSong(id)).tablature), JSON.stringify(score));
  }
  assert.equal(sqlite.prepare("SELECT content FROM songs WHERE title=?").get("Song with lyrics").content, "Am\nKeep my lyrics");
  // Exercise both sides of the per-file song limit against the actual WebSQL queue.
  sqlite.exec("DELETE FROM settings; DELETE FROM songs; DELETE FROM bands;");
  await preferences.loadPreferences();
  const addSong = sqlite.prepare("INSERT INTO songs(title,content,search_text_lower) VALUES(?,?,?)");
  for (let i = 0; i < 2001; i++) addSong.run("Song " + i, "Am 🎸 世界 " + i, "song " + i);
  exportedBackups.length = 0;
  await library.exportLibrary();
  const parts = exportedBackups.map(text => library.parseLibraryBackup(text));
  assert.deepEqual(parts.map(part => part.length), [2000, 1]);
  assert.equal(exportFiles.size, 0);
  sqlite.exec("DELETE FROM settings; DELETE FROM songs;");
  await preferences.loadPreferences();
  for (const part of parts.reverse()) {
    assert.equal((await library.restoreLibrary(part)).added, part.length);
  }
  await preferences.loadPreferences();
  for (const part of parts) assert.equal((await library.restoreLibrary(part)).added, 0);
  await preferences.loadPreferences();
  const restoredRows = sqlite.prepare("SELECT id, title, content FROM songs").all();
  assert.equal(restoredRows.length, 2001);
  const identities = new Map(parts.flat().map(song => [song.title, song.preferences.backupId]));
  assert.equal(new Set(identities.values()).size, 2001);
  for (const row of restoredRows) {
    assert.equal(row.content, "Am 🎸 世界 " + row.title.slice(5));
    assert.equal(preferences.usePreferences.getState().songs[row.id].backupId, identities.get(row.title));
    identities.delete(row.title);
  }
  assert.equal(identities.size, 0);
  console.log("SQLite backup passed: 2,001 songs, reverse part order, reload and repeated import.");
  sqlite.exec("PRAGMA user_version = 99");
  await assert.rejects(migrate(db), /newer application version/);
  assert.equal(sqlite.prepare("PRAGMA user_version").get().user_version, 99);
  console.log("SQLite integration passed: CRUD, bound search, rollback, legacy adoption, repeat migration, newer-version rejection.");
}
const deadline = setTimeout(() => {
  console.error("SQLite integration did not complete within 30 seconds");
  process.exitCode = 1;
}, 30000);
main().catch((error) => { console.error(error); process.exitCode = 1; }).finally(() => {
  clearTimeout(deadline);
  sqlite.close();
});
