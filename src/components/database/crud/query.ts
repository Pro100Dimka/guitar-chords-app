import models from "../models";

// Literal substrings can exceed SQLite's LIKE pattern limit in legacy libraries.
export const songSearchFilter =
  "INSTR(LOWER(COALESCE(b.search_text_lower, '') || ' ' || COALESCE(s.search_text_lower, s.title)), ?) > 0";

// Match songs_title_order. Put the collation on the bound value so SQLite
// can seek the index and use the ID to break ties between equal titles.
export const afterSongFilter = "(s.title, s.id) > (? COLLATE NOCASE, ?)";

const identifier = "[a-zA-Z_][a-zA-Z_0-9]*";
const reference = `${identifier}(?:\\.${identifier})?`;
const tablePattern = new RegExp(`^(${identifier})(?: (${identifier}))?$`);
const referencePattern = new RegExp(`^${reference}$`);
const joinPattern = new RegExp(
  `^LEFT JOIN (${identifier}(?: ${identifier})?) ON (${reference}) = (${reference})$`
);
const fieldPattern = new RegExp(
  `^(\\*|${identifier}\\.\\*|${reference}|(?:length|substr|COALESCE)\\(${reference}(?:, (?:[0-9]+|''))*\\))(?: (?:[aA][sS] )?${identifier})?$`,
  "i"
);
const boundPattern = new RegExp(`^(${reference}) (?:>=|>|<) \\?$`);
const conditionPattern = new RegExp(
  `^(?:lower\\((${reference})\\)|(${reference})) (?:=|LIKE|IN) (\\?|\\((?:\\?(?:,\\?)*|NULL)\\))$`,
  "i"
);
const orderPattern = new RegExp(
  `^(${reference})(?: COLLATE NOCASE)?(?: (?:ASC|DESC))?$`,
  "i"
);
const casePattern = new RegExp(
  `^CASE (${reference})((?: WHEN [0-9]+ THEN [0-9]+)+) END$`
);
const invalid = () => {
  throw new Error("Invalid database query");
};

export function queryScope(table: string, joins: string[] = []) {
  const tables: Record<string, string> = {};
  const addTable = (value: string) => {
    const match = value.match(tablePattern);
    if (!match || !Object.hasOwn(models, match[1])) return invalid();
    tables[match[2] ?? match[1]] = match[1];
  };
  addTable(table);
  const column = (value: string) => {
    const parts = value.split(".");
    const [owner, name] = parts.length === 2 ? parts : ["", parts[0]];
    if (
      !referencePattern.test(value) ||
      !(owner
        ? tables[owner] && Object.hasOwn(models[tables[owner]].fields, name)
        : Object.values(tables).some((key) =>
            Object.hasOwn(models[key].fields, name)
          ))
    )
      invalid();
  };
  for (const join of joins) {
    const match = join.match(joinPattern);
    if (!match) return invalid();
    addTable(match[1]);
    column(match[2]);
    column(match[3]);
  }
  const fields = (value: string) => {
    const parts = value.match(/(?:[^,()]|\([^()]*\))+/g) ?? [];
    if (parts.join(",") !== value) return invalid();
    for (const part of parts) {
      const match = part.trim().match(fieldPattern);
      if (!match) return invalid();
      const expression = match[1];
      if (expression === "*") continue;
      if (expression.endsWith(".*")) {
        if (!tables[expression.slice(0, -2)]) invalid();
        continue;
      }
      column(
        expression.includes("(")
          ? expression.slice(expression.indexOf("(") + 1).split(/[,)]/)[0]
          : expression
      );
    }
  };
  const where = (value: string, parameters: (string | number | null)[]) => {
    for (const part of value ? value.split(" AND ") : []) {
      if (part === afterSongFilter) {
        column("s.title");
        column("s.id");
        continue;
      }
      if (part === songSearchFilter) {
        column("b.search_text_lower");
        column("s.search_text_lower");
        column("s.title");
        continue;
      }
      const bound = part.match(boundPattern);
      if (bound) {
        column(bound[1]);
        continue;
      }
      const match = part.match(conditionPattern);
      if (!match) return invalid();
      column(match[1] ?? match[2]);
    }
    if (
      (value.match(/\?/g) ?? []).length !== parameters.length ||
      parameters.some(
        (value) =>
          value !== null &&
          typeof value !== "string" &&
          (typeof value !== "number" || !Number.isFinite(value))
      )
    )
      invalid();
  };
  const order = (value: string) => {
    for (const part of value.split(",")) {
      const match = part.trim().match(orderPattern);
      if (match) {
        column(match[1]);
        continue;
      }
      const cases = part.match(casePattern);
      if (!cases) return invalid();
      column(cases[1]);
    }
  };
  return { column, fields, where, order };
}
