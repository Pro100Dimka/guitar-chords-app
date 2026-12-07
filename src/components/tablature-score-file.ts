import { fromByteArray } from "base64-js";
import { tablatureMusicXml } from "./tablature-score";
import type { Tablature } from "./tablature";

let exportSequence = 0;

async function renderPdf(tab: Tablature, title: string) {
  const { Skia, ImageFormat } = await import("@shopify/react-native-skia");
  const { scorePages, scorePdf } = await import("./tablature-score-pdf");
  const images = [];
  const pixelRatio = 2.5;
  for (const page of scorePages(tab, title)) {
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    const width = Math.round(page.width * pixelRatio);
    const height = Math.round(page.height * pixelRatio);
    const svg = Skia.SVG.MakeFromString(page.svg);
    const surface = Skia.Surface.MakeOffscreen(width, height);
    if (!svg || !surface) {
      svg?.dispose();
      surface?.dispose();
      throw new Error("ScoreRenderError");
    }
    try {
      const canvas = surface.getCanvas();
      canvas.scale(width / page.width, height / page.height);
      canvas.drawSvg(svg, page.width, page.height);
      surface.flush();
      const snapshot = surface.makeImageSnapshot();
      try {
        const bytes = snapshot.encodeToBytes(ImageFormat.JPEG, 96);
        if (!bytes.length) throw new Error("ScoreRenderError");
        images.push({ bytes, width, height });
      } finally {
        snapshot.dispose();
      }
    } finally {
      surface.dispose();
      svg.dispose();
    }
  }
  return fromByteArray(scorePdf(images, title));
}

export async function saveTablatureScore(
  tab: Tablature,
  title: string,
  format: "pdf" | "musicxml" = "pdf"
) {
  const { saveDocuments, isErrorWithCode, errorCodes } =
    require("@react-native-documents/picker") as typeof import("@react-native-documents/picker");
  const { Dirs, FileSystem } =
    require("react-native-file-access") as typeof import("react-native-file-access");
  const name = `${
    title
      .trim()
      .replace(/[^\p{L}\p{N} _-]/gu, "_")
      .slice(0, 80) || "FreeTune"
  }.${format}`;
  const path = `${Dirs.CacheDir}/score-${Date.now()}-${++exportSequence}-${name}`;
  try {
    if (format === "pdf")
      await FileSystem.writeFile(path, await renderPdf(tab, title), "base64");
    else
      await FileSystem.writeFile(path, tablatureMusicXml(tab, title), "utf8");
    const results = await saveDocuments({
      sourceUris: [encodeURI(`file://${path}`)],
      fileName: name,
      mimeType:
        format === "pdf"
          ? "application/pdf"
          : "application/vnd.recordare.musicxml+xml",
      copy: true
    });
    if (results.some((result) => result.error))
      throw new Error("ScoreSaveError");
  } catch (error) {
    if (!isErrorWithCode(error) || error.code !== errorCodes.OPERATION_CANCELED)
      throw error;
  } finally {
    await FileSystem.unlink(path).catch(() => undefined);
  }
}
