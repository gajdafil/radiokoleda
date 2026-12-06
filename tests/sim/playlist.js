import { lsSet, LS_KEYS } from './config.js';
import { durations } from './player.js';
const mk = (id) => { const t = { id, uri: `spotify:track:${id}`, name: `Skladba ${id}`, artists: ['Sbor'], album: 'Koledy', img: '', thumb: '', durationMs: 1500 + (id.charCodeAt(0) % 3) * 500, playable: true }; durations.set(t.uri, t.durationMs); return t; };
export const TRACKS = ['a', 'b', 'c', 'd', 'e'].map(mk);
export async function load(id) { const pl = { meta: { id, name: 'Test', owner: 'x', total: 5 }, tracks: TRACKS, loadedAt: Date.now() }; lsSet(LS_KEYS.playlist, pl); return pl; }
export function getCached() { return null; }
export const playableTracks = (pl) => (pl ? pl.tracks.filter((t) => t.playable) : []);
export function markUnplayable(pl, id) { const t = pl.tracks.find((x) => x.id === id); if (t) t.playable = false; }
