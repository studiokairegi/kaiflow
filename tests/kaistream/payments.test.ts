import test from 'node:test';
import assert from 'node:assert/strict';
import { REF, env, fakePaystack, fakeStore, jreq } from './helpers.ts';
import { makeConfirmHandler, makeDonateHandler, makeWebhookHandler } from '../../supabase/functions/_shared/kaistream/handlers.ts';
import { hmacSha512Hex } from '../../supabase/functions/_shared/kaistream/crypto.ts';
import { PaystackError, parseInitialize, parseVerify } from '../../supabase/functions/_shared/kaistream/paystack.ts';

const ORIGIN = { origin: 'https://donations.studiokairegi.com' };
const SECRET = 'sk_test_unit';

// ------------------------------------------------------------------ donate
test('donate: creates a pending donation with server-decided creator, amount, currency', async () => {
  const f = fakeStore(), p = fakePaystack();
  const res = await makeDonateHandler({ env: env(), store: f.store, slug: 'studiokairegi', paystack: p.api })(jreq('https://x/donate', { ...(await f.body()), slug: 'someone-else', currency: 'USD', creator_id: 'evil', amount: 1, amount_minor: 1 }, ORIGIN));
  assert.equal(res.status, 200);
  const j = await res.json();
  assert.match(j.reference, /^kd_[0-9a-f]{32}$/);
  const row = [...f.donations.values()][0];
  assert.equal(row.amount_minor, 50000); assert.equal(row.currency, 'KES'); assert.equal(row.usd_minor, 500); assert.equal(row.fx_rate, '100'); assert.match(row.fx_quote_id, /^[0-9a-f-]{36}$/); assert.equal(row.creator_id, 'c0c0c0c0-0000-4000-8000-000000000001');
  assert.ok(f.calls.includes('slug:studiokairegi')); assert.ok(!f.calls.includes('slug:someone-else'), 'browser slug must be ignored');
  assert.equal(p.seen[0].amount, 50000); assert.equal(p.seen[0].callback_url, 'https://donations.studiokairegi.com/kaistream/thanks');
});
test('donate: rogue slug in the query string OR body, on GET or POST, never selects a creator', async () => {
  const f = fakeStore(), p = fakePaystack(); const h = makeDonateHandler({ env: env(), store: f.store, slug: 'studiokairegi', paystack: p.api });
  await h(jreq('https://x/donate?slug=evil-q', undefined, ORIGIN));                                   // GET + query
  await h(jreq('https://x/donate?slug=evil-q', { ...(await f.body()), slug: 'evil-b' }, ORIGIN));                // POST + query + body
  await h(jreq('https://x/donate', { ...(await f.body()), slug: 'evil-b2', creator_id: 'evil-id' }, ORIGIN));    // POST + body only
  const slugs = f.calls.filter((c) => c.startsWith('slug:'));
  assert.equal(slugs.length, 3); assert.ok(slugs.every((c) => c === 'slug:studiokairegi'), slugs.join());
  assert.ok([...f.donations.values()].every((d) => d.creator_id === 'c0c0c0c0-0000-4000-8000-000000000001'));
});
test('donate: a missing or malformed quote is rejected before any DB write or Paystack call', async () => {
  const f = fakeStore(), p = fakePaystack(); const h = makeDonateHandler({ env: env(), store: f.store, slug: 'studiokairegi', paystack: p.api });
  for (const bad of [undefined, '', 'nope', 5, null, '00000000-0000-4000-8000-00000000000z']) {
    const res = await h(jreq('https://x/donate', { email: 'a@b.co', quote_id: bad }, ORIGIN));
    assert.equal(res.status, 409, String(bad)); assert.equal((await res.json()).code, 'quote_required');
  }
  assert.equal(f.donations.size, 0); assert.equal(p.seen.length, 0);
});
test('donate: foreign Origin is refused; no wildcard CORS ever', async () => {
  const f = fakeStore(), p = fakePaystack(); const h = makeDonateHandler({ env: env(), store: f.store, slug: 'studiokairegi', paystack: p.api });
  const bad = await h(jreq('https://x/donate', await f.body(), { origin: 'https://evil.example' }));
  assert.equal(bad.status, 403); assert.equal(bad.headers.get('access-control-allow-origin'), null);
  const ok = await h(jreq('https://x/donate', undefined, ORIGIN));
  assert.equal(ok.headers.get('access-control-allow-origin'), ORIGIN.origin);
  const pre = await h(new Request('https://x/donate', { method: 'OPTIONS', headers: { origin: 'https://evil.example' } }));
  assert.equal(pre.status, 403);
});
test('donate: without APP_URL configured, browsers are all refused (fails closed)', async () => {
  const f = fakeStore(), p = fakePaystack();
  const res = await makeDonateHandler({ env: { get: () => undefined }, store: f.store, slug: 'studiokairegi', paystack: p.api })(jreq('https://x/donate', await f.body(), ORIGIN));
  assert.equal(res.status, 403);
});
test('donate: per-IP and per-(IP,email) rate limits; other IPs unaffected (no email lock-out)', async () => {
  const f = fakeStore(), p = fakePaystack(); const h = makeDonateHandler({ env: env(), store: f.store, slug: 'studiokairegi', paystack: p.api });
  const codes: number[] = [];
  for (let i = 0; i < 7; i++) codes.push((await h(jreq('https://x/donate', await f.body(), { ...ORIGIN, 'cf-connecting-ip': '1.1.1.1' }))).status);
  assert.deepEqual(codes.slice(0, 5), [200, 200, 200, 200, 200]); assert.equal(codes[5], 429);
  const other = await h(jreq('https://x/donate', await f.body(), { ...ORIGIN, 'cf-connecting-ip': '2.2.2.2' }));
  assert.equal(other.status, 200, 'same email from another IP must still work');
});
test('donate: rate-limit store outage fails OPEN (donations keep working)', async () => {
  const f = fakeStore({ throwOn: { rateLimit: true } }), p = fakePaystack();
  const res = await makeDonateHandler({ env: env(), store: f.store, slug: 'studiokairegi', paystack: p.api })(jreq('https://x/donate', await f.body(), ORIGIN));
  assert.equal(res.status, 200);
});
test('donate: Paystack init failure marks the donation failed and returns 502', async () => {
  const f = fakeStore(), p = fakePaystack({ init: () => { throw new PaystackError('down', 500, true); } });
  const res = await makeDonateHandler({ env: env(), store: f.store, slug: 'studiokairegi', paystack: p.api })(jreq('https://x/donate', await f.body(), ORIGIN));
  assert.equal(res.status, 502); assert.equal([...f.donations.values()][0].status, 'failed');
});
test('paystack init response validation (url host, reference, access code)', () => {
  const ok = { status: true, data: { authorization_url: 'https://checkout.paystack.com/x', reference: 'r1', access_code: 'abcd1234' } };
  assert.equal(parseInitialize(ok, 'r1').reference, 'r1');
  assert.throws(() => parseInitialize({ ...ok, data: { ...ok.data, authorization_url: 'https://evil.com/x' } }, 'r1'));
  assert.throws(() => parseInitialize({ ...ok, data: { ...ok.data, authorization_url: 'http://checkout.paystack.com/x' } }, 'r1'));
  assert.throws(() => parseInitialize({ ...ok, data: { ...ok.data, authorization_url: 'https://paystack.com.evil.com/' } }, 'r1'));
  assert.throws(() => parseInitialize(ok, 'different'));
  assert.throws(() => parseInitialize({ ...ok, data: { ...ok.data, access_code: '' } }, 'r1'));
  assert.throws(() => parseInitialize({ status: false, message: 'no' }, 'r1'));
});
test('paystack verify response validation', () => {
  assert.equal(parseVerify({ status: true, data: { id: 1, status: 'success', reference: 'r', amount: '5000', currency: 'kes' } }).currency, 'KES');
  assert.throws(() => parseVerify({ status: true, data: { status: 'success', reference: 'r', amount: 'x', currency: 'KES' } }));
  assert.throws(() => parseVerify({ status: true }));
});

