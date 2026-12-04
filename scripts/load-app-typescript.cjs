// @ts-nocheck
// Desktop tools only; transpile local app modules without a native build.
const fs = require("node:fs");
const path = require("node:path");
const ts = require("typescript");
const root = path.resolve(__dirname, "..");
require.extensions[".ts"] = (module, filename) => {
  if (!filename.startsWith(path.join(root, "src") + path.sep))
    throw new Error("Only local app TypeScript is allowed");
  module._compile(
    ts.transpileModule(fs.readFileSync(filename, "utf8"), {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022
      }
    }).outputText,
    filename
  );
};
