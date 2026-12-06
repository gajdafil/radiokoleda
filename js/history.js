// Trvalá historie skutečně odehraných skladeb (LocalStorage). Jeden záznam = jedna vysílaná položka.
import { LIMITS, LS_KEYS, lsGet, lsSet } from './config.js';

let records = null;

function load() {
  if (records) return;
  const raw = lsGet(LS_KEYS.history, []);
  records = Array.isArray(raw) ? raw.filter((r) => r && r.id && Number.isFinite(r.startedAt)) : [];
}

function save() {
  load();
  if (records.length > LIMITS.historyMax) records.splice(0, records.length - LIMITS.historyMax);
  if (!lsSet(LS_KEYS.history, records)) { // plné úložiště → zahodíme nejstarších 20 %
    records.splice(0, Math.ceil(records.length * 0.2));
    lsSet(LS_KEYS.history, records);
  }
}

const findById = (id) => { load(); for (let i = records.length - 1; i >= 0; i -= 1) if (records[i].id === id) return records[i]; return null; };

/** Zahájí (nebo znovu otevře) úsek poslechu. Opakované volání pro stejnou položku nic nezdvojí. */
export function beginSegment(entry, sessionId, { startedAt, offsetMs = 0, partial = false }, now) {
  load();
  let rec = findById(entry.id);
  if (rec) {
    if (rec.endedAt == null) return rec; // už běží – ochrana proti duplicitní události
    rec.endedAt = null; rec.reason = null; rec.segStart = now;
  } else {
    rec = {
      id: entry.id, sessionId, trackId: entry.trackId, name: entry.name, artists: entry.artists, album: entry.album,
      thumb: entry.thumb, durationMs: entry.durationMs, startedAt, endedAt: null, offsetMs, partial,
      listenedMs: 0, reason: null, note: entry.note || '', segStart: now,
    };
    records.push(rec);
  }
  save();
  return rec;
}

export function endSegment(entryId, now, reason) {
  const rec = findById(entryId);
  if (!rec || rec.endedAt != null) return null;
  const from = rec.segStart ?? rec.startedAt;
  rec.listenedMs += Math.max(0, now - from);
  rec.endedAt = now; rec.reason = reason; rec.segStart = null;
  save();
  const open = lsGet(LS_KEYS.openPlay, null);
  if (open && open.id === entryId) localStorage.removeItem(LS_KEYS.openPlay);
  return rec;
}

export function heartbeat(entryId, now) { lsSet(LS_KEYS.openPlay, { id: entryId, lastSeen: now }); }

/** Po zavření stránky dokončí otevřené záznamy podle posledního známého tepu (nic nevymýšlí). */
export function recoverOpen(now) {
  load();
  const open = lsGet(LS_KEYS.openPlay, null);
  let changed = false;
  records.forEach((r) => {
    if (r.endedAt != null) return;
    const seen = open && open.id === r.id && Number.isFinite(open.lastSeen) ? open.lastSeen : (r.segStart ?? r.startedAt);
    const end = Math.min(seen, now);
    r.listenedMs += Math.max(0, end - (r.segStart ?? r.startedAt));
    r.endedAt = end; r.reason = 'interrupted'; r.segStart = null; changed = true;
  });
  if (changed) save();
  localStorage.removeItem(LS_KEYS.openPlay);
}

export const getAll = () => { load(); return records; };
export const countSession = (sessionId) => { load(); return records.filter((r) => r.sessionId === sessionId).length; };
export function clear() { records = []; save(); localStorage.removeItem(LS_KEYS.openPlay); }

export const dayKey = (ts) => { const d = new Date(ts); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const fold = (s) => String(s || '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

export function listDays() {
  load();
  const map = new Map();
  records.forEach((r) => map.set(dayKey(r.startedAt), (map.get(dayKey(r.startedAt)) || 0) + 1));
  return [...map.entries()].sort((a, b) => (a[0] < b[0] ? 1 : -1));
}

export function query({ day = '', text = '' } = {}) {
  load();
  const q = fold(text).trim();
  return records.filter((r) => (!day || dayKey(r.startedAt) === day)
    && (!q || fold(r.name).includes(q) || fold((r.artists || []).join(' ')).includes(q))).slice().reverse();
}
