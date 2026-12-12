import test from 'node:test';
import assert from 'node:assert/strict';
import { fmtDate, fmtDateTime, formatMoney } from '../../src/kaistream/dashboard/format.js';

// Phase B audit, B-1 and B-12.
const num = (s) => Number(String(s).replace(/[^\d.\-]/g, ''));   // "-Ksh 1,477.50" -> -1477.5

test('whole shillings show without decimals; anything else shows exactly two', () => {
  assert.equal(num(formatMoney(50000)), 500); assert.ok(!/\./.test(formatMoney(50000)));
  assert.match(formatMoney(750), /7\.50/); assert.match(formatMoney(49250), /492\.50/); assert.match(formatMoney(1), /0\.01/);
  assert.match(formatMoney(150000), /1,500$/); assert.match(formatMoney(-750), /-.*7\.50/);
});
test('the case from the audit: gross 500, fee 7.50 reads 500, 7.50, 492.50 (it used to read 500, 8, 493)', () => {
  const gross = 50000, fee = 750, net = gross - 0 - fee;
  assert.deepEqual([formatMoney(gross), formatMoney(fee), formatMoney(net)].map(num), [500, 7.5, 492.5]);
});
test('PROPERTY: what is shown always adds up. For any gross, refunds and fees, displayed gross - refunded - fees equals displayed net, to the cent', () => {
  let seed = 12345; const rnd = (n) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
  for (let i = 0; i < 2000; i++) {
    const gross = rnd(5_000_000) + 1, refunded = rnd(gross + 1), fees = rnd(Math.max(1, Math.floor(gross / 20)) + 1), net = gross - refunded - fees;
    const shown = Math.round((num(formatMoney(gross)) - num(formatMoney(refunded)) - num(formatMoney(fees))) * 100);
    assert.equal(shown, Math.round(num(formatMoney(net)) * 100), `gross ${gross} refunded ${refunded} fees ${fees}`);
  }
});
test('a bad currency code or junk never throws or shows NaN', () => {
  assert.ok(!formatMoney(NaN).includes('NaN')); assert.match(formatMoney(100, 'ZZZZ'), /1/); assert.match(formatMoney(150, 'ZZZZ'), /1\.50/);
});
test('dates use Nairobi time whatever the machine time zone is (the Overview buckets days in Nairobi too)', () => {
  assert.match(fmtDateTime('2026-11-10T21:30:00Z'), /11 Nov 2026/); assert.match(fmtDateTime('2026-11-10T21:30:00Z'), /00:30/);
  assert.match(fmtDate('2026-11-10T21:30:00Z'), /^11 Nov 2026$/);
  assert.equal(fmtDateTime(null), '\u2014'); assert.equal(fmtDateTime('not a date'), '\u2014'); assert.equal(fmtDate(undefined), '\u2014');
});
