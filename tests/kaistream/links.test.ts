import test from 'node:test';
import assert from 'node:assert/strict';
import { REF, baseCreator, env, fakePaystack, fakeStore, jreq } from './helpers.ts';
import { makeConfirmHandler, makeDonateHandler } from '../../supabase/functions/_shared/kaistream/handlers.ts';
import { effectiveConfig, validateDonation } from '../../supabase/functions/_shared/kaistream/validate.ts';
import { parseVerify } from '../../supabase/functions/_shared/kaistream/paystack.ts';

const ORIGIN = { origin: 'https://donations.studiokairegi.com' };
const link = (over: any = {}) => ({ id: 'L1', slug: 'merch-drop', name: 'Merch drop', suggested_amounts: [100, 300], min_amount_minor: 10000, max_amount_minor: 3000000, allow_message: true, is_active: true, ...over });
const rig = (links: any[] = [link()]) => { const f = fakeStore({ links }), p = fakePaystack(); return { f, p, h: makeDonateHandler({ env: env(), store: f.store, slug: 'studiokairegi', paystack: p.api }) }; };

test('link: GET returns that link\'s amounts, limits and message setting; the default page is unchanged', async () => {
  const { h } = rig();
  const l = await (await h(jreq('https://x/donate?link=merch-drop', undefined, ORIGIN))).json();
  assert.deepEqual([l.suggested_amounts, l.min_amount_minor, l.max_amount_minor, l.allow_message, l.link], [[100, 300], 10000, 3000000, true, { slug: 'merch-drop', name: 'Merch drop' }]);
  const d = await (await h(jreq('https://x/donate', undefined, ORIGIN))).json();
  assert.deepEqual([d.suggested_amounts, d.min_amount_minor, d.link], [[200, 500, 1000, 2000], 5000, null]);
});
test('link: unknown, disabled or malformed links are 404 on GET and POST and never create a donation', async () => {
  const { h, f, p } = rig([link(), link({ id: 'L2', slug: 'old-one', is_active: false })]);
  for (const bad of ['nope', 'old-one', 'A_B', '../x', 'x', 'a'.repeat(60)]) {
    assert.equal((await h(jreq(`https://x/donate?link=${encodeURIComponent(bad)}`, undefined, ORIGIN))).status, 404, 'GET ' + bad);
    assert.equal((await h(jreq('https://x/donate', { ...(await f.body({ message: 'hello' }, 200)), link: bad }, { ...ORIGIN, 'cf-connecting-ip': '7.' + bad.length + '.0.1' }))).status, 404, 'POST ' + bad);
  }
  assert.equal(f.donations.size, 0); assert.equal(p.seen.length, 0);
});
test('link: POST stores link_id; creator, currency and money are still decided by the server', async () => {
  const { h, f } = rig();
  const res = await h(jreq('https://x/donate', { ...(await f.body({ message: 'hello' }, 200)), link: 'merch-drop', currency: 'USD', creator_id: 'evil', amount: 1 }, ORIGIN));
  assert.equal(res.status, 200);
  const row = [...f.donations.values()][0];
  assert.deepEqual([row.link_id, row.currency, row.creator_id, row.amount_minor], ['L1', 'KES', 'c0c0c0c0-0000-4000-8000-000000000001', 20000]);
});
test('link: its own min/max apply to the KES the quote produced, even when that KES is valid for the default page', async () => {
  // rate 60: $1 = KES 60 is above the default minimum (KES 50) but below this link's minimum (KES 100)
  const f = fakeStore({ links: [link()], rate: 60 }), p = fakePaystack(); const h = makeDonateHandler({ env: env(), store: f.store, slug: 'studiokairegi', paystack: p.api });
  const lowQuote = await h(jreq('https://x/donate?action=quote', { usd_amount: '1', link: 'merch-drop' }, ORIGIN));
  assert.equal(lowQuote.status, 400); assert.match((await lowQuote.json()).error, /between 100 and 30000 KES/);
  assert.equal((await h(jreq('https://x/donate?action=quote', { usd_amount: '1' }, ORIGIN))).status, 200, 'the same amount is fine on the default page');
  assert.equal((await h(jreq('https://x/donate?action=quote', { usd_amount: '1000', link: 'merch-drop' }, ORIGIN))).status, 400, 'KES 60,000 is above the link maximum (KES 30,000)');
  // a quote made for the default page cannot be spent on the narrower link: the limits are checked again when the quote is spent
  const dq = (await f.store.createQuote(100)).quote_id;
  const spent = await h(jreq('https://x/donate', { quote_id: dq, email: 'a@b.co', link: 'merch-drop' }, { ...ORIGIN, 'cf-connecting-ip': '2.2.2.2' }));
  assert.equal(spent.status, 400); assert.equal(f.donations.size, 0, 'no donation'); assert.equal(p.seen.length, 0, 'no Paystack call');
});
test('link: a link can never widen the creator limits (clamped at runtime even if the data is stale or wrong)', () => {
  const c = baseCreator();
  const wide = effectiveConfig(c, { suggested_amounts: null, min_amount_minor: 1, max_amount_minor: 999999999999, allow_message: true });
  assert.deepEqual([wide.min_amount_minor, wide.max_amount_minor], [c.min_amount_minor, c.max_amount_minor]);
  const inverted = effectiveConfig(c, { suggested_amounts: null, min_amount_minor: 900000, max_amount_minor: 6000, allow_message: true });
  assert.ok(inverted.max_amount_minor >= inverted.min_amount_minor);
  assert.throws(() => validateDonation({ amount: 1, email: 'a@b.co' }, wide), (e: any) => e.code === 'quote_required', 'an amount with no quote is never accepted');
});
test('link: allow_message=false drops any message that is sent', async () => {
  const { h, f } = rig([link({ allow_message: false })]);
  await h(jreq('https://x/donate', { ...(await f.body({ message: 'sneaky' }, 200)), link: 'merch-drop' }, ORIGIN));
  assert.equal([...f.donations.values()][0].message, null);
  assert.equal((await (await h(jreq('https://x/donate?link=merch-drop', undefined, ORIGIN))).json()).allow_message, false);
});
test('link: a DB error while resolving the link fails closed (500), never falls back to the default page silently', async () => {
  const f = fakeStore({ links: [link()], throwOn: { getLink: true } }), p = fakePaystack();
  const res = await makeDonateHandler({ env: env(), store: f.store, slug: 'studiokairegi', paystack: p.api })(jreq('https://x/donate', { quote_id: '00000000-0000-4000-8000-000000000001', email: 'a@b.co', link: 'merch-drop' }, ORIGIN));
  assert.equal(res.status, 500); assert.equal(f.donations.size, 0);
});

