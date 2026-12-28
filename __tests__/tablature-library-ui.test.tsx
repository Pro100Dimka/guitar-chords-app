import React from "react";
import Renderer, { act } from "react-test-renderer";
import { Alert, TextInput } from "react-native";
import { Action, Sheet } from "../src/screens/song/tools";
import { TablatureLibrary } from "../src/screens/play/tablature-library";
import {
  getTablatureSong,
  listTablatureSongs,
  saveTablature
} from "../src/components/tablature-library";
import type { Tablature } from "../src/components/tablature";
import { fileCanceled, readLibraryFile } from "../src/components/library-files";
import { tablatureMusicXml } from "../src/components/tablature-score";

jest.mock("react-i18next", () => ({
  useTranslation: () => ({ t: String })
}));
jest.mock("../src/components/tablature-library", () => ({
  getTablatureSong: jest.fn(),
  listTablatureSongs: jest.fn(),
  saveTablature: jest.fn(),
  TAB_LIBRARY_PAGE_SIZE: 30
}));
jest.mock("../src/components/library-files", () => ({
  fileCanceled: jest.fn(),
  readLibraryFile: jest.fn()
}));
jest.mock("../src/screens/song/tools", () => ({
  Sheet: ({ children, ...props }: any) =>
    require("react").createElement(
      require("react-native").View,
      props,
      children
    ),
  Action: ({ label, ...props }: any) =>
    require("react").createElement(require("react-native").Pressable, {
      ...props,
      accessibilityLabel: label
    })
}));

const tab: Tablature = {
  version: 2,
  tempo: 80,
  beatsPerBar: 4,
  beatUnit: 4,
  barCount: 1,
  rests: [],
  notes: [{ string: 2, fret: 7, tick: 24, duration: 24 }]
};
let screen: Renderer.ReactTestRenderer | undefined;
let callbacks: {
  onLoad: jest.Mock;
  onSaved: jest.Mock;
  onNew: jest.Mock;
  onClose: jest.Mock;
};
const action = (label: string) =>
  screen!.root
    .findAll((node) => typeof node.props.onPress === "function")
    .find((node) => node.props.accessibilityLabel === label)!;
const item = (title: string) =>
  screen!.root.findAll(
    (node) =>
      node.props.accessibilityLabel === title &&
      typeof node.props.onPress === "function"
  )[0];
const titleInput = () =>
  screen!.root
    .findAllByType(TextInput)
    .find((node) => node.props.accessibilityLabel === "TabSongTitle")!;

async function render(
  props: Partial<React.ComponentProps<typeof TablatureLibrary>> = {},
  strict = false
) {
  await act(async () => {
    const content = (
      <TablatureLibrary
        mode="save"
        tab={tab}
        song={null}
        {...callbacks}
        {...props}
      />
    );
    screen = Renderer.create(
      strict ? <React.StrictMode>{content}</React.StrictMode> : content
    );
  });
}
async function loadList() {
  await act(async () => {
    await jest.advanceTimersByTimeAsync(150);
  });
}

beforeEach(() => {
  jest.useFakeTimers();
  jest.resetAllMocks();
  jest.spyOn(Alert, "alert").mockImplementation(() => {});
  callbacks = {
    onLoad: jest.fn(),
    onSaved: jest.fn(),
    onNew: jest.fn(),
    onClose: jest.fn()
  };
  jest
    .mocked(listTablatureSongs)
    .mockResolvedValue([{ id: 7, title: "Saved riff" }]);
  jest
    .mocked(getTablatureSong)
    .mockResolvedValue({ id: 7, title: "Saved riff", tablature: tab });
  jest.mocked(saveTablature).mockResolvedValue(17);
});
afterEach(async () => {
  if (screen) await act(async () => screen?.unmount());
  screen = undefined;
  jest.clearAllTimers();
  jest.useRealTimers();
  jest.restoreAllMocks();
});

