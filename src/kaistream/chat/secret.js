// The supporter's session secret is chosen by the BROWSER (256 random bits) when it claims a donation, and remembered per donation until the
// claim is answered. Repeating a claim (lost response, browser retry, double tap, page reload) sends the same secret, which the database
// recognises as "already mine" instead of refusing it. Pure: the storage is passed in, so it is testable without a browser.
const PENDING = 'kd-supporter-pending:';
const HEX64 = /^[0-9a-f]{64}$/;
export function newSecret(cryptoObj = globalThis.crypto) {
  const a = new Uint8Array(32); cryptoObj.getRandomValues(a);
  return Array.from(a, (b) => b.toString(16).padStart(2, '0')).join('');
}
export function pendingSecret(reference, store, cryptoObj) {
  try { const t = store.getItem(PENDING + reference); if (HEX64.test(t || '')) return t; const n = newSecret(cryptoObj); store.setItem(PENDING + reference, n); return n; }
  catch { return newSecret(cryptoObj); }   // storage unavailable: still works for one attempt (MessageCreator checks storage first anyway)
}
export function clearPending(reference, store) { try { store.removeItem(PENDING + reference); } catch { /* nothing to clear */ } }
