// Tenký klient Spotify Web API: obnova tokenu, 401/429/403, serializace příkazů.
import { getAccessToken, refreshAccessToken, AuthError } from './spotify-auth.js';

const API = 'https://api.spotify.com/v1';

export class ApiError extends Error {
  constructor(message, status, kind) { super(message); this.name = 'ApiError'; this.status = status; this.kind = kind; }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function api(path, { method = 'GET', query, body, retry401 = true, attempt = 0 } = {}) {
  const url = new URL(path.startsWith('http') ? path : API + path);
  if (query) Object.entries(query).forEach(([k, v]) => { if (v != null) url.searchParams.set(k, v); });
  const token = await getAccessToken();
  let response;
  try {
    response = await fetch(url, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new ApiError('Nelze se spojit se Spotify (offline?).', 0, 'network');
  }

  if (response.status === 401 && retry401) {
    await refreshAccessToken();
    return api(path, { method, query, body, retry401: false, attempt });
  }
  if (response.status === 429) {
    const wait = Math.min(30, Number(response.headers.get('Retry-After')) || 2);
    if (attempt >= 3) throw new ApiError('Spotify omezuje počet požadavků (429). Zkus to za chvíli.', 429, 'rate_limit');
    await sleep(wait * 1000 + 250);
    return api(path, { method, query, body, retry401, attempt: attempt + 1 });
  }
  if (response.status === 204) return null;

  let data = null;
  const text = await response.text();
  if (text) { try { data = JSON.parse(text); } catch { data = null; } }

  if (!response.ok) {
    const detail = data && data.error && (data.error.message || data.error);
    if (response.status === 401) throw new ApiError('Přihlášení ke Spotify vypršelo.', 401, 'auth');
    if (response.status === 403) throw new ApiError(`Spotify odmítlo přístup (403)${detail ? `: ${detail}` : ''}. Zkontroluj Premium, oprávnění a vlastnictví playlistu.`, 403, 'forbidden');
    if (response.status === 404) throw new ApiError(`Nenalezeno (404)${detail ? `: ${detail}` : ''}.`, 404, 'not_found');
    throw new ApiError(`Spotify API chyba ${response.status}${detail ? `: ${detail}` : ''}.`, response.status, 'http');
  }
  return data;
}

// ---------- Playlist ----------

export async function fetchPlaylistMeta(playlistId) {
  const data = await api(`/playlists/${encodeURIComponent(playlistId)}`, {
    query: { fields: 'id,name,description,owner(id,display_name),images,items(total),tracks(total)' },
  });
  const total = (data.items && data.items.total) ?? (data.tracks && data.tracks.total) ?? null;
  return {
    id: data.id,
    name: data.name,
    owner: data.owner ? (data.owner.display_name || data.owner.id) : '',
    total,
  };
}

function normalizeTrack(row) {
  // Od 2/2026 je položka v poli `item` (dříve `track`). Podporujeme obě.
  const t = row && (row.item || row.track);
  if (!t || t.type !== 'track' || !t.id) return null;
  const images = (t.album && t.album.images) || [];
  const medium = images.find((i) => i.width && i.width <= 320 && i.width >= 250) || images[1] || images[0];
  const small = images[images.length - 1] || images[0];
  return {
    id: t.id,
    uri: t.uri,
    name: t.name || '(bez názvu)',
    artists: (t.artists || []).map((a) => a.name).filter(Boolean),
    album: (t.album && t.album.name) || '',
    img: medium ? medium.url : '',
    thumb: small ? small.url : '',
    durationMs: Number(t.duration_ms) || 0,
    playable: !(t.is_local || t.is_playable === false) && Number(t.duration_ms) > 0,
  };
}

/** Načte všechny skladby playlistu se stránkováním; duplicitní ID sloučí. */
export async function fetchPlaylistTracks(playlistId, onProgress) {
  const seen = new Map();
  let url = `/playlists/${encodeURIComponent(playlistId)}/items`;
  let query = { limit: 50, market: 'from_token', additional_types: 'track' };
  let pages = 0;
  while (url && pages < 200) {
    const page = await api(url, { query });
    (page.items || []).forEach((row) => {
      const track = normalizeTrack(row);
      if (track && !seen.has(track.id)) seen.set(track.id, track);
    });
    pages += 1;
    if (onProgress) onProgress(seen.size, page.total);
    url = page.next || null;
    query = undefined; // `next` už obsahuje všechny parametry
  }
  return [...seen.values()];
}

// ---------- Přehrávání (Web API) ----------

export const transferPlayback = (deviceId, play = false) =>
  api('/me/player', { method: 'PUT', body: { device_ids: [deviceId], play } });

export const startPlayback = (deviceId, uris, positionMs = 0) =>
  api('/me/player/play', {
    method: 'PUT',
    query: { device_id: deviceId },
    body: { uris, position_ms: Math.max(0, Math.floor(positionMs)) },
  });

export { AuthError };