// ------------------------------------------------------------------ confirm / settlement
async function seeded(verifyOver: any, storeOpts: any = {}) {
  const f = fakeStore(storeOpts);
  f.donations.set(REF, { id: 'd1', reference: REF, creator_id: 'c', amount_minor: 50000, currency: 'KES', status: 'pending', refunded_minor: 0 });
  const p = fakePaystack({ verify: verifyOver });
  const confirm = (r = REF, ip = '9.9.9.9') => makeConfirmHandler({ env: env(), store: f.store, slug: 's', paystack: p.api })(jreq('https://x/c', { reference: r }, { ...ORIGIN, 'cf-connecting-ip': ip }));
  return { f, p, confirm };
}
const tx = (over: any = {}) => ({ id: 77, status: 'success', reference: REF, amount: 50000, currency: 'KES', fees: 1500, paid_at: '2026-11-01T10:00:00Z', ...over });

test('confirm: successful settlement, verified with Paystack, idempotent', async () => {
  const { f, p, confirm } = await seeded(() => tx());
  assert.equal((await (await confirm()).json()).status, 'succeeded');
  assert.equal((await (await confirm()).json()).status, 'succeeded');
  assert.equal(f.events.filter((e) => e.type === 'donation.succeeded').length, 1, 'exactly one alert event');
  assert.equal(p.seen.filter((x) => x.verify).length, 1, 'second call short-circuits, no second Paystack call');
});
test('confirm: amount mismatch -> needs_review, no success event', async () => {
  const { f, confirm } = await seeded(() => tx({ amount: 100 }));
  assert.equal((await (await confirm()).json()).status, 'needs_review');
  assert.equal(f.donations.get(REF).status, 'needs_review'); assert.equal(f.events.length, 0);
});
test('confirm: currency mismatch -> needs_review', async () => {
  const { f, confirm } = await seeded(() => tx({ currency: 'USD' }));
  assert.equal((await (await confirm()).json()).status, 'needs_review'); assert.equal(f.events.length, 0);
});
test('confirm: reference mismatch from Paystack -> needs_review', async () => {
  const { f, confirm } = await seeded(() => tx({ reference: 'kd_other' }));
  assert.equal((await (await confirm()).json()).status, 'needs_review'); assert.equal(f.events.length, 0);
});
test('confirm: failed and abandoned are RECORDED; pending stays pending', async () => {
  for (const [paystack, expected] of [['failed', 'failed'], ['abandoned', 'abandoned'], ['ongoing', 'pending']] as const) {
    const { f, confirm } = await seeded(() => tx({ status: paystack }));
    assert.equal((await (await confirm()).json()).status, expected);
    assert.equal(f.donations.get(REF).status, expected);
  }
});
test('confirm: an abandoned record can still be settled by a later successful payment', async () => {
  let s = 'abandoned'; const { f, confirm } = await seeded(() => tx({ status: s }));
  await confirm(); assert.equal(f.donations.get(REF).status, 'abandoned');
  s = 'success'; assert.equal((await (await confirm()).json()).status, 'succeeded');
});
test('confirm: DB settlement error is NEVER reported as success (503 + pending)', async () => {
  const { f, confirm } = await seeded(() => tx(), { throwOn: { settleSuccess: true } });
  const res = await confirm(); const j = await res.json();
  assert.equal(res.status, 503); assert.equal(j.status, 'pending'); assert.equal(f.donations.get(REF).status, 'pending'); assert.equal(f.events.length, 0);
});
test('confirm: Paystack outage -> pending 503; 404 from Paystack -> pending', async () => {
  const a = await seeded(() => { throw new PaystackError('down', 503, true); });
  assert.equal((await a.confirm()).status, 503);
  const b = await seeded(() => { throw new PaystackError('Transaction reference not found', 404, false); });
  const r = await b.confirm(); assert.equal((await r.json()).status, 'pending');
});
test('confirm: bad reference format is rejected; unknown reference reported as unknown', async () => {
  const { confirm } = await seeded(() => tx());
  assert.equal((await confirm('not-a-ref')).status, 400);
  assert.equal((await (await confirm('kd_' + 'b'.repeat(32))).json()).status, 'unknown');
});
test('confirm: per-reference rate limit protects Paystack verify', async () => {
  const { confirm } = await seeded(() => tx({ status: 'ongoing' }));
  let last = 0; for (let i = 0; i < 45; i++) last = (await confirm(REF, `5.5.5.${i}`)).status;
  assert.equal(last, 429);
});

