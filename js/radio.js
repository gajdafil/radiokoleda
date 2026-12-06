// Ovladač rádia: spojuje vysílací plán, Spotify přehrávač a historii.
// Pravda o programu je absolutní časová osa (program.js). Přehrávač se k ní vždy "naladí".
import { LIMITS, LS_KEYS, loadSettings, saveSettings, parsePlaylistId, lsGet, lsSet } from './config.js';
import * as Program from './program.js';
import * as History from './history.js';
import * as Player from './player.js';
import * as Playlist from './playlist.js';
import { isLoggedIn, logout as authLogout } from './spotify-auth.js';

class UserError extends Error {}

const S = {
  phase: 'idle',       // idle | connecting | listening | paused | error
  message: '',
  messageKind: 'info', // info | error | warn
  online: typeof navigator === 'undefined' ? true : navigator.onLine,
  playerReady: false,
  playlist: null,
  plan: null,
  confirmedId: null,   // položka, kterou Spotify skutečně hraje (potvrzeno stavem přehrávače)
  windowIds: [],       // ID položek odeslaných Spotify jako kontext
  expect: null,        // { entryId, position, until }
  pauseRequested: false,
  pauseSuspectAt: 0,
  wantListening: false,
  consecutiveErrors: 0,
  resyncTimes: [],
  resyncPending: false,
  lastErrorAt: 0,
  errorSeenFor: null,
  lastPlayerState: null,
  lastHeartbeat: 0,
  lastSaveAt: 0,
  dirty: false,
  lastWall: Date.now(),
  lastPerf: typeof performance === 'undefined' ? 0 : performance.now(),
  reconnectTries: 0,
};

const subs = new Set();
export const subscribe = (fn) => { subs.add(fn); return () => subs.delete(fn); };
const emit = () => subs.forEach((fn) => { try { fn(); } catch (e) { console.error(e); } });

function setStatus(message, kind = 'info') { S.message = message; S.messageKind = kind; emit(); }
const markDirty = () => { S.dirty = true; };
function persistPlan(force = false) {
  if (!S.plan || (!S.dirty && !force)) return;
  lsSet(LS_KEYS.plan, S.plan); S.dirty = false; S.lastSaveAt = Date.now();
}

let exclusiveChain = Promise.resolve();
function exclusive(task) {
  const run = exclusiveChain.then(task, task);
  exclusiveChain = run.catch(() => {});
  return run;
}

const playableTracks = () => Playlist.playableTracks(S.playlist);
const entryById = (id) => (S.plan ? S.plan.entries.find((e) => e.id === id) : null);

function describeError(err) {
  if (err instanceof UserError) return err.message;
  if (err && err.kind === 'network') return 'Není spojení se Spotify. Program běží dál; příjem se obnoví po připojení.';
  return (err && err.message) || 'Neznámá chyba.';
}

function handleError(err, { fatalPhase = true } = {}) {
  console.error(err);
  if (err && (err.kind === 'auth' || err.code === 'invalid_grant' || err.code === 'not_logged_in')) {
    stopLocalAudio('interrupted');
    S.phase = 'idle'; S.wantListening = false;
    authLogout();
    setStatus(`Přihlášení ke Spotify vypršelo nebo bylo odmítnuto${err && err.message ? ` (${err.message})` : ''}. Přihlas se prosím znovu.`, 'error');
    return;
  }
  if (err && err.kind === 'network') {
    if (S.phase === 'listening') { endConfirmed('interrupted'); S.phase = 'error'; }
    setStatus(describeError(err), 'warn');
    return;
  }
  if (fatalPhase) { if (S.phase !== 'paused') S.phase = S.wantListening ? 'error' : 'idle'; }
  setStatus(describeError(err), 'error');
}

// ---------- inicializace ----------