test.each<[string, Tablature]>([
  ["notes", tab],
  ["rests", { ...tab, notes: [], rests: [{ tick: 0, duration: 24 }] }]
])(
  "saves the whole score with %s only on track two",
  async (_, part) => {
    const score = { ...tab, notes: [], tracks: [part] };
    await render({ tab: score });
    await act(async () => titleInput().props.onChangeText("Second part"));
    const save = action("TabSave");
    await act(async () => save.props.onPress());
    expect(saveTablature).toHaveBeenCalledWith({
      id: undefined,
      title: "Second part",
      source: "editor",
      tablature: score
    });
    expect(save.props.disabled).toBe(false);
  }
);

test("a composed rest-only part can be saved from the library dialog", async () => {
  const silence = {
    ...tab,
    notes: [],
    rests: [{ tick: 0, duration: 24 }]
  };
  await render({ tab: silence });
  await act(async () => titleInput().props.onChangeText("Count a rest"));
  expect(action("TabSave").props.disabled).toBe(false);
  await act(async () => action("TabSave").props.onPress());
  expect(saveTablature).toHaveBeenCalledWith({
    id: undefined,
    title: "Count a rest",
    source: "editor",
    tablature: silence
  });
});

test.each([false, true])(
  "opens a saved tab from the library (StrictMode: %s)",
  async (strict) => {
    await render({ mode: "open" }, strict);
    expect(listTablatureSongs).toHaveBeenCalledWith("", true, 0, true);
    await act(async () => item("Saved riff").props.onPress());
    expect(getTablatureSong).toHaveBeenCalledWith(7, "editor");
    expect(callbacks.onLoad).toHaveBeenCalledTimes(1);
    expect(callbacks.onLoad).toHaveBeenCalledWith(
      expect.objectContaining({ id: 7, title: "Saved riff" }),
      tab,
      undefined
    );
    expect(saveTablature).not.toHaveBeenCalled();
  }
);

test("imports an XML score as a new library item and opens the editable tabs", async () => {
  jest.mocked(readLibraryFile).mockResolvedValue({
    text: tablatureMusicXml(tab, "Imported riff", true),
    name: "riff.xml"
  });
  await render({ mode: "open" });
  await act(async () => action("TabImportXml").props.onPress());
  expect(readLibraryFile).toHaveBeenCalledWith("score");
  const call = jest.mocked(saveTablature).mock.lastCall![0];
  expect(call).toMatchObject({ title: "Imported riff", tablature: { notes: tab.notes } });
  expect(call.id).toBeUndefined();
  expect(callbacks.onLoad).toHaveBeenCalledWith({ id: 17, title: "Imported riff" }, call.tablature);
});

test("a canceled XML pick leaves the score and library alone", async () => {
  jest.mocked(readLibraryFile).mockRejectedValue(new Error("Cancelled"));
  jest.mocked(fileCanceled).mockReturnValue(true);
  await render({ mode: "open" });
  await act(async () => action("TabImportXml").props.onPress());
  expect(saveTablature).not.toHaveBeenCalled();
  expect(callbacks.onLoad).not.toHaveBeenCalled();
  expect(item("Saved riff")).toBeDefined();
});

test("identifies equal titles by artist when attaching a score", async () => {
  const songs = [
    { id: 7, title: "Весна", band_name: "Первая группа" },
    { id: 8, title: "Весна", band_name: "Вторая группа" }
  ];
  jest.mocked(listTablatureSongs).mockResolvedValue(songs);
  jest.mocked(getTablatureSong).mockResolvedValue(songs[1]);
  await render();
  await act(async () => action("TabAttachSong").props.onPress());
  expect(item("Весна · Первая группа")).toBeDefined();
  await act(async () => item("Весна · Вторая группа").props.onPress());
  expect(getTablatureSong).toHaveBeenCalledWith(8, "editor");
  await act(async () => action("TabSave").props.onPress());
  expect(saveTablature).toHaveBeenCalledWith({
    id: 8,
    title: "Весна",
    source: "editor",
    tablature: tab
  });
});

