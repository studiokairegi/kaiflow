import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from '../../scripts/kaistream/build-extension.mjs';

const APP = 'https://donations.studiokairegi.com', API = 'https://abcd1234.supabase.co/functions/v1';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kd-bg-')); build(APP, API, dir);
const CONV = 'c0c0c0c0-0000-4000-8000-0000000000aa';

// A faithful in-memory Chrome + server for the REAL built background.js.
async function boot({ store = { token: 'a'.repeat(64) }, server, tabs = [], alarm = null } = {}) {
  const mem = { ...store }; const L = { alarm: [], click: [], msg: [], installed: [], startup: [] };
  const notes = []; const cleared = []; const created = []; const badge = { text: null, color: null }; const alarms = []; const calls = [];
  globalThis.chrome = {
    storage: { local: { get: (k, cb) => cb(Object.fromEntries((Array.isArray(k) ? k : [k]).filter((x) => x in mem).map((x) => [x, mem[x]]))), set: (o, cb) => { Object.assign(mem, o); cb(); }, remove: (k, cb) => { (Array.isArray(k) ? k : [k]).forEach((x) => delete mem[x]); cb(); } } },
    alarms: { create: (n, i) => alarms.push([n, i]), get: async (n) => (alarm && alarm.name === n ? alarm : undefined), onAlarm: { addListener: (f) => L.alarm.push(f) } },
    notifications: { create: (id, o, cb) => { if (globalThis.__failCreate) { chrome.runtime.lastError = { message: 'notification failed' }; cb?.(); chrome.runtime.lastError = null; return; } notes.push({ id, ...o }); cb?.(id); }, clear: (id) => cleared.push(id), onClicked: { addListener: (f) => L.click.push(f) } },
    action: { setBadgeText: async ({ text }) => { badge.text = text; }, setBadgeBackgroundColor: async ({ color }) => { badge.color = color; } },
    tabs: { query: async () => tabs, create: (o) => created.push(o) },
    runtime: { onInstalled: { addListener: (f) => L.installed.push(f) }, onStartup: { addListener: (f) => L.startup.push(f) }, onMessage: { addListener: (f) => L.msg.push(f) }, lastError: null },
  };
  globalThis.fetch = async (url, init) => { const body = JSON.parse(init.body); calls.push(body); if (server === 'offline') throw new Error('network down'); const r = server(body); return { status: r.status ?? 200, json: async () => r.json }; };
  const mod = await import(pathToFileURL(path.join(dir, 'background.js')).href + '?t=' + Math.random());
  return { mod, mem, notes, cleared, created, badge, alarms, calls, L };
}
const poll = (over = {}) => ({ events: [], cursor: 0, donations: [], latest_paid_at: null, unread: 0, preview: true, ...over });
const ev = (id) => ({ id, name: 'Alice', preview: 'hello', conversation_id: CONV, created_at: 't' });

