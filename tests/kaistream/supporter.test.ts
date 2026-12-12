import test from 'node:test';
import assert from 'node:assert/strict';
import { env, jreq } from './helpers.ts';
import { makeSupporterChatHandler } from '../../supabase/functions/_shared/kaistream/supporter.ts';
import { sha256Hex } from '../../supabase/functions/_shared/kaistream/crypto.ts';
import { cleanMultiline } from '../../supabase/functions/_shared/kaistream/validate.ts';
import type { SupporterStore } from '../../supabase/functions/_shared/kaistream/types.ts';

const ORIGIN = { origin: 'https://donations.studiokairegi.com' };
const ref = (c: string) => 'kd_' + c.repeat(32);

// In-memory model of the SQL in 20261112090000_supporter_messages.sql (proves the handler's control flow; NOT the SQL itself).
function model(opts: { throwOn?: string[] } = {}) {
  const donations = new Map<string, { id: string; status: string; email: string; name: string; anon?: boolean }>();
  const supporters = new Map<string, { id: string; email: string; name: string; blocked: boolean; conv: string }>();
  const convs = new Map<string, { id: string; status: string; supporter: string; supporterUnread: number; creatorUnread: number }>();
  // claims: donation id -> the supporter who claimed it
  const messages: any[] = []; const claims = new Map<string, string>(); const sessions: { hash: string; supporter: string; created: number; revoked: boolean }[] = [];
  const notifications = new Map<string, any>(); const hits = new Map<string, number>(); let seq = 0, clock = 0;
  const boom = (n: string) => { if (opts.throwOn?.includes(n)) throw new Error(n + ' boom'); };
  const ctx = (hash: string) => { const s = sessions.find((x) => x.hash === hash && !x.revoked); if (!s) return null; const sp = [...supporters.values()].find((x) => x.id === s.supporter)!; return { sp, conv: convs.get(sp.conv)! }; };
  const store: SupporterStore = {
    async claim(reference, tokenHash) {
      boom('claim');
      const d = donations.get(reference); if (!d) return { status: 'not_found' };
      if (!['succeeded', 'refunded'].includes(d.status)) return { status: 'not_eligible' };
      if (claims.has(d.id)) {   // mirrors 20261117: repeating the SAME claim (same secret, still a live session of the supporter who claimed) is ok
        const owner = claims.get(d.id)!; const live = sessions.some((s) => s.hash === tokenHash && s.supporter === owner && !s.revoked);
        return live ? { status: 'ok', conversation_id: [...supporters.values()].find((x) => x.id === owner)!.conv } : { status: 'already_claimed' };
      }
      let sp = supporters.get(d.email);
      if (!sp) { const id = 's' + ++seq, cid = 'c' + seq; sp = { id, email: d.email, name: d.anon ? 'Anonymous supporter' : d.name, blocked: false, conv: cid }; supporters.set(d.email, sp); convs.set(cid, { id: cid, status: 'open', supporter: id, supporterUnread: 0, creatorUnread: 0 }); }
      if (sp.blocked) return { status: 'blocked' };
      const active = sessions.filter((s) => s.supporter === sp!.id && !s.revoked).sort((a, b) => b.created - a.created);
      active.slice(2).forEach((s) => { s.revoked = true; });                 // keep 2 newest + the new one = 3 devices
      claims.set(d.id, sp.id); sessions.push({ hash: tokenHash, supporter: sp.id, created: ++clock, revoked: false });
      return { status: 'ok', conversation_id: sp.conv };
    },
    async postMessage(hash, body, key) {
      boom('post');
      const c = ctx(hash); if (!c) return { status: 'unauthorized' };
      if (c.sp.blocked) return { status: 'blocked' }; if (c.conv.status !== 'open') return { status: 'closed' };
      if (body.trim().length < 1 || body.length > 2000) return { status: 'invalid' };
      const dup = messages.find((m) => m.conv === c.conv.id && m.key === key); if (dup) return { status: 'ok', id: dup.id, created_at: dup.at, duplicate: true };
      const m = { id: ++seq, conv: c.conv.id, sender: 'supporter', body, key, at: new Date(1e12 + seq * 1000).toISOString() }; messages.push(m);
      c.conv.creatorUnread++; notifications.set('msg:' + m.id, { name: c.sp.name }); return { status: 'ok', id: m.id, created_at: m.at, duplicate: false };
    },
    async messages(hash, after, before, limit) {
      boom('list');
      const c = ctx(hash); if (!c) return { status: 'unauthorized' };
      let list = messages.filter((m) => m.conv === c.conv.id);
      list = after ? list.filter((m) => m.id > after).slice(0, limit) : list.filter((m) => !before || m.id < before).slice(-limit);
      c.conv.supporterUnread = 0;
      return { status: 'ok', conversation_status: c.conv.status, blocked: c.sp.blocked, creator_name: 'Kairegi', messages: list.map(({ id, sender, body, at }) => ({ id, sender, body, created_at: at })) };
    },
    async logout(hash) { sessions.filter((s) => s.hash === hash).forEach((s) => { s.revoked = true; }); },
    async rateLimit(key, _w, max) { const n = (hits.get(key) ?? 0) + 1; hits.set(key, n); return n <= max; },
  };
  const creatorReply = (email: string, body: string) => { const sp = supporters.get(email)!; const c = convs.get(sp.conv)!; messages.push({ id: ++seq, conv: c.id, sender: 'creator', body, key: null, at: new Date(1e12 + seq * 1000).toISOString() }); c.supporterUnread++; };
  const block = (email: string) => { const sp = supporters.get(email)!; sp.blocked = true; sessions.filter((s) => s.supporter === sp.id).forEach((s) => { s.revoked = true; }); };
  return { store, donations, supporters, convs, messages, sessions, notifications, creatorReply, block, hits };
}
const rig = (opts?: any) => { const m = model(opts); const h = makeSupporterChatHandler({ env: env(), store: m.store }); let n = 0;
  const call = async (body: any, ip = '4.4.4.' + (++n % 200)) => { const res = await h(jreq('https://x/chat', body, { ...ORIGIN, 'cf-connecting-ip': ip })); return { status: res.status, json: await res.json().catch(() => ({})), text: '' }; };
  const claim = async (reference: string, token?: string) => call(token === undefined ? { action: 'claim', reference } : { action: 'claim', reference, token });
  return { ...m, h, call, claim }; };