test("a failed search cannot page through the preceding results", async () => {
  const songs = Array.from({ length: 31 }, (_, id) => ({
    id: id + 1,
    title: `Song ${id}`
  }));
  jest
    .mocked(listTablatureSongs)
    .mockResolvedValueOnce(songs)
    .mockResolvedValueOnce(songs.slice(30))
    .mockRejectedValueOnce(new Error("read failed"))
    .mockResolvedValueOnce(songs.slice(0, 1));
  await render({ mode: "open" });
  expect(action("TabLibraryNext").props.disabled).toBe(false);
  await act(async () => action("TabLibraryNext").props.onPress());
  expect(listTablatureSongs).toHaveBeenLastCalledWith("", true, songs[29], true);
  await act(async () =>
    screen!.root.findByType(TextInput).props.onChangeText("Song 0")
  );
  await loadList();
  expect(action("TabLibraryNext")).toBeUndefined();
  expect(action("TabLibraryPrevious")).toBeUndefined();
  await act(async () => action("Retry").props.onPress());
  expect(listTablatureSongs).toHaveBeenLastCalledWith("Song 0", true, 0, true);
  expect(item("Song 0")).toBeDefined();
});

test("lists immediately on open and clearing, and debounces typed searches", async () => {
  await render({ mode: "open" });
  expect(item("Saved riff")).toBeDefined();
  const search = screen!.root.findByType(TextInput);
  await act(async () => search.props.onChangeText("a"));
  await act(async () => search.props.onChangeText("ab"));
  expect(listTablatureSongs).toHaveBeenCalledTimes(1);
  await loadList();
  expect(listTablatureSongs).toHaveBeenLastCalledWith("ab", true, 0, true);
  await act(async () => search.props.onChangeText(""));
  expect(listTablatureSongs).toHaveBeenLastCalledWith("", true, 0, true);
  expect(item("Saved riff")).toBeDefined();
});

test.each([29, 30, 31, 60, 61, 90])(
  "pagination offers only nonempty pages for %i songs",
  async (count) => {
    const songs = Array.from({ length: count }, (_, i) => ({
      id: i + 1,
      title: `Riff ${i + 1}`
    }));
    jest
      .mocked(listTablatureSongs)
      .mockImplementation(
        async (_search, _onlyTabs, start = 0, includeNext = false) => {
          const offset = typeof start === "number" ? start : start.id;
          return songs.slice(offset, offset + (includeNext ? 31 : 30));
        }
      );
    await render({ mode: "open" });
    expect(item("Riff 1")).toBeDefined();
    expect(item("Riff 31")).toBeUndefined();
    if (count <= 30) {
      expect(action("TabLibraryNext")).toBeUndefined();
      return;
    }
    await act(async () => action("TabLibraryNext").props.onPress());
    expect(listTablatureSongs).toHaveBeenLastCalledWith("", true, songs[29], true);
    expect(item("Riff 31")).toBeDefined();
    if (count > 60) {
      await act(async () => action("TabLibraryNext").props.onPress());
      expect(listTablatureSongs).toHaveBeenLastCalledWith("", true, songs[59], true);
      expect(item("Riff 61")).toBeDefined();
    }
    expect(item(`Riff ${count}`)).toBeDefined();
    expect(action("TabLibraryNext").props.disabled).toBe(true);
    if (count > 60) {
      await act(async () => action("TabLibraryPrevious").props.onPress());
      expect(listTablatureSongs).toHaveBeenLastCalledWith("", true, songs[29], true);
      expect(item("Riff 31")).toBeDefined();
    }
    await act(async () => action("TabLibraryPrevious").props.onPress());
    expect(item("Riff 30")).toBeDefined();
  }
);

