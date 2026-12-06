// Statistiky se počítají výhradně z historie skutečně odehraných skladeb.
import { dayKey } from './history.js';

function topN(map, n) {
  return [...map.values()].sort((a, b) => b.count - a.count || a.label.localeCompare(b.label, 'cs')).slice(0, n);
}

export function compute(records, now) {
  const today = dayKey(now);
  const artists = new Map();
  const tracks = new Map();
  let todayCount = 0;
  let listenedMs = 0;
  records.forEach((r) => {
    if (dayKey(r.startedAt) === today) todayCount += 1;
    listenedMs += r.listenedMs || 0;
    if (r.endedAt == null && r.segStart != null) listenedMs += Math.max(0, now - r.segStart);
    (r.artists || []).forEach((a) => {
      const cur = artists.get(a) || { label: a, count: 0 };
      cur.count += 1; artists.set(a, cur);
    });
    const t = tracks.get(r.trackId) || { label: r.name, sub: (r.artists || []).join(', '), count: 0 };
    t.count += 1; tracks.set(r.trackId, t);
  });
  return { todayCount, total: records.length, listenedMs, topArtists: topN(artists, 8), topTracks: topN(tracks, 8) };
}