const paid = (m: any, c: string, email = 'ann@x.co', status = 'succeeded', name = 'Ann') => { m.donations.set(ref(c), { id: 'd' + c, status, email, name }); return ref(c); };

// ------------------------------------------------------------------ eligibility
test('claim: a VERIFIED donation opens messaging; the server stores only the hash of the secret', async () => {
  const r = rig(); const reference = paid(r, 'a');
  const res = await r.claim(reference);
  assert.equal(res.status, 200); assert.match(res.json.token, /^[0-9a-f]{64}$/);
  assert.equal(r.sessions[0].hash, await sha256Hex(res.json.token)); assert.notEqual(r.sessions[0].hash, res.json.token);
  assert.deepEqual(Object.keys(res.json), ['token'], 'nothing else leaks (no email, no ids)');
});
test('claim: a refunded donation (it succeeded first) still qualifies', async () => {
  const r = rig(); assert.equal((await r.claim(paid(r, 'b', 'r@x.co', 'refunded'))).status, 200);
});
test('claim: pending, failed, abandoned and needs_review payments grant NOTHING', async () => {
  for (const status of ['pending', 'failed', 'abandoned', 'needs_review']) {
    const r = rig(); const res = await r.claim(paid(r, 'c', 'p@x.co', status));
    assert.equal(res.status, 403, status); assert.equal(res.json.token, undefined); assert.equal(r.sessions.length, 0); assert.equal(r.supporters.size, 0);
  }
});
test('claim: unknown or malformed references are refused without creating anything', async () => {
  const r = rig();
  assert.equal((await r.claim(ref('d'))).status, 404);
  for (const bad of ['', 'x', 'kd_short', 'KD_' + 'A'.repeat(32), 5, null]) assert.equal((await r.call({ action: 'claim', reference: bad })).status, 400, String(bad));
  assert.equal(r.sessions.length, 0);
});
test('claim: a reference can be exchanged only ONCE; a later donation by the same person joins the same conversation', async () => {
  const r = rig(); const a = paid(r, 'e'); const b = paid(r, 'f');
  assert.equal((await r.claim(a)).status, 200); assert.equal((await r.claim(a)).status, 409);
  assert.equal((await r.claim(b)).status, 200); assert.equal(r.convs.size, 1, 'same supporter, one conversation');
});
test('claim: at most 3 devices; the oldest session is revoked when a 4th is added', async () => {
  const r = rig(); const tokens: string[] = [];
  for (const c of ['1', '2', '3', '4']) tokens.push((await r.claim(paid(r, c))).json.token);
  const status = async (t: string) => (await r.call({ action: 'messages', token: t })).status;
  assert.deepEqual([await status(tokens[0]), await status(tokens[1]), await status(tokens[2]), await status(tokens[3])], [401, 200, 200, 200]);
});
test('claim: a blocked supporter cannot open a new session', async () => {
  const r = rig(); await r.claim(paid(r, '1')); r.block('ann@x.co');
  const res = await r.claim(paid(r, '2')); assert.equal(res.status, 403); assert.equal(res.json.token, undefined);
});
test('claim: anonymous donors stay anonymous to the creator-facing name', async () => {
  const r = rig(); r.donations.set(ref('a'), { id: 'da', status: 'succeeded', email: 'q@x.co', name: 'Real Name', anon: true });
  await r.claim(ref('a')); assert.equal(r.supporters.get('q@x.co')!.name, 'Anonymous supporter');
});
test('claim: a database error is a 500 and never leaks a token', async () => {
  const r = rig({ throwOn: ['claim'] }); const res = await r.claim(paid(r, 'a'));
  assert.equal(res.status, 500); assert.equal(res.json.token, undefined);
});

