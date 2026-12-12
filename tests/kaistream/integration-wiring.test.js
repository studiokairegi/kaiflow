import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isKaistreamReference } from '../../supabase/functions/_shared/kaistream/handlers.ts';

// STATIC checks on how Kaistream plugs into KairFlow. The Edge Functions run on Deno (not available in CI here), so these pin the contracts
// that a refactor could silently break: ordering in the shared webhook, function config, namespacing, and "no second service worker".
const root = fileURLToPath(new URL('../../', import.meta.url));
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
const FUNCTIONS = ['donate', 'donation-confirm', 'overlay-feed', 'youtube', 'youtube-callback', 'youtube-poll', 'supporter-chat', 'extension-api', 'push-dispatch'];

test('isKaistreamReference recognises only kd_<32 hex>, never a Payments or Finance V3 reference', () => {
  assert.equal(isKaistreamReference('kd_' + 'a1'.repeat(16)), true);
  for (const bad of ['KRL3-0001', 'INV-2027-0001', 'kd_' + 'a1'.repeat(15), 'kd_' + 'A1'.repeat(16), 'kd_' + 'a1'.repeat(16) + 'x', ' kd_' + 'a1'.repeat(16), '', null, undefined, 42, {}]) assert.equal(isKaistreamReference(bad), false, String(bad));
});

