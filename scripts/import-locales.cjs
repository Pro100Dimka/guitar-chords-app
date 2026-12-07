/// <reference types="node" />

const fs = require("node:fs");
const path = require("node:path");

const args = process.argv.slice(2);
const directory = args.find((arg) => !arg.startsWith("--"));
const apply = args.includes("--apply");
const requireComplete = args.includes("--require-complete");
if (
  !directory ||
  args.some(
    (arg) =>
      arg.startsWith("--") && !["--apply", "--require-complete"].includes(arg)
  )
) {
  process.stderr.write(
    "Usage: node scripts/import-locales.cjs <draft-directory> [--apply] [--require-complete]\n"
  );
  process.exit(1);
}

const drafts = path.resolve(directory);
const localeDir = path.join(__dirname, "..", "src", "locales");
/** @param {string} file */
const load = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
const english = load(path.join(localeDir, "en.json"));
/** @type {{code: string}[]} */
const catalog = load(path.join(localeDir, "languages.json"));
const builtIn = new Set(["en", "ru", "ua"]);
const tuningLabels = ["standard", "dropD", "halfStep"];
const expectedUnchanged = new Set([...tuningLabels, "PrivacyText"]);
const standardTuningNotes = "E A D G B e · A4 = 440";
const registryFile = path.join(localeDir, "extra.ts");
const registered = new Set(
  [
    ...fs
      .readFileSync(registryFile, "utf8")
      .matchAll(/require\("\.\/([A-Za-z]+(?:-[A-Za-z]+)*)\.json"\)/g)
  ].map(([, code]) => code)
);

/** @param {unknown} value @returns {[string, unknown][]} */
function leaves(value, key = "") {
  if (value === null || typeof value !== "object") return [[key, value]];
  return Object.entries(value).flatMap(([child, item]) =>
    leaves(item, key ? `${key}.${child}` : child)
  );
}

const source = new Map(leaves(english));
const tokenPattern =
  /\{\{[^{}]+\}\}|https?:\/\/[^\s<>]+|[\w.%-]+@[\w.-]+\.[A-Za-z]{2,}/g;
/** @param {string} text */
const protectedTokens = (text) =>
  (text.match(tokenPattern) ?? []).sort().join("\n");

/** @param {string} before @param {string} after */
function copiedPassage(before, after) {
  const words = before.toLowerCase().match(/[a-z]+/g) ?? [];
  const translated = (after.toLowerCase().match(/[\p{L}]+/gu) ?? []).join(" ");
  return words.some((_, index) => {
    const passage = words.slice(index, index + 6);
    return (
      passage.length === 6 &&
      ` ${translated} `.includes(` ${passage.join(" ")} `)
    );
  });
}

/** @param {unknown} dictionary */
function check(dictionary) {
  const translated = new Map(leaves(dictionary));
  const invalid = [];
  const copied = [];
  const partial = [];
  const artifacts = [];
  for (const [key, before] of source) {
    const after = translated.get(key);
    if (
      typeof before !== "string" ||
      typeof after !== "string" ||
      !after.trim() ||
      protectedTokens(before) !== protectedTokens(after)
    ) {
      invalid.push(key);
      continue;
    }
    if (
      !expectedUnchanged.has(key) &&
      before === after &&
      before.split(/\s+/).length > 3 &&
      /[A-Za-z]{3}/.test(before)
    ) {
      copied.push(key);
    } else if (
      !expectedUnchanged.has(key) &&
      before !== after &&
      copiedPassage(before, after)
    ) {
      partial.push(key);
    }
    const damagedText =
      /ZXQ\d+QXZ|\(_[A-Z]\)|%[sd]|(?:[,.;،，]\s*){6,}|(?:\d{1,3}\.\s*){12,}/;
    if (damagedText.test(after) && !damagedText.test(before)) {
      artifacts.push(key);
    }
  }
  return {
    invalid,
    extra: [...translated.keys()].filter((key) => !source.has(key)),
    copied,
    partial,
    artifacts
  };
}