export function init() {
  History.recoverOpen(Date.now());
  const cached = Playlist.getCached();
  const settings = loadSettings();
  const wantedId = parsePlaylistId(settings.playlistInput);
  if (cached && (!wantedId || cached.meta.id === wantedId)) S.playlist = cached;
  const stored = Program.validatePlan(lsGet(LS_KEYS.plan, null));
  if (stored && stored.status === 'running' && S.playlist && stored.playlistId === S.playlist.meta.id) {
    S.plan = stored;
    Program.catchUp(S.plan, playableTracks(), Date.now());
    Program.ensureAhead(S.plan, playableTracks(), LIMITS.planAhead, Date.now());
    persistPlan(true);
  } else if (stored && stored.status === 'running') {
    S.plan = stored; // zobrazíme, ale bez playlistu ho nelze rozšiřovat
  }
  if (isLoggedIn()) startPlayerSdk().catch((e) => handleError(e, { fatalPhase: false }));
  window.addEventListener('online', () => {
    S.online = true;
    setStatus('Spojení obnoveno.', 'info');
    if (S.wantListening && S.phase !== 'paused') requestResync('online');
  });
  window.addEventListener('offline', () => { S.online = false; setStatus('Jsi offline. Vysílací hodiny běží dál, příjem se obnoví po připojení.', 'warn'); });
  window.addEventListener('pagehide', () => { if (S.confirmedId) History.heartbeat(S.confirmedId, Date.now()); persistPlan(true); });
  emit();
}

async function startPlayerSdk() {
  if (Player.isInitialized()) return;
  await Player.init({
    onReady: () => {
      S.playerReady = true; S.reconnectTries = 0;
      if (S.wantListening && S.phase === 'error') requestResync('device ready');
      emit();
    },
    onNotReady: onDeviceLost,
    onState: onPlayerState,
    onPlaybackError: onPlaybackError,
    onFatal: (msg) => { stopLocalAudio('interrupted'); S.phase = 'error'; S.wantListening = false; setStatus(msg, 'error'); },
    onAuthError: (msg) => {
      console.error('Chyba autentizace přehrávače:', msg);
      stopLocalAudio('interrupted');
      Player.disconnect();
      S.playerReady = false;
      S.phase = 'error';
      S.wantListening = false;
      setStatus(`Spotify odmítlo token přehrávače (${msg || 'bez popisu'}). Ověř, že účet má Premium, a v Nastavení Spotify odpoj a připoj znovu, ať se potvrdí všechna oprávnění.`, 'error');
    },
    onAutoplayFailed: () => { S.phase = 'paused'; setStatus('Prohlížeč zablokoval automatické přehrávání. Klikni na „Naladit“.', 'warn'); },
  });
}

// ---------- plán ----------

function preparePlan() {
  const tracks = playableTracks();
  if (!S.playlist) throw new UserError('Nejdřív načti playlist v Nastavení.');
  if (!tracks.length) throw new UserError('Playlist neobsahuje žádné přehratelné skladby.');
  const now = Date.now();
  if (!S.plan || S.plan.status !== 'running' || S.plan.playlistId !== S.playlist.meta.id) {
    S.plan = Program.createPlan(S.playlist.meta.id, tracks, now);
  } else {
    Program.reconcile(S.plan, tracks, now);
    Program.catchUp(S.plan, tracks, now, S.confirmedId);
  }
  Program.ensureAhead(S.plan, tracks, LIMITS.planAhead, now);
  markDirty(); persistPlan(true);
}

async function ensurePlaylist() {
  const id = parsePlaylistId(loadSettings().playlistInput);
  if (!id) throw new UserError('Nejdřív vlož URL nebo ID playlistu v Nastavení.');
  if (S.playlist && S.playlist.meta.id === id) return;
  try {
    S.playlist = await Playlist.load(id);
  } catch (err) {
    const cached = Playlist.getCached();
    if (cached && cached.meta.id === id) { S.playlist = cached; setStatus('Playlist se nepodařilo obnovit, používám uloženou kopii.', 'warn'); }
    else throw err;
  }
}

// ---------- synchronizace přehrávače s časovou osou ----------

function closeSegment(reason) {
  if (S.confirmedId) {
    const e = entryById(S.confirmedId);
    const now = Date.now();
    History.endSegment(S.confirmedId, now, reason);
    if (e) { e.actualEnd = now; if (e.state === 'live') e.state = reason === 'skipped' ? 'skipped' : 'played'; }
    S.confirmedId = null; markDirty();
  }
}
const endConfirmed = closeSegment;

