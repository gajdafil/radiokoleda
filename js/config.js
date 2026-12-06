// Rádio Koleda – konfigurace a práce s uloženými nastaveními.
// Client ID NENÍ tajný (PKCE), client secret se do frontendu nikdy nevkládá.

export const DEFAULTS = {
  clientId: '',                 // vyplň zde, nebo v Nastavení aplikace
  playlistInput: '',            // URL nebo ID playlistu
  upcomingCount: 10,            // počet zobrazených budoucích skladeb
  rememberLogin: false,         // uložit refresh token do localStorage
};

export const SCOPES = [
  'streaming',
  'user-read-email',
  'user-read-private',
  'user-read-playback-state',
  'user-modify-playback-state',
  'playlist-read-private',
  'playlist-read-collaborative',
];

export const LS_KEYS = {
  settings: 'koleda.settings.v1',
  playlist: 'koleda.playlist.v1',
  plan: 'koleda.plan.v1',
  history: 'koleda.history.v1',
  openPlay: 'koleda.openPlay.v1',
  volume: 'koleda.volume.v1',
  rememberedAuth: 'koleda.auth.v1',
};

export const SS_KEYS = {
  auth: 'koleda.auth',
  pkce: 'koleda.pkce',
};

export const LIMITS = {
  historyMax: 2000,        // minimum ze zadání je 500
  planAhead: 40,           // kolik skladeb dopředu držíme v plánu
  planBehind: 30,          // kolik minulých položek plánu držíme
  spotifyWindow: 30,       // kolik URI posíláme Spotify najednou
  spotifyRefillBelow: 8,   // když ve Spotify zbývá méně, přestavíme okno
  maxConsecutiveErrors: 5, // ochrana proti smyčce chyb
  maxGapEntries: 20000,    // strop při dopočítávání dlouhé nepřítomnosti
};

function safeParse(text, fallback) {
  try { return text ? JSON.parse(text) : fallback; } catch { return fallback; }
}

export function loadSettings() {
  const stored = safeParse(localStorage.getItem(LS_KEYS.settings), {});
  const merged = { ...DEFAULTS, ...(stored && typeof stored === 'object' ? stored : {}) };
  merged.upcomingCount = Math.min(30, Math.max(10, Number(merged.upcomingCount) || 10));
  return merged;
}

export function saveSettings(patch) {
  const next = { ...loadSettings(), ...patch };
  localStorage.setItem(LS_KEYS.settings, JSON.stringify(next));
  return next;
}

/** Redirect URI = adresa této stránky bez query/hash (musí přesně odpovídat Dashboardu). */
export function defaultRedirectUri() {
  return location.origin + location.pathname;
}

export function parsePlaylistId(input) {
  if (!input) return null;
  const text = String(input).trim();
  const uri = text.match(/^spotify:playlist:([A-Za-z0-9]{10,40})$/);
  if (uri) return uri[1];
  const url = text.match(/open\.spotify\.com\/(?:[a-z-]+\/)?playlist\/([A-Za-z0-9]{10,40})/);
  if (url) return url[1];
  if (/^[A-Za-z0-9]{10,40}$/.test(text)) return text;
  return null;
}

export const lsGet = (key, fallback) => safeParse(localStorage.getItem(key), fallback);
export function lsSet(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); return true; }
  catch (err) { console.warn('LocalStorage zápis selhal', key, err); return false; }
}
