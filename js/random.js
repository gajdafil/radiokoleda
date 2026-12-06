// Vlastní náhodný výběr (rovnoměrný, bez modulo biasu). Nepoužívá shuffle Spotify.

export function randomInt(max) {
  if (!Number.isFinite(max) || max <= 1) return 0;
  const c = globalThis.crypto;
  if (!c || !c.getRandomValues) return Math.floor(Math.random() * max);
  const limit = Math.floor(0x100000000 / max) * max; // odmítací vzorkování
  const buf = new Uint32Array(1);
  let x;
  do { c.getRandomValues(buf); x = buf[0]; } while (x >= limit);
  return x % max;
}

/**
 * Vybere skladbu s rovnou pravděpodobností. Skladba `excludeTrackId` (předchozí)
 * se vynechá, pokud existuje alespoň jedna jiná. Skladby se mohou opakovat.
 */
export function pickRandomTrack(tracks, excludeTrackId = null) {
  if (!tracks || !tracks.length) return null;
  let pool = tracks;
  if (tracks.length > 1 && excludeTrackId) {
    const others = tracks.filter((t) => t.id !== excludeTrackId);
    if (others.length) pool = others;
  }
  return pool[randomInt(pool.length)];
}
