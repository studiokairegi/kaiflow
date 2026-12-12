// In-memory fakes. The fake Store mirrors the SQL RPC semantics in the kaistream migrations (hardening, usd_presets).
// NOTE: this proves the TypeScript control flow; it does NOT prove the SQL itself (no Postgres available offline).
import { PaystackError } from '../../supabase/functions/_shared/kaistream/paystack.ts';
import { QuoteError, type Creator, type Quote, type Store } from '../../supabase/functions/_shared/kaistream/types.ts';

export const REF = 'kd_' + 'a'.repeat(32);
export const env = (extra: Record<string, string> = {}) => {
  const m: Record<string, string> = { APP_URL: 'https://donations.studiokairegi.com', ...extra };
  return { get: (k: string) => m[k] };
};
export const baseCreator = (over: Partial<Creator> = {}): Creator => ({
  id: 'c0c0c0c0-0000-4000-8000-000000000001', slug: 'studiokairegi', display_name: 'Studio Kairegi', bio: 'bio', currency: 'KES',
  suggested_amounts: [200, 500, 1000, 2000], min_amount_minor: 5000, max_amount_minor: 50000000,
  goal: { enabled: false }, alert_settings: { fireworks_min_minor: 100000 }, is_active: true, overlay_last_seen: null, ...over,
});