// ------------------------------------------------------------------ isolation
test('isolation: a supporter only ever sees their OWN conversation, whatever ids they send', async () => {
  const r = rig();
  const A = (await r.claim(paid(r, 'a', 'a@x.co', 'succeeded', 'Alice'))).json.token, B = (await r.claim(paid(r, 'b', 'b@x.co', 'succeeded', 'Bob'))).json.token;
  await r.call({ action: 'send', token: A, body: 'alice secret', client_key: 'key-aaaaaaaa' }); await r.call({ action: 'send', token: B, body: 'bob secret', client_key: 'key-bbbbbbbb' });
  const a = await r.call({ action: 'messages', token: A, conversation_id: 'c2', supporter_id: 's2', creator_id: 'x', email: 'b@x.co' });
  const text = JSON.stringify(a.json);
  assert.ok(text.includes('alice secret') && !text.includes('bob secret'), 'only own messages');
  const aSend = await r.call({ action: 'send', token: A, body: 'hi', client_key: 'key-cccccccc', conversation_id: 'c2' });
  assert.equal(aSend.status, 200); assert.ok(r.messages.filter((m) => m.conv === 'c1').length === 2 && r.messages.filter((m) => m.conv === 'c2').length === 1, 'the extra conversation_id was ignored');
});
test('isolation: responses never contain email addresses or internal identifiers', async () => {
  const r = rig(); const t = (await r.claim(paid(r, 'a', 'secret.person@example.com'))).json.token;
  const sent = await r.call({ action: 'send', token: t, body: 'hello', client_key: 'key-11111111' }); const list = await r.call({ action: 'messages', token: t });
  for (const x of [sent, list]) { const s = JSON.stringify(x.json); assert.ok(!s.includes('@') && !s.includes('secret.person') && !/supporter_id|conversation_id|creator_id/.test(s), s); }
});
test('isolation: invalid, malformed, revoked and logged-out tokens all get 401', async () => {
  const r = rig(); const t = (await r.claim(paid(r, 'a'))).json.token;
  for (const bad of [undefined, null, '', 'abc', 'g'.repeat(64), t.toUpperCase(), t + '0', 'a'.repeat(64)]) assert.equal((await r.call({ action: 'messages', token: bad })).status, 401, String(bad));
  assert.equal((await r.call({ action: 'logout', token: t })).status, 200);
  assert.equal((await r.call({ action: 'messages', token: t })).status, 401, 'logged out');
});
test('isolation: blocking ends the session at once', async () => {
  const r = rig(); const t = (await r.claim(paid(r, 'a'))).json.token; r.block('ann@x.co');
  assert.equal((await r.call({ action: 'messages', token: t })).status, 401); assert.equal((await r.call({ action: 'send', token: t, body: 'x', client_key: 'key-11111111' })).status, 401);
});

