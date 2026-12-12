import test from 'node:test';
import assert from 'node:assert/strict';
import { env, fakePaystack, fakeStore, jreq } from './helpers.ts';
import { makeDonateHandler, makeWebhookHandler } from '../../supabase/functions/_shared/kaistream/handlers.ts';
import { paystackClient } from '../../supabase/functions/_shared/kaistream/paystack.ts';
import { chargeSuccess, donationBody, quoteBody, randomKey, refundProcessed, REF_RE, signedWebhook } from '../../scripts/kaistream/integration/requests.mjs';
import { startMockPaystack } from '../../scripts/kaistream/integration/mock-paystack.mjs';

// The integration runner (scripts/integration/run.mjs) needs a live Supabase stack and has not been executed. What CAN be checked here:
// (1) the requests it builds are accepted by the real handlers, (2) the mock speaks what the real Paystack client parses.
const SECRET = 'sk_test_unit';
const ORIGIN = { origin: 'https://donations.studiokairegi.com' };

test('donationBody() is accepted by the real donate handler and a hostile body is not', async () => {
  const f = fakeStore(), p = fakePaystack();
  const h = makeDonateHandler({ env: env(), store: f.store, slug: 'studiokairegi', paystack: p.api });
  const quote = await h(jreq('https://x.test/donate?action=quote', quoteBody(5), ORIGIN));
  assert.equal(quote.status, 200);
  const ok = await h(jreq('https://x.test/donate', donationBody((await quote.json()).quote.quote_id), ORIGIN));
  assert.equal(ok.status, 200);
  assert.match((await ok.json()).reference, REF_RE);
  assert.equal((await h(jreq('https://x.test/donate?action=quote', quoteBody(0.5), ORIGIN))).status, 400, 'below $1 is not quoted');
  assert.equal((await h(jreq('https://x.test/donate', donationBody('not-a-quote'), ORIGIN))).status, 409);
});

test('signedWebhook() settles a real donation when intact, and is refused when tampered with or signed with another key', async () => {
  const f = fakeStore();
  const donate = makeDonateHandler({ env: env(), store: f.store, slug: 'studiokairegi', paystack: fakePaystack().api });
  const { reference } = await (await donate(jreq('https://x.test/donate', donationBody((await f.store.createQuote(500)).quote_id), ORIGIN))).json();
  const p = fakePaystack({ verify: (ref: string) => ({ id: 77, status: 'success', reference: ref, amount: 50000, currency: 'KES', fees: 1500, paid_at: null, channel: 'card' }) });
  const hook = makeWebhookHandler({ store: f.store, paystack: p.api, secret: SECRET });
  const send = (s: { raw: string; signature: string }) => hook(new Request('https://x.test/hook', { method: 'POST', body: s.raw, headers: { 'x-paystack-signature': s.signature } }));
  const evt = chargeSuccess({ id: 77, reference, amount: 50000 });
  assert.equal((await send(signedWebhook(SECRET, evt, { tamper: true }))).status, 401);
  assert.equal((await send(signedWebhook('sk_test_other', evt))).status, 401);
  assert.equal((await send(signedWebhook(SECRET, evt))).status, 200);
  assert.equal([...f.donations.values()][0].status, 'succeeded');
  assert.equal(await (await send(signedWebhook(SECRET, evt))).text(), 'duplicate', 'the same event is a duplicate');
  assert.equal((await send(signedWebhook(SECRET, refundProcessed({ refundRef: 'rf1', reference, amount: 20000 })))).status, 200);
  assert.equal([...f.donations.values()][0].refunded_minor, 20000, 'the builder uses field names the handler understands');
});

test('randomKey() satisfies the client_key format used by supporter-chat and extension-api', () => {
  for (let i = 0; i < 20; i++) assert.match(randomKey(), /^[A-Za-z0-9_-]{8,64}$/);
});

test('the mock Paystack works with the real client: initialize, verify, scripted amount, scripted outage, missing reference, bad key', async () => {
  const mock = await startMockPaystack({ port: 0, host: '127.0.0.1' });
  try {
    const c = paystackClient('sk_test_x', `http://127.0.0.1:${mock.port}`);
    const ref = 'kd_' + 'b'.repeat(32);
    const init = await c.initialize({ email: 'a@b.co', amount: 50000, currency: 'KES', reference: ref, callback_url: 'https://x.test/thanks', metadata: {} } as never);
    assert.match(init.authorization_url, /^https:\/\/checkout\.paystack\.com\/mock-/);
    const v = await c.verify(ref);
    assert.deepEqual([v.status, v.amount, v.currency, v.channel, v.fees], ['success', 50000, 'KES', 'card', 1500]);
    mock.setVerify(ref, { amount: 40000, status: 'abandoned' });
    const w = await c.verify(ref);
    assert.deepEqual([w.status, w.amount], ['abandoned', 40000]);
    mock.setVerify(ref, { httpStatus: 500 });
    await assert.rejects(() => c.verify(ref), (e: any) => e.name === 'PaystackError' && e.transient === true);
    mock.clearVerify(ref);
    assert.equal((await c.verify(ref)).status, 'success', 'clearing the script restores normal behaviour');
    await assert.rejects(() => c.verify('kd_' + 'c'.repeat(32)), (e: any) => e.httpStatus === 404);
    await assert.rejects(() => paystackClient('not_a_key', `http://127.0.0.1:${mock.port}`).verify(ref), (e: any) => e.httpStatus === 401);
    mock.failInitialize(true);
    await assert.rejects(() => c.initialize({ email: 'a@b.co', amount: 1, currency: 'KES', reference: ref, callback_url: 'x', metadata: {} } as never));
  } finally { await mock.close(); }
});
