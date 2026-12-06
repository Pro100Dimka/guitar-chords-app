test("resolving a tab loads its screen without loading other tab modules", () => {
  const loaded: string[] = [];
  const tabs = ["tuner", "play", "library", "settings", "guide"];
  for (const name of tabs) {
    jest.doMock("../src/screens/" + name, () => {
      loaded.push(name);
      return { __esModule: true, default: () => null };
    });
  }
  const screens: typeof import("../src/screens").default =
    require("../src/screens").default;
  expect(loaded).toEqual([]);
  for (const name of tabs) {
    const count = loaded.length;
    expect(screens[name].getComponent()).toBe(screens[name].getComponent());
    expect(loaded.slice(count)).toEqual([name]);
  }
});