// ------------------------------------------------------------------ sending / reading
test('send: stores the message, raises the creator unread count and creates exactly one notification event', async () => {
  const r = rig(); const t = (await r.claim(paid(r, 'a'))).json.token;
  const res = await r.call({ action: 'send', token: t, body: 'Hi Kairegi', client_key: 'key-11111111' });
  assert.equal(res.status, 200); assert.equal(res.json.duplicate, false);
  assert.equal(r.convs.get('c1')!.creatorUnread, 1); assert.equal(r.notifications.size, 1);
});
test('send: a retried send (same client_key) is stored once; unread and notification counts do not double', async () => {
  const r = rig(); const t = (await r.claim(paid(r, 'a'))).json.token; const msg = { action: 'send', token: t, body: 'once', client_key: 'key-11111111' };
  const a = await r.call(msg), b = await r.call(msg);
  assert.equal(a.json.id, b.json.id); assert.equal(b.json.duplicate, true);
  assert.equal(r.messages.length, 1); assert.equal(r.convs.get('c1')!.creatorUnread, 1); assert.equal(r.notifications.size, 1);
});
test('send: text is sanitised (control, bidi, zero-width), capped at 2000, and empty/non-text is refused', async () => {
  const r = rig(); const t = (await r.claim(paid(r, 'a'))).json.token; let k = 0;
  const send = (body: any) => r.call({ action: 'send', token: t, body, client_key: 'key-' + String(++k).padStart(8, '0') });
  await send('a\u202Eb\u0000c\u200Bd\r\n\r\n\r\n\r\ne');
  assert.equal(r.messages[0].body, 'a b c d\n\ne');
  await send('x'.repeat(5000)); assert.equal(r.messages[1].body.length, 2000);
  await send('<img src=x onerror=alert(1)>'); assert.equal(r.messages[2].body, '<img src=x onerror=alert(1)>', 'kept as inert text; clients render text only');
  for (const bad of ['', '   \n  ', '\u200B\u200B', 5, null, {}]) assert.equal((await send(bad)).status, 400, String(bad));
  assert.equal(r.messages.length, 3);
});
test('send: a malformed client_key is refused', async () => {
  const r = rig(); const t = (await r.claim(paid(r, 'a'))).json.token;
  for (const bad of [undefined, '', 'short', 'has space 12345', 'x'.repeat(100), 5]) assert.equal((await r.call({ action: 'send', token: t, body: 'hi', client_key: bad })).status, 400, String(bad));
});
test('send: a closed conversation refuses new supporter messages', async () => {
  const r = rig(); const t = (await r.claim(paid(r, 'a'))).json.token; r.convs.get('c1')!.status = 'closed';
  assert.equal((await r.call({ action: 'send', token: t, body: 'hi', client_key: 'key-11111111' })).status, 409);
});
test('send: rate limited per session (20 per 10 minutes)', async () => {
  const r = rig(); const t = (await r.claim(paid(r, 'a'))).json.token; let last = 0;
  for (let i = 0; i < 22; i++) last = (await r.call({ action: 'send', token: t, body: 'm' + i, client_key: 'key-' + String(i).padStart(8, '0') }, '9.9.9.9')).status;
  assert.equal(last, 429); assert.equal(r.messages.length, 20);
});
test('read: creator replies appear, oldest first; polling with `after` returns only newer messages; reading clears supporter unread', async () => {
  const r = rig(); const t = (await r.claim(paid(r, 'a'))).json.token;
  await r.call({ action: 'send', token: t, body: 'one', client_key: 'key-11111111' }); r.creatorReply('ann@x.co', 'reply');
  assert.equal(r.convs.get('c1')!.supporterUnread, 1);
  const all = (await r.call({ action: 'messages', token: t })).json; assert.deepEqual(all.messages.map((m: any) => m.body), ['one', 'reply']); assert.equal(r.convs.get('c1')!.supporterUnread, 0);
  const lastId = all.messages[1].id; r.creatorReply('ann@x.co', 'later');
  assert.deepEqual((await r.call({ action: 'messages', token: t, after: lastId })).json.messages.map((m: any) => m.body), ['later']);
  assert.deepEqual((await r.call({ action: 'messages', token: t, before: all.messages[1].id })).json.messages.map((m: any) => m.body), ['one']);
});
test('read/send: a database error is a 500, never reported as success', async () => {
  const r = rig(); const t = (await r.claim(paid(r, 'a'))).json.token;
  const bad = rig({ throwOn: ['post', 'list'] }); const t2 = (await bad.claim(paid(bad, 'a'))).json.token;
  assert.equal((await bad.call({ action: 'send', token: t2, body: 'x', client_key: 'key-11111111' })).status, 500);
  assert.equal((await bad.call({ action: 'messages', token: t2 })).status, 500); assert.equal(bad.messages.length, 0); assert.ok(t);
});

