import { fileURLToPath } from 'node:url';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { build, buildManifest, parseOrigin } from '../../scripts/kaistream/build-extension.mjs';

const APP = 'https://donations.studiokairegi.com', API = 'https://abcd1234.supabase.co/functions/v1';
const out = fs.mkdtempSync(path.join(os.tmpdir(), 'kd-ext-'));
const built = build(APP, API, out);

test('manifest: MV3, minimal permissions, host permissions are EXACTLY the app and API origins, strict CSP', () => {
  const m = JSON.parse(fs.readFileSync(path.join(out, 'manifest.json'), 'utf8'));
  assert.equal(m.manifest_version, 3); assert.deepEqual(m.permissions.sort(), ['alarms', 'notifications', 'storage']);
  assert.deepEqual(m.host_permissions, [`${APP}/*`, 'https://abcd1234.supabase.co/*']);
  assert.ok(!m.host_permissions.some((h) => /<all_urls>|\*:\/\/\*|\/\/\*\//.test(h)), 'no wildcard hosts');
  for (const bad of ['tabs', 'cookies', 'history', 'webRequest', 'scripting', 'activeTab', 'unlimitedStorage']) assert.ok(!m.permissions.includes(bad), bad);
  const csp = m.content_security_policy.extension_pages; assert.match(csp, /script-src 'self'/); assert.ok(!/unsafe-eval|unsafe-inline|https?:/.test(csp), csp);
  assert.equal(m.background.type, 'module'); assert.ok(!m.externally_connectable && !m.content_scripts && !m.web_accessible_resources, 'nothing exposed to web pages');
});
test('every file the manifest references exists, plus the shared design tokens and chat logic', () => {
  const m = JSON.parse(fs.readFileSync(path.join(out, 'manifest.json'), 'utf8'));
  const refs = [m.action.default_popup, m.background.service_worker, ...Object.values(m.icons), ...Object.values(m.action.default_icon), 'config.js', 'tokens.css', 'popup.js', 'popup.css', 'lib/core.js', 'lib/api.js', 'lib/chat-logic.js'];
  for (const f of refs) assert.ok(fs.existsSync(path.join(out, f)), 'missing ' + f);
  assert.equal(fs.readFileSync(path.join(out, 'lib/chat-logic.js'), 'utf8'), fs.readFileSync(new URL('../../src/kaistream/chat/logic.js', import.meta.url), 'utf8'), 'chat logic is the SAME source as the web app');
  assert.equal(fs.readFileSync(path.join(out, 'tokens.css'), 'utf8'), fs.readFileSync(new URL('../../src/kaistream/tokens.css', import.meta.url), 'utf8'), 'design tokens are the SAME source as the web app');
});
test('config.js holds public URLs only', () => {
  const c = fs.readFileSync(path.join(out, 'config.js'), 'utf8'); assert.match(c, /APP_URL/); assert.match(c, /API_URL/); assert.deepEqual(built.config, { APP_URL: APP, API_URL: API });
  assert.ok(!/key|secret|token|password/i.test(c.replace(/\/\/.*$/m, '')), 'no credential-like fields');
});
test('the built extension passes the repo secret scanner (including the "no server secret names" rule)', () => {
  const r = spawnSync(process.execPath, [fileURLToPath(new URL('../../scripts/kaistream/scan-secrets.mjs', import.meta.url)), out], { encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr + r.stdout);
});
test('no unsafe DOM/eval APIs and no remote code anywhere in the extension source', () => {
  for (const f of ['popup.js', 'background.js', 'lib/core.js', 'lib/api.js', 'lib/dom.js', 'lib/storage.js']) {
    const code = fs.readFileSync(path.join(out, f), 'utf8').replace(/\/\/.*$/gm, '');
    for (const bad of [/\binnerHTML\b/, /\bouterHTML\b/, /insertAdjacentHTML/, /document\.write/, /\beval\s*\(/, /new Function/, /importScripts/, /<script/i, /https?:\/\/(?!www\.w3\.org)[a-z0-9.-]+\.[a-z]{2,}/i]) assert.ok(!bad.test(code), `${f} matches ${bad}`);
  }
  assert.ok(!/<script[^>]*>[^<]+<\/script>|\son[a-z]+=/.test(fs.readFileSync(path.join(out, 'popup.html'), 'utf8')), 'popup.html has no inline scripts or handlers');
});
test('the build refuses insecure or invalid URLs, and allows http only for localhost', () => {
  assert.throws(() => buildManifest('{}', 'http://donations.example', API), /https/); assert.throws(() => buildManifest('{}', APP, 'ftp://x.example'), /https/);
  assert.throws(() => buildManifest('{}', 'not a url', API), /valid URL/); assert.throws(() => parseOrigin('X', 'javascript:alert(1)'), /https|valid/);
  assert.doesNotThrow(() => buildManifest('{"host_permissions":[]}', 'http://localhost:5173', 'http://127.0.0.1:54321/functions/v1'));
  assert.deepEqual(buildManifest('{}', APP, APP).manifest.host_permissions, [`${APP}/*`], 'duplicate origins are collapsed');
});

test('the manifest requires Chrome 120 (the 30-second alarm) and keeps its permissions minimal', () => {
  const m = JSON.parse(fs.readFileSync(path.join(out, 'manifest.json'), 'utf8'));
  assert.equal(m.minimum_chrome_version, '120'); assert.deepEqual([...m.permissions].sort(), ['alarms', 'notifications', 'storage']);
});
