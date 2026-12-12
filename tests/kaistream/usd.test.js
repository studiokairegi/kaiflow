import test from 'node:test';
import assert from 'node:assert/strict';
import { CUSTOM_MIN_MINOR, DEFAULT_PRESETS_MINOR, describeRate, formatUsd, needsRequote, parseUsdInput, quoteIsLive, quoteSecondsLeft, usdForKesMinor } from '../../src/kaistream/usd.js';

test('the presets are $2, $5, $10 and $25', () => assert.deepEqual(DEFAULT_PRESETS_MINOR, [200, 500, 1000, 2500]));

test('custom amounts parse to exact cents and anything else shows no price', () => {
  for (const [t, m] of [['5', 500], ['7.25', 725], ['7.5', 750], ['  12 ', 1200], ['1', 100], ['0100', 10000], ['1000000', 100000000]]) assert.equal(parseUsdInput(t), m, t);
  for (const bad of ['', ' ', '0', '0.99', '.5', '5.', '5.123', '1e3', '-5', '$5', '5,5', 'abc', null, undefined, '12345678', '1000001', '1234567', '٣']) assert.equal(parseUsdInput(bad), null, String(bad));
  assert.equal(CUSTOM_MIN_MINOR, 100);
});

test('USD is shown without cents when whole, and with exactly two when not', () => {
  assert.equal(formatUsd(500), '$5'); assert.equal(formatUsd(725), '$7.25'); assert.equal(formatUsd(750), '$7.50'); assert.equal(formatUsd(2500), '$25'); assert.equal(formatUsd(123456), '$1,234.56'); assert.equal(formatUsd(undefined), '$0');
});

test('the rate is always spelled out with its direction', () => {
  assert.equal(describeRate('129.5'), '1 USD = 129.50 KES'); assert.equal(describeRate(129.12345678), '1 USD = 129.1235 KES');
  for (const bad of [0, -1, 'x', null, undefined, NaN]) assert.equal(describeRate(bad), '');
});

test('a quote is live until its expiry', () => {
  const now = Date.UTC(2026, 11, 5, 12, 0, 0);
  const q = { expires_at: new Date(now + 90_000).toISOString() };
  assert.equal(quoteSecondsLeft(q, now), 90); assert.ok(quoteIsLive(q, now)); assert.ok(quoteIsLive(q, now + 89_000));
  assert.ok(!quoteIsLive(q, now + 90_000)); assert.ok(!quoteIsLive(q, now + 500_000)); assert.equal(quoteSecondsLeft(q, now + 500_000), 0);
  assert.ok(!quoteIsLive(null)); assert.ok(!quoteIsLive({})); assert.ok(!quoteIsLive({ expires_at: 'garbage' }));
});

test('which server answers mean "show a new price and ask again" (nothing was charged)', () => {
  for (const c of ['quote_expired', 'quote_used', 'quote_invalid', 'quote_required']) assert.ok(needsRequote(c), c);
  for (const c of ['fx_unavailable', 'quote_invalid_amount', undefined, null, '', 'other']) assert.ok(!needsRequote(c), String(c));
});

test('the fireworks threshold is explained in USD at the quoted rate, rounded UP so the donor never falls just short', () => {
  assert.equal(usdForKesMinor(100000, 129.5), 773); assert.equal(usdForKesMinor(100000, 100), 1000);
  for (const bad of [null, undefined, 0, -3, 'x']) assert.equal(usdForKesMinor(100000, bad), null);
});
