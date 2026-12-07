// @ts-nocheck
// Node-only CLI; the shared theory module is checked by the RN TypeScript project.
const process = require("node:process");
require("./load-app-typescript.cjs");
async function main() {
  const { theoryChordDraft } = require("../src/components/chord-theory.ts");
  const {
    inferSongAccompaniment,
    recoverRecurringChordChanges,
    supplementSongAccompaniment
  } = require("../src/components/song-accompaniment.ts");
  let input = "";
  for await (const chunk of process.stdin) input += chunk;
  const raw = JSON.parse(input);
  const { guitarEvidence, guitarParts, ...result } = raw;
  const segments = recoverRecurringChordChanges(
    result,
    theoryChordDraft(result.segments, result.key ?? null),
    result.duration
  );
  const rhythmInput = guitarEvidence
    ? {
        tempo: result.tempo,
        noteEvents: guitarEvidence.noteEvents,
        noteEventsVersion: guitarEvidence.noteEventsVersion,
        noteEventsTruncated: guitarEvidence.noteEventsTruncated,
        segments
      }
    : { ...result, segments };
  const primary = inferSongAccompaniment(rhythmInput, result.duration);
  const accompaniment = primary && guitarEvidence?.segments?.length
    ? supplementSongAccompaniment(
        primary,
        inferSongAccompaniment(
          {
            ...rhythmInput,
            segments: theoryChordDraft(guitarEvidence.segments, guitarEvidence.key ?? null)
          },
          result.duration
        )
      )
    : primary;
  process.stdout.write(
    JSON.stringify({
      ...result,
      observedSegments: result.segments,
      segments,
      accompaniment,
      ...(guitarParts && {
        tablature: require("../src/components/recorded-guitar-tablature.ts")
          .recordedGuitarScore(raw, result.duration, segments, accompaniment)
      }),
      variant: guitarEvidence
        ? "theory accompaniment draft using isolated guitar"
        : "theory accompaniment draft"
    })
  );
}
main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