// `rate` is KES per USD. 100 keeps the arithmetic obvious: $5 -> KES 500 (the numbers the KES-based tests used to post).
export function fakeStore(opts: { creator?: Creator | null; throwOn?: Record<string, number | true>; links?: any[]; rate?: number | null; rateAgeHours?: number } = {}) {
  const quotes = new Map<string, { quote: Quote; used: boolean; expires: number }>();
  const fx = { rate: opts.rate === undefined ? 100 : opts.rate, ageHours: opts.rateAgeHours ?? 0, now: Date.now(), saved: [] as any[] };
  const donations = new Map<string, any>();
  const events: any[] = [];
  const hooks = new Map<string, { processed: boolean; claimed: boolean; attempts: number }>();
  const hits = new Map<string, number>();
  const calls: string[] = [];
  const channels = new Map<string, string>();
  const throwOn = { ...(opts.throwOn ?? {}) };
  const maybeThrow = (name: string) => {
    calls.push(name);
    const t = throwOn[name];
    if (t === true) throw new Error(`${name} boom`);
    if (typeof t === 'number' && t > 0) { throwOn[name] = t - 1; throw new Error(`${name} boom`); }
  };
  const creator = opts.creator === undefined ? baseCreator() : opts.creator;
  const store: Store = {
    // Mirrors kaistream.fx_snapshot_save / donation_quote_create / donation_quote_claim (supabase/migrations/20270119240000_kaistream_usd_presets.sql).
    async saveFxSnapshot(r) { maybeThrow('saveFxSnapshot'); fx.saved.push(r); return 'saved'; },
    async createQuote(usd) {
      maybeThrow('createQuote');
      if (!Number.isSafeInteger(usd) || usd < 100 || usd > 100000000) throw new QuoteError('quote_invalid_amount', 'Enter an amount of at least $1.');
      if (fx.rate === null || fx.ageHours > 36) throw new QuoteError('fx_unavailable', 'No reliable exchange rate right now. Please try again in a few minutes.');
      const kes = Math.round(usd * fx.rate + 1e-9);   // half away from zero for positive values
      const quote: Quote = { quote_id: `00000000-0000-4000-8000-${String(quotes.size + 1).padStart(12, '0')}`, usd_minor: usd, kes_minor: kes, rate: String(fx.rate), rate_date: '2026-12-05', expires_at: new Date(fx.now + 15 * 60000).toISOString() };
      quotes.set(quote.quote_id, { quote, used: false, expires: fx.now + 15 * 60000 });
      return quote;
    },
    async claimQuote(id) {
      maybeThrow('claimQuote');
      const q = quotes.get(id);
      if (!q) throw new QuoteError('quote_invalid', 'Please review the amount and confirm again.');
      if (q.used) throw new QuoteError('quote_used', 'Please review the amount and confirm again.');
      if (q.expires <= fx.now) throw new QuoteError('quote_expired', 'That price has expired. Please review the new amount and confirm again.');
      q.used = true; return q.quote;
    },
    async getCreator(slug) { maybeThrow('getCreator'); calls.push('slug:' + slug); return creator && creator.slug === slug ? creator : null; },
    async liveSnapshot() { return { live: false, stream_id: null, raised_minor: 0, recent: [] }; },
    async getLink(_creatorId, slug) { maybeThrow('getLink'); calls.push('link:' + slug); return (opts.links ?? []).find((l) => l.slug === slug && l.is_active !== false) ?? null; },
    async recordChannel(ref, ch) { maybeThrow('recordChannel'); channels.set(ref, ch); },
    async insertDonation(row) { maybeThrow('insertDonation'); const id = 'd' + (donations.size + 1); donations.set(row.reference as string, { id, status: 'pending', refunded_minor: 0, ...row }); return { id }; },
    async getDonation(ref) { maybeThrow('getDonation'); const d = donations.get(ref); return d ? { id: d.id, reference: ref, creator_id: d.creator_id, amount_minor: d.amount_minor, currency: d.currency, status: d.status } : null; },
    async settleSuccess(a) {
      maybeThrow('settleSuccess');
      const d = donations.get(a.reference); if (!d) return 'not_found';
      if (d.status === 'succeeded') return 'already_succeeded';
      if (d.status === 'refunded') return 'refunded';
      if (d.amount_minor !== a.amount_minor || d.currency.toUpperCase() !== a.currency.toUpperCase()) { d.status = 'needs_review'; return 'mismatch'; }
      d.status = 'succeeded'; d.tx = a.tx_id; d.fee = a.fee_minor;
      if (!events.find((e) => e.donation === d.id && e.type === 'donation.succeeded')) events.push({ donation: d.id, type: 'donation.succeeded' });
      return 'succeeded';
    },
    async recordOutcome(ref, status) {
      maybeThrow('recordOutcome');
      const d = donations.get(ref); if (!d) return 'not_found';
      if (!['pending', 'failed', 'abandoned'].includes(d.status) || d.status === status || (d.status === 'failed' && status === 'abandoned')) return 'unchanged';
      d.status = status; return 'updated';
    },
    async flagReview(ref) { maybeThrow('flagReview'); const d = donations.get(ref); if (d && ['pending', 'failed', 'abandoned'].includes(d.status)) d.status = 'needs_review'; return 'updated'; },
    async settleRefund(ref, amt, cur) {
      maybeThrow('settleRefund');
      const d = donations.get(ref); if (!d) return 'not_found';
      if (d.status === 'refunded') return 'already_refunded';
      if (d.status !== 'succeeded') return 'not_succeeded';
      if (!amt || amt <= 0) return 'invalid_amount';
      if (cur && cur.toUpperCase() !== d.currency.toUpperCase()) return 'currency_mismatch';
      d.refunded_minor = Math.min(d.refunded_minor + amt, d.amount_minor);
      if (d.refunded_minor >= d.amount_minor) { d.status = 'refunded'; events.push({ donation: d.id, type: 'donation.refunded' }); return 'refunded'; }
      return 'partial';
    },
    async claimWebhook(key) {
      maybeThrow('claimWebhook');
      const h = hooks.get(key);
      if (!h) { hooks.set(key, { processed: false, claimed: true, attempts: 1 }); return 'claimed'; }
      if (h.processed) return 'duplicate';
      if (h.claimed) return 'in_progress';
      h.claimed = true; h.attempts++; return 'claimed';
    },
    async completeWebhook(key) { maybeThrow('completeWebhook'); hooks.get(key)!.processed = true; },
    async failWebhook(key) { hooks.get(key)!.claimed = false; },
    async rateLimit(key, _w, max) { maybeThrow('rateLimit'); const n = (hits.get(key) ?? 0) + 1; hits.set(key, n); return n <= max; },
    async creatorByOverlayHash(hash) { return (creator as any)?._hash === hash ? creator : null; },
    async touchOverlay() { calls.push('touch'); },
    async markOverlayEvent() { maybeThrow('markOverlayEvent'); calls.push('markEvent'); },
    async listOverlayEvents(_c, types, since) { return events.filter((e) => e.id && types.includes(e.type) && e.id > since).slice(0, 20); },
    async panelData() { return { raised_minor: 0, top: [], recent: [] }; },
  };
  // A donation request body whose quote is real (made through the store, as the quote step would). Each call makes a NEW single-use quote.
  const body = async (over: Record<string, unknown> = {}, usdMinor = 500) => ({ quote_id: (await store.createQuote(usdMinor)).quote_id, email: 'a@b.co', name: 'Ann', message: 'hi', effect: 'hearts', ...over });
  return { store, donations, events, hooks, hits, calls, channels, quotes, fx, body };
}

export function fakePaystack(over: { verify?: (ref: string) => any; init?: (b: any) => any } = {}) {
  const seen: any[] = [];
  return {
    seen,
    api: {
      async initialize(b: any) {
        seen.push(b);
        if (over.init) return over.init(b);
        return { authorization_url: 'https://checkout.paystack.com/abc', reference: b.reference, access_code: 'AC_123456' };
      },
      async verify(ref: string) { seen.push({ verify: ref }); if (over.verify) return over.verify(ref); throw new PaystackError('no verify configured', 0, true); },
    },
  };
}
export const jreq = (url: string, body?: unknown, headers: Record<string, string> = {}, method = body === undefined ? 'GET' : 'POST') =>
  new Request(url, { method, headers: { 'content-type': 'application/json', ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
