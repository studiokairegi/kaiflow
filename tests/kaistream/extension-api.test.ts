import test from 'node:test';
import assert from 'node:assert/strict';
import { env, jreq } from './helpers.ts';
import { extensionOrigins, makeExtensionApiHandler, normaliseCode } from '../../supabase/functions/_shared/kaistream/extension.ts';
import { sha256Hex } from '../../supabase/functions/_shared/kaistream/crypto.ts';
import type { ExtensionStore } from '../../supabase/functions/_shared/kaistream/types.ts';

const EXT = 'chrome-extension://' + 'a'.repeat(32);
const APP = 'https://donations.studiokairegi.com';
const CONV = 'c0c0c0c0-0000-4000-8000-0000000000aa';
const PEMAIL = 'private.person@example.com';

// In-memory model of the SQL in 20261114090000_chrome_extension.sql (proves handler control flow; NOT the SQL).
function model(opts: { throwOn?: string[]; preview?: boolean } = {}) {
  const pairings = new Map<string, { used: boolean }>(); const devices: { hash: string; name: string; revoked: boolean; ack: number; created: number }[] = [];
  const events: any[] = []; const donations: any[] = []; const calls: string[] = []; const hits = new Map<string, number>(); let seq = 0;
  const boom = (n: string) => { if (opts.throwOn?.includes(n)) throw new Error(n + ' boom'); };
  const dev = (h: string) => devices.find((d) => d.hash === h && !d.revoked);
  const convRow = { id: CONV, name: 'Alice', email: PEMAIL, supporter_id: 's-secret', creator_id: 'creator-secret', status: 'open', blocked: false, last_message_at: '2026-11-01T10:00:00Z', last_preview: 'hello', unread: 2 };
  const store: ExtensionStore = {
    async pair(codeHash, tokenHash, name) {
      calls.push('pair'); boom('pair'); const p = pairings.get(codeHash); if (!p || p.used) return { status: 'invalid' }; p.used = true;
      devices.filter((d) => !d.revoked).sort((a, b) => b.created - a.created).slice(4).forEach((d) => { d.revoked = true; });
      devices.push({ hash: tokenHash, name, revoked: false, ack: Math.max(0, ...events.map((e) => e.id)), created: ++seq }); return { status: 'ok', creator_name: 'Kairegi' };
    },
    async poll(h, after, since) {
      calls.push('poll'); boom('poll'); const d = dev(h); if (!d) return { status: 'unauthorized' };
      const a = Math.max(after ?? 0, d.ack); const evs = events.filter((e) => e.id > a).slice(0, 50);
      const dons = since ? donations.filter((x) => x.paid_at > since) : [];
      return { status: 'ok', events: evs, cursor: evs.length ? evs[evs.length - 1].id : a, donations: dons, latest_paid_at: donations.length ? donations[donations.length - 1].paid_at : null, unread: 2, preview: opts.preview !== false };
    },
    async ack(h, id) { calls.push('ack'); const d = dev(h); if (d) d.ack = Math.max(d.ack, Math.min(id, Math.max(0, ...events.map((e) => e.id)))); },
    async status(h) { calls.push('status'); boom('status'); if (!dev(h)) return { status: 'unauthorized' }; return { status: 'ok', creator_name: 'Kairegi', currency: 'KES', today: { gross_minor: 100, refunded_minor: 0, fees_minor: 3, count: 1 }, week: { gross_minor: 900, refunded_minor: 0, fees_minor: 20, count: 7 },
      recent: [{ id: 'd1', amount_minor: 100, currency: 'KES', name: 'Ann', paid_at: 'x', email: PEMAIL }], unread: 2, overlay_last_seen: null, youtube: { connected: true, monitoring: false, live: false, channel: 'Ch', error: null, refresh_token: 'LEAK' }, token_hash: 'LEAK' }; },
    async conversations(h) { calls.push('conversations'); if (!dev(h)) return { status: 'unauthorized' }; return { status: 'ok', items: [convRow] }; },
    async conversation(h, id) { calls.push('conversation'); if (!dev(h)) return { status: 'unauthorized' }; if (id !== CONV) return { status: 'not_found' };
      return { status: 'ok', data: { conversation: { id: CONV, status: 'open', unread: 2 }, supporter: { id: 's-secret', name: 'Alice', email: PEMAIL, blocked: false }, donations: { summary: { count: 2, gross_minor: 5000, currency: 'KES' }, recent: [{ id: 'd', message: 'x' }] }, messages: [{ id: 1, sender: 'supporter', body: 'hi <b>x</b>', created_at: 't' }] } }; },
    async reply(h, id, body, key) { calls.push('reply'); boom('reply'); if (!dev(h)) return { status: 'unauthorized' }; if (id !== CONV) return { status: 'not_found' }; if (id === 'blocked') return { status: 'blocked' };
      const dup = (store as any)._keys?.get(key); if (dup) return { status: 'ok', id: dup, created_at: 't', duplicate: true }; ((store as any)._keys ??= new Map()).set(key, ++seq); ((store as any)._bodies ??= []).push(body); return { status: 'ok', id: seq, created_at: 't', duplicate: false }; },
    async markRead(h, id, unread) { calls.push('markRead'); if (!dev(h)) return { status: 'unauthorized' }; if (id !== CONV) return { status: 'not_found' }; (store as any)._read = !unread; return { status: 'ok' }; },
    async links(h) { calls.push('links'); if (!dev(h)) return { status: 'unauthorized' }; return { status: 'ok', data: { default: { count: 3, gross_minor: 900 }, links: [{ id: 'internal', name: 'Merch', slug: 'merch-drop', is_active: true, count: 1, gross_minor: 100 }, { name: 'Bad', slug: '../x', is_active: true, count: 0, gross_minor: 0 }] } }; },
    async logout(h) { calls.push('logout'); const d = dev(h); if (d) d.revoked = true; },
    async rateLimit(k, _w, max) { const n = (hits.get(k) ?? 0) + 1; hits.set(k, n); return n <= max; },
  };
  const addCode = async (code: string) => { pairings.set(await sha256Hex(code), { used: false }); };
  return { store, devices, events, donations, calls, addCode, pairings, hits };
}
const rig = (opts?: any, envVars: Record<string, string> = { EXTENSION_ORIGINS: EXT }) => {
  const m = model(opts); const h = makeExtensionApiHandler({ env: env(envVars), store: m.store }); let n = 0;
  const call = async (body: any, headers: Record<string, string> = { origin: EXT }, ip = '8.8.8.' + (++n % 200)) => { const res = await h(jreq('https://x/ext', body, { 'cf-connecting-ip': ip, ...headers })); return { status: res.status, json: await res.json().catch(() => ({})) }; };
  const pair = async (code = 'ABCDE23456') => { await m.addCode(code.replace(/-/g, '').toUpperCase()); const r = await call({ action: 'pair', code, name: 'Chrome on Mac' }); return r; };
  return { ...m, h, call, pair };
};

