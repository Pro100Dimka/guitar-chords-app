import { db } from "./database";

// A real library entry keeps takes covered by existing backup, export and delete
// flows. Do not invent a reserved song ID that can collide or create orphan files.
const marker = "{comment:FreeTune play recordings}";
let opening: Promise<number> | undefined;
export function playRecordingsSong(title: string): Promise<number> {
  if (opening) return opening;
  const operation = new Promise<number>((resolve, reject) => {
    let id = 0;
    db.transaction(
      (tx) => {
        tx.executeSql(
          "SELECT id FROM songs WHERE content = ? ORDER BY id LIMIT 1",
          [marker],
          (_, result) => {
            if (result.rows.length) id = Number(result.rows.item(0).id);
            else
              tx.executeSql(
                "INSERT INTO songs (title, content, band_id, youtube_music, youtobe_lesson, search_text_lower) VALUES (?, ?, ?, ?, ?, ?)",
                [title, marker, null, "", "", title.toLowerCase()],
                (_, created) => {
                  id = created.insertId;
                }
              );
          }
        );
      },
      reject,
      () =>
        Number.isSafeInteger(id) && id > 0
          ? resolve(id)
          : reject(new Error("RecordingError"))
    );
  });
  opening = operation;
  void operation
    .finally(() => {
      if (opening === operation) opening = undefined;
    })
    .catch(() => {});
  return operation;
}
