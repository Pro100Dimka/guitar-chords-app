import { tablatureMusicXml } from "./tablature-score";
import type { Tablature } from "./tablature";

export async function saveTablatureScore(tab: Tablature, title: string) {
  const { saveDocuments, isErrorWithCode, errorCodes } =
    await import("@react-native-documents/picker");
  const { Dirs, FileSystem } = await import("react-native-file-access");
  const name = `${
    title
      .trim()
      .replace(/[^\p{L}\p{N} _-]/gu, "_")
      .slice(0, 80) || "FreeTune"
  }.musicxml`;
  const path = `${Dirs.CacheDir}/score-${Date.now()}-${name}`;
  try {
    await FileSystem.writeFile(path, tablatureMusicXml(tab, title), "utf8");
    const results = await saveDocuments({
      sourceUris: [encodeURI(`file://${path}`)],
      fileName: name,
      mimeType: "application/vnd.recordare.musicxml+xml",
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