// ---------------------------------------------------------------- pairing
test('pair: a valid one-time code (lower case / hyphenated is fine) returns a device token; only its hash is stored', async () => {
  const r = rig(); const res = await r.pair('abcde-23456');
  assert.equal(res.status, 200); assert.match(res.json.token, /^[0-9a-f]{64}$/); assert.deepEqual(Object.keys(res.json).sort(), ['creator_name', 'token']);
  assert.equal(r.devices[0].hash, await sha256Hex(res.json.token)); assert.notEqual(r.devices[0].hash, res.json.token);
});
test('pair: a code works exactly once', async () => {
  const r = rig(); await r.pair('ABCDE23456'); const again = await r.call({ action: 'pair', code: 'ABCDE23456' }); assert.equal(again.status, 401); assert.equal(r.devices.length, 1);
});
test('pair: wrong, malformed and look-alike-character codes are refused', async () => {
  const r = rig(); await r.addCode('ABCDE23456');
  assert.equal((await r.call({ action: 'pair', code: 'ZZZZZ99999' })).status, 401);
  for (const bad of ['', 'short', 'ABCDE2345O', 'ABCDE2345I', 'ABCDE234560', 'ABCDE-2345', null, 5, {}]) assert.equal((await r.call({ action: 'pair', code: bad })).status, 400, String(bad));
  assert.equal(r.devices.length, 0);
});
test('pair: guessing codes is throttled per IP (429) and a valid code from elsewhere still works', async () => {
  const r = rig(); await r.addCode('ABCDE23456'); let last = 0;
  for (let i = 0; i < 8; i++) last = (await r.call({ action: 'pair', code: 'ZZZZZ9999' + (i % 8 + 2) }, { origin: EXT }, '6.6.6.6')).status;
  assert.equal(last, 429); assert.equal((await r.call({ action: 'pair', code: 'ABCDE23456' }, { origin: EXT }, '7.7.7.7')).status, 200);
});
test('pair: at most 5 active devices; the oldest is revoked when a 6th is paired', async () => {
  const r = rig(); const tokens: string[] = [];
  for (let i = 0; i < 6; i++) tokens.push((await r.pair('ABCDE2345' + (i + 2))).json.token);
  const st = async (t: string) => (await r.call({ action: 'status', token: t })).status;
  assert.deepEqual([await st(tokens[0]), await st(tokens[1]), await st(tokens[5])], [401, 200, 200]);
});
test('normaliseCode strips spaces and hyphens and upper-cases', () => { assert.equal(normaliseCode(' abcde-23456 '), 'ABCDE23456'); assert.equal(normaliseCode(null), ''); });

