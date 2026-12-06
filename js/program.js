// Vysílací časová osa (plán). Čisté funkce bez DOM – časy jsou absolutní epoch ms.
// start/end = plánovaný (a po zakotvení skutečným přehráváním upřesněný) průběh,
// actualStart/actualEnd = skutečně změřené okamžiky. Nikdy se nezaměňují.
import { LIMITS } from './config.js';
import { pickRandomTrack } from './random.js';

export const uid = () => (globalThis.crypto && crypto.randomUUID
  ? crypto.randomUUID()
  : `id-${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`);

export function makeEntry(track, start, note = '') {
  return {
    id: uid(),
    trackId: track.id,
    uri: track.uri,
    name: track.name,
    artists: track.artists || [],
    album: track.album || '',
    img: track.img || '',
    thumb: track.thumb || '',
    durationMs: track.durationMs,
    start,
    end: start + track.durationMs,
    state: 'planned', // planned | live | played | skipped | missed | failed
    actualStart: null,
    actualEnd: null,
    note,
  };
}

export function createPlan(playlistId, tracks, now) {
  const plan = { v: 1, sessionId: uid(), startedAt: now, status: 'running', playlistId, entries: [] };
  appendRandom(plan, tracks, 1, now);
  return plan;
}

export function appendRandom(plan, tracks, count, now) {
  for (let i = 0; i < count; i += 1) {
    const last = plan.entries[plan.entries.length - 1];
    const track = pickRandomTrack(tracks, last ? last.trackId : null);
    if (!track) return false;
    plan.entries.push(makeEntry(track, last ? last.end : now));
  }
  return true;
}

/** Index položky, která podle hodin právě hraje (start <= now < end), jinak -1. */
export function locate(plan, now) {
  const e = plan.entries;
  for (let i = e.length - 1; i >= 0; i -= 1) {
    if (e[i].start <= now) return now < e[i].end ? i : -1;
  }
  return -1;
}

export function settle(plan, now, liveEntryId = null) {
  plan.entries.forEach((e) => {
    if (e.end > now) return;
    if (e.state === 'planned') e.state = 'missed';
    else if (e.state === 'live' && e.id !== liveEntryId) e.state = 'played';
  });
}

/** Dopočítá časovou osu až do `now` (i po dlouhé nepřítomnosti) a oseká staré položky. */
export function catchUp(plan, tracks, now, liveEntryId = null) {
  if (!tracks.length) return false;
  if (!plan.entries.length) appendRandom(plan, tracks, 1, now);
  let guard = 0;
  while (plan.entries[plan.entries.length - 1].end <= now && guard < LIMITS.maxGapEntries) {
    appendRandom(plan, tracks, 1, now);
    guard += 1;
  }
  const last = plan.entries[plan.entries.length - 1];
  if (last.end <= now) { // extrémně dlouhá pauza: osa se zakotví znovu v `now`
    plan.entries.forEach((e) => { if (e.state === 'planned') e.state = 'missed'; });
    plan.entries.push(makeEntry(pickRandomTrack(tracks, last.trackId), now, 'Osa byla po dlouhé pauze zakotvena znovu.'));
  }
  settle(plan, now, liveEntryId);
  prune(plan, now);
  return true;
}

export function prune(plan, now) {
  const cur = locate(plan, now);
  const keepFrom = Math.max(0, (cur === -1 ? plan.entries.length - 1 : cur) - LIMITS.planBehind);
  if (keepFrom > 0) plan.entries.splice(0, keepFrom);
}

export function ensureAhead(plan, tracks, aheadCount, now) {
  if (!tracks.length) return;
  const cur = locate(plan, now);
  const have = plan.entries.length - 1 - Math.max(cur, 0);
  if (have < aheadCount) appendRandom(plan, tracks, aheadCount - have, now);
}

/** Zakotví začátek položky ve skutečném čase a přepočítá všechny následující. */
export function rebaseFrom(plan, index, newStart) {
  const e = plan.entries;
  if (!e[index]) return;
  e[index].start = newStart;
  e[index].end = newStart + e[index].durationMs;
  if (index > 0 && e[index - 1].end !== newStart && e[index - 1].start < newStart) e[index - 1].end = newStart;
  for (let i = index + 1; i < e.length; i += 1) {
    e[i].start = e[i - 1].end;
    e[i].end = e[i].start + e[i].durationMs;
  }
}

/** Nahradí nedostupnou skladbu jinou náhodnou, odchylku zapíše do `note`. */
export function replaceEntry(plan, index, tracks, reason) {
  const e = plan.entries[index];
  if (!e) return false;
  const prev = plan.entries[index - 1];
  const track = pickRandomTrack(tracks.filter((t) => t.id !== e.trackId), prev ? prev.trackId : null) || pickRandomTrack(tracks, e.trackId);
  if (!track) return false;
  const note = `Nahrazeno: „${e.name}“ (${reason}).`;
  const fresh = makeEntry(track, e.start, note);
  plan.entries[index] = fresh;
  rebaseFrom(plan, index, e.start);
  return true;
}

/** Přeskočení: aktuální položka končí teď, budoucnost se losuje znovu. */
export function skipCurrent(plan, index, now) {
  const e = plan.entries[index];
  if (!e) return;
  e.state = 'skipped';
  e.actualEnd = now;
  e.end = Math.max(now, e.start);
  plan.entries.length = index + 1;
}

/** Odstraní z budoucnosti skladby, které už nejsou v playlistu / změnily délku. */
export function reconcile(plan, tracks, now) {
  const byId = new Map(tracks.map((t) => [t.id, t]));
  const cur = Math.max(locate(plan, now), 0);
  for (let i = cur + 1; i < plan.entries.length; i += 1) {
    const t = byId.get(plan.entries[i].trackId);
    if (!t || t.durationMs !== plan.entries[i].durationMs) { plan.entries.length = i; return true; }
  }
  return false;
}

export function upcoming(plan, now, count) {
  const cur = locate(plan, now);
  const from = cur === -1 ? plan.entries.findIndex((e) => e.start > now) : cur + 1;
  return from < 0 ? [] : plan.entries.slice(from, from + count);
}

/** Kontrola uloženého plánu (poškozená data → null). */
export function validatePlan(obj) {
  if (!obj || typeof obj !== 'object' || !Array.isArray(obj.entries) || !obj.sessionId || !obj.playlistId) return null;
  const ok = obj.entries.every((e) => e && typeof e.id === 'string' && typeof e.uri === 'string'
    && Number.isFinite(e.start) && Number.isFinite(e.end) && Number.isFinite(e.durationMs) && e.durationMs > 0 && e.end >= e.start);
  if (!ok) return null;
  for (let i = 1; i < obj.entries.length; i += 1) if (obj.entries[i].start < obj.entries[i - 1].start) return null;
  if (obj.status !== 'running' && obj.status !== 'stopped') obj.status = 'running';
  return obj;
}
