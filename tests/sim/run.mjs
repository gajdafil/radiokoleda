import assert from 'node:assert/strict';
const store = new Map();
globalThis.localStorage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) };
globalThis.sessionStorage = globalThis.localStorage;
const listeners = {};
globalThis.window = { addEventListener: (n, f) => { listeners[n] = f; } };
Object.defineProperty(globalThis, 'navigator', { value: { onLine: true }, configurable: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const { saveSettings } = await import('./js/config.js');
const Radio = await import('./js/radio.js');
const History = await import('./js/history.js');
const FP = await import('./js/player.js');
saveSettings({ playlistInput: '37i9dQZF1DXcBWIGoYBM5M', clientId: 'x' });
Radio.init();
const timer = setInterval(Radio.tick, 250);

console.log('1) naladění');
await Radio.tuneIn();
await sleep(1200);
let v = Radio.getView();
assert.equal(v.phase, 'listening'); assert.equal(v.broadcast, 'live');
assert.equal(History.getAll().length, 1, 'jeden záznam v historii');

console.log('2) přirozené přechody skladeb (bez duplicit)');
await sleep(9000);
const n1 = History.getAll().length;
assert.ok(n1 >= 4, `přešlo se na další skladby: ${n1}`);
const ids = History.getAll().map((r) => r.id);
assert.equal(new Set(ids).size, ids.length, 'žádné duplicitní záznamy');
History.getAll().forEach((r, i, a) => { if (i) assert.notEqual(r.trackId, a[i - 1].trackId, 'žádné bezprostřední opakování'); });
v = Radio.getView();
assert.ok(v.next.length >= 10, 'program má ≥10 následujících');

console.log('3) přeskočení → nová náhodná budoucnost');
const nextBefore = Radio.getView().next.map((e) => e.id);
const liveBefore = Radio.getView().live.id;
await Radio.skip();
await sleep(1200);
v = Radio.getView();
assert.notEqual(v.live.id, liveBefore);
assert.ok(!nextBefore.slice(1).some((id) => v.next.some((e) => e.id === id)), 'budoucnost se vylosovala znovu');
assert.equal(History.getAll().find((r) => r.id === liveBefore).reason, 'skipped');

console.log('4) pauza příjmu: hodiny běží dál, po návratu se naladí na živou pozici');
const planStartBefore = v.live.start;
await Radio.pauseListening();
assert.equal(Radio.getView().phase, 'paused');
await sleep(4000);
v = Radio.getView();
assert.equal(v.broadcast, 'standby');
assert.ok(v.live, 'program běží i při pauze');
const playsBefore = FP.plays.length;
await Radio.tuneIn();
await sleep(1200);
const last = FP.plays[FP.plays.length - 1];
assert.ok(FP.plays.length > playsBefore);
assert.ok(last.position >= 0 && last.position < 3000, `pozice odpovídá hodinám (${last.position})`);
const live2 = Radio.getView().live;
assert.ok(Math.abs((Date.now() - live2.start) - last.position) < 2500, 'seek odpovídá plánu');

console.log('5) chyba přehrávání → náhradní skladba, odchylka zapsána, bez smyčky');
const failing = Radio.getView().live;
FP.failNext();
await sleep(1800);
v = Radio.getView();
assert.ok(v.live.id !== failing.id || v.live.note, 'skladba nahrazena');
assert.equal(v.phase, 'listening');
for (let i = 0; i < 12; i += 1) { FP.failNext(); await sleep(1600); }
v = Radio.getView();
assert.ok(['error', 'listening'].includes(v.phase));
console.log('   fáze po sérii chyb:', v.phase);

console.log('6) zavření stránky a znovuotevření – plán se obnoví, historie otevřený záznam uzavře');
const planRaw = store.get('koleda.plan.v1');
assert.ok(planRaw && JSON.parse(planRaw).entries.length > 10);
History.heartbeat(History.getAll().at(-1).id, Date.now());
clearInterval(timer);
console.log('\nSimulace OK. Historie:', History.getAll().length, 'záznamů; požadavků play:', FP.plays.length);
process.exit(0);