// ---------------------------------------------------------------- tokens and origins
test('token: malformed, unknown, revoked and logged-out tokens all get 401; guessing is throttled', async () => {
  const r = rig(); const t = (await r.pair()).json.token;
  for (const bad of [undefined, null, '', 'abc', 'g'.repeat(64), t.toUpperCase(), 'a'.repeat(64)]) assert.equal((await r.call({ action: 'status', token: bad })).status, 401, String(bad));
  assert.equal((await r.call({ action: 'logout', token: t })).status, 200); assert.equal((await r.call({ action: 'status', token: t })).status, 401);
  let last = 0; for (let i = 0; i < 25; i++) last = (await r.call({ action: 'status', token: 'b'.repeat(64) }, { origin: EXT }, '5.5.5.5')).status; assert.equal(last, 429);
});
test('origin: foreign origins are refused; the app and the configured extension origin are allowed; no Origin header is allowed (token still required)', async () => {
  const r = rig();
  assert.equal((await r.call({ action: 'pair', code: 'x' }, { origin: 'https://evil.example' })).status, 403);
  assert.equal((await r.call({ action: 'pair', code: 'x' }, { origin: 'chrome-extension://' + 'b'.repeat(32) })).status, 403, 'a different extension id');
  assert.equal((await r.call({ action: 'pair', code: 'x' }, { origin: APP })).status, 400);
  assert.equal((await r.call({ action: 'pair', code: 'x' }, { origin: EXT })).status, 400);
  const noOrigin = await r.h(new Request('https://x/ext', { method: 'POST', body: JSON.stringify({ action: 'status', token: 'a'.repeat(64) }) })); assert.equal(noOrigin.status, 401);
});
test('origin: without EXTENSION_ORIGINS the extension is refused (fail closed); malformed entries are ignored', async () => {
  assert.equal((await rig(undefined, {}).call({ action: 'pair', code: 'x' }, { origin: EXT })).status, 403);
  assert.deepEqual(extensionOrigins(env({ EXTENSION_ORIGINS: `${EXT}, chrome-extension://short, https://evil.example, javascript:x` })).filter((o) => o.startsWith('chrome-extension://') || o.includes('evil')), [EXT]);
  assert.equal(extensionOrigins(env({})).some((o) => o.startsWith('chrome-extension://')), false);
});
test('transport: GET refused, invalid JSON and oversized bodies rejected, CORS never wildcard', async () => {
  const r = rig();
  assert.equal((await r.h(jreq('https://x/ext', undefined, { origin: EXT }))).status, 405);
  assert.equal((await r.h(new Request('https://x/ext', { method: 'POST', headers: { origin: EXT }, body: 'nope' }))).status, 400);
  assert.equal((await r.h(new Request('https://x/ext', { method: 'POST', headers: { origin: EXT }, body: JSON.stringify({ pad: 'x'.repeat(9000) }) }))).status, 413);
  const pre = await r.h(new Request('https://x/ext', { method: 'OPTIONS', headers: { origin: EXT } })); assert.equal(pre.headers.get('access-control-allow-origin'), EXT);
});

