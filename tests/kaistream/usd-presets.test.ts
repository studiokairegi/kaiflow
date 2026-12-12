import test from 'node:test';
import assert from 'node:assert/strict';
import { baseCreator, env, fakePaystack, fakeStore, jreq } from './helpers.ts';
import { makeDonateHandler } from '../../supabase/functions/_shared/kaistream/handlers.ts';
import { USD_PRESETS_MINOR, type FxProvider } from '../../supabase/functions/_shared/kaistream/fx.ts';

const ORIGIN = { origin: 'https://donations.studiokairegi.com' };
const rig = (opts: Parameters<typeof fakeStore>[0] = {}, fx?: FxProvider) => {
  const f = fakeStore(opts), p = fakePaystack();
  return { f, p, h: makeDonateHandler({ env: env(), store: f.store, slug: 'studiokairegi', paystack: p.api, fx }) };
};
const quote = (h: any, usd: unknown, extra: Record<string, unknown> = {}, ip = '9.9.9.9') => h(jreq('https://x/donate?action=quote', { usd_amount: usd, ...extra }, { ...ORIGIN, 'cf-connecting-ip': ip }));

test('GET offers the USD presets $2 / $5 / $10 / $25 and a $1 custom minimum, charged in KES', async () => {
  const { h } = rig();
  const j = await (await h(jreq('https://x/donate', undefined, ORIGIN))).json();
  assert.deepEqual(j.usd_presets_minor, [200, 500, 1000, 2500]); assert.deepEqual([...USD_PRESETS_MINOR], [200, 500, 1000, 2500]);
  assert.equal(j.usd_custom_min_minor, 100); assert.equal(j.currency, 'KES');
});

test('quote: each preset is converted to KES by the SERVER; nothing is created or charged yet', async () => {
  const { h, f, p } = rig({ rate: 129.5 });
  const got = [];
  for (const usd of ['2', '5', '10', '25']) { const r = await quote(h, usd); assert.equal(r.status, 200); const q = (await r.json()).quote; got.push([q.usd_minor, q.kes_minor, q.currency, q.rate]); }
  assert.deepEqual(got, [[200, 25900, 'KES', '129.5'], [500, 64750, 'KES', '129.5'], [1000, 129500, 'KES', '129.5'], [2500, 323750, 'KES', '129.5']]);
  assert.equal(f.donations.size, 0); assert.equal(p.seen.length, 0);
});

test('quote: a custom amount works, accepts cents, and is at least $1', async () => {
  const { h } = rig({ rate: 100 });
  assert.equal((await (await quote(h, '7.25')).json()).quote.kes_minor, 72500);
  assert.equal((await (await quote(h, 12.5)).json()).quote.kes_minor, 125000);
  for (const bad of ['0.99', '0', '-1', 'abc', '1.005', '', null, undefined, {}, [], '1e3']) { const r = await quote(h, bad as any); assert.equal(r.status, 400, String(bad)); }
});

test('quote: the browser cannot supply a rate, KES amount or currency (they are ignored)', async () => {
  const { h } = rig({ rate: 100 });
  const q = (await (await quote(h, '5', { rate: 1, kes_minor: 1, amount: 1, currency: 'USD' })).json()).quote;
  assert.deepEqual([q.kes_minor, q.rate, q.currency], [50000, '100', 'KES']);
});

test('quote fails CLOSED: no rate, or a rate older than 36 hours, is 503 fx_unavailable and never a guessed price', async () => {
  for (const o of [{ rate: null }, { rate: 129, rateAgeHours: 37 }]) {
    const { h, f } = rig(o as any);
    const r = await quote(h, '5'); const j = await r.json();
    assert.equal(r.status, 503); assert.equal(j.code, 'fx_unavailable'); assert.equal(f.quotes.size, 0);
  }
  const ok = rig({ rate: 129, rateAgeHours: 35 }); assert.equal((await quote(ok.h, '5')).status, 200, 'under 36 hours is still reliable');
});

test('quote: the creator\u2019s KES limits apply to what would actually be charged', async () => {
  const lim = baseCreator({ min_amount_minor: 20000, max_amount_minor: 100000 });
  const { h } = rig({ rate: 100, creator: lim });
  assert.equal((await quote(h, '1')).status, 400, '$1 = KES 100 < min KES 200');
  assert.equal((await quote(h, '2')).status, 200);
  assert.equal((await quote(h, '25')).status, 400, '$25 = KES 2,500 > max KES 1,000');
});

test('donate: the donation is made from the QUOTE; KES charged, USD and rate recorded, Paystack gets KES', async () => {
  const { h, f, p } = rig({ rate: 129.5 });
  const q = (await (await quote(h, '10')).json()).quote;
  const r = await h(jreq('https://x/donate', { quote_id: q.quote_id, email: 'a@b.co', name: 'Ann', amount: 1, currency: 'USD' }, { ...ORIGIN, 'cf-connecting-ip': '3.3.3.3' }));
  assert.equal(r.status, 200);
  const row = [...f.donations.values()][0];
  assert.deepEqual([row.amount_minor, row.currency, row.usd_minor, row.fx_rate, row.fx_quote_id], [129500, 'KES', 1000, '129.5', q.quote_id]);
  assert.deepEqual([p.seen[0].amount, p.seen[0].currency], [129500, 'KES']);
  assert.deepEqual([p.seen[0].metadata.usd_minor, p.seen[0].metadata.fx_rate], [1000, '129.5']);
});