test("failed save keeps the name and dialog available for retry", async () => {
  jest
    .mocked(saveTablature)
    .mockRejectedValueOnce(new Error("disk full"))
    .mockResolvedValueOnce(17);
  await render();
  await act(async () => titleInput().props.onChangeText(" My riff "));
  await act(async () => action("TabSave").props.onPress());
  expect(callbacks.onSaved).not.toHaveBeenCalled();
  expect(callbacks.onClose).not.toHaveBeenCalled();
  expect(titleInput().props.value).toBe(" My riff ");
  expect(
    screen!.root.findAll(
      (node) =>
        node.props.accessibilityRole === "alert" &&
        node.props.children === "TabSaveFailed"
    ).length
  ).toBeGreaterThan(0);
  expect(action("TabSave").props.disabled).toBe(false);
  await act(async () => action("TabSave").props.onPress());
  expect(saveTablature).toHaveBeenCalledTimes(2);
  expect(callbacks.onSaved).toHaveBeenCalledWith(
    { id: 17, title: "My riff" },
    tab
  );
});

test("two rapid save taps share one operation and block close until it finishes", async () => {
  let finish!: (id: number) => void;
  jest.mocked(saveTablature).mockReturnValue(
    new Promise((resolve) => {
      finish = resolve;
    })
  );
  await render({ song: { id: 7, title: "Saved riff" } });
  const press = action("TabSave").props.onPress;
  await act(async () => {
    press();
    press();
  });
  expect(saveTablature).toHaveBeenCalledTimes(1);
  expect(action("TabSaving").props.disabled).toBe(true);
  await act(async () => screen!.root.findByType(Sheet).props.onClose());
  expect(callbacks.onClose).not.toHaveBeenCalled();
  await act(async () => finish(7));
  expect(callbacks.onSaved).toHaveBeenCalledTimes(1);
});

test("cancelling replacement leaves the previously linked song selected", async () => {
  const original = { id: 17, title: "Original target" };
  jest.mocked(getTablatureSong).mockImplementation(async (id) => ({
    id,
    title: id === 17 ? original.title : "Saved riff",
    tablature: tab
  }));
  await render({ song: original });
  expect(getTablatureSong).toHaveBeenCalledWith(original.id, "title");
  await act(async () => action("TabAttachSong").props.onPress());
  await loadList();
  expect(listTablatureSongs).toHaveBeenCalledWith("", false, 0, true);
  await act(async () => item("Saved riff").props.onPress());
  const confirmation = jest.mocked(Alert.alert).mock.calls.at(-1)!;
  expect(confirmation[1]).toBe("TabReplaceAttached");
  const cancel = confirmation[2]!.find((button) => button.style === "cancel")!;
  await act(async () => cancel.onPress?.());
  expect(saveTablature).not.toHaveBeenCalled();
  await act(async () => action("Back").props.onPress());
  expect(titleInput().props.value).toBe(original.title);
  await act(async () => action("TabSave").props.onPress());
  expect(saveTablature).toHaveBeenCalledWith({
    id: 17,
    title: original.title,
    source: "editor",
    tablature: tab
  });
});

test("a late save completion cannot reopen or update a closed editor", async () => {
  let finish!: (id: number) => void;
  jest.mocked(saveTablature).mockReturnValue(
    new Promise((resolve) => {
      finish = resolve;
    })
  );
  await render({ song: { id: 7, title: "Riff" } });
  await act(async () => action("TabSave").props.onPress());
  await act(async () => screen!.unmount());
  screen = undefined;
  await act(async () => finish(7));
  expect(callbacks.onSaved).not.toHaveBeenCalled();
});

