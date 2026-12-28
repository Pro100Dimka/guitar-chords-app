import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const root = join(__dirname, "..");
const names = new Set<string>();

function readNames(dir: string) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) readNames(path);
    else if (/\.(tsx?|jsx?|json)$/.test(entry.name)) {
      const source = readFileSync(path, "utf8");
      for (const literal of source.matchAll(/["'`]([a-z0-9-]+)["'`]/g))
        names.add(literal[1]);
    }
  }
}

beforeAll(() => readNames(join(root, "src")));

test.each(["Ionicons", "MaterialCommunityIcons"])(
  "%s covers all icon literals (regenerate with python scripts/subset_icon_fonts.py)",
  family => {
    const read = (folder: string): Record<string, number> =>
      JSON.parse(readFileSync(join(root, folder, family + ".json"), "utf8"));
    const full = read("node_modules/react-native-vector-icons/glyphmaps");
    const bundled = read("assets/icon-fonts");
    const required = Object.entries(full).filter(([name]) => names.has(name));
    expect(required.length).toBeGreaterThan(0);
    expect(bundled).toMatchObject(Object.fromEntries(required));
    for (const [name, code] of Object.entries(bundled))
      expect(full[name]).toBe(code);
  }
);
