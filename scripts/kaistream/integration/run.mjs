// Integration suite for the Deno wiring (lib.ts, store.ts, each index.ts) against a REAL local Supabase stack.
//   supabase start
//   supabase functions serve --env-file supabase/functions/.env.integration      (copy .env.integration.example first)
//   SUPABASE_URL=http://127.0.0.1:54321 ANON_KEY=... SERVICE_ROLE_KEY=... node scripts/integration/run.mjs
// (`supabase status -o env` prints the two keys.) Paystack is replaced by scripts/integration/mock-paystack.mjs, started here.
// First executed in the Phase F audit against a stand-in stack (see docs/AUDIT_PHASE_F.md); not yet against a real Supabase. Scenarios run in order and share state; run against a LOCAL stack only.
import test, { before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { startMockPaystack } from './mock-paystack.mjs';
import { chargeSuccess, donationBody, quoteBody, randomKey, refundProcessed, REF_RE, sha256Hex, signedWebhook } from './requests.mjs';

const need = (k) => { const v = process.env[k]; if (!v) { console.error(`missing ${k}; see the header of scripts/integration/run.mjs`); process.exit(2); } return v; };
const URL_ = process.env.SUPABASE_URL ?? 'http://127.0.0.1:54321';
if (!/^http:\/\/(127\.0\.0\.1|localhost)[:/]/.test(URL_)) { console.error('refusing to run against a non-local Supabase URL: this suite creates users and donations'); process.exit(2); }
const ANON = need('ANON_KEY'), SERVICE = need('SERVICE_ROLE_KEY');
const PAYSTACK_SECRET = process.env.PAYSTACK_TEST_SECRET_KEY ?? 'sk_test_integrationnotreal123';   // must equal the function's PAYSTACK_SECRET_KEY
const APP_ORIGIN = process.env.APP_URL ?? 'http://localhost:5173';                           // must equal the function's APP_URL
const EXT_ORIGIN = process.env.EXTENSION_ORIGIN ?? 'chrome-extension://abcdefghijklmnopabcdefghijklmnop'; // must be in EXTENSION_ORIGINS
const CRON_SECRET = process.env.CRON_SECRET ?? 'integration-cron-secret';
const OWNER_EMAIL = 'owner-integration@example.com', OWNER_PASSWORD = 'Integration-only-Passw0rd!';

// node:http on purpose: fetch() may refuse to let a script set Origin / Host, and these tests need to.
function call(url, { method = 'GET', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const u = new globalThis.URL(url); const payload = body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body);
    const req = http.request({ hostname: u.hostname, port: u.port, path: u.pathname + u.search, method,
      headers: { ...(payload !== undefined ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {}), ...headers } }, (res) => {
      let t = ''; res.on('data', (c) => { t += c; });
      res.on('end', () => { let json = null; try { json = JSON.parse(t); } catch { /* text */ } resolve({ status: res.statusCode, text: t, json, headers: res.headers }); });
    });
    req.on('error', reject); if (payload !== undefined) req.write(payload); req.end();
  });
}
const fn = (name, o = {}) => call(`${URL_}/functions/v1/kaistream-${name}${o.query ?? ''}`, { method: o.method ?? 'POST', body: o.body, headers: { apikey: ANON, Authorization: `Bearer ${o.jwt ?? ANON}`, ...(o.origin === null ? {} : { Origin: o.origin ?? APP_ORIGIN }), ...(o.headers ?? {}) } });
// A donation is made from a quote the server priced: ask for one ($5 = KES 500 at the mock's 1 USD = 100 KES), then confirm it.
const quoteFor = async (usd = 5) => { const q = await fn('donate', { query: '?action=quote', body: quoteBody(usd) }); assert.equal(q.status, 200, q.text); return q.json.quote; };
const donateBody = async (over = {}, usd = 5) => donationBody((await quoteFor(usd)).quote_id, over);
const rest = (path, o = {}) => call(`${URL_}/rest/v1/${path}`, { method: o.method ?? 'GET', body: o.body, headers: { apikey: SERVICE, Authorization: `Bearer ${SERVICE}`, Prefer: 'return=representation', 'Accept-Profile': 'kaistream', 'Content-Profile': 'kaistream', ...(o.headers ?? {}) } });   // tables and RPCs live in schema kaistream
const rpc = (name, args = {}, jwt) => call(`${URL_}/rest/v1/rpc/${name}`, { method: 'POST', body: args, headers: { apikey: ANON, Authorization: `Bearer ${jwt}` } });
const donationRow = async (ref) => (await rest(`donations?reference=eq.${ref}&select=id,status,amount_minor,fee_minor,channel,refunded_minor,review_note,creator_id`)).json?.[0];
const eventsFor = async (donationId) => (await rest(`donation_events?donation_id=eq.${donationId}&select=id,type,payload,hidden_at`)).json;