test.each([false, true])(
  "refreshes a stale Play song name before saving (StrictMode: %s)",
  async (strict) => {
    jest.mocked(saveTablature).mockResolvedValue(7);
    let finish!: (song: {
      id: number;
      title: string;
      tablature: Tablature;
    }) => void;
    jest.mocked(getTablatureSong).mockReturnValue(
      new Promise((resolve) => {
        finish = resolve;
      })
    );
    await render({ song: { id: 7, title: "Old Play title" } }, strict);
    expect(titleInput().props.editable).toBe(false);
    expect(action("TabLoading").props.disabled).toBe(true);
    expect(action("TabAttachSong").props.disabled).toBe(true);
    await act(async () => action("TabLoading").props.onPress());
    expect(saveTablature).not.toHaveBeenCalled();
    await act(async () =>
      finish({ id: 7, title: "Renamed in library", tablature: tab })
    );
    expect(titleInput().props.value).toBe("Renamed in library");
    expect(titleInput().props.editable).toBe(true);
    await act(async () => action("TabSave").props.onPress());
    expect(saveTablature).toHaveBeenCalledWith({
      id: 7,
      title: "Renamed in library",
      source: "editor",
      tablature: tab
    });
    expect(callbacks.onSaved).toHaveBeenCalledWith(
      { id: 7, title: "Renamed in library" },
      tab
    );
  }
);

test("a late retry refresh preserves the title explicitly entered after a read failure", async () => {
  let finish!: (song: {
    id: number;
    title: string;
    tablature: Tablature;
  }) => void;
  jest
    .mocked(getTablatureSong)
    .mockRejectedValueOnce(new Error("read failed"))
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        })
    );
  await render({ song: { id: 7, title: "Old Play title" } });
  expect(action("TabSave").props.disabled).toBe(true);
  expect(titleInput().props.editable).toBe(true);
  await act(async () =>
    titleInput().props.onChangeText("My explicit new title")
  );
  await act(async () => action("Retry").props.onPress());
  expect(titleInput().props.editable).toBe(false);
  await act(async () =>
    finish({ id: 7, title: "Current database title", tablature: tab })
  );
  expect(titleInput().props.value).toBe("My explicit new title");
  await act(async () => action("TabSave").props.onPress());
  expect(saveTablature).toHaveBeenCalledWith({
    id: 7,
    title: "My explicit new title",
    source: "editor",
    tablature: tab
  });
});

test("a deleted linked song can only be saved as a new song until another target is selected", async () => {
  jest.mocked(getTablatureSong).mockResolvedValue(undefined);
  await render({ song: { id: 7, title: "Removed song" } });
  expect(action("TabSave").props.disabled).toBe(true);
  await act(async () => action("TabSave").props.onPress());
  expect(saveTablature).not.toHaveBeenCalled();
  await act(async () => action("TabSaveAsNew").props.onPress());
  expect(action("TabSave").props.disabled).toBe(false);
  await act(async () => action("TabSave").props.onPress());
  expect(saveTablature).toHaveBeenCalledWith({
    id: undefined,
    title: "Removed song",
    source: "editor",
    tablature: tab
  });
});

test("closing during title refresh ignores a late result", async () => {
  let finish!: (song: {
    id: number;
    title: string;
    tablature: Tablature;
  }) => void;
  jest.mocked(getTablatureSong).mockReturnValue(
    new Promise((resolve) => {
      finish = resolve;
    })
  );
  await render({ song: { id: 7, title: "Old title" } });
  await act(async () => screen!.root.findByType(Sheet).props.onClose());
  expect(callbacks.onClose).toHaveBeenCalledTimes(1);
  await act(async () => screen!.unmount());
  screen = undefined;
  await act(async () => finish({ id: 7, title: "Late title", tablature: tab }));
  expect(callbacks.onSaved).not.toHaveBeenCalled();
  expect(callbacks.onLoad).not.toHaveBeenCalled();
  expect(saveTablature).not.toHaveBeenCalled();
});

test("returning from target selection keeps a failed refresh retryable", async () => {
  jest.mocked(getTablatureSong).mockRejectedValue(new Error("read failed"));
  await render({ song: { id: 7, title: "Old title" } });
  await act(async () => action("TabAttachSong").props.onPress());
  await loadList();
  await act(async () => action("Back").props.onPress());
  expect(action("Retry").props.disabled).toBe(false);
  expect(action("TabSave").props.disabled).toBe(true);
  expect(titleInput().props.value).toBe("Old title");
});
