// Falešný Spotify přehrávač pro simulaci (reálný čas, krátké skladby).
let h = {}; let uris = []; let idx = 0; let pos = 0; let startedAt = 0; let timer = null; let paused = true;
export const plays = [];
export const enqueue = (t) => Promise.resolve().then(t);
let inited = false; export const isInitialized = () => inited;
export const getDeviceId = () => 'fake';
export async function init(handlers) { inited = true; h = handlers; setTimeout(() => h.onReady('fake'), 10); }
export const whenReady = () => Promise.resolve('fake');
export const activateElement = () => {};
export const setVolume = () => {};
export const disconnect = () => {};
export const reconnect = async () => true;
export const durations = new Map();
function emit() {
  const mk = (u) => ({ id: u.split(':')[2], uri: u, linked_from: null });
  h.onState({ paused, position: paused ? pos : Date.now() - startedAt, track_window: { current_track: mk(uris[idx]), previous_tracks: idx > 0 ? [mk(uris[idx - 1])] : [], next_tracks: [] } });
}
function schedule() {
  clearTimeout(timer);
  const left = durations.get(uris[idx]) - (Date.now() - startedAt);
  timer = setTimeout(() => {
    if (idx + 1 < uris.length) { idx += 1; startedAt = Date.now(); emit(); schedule(); }
    else { paused = true; pos = 0; emit(); }
  }, Math.max(0, left));
}
export async function play(list, position) {
  plays.push({ uris: list.slice(), position });
  uris = list.slice(); idx = 0; paused = false; startedAt = Date.now() - position;
  setTimeout(() => { if (globalThis.ALWAYS_FAIL) { h.onPlaybackError("Cannot load track"); return; } emit(); schedule(); }, 50);
}
export async function pause() { clearTimeout(timer); pos = Date.now() - startedAt; paused = true; emit(); }
export const failNext = () => { h.onPlaybackError('Cannot load track'); };