// ---------------------------------------------------------------- polling: at-least-once with acknowledgement
test('poll: events are returned again until acknowledged, then never again (and a fresh device does not replay old events)', async () => {
  const r = rig(); r.events.push({ id: 1, name: 'Old', preview: 'p', conversation_id: CONV, created_at: 't' });
  const t = (await r.pair()).json.token;                                       // paired AFTER event 1 -> baseline 1
  r.events.push({ id: 2, name: 'Alice', preview: 'hello', conversation_id: CONV, created_at: 't' }, { id: 3, name: 'Bob', preview: 'yo', conversation_id: CONV, created_at: 't' });
  const a = (await r.call({ action: 'poll', token: t, after: 0 })).json; assert.deepEqual(a.events.map((e: any) => e.id), [2, 3]); assert.equal(a.cursor, 3);
  const b = (await r.call({ action: 'poll', token: t, after: 0 })).json; assert.deepEqual(b.events.map((e: any) => e.id), [2, 3], 'not acknowledged -> delivered again (no lost alerts)');
  assert.equal((await r.call({ action: 'ack', token: t, event_id: 3 })).status, 200);
  assert.deepEqual((await r.call({ action: 'poll', token: t, after: 0 })).json.events, [], 'acknowledged -> gone, even if the client forgot its cursor');
});
test('ack: cannot move the cursor past events that do not exist; bad ids refused', async () => {
  const r = rig(); const t = (await r.pair()).json.token; r.events.push({ id: 1, name: 'A', preview: 'p', conversation_id: CONV, created_at: 't' });
  await r.call({ action: 'ack', token: t, event_id: 999999 }); r.events.push({ id: 2, name: 'B', preview: 'p', conversation_id: CONV, created_at: 't' });
  assert.deepEqual((await r.call({ action: 'poll', token: t })).json.events.map((e: any) => e.id), [2], 'a huge ack could only skip event 1, never future events');
  for (const bad of [0, -1, 1.5, '3', null, undefined]) assert.equal((await r.call({ action: 'ack', token: t, event_id: bad })).status, 400, String(bad));
});
test('poll: with previews switched off no message text is returned; hostile text is neutralised and capped', async () => {
  const off = rig({ preview: false }); const t = (await off.pair()).json.token; off.events.push({ id: 5, name: 'Alice', preview: 'secret words', conversation_id: CONV, created_at: 't' });
  assert.ok(!JSON.stringify((await off.call({ action: 'poll', token: t })).json).includes('secret words'));
  const on = rig(); const t2 = (await on.pair()).json.token; on.events.push({ id: 5, name: 'Al\u202Eice\u0000', preview: 'x'.repeat(500), conversation_id: '../../evil', created_at: 't' });
  const e = (await on.call({ action: 'poll', token: t2 })).json.events[0]; assert.ok(!/[\u202E\u0000]/.test(e.name) && e.preview.length <= 90); assert.equal(e.conversation_id, null, 'a non-UUID conversation id is dropped');
});
test('poll: donations newer than `since` are returned with anonymity respected; the first call (no since) only reports the baseline', async () => {
  const r = rig(); const t = (await r.pair()).json.token;
  r.donations.push({ id: 'd1', amount_minor: 100, currency: 'KES', name: 'Ann', paid_at: '2026-11-01T10:00:00.000Z' }, { id: 'd2', amount_minor: 500, currency: 'KES', name: 'Anonymous', paid_at: '2026-11-01T11:00:00.000Z' });
  const first = (await r.call({ action: 'poll', token: t })).json; assert.deepEqual(first.donations, []); assert.equal(first.latest_paid_at, '2026-11-01T11:00:00.000Z');
  const next = (await r.call({ action: 'poll', token: t, since: '2026-11-01T10:30:00.000Z' })).json; assert.deepEqual(next.donations.map((d: any) => [d.id, d.name]), [['d2', 'Anonymous']]);
  assert.equal((await r.call({ action: 'poll', token: t, since: 'not a date' })).json.donations.length, 0, 'an invalid date is treated as no baseline');
});

