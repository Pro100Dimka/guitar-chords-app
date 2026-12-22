const ts = require("typescript");
const fs = require("node:fs");
const path = require("node:path");
const out = process.argv[2];
for (const name of ["recording-catalog", "transliteration"]) {
  const src = path.join(
    __dirname,
    "../../src/components/song-autofill",
    name + ".ts"
  );
  const { outputText } = ts.transpileModule(fs.readFileSync(src, "utf8"), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022
    }
  });
  fs.writeFileSync(path.join(out, name + ".js"), outputText);
}
for (const file of ["catalog.cjs", "discovery.cjs", "extra-recordings.cjs"]) {
  fs.copyFileSync(path.join(__dirname, file), path.join(out, file));
}