function stopLocalAudio(reason) { closeSegment(reason); S.expect = null; }

async function issuePlay(index, positionMs) {
  const slice = S.plan.entries.slice(index, index + LIMITS.spotifyWindow);
  S.windowIds = slice.map((e) => e.id);
  S.expect = { entryId: slice[0].id, position: positionMs, until: Date.now() + 9000 };
  S.pauseRequested = false; S.pauseSuspectAt = 0;
  await Player.play(slice.map((e) => e.uri), positionMs);
}

/** Naladí přehrávač na aktuální pozici programu (podle hodin, ne podle toho, jak dlouho je stránka otevřená). */
async function syncToLive(reason, { keepSegment = false } = {}) {
  if (!S.plan) throw new UserError('Vysílací plán není k dispozici.');
  if (!keepSegment) closeSegment(reason === 'skip' ? 'skipped' : 'retuned');
  const tracks = playableTracks();
  const now = Date.now();
  Program.catchUp(S.plan, tracks, now, S.confirmedId);
  Program.ensureAhead(S.plan, tracks, LIMITS.planAhead, now);
  let index = Program.locate(S.plan, now);
  if (index === -1) throw new UserError('Nepodařilo se určit aktuální skladbu programu.');
  let position = now - S.plan.entries[index].start;
  if (S.plan.entries[index].end - now < 2500 && index + 1 < S.plan.entries.length) { // skladba právě končí
    index += 1; position = 0; Program.rebaseFrom(S.plan, index, now);
  }
  Program.settle(S.plan, now, S.plan.entries[index].id);
  markDirty(); persistPlan(true);
  const deviceId = await Player.whenReady();
  if (!deviceId) throw new UserError('Přehrávač Spotify není připraven.');
  S.phase = 'listening'; S.wantListening = true;
  setStatus(reason === 'tune-in' ? 'Ladím vysílání…' : 'Znovu se ladím na aktuální pozici programu…', 'info');
  await issuePlay(index, position);
}

function requestResync(reason) {
  const now = Date.now();
  S.resyncTimes = S.resyncTimes.filter((t) => now - t < 60000);
  if (S.resyncPending) return;
  if (S.resyncTimes.length >= 6) {
    stopLocalAudio('interrupted');
    S.phase = 'error'; S.wantListening = false;
    setStatus('Přehrávání se opakovaně nedaří obnovit. Zkontroluj Spotify a klikni na „Naladit“.', 'error');
    return;
  }
  S.resyncTimes.push(now);
  S.resyncPending = true;
  exclusive(async () => {
    try { await new Promise((r) => setTimeout(r, 400)); if (S.wantListening) await syncToLive(reason); }
    catch (err) { handleError(err); }
    finally { S.resyncPending = false; }
  });
}

// ---------- události přehrávače ----------

function trackIdsOf(state) {
  const cur = state.track_window && state.track_window.current_track;
  if (!cur) return [];
  return [cur.id, cur.linked_from && cur.linked_from.id].filter(Boolean);
}

function findWindowEntry(ids) {
  const confirmedPos = S.windowIds.indexOf(S.confirmedId);
  const order = [];
  for (let i = Math.max(confirmedPos, 0); i < S.windowIds.length; i += 1) order.push(S.windowIds[i]);
  for (let i = 0; i < Math.max(confirmedPos, 0); i += 1) order.push(S.windowIds[i]);
  for (const id of order) {
    const e = entryById(id);
    if (e && ids.includes(e.trackId)) return e;
  }
  return null;
}

