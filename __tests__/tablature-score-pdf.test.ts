import {
  prepareScorePages,
  writeScorePdf
} from "../src/components/tablature-score-pdf";
import { emptyTablature } from "../src/components/tablature";
import { tablatureMusicXml } from "../src/components/tablature-score";
import { saveTablatureScore } from "../src/components/tablature-score-file";
import * as work from "../src/components/cooperative-work";
import { saveDocuments } from "@react-native-documents/picker";
import { FileSystem } from "react-native-file-access";
import { Environment, importer, rendering, WebPlatform } from "@coderline/alphatab";
import { Skia } from "@shopify/react-native-skia";

jest.mock("@shopify/react-native-skia", () => ({
  ImageFormat: { JPEG: 3 },
  Skia: {
    FontMgr: { System: jest.fn(() => ({})) },
    SVG: { MakeFromString: jest.fn(() => ({ dispose: jest.fn() })) },
    Surface: {
      MakeOffscreen: jest.fn(() => ({
        getCanvas: () => ({ scale: jest.fn(), drawSvg: jest.fn() }),
        flush: jest.fn(),
        dispose: jest.fn(),
        makeImageSnapshot: () => ({
          encodeToBytes: () => Uint8Array.from([255, 216, 255, 217]),
          dispose: jest.fn()
        })
      }))
    }
  }
}));

function renderScorePages(
  tab: Parameters<typeof prepareScorePages>[0],
  title: string
) {
  const score = prepareScorePages(tab, title);
  try {
    return score.pages.map((render) => render());
  } finally {
    score.dispose();
  }
}

test("guitar and drums export together with unpitched percussion", () => {
  const tab = {
    ...emptyTablature(),
    notes: [{ string: 0, fret: 3, tick: 0, duration: 24 }],
    tracks: [
      {
        ...emptyTablature(),
        instrument: "drums" as const,
        notes: [
          { string: 0, fret: 0, tick: 0, duration: 24 },
          { string: 3, fret: 0, tick: 0, duration: 24 }
        ]
      }
    ]
  };
  const xml = tablatureMusicXml(tab, "Guitar and drums", true);
  expect(xml).toContain("<sign>TAB</sign>");
  expect(xml).toContain("<sign>percussion</sign>");
  expect(xml.match(/<unpitched>/g)).toHaveLength(2);
  expect(xml).toContain('<instrument id="P2-I4"/>');
  expect(
    renderScorePages(tab, "Guitar and drums")
      .map(({ svg }) => svg)
      .join("")
  ).toMatch(/Drums\s2/);
});

test("PDF export engraves both guitar parts and saves a named PDF", async () => {
  jest.mocked(FileSystem.writeFile).mockClear();
  jest.mocked(saveDocuments).mockClear();
  jest
    .mocked(saveDocuments)
    .mockResolvedValue([
      { uri: "content://scores/duet.pdf", name: "Дует.pdf", error: null }
    ]);
  jest.mocked(FileSystem.unlink).mockResolvedValue(undefined);
  const tab = {
    ...emptyTablature(80),
    notes: [{ string: 0, fret: 3, tick: 0, duration: 24 }],
    tracks: [
      {
        ...emptyTablature(80),
        notes: [{ string: 5, fret: 0, tick: 0, duration: 24 }]
      }
    ]
  };
  const environment = Environment as { webPlatform: WebPlatform };
  const initialPlatform = environment.webPlatform;
  environment.webPlatform = WebPlatform.Browser;
  try {
    const firstPage = renderScorePages(tab, "Дует")[0].svg;
    expect(firstPage).toContain("Guitar\u00a01");
    expect(firstPage).toContain("Guitar\u00a02");
    await saveTablatureScore(tab, "Дует");
    expect(environment.webPlatform).toBe(WebPlatform.Browser);
  } finally {
    environment.webPlatform = initialPlatform;
  }
  expect(Skia.SVG.MakeFromString).toHaveBeenCalledWith(
    expect.stringContaining("Дует"),
    jest.mocked(Skia.FontMgr.System).mock.results[0].value
  );
  expect(FileSystem.writeFile).toHaveBeenCalledWith(
    expect.stringMatching(/\/Дует\.pdf$/),
    expect.stringMatching(/^JVBERi0xLjQ/),
    "base64"
  );
  expect(saveDocuments).toHaveBeenCalledWith(
    expect.objectContaining({
      fileName: "Дует.pdf",
      mimeType: "application/pdf"
    })
  );
});

