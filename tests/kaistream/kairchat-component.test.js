// Runs the REAL Kair Chat component (React + jsdom, fake timers) against a fake database. Regression tests for Phase D audit D-1, D-2, D-4, D-7, D-8.
import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as esbuild from 'esbuild';
import { JSDOM } from 'jsdom';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'kc-')), 'bundle.mjs');
const stub = path.join(root, 'tests/kaistream/helpers/kairchat-stub-api.js');
const entry = `
import React from 'react';
import { createRoot } from 'react-dom/client';
import { act } from 'react-dom/test-utils';
import KairChat from ${JSON.stringify(path.join(root, 'src/kaistream/dashboard/sections/KairChat.jsx'))};
import { DashContext } from ${JSON.stringify(path.join(root, 'src/kaistream/dashboard/context.js'))};
export async function mount(settings, notes) {
  const el = document.createElement('div'); document.body.appendChild(el);
  await act(async () => { createRoot(el).render(React.createElement(DashContext.Provider, { value: { settings, setNote: (n) => notes.push(n) } }, React.createElement(KairChat, { onNavigate() {} }))); });
  return el;
}
export { db } from ${JSON.stringify(stub)};   // the bundle's own copy of the fake database (a second import would be a different instance)
export { act };   // the SAME React copy as the component (a second copy's act would not flush its updates)
`;
await esbuild.build({
  stdin: { contents: entry, resolveDir: root, loader: 'jsx' }, bundle: true, format: 'esm', platform: 'node', outfile: out, jsx: 'transform',
  loader: { '.css': 'empty', '.js': 'jsx', '.jsx': 'jsx' }, external: ['jsdom'], nodePaths: [path.join(root, 'node_modules')], logLevel: 'error',
  plugins: [{ name: 'stub-api', setup(b) { b.onResolve({ filter: /\/api\.js$/ }, () => ({ path: stub })); } }],
});

const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://x.test/dashboard/kair-chat', pretendToBeVisual: true });
for (const k of ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'Element', 'MutationObserver', 'Event', 'getComputedStyle']) Object.defineProperty(globalThis, k, { value: dom.window[k], configurable: true, writable: true });
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
mock.timers.enable({ apis: ['setInterval', 'setTimeout', 'Date'] });
const { mount, act, db } = await import(pathToFileURL(out).href);

const settings = { show_message: true, message_min_minor: 0, tier2_min_minor: 100000, tier3_min_minor: 500000, blocked_words: [], tts: false, tts_min_minor: 50000, show_youtube: true };
const tick = async (ms) => { await act(async () => { mock.timers.tick(ms); await Promise.resolve(); await Promise.resolve(); }); };
const setHidden = (v) => { Object.defineProperty(document, 'hidden', { value: v, configurable: true }); };
const reset = (n = 60) => { db.events = []; db.calls = []; db.hidden = new Set(); db.replayResult = true; setHidden(false);
  for (let i = 1; i <= n; i++) db.events.push({ id: i, type: 'donation.succeeded', source: 'paystack', created_at: new Date(Date.UTC(2026, 10, 24, 6, 0, i)).toISOString(), name: 'N' + i, message: 'msg ' + i, amount_minor: 10000, currency: 'KES' }); };
const btn = (root, text) => [...root.querySelectorAll('button')].find((b) => b.textContent.includes(text));
const article = (root, name) => [...root.querySelectorAll('article')].find((a) => a.getAttribute('aria-label').startsWith(name + ','));
const click = async (b) => { await act(async () => { b.click(); }); await tick(0); };
const fresh = async (n) => { reset(n); document.body.innerHTML = ''; const notes = []; const el = await mount(settings, notes); await tick(0); return { el, notes }; };

test('D-1: "Load earlier messages" stays gone once the earliest page has been loaded, even after the next refresh', async () => {
  const { el } = await fresh(60);
  assert.equal(el.querySelectorAll('article').length, 50); assert.ok(btn(el, 'Load earlier'));
  await click(btn(el, 'Load earlier'));
  assert.equal(el.querySelectorAll('article').length, 60); assert.equal(btn(el, 'Load earlier'), undefined, 'gone after the last page');
  await tick(5100); await tick(5100);
  assert.equal(btn(el, 'Load earlier'), undefined, 'a refresh of the newest page must not bring it back');
});
test('D-2: hiding an OLDER message updates its button, and it can be shown again', async () => {
  const { el } = await fresh(60);
  await click(btn(el, 'Load earlier'));
  const label = () => [...article(el, 'N3').querySelectorAll('button')].find((b) => /stream/.test(b.textContent) && !/Replay/.test(b.textContent));
  assert.equal(label().textContent, 'Hide text from stream');
  await click(label()); await tick(5100);
  assert.equal(db.hidden.has(3), true); assert.equal(label().textContent, 'Show text on stream', 'the button reflects the new state');
  assert.match(article(el, 'N3').textContent, /Hidden from stream by you/);
  await click(label()); await tick(5100);
  assert.equal(db.hidden.has(3), false, 'second click really un-hides'); assert.equal(label().textContent, 'Hide text from stream');
});
test('D-4: a hidden tab makes no requests; coming back refreshes at once', async () => {
  const { el } = await fresh(5);
  await tick(5100); setHidden(true);
  const before = db.calls.length; await tick(60000);
  assert.equal(db.calls.length - before, 0, 'no polling while hidden');
  setHidden(false); await act(async () => { document.dispatchEvent(new dom.window.Event('visibilitychange')); await Promise.resolve(); });
  assert.ok(db.calls.length > before, 'refreshes when the tab becomes visible again'); assert.ok(el);
});
test('D-7: a fully refunded donation is labelled and cannot be replayed; a partly refunded one is labelled but can', async () => {
  reset(3); db.events[0].refunded = true; db.events[0].refunded_minor = 10000; db.events[1].refunded = false; db.events[1].refunded_minor = 4000;
  document.body.innerHTML = ''; const el = await mount(settings, []); await tick(0);
  const full = article(el, 'N1'), part = article(el, 'N2'), none = article(el, 'N3');
  assert.match(full.textContent, /Refunded/); assert.equal(btn(full, 'Replay').disabled, true);
  assert.match(part.textContent, /Partly refunded/); assert.equal(btn(part, 'Replay').disabled, false);
  assert.doesNotMatch(none.textContent, /refunded/i);
});
test('D-8: replay says so when nothing was replayed, and confirms when it was', async () => {
  const { el, notes } = await fresh(2);
  db.replayResult = false; await click(btn(article(el, 'N1'), 'Replay'));
  assert.match(notes.at(-1), /could not be replayed/);
  db.replayResult = true; await click(btn(article(el, 'N1'), 'Replay'));
  assert.equal(notes.at(-1), 'Replaying on stream.');
});
test.after(() => {
  mock.timers.reset(); dom.window.close();
  // After a FAILED test React/jsdom can keep the process alive; end it once the reporter has flushed (real timer, unref'd so a clean run is untouched).
  setTimeout(() => process.exit(process.exitCode ?? 0), 1500).unref();
});