function onPlayerState(state) {
  S.lastPlayerState = state;
  if (!state) return;
  if (!S.wantListening || S.phase === 'paused' && !S.expect) return;
  const now = Date.now();
  const entry = findWindowEntry(trackIdsOf(state));
  if (!entry) { // cizí skladba (např. ovládání ze Spotify aplikace nebo zbylá fronta)
    if (S.expect && now < S.expect.until && !S.confirmedId) return;
    if (S.phase === 'listening' && !S.resyncPending) requestResync('foreign track');
    return;
  }
  if (state.paused) {
    if (S.pauseRequested || (S.expect && now < S.expect.until)) return;
    if (!S.pauseSuspectAt) S.pauseSuspectAt = now; // vyhodnotí tick (přechody skladeb mohou krátce hlásit pauzu)
    return;
  }
  S.pauseSuspectAt = 0;
  if (entry.id !== S.confirmedId) onEntryStarted(entry, state.position);
}

function onEntryStarted(entry, positionMs) {
  const now = Date.now();
  const previous = S.confirmedId ? entryById(S.confirmedId) : null;
  if (previous) closeSegment('finished');
  const tuned = S.expect && S.expect.entryId === entry.id;
  const partial = Boolean(tuned && positionMs > 3000);
  const index = S.plan.entries.indexOf(entry);
  Program.rebaseFrom(S.plan, index, now - positionMs); // zakotvení na skutečně změřený čas
  entry.state = 'live';
  entry.actualStart = partial ? now : now - positionMs;
  S.confirmedId = entry.id;
  S.expect = null;
  S.consecutiveErrors = 0;
  History.beginSegment(entry, S.plan.sessionId, {
    startedAt: partial ? now : now - positionMs, offsetMs: partial ? positionMs : 0, partial,
  }, now);
  History.heartbeat(entry.id, now);
  Program.settle(S.plan, now, entry.id);
  Program.ensureAhead(S.plan, playableTracks(), LIMITS.planAhead, now);
  markDirty(); persistPlan(true);
  S.phase = 'listening';
  setStatus('', 'info');
  const remaining = S.windowIds.length - 1 - S.windowIds.indexOf(entry.id);
  if (remaining < LIMITS.spotifyRefillBelow && !S.resyncPending) refillWindow();
}

function refillWindow() {
  S.resyncPending = true;
  exclusive(async () => {
    try {
      const entry = entryById(S.confirmedId);
      if (!entry || !S.wantListening) return;
      const index = S.plan.entries.indexOf(entry);
      await issuePlay(index, Math.max(0, Date.now() - entry.start));
    } catch (err) { handleError(err); } finally { S.resyncPending = false; }
  });
}

function onPlaybackError(message) {
  const now = Date.now();
  if (!S.wantListening) return;
  const attempt = S.expect || null; // jeden pokus o přehrání se počítá nejvýše jednou
  if (attempt) { if (S.errorSeenFor === attempt) return; S.errorSeenFor = attempt; }
  else if (now - S.lastErrorAt < 1500) return;
  S.lastErrorAt = now;
  S.consecutiveErrors += 1;
  if (S.consecutiveErrors >= LIMITS.maxConsecutiveErrors) {
    stopLocalAudio('interrupted'); S.phase = 'error'; S.wantListening = false;
    setStatus(`Přehrávání selhalo ${S.consecutiveErrors}× po sobě (${message}). Rádio se zastavilo, aby se nezacyklilo.`, 'error');
    return;
  }
  const id = (S.expect && S.expect.entryId) || S.confirmedId;
  const entry = entryById(id);
  if (!entry) { requestResync('playback error'); return; }
  exclusive(async () => {
    try {
      const index = S.plan.entries.indexOf(entry);
      Playlist.markUnplayable(S.playlist, entry.trackId);
      closeSegment('failed');
      entry.state = 'failed';
      const ok = Program.replaceEntry(S.plan, index, playableTracks(), 'nepodařilo se přehrát');
      if (!ok) throw new UserError('Žádná jiná přehratelná skladba není k dispozici.');
      markDirty();
      setStatus(`Skladba „${entry.name}“ se nepřehrála, vybírám jinou.`, 'warn');
      await syncToLive('playback error', { keepSegment: true });
    } catch (err) { handleError(err); }
  });
}