test("cancelling MusicXML preparation skips the write and picker and cleans up", async () => {
  jest.mocked(FileSystem.writeFile).mockClear();
  jest.mocked(FileSystem.unlink).mockClear();
  jest.mocked(saveDocuments).mockClear();
  const controller = new AbortController();
  const turn = jest.spyOn(work, "backgroundTurn").mockImplementation(async () => {
    controller.abort();
  });
  try {
    const tab = { ...emptyTablature(), barCount: 1024 };
    await saveTablatureScore(tab, "Cancel", "musicxml", controller.signal);
    expect(turn).toHaveBeenCalled();
    expect(FileSystem.writeFile).not.toHaveBeenCalled();
    expect(saveDocuments).not.toHaveBeenCalled();
    expect(FileSystem.unlink).toHaveBeenCalledTimes(2);
  } finally {
    turn.mockRestore();
  }
});

test("simultaneous score exports use independent temporary files", async () => {
  jest.mocked(FileSystem.writeFile).mockClear();
  jest.mocked(FileSystem.unlink).mockClear();
  jest.mocked(saveDocuments).mockClear();
  const now = jest.spyOn(Date, "now").mockReturnValue(1000);
  jest.mocked(FileSystem.writeFile).mockResolvedValue(undefined);
  jest.mocked(FileSystem.unlink).mockResolvedValue(undefined);
  jest.mocked(saveDocuments).mockResolvedValue([
    {
      uri: "content://scores/export.xml",
      name: "Same title.xml",
      error: null
    }
  ]);
  try {
    await Promise.all([
      saveTablatureScore(emptyTablature(80), "Same title", "musicxml"),
      saveTablatureScore(emptyTablature(120), "Same title", "musicxml")
    ]);
    const paths = jest
      .mocked(FileSystem.writeFile)
      .mock.calls.map(([path]) => path);
    expect(new Set(paths).size).toBe(2);
    for (const [, xml] of jest.mocked(FileSystem.writeFile).mock.calls) {
      expect(xml).toContain('<score-partwise version="2.0">');
      expect(xml).toContain("<midi-channel>1</midi-channel>");
      expect(xml).toContain("<midi-program>26</midi-program>");
      expect(xml).toContain("<sign>TAB</sign>");
    }
    expect(
      jest.mocked(FileSystem.unlink).mock.calls.map(([path]) => path)
    ).toEqual(expect.arrayContaining(paths));
    expect(paths.every((path) => path.endsWith("/Same title.xml"))).toBe(true);
    expect(
      jest.mocked(saveDocuments).mock.calls.map(([options]) => options.fileName)
    ).toEqual(["Same title.xml", "Same title.xml"]);
  } finally {
    now.mockRestore();
  }
});

test("a PDF export failure cleans up the partial file and can be retried", async () => {
  jest.mocked(FileSystem.writeFile).mockClear();
  jest.mocked(FileSystem.unlink).mockClear();
  jest.mocked(saveDocuments).mockClear();
  const fileError = new Error("Disk full");
  jest.mocked(FileSystem.appendFile).mockRejectedValueOnce(fileError);
  const tab = emptyTablature(80);
  await expect(saveTablatureScore(tab, "Retry")).rejects.toBe(fileError);
  const failedPath = jest.mocked(FileSystem.writeFile).mock.lastCall![0];
  expect(FileSystem.unlink).toHaveBeenCalledWith(failedPath);
  expect(FileSystem.unlink).toHaveBeenCalledWith(
    failedPath.replace(/\/[^/]+$/, "")
  );
  expect(saveDocuments).not.toHaveBeenCalled();

  const surfaceError = new Error("Offscreen allocation failed");
  jest.mocked(Skia.Surface.MakeOffscreen).mockImplementationOnce(() => {
    throw surfaceError;
  });
  await expect(saveTablatureScore(tab, "Retry")).rejects.toBe(surfaceError);
  expect(
    jest.mocked(Skia.SVG.MakeFromString).mock.results.at(-1)?.value.dispose
  ).toHaveBeenCalled();
  expect(saveDocuments).not.toHaveBeenCalled();

  await expect(saveTablatureScore(tab, "Retry")).resolves.toBeUndefined();
  expect(jest.mocked(FileSystem.writeFile).mock.lastCall![0]).not.toBe(
    failedPath
  );
  expect(saveDocuments).toHaveBeenCalledTimes(1);
});