// ---------------------------------------------------------------- least privilege
test('leakage: no response ever contains an email address, an internal id, or a secret', async () => {
  const r = rig(); const t = (await r.pair()).json.token;
  const all = [await r.call({ action: 'status', token: t }), await r.call({ action: 'conversations', token: t }), await r.call({ action: 'conversation', token: t, id: CONV }), await r.call({ action: 'links', token: t }), await r.call({ action: 'poll', token: t })];
  for (const x of all) { assert.equal(x.status, 200); const s = JSON.stringify(x.json); assert.ok(!s.includes('@') && !/email|supporter_id|creator_id|token_hash|refresh_token|LEAK|s-secret|creator-secret|internal/i.test(s), s); }
});
test('links: only well-formed slugs are returned, with stats and no internal ids', async () => {
  const r = rig(); const t = (await r.pair()).json.token; const j = (await r.call({ action: 'links', token: t })).json;
  assert.deepEqual(j.links, [{ name: 'Merch', slug: 'merch-drop', is_active: true, count: 1, gross_minor: 100 }]); assert.deepEqual(j.default, { count: 3, gross_minor: 900 });
});
test('scope: privileged or unknown actions do not exist; the handler can only reach the allow-listed store methods', async () => {
  const r = rig(); const t = (await r.pair()).json.token;
  for (const action of ['settings', 'save_goal', 'rotate_overlay_token', 'block', 'set_blocked', 'revoke_device', 'list_devices', 'create_pairing', 'donations', 'refund', 'youtube', 'sql', '__proto__', undefined])
    assert.equal((await r.call({ action, token: t })).status, 400, String(action));
  const allowed = new Set(['pair', 'poll', 'ack', 'status', 'conversations', 'conversation', 'reply', 'markRead', 'links', 'logout']);
  assert.ok(r.calls.every((c) => allowed.has(c)));
});

