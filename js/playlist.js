// Načítání a cache playlistu. Seznam je jen ke čtení – uživatel ho v aplikaci neupravuje.
import { LS_KEYS, lsGet, lsSet } from './config.js';
import { fetchPlaylistMeta, fetchPlaylistTracks } from './spotify-api.js';

export async function load(playlistId, onProgress) {
  const meta = await fetchPlaylistMeta(playlistId);
  const tracks = await fetchPlaylistTracks(playlistId, onProgress);
  const playlist = {
    meta: { id: meta.id || playlistId, name: meta.name || 'Playlist', owner: meta.owner || '', total: meta.total ?? tracks.length },
    tracks,
    loadedAt: Date.now(),
  };
  lsSet(LS_KEYS.playlist, playlist);
  return playlist;
}

export function getCached() {
  const pl = lsGet(LS_KEYS.playlist, null);
  if (!pl || !pl.meta || !pl.meta.id || !Array.isArray(pl.tracks)) return null;
  pl.tracks = pl.tracks.filter((t) => t && t.id && t.uri && Number(t.durationMs) > 0);
  return pl;
}

export const playableTracks = (playlist) => (playlist ? playlist.tracks.filter((t) => t.playable) : []);

export function markUnplayable(playlist, trackId) {
  if (!playlist) return;
  const track = playlist.tracks.find((t) => t.id === trackId);
  if (track && track.playable) { track.playable = false; lsSet(LS_KEYS.playlist, playlist); }
}
