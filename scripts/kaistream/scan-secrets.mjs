#!/usr/bin/env node
// Fails (exit 1) if the repo or a built bundle contains something that looks like a real secret, or if a secret-looking
// name is used as a browser-exposed VITE_ variable. Placeholders such as "sk_test_..." are deliberately not flagged.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, extname, relative } from 'node:path';

// Usage: node scripts/scan-secrets.mjs [dir] [--package]
//   --package  also fail if a real .env file is present (use before zipping/sharing the project).
const args = process.argv.slice(2);
const PACKAGE_MODE = args.includes('--package');
const root = args.find((a) => !a.startsWith('--')) || process.cwd();
const SKIP_DIRS = new Set(['node_modules', '.git', '.wrangler', 'coverage']);
const TEXT_EXT = new Set(['', '.js', '.jsx', '.ts', '.tsx', '.mjs', '.json', '.md', '.sql', '.toml', '.html', '.css', '.txt', '.example', '.yml', '.yaml', '.sh', '.env']);
const PATTERNS = [
  ['Paystack live/test secret key', /\bsk_(?:live|test)_[A-Za-z0-9]{12,}/],
  ['Google OAuth client secret', /\bGOCSPX-[A-Za-z0-9_-]{10,}/],
  ['Google refresh token', /\b1\/\/[0-9A-Za-z_-]{30,}/],
  ['Private key block', /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/],
];
// The Supabase ANON key is a JWT and is public by design; only a JWT whose role is service_role is a leaked secret.
const JWT_RE = /\beyJ[A-Za-z0-9_-]{15,}\.(eyJ[A-Za-z0-9_-]{15,})\.[A-Za-z0-9_-]{10,}/g;
function hasServiceRoleJwt(text) {
  for (const m of text.matchAll(JWT_RE)) {
    try { if (JSON.parse(Buffer.from(m[1].replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8')).role === 'service_role') return true; } catch { /* not a decodable JWT */ }
  }
  return false;
}
const BAD_VITE = /\bVITE_[A-Z0-9_]*(?:SECRET|SERVICE_ROLE|PRIVATE|REFRESH|PASSWORD|TOKEN_HASH)[A-Z0-9_]*/;
const FORBIDDEN_IN_FRONTEND = /VAPID_PRIVATE_KEY|SUPABASE_SERVICE_ROLE_KEY|PAYSTACK_SECRET_KEY|GOOGLE_CLIENT_SECRET|YOUTUBE_STATE_SECRET|CRON_SECRET/;

const findings = [];
function walk(dir) {
  for (const name of readdirSync(dir)) {
    if (SKIP_DIRS.has(name)) continue;
    const p = join(dir, name), st = statSync(p);
    if (st.isDirectory()) { walk(p); continue; }
    if (st.size > 3_000_000 || !(TEXT_EXT.has(extname(name)) || name.startsWith('.env'))) continue;
    const rel = relative(root, p), text = readFileSync(p, 'utf8');
    if (PACKAGE_MODE && /^\.env(\.|$)/.test(name) && name !== '.env.example') findings.push(`${rel}: a real .env file is present (must be git-ignored and never shared)`);
    if (hasServiceRoleJwt(text)) findings.push(`${rel}: contains a Supabase service_role JWT`);
    for (const [label, re] of PATTERNS) if (re.test(text)) findings.push(`${rel}: looks like a ${label}`);
    if (BAD_VITE.test(text)) findings.push(`${rel}: secret-looking name used as a browser-exposed VITE_ variable`);
    const inFrontend = rel.startsWith('src/') || rel.startsWith('dist/') || rel.startsWith('extension/') || rel === 'index.html';
    if (inFrontend && FORBIDDEN_IN_FRONTEND.test(text)) findings.push(`${rel}: references a server-only secret name in frontend/build output`);
  }
}
walk(root);
if (findings.length) { console.error('Secret scan FAILED:\n - ' + findings.join('\n - ')); process.exit(1); }
console.log('Secret scan passed: no secret-looking values and no server-secret names in frontend code.');