test('the shared Paystack webhook delegates kd_* ONLY after the signature is proven, and before any Payments table is written', () => {
  const s = read('supabase/functions/paystack-webhook/index.ts');
  const sig = s.indexOf('if (!authn) return reply(401'), kd = s.indexOf('.some(isKaistreamReference)'), v3 = s.indexOf('if (isV3Reference(reference))');
  assert.ok(sig > 0 && kd > sig, 'delegation sits after the signature check');
  assert.ok(kd > v3, 'after the Finance V3 branch, which is untouched');
  assert.ok(s.indexOf('processKaistreamWebhookEvent({', sig) < s.indexOf('.upsert({ event_key', sig), 'delegation returns before the Payments event row is written');
  assert.match(s, /return await processKaistreamWebhookEvent\(/, 'its response is returned, so a failure is retried by Paystack');
  assert.match(s, /kaistreamPaystack\(cfg\.secretKey/, 'verification uses the key that signed the event (test or live), not a second configuration');
  for (const f of ['transaction_reference', 'transaction?.reference', 'data.reference'].map((x) => x.replace('data.', 'kdData.'))) assert.ok(s.includes(f), `checks ${f}`);
});

test('every Kaistream function exists, is namespaced, and imports only Kaistream shared code (no clash with KairFlow _shared/cors.ts or crypto.ts)', () => {
  for (const f of FUNCTIONS) {
    const src = read(`supabase/functions/kaistream-${f}/index.ts`);
    assert.ok(!/\.\.\/_shared\/(?!kaistream\/)/.test(src), `${f} imports a KairFlow-level _shared module`);
    assert.match(src, /_shared\/kaistream\//);
  }
  const shared = fs.readdirSync(path.join(root, 'supabase/functions/_shared/kaistream')).filter((x) => x.endsWith('.ts') && !/\.test\./.test(x));
  for (const f of shared) {
    const src = read(`supabase/functions/_shared/kaistream/${f}`);
    for (const m of src.matchAll(/from '(\.\.?\/[^']+)'/g)) assert.ok(m[1].startsWith('./') || m[1] === '../paystack_core.ts', `${f} imports ${m[1]}`);   // the only KairFlow module it may use is the Paystack key ring
  }
  for (const old of ['donate', 'donation-confirm', 'overlay-feed', 'youtube', 'youtube-callback', 'youtube-poll', 'supporter-chat', 'extension-api', 'push-dispatch', 'paystack-webhook']) {
    if (old === 'paystack-webhook') continue;
    assert.ok(!fs.existsSync(path.join(root, 'supabase/functions', old)), `un-namespaced function ${old} must not exist`);
  }
});

test('config.toml: public Kaistream functions are verify_jwt = false, the owner-only youtube function keeps the default (JWT required)', () => {
  const toml = read('supabase/config.toml');
  for (const f of FUNCTIONS.filter((x) => x !== 'youtube')) assert.match(toml, new RegExp(`\\[functions\\.kaistream-${f}\\]\\s*\\nverify_jwt = false`), f);
  assert.ok(!/\[functions\.kaistream-youtube\]/.test(toml), 'kaistream-youtube must not disable JWT verification');
});

test('config.toml serves the kaistream schema through the Data API, next to the defaults', () => {
  const toml = read('supabase/config.toml');
  const m = /\[api\]\s*\n(?:#[^\n]*\n)*schemas = \[([^\]]*)\]/.exec(toml);
  assert.ok(m, 'an [api] block with schemas');
  const schemas = m[1].split(',').map((x) => x.trim().replace(/"/g, ''));
  assert.deepEqual(schemas, ['public', 'graphql_public', 'kaistream']);
  assert.match(toml, /extra_search_path = \["public", "extensions"\]/);
});

test('Kaistream reads the shared Paystack key ring, never a private PAYSTACK_SECRET_KEY, and talks to its own schema', () => {
  const lib = read('supabase/functions/_shared/kaistream/lib.ts');
  assert.match(lib, /resolvePaystackConfig\(env\)/); assert.ok(!/PAYSTACK_SECRET_KEY/.test(lib));
  assert.match(lib, /db: \{ schema: 'kaistream' \}/);
  assert.match(lib, /Deno\.env\.get\(`KAISTREAM_\$\{k\}`\) \?\? Deno\.env\.get\(k\)/, 'KAISTREAM_<NAME> overrides the shared secret of the same name');
  for (const f of fs.readdirSync(path.join(root, 'supabase/functions/_shared/kaistream'))) if (f.endsWith('.ts')) assert.ok(!/PAYSTACK_SECRET_KEY/.test(read(`supabase/functions/_shared/kaistream/${f}`)), f);
});

test('the browser reuses KairFlow\u2019s ONE Supabase client and ONE service worker; Kaistream creates neither', () => {
  const walk = (d) => fs.readdirSync(path.join(root, d), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : /\.(js|jsx)$/.test(e.name) ? [path.join(d, e.name)] : []));
  for (const f of walk('src/kaistream')) {
    const s = read(f);
    assert.ok(!/createClient\(/.test(s), `${f} creates its own Supabase client`);
    assert.ok(!/localStorage\.(set|get)Item\(['"](sb-|supabase)/.test(s), f);
  }
  assert.match(read('src/kaistream/api.js'), /from '\.\.\/supabaseClient\.js'/);
  assert.match(read('src/kaistream/push.js'), /register\('\/sw\.js'\)/, 'push registers KairFlow\u2019s /sw.js');
  assert.ok(!fs.existsSync(path.join(root, 'src/kaistream/main.jsx')) && !fs.existsSync(path.join(root, 'public/theme-init.js')));
});

test('Kaistream CSS is scoped: every rule sits under .ks-root (or is an overlay-only html/body rule)', () => {
  for (const f of ['tokens.css', 'styles.css', 'dashboard/dashboard.css', 'chat/chat.css']) {
    const css = read(`src/kaistream/${f}`).replace(/\/\*[\s\S]*?\*\//g, '');
    // flatten at-rule wrappers by checking each selector list that precedes a declaration block
    for (const m of css.matchAll(/(^|[}{;])\s*([^@{}\n;][^{}]*)\{/g)) {
      const sel = m[2].trim();
      if (/^(from|to|\d+(\.\d+)?%)(\s*,\s*(from|to|\d+(\.\d+)?%))*$/.test(sel)) continue;   // keyframe steps
      for (const one of sel.split(',').map((x) => x.trim()).filter(Boolean)) assert.ok(one.startsWith('.ks-root') || /^(html|body)\.overlay\b/.test(one), `${f}: unscoped selector "${one}"`);
    }
  }
});

test('KairFlow gating: Kaistream is Master-only and admin-only in the UI, and the tab is absent for everyone else', () => {
  assert.match(read('src/studio/access.js'), /allowed\.push\("kaistream"\)/);
  assert.match(read('src/kaistream/access.js'), /settings\?\.isAdmin === true/);
  const app = read('src/App.jsx');
  assert.match(app, /visibleWorkspaces\.includes\("kaistream"\) && canAccessKaistream\(settings\)/);
  assert.equal((app.match(/<KaistreamModule\b/g) || []).length, 1, 'rendered once, behind the same gate');
});

test('regressions found by rendering in a real browser: transparent OBS pages, no host-page strip, embedded states sized to content', () => {
  const css = read('src/kaistream/styles.css');
  assert.match(css, /html\.overlay \.ks-root \{[^}]*background: transparent !important/, 'OBS sources must not paint an opaque .ks-root (the old <body> rule moved onto it)');
  assert.match(css, /\.ks-root \{ display: flow-root; \}/, 'children\u2019s margins must stay inside .ks-root, or KairFlow\u2019s page colour shows above and below the card');
  assert.match(css, /\.ks-root:not\(\.ks-embedded\) \{ min-height: 100vh; \}/);
  const dash = read('src/kaistream/dashboard/DashboardApp.jsx');
  const roots = dash.match(/<KsRoot\b[^>]*>/g) || [];
  assert.equal(roots.length, 4, 'signed-out, loading, setup and main states');
  for (const r of roots) assert.match(r, /ks-embedded/, `${r} would fill the viewport inside KairFlow`);
});