function onDeviceLost() {
  S.playerReady = false;
  if (!S.wantListening) { emit(); return; }
  closeSegment('interrupted');
  S.phase = 'error';
  setStatus('Přehrávač Spotify se odpojil. Zkouším ho připojit znovu…', 'warn');
  const retry = async () => {
    if (S.playerReady || S.reconnectTries >= 4) {
      if (!S.playerReady) setStatus('Přehrávač se nepodařilo znovu připojit. Obnov stránku a klikni na „Naladit“.', 'error');
      return;
    }
    S.reconnectTries += 1;
    await Player.reconnect();
    setTimeout(retry, 3000);
  };
  setTimeout(retry, 2500);
}

// ---------- ovládání ----------

export function tuneIn() {
  Player.activateElement(); // synchronně v kliknutí
  S.wantListening = true;
  return exclusive(async () => {
    try {
      S.phase = 'connecting'; setStatus('Připojuji rádio…', 'info');
      await startPlayerSdk();
      await ensurePlaylist();
      preparePlan();
      S.resyncTimes = []; S.consecutiveErrors = 0;
      await syncToLive('tune-in');
    } catch (err) { S.wantListening = false; handleError(err); }
  });
}

export function pauseListening() {
  S.pauseRequested = true; S.wantListening = false;
  return exclusive(async () => {
    try { await Player.pause(); } catch (err) { console.warn(err); }
    closeSegment('paused');
    S.phase = 'paused';
    setStatus('Příjem je pozastaven. Vysílání běží dál – po „Naladit“ se vrátíš na aktuální pozici programu.', 'info');
  });
}

export function skip() {
  if (S.phase !== 'listening' || !S.plan) return Promise.resolve();
  return exclusive(async () => {
    try {
      const now = Date.now();
      const index = Program.locate(S.plan, now);
      if (index === -1) return;
      closeSegment('skipped');
      Program.skipCurrent(S.plan, index, now);
      Program.ensureAhead(S.plan, playableTracks(), LIMITS.planAhead, now); // nová náhodná budoucnost
      markDirty();
      await syncToLive('skip', { keepSegment: true });
    } catch (err) { handleError(err); }
  });
}

/** Skutečné zastavení vysílacího plánu (jediná cesta, jak hodiny zastavit). */
export function stopBroadcast() {
  S.wantListening = false; S.pauseRequested = true;
  return exclusive(async () => {
    try { await Player.pause(); } catch { /* ignorováno */ }
    closeSegment('stopped');
    if (S.plan) { S.plan.status = 'stopped'; markDirty(); persistPlan(true); }
    S.phase = 'idle';
    setStatus('Vysílání bylo zastaveno. Další „Naladit“ zahájí nové vysílání.', 'info');
  });
}

export function setVolume(value) { Player.setVolume(value); }

export function logout() {
  S.wantListening = false;
  stopLocalAudio('interrupted');
  Player.pause().catch(() => {});
  Player.disconnect();
  S.playerReady = false; S.phase = 'idle';
  authLogout();
  setStatus('Odhlášeno ze Spotify. Historie i vysílací plán zůstaly zachovány.', 'info');
}

export async function applyPlaylist(input) {
  const id = parsePlaylistId(input);
  if (!id) throw new UserError('Neplatná URL ani ID playlistu.');
  saveSettings({ playlistInput: input });
  setStatus('Načítám playlist…', 'info');
  const playlist = await Playlist.load(id, (n) => setStatus(`Načítám playlist… (${n} skladeb)`, 'info'));
  S.playlist = playlist;
  const tracks = Playlist.playableTracks(playlist);
  const changed = S.plan && S.plan.playlistId !== id;
  if (changed) {
    const resume = S.wantListening && S.phase === 'listening';
    closeSegment('playlist changed');
    S.plan = null; S.windowIds = []; markDirty();
    lsSet(LS_KEYS.plan, null);
    if (resume && tracks.length) {
      await exclusive(async () => { try { preparePlan(); await syncToLive('playlist', { keepSegment: true }); } catch (e) { handleError(e); } });
    }
  } else if (S.plan && tracks.length) {
    Program.reconcile(S.plan, tracks, Date.now());
    Program.ensureAhead(S.plan, tracks, LIMITS.planAhead, Date.now());
    markDirty(); persistPlan(true);
  }
  if (!tracks.length) setStatus('Playlist je prázdný nebo neobsahuje přehratelné skladby.', 'error');
  else setStatus(`Playlist „${playlist.meta.name}“ načten (${tracks.length} přehratelných skladeb).`, 'info');
  emit();
}

