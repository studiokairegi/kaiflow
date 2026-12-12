// Paystack client. Only uses fetch; the secret key is injected, never read from a global here.
import type { PaystackApi, PaystackInit, PaystackVerify } from './types.ts';

const DEFAULT_BASE = 'https://api.paystack.co';

// Integration tests point the client at a local mock (scripts/integration/mock-paystack.mjs) via PAYSTACK_API_BASE.
// The override is honoured ONLY for loopback / docker-host addresses, so a stray value in a real deployment can never
// send the secret key and payment data to a third-party host: anything else silently falls back to the real API.
const LOCAL_BASE = /^http:\/\/(localhost|127\.0\.0\.1|host\.docker\.internal):\d{2,5}(\/[A-Za-z0-9_.\/-]*)?$/;
export function resolvePaystackBase(override?: string | null): string {
  const v = (override ?? '').trim().replace(/\/+$/, '');
  return v && LOCAL_BASE.test(v) ? v : DEFAULT_BASE;
}

export class PaystackError extends Error {
  httpStatus: number; transient: boolean;
  constructor(message: string, httpStatus = 0, transient = true) { super(message); this.name = 'PaystackError'; this.httpStatus = httpStatus; this.transient = transient; }
}

// authorization_url must be an https Paystack checkout link; anything else is not forwarded to the browser.
export function parseInitialize(j: any, expectedReference: string): PaystackInit {
  const d = j?.data;
  if (!j?.status || !d) throw new PaystackError(j?.message ?? 'Paystack initialize failed', 0, false);
  let host = '';
  try { const u = new URL(String(d.authorization_url)); if (u.protocol === 'https:') host = u.hostname; } catch { /* invalid */ }
  if (!(host === 'paystack.com' || host.endsWith('.paystack.com'))) throw new PaystackError('Paystack returned an unexpected checkout URL', 0, false);
  if (d.reference !== expectedReference) throw new PaystackError('Paystack returned a different reference', 0, false);
  if (typeof d.access_code !== 'string' || d.access_code.length < 4) throw new PaystackError('Paystack returned no access code', 0, false);
  return { authorization_url: d.authorization_url, reference: d.reference, access_code: d.access_code };
}

export function parseVerify(j: any): PaystackVerify {
  const d = j?.data;
  if (!j?.status || !d || typeof d !== 'object') throw new PaystackError(j?.message ?? 'Paystack verify failed', 0, true);
  const amount = Number(d.amount);
  if (typeof d.status !== 'string' || typeof d.reference !== 'string' || !Number.isSafeInteger(amount) || typeof d.currency !== 'string')
    throw new PaystackError('Paystack verify response was malformed', 0, true);
  return { id: d.id, status: d.status, reference: d.reference, amount, currency: String(d.currency).toUpperCase(), fees: d.fees == null ? null : Number(d.fees), paid_at: typeof d.paid_at === 'string' ? d.paid_at : null,
    channel: typeof d.channel === 'string' && /^[a-z_]{2,30}$/.test(d.channel) ? d.channel : null };
}

async function call(base: string, secret: string, path: string, init: RequestInit) {
  let r: Response;
  try { r = await fetch(`${base}${path}`, { ...init, headers: { Authorization: `Bearer ${secret}`, 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(12_000) }); }
  catch (e) { throw new PaystackError(`Paystack unreachable: ${(e as Error).message}`, 0, true); }
  const j = await r.json().catch(() => null);
  if (!r.ok) throw new PaystackError(j?.message ?? `Paystack HTTP ${r.status}`, r.status, r.status >= 500 || r.status === 429);
  return j;
}

export function paystackClient(secret: string, baseOverride?: string | null): PaystackApi {
  if (!secret) throw new Error('Paystack secret key not provided (set PAYSTACK_MODE and the matching PAYSTACK_LIVE_SECRET_KEY / PAYSTACK_TEST_SECRET_KEY)');
  const base = resolvePaystackBase(baseOverride);
  return {
    async initialize(body) {
      const j = await call(base, secret, '/transaction/initialize', { method: 'POST', body: JSON.stringify(body) });
      return parseInitialize(j, String(body.reference));
    },
    async verify(reference) {
      return parseVerify(await call(base, secret, `/transaction/verify/${encodeURIComponent(reference)}`, { method: 'GET' }));
    },
  };
}
