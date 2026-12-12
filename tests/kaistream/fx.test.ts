import test from 'node:test';
import assert from 'node:assert/strict';
import { FX_MAX_AGE_MS, fetchUsdKes, parseProviderRate, providerFx, throttledFx, FX_PROVIDER_URL } from '../../supabase/functions/_shared/kaistream/fx.ts';

const NOW = Date.UTC(2026, 11, 5, 12, 0, 0);
const payload = (over: any = {}) => ({ result: 'success', time_last_update_unix: Math.floor((NOW - 3600_000) / 1000), rates: { KES: 129.25, EUR: 0.9 }, ...over });
const resp = (body: unknown, ok = true, status = 200) => ({ ok, status, json: async () => body }) as unknown as Response;

test('the provider response is validated exactly as the invoice checkout does', () => {
  assert.deepEqual(parseProviderRate(payload(), NOW), { rate: 129.25, rate_date: '2026-12-05', fetched_at: new Date(NOW - 3600_000).toISOString() });
  const bad: any[] = [payload({ result: 'error' }), payload({ time_last_update_unix: 0 }), payload({ time_last_update_unix: 'x' }), payload({ time_last_update_unix: Math.floor((NOW - FX_MAX_AGE_MS - 1000) / 1000) }),
    payload({ time_last_update_unix: Math.floor((NOW + 10 * 60_000) / 1000) }), payload({ rates: null }), payload({ rates: {} }), payload({ rates: { KES: 0 } }), payload({ rates: { KES: -5 } }), payload({ rates: { KES: 'abc' } }), payload({ rates: { KES: Infinity } }), null, undefined, 'x', []];
  for (const b of bad) assert.equal(parseProviderRate(b, NOW), null, JSON.stringify(b));
  assert.ok(parseProviderRate(payload({ time_last_update_unix: Math.floor((NOW - FX_MAX_AGE_MS + 60_000) / 1000) }), NOW), 'just inside 36 hours is fine');
  assert.ok(parseProviderRate(payload({ time_last_update_unix: Math.floor((NOW + 4 * 60_000) / 1000) }), NOW), 'a few minutes of clock skew is tolerated');
});

test('fetchUsdKes never throws: network error, non-2xx, bad JSON and bad content are all "no new rate"', async () => {
  const origErr = console.error; console.error = () => {};
  try {
    assert.equal((await fetchUsdKes((async () => resp(payload())) as any, NOW))?.rate, 129.25);
    assert.equal(await fetchUsdKes((async () => { throw new Error('offline'); }) as any, NOW), null);
    assert.equal(await fetchUsdKes((async () => resp({}, false, 503)) as any, NOW), null);
    assert.equal(await fetchUsdKes((async () => ({ ok: true, status: 200, json: async () => { throw new Error('bad json'); } })) as any, NOW), null);
    assert.equal(await fetchUsdKes((async () => resp(payload({ rates: { EUR: 1 } }))) as any, NOW), null);
  } finally { console.error = origErr; }
});

test('the real provider URL is the one the invoice checkout uses, and it can be pointed elsewhere only by configuration', async () => {
  assert.equal(FX_PROVIDER_URL, 'https://open.er-api.com/v6/latest/USD');
  const seen: string[] = [];
  const spy = (async (u: string) => { seen.push(u); return resp(payload({ time_last_update_unix: Math.floor(Date.now() / 1000) })); }) as any;
  await providerFx(spy).latest(); await providerFx(spy, 'http://localhost:4010/fx').latest();
  assert.deepEqual(seen, [FX_PROVIDER_URL, 'http://localhost:4010/fx']);
});

test('throttledFx asks the provider at most once per window, however many donors arrive', async () => {
  let t = 1000, calls = 0;
  const inner = { latest: async () => { calls++; return { rate: 1, rate_date: 'd', fetched_at: 'f' }; } };
  const fx = throttledFx(inner, 600_000, () => t);
  assert.ok(await fx.latest()); assert.equal(await fx.latest(), null); t += 599_000; assert.equal(await fx.latest(), null); assert.equal(calls, 1);
  t += 2_000; assert.ok(await fx.latest()); assert.equal(calls, 2);
});
