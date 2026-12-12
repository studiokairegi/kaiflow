// RUNTIME check of the shared Paystack webhook's Kaistream hand-off. Runs the REAL supabase/functions/paystack-webhook/index.ts under Deno
// against a mock PostgREST that records every request, then asserts where each signed event lands.
//
//   DENO_BIN=deno node scripts/kaistream/webhook-runtime-check.mjs        (needs deno; remote imports are mapped to npm: equivalents)
//
// Not part of `npm test` because CI has no Deno. Exits non-zero on any failed expectation.
import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const DENO = process.env.DENO_BIN || 'deno';
const KEY = 'sk_test_runtimenotreal123';                      // the key ring only accepts sk_test_/sk_live_ + 8 or more letters and digits
const MOCK_PORT = Number(process.env.KS_MOCK_PORT || 4020), FN_PORT = Number(process.env.KS_FN_PORT || 8123);
const entry = fileURLToPath(new URL('../../supabase/functions/paystack-webhook/index.ts', import.meta.url));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ks-webhook-'));
const config = path.join(tmp, 'deno.json');
fs.writeFileSync(config, JSON.stringify({ nodeModulesDir: 'none', imports: { 'https://esm.sh/@supabase/supabase-js@2.45.0': 'npm:@supabase/supabase-js@2.45.0' } }));

const log = [];
const mock = http.createServer((req, res) => {
  let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => {
    log.push(`${req.method} ${req.url.split('?')[0]} [profile:${req.headers['content-profile'] || req.headers['accept-profile'] || 'public'}]`);
    res.setHeader('Content-Type', 'application/json');
    res.end(req.url.includes('rpc/claim_webhook_event') ? '"duplicate"' : '[]');
  });
});
await new Promise((r) => mock.listen(MOCK_PORT, '127.0.0.1', r));
const fn = spawn(DENO, ['run', '--config', config, '--allow-all', entry], {
  cwd: tmp, stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...process.env, DENO_SERVE_ADDRESS: `tcp:127.0.0.1:${FN_PORT}`, PAYSTACK_MODE: 'test', PAYSTACK_TEST_SECRET_KEY: KEY, SUPABASE_URL: `http://127.0.0.1:${MOCK_PORT}`, SUPABASE_SERVICE_ROLE_KEY: 'svc', APP_URL: 'https://kairflow.example' },
});
let up = false, stderr = ''; fn.stderr.on('data', (d) => { stderr += d; if (String(d).includes('Listening')) up = true; });
for (let i = 0; i < 150 && !up; i++) await new Promise((r) => setTimeout(r, 200));
const finish = (code) => { fn.kill(); mock.close(); fs.rmSync(tmp, { recursive: true, force: true }); process.exit(code); };
if (!up) { console.error('function did not start:\n' + stderr.slice(0, 800)); finish(2); }

const post = async (evt, sig) => {
  const raw = JSON.stringify(evt); log.length = 0;
  const r = await fetch(`http://127.0.0.1:${FN_PORT}/`, { method: 'POST', body: raw, headers: { 'x-paystack-signature': sig ?? crypto.createHmac('sha512', KEY).update(raw).digest('hex'), 'content-type': 'application/json' } });
  return { status: r.status, text: await r.text(), calls: [...log] };
};
const kd = 'kd_' + 'ab12'.repeat(8);
let failed = 0;
const check = async (name, fnc) => { try { await fnc(); console.log('PASS:', name); } catch (e) { failed++; console.log('FAIL:', name, '\n   ', e.message.split('\n')[0]); } };

await check('a bad signature is refused (401) before anything is read or written', async () => {
  const r = await post({ event: 'charge.success', data: { id: 1, reference: kd } }, 'deadbeef');
  assert.equal(r.status, 401); assert.deepEqual(r.calls, []);
});
await check('a signed kd_* charge.success is handed to Kaistream: schema kaistream, no Payments table touched', async () => {
  const r = await post({ event: 'charge.success', data: { id: 77, reference: kd, status: 'success', amount: 30000, currency: 'KES' } });
  assert.equal(r.status, 200); assert.equal(r.text, 'duplicate');
  assert.deepEqual(r.calls, ['POST /rest/v1/rpc/claim_webhook_event [profile:kaistream]']);
});
await check('a kd_* refund (reference only in transaction_reference) is also handed over', async () => {
  const r = await post({ event: 'refund.processed', data: { id: 5, reference: 'refund-ref-1', transaction_reference: kd, amount: 100 } });
  assert.equal(r.status, 200); assert.deepEqual(r.calls, ['POST /rest/v1/rpc/claim_webhook_event [profile:kaistream]']);
});
await check('a non-kd reference still takes the original Payments path (public schema), never Kaistream', async () => {
  const r = await post({ event: 'charge.success', data: { id: 9, reference: 'INV-2027-0001', status: 'success', amount: 100, currency: 'KES' } });
  assert.ok(r.calls.some((c) => c.includes('paystack_webhook_events') && c.endsWith('[profile:public]')), r.calls.join(' | '));
  assert.ok(!r.calls.some((c) => c.includes('kaistream')), 'no Kaistream call');
});
console.log(failed ? `${failed} FAILED` : 'ALL WEBHOOK RUNTIME CHECKS PASSED');
finish(failed ? 1 : 0);
