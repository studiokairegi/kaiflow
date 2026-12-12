import test from 'node:test';
import assert from 'node:assert/strict';
import { baseCreator } from './helpers.ts';
import { assertAmountInRange, cleanText, configProblems, gateEffect, normaliseEmail, parseMajorToMinor, parseUsdAmount, publicSuggestedAmounts, validateDonation, ValidationError } from '../../supabase/functions/_shared/kaistream/validate.ts';

test('amounts parse to integer minor units without float error', () => {
  assert.equal(parseMajorToMinor('500', 'KES'), 50000);
  assert.equal(parseMajorToMinor(500, 'KES'), 50000);
  assert.equal(parseMajorToMinor('10.50', 'KES'), 1050);
  assert.throws(() => parseMajorToMinor(1.005, 'USD'), ValidationError); // 3 decimals: rejected, never rounded
});
test('amounts with too many decimals / junk / non-finite are rejected', () => {
  for (const bad of ['1.005', '0', '-5', '1e3', 'abc', '', NaN, Infinity, null, undefined, {}, '1,000', '9999999999'])
    assert.throws(() => parseMajorToMinor(bad as any, 'KES'), ValidationError, String(bad));
});
test('unsupported currency is rejected, not guessed', () => assert.throws(() => parseMajorToMinor('5', 'JPY'), /Unsupported/));

const QID = '00000000-0000-4000-8000-000000000001';
test('min/max enforced and reported in major units (applied to the KES the quote produced)', () => {
  const c = baseCreator();
  assert.throws(() => assertAmountInRange(4900, c), /between 50 and 500000 KES/);
  assert.throws(() => assertAmountInRange(50000001, c), /between/);
  assert.doesNotThrow(() => assertAmountInRange(5000, c));
});
test('misconfigured creator is refused with 503, never charged', () => {
  const c = baseCreator({ min_amount_minor: 9000, max_amount_minor: 100 });
  assert.ok(configProblems(c).length);
  assert.throws(() => validateDonation({ quote_id: QID, email: 'a@b.co' }, c), (e: any) => e.status === 503);
  assert.deepEqual(publicSuggestedAmounts(c), []);
});
test('a donation needs a well-formed quote id; the browser supplies no amount, rate or currency', () => {
  const c = baseCreator();
  for (const bad of [undefined, null, '', 'nope', 5, {}, QID.slice(1), QID + 'x']) assert.throws(() => validateDonation({ quote_id: bad, email: 'a@b.co' }, c), (e: any) => e.status === 409 && e.code === 'quote_required', String(bad));
  const v = validateDonation({ quote_id: QID.toUpperCase(), email: 'a@b.co', amount: 1, amount_minor: 1, currency: 'USD', rate: 0.01 }, c);
  assert.deepEqual(Object.keys(v).sort(), ['anonymous', 'effect', 'email', 'message', 'name', 'quote_id']);
  assert.equal(v.quote_id, QID);
});
test('custom USD amounts parse to cents, at least $1', () => {
  assert.equal(parseUsdAmount('5'), 500); assert.equal(parseUsdAmount('7.25'), 725); assert.equal(parseUsdAmount(12.5), 1250); assert.equal(parseUsdAmount('1'), 100);
  for (const bad of ['0.99', '0', '-5', '1.005', '1e3', '$5', '', 'abc', null, undefined, NaN, Infinity, '1234567890']) assert.throws(() => parseUsdAmount(bad as any), ValidationError, String(bad));
});
test('suggested amounts outside min/max are filtered out', () => {
  assert.deepEqual(publicSuggestedAmounts(baseCreator({ suggested_amounts: [10, 200, 600000, 500] })), [200, 500]);
});
test('email validation', () => {
  assert.equal(normaliseEmail('  Foo@Example.COM '), 'foo@example.com');
  for (const bad of ['', 'x', 'a@b', 'a b@c.com', 'a@@c.com', 'a..b@c.com', 'a@c..com', 'a'.repeat(300) + '@x.com', 5, null])
    assert.throws(() => normaliseEmail(bad as any), ValidationError, String(bad));
});
test('text cleaning strips control/bidi/zero-width, caps by code point, never splits emoji', () => {
  assert.equal(cleanText('a\u202Eb\u200Bc\u0000d\n\te', 50), 'a b c d e');
  assert.equal(cleanText('💖'.repeat(100), 60), '💖'.repeat(60));
  assert.equal(cleanText('<img src=x onerror=alert(1)>', 100), '<img src=x onerror=alert(1)>'); // kept as inert text; rendered via React text nodes
});
test('effect is whitelisted and fireworks are unlocked by the KES actually charged, server-side', () => {
  const c = baseCreator();
  assert.equal(gateEffect('fireworks', 50000, c), 'confetti'); assert.equal(gateEffect('fireworks', 100000, c), 'fireworks'); assert.equal(gateEffect('hearts', 1, c), 'hearts');
  assert.equal(validateDonation({ quote_id: QID, email: 'a@b.co', effect: '<script>' }, c).effect, 'none');
  assert.equal(validateDonation({ quote_id: QID, email: 'a@b.co', effect: 'fireworks' }, c).effect, 'fireworks', 'the gate runs after the quote is known');
});
test('name/message/anonymous type checks', () => {
  const c = baseCreator();
  assert.throws(() => validateDonation({ quote_id: QID, email: 'a@b.co', name: 5 }, c), ValidationError);
  assert.throws(() => validateDonation({ quote_id: QID, email: 'a@b.co', anonymous: 'yes' }, c), ValidationError);
  const v = validateDonation({ quote_id: QID, email: 'a@b.co', name: 'x'.repeat(200), message: 'm'.repeat(999) }, c);
  assert.equal(v.name!.length, 60); assert.equal(v.message!.length, 250);
});
