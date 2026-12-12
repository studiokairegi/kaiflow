import React, { useState } from 'react';
import { claimConversation, clearPending, getToken, pendingSecret, setToken, storageWorks } from './supporterApi.js';

// Shown only after the SERVER has confirmed the payment. The server re-checks eligibility itself when this button is pressed.
export default function MessageCreator({ reference }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  if (getToken()) return <p><a className="btn-link" href="/kaistream/messages">Open your messages</a></p>;
  async function open() {
    setErr('');
    if (!storageWorks()) { setErr('Your browser is blocking local storage, so private messaging cannot be kept on this device. Allow site data and try again.'); return; }
    setBusy(true);
    // The secret is chosen here and kept until the claim is answered, so pressing the button again after a lost answer is safe.
    const r = await claimConversation(reference, pendingSecret(reference));
    setBusy(false);
    if (r.status === 200 && r.json.token) { setToken(r.json.token); clearPending(reference); window.location.assign('/kaistream/messages'); return; }
    if (r.status !== 0 && r.status !== 429 && r.status < 500) clearPending(reference);   // the server answered and said no: repeating this secret cannot help
    setErr(r.json.error || 'Messaging could not be opened. Please try again.');
  }
  return (
    <div>
      <p className="muted">Want to say thanks, or ask something? Send the creator a private message. Only you and the creator can see it.</p>
      <button type="button" className="primary dx-auto" disabled={busy} onClick={open}>{busy ? 'Opening…' : 'Message the creator'}</button>
      {err && <p className="error" role="alert">{err}</p>}
    </div>
  );
}