test("aborting a PDF export removes the partial file before opening the picker", async () => {
  const controller = new AbortController();
  jest.mocked(saveDocuments).mockClear();
  jest.mocked(FileSystem.unlink).mockClear();
  const raster = jest.mocked(Skia.Surface.MakeOffscreen);
  raster.mockClear();
  jest.mocked(FileSystem.writeFile).mockImplementationOnce(async () => {
    controller.abort();
  });
  await saveTablatureScore(
    emptyTablature(),
    "Cancelled",
    "pdf",
    controller.signal
  );
  const path = jest.mocked(FileSystem.writeFile).mock.lastCall![0];
  expect(raster).not.toHaveBeenCalled();
  expect(saveDocuments).not.toHaveBeenCalled();
  expect(FileSystem.unlink).toHaveBeenCalledWith(path);
  expect(FileSystem.unlink).toHaveBeenCalledWith(path.replace(/\/[^/]+$/, ""));
});

test("cancelling after PDF score loading skips layout and file creation", async () => {
  const controller = new AbortController();
  const load = importer.ScoreLoader.loadScoreFromBytes;
  const loader = jest.spyOn(importer.ScoreLoader, "loadScoreFromBytes")
    .mockImplementationOnce((data, settings) => {
      const score = load.call(importer.ScoreLoader, data, settings);
      controller.abort();
      return score;
    });
  const layout = jest.spyOn(rendering.ScoreRenderer.prototype, "renderScore");
  jest.mocked(FileSystem.writeFile).mockClear();
  jest.mocked(saveDocuments).mockClear();
  try {
    await saveTablatureScore(emptyTablature(), "Cancel", "pdf", controller.signal);
    expect(loader).toHaveBeenCalledTimes(1);
    expect(layout).not.toHaveBeenCalled();
    expect(FileSystem.writeFile).not.toHaveBeenCalled();
    expect(saveDocuments).not.toHaveBeenCalled();
  } finally {
    loader.mockRestore();
    layout.mockRestore();
  }
});

test("cancelling a multi-page PDF leaves a concurrent export complete", async () => {
  const controller = new AbortController();
  const tab = {
    ...emptyTablature(),
    barCount: 32,
    notes: Array.from({ length: 128 }, (_, index) => ({
      tick: index * 24,
      duration: 24,
      string: index % 6,
      fret: index % 12
    }))
  };
  const append = jest.mocked(FileSystem.appendFile);
  const remove = jest.mocked(FileSystem.unlink);
  const picker = jest.mocked(saveDocuments);
  const render = jest.spyOn(rendering.ScoreRenderer.prototype, "renderResult");
  const dispose = jest.spyOn(rendering.ScoreRenderer.prototype, "destroy");
  const platform = Environment.webPlatform;
  append.mockClear();
  remove.mockClear();
  picker.mockClear();
  append.mockImplementation(async (path) => {
    if (path.endsWith("/Cancelled.pdf")) controller.abort();
  });
  try {
    await Promise.all([
      saveTablatureScore(tab, "Cancelled", "pdf", controller.signal),
      saveTablatureScore(tab, "Complete")
    ]);
    const written = append.mock.calls;
    expect(
      written.filter(([path]) => path.endsWith("/Cancelled.pdf"))
    ).toHaveLength(1);
    const complete = written.filter(([path]) => path.endsWith("/Complete.pdf"));
    expect(complete.length).toBeGreaterThan(2);
    expect(Buffer.from(complete.at(-1)![1], "base64").toString()).toContain(
      "%%EOF"
    );
    expect(picker.mock.calls.map(([options]) => options.fileName)).toEqual([
      "Complete.pdf"
    ]);
    expect(remove).toHaveBeenCalledWith(
      written.find(([path]) => path.endsWith("/Cancelled.pdf"))![0]
    );
    expect(remove).toHaveBeenCalledWith(complete[0][0]);
    expect(new Set(render.mock.instances).size).toBe(2);
    expect(dispose).toHaveBeenCalledTimes(2);
    expect(Environment.webPlatform).toBe(platform);
  } finally {
    render.mockRestore();
    dispose.mockRestore();
    append.mockResolvedValue(undefined);
  }
});