// ---------------------------------------------------------------- reply / read
test('reply: sanitised, idempotent on client_key, and empty / malformed requests are refused', async () => {
  const r = rig(); const t = (await r.pair()).json.token; const msg = { action: 'reply', token: t, id: CONV, body: 'Thanks!\u202E\u0000\n\n\n\nbye', client_key: 'key-11111111' };
  const a = await r.call(msg), b = await r.call(msg);
  assert.equal(a.status, 200); assert.equal(a.json.duplicate, false); assert.equal(b.json.duplicate, true); assert.equal(a.json.id, b.json.id);
  assert.deepEqual((r.store as any)._bodies, ['Thanks! \n\nbye'.replace('! ', '!')].map((x) => x));
  for (const bad of [{ ...msg, body: '' }, { ...msg, body: '\u200B' }, { ...msg, body: 5 }, { ...msg, id: 'nope' }, { ...msg, client_key: 'x' }, { ...msg, client_key: undefined }]) assert.equal((await r.call(bad)).status, 400, JSON.stringify(bad).slice(0, 50));
});
test('reply: unknown conversation 404; rate limited (30 per 10 minutes); unpaired token 401', async () => {
  const r = rig(); const t = (await r.pair()).json.token;
  assert.equal((await r.call({ action: 'reply', token: t, id: 'c0c0c0c0-0000-4000-8000-0000000000bb', body: 'hi', client_key: 'key-22222222' })).status, 404);
  let last = 0; for (let i = 0; i < 32; i++) last = (await r.call({ action: 'reply', token: t, id: CONV, body: 'm' + i, client_key: 'key-' + String(i).padStart(8, '0') }, { origin: EXT }, '4.4.4.4')).status;
  assert.equal(last, 429); assert.equal((await r.call({ action: 'reply', token: 'f'.repeat(64), id: CONV, body: 'hi', client_key: 'key-33333333' })).status, 401);
});
test('mark_read: works for a real conversation, refuses bad ids', async () => {
  const r = rig(); const t = (await r.pair()).json.token;
  assert.equal((await r.call({ action: 'mark_read', token: t, id: CONV })).status, 200); assert.equal((await r.call({ action: 'mark_read', token: t, id: 'x' })).status, 400);
  assert.equal((await r.call({ action: 'conversation', token: t, id: 'c0c0c0c0-0000-4000-8000-0000000000bb' })).status, 404);
});
test('errors: a database failure is a 500 and never leaks a token or detail', async () => {
  const r = rig({ throwOn: ['pair'] }); await r.addCode('ABCDE23456'); const res = await r.call({ action: 'pair', code: 'ABCDE23456' });
  assert.equal(res.status, 500); assert.equal(res.json.token, undefined); assert.ok(!JSON.stringify(res.json).includes('boom'));
});

// ---- added after mutation testing exposed two gaps ----
test('pair: the general per-IP limit applies even to VALID codes (a leaked-code spray from one IP is capped)', async () => {
  const r = rig(); const codes = Array.from({ length: 9 }, (_, i) => 'ABCDE2345' + String.fromCharCode(50 + i)); // ...2 .. ...:  9 distinct 10-char codes
  const valid = ['ABCDE23452', 'ABCDE23453', 'ABCDE23454', 'ABCDE23455', 'ABCDE23456', 'ABCDE23457', 'ABCDE23458', 'ABCDE23459', 'ABCDE2345A'];
  for (const c of valid) await r.addCode(c);
  const statuses: number[] = []; for (const c of valid) statuses.push((await r.call({ action: 'pair', code: c }, { origin: EXT }, '3.3.3.3')).status);
  assert.deepEqual(statuses.slice(0, 8), Array(8).fill(200)); assert.equal(statuses[8], 429); assert.ok(codes.length === 9);
});
test('conversation / mark_read / reply: malformed conversation ids are a clean 400 and never reach the database', async () => {
  const r = rig(); const t = (await r.pair()).json.token; const before = r.calls.length;
  for (const id of ['nope', '1', '../../x', "x' or 1=1 --", '', null, 5, {}, 'c0c0c0c0-0000-4000-8000-00000000000z']) {
    assert.equal((await r.call({ action: 'conversation', token: t, id })).status, 400, 'conversation ' + String(id));
    assert.equal((await r.call({ action: 'mark_read', token: t, id })).status, 400, 'mark_read ' + String(id));
    assert.equal((await r.call({ action: 'reply', token: t, id, body: 'hi', client_key: 'key-44444444' })).status, 400, 'reply ' + String(id));
  }
  assert.equal(r.calls.length, before, 'no store call was made for any malformed id');
});
