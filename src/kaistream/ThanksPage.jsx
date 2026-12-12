import React from 'react';
import ConfirmStatus from './ConfirmStatus.jsx';
import MessageCreator from './MessageCreator.jsx';

// Landing page after Paystack's hosted checkout. The URL is NOT proof of payment: the server verifies with Paystack.
export default function ThanksPage() {
  const q = new URLSearchParams(window.location.search);
  const ref = q.get('reference') || q.get('trxref');
  return (
    <main className="card">
      <ConfirmStatus reference={ref}>
        {(status) => (<>
          {(status === 'succeeded' || status === 'refunded') && <MessageCreator reference={ref} />}
          <p><a href="/kaistream">Back to donation page</a></p>
        </>)}
      </ConfirmStatus>
    </main>
  );
}