// ------------------------------------------------------------------ webhook
async function hook(over: any, body: any, sigOverride?: string) {
  const f = over.f ?? fakeStore(over.storeOpts);
  if (!over.f) f.donations.set(REF, { id: 'd1', reference: REF, creator_id: 'c', amount_minor: 50000, currency: 'KES', status: 'pending', refunded_minor: 0 });
  const p = fakePaystack({ verify: over.verify ?? (() => tx()) });
  const handler = makeWebhookHandler({ store: f.store, paystack: p.api, secret: SECRET });
  const raw = JSON.stringify(body);
  const send = async (b = raw, sig?: string) => handler(new Request('https://x/w', { method: 'POST', body: b, headers: { 'x-paystack-signature': sig ?? sigOverride ?? (await hmacSha512Hex(SECRET, b)) } }));
  return { f, p, send };
}
const charge = { event: 'charge.success', data: { id: 77, reference: REF, amount: 1, currency: 'XXX' } };

test('webhook: signature required (missing / wrong / tampered body)', async () => {
  const { send, f } = await hook({}, charge);
  assert.equal((await send(JSON.stringify(charge), 'deadbeef')).status, 401);
  assert.equal((await send(JSON.stringify(charge), '')).status, 401);
  const sig = await hmacSha512Hex(SECRET, JSON.stringify(charge));
  assert.equal((await send(JSON.stringify({ ...charge, extra: 1 }), sig)).status, 401);
  assert.equal(f.donations.get(REF).status, 'pending');
  assert.equal((await send()).status, 200);
});
test('webhook: charge.success settles using Paystack verify, NOT the webhook body amounts', async () => {
  const { send, f } = await hook({}, charge); // body claims amount 1 XXX; verify says 50000 KES
  assert.equal((await send()).status, 200); assert.equal(f.donations.get(REF).status, 'succeeded');
});
test('webhook: duplicate event processed once; DB claim error is NOT treated as duplicate', async () => {
  const { send, f } = await hook({}, charge);
  assert.equal(await (await send()).text(), 'ok'); assert.equal(await (await send()).text(), 'duplicate');
  assert.equal(f.events.length, 1);
  const broken = await hook({ storeOpts: { throwOn: { claimWebhook: true } } }, charge);
  assert.equal((await broken.send()).status, 500);
});
test('webhook: processing failure releases the claim so the retry succeeds', async () => {
  const f = fakeStore({ throwOn: { settleSuccess: 1 } });
  f.donations.set(REF, { id: 'd1', reference: REF, creator_id: 'c', amount_minor: 50000, currency: 'KES', status: 'pending', refunded_minor: 0 });
  const { send } = await hook({ f }, charge);
  assert.equal((await send()).status, 500);
  assert.equal(f.donations.get(REF).status, 'pending');
  assert.equal((await send()).status, 200); assert.equal(f.donations.get(REF).status, 'succeeded');
});
test('webhook: charge.success while Paystack still says pending is retried, not swallowed', async () => {
  const { send } = await hook({ verify: () => tx({ status: 'ongoing' }) }, charge);
  assert.equal((await send()).status, 500);
});
test('webhook: events for foreign references and other event types are ignored with 200', async () => {
  const { send, f } = await hook({}, { event: 'charge.success', data: { id: 1, reference: 'someone-elses' } });
  assert.equal(await (await send()).text(), 'ignored'); assert.equal(f.hooks.size, 0);
  const o = await hook({}, { event: 'transfer.success', data: { reference: REF } }); assert.equal(await (await o.send()).text(), 'ignored');
});
const refund = (amount: any, over: any = {}) => ({ event: 'refund.processed', data: { transaction_reference: REF, refund_reference: 'rf1', amount, currency: 'KES', ...over } });
test('refund: full refund after success marks refunded + one refund event', async () => {
  const { send, f } = await hook({}, refund(50000)); await send();
  assert.equal(f.donations.get(REF).status, 'refunded'); assert.equal(f.events.filter((e) => e.type === 'donation.refunded').length, 1);
});
test('refund: partial refund does NOT mark the donation refunded; a second one completes it', async () => {
  const f = fakeStore(); f.donations.set(REF, { id: 'd1', reference: REF, creator_id: 'c', amount_minor: 50000, currency: 'KES', status: 'pending', refunded_minor: 0 });
  await (await hook({ f }, refund(20000, { refund_reference: 'a' }))).send();
  assert.equal(f.donations.get(REF).status, 'succeeded'); assert.equal(f.donations.get(REF).refunded_minor, 20000);
  await (await hook({ f }, refund(30000, { refund_reference: 'b' }))).send();
  assert.equal(f.donations.get(REF).status, 'refunded');
});
test('refund: cannot overwrite a pending/failed donation that never succeeded', async () => {
  const f = fakeStore(); f.donations.set(REF, { id: 'd1', reference: REF, creator_id: 'c', amount_minor: 50000, currency: 'KES', status: 'pending', refunded_minor: 0 });
  const { send } = await hook({ f, verify: () => tx({ status: 'ongoing' }) }, refund(50000));
  await send(); assert.equal(f.donations.get(REF).status, 'pending');
});
test('refund: currency mismatch and unknown reference never change anything', async () => {
  const a = await hook({}, refund(50000, { currency: 'USD' })); await a.send(); assert.equal(a.f.donations.get(REF).status, 'succeeded');
  const b = await hook({}, refund(50000, { transaction_reference: 'kd_' + 'c'.repeat(32) })); assert.equal((await b.send()).status, 200);
});
test('refund: duplicate refund event is a no-op', async () => {
  const { send, f } = await hook({}, refund(50000)); await send(); await send();
  assert.equal(f.events.filter((e) => e.type === 'donation.refunded').length, 1);
});
