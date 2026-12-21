// Run the mobile import function unchanged on native analyzer JSON. The only
// platform substitutes here expose the file picker and the decoded analysis.
const { DatabaseSync } = require("node:sqlite");
const path = require("node:path");
const root = path.resolve(process.argv[2]);
const fs = require("node:fs");
const traceDirectory = process.env.FREETUNE_TRACE_DIRECTORY
  ? path.resolve(process.env.FREETUNE_TRACE_DIRECTORY)
  : undefined;
require(root + "/scripts/load-app-typescript.cjs");
// Read historical application modules from Git objects, without switching the
// working branch or changing installed packages. Reference data is never loaded.
const baselineRevision = process.env.FREETUNE_BASELINE_REVISION;
if (baselineRevision) {
  if (!/^[0-9a-f]{40}$/.test(baselineRevision))
    throw Error("FREETUNE_BASELINE_REVISION must be a full commit SHA");
  const ts = require("typescript");
  require.extensions[".ts"] = (module, filename) => {
    if (!filename.startsWith(path.join(root, "src") + path.sep))
      throw Error("Only local app TypeScript is allowed");
    const relative = path.relative(root, filename).split(path.sep).join("/");
    const source = require("node:child_process").execFileSync(
      "git",
      ["show", `${baselineRevision}:${relative}`],
      { cwd: root, encoding: "utf8" }
    );
    const compilable =
      /** @type {typeof module & {_compile: (source: string, filename: string) => void}} */ (
        module
      );
    compilable._compile(
      ts.transpileModule(source, {
        compilerOptions: {
          module: ts.ModuleKind.CommonJS,
          target: ts.ScriptTarget.ES2022
        }
      }).outputText,
      filename
    );
  };
}
require.extensions[".tsx"] = require.extensions[".ts"];
// Match the release runtime and keep development logs out of the JSON stream.
Object.assign(globalThis, { __DEV__: false });
globalThis.fetch = async () => {
  throw Error("Network disabled in recognition benchmark");
};
/** @type {unknown} */
let evidence;
const native = {
  LocalMusicPicker: {
    pickSong: async () => ({
      token: "local",
      uri: "file:///local",
      artist: "",
      title: ""
    }),
    releaseSong() {}
  },
  OfflineChordAnalysis: { analyzeFile: async () => evidence }
};
/** @type {{_load: (id:string, parent:NodeModule, ...args:unknown[])=>unknown}} */
const loader = /** @type {any} */ (require("node:module"));
const sql = new DatabaseSync(":memory:");
sql.exec(
  "CREATE TABLE settings (key TEXT PRIMARY KEY,value TEXT); CREATE TABLE songs (id INTEGER PRIMARY KEY,title TEXT,content TEXT,band_id INTEGER,search_text_lower TEXT)"
);
/** @typedef {import("react-native-sqlite-2").SQLTransaction} Transaction */
/** @type {Transaction} */
const tx = {
  executeSql(statement, args = [], done) {
    const { changes, lastInsertRowid } = sql
      .prepare(String(statement))
      .run(...args);
    done?.(tx, {
      insertId: Number(lastInsertRowid),
      rowsAffected: Number(changes),
      rows: { length: 0, item: () => ({}) }
    });
  }
};
const db = {
  /** @param {(t:Transaction)=>void} body @param {(e:unknown)=>void} reject @param {()=>void} done */
  transaction(body, reject, done) {
    sql.exec("BEGIN");
    try {
      body(tx);
      sql.exec("COMMIT");
    } catch (e) {
      sql.exec("ROLLBACK");
      reject(e);
      return;
    }
    done();
  }
};
const original = loader._load;
loader._load = function (id, parent, ...args) {
  if (id === "./database" || id === "@/components/database") return { db };
  if (id === "./database/crud")
    return {
      /** @param {{fields?:string,filters:string,parameters:string[]}} row */
      getAllItems: async (row) =>
        sql
          .prepare(
            "SELECT " +
              (row.fields || "*") +
              " FROM settings WHERE " +
              row.filters
          )
          .all(...row.parameters)
    };
  if (id === "../../../locales") return { t: String };
  if (id === "@/@interfaces") return require(root + "/src/@interfaces");
  if (id === "react-native")
    return {
      Alert: { alert() {} },
      AppState: { currentState: "active" },
      Platform: { OS: "ios" },
      NativeModules: native
    };
  if (id === "react-native-file-access")
    return traceDirectory
      ? {
          Dirs: { DocumentDir: traceDirectory },
          FileSystem: {
            /** @param {string} file */
            exists: async (file) => fs.existsSync(file),
            /** @param {string} file */
            mkdir: async (file) => fs.promises.mkdir(file, { recursive: true }),
            /** @param {string} file */
            unlink: (file) => fs.promises.unlink(file),
            /** @param {string} file @param {string} text @param {BufferEncoding} encoding */
            writeFile: (file, text, encoding) =>
              fs.promises.writeFile(file, text, encoding)
          }
        }
      : {};
  if (id === "@react-native-documents/picker") return {};
  if (
    id === "./song-autofill/lyrics" &&
    parent.filename.endsWith("local-song-chords.ts")
  )
    return {};
  return original.call(this, id, parent, ...args);
};
const { recognizeLocalSong, localChordDraft } = require(
  root + "/src/components/local-song-chords.ts"
);
const { loadPreferences, usePreferences } = require(
  root + "/src/components/preferences.ts"
);
const submit = require(
  root + "/src/screens/create-song-chords/formik/on-sabmit.tsx"
).default;
const { songPlaybackTab } = require(root + "/src/components/tablature.ts");
loader._load = original;
/** @param {Awaited<ReturnType<typeof recognizeLocalSong>>} result */
async function reopen(result) {
  sql.exec("DELETE FROM settings; DELETE FROM songs");
  usePreferences.setState({ songs: {} });
  const draft = localChordDraft(result, "Offline");
  const saved = await submit({}, draft, { replace() {} });
  if (!saved) throw Error("submit failed");
  usePreferences.setState({ songs: {} });
  await loadPreferences();
  const song = usePreferences.getState().songs[1];
  if (!song?.tablature && result.tablature) throw Error("missing saved tab");
  const tab = song.tablature;
  // Earlier revisions always replaced tab.tempo with the song preference.
  const reopened = !tab
    ? null
    : songPlaybackTab
      ? songPlaybackTab(tab, song.tempo)
      : { ...tab, tempo: song.tempo };
  return { reopened, reopenTempo: song.tempo };
}
async function run() {
  const lines = require("node:readline").createInterface({
    input: process.stdin,
    crlfDelay: Infinity
  });
  for await (const line of lines) {
    evidence = JSON.parse(line);
    if (traceDirectory) {
      await fs.promises.mkdir(traceDirectory, { recursive: true });
      await fs.promises.writeFile(
        path.join(traceDirectory, "recognition-diagnostics-next.json"),
        "{}"
      );
    }
    const result = await recognizeLocalSong(() => {}, false);
    const saved = await reopen(result).catch((error) => ({
      reopened: null,
      reopenError: String(error)
    }));
    console.log(
      JSON.stringify({
        ...saved,
        tab: result.tablature ?? null,
        segments: result.segments,
        accompaniment: result.accompaniment ?? null
      })
    );
  }
}
run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