test.each([5, 9, 10, 16])("PDF keeps the heading with the first system for %i parts", count => {
  const part = (index: number) => ({
    ...emptyTablature(120),
    version: 3 as const,
    notes: [{ tick: 0, duration: 24, string: index % 6, fret: index % 12 }]
  });
  const tab = { ...part(0), tracks: Array.from({ length: count - 1 }, (_, i) => part(i + 1)) };
  const pages = renderScorePages(tab, "Ensemble");
  expect(pages[0].svg).toContain("Ensemble");
  expect(pages[0].svg.includes("<path")).toBe(true);
  expect(pages).toHaveLength(1);
});

test("PDF score engraves staff notation and paginates long scores", () => {
  const tab = {
    ...emptyTablature(80),
    barCount: 48,
    notes: Array.from({ length: 192 }, (_, index) => ({
      tick: index * 24,
      string: 5,
      fret: index % 12,
      duration: 24
    })),
    repeats: [{ startBar: 0, endBar: 1 }]
  };
  const pages = renderScorePages(tab, "Мелодія & бас");
  expect(pages.length).toBeGreaterThan(1);
  expect(pages[0].svg).toContain("<path");
  expect(pages[0].svg).toContain("Мелодія");
  expect(pages[0].svg).not.toMatch(/<text[^>]*>&#57\d+;/);
  expect(
    pages.every(({ width, height }) => width === 595 && height === 842)
  ).toBe(true);
});

test("PDF preserves binary page payload and points xref at real objects", async () => {
  const bytes = Uint8Array.from([0xff, 0xd8, 0, 0xff, 0xd9]);
  const chunks: Buffer[] = [];
  await writeScorePdf(
    2,
    "Ноти",
    (page) => {
      expect(chunks).toHaveLength(page + 1);
      return { bytes, width: 2, height: 3 };
    },
    async (chunk) => {
      chunks.push(Buffer.from(chunk));
    }
  );
  expect(chunks).toHaveLength(4);
  const pdf = Buffer.concat(chunks);
  const text = Array.from(pdf, (byte) => String.fromCharCode(byte)).join("");
  expect(text).toContain("%PDF-1.4");
  expect(text).toContain("/Filter /DCTDecode /Length 5");
  expect(text).toContain("/Title <FEFF041d043e04420438>");
  const xref = Number(/startxref\n(\d+)/.exec(text)?.[1]);
  expect(text.slice(xref)).toMatch(/^xref\n0 10/);
  const offsets = [...text.slice(xref).matchAll(/(\d{10}) 00000 n/g)];
  expect(offsets).toHaveLength(9);
  for (const [index, match] of offsets.entries())
    expect(text.slice(Number(match[1]))).toMatch(
      new RegExp(`^${index + 1} 0 obj`)
    );
});

test("GP6 export keeps overlapping strings playable within four voices", () => {
  const tab = emptyTablature(90);
  tab.notes = Array.from({ length: 6 }, (_, string) => ({
    string,
    fret: 0,
    tick: string,
    duration: 24
  }));
  const xml = tablatureMusicXml(tab, "Test", true, true);
  expect(xml).not.toMatch(/<voice>[5-9]<\/voice>/);
  expect(xml).toContain("<midi-channel>1</midi-channel>");
  expect(xml).toContain("<midi-program>26</midi-program>");
  expect(xml).toContain("<volume>85</volume>");
  const notes = xml
    .match(/<note>[\s\S]*?<\/note>/g)!
    .filter((n) => n.includes("<pitch>"));
  expect(notes.filter((n) => !n.includes('<tie type="stop"/>'))).toHaveLength(
    6
  );
  for (const note of notes) {
    expect(note).toContain('<instrument id="P1-I1"/>');
    expect(note).toContain("<type>");
    expect(note).toContain("<fret>0</fret>");
  }
});
