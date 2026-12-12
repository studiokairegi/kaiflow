// Server-side settlement. A browser redirect or a webhook body is never proof of payment: we ask Paystack,
// then let the database RPC re-check reference/amount/currency against OUR stored row inside one locked transaction.
import { PaystackError } from './paystack.ts';
import type { PaystackApi, Store } from './types.ts';

export type SettleStatus = 'unknown' | 'pending' | 'succeeded' | 'failed' | 'abandoned' | 'needs_review' | 'refunded';

// Throws on infrastructure failure (Paystack unreachable, RPC error). Callers must treat a throw as "not settled":
// the confirm endpoint reports pending, the webhook releases its claim so Paystack retries.
export async function settleByReference(reference: string, d: { store: Store; paystack: PaystackApi }): Promise<SettleStatus> {
  const row = await d.store.getDonation(reference);
  if (!row) return 'unknown';
  if (row.status === 'succeeded' || row.status === 'refunded') return row.status;
  if (row.status === 'needs_review') return 'needs_review';

  let tx;
  try { tx = await d.paystack.verify(reference); }
  catch (e) {
    // Paystack has no record of this reference: nothing was ever started (or it hasn't propagated yet).
    if (e instanceof PaystackError && e.httpStatus === 404) return row.status === 'failed' || row.status === 'abandoned' ? row.status : 'pending';
    throw e;
  }

  if (tx.reference !== row.reference) {
    await d.store.flagReview(reference, `Paystack verify returned reference ${String(tx.reference).slice(0, 60)}`);
    return 'needs_review';
  }

  switch (tx.status) {
    case 'success': {
      const fee = Number.isSafeInteger(Number(tx.fees)) ? Number(tx.fees) : 0;
      const paidAt = tx.paid_at && !Number.isNaN(Date.parse(tx.paid_at)) ? tx.paid_at : null;
      const r = await d.store.settleSuccess({ reference, tx_id: String(tx.id), fee_minor: fee, paid_at: paidAt, amount_minor: tx.amount, currency: tx.currency });
      if (r === 'succeeded' && tx.channel) await d.store.recordChannel(reference, tx.channel).catch((e) => console.error('could not record channel (non-fatal):', (e as Error).message));
      if (r === 'succeeded' || r === 'already_succeeded') return 'succeeded';
      if (r === 'refunded') return 'refunded';
      if (r === 'mismatch') { console.error('donation amount/currency mismatch', reference); return 'needs_review'; }
      return 'unknown'; // not_found: deleted between the two reads
    }
    case 'failed': await d.store.recordOutcome(reference, 'failed'); return 'failed';
    case 'abandoned': await d.store.recordOutcome(reference, 'abandoned'); return 'abandoned';
    default: return 'pending'; // ongoing / pending / processing / queued: not final, keep polling
  }
}
