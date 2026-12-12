// RUNTIME check of the real kaistream-donate function under Deno, against a mock PostgREST and a mock FX provider that record every request.
//
//   DENO_BIN=deno node scripts/kaistream/donate-runtime-check.mjs        (needs deno; not part of `npm test` because CI has no Deno)
//
// It proves what the unit tests (which inject fakes) cannot: the module-level FX throttle, the real provider call, the schema header on every
// database call, and that a provider outage with no stored rate fails closed (503), never with a guessed price.
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const DENO = process.env.DENO_BIN || 'deno';
const entry = fileURLToPath(new URL('../../supabase/functions/kaistream-donate/index.ts', import.meta.url));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ks-donate-'));
const config = path.join(tmp, 'deno.json');
fs.writeFileSync(config, JSON.stringify({ nodeModulesDir: 'none', imports: { 'https://esm.sh/@supabase/supabase-js@2.45.0': 'npm:@supabase/supabase-js@2.45.0' } }));
const MOCK = 4030, FN_A = 8131, FN_B = 8132, ORIGIN = 'https://kairflow.example';

const creator = { id: 'c0c0c0c0-0000-4000-8000-000000000001', slug: 'studiokairegi', display_name: 'Studio Kairegi', bio: 'b', currency: 'KES', suggested_amounts: [], min_amount_minor: 5000, max_amount_minor: 50000000, goal: { enabled: false }, alert_settings: { fireworks_min_minor: 100000 }, is_active: true, overlay_last_seen: null };
let log = [], stored = null, fxMode = 'ok', fxHits = 0;
const mock = http.createServer((req, res) => {
  let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => {
    const u = req.url.split('?')[0]; res.setHeader('Content-Type', 'application/json');
    if (u === '/fx') { fxHits++; if (fxMode === 'down') { res.statusCode = 503; return res.end('{}'); } return res.end(JSON.stringify({ result: 'success', time_last_update_unix: Math.floor(Date.now() / 1000), rates: { KES: 100 } })); }
    const body = b ? JSON.parse(b) : {}; const profile = req.headers['content-profile'] || req.headers['accept-profile'] || 'public';
    log.push({ u, profile, body });
    if (u === '/rest/v1/creators') return res.end(JSON.stringify(creator));
    if (u === '/rest/v1/youtube_state' || u === '/rest/v1/donations') return res.end('[]');
    if (u === '/rest/v1/rpc/rate_limit_hit') return res.end('true');
    if (u === '/rest/v1/rpc/fx_snapshot_save') { stored = body.p_rate; return res.end('"saved"'); }
    if (u === '/rest/v1/rpc/donation_quote_create') {
      if (stored === null) { res.statusCode = 400; return res.end(JSON.stringify({ code: '55000', details: 'fx_unavailable', message: 'No reliable exchange rate right now. Please try again in a few minutes.' })); }
      return res.end(JSON.stringify({ quote_id: '00000000-0000-4000-8000-000000000001', usd_minor: body.p_usd_minor, kes_minor: Math.round(body.p_usd_minor * stored), rate: String(stored), rate_date: '2026-12-05', expires_at: new Date(Date.now() + 900000).toISOString() }));
    }
    res.end('[]');
  });
});
await new Promise((r) => mock.listen(MOCK, '127.0.0.1', r));
const start = async (port) => {
  const fn = spawn(DENO, ['run', '--config', config, '--allow-all', entry], { cwd: tmp, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, DENO_SERVE_ADDRESS: `tcp:127.0.0.1:${port}`, SUPABASE_URL: `http://127.0.0.1:${MOCK}`, SUPABASE_SERVICE_ROLE_KEY: 'svc', APP_URL: ORIGIN, PAYSTACK_MODE: 'test', PAYSTACK_TEST_SECRET_KEY: 'sk_test_runtimenotreal123', FX_PROVIDER_URL: `http://127.0.0.1:${MOCK}/fx`, CREATOR_SLUG: 'studiokairegi' } });
  let up = false, err = ''; fn.stderr.on('data', (d) => { err += d; if (String(d).includes('Listening')) up = true; });
  for (let i = 0; i < 150 && !up; i++) await new Promise((r) => setTimeout(r, 200));
  if (!up) { console.error('function did not start:\n' + err.slice(0, 800)); process.exit(2); }
  return fn;
};
const post = async (port, search, body) => {
  log = []; const r = await fetch(`http://127.0.0.1:${port}/${search}`, { method: 'POST', headers: { 'content-type': 'application/json', origin: ORIGIN }, body: JSON.stringify(body) });
  return { status: r.status, json: await r.json().catch(() => null), log: [...log] };
};
let failed = 0;
const check = async (name, f) => { try { await f(); console.log('PASS:', name); } catch (e) { failed++; console.log('FAIL:', name, '\n   ', e.message.split('\n')[0]); } };

