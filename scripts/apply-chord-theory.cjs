// @ts-nocheck
// Node-only CLI; the shared theory module is checked by the RN TypeScript project.
const process = require("node:process");
async function main() {
  const { theoryChordDraft } =
    await import("../src/components/chord-theory.ts");
  let input = "";
  for await (const chunk of process.stdin) input += chunk;
  const result = JSON.parse(input);
  const segments = theoryChordDraft(result.segments, result.key ?? null);
  process.stdout.write(
    JSON.stringify({
      ...result,
      observedSegments: result.segments,
      segments,
      variant: "theory accompaniment draft"
    })
  );
}
main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
