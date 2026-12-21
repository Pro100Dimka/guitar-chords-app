import type { ConfigT } from "metro-config";

const { resolver } = jest.requireActual<ConfigT>("../metro.config.cjs");
const rules = [resolver.blockList].flat();

test.each(["/", "\\"])(
  "Metro leaves Android build output unwatched with %s paths",
  (sep) => {
    const blocked = (file: string) =>
      rules.some((rule) => rule.test(file.replaceAll("/", sep)));
    expect(blocked("project/android/app/build")).toBe(true);
    expect(
      blocked("project/android/app/build/python/pip/debug/x86_64/chaquopy/lib")
    ).toBe(true);
    expect(blocked("project/android/app/build.gradle")).toBe(false);
    expect(blocked("project/android/app/src/main")).toBe(false);
    expect(blocked("project/src/build/index.ts")).toBe(false);
  }
);
