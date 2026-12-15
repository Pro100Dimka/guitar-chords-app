import { fromByteArray } from "base64-js";
import { tablatureMusicXml } from "./tablature-score";
import type { Tablature } from "./tablature";

let exportSequence = 0;

async function renderPdf(
  tab: Tablature,
  title: string,
  write: (bytes: Uint8Array) => Promise<void>,
  signal?: AbortSignal
) {
  const { Skia, ImageFormat } =
    require("@shopify/react-native-skia") as typeof import("@shopify/react-native-skia");
  const { prepareScorePages, writeScorePdf } =
    require("./tablature-score-pdf") as typeof import("./tablature-score-pdf");
  const pixelRatio = 2.5;
  const fontManager = Skia.FontMgr.System();
  const { pages, dispose } = prepareScorePages(tab, title);
  try {
    await writeScorePdf(
      pages.length,
      title,
      async (index) => {
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
        if (signal?.aborted) throw new Error("ScoreExportCancelled");
        const page = pages[index]();
        const width = Math.round(page.width * pixelRatio);
        const height = Math.round(page.height * pixelRatio);
        const svg = Skia.SVG.MakeFromString(page.svg, fontManager);
        if (!svg) throw new Error("ScoreRenderError");
        let surface: ReturnType<typeof Skia.Surface.MakeOffscreen> = null;
        try {
          surface = Skia.Surface.MakeOffscreen(width, height);
          if (!surface) throw new Error("ScoreRenderError");
          const canvas = surface.getCanvas();
          canvas.scale(width / page.width, height / page.height);
          canvas.drawSvg(svg, page.width, page.height);
          surface.flush();
          const snapshot = surface.makeImageSnapshot();
          try {
            const bytes = snapshot.encodeToBytes(ImageFormat.JPEG, 96);
            if (!bytes.length) throw new Error("ScoreRenderError");
            return { bytes, width, height };
          } finally {
            snapshot.dispose();
          }
        } finally {
          surface?.dispose();
          svg.dispose();
        }
      },
      write
    );
  } finally {
    dispose();
  }
}

export async function saveTablatureScore(
  tab: Tablature,
  title: string,
  format: "pdf" | "musicxml" = "pdf",
  signal?: AbortSignal
) {
  if (signal?.aborted) return;
  const { saveDocuments, isErrorWithCode, errorCodes } =
    require("@react-native-documents/picker") as typeof import("@react-native-documents/picker");
  const { Dirs, FileSystem } =
    require("react-native-file-access") as typeof import("react-native-file-access");
  const name = `${
    title
      .trim()
      .replace(/[^\p{L}\p{N} _-]/gu, "_")
      .slice(0, 80) || "FreeTune"
  }.${format === "musicxml" ? "xml" : format}`;
  const directory = `${Dirs.CacheDir}/score-${Date.now()}-${++exportSequence}`;
  const path = `${directory}/${name}`;
  await FileSystem.mkdir(directory);
  try {
    if (signal?.aborted) return;
    if (format === "pdf") {
      let first = true;
      await renderPdf(
        tab,
        title,
        async (bytes) => {
          if (signal?.aborted) throw new Error("ScoreExportCancelled");
          const encoded = fromByteArray(bytes);
          if (first) {
            await FileSystem.writeFile(path, encoded, "base64");
            first = false;
          } else await FileSystem.appendFile(path, encoded, "base64");
        },
        signal
      );
    } else
      await FileSystem.writeFile(
        path,
        tablatureMusicXml(tab, title, true, true),
        "utf8"
      );
    if (signal?.aborted) return;
    const results = await saveDocuments({
      sourceUris: [encodeURI(`file://${path}`)],
      fileName: name,
      mimeType: format === "pdf" ? "application/pdf" : "application/xml",
      copy: true
    });
    if (results.some((result) => result.error))
      throw new Error("ScoreSaveError");
  } catch (error) {
    if (
      !signal?.aborted &&
      (!isErrorWithCode(error) || error.code !== errorCodes.OPERATION_CANCELED)
    )
      throw error;
  } finally {
    await FileSystem.unlink(path).catch(() => undefined);
    await FileSystem.unlink(directory).catch(() => undefined);
  }
}
