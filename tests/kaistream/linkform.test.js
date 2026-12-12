import test from 'node:test';
import assert from 'node:assert/strict';
import { EMPTY, slugify, toPayload } from '../../src/kaistream/dashboard/linkform.js';

test('slugify produces a valid link address from a name', () => {
  assert.equal(slugify('Merch Drop #1!'), 'merch-drop-1');
  assert.equal(slugify('  --Hello  World--  '), 'hello-world');
  assert.equal(slugify('x'.repeat(80)).length, 40);
  assert.equal(slugify('日本語'), '');
});
test('create payload: major units become minor units, empty fields are omitted so the default is inherited', () => {
  const p = toPayload({ ...EMPTY, name: 'Merch', slug: 'merch', suggested: '100, 300 ,,', min: '100', max: '', allow_message: false });
  assert.deepEqual(p, { name: 'Merch', allow_message: false, is_active: true, slug: 'merch', suggested_amounts: [100, 300], min_amount_minor: 10000 });
});
test('edit payload sends the id and never the slug (slugs are immutable)', () => {
  const p = toPayload({ ...EMPTY, id: 'abc', name: 'Merch', slug: 'merch' });
  assert.equal(p.id, 'abc'); assert.ok(!('slug' in p));
});
test('amounts are rounded to whole minor units (no float drift)', () => {
  assert.equal(toPayload({ ...EMPTY, name: 'x', slug: 'xx', min: '1.15' }).min_amount_minor, 115);
  assert.equal(toPayload({ ...EMPTY, name: 'x', slug: 'xx', max: '0.29' }).max_amount_minor, 29);
});

// ---- Phase B audit, B-7 and B-8
import { parseSuggested, slugifyTyping, validateLinkForm } from '../../src/kaistream/dashboard/linkform.js';
const LIMITS = { min: 50, max: 500000 };
test('B-7: typing a link address one character at a time keeps its hyphens', () => {
  let v = ''; for (const ch of 'summer-drive') v = slugifyTyping(v + ch);
  assert.equal(v, 'summer-drive');
  assert.equal(slugifyTyping('Summer Drive!'), 'summer-drive-', 'a trailing hyphen is allowed while typing');
  assert.equal(slugifyTyping('--a'), 'a'); assert.equal(slugifyTyping('a--b'), 'a-b'); assert.equal(slugifyTyping('x'.repeat(80)).length, 40);
  assert.equal(slugify(slugifyTyping('summer-')), 'summer', 'blur and save still strip the trailing hyphen');
});
test('B-7: the payload for a new link always carries a clean slug', () => {
  assert.equal(toPayload({ ...EMPTY, name: 'x', slug: 'summer-' }).slug, 'summer');
});
test('B-8: suggested amounts are parsed strictly: whole numbers only, nothing guessed', () => {
  assert.deepEqual(parseSuggested('200, 500 ,,1000'), { values: [200, 500, 1000], bad: [] });
  assert.deepEqual(parseSuggested('200, abc, 2.5, -4, 1e3'), { values: [200], bad: ['abc', '2.5', '-4', '1e3'] });
  assert.deepEqual(parseSuggested(''), { values: [], bad: [] }); assert.deepEqual(parseSuggested(null), { values: [], bad: [] });
});
test('B-8: a bad entry is never sent to the server as null', () => {
  const p = toPayload({ ...EMPTY, name: 'x', slug: 'xx', suggested: '200, abc' });
  assert.deepEqual(p.suggested_amounts, [200]); assert.ok(!JSON.stringify(p).includes('null'));
  assert.ok(!('suggested_amounts' in toPayload({ ...EMPTY, name: 'x', slug: 'xx', suggested: 'abc' })), 'all entries bad: omitted, and validation has already stopped the save');
  assert.deepEqual(toPayload({ ...EMPTY, name: 'x', slug: 'xx', suggested: '100, 100, 200' }).suggested_amounts, [100, 200], 'duplicates are removed');
});
test('B-8: validation tells the owner exactly what is wrong, in plain words', () => {
  const ok = { ...EMPTY, name: 'x', slug: 'xx', suggested: '100, 500' }; assert.deepEqual(validateLinkForm(ok, LIMITS), []);
  assert.match(validateLinkForm({ ...ok, suggested: '200, abc' }, LIMITS)[0], /Not understood: "abc"/);
  assert.match(validateLinkForm({ ...ok, suggested: '200.5' }, LIMITS)[0], /whole numbers/);
  assert.match(validateLinkForm({ ...ok, suggested: '10, 600000' }, LIMITS).join(' '), /between 50 and 500000\. Outside: 10, 600000/);
  assert.match(validateLinkForm({ ...ok, suggested: '1,2,3,4,5,6,7,8,9'.replace(/(\d)/g, '$1' + '00').replace(/,/g, ', ') }, LIMITS).join(' '), /At most 8/);
  assert.match(validateLinkForm({ ...ok, min: '20' }, LIMITS)[0], /Minimum must be between 50 and 500000/);
  assert.match(validateLinkForm({ ...ok, min: '1000', max: '500', suggested: '' }, LIMITS)[0], /at least the minimum/);
});
test('B-8: suggested amounts are checked against the link\'s own min and max when it has them (as the database does)', () => {
  const f = { ...EMPTY, name: 'x', slug: 'xx', suggested: '200', min: '300', max: '' };
  assert.match(validateLinkForm(f, LIMITS).join(' '), /between 300 and 500000\. Outside: 200/);
  assert.deepEqual(validateLinkForm({ ...f, min: '100' }, LIMITS), []);
});