// ---- payment channel ----
const tx = (over: any = {}) => ({ id: 9, status: 'success', reference: REF, amount: 50000, currency: 'KES', fees: 1500, paid_at: '2026-11-01T10:00:00Z', channel: 'mobile_money', ...over });
async function confirmWith(verify: any, storeOpts: any = {}) {
  const f = fakeStore(storeOpts); f.donations.set(REF, { id: 'd1', reference: REF, creator_id: 'c', amount_minor: 50000, currency: 'KES', status: 'pending', refunded_minor: 0 });
  const res = await makeConfirmHandler({ env: env(), store: f.store, slug: 's', paystack: fakePaystack({ verify }).api })(jreq('https://x/c', { reference: REF }, ORIGIN));
  return { f, status: (await res.json()).status };
}
test('channel: recorded from the verified transaction after a successful settlement', async () => {
  const { f, status } = await confirmWith(() => tx());
  assert.equal(status, 'succeeded'); assert.equal(f.channels.get(REF), 'mobile_money');
});
test('channel: a failure to record it NEVER affects settlement', async () => {
  const { f, status } = await confirmWith(() => tx(), { throwOn: { recordChannel: true } });
  assert.equal(status, 'succeeded'); assert.equal(f.donations.get(REF).status, 'succeeded'); assert.equal(f.channels.size, 0);
});
test('channel: not recorded for mismatched, failed or abandoned payments', async () => {
  for (const over of [{ amount: 1 }, { status: 'failed' }, { status: 'abandoned' }]) { const { f } = await confirmWith(() => tx(over)); assert.equal(f.channels.size, 0, JSON.stringify(over)); }
});
test('channel: untrusted values are sanitised to a safe token or dropped', () => {
  const p = (channel: any) => parseVerify({ status: true, data: { id: 1, status: 'success', reference: 'r', amount: 1, currency: 'KES', channel } }).channel;
  assert.equal(p('card'), 'card'); assert.equal(p('mobile_money'), 'mobile_money');
  for (const bad of ['<script>', 'Card', 'a', 'x'.repeat(40), 5, null, undefined]) assert.equal(p(bad), null, String(bad));
});
