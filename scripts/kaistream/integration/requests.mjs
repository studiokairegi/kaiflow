// Request builders shared by the integration runner and by tests/integration-requests.test.ts, which feeds them to the REAL
// handlers (with fakes) so the runner cannot drift from the real contract without a unit test failing.
import crypto from 'node:crypto';

export const REF_RE = /^kd_[0-9a-f]{32}$/;

// A donation is made from a quote the server priced (POST ?action=quote { usd_amount }). The browser never sends KES.
export const quoteBody = (usd = 5, over = {}) => ({ usd_amount: String(usd), ...over });
export function donationBody(quote_id, over = {}) {
  return { quote_id, email: `e2e-${crypto.randomBytes(4).toString('hex')}@example.com`, name: 'E2E Donor', message: 'Great stream', anonymous: false, effect: 'hearts', ...over };
}

// Paystack signs the RAW body with the secret key (HMAC-SHA512, hex) in x-paystack-signature.
export function signedWebhook(secret, evt, { tamper = false } = {}) {
  const raw = JSON.stringify(evt);
  const signature = crypto.createHmac('sha512', secret).update(raw).digest('hex');
  return { raw: tamper ? raw.replace('"charge.success"', '"charge.succes5"') : raw, signature };
}
export const chargeSuccess = ({ id, reference, amount, currency = 'KES' }) => ({ event: 'charge.success', data: { id, reference, amount, currency, status: 'success' } });
// NOTE: the real refund.processed field names are NOT confirmed (docs/PHASE_F.md). The handler accepts several spellings; this uses the documented-looking one.
export const refundProcessed = ({ refundRef, reference, amount, currency = 'KES' }) => ({ event: 'refund.processed', data: { refund_reference: refundRef, transaction_reference: reference, amount, currency, status: 'processed' } });
export const sha256Hex = (s) => crypto.createHash('sha256').update(s).digest('hex');
export const randomKey = () => crypto.randomBytes(12).toString('hex'); // 24 chars, matches /^[A-Za-z0-9_-]{8,64}$/
