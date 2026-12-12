import React, { useCallback, useEffect, useRef, useState } from 'react';
import { confirmDonation } from './api.js';

// Wording is deliberate: a browser redirect is not proof of anything, and we only say "not charged" when we know it.
export const STATUS_TEXT = {
  checking: 'Confirming your payment…',
  pending: 'Paystack has not confirmed this payment yet. If you completed it, it should appear within a minute or two. You can check again below, or close this page: your donation is recorded as soon as Paystack confirms it.',
  succeeded: 'Thank you! Your donation was received. A receipt is on its way from Paystack.',
  failed: 'Paystack reports that this payment did not go through. If your bank or mobile-money account shows a charge, contact us with the reference below. Otherwise you can try again.',
  abandoned: 'This payment was not completed. If you did pay, press "Check again" in a minute. Otherwise you can start again.',
  needs_review: 'We received a payment that needs a manual check before it is counted. We will follow up by email. Please keep the reference below.',
  refunded: 'This donation has been refunded.',
  unknown: 'We could not find this donation.',
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Polls the server (which verifies with Paystack) while the result is "pending", then stops. "Check again" restarts it.
export function useConfirm(reference) {
  const [status, setStatus] = useState(reference ? 'checking' : 'unknown');
  const alive = useRef(true), run = useRef(0);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const check = useCallback(async () => {
    if (!reference) return;
    const id = ++run.current;
    setStatus('checking');
    for (let i = 0; i < 8; i++) {
      const r = await confirmDonation(reference);
      if (!alive.current || id !== run.current) return;
      setStatus(r.status);
      if (r.status !== 'pending') return;
      await sleep(2500);
      if (!alive.current || id !== run.current) return;
    }
  }, [reference]);
  useEffect(() => { check(); }, [check]);
  return { status, check };
}

export default function ConfirmStatus({ reference, successText = undefined, children }) {
  const { status, check } = useConfirm(reference);
  const retryable = ['pending', 'failed', 'abandoned', 'needs_review'].includes(status);
  return (
    <div>
      <h2>{status === 'succeeded' ? 'Thank you 💛' : 'Donation status'}</h2>
      <p>{status === 'succeeded' && successText ? successText : STATUS_TEXT[status] || ''}</p>
      {reference && status !== 'unknown' && <p className="muted small-label">Reference: <code>{reference}</code></p>}
      {retryable && <p><button type="button" onClick={check}>Check again</button></p>}
      {typeof children === 'function' ? children(status) : children}
    </div>
  );
}
