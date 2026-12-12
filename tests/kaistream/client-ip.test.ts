// Phase F audit F-4: the deployment can name the ONE header that carries the real client address.
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { clientIp, overLimit, setTrustedIpHeader } from '../../supabase/functions/_shared/kaistream/http.ts';

const H = (o: Record<string, string>) => new Headers(o);
afterEach(() => setTrustedIpHeader(null));

test('unset: the best-effort order is unchanged (cf-connecting-ip, x-real-ip, first x-forwarded-for, then "unknown")', () => {
  assert.equal(clientIp(H({ 'cf-connecting-ip': '1.1.1.1', 'x-real-ip': '2.2.2.2', 'x-forwarded-for': '3.3.3.3' })), '1.1.1.1');
  assert.equal(clientIp(H({ 'x-real-ip': '2.2.2.2', 'x-forwarded-for': '3.3.3.3' })), '2.2.2.2');
  assert.equal(clientIp(H({ 'x-forwarded-for': '3.3.3.3, 4.4.4.4' })), '3.3.3.3'); assert.equal(clientIp(H({})), 'unknown');
});
test('set: only the named header is believed; a client rotating every OTHER header changes nothing', () => {
  setTrustedIpHeader('x-real-ip');
  const a = clientIp(H({ 'x-real-ip': '9.9.9.9', 'cf-connecting-ip': '1.1.1.1', 'x-forwarded-for': '3.3.3.3' }));
  const b = clientIp(H({ 'x-real-ip': '9.9.9.9', 'cf-connecting-ip': '7.7.7.7', 'x-forwarded-for': '8.8.8.8' }));
  assert.equal(a, '9.9.9.9'); assert.equal(b, '9.9.9.9');
});
test('set but absent: everyone shares one "unknown" bucket (fails closed), it never means "no limit"', () => {
  setTrustedIpHeader('x-real-ip'); assert.equal(clientIp(H({ 'cf-connecting-ip': '1.1.1.1' })), 'unknown'); assert.equal(clientIp(H({})), 'unknown');
});
test('"x-forwarded-for:last" takes the entry a single trusted proxy appended, not the one a client can write', () => {
  setTrustedIpHeader('x-forwarded-for:last');
  assert.equal(clientIp(H({ 'x-forwarded-for': '6.6.6.6, 5.5.5.5, 203.0.113.9' })), '203.0.113.9'); assert.equal(clientIp(H({ 'x-forwarded-for': '203.0.113.9' })), '203.0.113.9');
  setTrustedIpHeader('x-forwarded-for'); assert.equal(clientIp(H({ 'x-forwarded-for': '6.6.6.6, 203.0.113.9' })), '6.6.6.6', 'without :last it is the first entry');
});
test('the setting is validated: odd values are ignored and the default order applies', () => {
  for (const bad of ['', '  ', 'x real ip', 'x-real-ip:first', 'a'.repeat(65), 'x-ip;drop', null, undefined]) { setTrustedIpHeader(bad as any); assert.equal(clientIp(H({ 'x-real-ip': '2.2.2.2' })), '2.2.2.2', String(bad)); }
  setTrustedIpHeader('X-Real-IP'); assert.equal(clientIp(H({ 'x-real-ip': '2.2.2.2', 'cf-connecting-ip': '1.1.1.1' })), '2.2.2.2', 'case-insensitive');
});
test('end to end through the limiter: with the setting, rotating spoofable headers can no longer dodge a per-address limit', async () => {
  const counts = new Map<string, number>(); const store = { rateLimit: async (k: string, _w: number, m: number) => { const n = (counts.get(k) ?? 0) + 1; counts.set(k, n); return n <= m; } };
  const run = async (trusted: boolean) => { counts.clear(); setTrustedIpHeader(trusted ? 'x-real-ip' : null); let refused = 0;
    for (let i = 1; i <= 16; i++) if (await overLimit(store, [['donate-ip', clientIp(H({ 'x-real-ip': '9.9.9.9', 'cf-connecting-ip': `203.0.113.${i}` })), 600, 10]])) refused++; return refused; };
  assert.equal(await run(false), 0, 'without the setting a rotating cf-connecting-ip evades the limit (the gap)');
  assert.equal(await run(true), 6, 'with it, the 11th to 16th attempts are refused');
});
test('every function module loads lib.ts, which applies TRUSTED_IP_HEADER at start-up', () => {
  assert.match(fs.readFileSync(new URL('../../supabase/functions/_shared/kaistream/lib.ts', import.meta.url), 'utf8'), /setTrustedIpHeader\(env\.get\('TRUSTED_IP_HEADER'\)\)/);
  for (const f of ['donate', 'donation-confirm', 'overlay-feed', 'supporter-chat', 'extension-api']) assert.match(fs.readFileSync(new URL(`../../supabase/functions/kaistream-${f}/index.ts`, import.meta.url), 'utf8'), /_shared\/kaistream\/lib\.ts/, f);
});
