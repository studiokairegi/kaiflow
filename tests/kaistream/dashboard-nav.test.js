import test from 'node:test';
import assert from 'node:assert/strict';
import { SECTIONS, pathFor, parseDashboardSection, sectionById } from '../../src/kaistream/dashboard/nav.js';

test('every section has a unique id, label, icon and a stable /?kaistream=<id> URL', () => {
  const ids = SECTIONS.map((s) => s.id);
  assert.equal(new Set(ids).size, ids.length);
  assert.deepEqual(ids, ['overview', 'donations', 'links', 'messages', 'kair-chat', 'live-gifting', 'overlays', 'youtube', 'settings']);
  for (const s of SECTIONS) { assert.ok(s.label && s.icon && s.blurb); assert.equal(pathFor(s.id), `/?kaistream=${s.id}`); }
});
test('URLs round-trip to their section', () => {
  for (const s of SECTIONS) assert.equal(parseDashboardSection(`?kaistream=${s.id}`), s.id);
  assert.equal(parseDashboardSection(pathFor('messages').slice(1)), 'messages');
});
test('a missing or unknown section falls back to Overview, never to a prototype key or path trick', () => {
  for (const bad of ['', '?', '?kaistream=', '?kaistream=nope', '?kaistream=__proto__', '?kaistream=../etc', '?kaistream=constructor', '?other=1']) {
    assert.equal(parseDashboardSection(bad), 'overview', bad);
  }
});
test('the YouTube OAuth return and a push tap carry extra params without changing the section', () => {
  assert.equal(parseDashboardSection('?kaistream=youtube&youtube=ok'), 'youtube');
  assert.equal(parseDashboardSection('?kaistream=messages&c=c0c0c0c0-0000-4000-8000-0000000000aa'), 'messages');
});
test('pathFor never produces anything but a Kaistream section URL for bad input', () => {
  for (const bad of ['', 'x', '../../etc', undefined, null, '/evil']) assert.equal(pathFor(bad), '/?kaistream=overview');
  assert.equal(sectionById('nope').id, 'overview');
});
