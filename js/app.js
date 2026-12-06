// Uživatelské rozhraní Rádia Koleda: vykreslování, navigace, nastavení.
import { loadSettings, saveSettings, defaultRedirectUri, parsePlaylistId } from './config.js';
import { loadStoredTokens, handleCallback, startLogin, isLoggedIn, syncRememberedLogin } from './spotify-auth.js';
import * as Radio from './radio.js';
import * as History from './history.js';
import { compute } from './statistics.js';
import { lsGet, LS_KEYS } from './config.js';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pad = (n) => String(n).padStart(2, '0');
const fmtHM = (ts) => { const d = new Date(ts); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };
const fmtHMS = (ts) => { const d = new Date(ts); return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`; };
const fmtMS = (ms) => { const s = Math.max(0, Math.round(ms / 1000)); return `${Math.floor(s / 60)}:${pad(s % 60)}`; };
const fmtTotal = (ms) => { const m = Math.round(ms / 60000); return m >= 60 ? `${Math.floor(m / 60)} h ${pad(m % 60)} min` : `${m} min`; };
const fmtDay = (key) => { const [y, m, d] = key.split('-').map(Number); return new Date(y, m - 1, d).toLocaleDateString('cs-CZ', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }); };

const spotifyTrackUrl = (id) => `https://open.spotify.com/track/${encodeURIComponent(id)}`;
const titleLink = (id, name) => `<a class="row-link" href="${spotifyTrackUrl(id)}" target="_blank" rel="noopener noreferrer" title="Otevřít ve Spotify">${esc(name)}</a>`;

const cache = new WeakMap();
function setHtml(el, html) { if (cache.get(el) !== html) { el.innerHTML = html; cache.set(el, html); } }
function setText(el, text) { if (el.textContent !== text) el.textContent = text; }

let currentView = 'vysilani';
let archiveLimit = 150;
let lastStatsAt = 0;
const localError = { text: '', at: 0 };

// ---------- vykreslení ----------

function artist(entry) { return (entry.artists || []).join(', '); }
const thumb = (e) => (e.thumb || e.img ? `<img class="row-art" src="${esc(e.thumb || e.img)}" alt="" loading="lazy">` : '<span class="row-art"></span>');

function render() {
  const v = Radio.getView();
  renderHeader(v);
  renderPlayer(v);
  renderProgram(v);
  if (currentView === 'archiv') renderArchive();
  if (currentView === 'statistiky' && Date.now() - lastStatsAt > 3000) renderStats();
  if (currentView === 'nastaveni') renderSettingsState(v);
}

function renderHeader(v) {
  const onair = $('onair');
  onair.dataset.state = v.broadcast;
  setText($('onairNote'), v.broadcast === 'live' ? 'naladěno' : v.broadcast === 'standby' ? 'program běží, nejsi naladěn' : 'vysílání je vypnuto');
  const banner = $('banner');
  const local = Date.now() - localError.at < 20000 ? localError.text : '';
  const text = v.message || local || (!v.online ? 'Jsi offline.' : '');
  banner.hidden = !text;
  if (text) { setText(banner, text); banner.dataset.kind = v.message ? v.messageKind : (local ? 'error' : 'warn'); }
}

function renderPlayer(v) {
  const settings = loadSettings();
  $('loginCard').hidden = v.loggedIn;
  $('playerBody').hidden = !v.loggedIn;
  if (!v.loggedIn) {
    setText($('loginHint'), settings.clientId ? '' : 'Nejdřív v Nastavení zadej Spotify Client ID (návod je v README).');
    $('btnLogin').disabled = !settings.clientId;
    document.title = 'Rádio Koleda';
    return;
  }
  const live = v.live;
  const listening = v.phase === 'listening';
  if (live) {
    setText($('trackTitle'), live.name);
    setText($('trackArtist'), artist(live));
    setText($('trackAlbum'), live.album);
    $('trackLink').href = spotifyTrackUrl(live.trackId); $('trackLink').hidden = false;
    const cover = $('cover');
    if (live.img) { if (cover.getAttribute('src') !== live.img) cover.src = live.img; cover.alt = `Obal alba ${live.album}`; cover.hidden = false; $('coverEmpty').hidden = true; }
    else { cover.hidden = true; $('coverEmpty').hidden = false; }
    const pct = Math.min(100, (v.positionMs / live.durationMs) * 100);
    $('dialFill').style.width = `${pct}%`;
    $('dialNeedle').style.left = `${pct}%`;
    $('dialScale').setAttribute('aria-valuenow', String(Math.round(pct)));
    setText($('posTime'), fmtMS(v.positionMs));
    setText($('durTime'), fmtMS(live.durationMs));
    document.title = `${listening ? '● ' : ''}${live.name} – Rádio Koleda`;
  } else {
    setText($('trackTitle'), v.broadcast === 'off' ? 'Rádio je vypnuté' : '—');
    setText($('trackArtist'), ''); setText($('trackAlbum'), ''); $('trackLink').hidden = true;
    $('cover').hidden = true; $('coverEmpty').hidden = false;
    $('dialFill').style.width = '0%'; $('dialNeedle').style.left = '0%';
    setText($('posTime'), '0:00'); setText($('durTime'), '0:00');
    document.title = 'Rádio Koleda';
  }
  let status;
  if (v.phase === 'connecting') status = 'Připojuji rádio…';
  else if (v.broadcast === 'live') status = 'Hraje živé vysílání';
  else if (v.phase === 'paused') status = 'Příjem pozastaven – program běží dál';
  else if (v.broadcast === 'standby') status = 'Program běží, ale nejsi naladěn';
  else if (v.phase === 'error') status = 'Příjem se nezdařil';
  else status = 'Rádio čeká na naladění';
  setText($('statusLine'), status);

  const btn = $('btnPlay');
  if (listening || v.phase === 'connecting') {
    $('btnPlayIcon').setAttribute('href', '#i-pause');
    setText($('btnPlayLabel'), v.phase === 'connecting' ? 'Připojuji…' : 'Pozastavit příjem');
  } else {
    $('btnPlayIcon').setAttribute('href', '#i-play');
    setText($('btnPlayLabel'), v.broadcast === 'off' ? 'Zapnout rádio' : 'Naladit živé vysílání');
  }
  btn.disabled = v.phase === 'connecting' || !v.playlist && !parsePlaylistId(settings.playlistInput);
  $('btnSkip').disabled = !(listening && v.broadcast === 'live');

  const nxt = v.next[0];
  setText($('nextUp'), nxt ? `${nxt.name} – ${artist(nxt)}` : '—');
  setText($('sessionCount'), String(v.sessionCount));
  let conn = 'nepřipojeno';
  if (!v.online) conn = 'offline';
  else if (v.phase === 'connecting') conn = 'připojuji';
  else if (v.playerReady) conn = v.phase === 'listening' ? 'naladěno' : 'přehrávač připraven';
  setText($('conn'), `Spotify: ${conn}`);
}

function renderProgram(v) {
  // A. CO SE VYSÍLALO (jen skutečně odehrané záznamy z historie)
  const recs = History.getAll().filter((r) => r.endedAt != null).slice(-10);
  let past = '';
  recs.forEach((r, i) => {
    const prev = recs[i - 1];
    if (prev && r.startedAt - prev.endedAt > 90000) past += `<li class="row-gap">Mimo příjem ${fmtHM(prev.endedAt)}–${fmtHM(r.startedAt)}</li>`;
    past += `<li class="row"><span class="row-time">${fmtHM(r.startedAt)}<small>– ${fmtHM(r.endedAt)}</small></span>${thumb(r)}
      <span><div class="row-title">${titleLink(r.trackId, r.name)}${r.partial ? `<span class="tag">od ${fmtMS(r.offsetMs)}</span>` : ''}${r.reason === 'skipped' ? '<span class="tag">přeskočeno</span>' : ''}</div><div class="row-sub">${esc(artist(r))}</div></span></li>`;
  });
  setHtml($('listPast'), past || '<li class="now-empty">Zatím nebylo nic odvysíláno.</li>');

  // B. PRÁVĚ HRAJE
  const live = v.live;
  let now = '<div class="now-empty">Právě nic nehraje. Zapni rádio tlačítkem „Naladit“.</div>';
  if (live) {
    const heard = v.record && v.broadcast === 'live';
    const pct = Math.min(100, (v.positionMs / live.durationMs) * 100);
    const startLine = heard
      ? `Začátek: ${fmtHMS(v.record.startedAt)}${v.record.partial ? ` (naladěno od ${fmtMS(v.record.offsetMs)})` : ''}`
      : `Ve vysílání od ${fmtHMS(live.start)} (podle plánu, nejsi naladěn)`;
    now = `<div class="now-box">${live.img ? `<img src="${esc(live.img)}" alt="">` : '<span class="ph"></span>'}
      <div><h4>${titleLink(live.trackId, live.name)}</h4><p>${esc(artist(live))}</p><p>${startLine}</p><p>${fmtMS(v.positionMs)} / ${fmtMS(live.durationMs)}</p>
      ${live.note ? `<p><span class="tag">${esc(live.note)}</span></p>` : ''}<div class="bar"><i style="width:${pct.toFixed(1)}%"></i></div></div></div>`;
  }
  setHtml($('boxNow'), now);

  // C. NÁSLEDUJE
  setText($('nextNote'), v.broadcast === 'off' ? 'Vysílací plán zatím neexistuje.' : 'Časy jsou orientační – skutečný začátek se zaznamená až při přehrání.');
  const list = v.next.map((e, i) => `<li class="row"><span class="row-time">~${fmtHM(e.start)}</span>${thumb(e)}
    <span><div class="row-title"><span class="row-order">${i + 1}.</span>${titleLink(e.trackId, e.name)}</div><div class="row-sub">${esc(artist(e))}</div></span></li>`).join('');
  setHtml($('listNext'), list || '<li class="now-empty">Program se doplní po načtení playlistu a naladění.</li>');
}

function renderArchive() {
  const daySel = $('archiveDay');
  const days = History.listDays();
  const wanted = daySel.value;
  const optHtml = `<option value="">Všechny dny</option>${days.map(([k, n]) => `<option value="${k}">${esc(fmtDay(k))} (${n})</option>`).join('')}`;
  if (cache.get(daySel) !== optHtml) { daySel.innerHTML = optHtml; cache.set(daySel, optHtml); daySel.value = days.some(([k]) => k === wanted) ? wanted : ''; }
  const rows = History.query({ day: daySel.value, text: $('archiveSearch').value });
  const shown = rows.slice(0, archiveLimit);
  setText($('archiveSummary'), rows.length ? `Nalezeno ${rows.length} odehraných skladeb.` : 'Žádné odehrané skladby neodpovídají filtru.');
  let html = ''; let lastDay = '';
  shown.forEach((r) => {
    const key = History.dayKey(r.startedAt);
    if (key !== lastDay) { html += `<h3>${esc(fmtDay(key))}</h3>`; lastDay = key; }
    const end = r.endedAt != null ? fmtHM(r.endedAt) : 'právě hraje';
    html += `<div class="arow"><span class="row-time">${fmtHM(r.startedAt)} – ${end}</span>${thumb(r)}
      <span><div class="row-title">${titleLink(r.trackId, r.name)}${r.partial ? `<span class="tag">naladěno od ${fmtMS(r.offsetMs)}</span>` : ''}${r.reason === 'interrupted' ? '<span class="tag">příjem přerušen</span>' : ''}${r.reason === 'skipped' ? '<span class="tag">přeskočeno</span>' : ''}</div>
      <div class="row-sub">${esc(artist(r))}${r.album ? ` · ${esc(r.album)}` : ''}</div></span></div>`;
  });
  setHtml($('archiveList'), html);
  $('archiveMore').hidden = rows.length <= archiveLimit;
}

function renderStats() {
  lastStatsAt = Date.now();
  const s = compute(History.getAll(), Date.now());
  setHtml($('statCards'), `
    <div class="stat"><b>${s.todayCount}</b><span>skladeb dnes</span></div>
    <div class="stat"><b>${s.total}</b><span>skladeb celkem</span></div>
    <div class="stat"><b>${fmtTotal(s.listenedMs)}</b><span>celková doba poslechu</span></div>`);
  const rank = (items, sub) => items.length
    ? items.map((i) => `<li><b>${i.count}×</b>${esc(i.label)}${sub && i.sub ? `<br><span>${esc(i.sub)}</span>` : ''}</li>`).join('')
    : '<li>Zatím žádná data.</li>';
  setHtml($('topArtists'), rank(s.topArtists, false));
  setHtml($('topTracks'), rank(s.topTracks, true));
}

function renderSettingsState(v) {
  setText($('authState'), v.loggedIn ? 'Spotify je připojeno.' : 'Spotify není připojeno.');
  $('btnDisconnect').disabled = !v.loggedIn;
  $('btnConnect').disabled = v.loggedIn;
  $('btnRefreshPlaylist').disabled = !v.loggedIn || !parsePlaylistId($('setPlaylist').value);
  $('btnLoadPlaylist').disabled = !v.loggedIn;
  if (v.playlist) {
    const when = v.playlist.loadedAt ? new Date(v.playlist.loadedAt).toLocaleString('cs-CZ') : '';
    setText($('playlistState'), `„${v.playlist.name}“ – ${v.playlist.tracks.length} skladeb, z toho ${v.playlist.playable} přehratelných. Načteno ${when}.`);
    $('playlistLink').href = `https://open.spotify.com/playlist/${encodeURIComponent(v.playlist.id)}`; $('playlistLink').hidden = false;
    setHtml($('playlistTracks'), v.playlist.tracks.map((t) => `<li class="${t.playable ? '' : 'off'}">${esc(t.name)} – ${esc((t.artists || []).join(', '))}${t.playable ? '' : ' (nedostupná)'}</li>`).join(''));
  } else { setText($('playlistState'), 'Žádný playlist není načten.'); $('playlistLink').hidden = true; }
  const n = History.getAll().length;
  setText($('historyState'), `V historii je ${n} odehraných skladeb.`);
  $('btnStopBroadcast').disabled = v.broadcast === 'off';
}

// ---------- navigace ----------

function showView(name) {
  const views = ['vysilani', 'archiv', 'statistiky', 'nastaveni'];
  currentView = views.includes(name) ? name : 'vysilani';
  views.forEach((n) => { $(`view-${n}`).hidden = n !== currentView; });
  document.querySelectorAll('#nav a').forEach((a) => {
    if (a.dataset.view === currentView) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  });
  if (currentView === 'statistiky') lastStatsAt = 0;
  window.scrollTo({ top: 0 });
  render();
}
const routeFromHash = () => showView((location.hash.match(/^#\/([a-z]+)/) || [])[1]);

// ---------- události ----------

function fail(message) { localError.text = message; localError.at = Date.now(); render(); }

function bindEvents() {
  window.addEventListener('hashchange', routeFromHash);
  $('btnLogin').addEventListener('click', () => startLogin().catch((e) => fail(e.message)));
  $('btnConnect').addEventListener('click', () => startLogin().catch((e) => fail(e.message)));
  $('btnDisconnect').addEventListener('click', () => Radio.logout());
  $('btnPlay').addEventListener('click', () => {
    const v = Radio.getView();
    if (v.phase === 'listening') Radio.pauseListening(); else Radio.tuneIn();
  });
  $('btnSkip').addEventListener('click', () => Radio.skip());
  $('volume').addEventListener('input', (e) => Radio.setVolume(Number(e.target.value) / 100));

  $('setClientId').addEventListener('change', (e) => { saveSettings({ clientId: e.target.value.trim() }); render(); });
  $('setRemember').addEventListener('change', (e) => { saveSettings({ rememberLogin: e.target.checked }); syncRememberedLogin(); });
  $('setUpcoming').addEventListener('change', (e) => {
    const n = Math.min(30, Math.max(10, Number(e.target.value) || 10));
    e.target.value = String(n); saveSettings({ upcomingCount: n }); render();
  });
  $('btnCopyRedirect').addEventListener('click', async () => {
    try { await navigator.clipboard.writeText($('setRedirect').value); setText($('btnCopyRedirect'), 'Zkopírováno'); } catch { $('setRedirect').select(); }
    setTimeout(() => setText($('btnCopyRedirect'), 'Kopírovat'), 1600);
  });
  const loadPlaylist = async () => {
    const input = $('setPlaylist').value.trim();
    try { await Radio.applyPlaylist(input); } catch (err) { console.error(err); fail(err.message || 'Playlist se nepodařilo načíst.'); }
  };
  $('btnLoadPlaylist').addEventListener('click', loadPlaylist);
  $('btnRefreshPlaylist').addEventListener('click', loadPlaylist);
  $('setPlaylist').addEventListener('input', () => renderSettingsState(Radio.getView()));
  $('btnStopBroadcast').addEventListener('click', () => { if (confirm('Opravdu zastavit vysílací plán? Další „Naladit“ zahájí nové vysílání od začátku.')) Radio.stopBroadcast(); });
  $('btnClearHistory').addEventListener('click', () => { if (confirm('Opravdu vymazat celou historii vysílání? Nelze vrátit zpět.')) Radio.clearHistory(); });

  $('archiveDay').addEventListener('change', () => { archiveLimit = 150; renderArchive(); });
  $('archiveSearch').addEventListener('input', () => { archiveLimit = 150; renderArchive(); });
  $('archiveMore').addEventListener('click', () => { archiveLimit += 150; renderArchive(); });
}

function fillSettings() {
  const s = loadSettings();
  $('setClientId').value = s.clientId;
  $('setRedirect').value = defaultRedirectUri();
  $('setRemember').checked = s.rememberLogin;
  $('setPlaylist').value = s.playlistInput;
  $('setUpcoming').value = String(s.upcomingCount);
  const volume = Number(lsGet(LS_KEYS.volume, 0.7));
  $('volume').value = String(Math.round((Number.isFinite(volume) ? volume : 0.7) * 100));
}

async function main() {
  fillSettings();
  bindEvents();
  loadStoredTokens();
  const callback = await handleCallback();
  Radio.init();
  Radio.subscribe(render);
  if (callback.handled) {
    location.hash = '#/vysilani';
    if (callback.error) fail(callback.error);
  }
  routeFromHash();
  setInterval(Radio.tick, 1000);
  render();
}

main().catch((err) => { console.error(err); fail(`Aplikaci se nepodařilo spustit: ${err.message}`); });