let mock, ownerJwt;
const S = {}; // shared state across scenarios

before(async () => {
  mock = await startMockPaystack({ port: Number(process.env.MOCK_PORT ?? 4010) });
  // owner user (idempotent), linked to the single creator row
  const created = await call(`${URL_}/auth/v1/admin/users`, { method: 'POST', body: { email: OWNER_EMAIL, password: OWNER_PASSWORD, email_confirm: true }, headers: { apikey: SERVICE, Authorization: `Bearer ${SERVICE}` } });
  assert.ok([200, 201, 422].includes(created.status), `could not create the owner user: ${created.text}`);
  const login = await call(`${URL_}/auth/v1/token?grant_type=password`, { method: 'POST', body: { email: OWNER_EMAIL, password: OWNER_PASSWORD }, headers: { apikey: ANON } });
  assert.equal(login.status, 200, login.text); ownerJwt = login.json.access_token;
  const me = await call(`${URL_}/auth/v1/user`, { headers: { apikey: ANON, Authorization: `Bearer ${ownerJwt}` } });
  const link = await rest('creators?slug=eq.studiokairegi', { method: 'PATCH', body: { owner_user_id: me.json.id } });
  assert.equal(link.status, 200, 'link owner: ' + link.text);
});
after(async () => { await mock?.close(); });
// Each scenario donates a few times; the limiter (10 donate attempts / 10 min / IP) must not fire except in the scenario that tests it.
beforeEach(async () => { await rest('rate_limits?key=not.is.null', { method: 'DELETE' }); });

// ============================================================================================================= donate
test('donate GET: public profile, no secrets, origin allow-list enforced', async () => {
  const ok = await fn('donate', { method: 'GET' });
  assert.equal(ok.status, 200, ok.text);
  assert.equal(ok.json.currency, 'KES');
  assert.ok(ok.json.min_amount_minor > 0);
  assert.deepEqual(ok.json.usd_presets_minor, [200, 500, 1000, 2500], 'presets are $2 / $5 / $10 / $25');
  for (const leak of ['owner_user_id', 'overlay_token', 'email', 'refresh_token', 'creator_id']) assert.ok(!ok.text.includes(leak), `profile leaks ${leak}`);
  assert.equal(ok.headers['access-control-allow-origin'], APP_ORIGIN);
  assert.equal((await fn('donate', { method: 'GET', origin: 'https://evil.example' })).status, 403, 'a foreign origin is refused');
  const pre = await fn('donate', { method: 'OPTIONS' });
  assert.equal(pre.status, 204); assert.equal(pre.headers['access-control-allow-origin'], APP_ORIGIN);
  assert.equal((await fn('donate', { method: 'GET', query: '?link=does-not-exist' })).status, 404);
});