const a = await start(FN_A);
await check('GET offers the USD presets', async () => {
  const r = await fetch(`http://127.0.0.1:${FN_A}/`, { headers: { origin: ORIGIN } }); const j = await r.json();
  assert.equal(r.status, 200); assert.deepEqual(j.usd_presets_minor, [200, 500, 1000, 2500]); assert.equal(j.currency, 'KES');
});
await check('first quote: the provider is asked, the snapshot is saved, the quote is made, all in schema kaistream', async () => {
  fxHits = 0; const r = await post(FN_A, '?action=quote', { usd_amount: '5' });
  assert.equal(r.status, 200); assert.deepEqual([r.json.quote.usd_minor, r.json.quote.kes_minor, r.json.quote.currency], [500, 50000, 'KES']);
  assert.equal(fxHits, 1);
  const calls = r.log.filter((c) => c.u.includes('/rpc/fx_snapshot_save') || c.u.includes('/rpc/donation_quote_create'));
  assert.deepEqual(calls.map((c) => c.u.split('/').pop()), ['fx_snapshot_save', 'donation_quote_create']);
  assert.equal(calls[0].body.p_rate, 100); assert.equal(calls[1].body.p_usd_minor, 500);
  assert.ok(r.log.every((c) => c.profile === 'kaistream'), 'every database call targets schema kaistream: ' + r.log.map((c) => c.u + ' ' + c.profile).join(' | '));
});
await check('more quotes inside the window do NOT hit the provider again (one throttle per instance, not per request)', async () => {
  fxHits = 0; for (const usd of ['2', '10', '25', '7.5']) assert.equal((await post(FN_A, '?action=quote', { usd_amount: usd })).status, 200);
  assert.equal(fxHits, 0);
});
await check('the browser cannot influence the price: extra fields are ignored', async () => {
  const r = await post(FN_A, '?action=quote', { usd_amount: '5', rate: 1, kes_minor: 1, currency: 'USD' });
  assert.equal(r.json.quote.kes_minor, 50000);
  assert.deepEqual(r.log.find((c) => c.u.includes('donation_quote_create')).body, { p_usd_minor: 500 });
});
await check('below $1 is refused before the database is asked for a price', async () => {
  const r = await post(FN_A, '?action=quote', { usd_amount: '0.50' });
  assert.equal(r.status, 400); assert.ok(!r.log.some((c) => c.u.includes('donation_quote_create')));
});
a.kill();

// a fresh instance with the provider DOWN and nothing stored: the quote must fail closed
stored = null; fxMode = 'down';
const b = await start(FN_B);
await check('provider down and no stored rate: 503 fx_unavailable, never a guessed price', async () => {
  const r = await post(FN_B, '?action=quote', { usd_amount: '5' });
  assert.equal(r.status, 503); assert.equal(r.json.code, 'fx_unavailable'); assert.ok(!r.json.quote);
});
b.kill(); mock.close(); fs.rmSync(tmp, { recursive: true, force: true });
console.log(failed ? `${failed} FAILED` : 'ALL DONATE RUNTIME CHECKS PASSED');
process.exit(failed ? 1 : 0);