export function clearHistory() { History.clear(); emit(); }

// ---------- hodiny ----------

export function tick() {
  const now = Date.now();
  const perf = performance.now();
  const jump = Math.abs((now - S.lastWall) - (perf - S.lastPerf));
  S.lastWall = now; S.lastPerf = perf;
  if (jump > 5000 && S.plan) { // změna systémového času nebo uspání zařízení
    if (S.wantListening && S.phase === 'listening') { setStatus('Zjištěna změna času – ladím se znovu podle programu.', 'warn'); requestResync('clock change'); }
  }
  if (S.plan && S.plan.status === 'running' && S.playlist) {
    const tracks = playableTracks();
    if (tracks.length) {
      const last = S.plan.entries[S.plan.entries.length - 1];
      if (!last || last.end <= now + 60000 || S.plan.entries.length - 1 - Math.max(Program.locate(S.plan, now), 0) < LIMITS.planAhead / 2) {
        Program.catchUp(S.plan, tracks, now, S.confirmedId);
        Program.ensureAhead(S.plan, tracks, LIMITS.planAhead, now);
        markDirty();
      }
    }
  }
  if (S.phase === 'listening' && S.wantListening) {
    const ce = S.confirmedId ? entryById(S.confirmedId) : null;
    if (ce && now - S.lastHeartbeat > 5000) { History.heartbeat(ce.id, now); S.lastHeartbeat = now; }
    if (ce && now > ce.end + 5000 && !S.resyncPending) requestResync('program overrun');
    if (!ce && S.expect && now > S.expect.until && !S.resyncPending) {
      S.expect = null; onPlaybackError('Spotify nezahájilo přehrávání včas');
    }
    if (S.pauseSuspectAt && now - S.pauseSuspectAt > 2500 && S.lastPlayerState && S.lastPlayerState.paused && !S.pauseRequested) {
      S.pauseSuspectAt = 0;
      const st = S.lastPlayerState;
      const endedPattern = st.position === 0 && st.track_window.previous_tracks && st.track_window.previous_tracks.length > 0;
      if (endedPattern) requestResync('window end');
      else { // přehrávání pozastaveno mimo aplikaci
        S.wantListening = false; closeSegment('paused'); S.phase = 'paused';
        setStatus('Přehrávání bylo pozastaveno mimo rádio. Klikni na „Naladit“ pro návrat do živého vysílání.', 'warn');
      }
    }
  }
  if (S.dirty && now - S.lastSaveAt > 2000) persistPlan();
  emit();
}

// ---------- pohled pro UI ----------

export function getView(now = Date.now()) {
  const settings = loadSettings();
  const plan = S.plan;
  const running = Boolean(plan && plan.status === 'running');
  const index = running ? Program.locate(plan, now) : -1;
  const live = index >= 0 ? plan.entries[index] : null;
  const record = live ? History.getAll().find((r) => r.id === live.id) || null : null;
  return {
    phase: S.phase, message: S.message, messageKind: S.messageKind, online: S.online, playerReady: S.playerReady,
    loggedIn: isLoggedIn(),
    playlist: S.playlist ? { ...S.playlist.meta, playable: Playlist.playableTracks(S.playlist).length, tracks: S.playlist.tracks, loadedAt: S.playlist.loadedAt } : null,
    broadcast: !running ? 'off' : (S.phase === 'listening' && S.confirmedId ? 'live' : 'standby'),
    plan, live, liveIndex: index, positionMs: live ? Math.min(live.durationMs, Math.max(0, now - live.start)) : 0,
    record,
    next: running ? Program.upcoming(plan, now, Math.max(10, settings.upcomingCount)) : [],
    sessionCount: running ? History.countSession(plan.sessionId) : 0,
    now,
  };
}

export { UserError };
```[cite: 9]