test('startup: a 30-second repeating alarm is registered and listeners are attached', async () => {
  const b = await boot({ server: () => ({ json: poll() }) });
  assert.deepEqual(b.alarms[0], ['kd-poll', { periodInMinutes: 0.5, delayInMinutes: 0.1 }]); assert.ok(b.L.alarm.length && b.L.click.length && b.L.msg.length && b.L.installed.length);
});
test('E-3: waking the worker does NOT recreate an alarm that already exists with the right period (that would restart its schedule)', async () => {
  const b = await boot({ alarm: { name: 'kd-poll', periodInMinutes: 0.5 }, server: () => ({ json: poll() }) });
  await new Promise((r) => setTimeout(r, 10)); assert.equal(b.alarms.length, 0, 'no create call');
  const w = await boot({ alarm: { name: 'kd-poll', periodInMinutes: 1 }, server: () => ({ json: poll() }) });
  await new Promise((r) => setTimeout(r, 10)); assert.equal(w.alarms.length, 1, 'a wrong period is corrected');
});
test('E-3: installing or updating always (re)creates the alarm, because the period may have changed', async () => {
  const b = await boot({ alarm: { name: 'kd-poll', periodInMinutes: 0.5 }, server: () => ({ json: poll() }) });
  b.L.installed[0](); await new Promise((r) => setTimeout(r, 10)); assert.equal(b.alarms.length, 1); assert.deepEqual(b.alarms[0], ['kd-poll', { periodInMinutes: 0.5, delayInMinutes: 0.1 }]);
});
test('E-4: a 403 (origin not allowed) is reported ONCE with the exact value to add, and clears when the server accepts again', async () => {
  let ok = false; const b = await boot({ server: () => (ok ? { json: poll() } : { status: 403, json: { error: 'Origin not allowed' } }) });
  globalThis.chrome.runtime.id = 'abcdefghijklmnopabcdefghijklmnop';
  assert.equal(await b.mod.pollOnce(), 'blocked'); assert.equal(b.badge.text, '!'); assert.equal(b.mem.health, 'blocked');
  assert.equal(b.notes.length, 1); assert.equal(b.notes[0].id, 'kd-blocked'); assert.match(b.notes[0].message, /chrome-extension:\/\/abcdefghijklmnopabcdefghijklmnop/); assert.match(b.notes[0].message, /EXTENSION_ORIGINS/);
  await b.mod.pollOnce(); await b.mod.pollOnce(); assert.equal(b.notes.length, 1, 'no repeat notification every 30 s');
  ok = true; assert.equal(await b.mod.pollOnce(), 'ok'); assert.equal(b.mem.health, 'ok');
});
test('E-10: after a revoke the "!" badge stays until the popup has shown the pairing screen', async () => {
  const b = await boot({ server: () => ({ status: 401, json: {} }) });
  assert.equal(await b.mod.pollOnce(), 'revoked'); assert.equal(b.badge.text, '!'); assert.equal(b.mem.health, 'revoked');
  assert.equal(await b.mod.pollOnce(), 'unpaired'); assert.equal(b.badge.text, '!', 'the next tick must not wipe it');
  b.mem.health = 'unpaired'; await b.mod.pollOnce(); assert.equal(b.badge.text, '', 'once seen, a later tick clears it');
});
test('network trouble is recorded as offline without losing credentials', async () => {
  const b = await boot({ server: 'offline' }); assert.equal(await b.mod.pollOnce(), 'offline'); assert.equal(b.mem.health, 'offline'); assert.ok(b.mem.token);
});
test('unpaired: no network call, no notification, badge cleared', async () => {
  const b = await boot({ store: {}, server: () => assert.fail('must not call the server') });
  assert.equal(await b.mod.pollOnce(), 'unpaired'); assert.equal(b.calls.length, 0); assert.equal(b.badge.text, ''); assert.equal(b.notes.length, 0);
});
test('a new message: one notification, badge updated, state saved, and the server is told AFTER it was shown', async () => {
  const order = []; const b = await boot({ server: (r) => { order.push(r.action); return { json: r.action === 'poll' ? poll({ events: [ev(7)], cursor: 7, unread: 3 }) : { ok: true } }; } });
  assert.equal(await b.mod.pollOnce(), 'ok');
  assert.equal(b.notes.length, 1); assert.deepEqual([b.notes[0].id, b.notes[0].title, b.notes[0].message], ['msg-7', 'New message', 'Alice: hello']);
  assert.deepEqual(order, ['poll', 'ack']); assert.deepEqual(b.calls.find((c) => c.action === 'ack'), { action: 'ack', token: 'a'.repeat(64), event_id: 7 });
  assert.equal(b.badge.text, '3'); assert.equal(b.mem.cursor, 7); assert.ok(b.mem.seen.includes('msg-7'));
});
test('the server re-delivering an unacknowledged event never produces a second notification', async () => {
  const b = await boot({ server: (r) => ({ json: r.action === 'poll' ? poll({ events: [ev(7)], cursor: 7 }) : { ok: true } }) });
  await b.mod.pollOnce(); await b.mod.pollOnce(); await b.mod.pollOnce(); assert.equal(b.notes.length, 1);
});
test('E-8: if the notification could not be created, nothing is acknowledged, the cursor does not move, and the next poll shows it', async () => {
  globalThis.__failCreate = true;
  try {
    const b = await boot({ store: { token: 'a'.repeat(64), cursor: 3 }, server: (r) => ({ json: r.action === 'poll' ? poll({ events: [ev(7)], cursor: 7 }) : { ok: true } }) });
    assert.equal(await b.mod.pollOnce(), 'ok'); assert.ok(!b.calls.some((c) => c.action === 'ack'), 'no ack'); assert.equal(b.mem.cursor, 3, 'cursor stays'); assert.ok(!b.mem.seen.includes('msg-7'), 'not counted as shown');
    globalThis.__failCreate = false;
    await b.mod.pollOnce(); assert.equal(b.notes.length, 1, 'shown on the retry'); assert.equal(b.mem.cursor, 7); assert.ok(b.calls.some((c) => c.action === 'ack' && c.event_id === 7), 'acknowledged only now');
  } finally { globalThis.__failCreate = false; }
});
test('while the dashboard is the focused tab: no desktop alert, but the event IS acknowledged and the badge updates', async () => {
  const b = await boot({ tabs: [{ url: `${APP}/?kaistream=messages` }], server: (r) => ({ json: r.action === 'poll' ? poll({ events: [ev(7)], cursor: 7, unread: 1 }) : { ok: true } }) });
  await b.mod.pollOnce(); assert.equal(b.notes.length, 0); assert.ok(b.calls.some((c) => c.action === 'ack')); assert.equal(b.badge.text, '1');
});
test('settings are honoured: master switch off -> silent', async () => {
  const b = await boot({ store: { token: 'a'.repeat(64), settings: { desktop: false } }, server: (r) => ({ json: r.action === 'poll' ? poll({ events: [ev(7)], cursor: 7 }) : { ok: true } }) });
  await b.mod.pollOnce(); assert.equal(b.notes.length, 0);
});
test('donations: the first poll only sets a baseline; later verified donations notify once', async () => {
  let n = 0; const b = await boot({ server: (r) => { if (r.action !== 'poll') return { json: { ok: true } }; n++; return { json: n === 1 ? poll({ latest_paid_at: '2026-11-01T10:00:00.000Z' }) : poll({ donations: [{ id: 'd9', name: 'Ann', amount_minor: 50000, currency: 'KES', paid_at: '2026-11-01T11:00:00.000Z' }], latest_paid_at: '2026-11-01T11:00:00.000Z' }) }; } });
  await b.mod.pollOnce(); assert.equal(b.notes.length, 0); assert.equal(b.mem.since, '2026-11-01T10:00:00.000Z');
  await b.mod.pollOnce(); assert.equal(b.notes.length, 1); assert.match(b.notes[0].message, /^Ann donated/); assert.equal(b.calls.filter((c) => c.action === 'poll')[1].since, '2026-11-01T10:00:00.000Z');
  await b.mod.pollOnce(); assert.equal(b.notes.length, 1, 'not announced again');
});
test('revoked in the dashboard (401): credentials are wiped, the badge shows "!", and the user is told once', async () => {
  const b = await boot({ server: () => ({ status: 401, json: { error: 'unpaired' } }) });
  assert.equal(await b.mod.pollOnce(), 'revoked'); assert.equal(b.mem.token, undefined); assert.equal(b.badge.text, '!'); assert.equal(b.notes.length, 1); assert.equal(b.notes[0].id, 'kd-unpaired');
  assert.equal(await b.mod.pollOnce(), 'unpaired'); assert.equal(b.notes.length, 1, 'no repeat');
});
test('network or server trouble keeps the credentials and state and tries again next tick', async () => {
  for (const server of ['offline', () => ({ status: 500, json: {} }), () => ({ status: 429, json: {} })]) {
    const b = await boot({ server }); assert.equal(await b.mod.pollOnce(), 'offline'); assert.equal(b.mem.token, 'a'.repeat(64)); assert.equal(b.notes.length, 0);
  }
});
test('clicking a notification opens the stored URL on OUR origin only, and closes the notification', async () => {
  const b = await boot({ store: { token: 'x', notifUrls: { good: `${APP}/?kaistream=messages&c=${CONV}`, evil: 'https://evil.example/phish', junk: 'not a url' } }, server: () => ({ json: poll() }) });
  const click = b.L.click[0];
  await click('good'); await click('evil'); await click('junk'); await click('unknown');
  assert.deepEqual(b.created, [{ url: `${APP}/?kaistream=messages&c=${CONV}` }]); assert.deepEqual(b.cleared, ['good', 'evil', 'junk', 'unknown']);
});
test('the popup can request an immediate refresh', async () => {
  const b = await boot({ server: () => ({ json: poll({ unread: 2 }) }) }); let reply; const handled = b.L.msg[0]({ type: 'poll-now' }, {}, (r) => { reply = r; });
  assert.equal(handled, true); await new Promise((r) => setTimeout(r, 20)); assert.deepEqual(reply, { state: 'ok' }); assert.equal(b.badge.text, '2');
  assert.equal(b.L.msg[0]({ type: 'something-else' }, {}, () => {}), false);
});
test('the token is only ever sent to the configured API origin', async () => {
  const seen = []; const b = await boot({ server: () => ({ json: poll() }) }); const orig = globalThis.fetch; globalThis.fetch = async (url, init) => { seen.push(url); return orig(url, init); };
  await b.mod.pollOnce(); assert.ok(seen.length && seen.every((u) => u === `${API}/kaistream-extension-api`), seen.join());
});
