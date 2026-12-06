// OAuth 2.0 Authorization Code Flow with PKCE (bez client secret).
import { SCOPES, SS_KEYS, LS_KEYS, loadSettings, defaultRedirectUri, lsGet, lsSet } from './config.js';

const AUTH_URL = 'https://accounts.spotify.com/authorize';
const TOKEN_URL = 'https://accounts.spotify.com/api/token';

export class AuthError extends Error {
  constructor(message, code) { super(message); this.name = 'AuthError'; this.code = code; }
}

const listeners = new Set();
export function onAuthChange(fn) { listeners.add(fn); return () => listeners.delete(fn); }
function emit() { listeners.forEach((fn) => { try { fn(isLoggedIn()); } catch (e) { console.error(e); } }); }

function base64Url(bytes) {
  let bin = '';
  bytes.forEach((b) => { bin += String.fromCharCode(b); });
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function randomString(length) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~';
  const bytes = crypto.getRandomValues(new Uint8Array(length));
  return Array.from(bytes, (b) => alphabet[b % alphabet.length]).join('');
}
async function sha256(text) {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
}

let tokens = null; // { accessToken, refreshToken, expiresAt, scope }

function persist() {
  if (!tokens) {
    sessionStorage.removeItem(SS_KEYS.auth);
    localStorage.removeItem(LS_KEYS.rememberedAuth);
    return;
  }
  sessionStorage.setItem(SS_KEYS.auth, JSON.stringify(tokens));
  if (loadSettings().rememberLogin) lsSet(LS_KEYS.rememberedAuth, { refreshToken: tokens.refreshToken });
  else localStorage.removeItem(LS_KEYS.rememberedAuth);
}

/** Zavolá se po změně volby „Zůstat přihlášen“. */
export function syncRememberedLogin() { if (tokens) persist(); }

export function loadStoredTokens() {
  try {
    const raw = sessionStorage.getItem(SS_KEYS.auth);
    if (raw) { tokens = JSON.parse(raw); return; }
  } catch { /* poškozená data */ sessionStorage.removeItem(SS_KEYS.auth); }
  const remembered = lsGet(LS_KEYS.rememberedAuth, null);
  if (remembered && remembered.refreshToken && loadSettings().rememberLogin) {
    tokens = { accessToken: null, refreshToken: remembered.refreshToken, expiresAt: 0, scope: '' };
  }
}

export const isLoggedIn = () => Boolean(tokens && tokens.refreshToken);

export async function startLogin() {
  const { clientId } = loadSettings();
  if (!clientId) throw new AuthError('Chybí Spotify Client ID. Vyplň ho v Nastavení.', 'no_client_id');
  const verifier = randomString(96);
  const state = randomString(32);
  sessionStorage.setItem(SS_KEYS.pkce, JSON.stringify({ verifier, state, redirectUri: defaultRedirectUri() }));
  const challenge = base64Url(await sha256(verifier));
  const params = new URLSearchParams({
    response_type: 'code',
    client_id: clientId,
    scope: SCOPES.join(' '),
    redirect_uri: defaultRedirectUri(),
    state,
    code_challenge_method: 'S256',
    code_challenge: challenge,
  });
  location.assign(`${AUTH_URL}?${params}`);
}

/** Zpracuje návrat ze Spotify. Vrací { handled, error }. */
export async function handleCallback() {
  const params = new URLSearchParams(location.search);
  if (!params.has('code') && !params.has('error')) return { handled: false };
  const cleanUrl = location.origin + location.pathname + location.hash;
  const code = params.get('code');
  const error = params.get('error');
  const returnedState = params.get('state');
  history.replaceState(null, '', cleanUrl);

  let pkce = null;
  try { pkce = JSON.parse(sessionStorage.getItem(SS_KEYS.pkce)); } catch { pkce = null; }
  sessionStorage.removeItem(SS_KEYS.pkce);

  if (error) {
    const text = error === 'access_denied'
      ? 'Přístup ke Spotify byl odmítnut. Bez povolení rádio nemůže hrát.'
      : `Spotify vrátilo chybu přihlášení: ${error}`;
    return { handled: true, error: text };
  }
  if (!pkce || !returnedState || pkce.state !== returnedState) {
    return { handled: true, error: 'Přihlášení nelze ověřit (neshoduje se parametr state). Zkus to prosím znovu.' };
  }
  try {
    await requestToken({
      grant_type: 'authorization_code',
      code,
      redirect_uri: pkce.redirectUri,
      code_verifier: pkce.verifier,
    });
    return { handled: true };
  } catch (err) {
    return { handled: true, error: err.message };
  }
}

async function requestToken(body) {
  const { clientId } = loadSettings();
  let response;
  try {
    response = await fetch(TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: clientId, ...body }),
    });
  } catch {
    throw new AuthError('Nepodařilo se spojit se Spotify (zkontroluj připojení k internetu).', 'network');
  }
  let data = null;
  try { data = await response.json(); } catch { data = null; }
  if (!response.ok || !data || !data.access_token) {
    const reason = data && (data.error_description || data.error);
    if (data && data.error === 'invalid_grant') {
      throw new AuthError('Přihlášení vypršelo nebo bylo zrušeno. Přihlas se znovu.', 'invalid_grant');
    }
    throw new AuthError(`Získání tokenu selhalo${reason ? `: ${reason}` : ''}.`, 'token_failed');
  }
  tokens = {
    accessToken: data.access_token,
    refreshToken: data.refresh_token || (tokens && tokens.refreshToken) || null,
    expiresAt: Date.now() + (Number(data.expires_in) || 3600) * 1000,
    scope: data.scope || (tokens && tokens.scope) || '',
  };
  persist();
  emit();
}

let refreshing = null;
export function refreshAccessToken() {
  if (refreshing) return refreshing;
  if (!tokens || !tokens.refreshToken) return Promise.reject(new AuthError('Nejsi přihlášen.', 'not_logged_in'));
  refreshing = requestToken({ grant_type: 'refresh_token', refresh_token: tokens.refreshToken })
    .catch((err) => {
      if (err.code === 'invalid_grant') logout();
      throw err;
    })
    .finally(() => { refreshing = null; });
  return refreshing;
}

/** Vrátí platný access token (obnoví ho, pokud za <60 s vyprší). */
export async function getAccessToken() {
  if (!tokens) throw new AuthError('Nejsi přihlášen.', 'not_logged_in');
  if (!tokens.accessToken || Date.now() > tokens.expiresAt - 60000) await refreshAccessToken();
  return tokens.accessToken;
}

export function getGrantedScopes() { return tokens ? tokens.scope : ''; }

export function logout() {
  tokens = null;
  persist();
  emit();
}
