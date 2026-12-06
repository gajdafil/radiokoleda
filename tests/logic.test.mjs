// Testy čisté logiky: náhodný výběr, časová osa, historie, statistiky, parsování playlistu.
import assert from 'node:assert/strict';

const store = new Map();
globalThis.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: (k) => store.delete(k),
};
const { pickRandomTrack, randomInt } = await import('../js/random.js');
const Program = await import('../js/program.js');
const History = await import('../js/history.js');
const { compute } = await import('../js/statistics.js');
const { parsePlaylistId } = await import('../js/config.js');

let passed = 0;
const test = (name, fn) => { fn(); passed += 1; console.log('  ok -', name); };
const mk = (id, ms = 180000) => ({ id, uri: `spotify:track:${id}`, name: `Skladba ${id}`, artists: ['A'], album: 'Album', img: '', thumb: '', durationMs: ms, playable: true });

test('randomInt je rovnoměrný a v mezích', () => {
  const counts = new Array(7).fill(0);
  for (let i = 0; i < 70000; i += 1) counts[randomInt(7)] += 1;
  counts.forEach((c) => assert.ok(c > 9000 && c < 11000, `počet ${c}`));
});
test('nikdy nevybere stejnou skladbu hned po sobě (≥2 skladby)', () => {
  const tracks = [mk('a'), mk('b'), mk('c')];
  let prev = null;
  for (let i = 0; i < 5000; i += 1) { const t = pickRandomTrack(tracks, prev); assert.notEqual(t.id, prev); prev = t.id; }
});
test('jedna skladba se smí opakovat, prázdný seznam vrací null', () => {
  assert.equal(pickRandomTrack([mk('a')], 'a').id, 'a');
  assert.equal(pickRandomTrack([], null), null);
});
test('parsePlaylistId zvládá URL, URI i ID', () => {
  const id = '37i9dQZF1DXcBWIGoYBM5M';
  assert.equal(parsePlaylistId(`https://open.spotify.com/playlist/${id}?si=abc`), id);
  assert.equal(parsePlaylistId(`https://open.spotify.com/intl-cs/playlist/${id}`), id);
  assert.equal(parsePlaylistId(`spotify:playlist:${id}`), id);
  assert.equal(parsePlaylistId(id), id);
  assert.equal(parsePlaylistId('nesmysl!'), null);
});
test('časová osa je souvislá a locate odpovídá hodinám', () => {
  const tracks = [mk('a', 240000), mk('b', 240000), mk('c', 240000)];
  const t0 = Date.UTC(2026, 11, 6, 20, 0, 0);
  const plan = Program.createPlan('pl', tracks, t0);
  Program.ensureAhead(plan, tracks, 10, t0);
  for (let i = 1; i < plan.entries.length; i += 1) assert.equal(plan.entries[i].start, plan.entries[i - 1].end);
  assert.equal(Program.locate(plan, t0 + 10 * 60000 - 1), 2);
  assert.equal(plan.entries[Program.locate(plan, t0 + 10 * 60000 - 1)].start, t0 + 480000);
  assert.equal(Program.locate(plan, t0 - 1), -1);
});
test('příklad ze zadání: po otevření ve 20:10 hraje skladba C od správné pozice', () => {
  const tracks = [mk('a', 240000), mk('b', 240000), mk('c', 240000)];
  const t0 = Date.UTC(2026, 11, 6, 20, 0, 0);
  const plan = Program.createPlan('pl', tracks, t0);
  Program.ensureAhead(plan, tracks, 5, t0);
  const reopen = t0 + 10 * 60000;
  Program.catchUp(plan, tracks, reopen);
  const idx = Program.locate(plan, reopen);
  assert.ok(idx >= 0);
  assert.equal(reopen - plan.entries[idx].start, 2 * 60000); // 20:08 začátek, 2 min uplynuly
  assert.ok(plan.entries.slice(0, idx).every((e) => e.state === 'missed'));
});
test('dlouhá nepřítomnost (týden) se dopočítá a osa zůstane souvislá a oseknutá', () => {
  const tracks = [mk('a', 200000), mk('b', 210000), mk('c', 190000)];
  const t0 = Date.UTC(2026, 11, 6, 20, 0, 0);
  const plan = Program.createPlan('pl', tracks, t0);
  const later = t0 + 7 * 24 * 3600 * 1000;
  Program.catchUp(plan, tracks, later);
  Program.ensureAhead(plan, tracks, 40, later);
  assert.ok(Program.locate(plan, later) >= 0);
  assert.ok(plan.entries.length <= 31 + 41 + 5);
  for (let i = 1; i < plan.entries.length; i += 1) assert.equal(plan.entries[i].start, plan.entries[i - 1].end);
});
test('rebaseFrom přepočítá všechny následující časy', () => {
  const tracks = [mk('a', 100000), mk('b', 100000)];
  const plan = Program.createPlan('pl', tracks, 1000);
  Program.ensureAhead(plan, tracks, 5, 1000);
  Program.rebaseFrom(plan, 2, 500000);
  assert.equal(plan.entries[2].start, 500000);
  assert.equal(plan.entries[3].start, 600000);
  assert.equal(plan.entries[1].end, 500000);
});
test('skipCurrent zkrátí aktuální skladbu a losuje budoucnost znovu', () => {
  const tracks = [mk('a'), mk('b'), mk('c'), mk('d')];
  const plan = Program.createPlan('pl', tracks, 0);
  Program.ensureAhead(plan, tracks, 10, 0);
  const oldNext = plan.entries[1].id;
  Program.skipCurrent(plan, 0, 50000);
  assert.equal(plan.entries.length, 1);
  assert.equal(plan.entries[0].end, 50000);
  Program.ensureAhead(plan, tracks, 10, 50000);
  assert.equal(plan.entries[1].start, 50000);
  assert.notEqual(plan.entries[1].id, oldNext);
});
test('replaceEntry zachová začátek, zapíše odchylku a posune zbytek', () => {
  const tracks = [mk('a', 100000), mk('b', 100000), mk('c', 100000)];
  const plan = Program.createPlan('pl', tracks, 0);
  Program.ensureAhead(plan, tracks, 5, 0);
  const before = plan.entries[2];
  assert.ok(Program.replaceEntry(plan, 2, [mk('x', 50000)], 'test'));
  assert.equal(plan.entries[2].start, before.start);
  assert.equal(plan.entries[2].durationMs, 50000);
  assert.match(plan.entries[2].note, /Nahrazeno/);
  assert.equal(plan.entries[3].start, plan.entries[2].end);
});
test('reconcile odstraní budoucí skladby, které z playlistu zmizely', () => {
  const tracks = [mk('a'), mk('b'), mk('c')];
  const plan = Program.createPlan('pl', tracks, 0);
  Program.ensureAhead(plan, tracks, 10, 0);
  Program.reconcile(plan, [mk('a'), mk('b')], 0);
  assert.ok(plan.entries.slice(1).every((e) => e.trackId !== 'c')); // aktuální (0.) položka se nemění
});
test('validatePlan zahodí poškozená data', () => {
  assert.equal(Program.validatePlan(null), null);
  assert.equal(Program.validatePlan({ entries: 'x' }), null);
  assert.equal(Program.validatePlan({ sessionId: 's', playlistId: 'p', entries: [{ id: 1 }] }), null);
  const tracks = [mk('a')];
  const good = Program.createPlan('pl', tracks, 0);
  assert.ok(Program.validatePlan(JSON.parse(JSON.stringify(good))));
});
test('historie: duplicitní begin nezdvojí záznam, stejná skladba v jiné položce ano', () => {
  const e1 = Program.makeEntry(mk('a'), 1000);
  const e2 = Program.makeEntry(mk('a'), 500000);
  History.beginSegment(e1, 's', { startedAt: 1000 }, 1000);
  History.beginSegment(e1, 's', { startedAt: 1000 }, 1500);
  assert.equal(History.getAll().length, 1);
  History.endSegment(e1.id, 61000, 'finished');
  History.beginSegment(e2, 's', { startedAt: 500000 }, 500000);
  assert.equal(History.getAll().length, 2);
  History.endSegment(e2.id, 560000, 'skipped');
  assert.equal(History.getAll()[0].listenedMs, 60000);
});
test('historie: pauza a návrat do stejné položky znovu otevře týž záznam', () => {
  const e = Program.makeEntry(mk('p'), 0);
  History.beginSegment(e, 's', { startedAt: 0 }, 0);
  History.endSegment(e.id, 10000, 'paused');
  History.beginSegment(e, 's', { startedAt: 0 }, 30000);
  History.endSegment(e.id, 40000, 'finished');
  const rec = History.getAll().find((r) => r.id === e.id);
  assert.equal(rec.listenedMs, 20000);
  assert.equal(History.getAll().filter((r) => r.id === e.id).length, 1);
});
test('historie: recoverOpen uzavře záznam podle posledního tepu, nic nevymýšlí', () => {
  const e = Program.makeEntry(mk('r'), 0);
  History.beginSegment(e, 's', { startedAt: 100000 }, 100000);
  History.heartbeat(e.id, 130000);
  History.recoverOpen(900000);
  const rec = History.getAll().find((r) => r.id === e.id);
  assert.equal(rec.endedAt, 130000);
  assert.equal(rec.reason, 'interrupted');
  assert.equal(rec.listenedMs, 30000);
});
test('historie: hledání bez diakritiky a filtr dne', () => {
  History.clear();
  const e = Program.makeEntry({ ...mk('z'), name: 'Rolničky', artists: ['Česká koleda'] }, 0);
  History.beginSegment(e, 's', { startedAt: Date.now() }, Date.now());
  History.endSegment(e.id, Date.now() + 1000, 'finished');
  assert.equal(History.query({ text: 'rolnicky' }).length, 1);
  assert.equal(History.query({ text: 'ceska' }).length, 1);
  assert.equal(History.query({ text: 'neexistuje' }).length, 0);
  assert.equal(History.query({ day: History.dayKey(Date.now()) }).length, 1);
  assert.equal(History.query({ day: '1999-01-01' }).length, 0);
});
test('historie drží limit a statistiky se počítají z ní', () => {
  History.clear();
  const now = Date.now();
  for (let i = 0; i < 3; i += 1) {
    const e = Program.makeEntry({ ...mk('s1'), artists: ['X', 'Y'] }, now);
    History.beginSegment(e, 's', { startedAt: now }, now);
    History.endSegment(e.id, now + 60000, 'finished');
  }
  const e = Program.makeEntry({ ...mk('s2'), artists: ['X'] }, now);
  History.beginSegment(e, 's', { startedAt: now }, now);
  History.endSegment(e.id, now + 30000, 'finished');
  const s = compute(History.getAll(), now);
  assert.equal(s.total, 4); assert.equal(s.todayCount, 4);
  assert.equal(s.listenedMs, 210000);
  assert.equal(s.topArtists[0].label, 'X'); assert.equal(s.topArtists[0].count, 4);
  assert.equal(s.topTracks[0].count, 3);
});

console.log(`\n${passed} testů prošlo.`);
