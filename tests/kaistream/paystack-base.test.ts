import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { paystackClient, resolvePaystackBase } from '../../supabase/functions/_shared/kaistream/paystack.ts';

const REAL = 'https://api.paystack.co';

test('no override, or an empty one, uses the real Paystack API', () => {
  assert.equal(resolvePaystackBase(undefined), REAL);
  assert.equal(resolvePaystackBase(null), REAL);
  assert.equal(resolvePaystackBase(''), REAL);
  assert.equal(resolvePaystackBase('   '), REAL);
});

test('only loopback and docker-host http addresses are honoured', () => {
  assert.equal(resolvePaystackBase('http://127.0.0.1:4010'), 'http://127.0.0.1:4010');
  assert.equal(resolvePaystackBase('http://localhost:4010/'), 'http://localhost:4010');
  assert.equal(resolvePaystackBase('http://host.docker.internal:4010'), 'http://host.docker.internal:4010');
});

test('any other value falls back to the real API, so the secret key can never be sent to a third party', () => {
  for (const bad of [
    'https://evil.example.com', 'http://evil.example.com:4010', 'http://127.0.0.1', 'http://127.0.0.1.evil.com:4010',
    'http://localhost.evil.com:4010', 'http://user@127.0.0.1:4010', 'http://127.0.0.1:4010@evil.com', 'https://127.0.0.1:4010',
    'http://127.0.0.1:4010/\nHost: evil', 'ftp://127.0.0.1:4010', 'http://[::1]:4010', 'http://10.0.0.5:4010', 'http://api.paystack.co:80',
  ]) assert.equal(resolvePaystackBase(bad), REAL, bad);
});

test('the client really sends its requests to the override and signs them with the secret', async () => {
  const seen: { url?: string; auth?: string; method?: string }[] = [];
  const srv = http.createServer((req, res) => {
    seen.push({ url: req.url, auth: String(req.headers.authorization), method: req.method });
    res.setHeader('Content-Type', 'application/json');
    if (req.url === '/transaction/initialize') res.end(JSON.stringify({ status: true, data: { authorization_url: 'https://checkout.paystack.com/abc', access_code: 'access123', reference: 'kd_' + 'a'.repeat(32) } }));
    else res.end(JSON.stringify({ status: true, data: { status: 'abandoned', reference: 'kd_' + 'a'.repeat(32), amount: 500, currency: 'KES' } }));
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()));
  const port = (srv.address() as { port: number }).port;
  try {
    const c = paystackClient('sk_test_x', `http://127.0.0.1:${port}`);
    const init = await c.initialize({ email: 'a@b.co', amount: 500, currency: 'KES', reference: 'kd_' + 'a'.repeat(32), callback_url: 'https://x.test/thanks', metadata: {} } as never);
    assert.equal(init.authorization_url, 'https://checkout.paystack.com/abc');
    await c.verify('kd_' + 'a'.repeat(32));
    assert.deepEqual(seen.map((s) => `${s.method} ${s.url}`), ['POST /transaction/initialize', 'GET /transaction/verify/kd_' + 'a'.repeat(32)]);
    assert.ok(seen.every((s) => s.auth === 'Bearer sk_test_x'));
  } finally { srv.close(); }
});