/**
 * @typedef {ReturnType<typeof check>} Audit
 * @type {{
 *   added: string[],
 *   available: {code: string, copied: string[], partial: string[]}[],
 *   preserved: string[],
 *   reviewExisting: {code: string, copied: string[], partial: string[], artifacts: string[]}[],
 *   awaitingDraft: string[],
 *   needsRepair: ({code: string} & Audit | {code: string, error: string})[]
 * }}
 */
const results = {
  added: [],
  available: [],
  preserved: [],
  reviewExisting: [],
  awaitingDraft: [],
  needsRepair: []
};
const ready = new Map();
for (const { code } of catalog) {
  if (builtIn.has(code)) continue;
  const destination = path.join(localeDir, `${code}.json`);
  if (fs.existsSync(destination)) {
    const existing = check(load(destination));
    if (existing.invalid.length || existing.extra.length) {
      results.needsRepair.push({ code, ...existing });
    } else {
      registered.add(code);
      results.preserved.push(code);
      if (
        existing.copied.length ||
        existing.partial.length ||
        existing.artifacts.length
      ) {
        results.reviewExisting.push({
          code,
          copied: existing.copied,
          partial: existing.partial,
          artifacts: existing.artifacts
        });
      }
    }
    continue;
  }
  const file = path.join(drafts, `${code}.json`);
  if (!fs.existsSync(file)) {
    results.awaitingDraft.push(code);
    continue;
  }
  let dictionary;
  try {
    dictionary = load(file);
  } catch (error) {
    results.needsRepair.push({
      code,
      error: error instanceof Error ? error.message : String(error)
    });
    continue;
  }
  if (
    !dictionary ||
    typeof dictionary !== "object" ||
    Array.isArray(dictionary)
  ) {
    results.needsRepair.push({ code, error: "Dictionary must be an object" });
    continue;
  }
  // Keep the source disclosure until the wording has been checked separately.
  dictionary.PrivacyText = english.PrivacyText;
  for (const key of tuningLabels) dictionary[key] = english[key];
  if (!dictionary.TabStandardTuning?.includes(standardTuningNotes)) {
    dictionary.TabStandardTuning = english.TabStandardTuning;
  }
  const audit = check(dictionary);
  if (
    audit.invalid.length ||
    audit.extra.length ||
    audit.artifacts.length ||
    audit.copied.length > 25
  ) {
    results.needsRepair.push({ code, ...audit });
    continue;
  }
  results.available.push({
    code,
    copied: audit.copied,
    partial: audit.partial
  });
  ready.set(code, dictionary);
}

const incomplete = Boolean(
  results.awaitingDraft.length || results.needsRepair.length
);
if (apply && (!requireComplete || !incomplete)) {
  for (const [code, dictionary] of ready) {
    const destination = path.join(localeDir, `${code}.json`);
    fs.writeFileSync(destination, JSON.stringify(dictionary, null, 2) + "\n", {
      flag: "wx"
    });
    registered.add(code);
    results.added.push(code);
  }
  const lines = [...registered].sort().map((code) => {
    const key = code.includes("-") ? JSON.stringify(code) : code;
    return `  ${key}: () => require("./${code}.json")`;
  });
  const registry = [
    'import type { ResourceLanguage } from "i18next";',
    "",
    "// Load the selected dictionary on demand so Metro does not initialize every",
    "// language when FreeTune starts.",
    "export const extraLocales: Record<string, () => ResourceLanguage> = {",
    lines.join(",\n"),
    "};",
    ""
  ].join("\n");
  if (
    fs.readFileSync(registryFile, "utf8").replace(/\r\n/g, "\n") !== registry
  ) {
    fs.writeFileSync(registryFile, registry);
  }
}
process.stdout.write(JSON.stringify(results, null, 2) + "\n");
if (requireComplete && incomplete) process.exitCode = 1;