test('donate POST: validation, then a pending donation row and a Paystack checkout started with the secret key', async () => {
  assert.equal((await fn('donate', { query: '?action=quote', body: quoteBody(0.5) })).status, 400, 'below $1 is not quoted');
  assert.equal((await fn('donate', { body: donationBody('not-a-quote') })).status, 409, 'a donation needs a quote the server made');
  assert.equal((await fn('donate', { body: await donateBody({ email: 'not-an-email' }) })).status, 400);
  assert.equal((await fn('donate', { body: await donateBody({ link: 'nope-nope' }) })).status, 404);
  assert.equal((await fn('donate', { body: JSON.stringify({ x: 'y'.repeat(9000) }) })).status, 413);
  assert.equal((await fn('donate', { body: await donateBody({ creator_id: 'evil', slug: 'someone-else', currency: 'USD', amount: 1, amount_minor: 1 }) })).status, 200, 'hostile extra fields are ignored, not trusted');
  const email = 'primary-donor@example.com';
  const r = await fn('donate', { body: await donateBody({ email, message: 'Great stream' }) });
  assert.equal(r.status, 200, r.text);
  assert.match(r.json.reference, REF_RE); assert.match(r.json.url, /^https:\/\/checkout\.paystack\.com\//);
  S.ref = r.json.reference;
  const row = await donationRow(S.ref);
  assert.deepEqual([row.status, row.amount_minor, row.usd_minor], ['pending', 50000, 500]);   // charged KES 500 for the $5 the donor confirmed
  assert.equal(Number(row.fx_rate), 100);
  assert.ok(mock.calls.some((c) => c.url === '/transaction/initialize' && c.auth === `Bearer ${PAYSTACK_SECRET}`), 'the function called Paystack with its secret key');
  assert.equal(mock.inits.get(S.ref).amount, 50000);
  assert.equal(mock.inits.get(S.ref).callback_url, `${APP_ORIGIN}/kaistream/thanks`);
});

test('quote: priced by the server, held 15 minutes, spendable once; the browser cannot change the price', async () => {
  const q = await quoteFor(10);
  assert.deepEqual([q.usd_minor, q.kes_minor, q.currency], [1000, 100000, 'KES']);
  assert.ok(new Date(q.expires_at).getTime() - Date.now() > 14 * 60000);
  const first = await fn('donate', { body: donationBody(q.quote_id, { amount: 1, amount_minor: 1, currency: 'USD' }) });
  assert.equal(first.status, 200, first.text);
  assert.equal(mock.inits.get(first.json.reference).amount, 100000, 'Paystack was asked for the QUOTED KES amount');
  const again = await fn('donate', { body: donationBody(q.quote_id, { email: 'second@example.com' }) });
  assert.equal(again.status, 409); assert.equal(again.json.code, 'quote_used');
});

test('donate POST: when Paystack is down the donor sees a clean 502 and the donation is marked failed (not left pending)', async () => {
  mock.failInitialize(true);
  const r = await fn('donate', { body: await donateBody() });
  mock.failInitialize(false);
  assert.equal(r.status, 502, r.text);
  const failed = await rest('donations?status=eq.failed&select=reference&order=created_at.desc&limit=1');
  assert.equal(failed.json.length, 1, 'a failed donation row exists');
});

// ============================================================================================================== confirm
test('donation-confirm: the browser is never trusted: an unpaid donation is not settled, a verified one is, and repeating is harmless', async () => {
  assert.equal((await fn('donation-confirm', { body: { reference: 'not-a-reference' } })).status, 400);
  mock.setVerify(S.ref, { status: 'abandoned' });
  const first = await fn('donation-confirm', { body: { reference: S.ref } });
  assert.equal(first.status, 200, first.text); assert.notEqual(first.json.status, 'succeeded', 'an abandoned payment must not succeed');
  mock.clearVerify(S.ref);
  const ok = await fn('donation-confirm', { body: { reference: S.ref } });
  assert.equal(ok.json.status, 'succeeded', ok.text);
  const row = await donationRow(S.ref); S.donationId = row.id;
  assert.deepEqual([row.status, row.fee_minor, row.channel], ['succeeded', 1500, 'card'], 'status, fee and payment channel stored from the verified payment');
  assert.equal((await fn('donation-confirm', { body: { reference: S.ref } })).json.status, 'succeeded');
  const events = await eventsFor(S.donationId);
  assert.equal(events.filter((e) => e.type === 'donation.succeeded').length, 1, 'exactly one overlay event, however many confirms');
  assert.equal(events[0].payload.message, 'Great stream');
});

// ============================================================================================================== webhook
async function newDonation(over = {}) {
  const { amount, ...rest } = over; const r = await fn('donate', { body: await donateBody(rest, amount ? amount / 100 : 5) }); assert.equal(r.status, 200, r.text); return r.json.reference;
}
const hook = (evt, o = {}) => { const s = signedWebhook(PAYSTACK_SECRET, evt, o); return call(`${URL_}/functions/v1/paystack-webhook`, { method: 'POST', body: s.raw, headers: { 'x-paystack-signature': s.signature, apikey: ANON } }); };

test('paystack-webhook: signature is mandatory, a valid success settles once, a duplicate delivery is a no-op, foreign references are ignored', async () => {
  const ref = await newDonation({ amount: 300 });
  const evt = chargeSuccess({ id: 900001, reference: ref, amount: 30000 });
  assert.equal((await hook(evt, { tamper: true })).status, 401);
  assert.equal((await call(`${URL_}/functions/v1/paystack-webhook`, { method: 'POST', body: JSON.stringify(evt), headers: { apikey: ANON } })).status, 401, 'missing signature');
  const a = await hook(evt); assert.equal(a.status, 200, a.text);
  assert.equal((await donationRow(ref)).status, 'succeeded');
  const b = await hook(evt); assert.equal(b.text, 'duplicate');
  const events = await eventsFor((await donationRow(ref)).id);
  assert.equal(events.filter((e) => e.type === 'donation.succeeded').length, 1);
  // A reference that is not kd_* is KairFlow Payments' business: Kaistream must not settle anything for it.
  const foreign = await hook(chargeSuccess({ id: 1, reference: 'someone-elses-ref', amount: 100 })); assert.ok(foreign.status < 500, foreign.text);
  assert.equal((await rest('donations?select=id&reference=eq.someone-elses-ref')).json.length, 0);
  S.refundRef = ref;
});

test('paystack-webhook: Paystack reporting a different amount parks the donation for review and shows nothing on stream', async () => {
  const ref = await newDonation({ amount: 400 });
  mock.setVerify(ref, { amount: 10000 });   // Paystack says 100.00 was paid, 400.00 was expected
  assert.equal((await hook(chargeSuccess({ id: 900002, reference: ref, amount: 40000 }))).status, 200);
  const row = await donationRow(ref);
  assert.equal(row.status, 'needs_review'); assert.match(row.review_note ?? '', /10000 KES.*40000 KES/);
  assert.equal((await eventsFor(row.id)).length, 0, 'no alert for a payment that did not match');
});

test('paystack-webhook: a Paystack outage releases the claim, and the retry then succeeds (the state machine, end to end)', async () => {
  const ref = await newDonation({ amount: 350 });
  mock.setVerify(ref, { httpStatus: 500 });
  const evt = chargeSuccess({ id: 900003, reference: ref, amount: 35000 });
  const first = await hook(evt);
  assert.equal(first.status, 500, 'a failed attempt must ask Paystack to retry');
  assert.equal((await donationRow(ref)).status, 'pending');
  mock.clearVerify(ref);
  const retry = await hook(evt);
  assert.equal(retry.status, 200, 'the retry is processed, not treated as a duplicate: ' + retry.text);
  assert.equal((await donationRow(ref)).status, 'succeeded');
});

test('paystack-webhook: partial then full refund update the donation and emit one refund event', async () => {
  const row = await donationRow(S.refundRef); assert.equal(row.amount_minor, 30000);
  assert.equal((await hook(refundProcessed({ refundRef: 'rf-int-1', reference: S.refundRef, amount: 10000 }))).status, 200);
  let r = await donationRow(S.refundRef); assert.deepEqual([r.status, r.refunded_minor], ['succeeded', 10000]);
  assert.equal((await hook(refundProcessed({ refundRef: 'rf-int-2', reference: S.refundRef, amount: 20000 }))).status, 200);
  r = await donationRow(S.refundRef); assert.deepEqual([r.status, r.refunded_minor], ['refunded', 30000]);
  assert.equal((await eventsFor(row.id)).filter((e) => e.type === 'donation.refunded').length, 1);
});

// ================================================================================================================ owner
test('owner session: dashboard RPCs work for the owner and an unauthenticated caller gets nothing', async () => {
  const ov = await rpc('dashboard_overview', { p_tz: 'UTC' }, ownerJwt);
  assert.equal(ov.status, 200, ov.text); assert.ok(ov.json.gross_minor >= 50000 && ov.json.count >= 1);
  const anon = await rpc('dashboard_overview', {}, ANON);
  assert.ok([401, 403, 404].includes(anon.status), 'anon must not run owner functions, got ' + anon.status);
  const direct = await call(`${URL_}/rest/v1/webhook_events?select=*`, { headers: { apikey: ANON, Authorization: `Bearer ${ownerJwt}`, 'Accept-Profile': 'kaistream' } });
  assert.ok([401, 403, 404].includes(direct.status), 'the owner cannot read webhook_events directly, got ' + direct.status);
  const settle = await rpc('settle_donation_success', { p_reference: S.ref, p_tx_id: 'x', p_fee_minor: 0, p_paid_at: new Date().toISOString(), p_amount_minor: 1, p_currency: 'KES' }, ownerJwt);
  assert.ok([401, 403, 404].includes(settle.status), 'the owner cannot call settlement, got ' + settle.status);
  assert.ok(!settle.text.includes('succeeded') && !settle.text.includes('already'), 'and it returned no settlement result');
});

// ================================================================================================================ overlay
test('overlay-feed: token is the credential; events carry no email; hide + replay never resurrects hidden text; panel view works', async () => {
  // a fresh settled donation, so this scenario does not depend on how long the earlier ones took (the feed only serves the last 60 s)
  const fresh = await newDonation({ amount: 600, message: 'Overlay check message', email: 'overlay-donor@example.com' });
  assert.equal((await fn('donation-confirm', { body: { reference: fresh } })).json.status, 'succeeded');
  const rot = await rpc('rotate_overlay_token', {}, ownerJwt); assert.equal(rot.status, 200, rot.text);
  const token = rot.json; assert.match(token, /^[0-9a-f]{48}$/);
  assert.equal((await fn('overlay-feed', { method: 'GET', query: '?token=' + 'f'.repeat(48), origin: null })).status, 401, 'wrong token');
  assert.equal((await fn('overlay-feed', { method: 'GET', query: '?token=short', origin: null })).status, 401, 'malformed token');
  const feed = await fn('overlay-feed', { method: 'GET', query: `?token=${token}&since=0`, origin: null });
  assert.equal(feed.status, 200, feed.text);
  assert.ok(feed.json.events.length >= 1, 'the settled donations produce alerts');
  assert.ok(!feed.text.includes('@example.com'), 'no email address ever reaches the overlay');
  const mine = feed.json.events.find((e) => e.payload?.message === 'Overlay check message'); assert.ok(mine, 'the fresh donation alert carries its message');
  S.overlayToken = token; S.cursor = feed.json.cursor;
  // hide the message, replay it: the replay must arrive with its text removed
  assert.ok([200, 204].includes((await rpc('kair_chat_set_hidden', { p_event_id: mine.id, p_hidden: true }, ownerJwt)).status));
  assert.equal((await rpc('replay_event', { p_event_id: mine.id }, ownerJwt)).json, true);
  const after = await fn('overlay-feed', { method: 'GET', query: `?token=${token}&since=${S.cursor}`, origin: null });
  const replay = after.json.events.find((e) => e.payload?.replay === true);
  assert.ok(replay, 'the replay is delivered'); assert.equal(replay.payload.message, null, 'hidden text is removed from the replay');
  assert.equal(replay.payload.name, mine.payload.name, 'the alert itself still shows');
  const panel = await fn('overlay-feed', { method: 'GET', query: `?token=${token}&view=panel`, origin: null });
  assert.equal(panel.status, 200); assert.ok(!panel.text.includes('@example.com'));
  const status = await rpc('overlay_status', {}, ownerJwt);
  assert.deepEqual([status.json.url_generated, typeof status.json.last_seen, typeof status.json.last_event_at], [true, 'string', 'string'], 'the feed recorded a heartbeat and a delivery');
});

// =============================================================================================================== supporter
test('supporter-chat: a verified donation opens exactly one private session; messages round-trip to the owner inbox and back', async () => {
  const pending = await newDonation({ email: 'pending-chat@example.com' });
  const refused = await fn('supporter-chat', { body: { action: 'claim', reference: pending } });
  assert.equal(refused.status, 403, 'an unpaid donation cannot open messaging');
  assert.equal((await fn('supporter-chat', { body: { action: 'claim', reference: 'kd_' + '0'.repeat(32) } })).status, 404);
  // The browser chooses the session secret (migration 20261117), so a repeated claim can be recognised.
  const secret = sha256Hex(randomKey());
  const claim = await fn('supporter-chat', { body: { action: 'claim', reference: S.ref, token: secret } });
  assert.equal(claim.status, 200, claim.text); assert.equal(claim.json.token, secret); S.supporterToken = claim.json.token;
  const repeat = await fn('supporter-chat', { body: { action: 'claim', reference: S.ref, token: secret } });
  assert.equal(repeat.status, 200, 'repeating the SAME claim (lost answer, retry, double tap) is answered ok: ' + repeat.text); assert.equal(repeat.json.token, secret);
  const other = await fn('supporter-chat', { body: { action: 'claim', reference: S.ref, token: sha256Hex(randomKey()) } });
  assert.equal(other.status, 409, 'a DIFFERENT secret (another device) cannot take over an already claimed donation');
  const legacy = await fn('supporter-chat', { body: { action: 'claim', reference: S.ref } });
  assert.equal(legacy.status, 409, 'a page that sends no secret gets a server-made one, which is also a different secret');
  assert.equal((await fn('supporter-chat', { body: { action: 'claim', reference: S.ref, token: 'short' } })).status, 400, 'a malformed secret is refused');
  assert.equal((await fn('supporter-chat', { body: { action: 'messages', token: 'f'.repeat(64) } })).status, 401, 'a made-up session is refused');
  const key = randomKey();
  const sent = await fn('supporter-chat', { body: { action: 'send', token: S.supporterToken, body: 'Hello from the integration run', client_key: key } });
  assert.equal(sent.status, 200, sent.text); assert.equal(sent.json.duplicate, false);
  assert.equal((await fn('supporter-chat', { body: { action: 'send', token: S.supporterToken, body: 'Hello from the integration run', client_key: key } })).json.duplicate, true, 'a retried send is not stored twice');
  const mine = await fn('supporter-chat', { body: { action: 'messages', token: S.supporterToken } });
  assert.equal(mine.json.messages.length, 1);
  const inbox = await rpc('creator_list_conversations', {}, ownerJwt);
  assert.ok(inbox.json.length >= 1); S.conversationId = inbox.json[0].id;
  assert.ok(inbox.json[0].unread >= 1, 'the creator sees an unread message');
  const reply = await rpc('creator_send_message', { p_conversation_id: S.conversationId, p_body: 'Thank you!', p_client_key: randomKey() }, ownerJwt);
  assert.equal(reply.json.status, 'ok', reply.text);
  const afterReply = await fn('supporter-chat', { body: { action: 'messages', token: S.supporterToken } });
  assert.deepEqual(afterReply.json.messages.map((m) => m.sender), ['supporter', 'creator']);
  const ov = await fn('overlay-feed', { method: 'GET', query: `?token=${S.overlayToken}&since=0`, origin: null });
  assert.ok(!ov.text.includes('Hello from the integration run'), 'private messages never reach the overlay');
});

// ============================================================================================================== extension
test('extension-api: pairing code to device token, status, poll with at-least-once acknowledgement, refusal of foreign origins, logout', async () => {
  const pair = await rpc('create_extension_pairing', {}, ownerJwt); assert.equal(pair.status, 200, pair.text);
  const ext = (body, origin = EXT_ORIGIN) => fn('extension-api', { body, origin });
  assert.equal((await ext({ action: 'pair', code: pair.json.code }, 'https://evil.example')).status, 403, 'a foreign origin cannot pair');
  assert.equal((await ext({ action: 'pair', code: 'AAAAA-AAAAA' })).status, 401, 'a wrong code');
  const paired = await ext({ action: 'pair', code: pair.json.code, name: 'Integration Chrome' });
  assert.equal(paired.status, 200, paired.text); const token = paired.json.token; assert.match(token, /^[0-9a-f]{64}$/);
  assert.equal((await ext({ action: 'pair', code: pair.json.code })).status, 401, 'a pairing code works once');
  assert.equal((await ext({ action: 'status', token })).status, 200);
  assert.equal((await ext({ action: 'status', token: 'e'.repeat(64) })).status, 401);
  // a NEW supporter message after pairing is announced exactly until it is acknowledged
  await fn('supporter-chat', { body: { action: 'send', token: S.supporterToken, body: 'Second message for the extension', client_key: randomKey() } });
  // Phase E audit E-1: an event is held back until it is more than 5 s old, so a cursor can never pass a transaction that is still open
  const early = await ext({ action: 'poll', token }); assert.equal(early.status, 200, early.text);
  assert.equal(early.json.events.length, 0, 'a message younger than 5 s is not delivered yet');
  const aged = await rest('notification_events?kind=eq.supporter_message', { method: 'PATCH', body: { created_at: new Date(Date.now() - 60_000).toISOString() } });
  assert.equal(aged.status, 200, aged.text);
  const poll1 = await ext({ action: 'poll', token }); assert.equal(poll1.status, 200, poll1.text);
  assert.ok(poll1.json.events?.length >= 1, 'the new message is announced once it has aged');
  assert.ok(!poll1.text.includes('@example.com'), 'no email addresses reach the extension');
  const again = await ext({ action: 'poll', token }); assert.equal(again.json.events.length, poll1.json.events.length, 'not acknowledged yet: offered again');
  const last = Math.max(...poll1.json.events.map((e) => Number(e.id)));
  assert.equal((await ext({ action: 'ack', token, event_id: last })).status, 200);
  // Phase E audit E-5, through the real wiring: the extension's search cannot be used to find an email address; name search still works
  const byEmail = await ext({ action: 'conversations', token, search: 'primary-donor' }); assert.equal(byEmail.status, 200, byEmail.text);
  assert.equal(byEmail.json.items.length, 0, 'searching an email fragment finds nothing in the extension');
  assert.ok((await ext({ action: 'conversations', token, search: 'E2E' })).json.items.length >= 1, 'searching the supporter name still works');
  assert.ok(!(await ext({ action: 'conversations', token })).text.includes('primary-donor'), 'no email in the list');
  const ownerByEmail = await rpc('creator_list_conversations', { p_search: 'primary-donor' }, ownerJwt);
  assert.ok(ownerByEmail.json.length >= 1, 'the owner dashboard search by email is unchanged');
  assert.equal((await ext({ action: 'poll', token })).json.events.length, 0, 'acknowledged: gone');
  assert.equal((await ext({ action: 'logout', token })).status, 200);
  assert.equal((await ext({ action: 'status', token })).status, 401, 'a signed-out device is refused at once');
});

// ========================================================================================================== cron endpoints
test('cron-style and owner-only functions refuse callers without their credential', async () => {
  for (const name of ['push-dispatch', 'youtube-poll']) {
    const none = await fn(name, { origin: null });
    assert.ok([401, 403].includes(none.status), `${name} without secret -> ${none.status}`);
    const wrong = await fn(name, { origin: null, headers: { 'x-cron-secret': 'wrong' } });
    assert.ok([401, 403].includes(wrong.status), `${name} with wrong secret -> ${wrong.status}`);
  }
  const yt = await fn('youtube', { origin: null }); // verify_jwt = true: the anon key is not a user session
  assert.ok([401, 403].includes(yt.status), `youtube with the anon key -> ${yt.status}`);
  const cb = await fn('youtube-callback', { method: 'GET', origin: null, query: '?code=x&state=forged' });
  assert.ok(cb.status < 500 && !/refresh_token/.test(cb.text), `youtube-callback with a forged state must be refused cleanly, got ${cb.status}`);
});

// ========================================================================================================= rate limiting
test('rate limiting: repeated quote attempts from one address are eventually refused with 429 (runs last: it exhausts the limiter)', async () => {
  let got429 = false;
  for (let i = 0; i < 80 && !got429; i++) got429 = (await fn('donate', { query: '?action=quote', body: quoteBody(5) })).status === 429;
  assert.ok(got429, 'no 429 after 80 rapid quote requests');
});
