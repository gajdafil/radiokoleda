// Obal nad Spotify Web Playback SDK + serializovaná fronta příkazů.
import { getAccessToken } from './spotify-auth.js';
import { startPlayback, transferPlayback } from './spotify-api.js';
import { lsGet, LS_KEYS } from './config.js';

const SDK_URL = 'https://sdk.scdn.co/spotify-player.js';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let player = null;
let deviceId = null;
let transferred = false;
let handlers = {};
let readyResolvers = [];
let chain = Promise.resolve();
let sdkPromise = null;

/** Příkazy Spotify se provádějí striktně jeden po druhém (Spotify negarantuje pořadí). */
export function enqueue(task) {
  const run = chain.then(task, task);
  chain = run.catch(() => {});
  return run;
}

function loadSdk() {
  if (window.Spotify && window.Spotify.Player) return Promise.resolve();
  if (sdkPromise) return sdkPromise;
  sdkPromise = new Promise((resolve, reject) => {
    window.onSpotifyWebPlaybackSDKReady = () => resolve();
    const script = document.createElement('script');
    script.src = SDK_URL;
    script.async = true;
    script.onerror = () => { sdkPromise = null; reject(new Error('Nepodařilo se načíst Spotify Web Playback SDK (offline nebo blokováno).')); };
    document.head.appendChild(script);
  });
  return sdkPromise;
}

export const isInitialized = () => Boolean(player);
export const getDeviceId = () => deviceId;

export async function init(h) {
  handlers = h || {};
  if (player) return;
  await loadSdk();
  const savedVolume = Number(lsGet(LS_KEYS.volume, 0.7));
  player = new window.Spotify.Player({
    name: 'Rádio Koleda',
    getOAuthToken: (cb) => { getAccessToken().then(cb).catch(() => cb('')); },
    volume: Number.isFinite(savedVolume) ? Math.min(1, Math.max(0, savedVolume)) : 0.7,
  });
  player.addListener('ready', ({ device_id: id }) => {
    deviceId = id; transferred = false;
    readyResolvers.forEach((r) => r.resolve(id)); readyResolvers = [];
    if (handlers.onReady) handlers.onReady(id);
  });
  player.addListener('not_ready', () => { deviceId = null; if (handlers.onNotReady) handlers.onNotReady(); });
  player.addListener('player_state_changed', (state) => { if (handlers.onState) handlers.onState(state); });
  player.addListener('initialization_error', ({ message }) => handlers.onFatal && handlers.onFatal(`Prohlížeč nepodporuje přehrávač Spotify: ${message}`));
  player.addListener('authentication_error', ({ message }) => handlers.onAuthError && handlers.onAuthError(message));
  player.addListener('account_error', ({ message }) => handlers.onFatal && handlers.onFatal(`Účet Spotify nelze použít (je nutné Premium): ${message}`));
  player.addListener('playback_error', ({ message }) => handlers.onPlaybackError && handlers.onPlaybackError(message));
  player.addListener('autoplay_failed', () => handlers.onAutoplayFailed && handlers.onAutoplayFailed());
  const ok = await player.connect();
  if (!ok && handlers.onFatal) handlers.onFatal('Přehrávač Spotify se nepodařilo připojit.');
}

export function whenReady(timeoutMs = 15000) {
  if (deviceId) return Promise.resolve(deviceId);
  return new Promise((resolve, reject) => {
    const entry = { resolve };
    readyResolvers.push(entry);
    setTimeout(() => {
      readyResolvers = readyResolvers.filter((r) => r !== entry);
      reject(new Error('Přehrávač Spotify se nepřipojil. Obnov stránku; na iPhonu/iPadu Web Playback SDK nefunguje.'));
    }, timeoutMs);
  });
}

/** Musí se zavolat synchronně v obsluze kliknutí (omezení autoplay v prohlížeči). */
export function activateElement() {
  if (player && player.activateElement) { try { player.activateElement().catch(() => {}); } catch { /* ignorováno */ } }
}

export function play(uris, positionMs) {
  return enqueue(async () => {
    if (!deviceId) throw new Error('Přehrávač Spotify není připraven.');
    if (!transferred) {
      try { await transferPlayback(deviceId, false); } catch { /* zařízení se aktivuje i při přímém play */ }
      transferred = true;
      await sleep(350);
    }
    try {
      await startPlayback(deviceId, uris, positionMs);
    } catch (err) {
      if (err.status !== 404) throw err;
      await transferPlayback(deviceId, false);
      await sleep(700);
      await startPlayback(deviceId, uris, positionMs);
    }
  });
}

export const pause = () => enqueue(async () => { if (player) await player.pause(); });

export function setVolume(value) {
  const v = Math.min(1, Math.max(0, value));
  if (player) player.setVolume(v).catch(() => {});
  try { localStorage.setItem(LS_KEYS.volume, JSON.stringify(v)); } catch { /* ignorováno */ }
}

export function disconnect() {
  if (player) { try { player.disconnect(); } catch { /* ignorováno */ } }
  player = null; deviceId = null; transferred = false; sdkPromise = sdkPromise && window.Spotify ? sdkPromise : null;
}

export async function reconnect() {
  if (!player) return false;
  try { return await player.connect(); } catch { return false; }
}
