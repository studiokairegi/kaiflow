// USD -> KES for donation presets. Pure (no Deno globals). The rules deliberately mirror the Payments invoice checkout
// (supabase/functions/paystack-checkout refreshCheckoutFx): same provider, same USD base, same validation of what the provider returns.
// The provider is only a SOURCE: the rate is stored in kaistream.fx_snapshots and the DATABASE does the conversion and enforces the
// 36-hour freshness rule, so a provider outage can never produce an invented price (the quote fails closed).
export const FX_PROVIDER_URL = 'https://open.er-api.com/v6/latest/USD';
export const FX_MAX_AGE_MS = 36 * 60 * 60 * 1000;

export interface FxRate { rate: number; rate_date: string; fetched_at: string }
export interface FxProvider { latest(): Promise<FxRate | null> }

// The USD presets the donor page offers, in cents. "Custom" is any other amount of at least $1.
export const USD_PRESETS_MINOR = [200, 500, 1000, 2500] as const;
export const USD_CUSTOM_MIN_MINOR = 100;

// Validates a provider response exactly as the invoice flow does. Returns null for anything unusable (never throws).
export function parseProviderRate(payload: any, now = Date.now()): FxRate | null {
  const updatedMs = Number(payload?.time_last_update_unix) * 1000;
  if (payload?.result !== 'success' || !Number.isFinite(updatedMs) || updatedMs <= 0) return null;
  if (updatedMs > now + 5 * 60 * 1000 || now - updatedMs > FX_MAX_AGE_MS) return null;
  if (!payload?.rates || typeof payload.rates !== 'object') return null;
  const rate = Number(payload.rates.KES);
  if (!Number.isFinite(rate) || rate <= 0) return null;
  const fetched_at = new Date(updatedMs).toISOString();
  return { rate, rate_date: fetched_at.slice(0, 10), fetched_at };
}

// Fetches and validates. A network failure, timeout, non-2xx or invalid body is "no new rate": the caller keeps whatever snapshot is still fresh.
export async function fetchUsdKes(fetchImpl: typeof fetch = fetch, now = Date.now(), url = FX_PROVIDER_URL): Promise<FxRate | null> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 5000);
  try {
    const res = await fetchImpl(url, { method: 'GET', signal: controller.signal, headers: { Accept: 'application/json' } });
    if (!res.ok) { console.error('kaistream fx refresh failed', { http: res.status }); return null; }
    return parseProviderRate(await res.json(), now);
  } catch (e) {
    console.error('kaistream fx refresh failed', e instanceof Error ? e.message : 'unknown');
    return null;
  } finally { clearTimeout(timeout); }
}

// `url` exists for the integration run (a local stand-in for the provider); in production it is unset and the real provider is used.
export const providerFx = (fetchImpl: typeof fetch = fetch, url: string = FX_PROVIDER_URL): FxProvider => ({ latest: () => fetchUsdKes(fetchImpl, Date.now(), url) });

// Created ONCE per Edge Function instance (module level), not per request: at most one provider call per `everyMs`, otherwise "no new rate".
// The database keeps the last good snapshot, so skipping a refresh never loses the price.
export const throttledFx = (inner: FxProvider, everyMs = 10 * 60 * 1000, clock: () => number = Date.now): FxProvider => {
  let last = -Infinity;   // never called yet: the first call always goes through, whatever the clock says
  return { latest: async () => { const now = clock(); if (now - last < everyMs) return null; last = now; return inner.latest(); } };
};