// ------------------------------------------------------------------ abuse / transport
test('abuse: repeated bad tokens from one IP are throttled (429) while a valid session from elsewhere still works', async () => {
  const r = rig(); const t = (await r.claim(paid(r, 'a'))).json.token; let last = 0;
  for (let i = 0; i < 25; i++) last = (await r.call({ action: 'messages', token: 'b'.repeat(64) }, '6.6.6.6')).status;
  assert.equal(last, 429); assert.equal((await r.call({ action: 'messages', token: t }, '7.7.7.7')).status, 200);
});
test('abuse: claim attempts are rate limited per IP', async () => {
  const r = rig(); let last = 0; for (let i = 0; i < 10; i++) last = (await r.call({ action: 'claim', reference: ref('d') }, '5.5.5.5')).status; assert.equal(last, 429);
});
test('transport: foreign origins and non-POST are refused; oversized and invalid bodies rejected', async () => {
  const r = rig();
  assert.equal((await r.h(jreq('https://x/chat', { action: 'claim' }, { origin: 'https://evil.example' }))).status, 403);
  assert.equal((await r.h(jreq('https://x/chat', undefined, ORIGIN))).status, 405);
  assert.equal((await r.h(new Request('https://x/chat', { method: 'POST', headers: { ...ORIGIN, 'content-type': 'application/json' }, body: 'not json' }))).status, 400);
  assert.equal((await r.h(new Request('https://x/chat', { method: 'POST', headers: ORIGIN, body: JSON.stringify({ action: 'send', pad: 'x'.repeat(9000) }) }))).status, 413);
  assert.equal((await r.call({ action: 'bogus' })).status, 401, 'unknown action without a token is just unauthorised');
});
test('cleanMultiline keeps single and double line breaks only', () => {
  assert.equal(cleanMultiline('a\n\n\n\nb\r\nc', 100), 'a\n\nb\nc'); assert.equal(cleanMultiline('  hi  \t there ', 100), 'hi there'); assert.equal(cleanMultiline('💖'.repeat(10), 3), '💖💖💖');
});

// ------------------------------------------------------------------ Phase C audit, C-2: a claim can be repeated safely
const SECRET = 'ab'.repeat(32);
test('C-2 claim with a browser-chosen secret: that secret is the session, only its hash is stored, and the answer carries nothing else', async () => {
  const r = rig(); const reference = paid(r, 'a'); const res = await r.claim(reference, SECRET);
  assert.equal(res.status, 200); assert.deepEqual(res.json, { token: SECRET });
  assert.equal(r.sessions[0].hash, await sha256Hex(SECRET)); assert.notEqual(r.sessions[0].hash, SECRET);
  assert.equal((await r.call({ action: 'messages', token: SECRET })).status, 200, 'the chosen secret works as the session');
});
test('C-2 repeating the SAME claim (lost response, browser retry, double tap) is answered ok with the same secret and creates nothing new', async () => {
  const r = rig(); const reference = paid(r, 'a'); await r.claim(reference, SECRET);
  for (let i = 0; i < 3; i++) { const again = await r.claim(reference, SECRET); assert.equal(again.status, 200); assert.deepEqual(again.json, { token: SECRET }); }
  assert.equal(r.sessions.length, 1, 'no second session'); 
});
test('C-2 a DIFFERENT secret for an already claimed donation is still refused (another device cannot take it over)', async () => {
  const r = rig(); const reference = paid(r, 'a'); await r.claim(reference, SECRET);
  const other = await r.claim(reference, 'cd'.repeat(32)); assert.equal(other.status, 409); assert.equal(other.json.status, 'already_claimed');
  assert.equal(r.sessions.length, 1);
});
test('C-2 repeating a claim does NOT revive a revoked session (blocked or pushed out by the device limit)', async () => {
  const r = rig(); const reference = paid(r, 'a'); await r.claim(reference, SECRET);
  r.sessions[0].revoked = true;
  assert.equal((await r.claim(reference, SECRET)).status, 409);
});
test('C-2 a malformed secret is refused with 400 and nothing is stored; a missing secret still gets a server-made one (pages opened before the change)', async () => {
  const r = rig(); const reference = paid(r, 'a');
  for (const bad of ['short', 'G'.repeat(64), 'AB'.repeat(32), 123, null, {}, []]) { const res = await r.call({ action: 'claim', reference, token: bad }); assert.equal(res.status, 400, JSON.stringify(bad)); }
  assert.equal(r.sessions.length, 0);
  const legacy = await r.claim(reference); assert.equal(legacy.status, 200); assert.match(legacy.json.token, /^[0-9a-f]{64}$/); assert.equal(r.sessions.length, 1);
});
test('C-2 the repeat still counts against the claim rate limits (it cannot be used to hammer the endpoint)', async () => {
  const r = rig(); const reference = paid(r, 'a'); await r.claim(reference, SECRET);
  let last = 0; for (let i = 0; i < 14; i++) last = (await r.call({ action: 'claim', reference, token: SECRET }, '9.9.9.9')).status;
  assert.equal(last, 429);
});