test('a quote is single-use: the second donation with it is refused (409 quote_used) and creates nothing', async () => {
  const { h, f } = rig();
  const q = (await (await quote(h, '5')).json()).quote;
  const go = (ip: string) => h(jreq('https://x/donate', { quote_id: q.quote_id, email: 'a@b.co' }, { ...ORIGIN, 'cf-connecting-ip': ip }));
  assert.equal((await go('4.4.4.4')).status, 200);
  const again = await go('4.4.4.5'); assert.equal(again.status, 409); assert.equal((await again.json()).code, 'quote_used');
  assert.equal(f.donations.size, 1);
});

test('an expired or unknown quote is refused (409) so the page can show the new price and ask again', async () => {
  const { h, f } = rig();
  const q = (await (await quote(h, '5')).json()).quote;
  f.quotes.get(q.quote_id)!.expires = 0;
  const r = await h(jreq('https://x/donate', { quote_id: q.quote_id, email: 'a@b.co' }, ORIGIN));
  assert.equal(r.status, 409); assert.equal((await r.json()).code, 'quote_expired');
  const unknown = await h(jreq('https://x/donate', { quote_id: '00000000-0000-4000-8000-0000000000ff', email: 'a@b.co' }, { ...ORIGIN, 'cf-connecting-ip': '5.5.5.5' }));
  assert.equal(unknown.status, 409); assert.equal((await unknown.json()).code, 'quote_invalid');
  assert.equal(f.donations.size, 0);
});

test('fireworks are unlocked by the KES charged: $5 (KES 500) gets confetti, $10 (KES 1,000) keeps fireworks', async () => {
  const { h, f } = rig({ rate: 100 });
  for (const [usd, ip] of [['5', '6.6.6.1'], ['10', '6.6.6.2']]) {
    const q = (await (await quote(h, usd)).json()).quote;
    await h(jreq('https://x/donate', { quote_id: q.quote_id, email: 'a@b.co', effect: 'fireworks' }, { ...ORIGIN, 'cf-connecting-ip': ip }));
  }
  assert.deepEqual([...f.donations.values()].map((d) => d.effect), ['confetti', 'fireworks']);
});

test('quote requests are rate limited per IP, other IPs unaffected', async () => {
  const { h } = rig();
  const codes: number[] = [];
  for (let i = 0; i < 62; i++) codes.push((await quote(h, '5', {}, '7.7.7.7')).status);
  assert.ok(codes.slice(0, 60).every((c) => c === 200)); assert.equal(codes[60], 429);
  assert.equal((await quote(h, '5', {}, '8.8.8.8')).status, 200);
});

test('quote: foreign Origin refused; unknown link 404; oversized or malformed body refused', async () => {
  const { h } = rig({ links: [{ id: 'L1', slug: 'merch-drop', name: 'm', suggested_amounts: null, min_amount_minor: null, max_amount_minor: null, allow_message: true, is_active: true }] });
  assert.equal((await h(jreq('https://x/donate?action=quote', { usd_amount: '5' }, { origin: 'https://evil.example' }))).status, 403);
  assert.equal((await quote(h, '5', { link: 'nope-nope' })).status, 404);
  assert.equal((await quote(h, '5', { link: 'merch-drop' })).status, 200);
  assert.equal((await h(jreq('https://x/donate?action=quote', { usd_amount: '5', pad: 'x'.repeat(4000) }, ORIGIN))).status, 413);
  assert.equal((await h(new Request('https://x/donate?action=quote', { method: 'POST', headers: { origin: ORIGIN.origin }, body: '{nope' }))).status, 400);
  assert.equal((await h(jreq('https://x/donate?action=quote', [1, 2], ORIGIN))).status, 400);
});

test('the FX provider is only a source: a refresh is attempted, failures never block a quote that a fresh snapshot can price', async () => {
  const saved: any[] = []; let calls = 0;
  const good: FxProvider = { latest: async () => { calls++; return { rate: 130, rate_date: '2026-12-05', fetched_at: new Date().toISOString() }; } };
  const a = rig({}, good); a.f.store.saveFxSnapshot = async (r) => { saved.push(r); return 'saved'; };
  assert.equal((await quote(a.h, '5')).status, 200); assert.equal(calls, 1); assert.equal(saved.length, 1); assert.equal(saved[0].rate, 130);
  const down = rig({ rate: 129 }, { latest: async () => { throw new Error('provider down'); } });
  assert.equal((await quote(down.h, '5')).status, 200, 'a provider outage does not break a still-fresh snapshot');
  const nothing = rig({ rate: 129 }, { latest: async () => null });
  assert.equal((await quote(nothing.h, '5')).status, 200);
  const saveFails = rig({ rate: 129 }, good); saveFails.f.store.saveFxSnapshot = async () => { throw new Error('db down'); };
  assert.equal((await quote(saveFails.h, '5')).status, 200, 'a failed snapshot save does not break quoting');
});
