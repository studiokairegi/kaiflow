import test from 'node:test';
import assert from 'node:assert/strict';
import { parseKaistreamPath, KS_PREFIX } from '../../src/kaistream/routes.js';

const TOKEN = 'ab'.repeat(24);
test('only /kaistream paths are Kaistream: everything else belongs to KairFlow and returns null', () => {
  for (const p of ['/', '/pay/abc', '/portfolio/x', '/kaistreams', '/kaistream-evil', '/x/kaistream', '/dashboard', '']) assert.equal(parseKaistreamPath(p), null, p);
});
test('public pages', () => {
  assert.deepEqual(parseKaistreamPath('/kaistream'), { page: 'donate', props: {} });
  assert.deepEqual(parseKaistreamPath('/kaistream/'), { page: 'donate', props: {} });
  assert.equal(parseKaistreamPath('/kaistream/thanks').page, 'thanks');
  assert.equal(parseKaistreamPath('/kaistream/messages/').page, 'messages');
  assert.deepEqual(parseKaistreamPath('/kaistream/l/summer-drive'), { page: 'donate', props: { link: 'summer-drive' } });
  assert.equal(KS_PREFIX, '/kaistream');
});
test('OBS sources take a 48-hex token and are flagged as overlay (transparent page)', () => {
  assert.deepEqual(parseKaistreamPath(`/kaistream/overlay/${TOKEN}`), { page: 'overlay', props: { token: TOKEN }, overlay: true });
  assert.deepEqual(parseKaistreamPath(`/kaistream/panel/${TOKEN}`), { page: 'panel', props: { token: TOKEN }, overlay: true });
});
test('a malformed or missing OBS token renders a blank transparent page and makes no requests', () => {
  for (const p of ['/kaistream/overlay', '/kaistream/overlay/short', `/kaistream/panel/${TOKEN.toUpperCase()}`, `/kaistream/overlay/${TOKEN}z`, '/kaistream/overlay/%00']) {
    const r = parseKaistreamPath(p);
    assert.equal(r.page, 'blank', p); assert.equal(r.overlay, true);
  }
});
test('unknown sub-paths show the donation page (as the standalone app did) and never an owner page', () => {
  for (const p of ['/kaistream/nope', '/kaistream/dashboard', '/kaistream/a/b/c']) assert.equal(parseKaistreamPath(p).page, 'donate', p);
});
