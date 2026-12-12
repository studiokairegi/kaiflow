import test from 'node:test';
import assert from 'node:assert/strict';
import { clearPending, newSecret, pendingSecret } from '../../src/kaistream/chat/secret.js';

// Phase C audit, C-2: the browser chooses the session secret and remembers it per donation until the claim is answered.
const store = () => { const m = new Map(); return { m, getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) }; };
const REF = 'kd_' + 'a'.repeat(32), REF2 = 'kd_' + 'b'.repeat(32);

test('a secret is 256 random bits as 64 lower-case hex characters, different every time', () => {
  const a = newSecret(), b = newSecret(); assert.match(a, /^[0-9a-f]{64}$/); assert.match(b, /^[0-9a-f]{64}$/); assert.notEqual(a, b);
});
test('the same donation always gets the same pending secret (a retry, or a page reload, repeats the SAME claim)', () => {
  const s = store(); const first = pendingSecret(REF, s);
  assert.equal(pendingSecret(REF, s), first); assert.equal(pendingSecret(REF, s), first); assert.equal(s.m.size, 1);
});
test('a different donation gets its own secret', () => {
  const s = store(); assert.notEqual(pendingSecret(REF, s), pendingSecret(REF2, s)); assert.equal(s.m.size, 2);
});
test('clearing removes only that donation\'s secret, and the next claim starts fresh', () => {
  const s = store(); const a = pendingSecret(REF, s), b = pendingSecret(REF2, s); clearPending(REF, s);
  assert.equal(s.m.size, 1); assert.equal(pendingSecret(REF2, s), b); assert.notEqual(pendingSecret(REF, s), a);
});
test('a damaged stored value is replaced, never sent', () => {
  const s = store(); s.setItem('kd-supporter-pending:' + REF, 'not-a-secret'); const t = pendingSecret(REF, s);
  assert.match(t, /^[0-9a-f]{64}$/); assert.equal(s.getItem('kd-supporter-pending:' + REF), t);
});
test('blocked storage (private mode) never throws: a secret is still produced for one attempt, and clearing is harmless', () => {
  const broken = { getItem() { throw new Error('denied'); }, setItem() { throw new Error('denied'); }, removeItem() { throw new Error('denied'); } };
  assert.match(pendingSecret(REF, broken), /^[0-9a-f]{64}$/); assert.doesNotThrow(() => clearPending(REF, broken));
});
