import { ISong } from "../../@interfaces";
import { getAllItems } from "../../components/database/crud";
import { songSearchFilter } from "../../components/database/crud/query";

export function libraryQuery(
  search: string,
  after?: Pick<ISong, "title" | "id">
) {
  const filters: string[] = [];
  const parameters: (string | number)[] = [];
  if (search) {
    filters.push(songSearchFilter);
    parameters.push(search.toLowerCase());
  }
  if (after) {
    // Put the collation on the bound value so SQLite seeks the title index.
    filters.push("(s.title, s.id) > (? COLLATE NOCASE, ?)");
    parameters.push(after.title, after.id);
  }
  return {
    tableName: "songs s",
    joins: ["LEFT JOIN bands b ON s.band_id = b.id"],
    filters: filters.join(" AND "),
    parameters,
    fields: "s.title, b.name as band_name, s.id"
  };
}

export interface RecentSongsCursor {
  offset: number;
  buffered: ISong[];
}

const RECENT_BATCH = 100;
const MAX_SEARCH_BATCH = 4 * RECENT_BATCH;

// The preference store already orders recent IDs. Read a bounded slice using
// the primary key instead of evaluating a library-sized CASE for every row.
// Retain extra matches so later pages never scan the same IDs again.
export async function recentSongPage(
  ids: readonly number[],
  search: string,
  cursor: RecentSongsCursor,
  limit: number,
  current: () => boolean
) {
  let offset = cursor.offset;
  const songs = cursor.buffered.slice(0, limit);
  const buffered = cursor.buffered.slice(limit);
  const query = libraryQuery(search);
  let batchSize = RECENT_BATCH;
  while (songs.length < limit && offset < ids.length) {
    if (!current()) return null;
    const candidates = ids.slice(offset, offset + batchSize);
    const rows = await getAllItems<ISong>({
      ...query,
      ids: candidates
    });
    if (!current()) return null;
    offset += candidates.length;
    // Cut bridge round trips across gaps, keeping each read small enough
    // to check cancellation again before scanning the next group.
    if (!rows.length) {
      if (search) batchSize = Math.min(MAX_SEARCH_BATCH, batchSize * 2);
      continue;
    }
    batchSize = RECENT_BATCH;
    const found = new Map<number, ISong>();
    for (const row of rows) found.set(row.id, row);
    for (const id of candidates) {
      const song = found.get(id);
      if (song) (songs.length < limit ? songs : buffered).push(song);
    }
  }
  // Publish the cursor only with a complete page. A failed query can be
  // retried without dropping buffered rows or skipping partially read IDs.
  return { songs, cursor: { offset, buffered } };
}
