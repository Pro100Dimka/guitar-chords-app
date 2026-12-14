import { Dirs, FileSystem } from "react-native-file-access";

/** Observers must snapshot synchronously: later score stages can mutate notes. */
export type RecognitionTrace = (stage: string, value: unknown) => void;

export const RECOGNITION_DIAGNOSTIC_MARKER =
  "recognition-diagnostics-next.json";

type DiagnosticGlobal = typeof globalThis & {
  __FREETUNE_DIAGNOSTIC_BUNDLE__?: unknown;
};

/** Opt in for one import with an empty marker in the app's Documents directory.
 * No audio is copied or uploaded. Diagnostic failures cannot change recognition. */
export async function beginRecognitionDiagnostics() {
  if (!Dirs?.DocumentDir || typeof FileSystem.exists !== "function") return;
  const root = Dirs.DocumentDir;
  const marker = `${root}/${RECOGNITION_DIAGNOSTIC_MARKER}`;
  const marked = await FileSystem.exists(marker).catch(() => false);
  // Only the explicitly requested diagnostic preview contains this prelude.
  // Its first import can arm itself after installation into a new container.
  const value = (globalThis as DiagnosticGlobal).__FREETUNE_DIAGNOSTIC_BUNDLE__;
  const bundle =
    typeof value === "string" && /^[a-f0-9]{64}$/.test(value)
      ? value
      : undefined;
  const consumed = bundle
    ? `${root}/recognition-diagnostics-${bundle}.used.json`
    : undefined;
  const preview =
    consumed && !(await FileSystem.exists(consumed).catch(() => true));
  if (!marked && !preview) return;
  const path = `${root}/recognition-diagnostics/${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  try {
    const directory = `${root}/recognition-diagnostics`;
    if (!(await FileSystem.exists(directory)))
      await FileSystem.mkdir(directory);
    await FileSystem.mkdir(path);
    // Consume only after the output directory exists, not on picker cancellation.
    if (preview && consumed)
      await FileSystem.writeFile(consumed, JSON.stringify({ path }), "utf8");
    if (marked) await FileSystem.unlink(marker);
  } catch {
    return;
  }
  const stages: { stage: string; file: string }[] = [];
  const errors: string[] = [];
  let pending = Promise.resolve();
  let closed = false;
  const trace: RecognitionTrace = (stage, value) => {
    if (closed) return;
    const file = `${String(stages.length).padStart(3, "0")}-${stage.replace(/[^a-z0-9-]/gi, "_")}.json`;
    stages.push({ stage, file });
    let snapshot: string;
    try {
      snapshot = JSON.stringify(value ?? null);
    } catch {
      errors.push(file);
      return;
    }
    pending = pending.then(async () => {
      try {
        await FileSystem.writeFile(`${path}/${file}`, snapshot, "utf8");
      } catch {
        errors.push(file);
      }
    });
  };
  return {
    trace,
    async finish(status: "complete" | "failed" | "cancelled") {
      closed = true;
      await pending;
      await FileSystem.writeFile(
        `${path}/manifest.json`,
        JSON.stringify({
          version: 1,
          status,
          stages,
          errors,
          ...(bundle ? { diagnosticBundle: bundle } : {})
        }),
        "utf8"
      ).catch(() => {});
      return path;
    }
  };
}
