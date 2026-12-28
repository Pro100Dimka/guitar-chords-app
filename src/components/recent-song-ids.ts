type Songs = Record<string, { opened: number }>;

// Keep only IDs, never the previous library or its scores. Defer moving a
// newly opened song until the list is visible again.
const orders = new WeakMap<Songs, { ids: number[]; promote?: number }>();

export function trackRecentEdit(previous: Songs, songs: Songs, id: number) {
  const order = orders.get(previous);
  if (!order) return;
  const opened = songs[id]?.opened ?? 0;
  if (opened === (previous[id]?.opened ?? 0)) {
    orders.set(songs, order);
  } else if (
    order.promote === undefined &&
    opened > (previous[order.ids[0]]?.opened ?? 0)
  ) {
    orders.set(
      songs,
      order.ids[0] === id ? order : { ids: order.ids, promote: id }
    );
  }
  // Ties, deletions, clock changes and multiple opens need the full sort.
}

export function recentSongIds(songs: Songs) {
  const cached = orders.get(songs);
  if (cached) {
    const { ids, promote } = cached;
    if (promote === undefined) return ids;
    const next = ids.slice();
    const index = next.indexOf(promote);
    if (index >= 0) next.splice(index, 1);
    next.unshift(promote);
    orders.set(songs, { ids: next });
    return next;
  }
  const entries: { id: number; opened: number }[] = [];
  let aliases = false;
  for (const key of Object.keys(songs)) {
    const opened = songs[key].opened;
    if (!(opened > 0)) continue;
    const id = Number(key);
    if (!Number.isSafeInteger(id) || id <= 0) continue;
    if (String(id) !== key) aliases = true;
    entries.push({ id, opened });
  }
  entries.sort((a, b) => b.opened - a.opened);
  const ids = entries.map((entry) => entry.id);
  if (aliases) return [...new Set(ids)];
  orders.set(songs, { ids });
  return ids;
}
