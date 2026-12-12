// Runs the REAL built popup (popup.js + its libraries) in jsdom against a fake chrome and a fake server.
// Regression tests for Phase E audit E-4, E-7, E-9 and E-10.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { JSDOM } from 'jsdom';
import { build } from '../../scripts/kaistream/build-extension.mjs';

const APP = 'https://donations.studiokairegi.com', API = 'https://abcd1234.supabase.co/functions/v1', ID = 'abcdefghijklmnopabcdefghijklmnop';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kd-popup-')); build(APP, API, dir);
const TOKEN = 'a'.repeat(64);
const wait = (ms = 25) => new Promise((r) => setTimeout(r, ms));
let seq = 0;

async function open({ store = {}, server }) {
  const dom = new JSDOM('<!doctype html><html><body><div id="app"></div></body></html>', { url: 'chrome-extension://' + ID + '/popup.html' });
  for (const k of ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'Event']) Object.defineProperty(globalThis, k, { value: dom.window[k], configurable: true, writable: true });
  const mem = { ...store }; const badge = { text: null }; const calls = [];
  globalThis.chrome = {
    storage: { local: { get: (k, cb) => cb(Object.fromEntries((Array.isArray(k) ? k : [k]).filter((x) => x in mem).map((x) => [x, mem[x]]))), set: (o, cb) => { Object.assign(mem, o); cb?.(); }, remove: (k, cb) => { (Array.isArray(k) ? k : [k]).forEach((x) => delete mem[x]); cb?.(); } } },
    runtime: { id: ID, lastError: null, sendMessage: (_m, cb) => cb?.(), getManifest: () => ({ version: '0.1.1' }) },
    action: { setBadgeText: ({ text }) => { badge.text = text; } },
  };
  globalThis.fetch = async (_url, init) => { const body = JSON.parse(init.body); calls.push(body); if (server === 'offline') throw new Error('down'); const r = server(body); return { status: r.status ?? 200, json: async () => r.json ?? {} }; };
  await import(pathToFileURL(path.join(dir, 'popup.js')).href + '?n=' + (++seq));
  await wait();
  const $ = (sel) => document.querySelector(sel); const text = () => document.getElementById('app').textContent;
  const click = async (el) => { el.click(); await wait(40); };
  return { mem, badge, calls, $, text, click };
}
const status = (over = {}) => ({ creator_name: 'Kairegi', currency: 'KES', today: { gross_minor: 0, refunded_minor: 0, fees_minor: 0, count: 0 }, week: { gross_minor: 0, refunded_minor: 0, fees_minor: 0, count: 0 }, recent: [], unread: 0, overlay_last_seen: new Date().toISOString(), youtube: { connected: false }, ...over });

test('E-4: pairing refused with 403 shows the exact origin to add to EXTENSION_ORIGINS', async () => {
  const p = await open({ server: () => ({ status: 403, json: { error: 'Origin not allowed' } }) });
  p.$('#code').value = 'ABCDE-FGHJK'; await p.click(p.$('button.primary'));
  assert.match(p.text(), new RegExp(`chrome-extension://${ID}`)); assert.match(p.text(), /EXTENSION_ORIGINS/); assert.doesNotMatch(p.text(), /Origin not allowed/);
});
test('E-4: a stored "blocked" health shows the same help at the top of the popup', async () => {
  const p = await open({ store: { token: TOKEN, health: 'blocked' }, server: () => ({ json: status() }) });
  assert.match(p.text(), new RegExp(`chrome-extension://${ID}`));
});
test('E-4: a 403 while loading a tab explains it instead of a bare "Origin not allowed"', async () => {
  const p = await open({ store: { token: TOKEN }, server: () => ({ status: 403, json: { error: 'Origin not allowed' } }) });
  assert.match(p.text(), /EXTENSION_ORIGINS/);
});
test('E-7: the Live tab says OBS is "Connected" (not "Receiving") and no longer says Kair Chat is unavailable', async () => {
  const p = await open({ store: { token: TOKEN }, server: () => ({ json: status() }) });
  await p.click(p.$('#tab-live'));
  assert.match(p.text(), /OBS overlay/); assert.match(p.text(), /Connected/); assert.doesNotMatch(p.text(), /Receiving/);
  assert.match(p.text(), /Kair Chat is in the dashboard/); assert.doesNotMatch(p.text(), /Kair Chat and Live Gifting are not available/);
});
test('E-9: if the server cannot be told, the device is NOT silently dropped; "Disconnect anyway" then disconnects this browser', async () => {
  let reach = false;
  const p = await open({ store: { token: TOKEN }, server: (b) => (b.action === 'logout' && !reach ? { status: 500, json: {} } : { json: b.action === 'logout' ? { ok: true } : status() }) });
  await p.click(p.$('#tab-settings'));
  const out = [...document.querySelectorAll('button')].find((b) => /Disconnect this device/.test(b.textContent));
  await p.click(out);
  assert.ok(p.mem.token, 'the token is kept after a failed logout'); assert.match(p.text(), /still listed in the dashboard/); assert.match(out.textContent, /Disconnect anyway/);
  await p.click(out);
  assert.equal(p.mem.token, undefined, 'the second press disconnects this browser'); assert.match(p.text(), /Connect this browser/);
});
test('E-9: when the server confirms the logout, the device is disconnected at once', async () => {
  const p = await open({ store: { token: TOKEN }, server: (b) => ({ json: b.action === 'logout' ? { ok: true } : status() }) });
  await p.click(p.$('#tab-settings')); await p.click([...document.querySelectorAll('button')].find((b) => /Disconnect this device/.test(b.textContent)));
  assert.equal(p.mem.token, undefined); assert.ok(p.calls.some((c) => c.action === 'logout'));
});
test('E-10: opening the popup on the pairing screen after a revoke clears the "!" badge and the revoked flag', async () => {
  const p = await open({ store: { health: 'revoked' }, server: () => ({ json: {} }) });
  assert.equal(p.badge.text, ''); assert.equal(p.mem.health, 'unpaired');
});
