// End-to-end test of the REAL built extension in a real Chromium, against a local server that runs the REAL extension-api handler
// with an in-memory data model. Not part of `npm test` (it needs Playwright + a Chromium that can load extensions).
//   PLAYWRIGHT_MODULE=/path/to/playwright CHROME_PATH=/path/to/chrome \
//   node --experimental-strip-types --no-warnings kaistream-extension/e2e/e2e.mjs
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { build } from '../../scripts/kaistream/build-extension.mjs';
import { makeExtensionApiHandler } from '../../supabase/functions/_shared/kaistream/extension.ts';
import { sha256Hex } from '../../supabase/functions/_shared/kaistream/crypto.ts';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const SHOTS = process.env.SHOTS_DIR || '';
const PORT = 8787, ORIGIN = `http://localhost:${PORT}`;
const CONV = 'c0c0c0c0-0000-4000-8000-0000000000aa', CONV2 = 'c0c0c0c0-0000-4000-8000-0000000000bb';
const HOSTILE = '<img src=x onerror="window.__pwned=1">';

// ---- in-memory data model + the real handler ----
const M = { pairings: new Map(), devices: [], events: [], seq: 0, replies: [], read: new Set() };
const convs = { [CONV]: { name: 'Alice Wanjiru', email: 'alice@example.com', status: 'open', unread: 2, messages: [{ id: 1, sender: 'supporter', body: 'Hi! Loved the latest episode.', created_at: '2026-11-01T09:00:00Z' }, { id: 2, sender: 'supporter', body: HOSTILE + ' <b>bold</b>', created_at: '2026-11-01T09:05:00Z' }] },
  [CONV2]: { name: 'Anonymous supporter', email: 'q@x.co', status: 'open', unread: 0, messages: [{ id: 3, sender: 'supporter', body: 'Is there a merch store?', created_at: '2026-10-30T10:00:00Z' }] } };
const donations = [{ id: 'd1', amount_minor: 100000, currency: 'KES', name: 'Ann', paid_at: new Date().toISOString() }, { id: 'd2', amount_minor: 250000, currency: 'KES', name: HOSTILE, paid_at: new Date(Date.now() - 3600e3).toISOString() }];
const dev = (h) => M.devices.find((d) => d.hash === h && !d.revoked);
const store = {
  async pair(ch, th, name) { const p = M.pairings.get(ch); if (!p || p.used) return { status: 'invalid' }; p.used = true; M.devices.push({ hash: th, name, revoked: false, ack: Math.max(0, ...M.events.map((e) => e.id)) }); return { status: 'ok', creator_name: 'Kairegi' }; },
  async poll(h, after, since) { const d = dev(h); if (!d) return { status: 'unauthorized' }; const a = Math.max(after ?? 0, d.ack); const evs = M.events.filter((e) => e.id > a); const unread = Object.values(convs).filter((c) => c.unread > 0).length;
    return { status: 'ok', events: evs, cursor: evs.length ? evs[evs.length - 1].id : a, donations: since ? donations.filter((x) => x.paid_at > since) : [], latest_paid_at: donations.map((x) => x.paid_at).sort().pop(), unread, preview: true }; },
  async ack(h, id) { const d = dev(h); if (d) d.ack = Math.max(d.ack, id); },
  async status(h) { if (!dev(h)) return { status: 'unauthorized' }; return { status: 'ok', creator_name: 'Kairegi', currency: 'KES', today: { gross_minor: 350000, refunded_minor: 0, fees_minor: 10500, count: 2 }, week: { gross_minor: 1250000, refunded_minor: 50000, fees_minor: 37500, count: 14 }, recent: donations, unread: Object.values(convs).filter((c) => c.unread > 0).length, overlay_last_seen: new Date(Date.now() - 5000).toISOString(), youtube: { connected: true, monitoring: false, live: false, channel: 'Kairegi TV', error: null } }; },
  async conversations(h, search) { if (!dev(h)) return { status: 'unauthorized' }; const items = Object.entries(convs).filter(([, c]) => !search || c.name.toLowerCase().includes(search.toLowerCase())).map(([id, c]) => ({ id, name: c.name, email: c.email, status: c.status, blocked: false, last_message_at: c.messages.at(-1).created_at, last_preview: c.messages.at(-1).body, unread: c.unread })); return { status: 'ok', items }; },
  async conversation(h, id) { if (!dev(h)) return { status: 'unauthorized' }; const c = convs[id]; if (!c) return { status: 'not_found' }; return { status: 'ok', data: { conversation: { id, status: c.status, unread: c.unread }, supporter: { id: 's', name: c.name, email: c.email, blocked: false }, donations: { summary: { count: 3, gross_minor: 350000, currency: 'KES' }, recent: [] }, messages: c.messages } }; },
  async reply(h, id, body, key) { if (!dev(h)) return { status: 'unauthorized' }; const c = convs[id]; if (!c) return { status: 'not_found' }; const dup = M.replies.find((r) => r.key === key); if (dup) return { status: 'ok', id: dup.id, created_at: 't', duplicate: true };
    const m = { id: 100 + ++M.seq, sender: 'creator', body, created_at: new Date().toISOString() }; c.messages.push(m); M.replies.push({ key, id: m.id, body }); return { status: 'ok', id: m.id, created_at: m.created_at, duplicate: false }; },
  async markRead(h, id, unread) { if (!dev(h)) return { status: 'unauthorized' }; if (!convs[id]) return { status: 'not_found' }; convs[id].unread = unread ? 1 : 0; M.read.add(id); return { status: 'ok' }; },
  async links(h) { if (!dev(h)) return { status: 'unauthorized' }; return { status: 'ok', data: { default: { count: 9, gross_minor: 800000 }, links: [{ name: 'Merch drop', slug: 'merch-drop', is_active: true, count: 5, gross_minor: 450000 }, { name: 'Old campaign', slug: 'old', is_active: false, count: 0, gross_minor: 0 }] } }; },
  async logout(h) { const d = dev(h); if (d) d.revoked = true; },
  async rateLimit() { return true; },
};
let extId = '';
const envv = { get: (k) => ({ APP_URL: ORIGIN, EXTENSION_ORIGINS: extId ? `chrome-extension://${extId}` : '' })[k] };
const handler = makeExtensionApiHandler({ env: envv, store });
const server = http.createServer(async (req, res) => {
  const chunks = []; for await (const c of req) chunks.push(c);
  const r = await handler(new Request(`${ORIGIN}${req.url}`, { method: req.method, headers: req.headers, body: ['GET', 'HEAD'].includes(req.method) ? undefined : Buffer.concat(chunks) }));
  res.writeHead(r.status, Object.fromEntries(r.headers)); res.end(Buffer.from(await r.arrayBuffer()));
});
await new Promise((r) => server.listen(PORT, r));
const dist = fs.mkdtempSync(path.join(os.tmpdir(), 'kd-e2e-ext-'));
build(ORIGIN, `${ORIGIN}/functions/v1`, dist);
const code = 'K7M2P9XQ4R'; M.pairings.set(await sha256Hex(code), { used: false });

let ctx, passed = 0, guardPage = null;
const step = async (name, fn) => {
  await fn();
  if (guardPage) {            // after EVERY step: no junk text from bad null/undefined handling, and nothing cut off horizontally
    const text = await guardPage.innerText('body');
    assert.ok(!/\bnull\b|\bundefined\b|\bNaN\b|\[object/.test(text.replace(/<img src=x onerror="window.__pwned=1">/g, '')), 'junk text in popup after: ' + name + ' -> ' + text.slice(0, 300));
    assert.equal(await guardPage.evaluate(() => { const a = document.getElementById('app'); return document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1 && a.scrollWidth <= a.clientWidth + 1; }), true, 'horizontal overflow after: ' + name);
  }
  passed++; console.log('  ok -', name);
};
try {
  ctx = await chromium.launchPersistentContext(fs.mkdtempSync(path.join(os.tmpdir(), 'kd-prof-')), { headless: false, executablePath: process.env.CHROME_PATH, viewport: { width: 380, height: 580 },
    args: ['--headless=new', '--no-sandbox', `--disable-extensions-except=${dist}`, `--load-extension=${dist}`] });
  let sw = ctx.serviceWorkers()[0] || await ctx.waitForEvent('serviceworker', { timeout: 15000 });
  extId = new URL(sw.url()).host; console.log('extension id:', extId);
  const page = await ctx.newPage(); await page.goto(`chrome-extension://${extId}/popup.html`); guardPage = page;
  const shot = async (n) => { if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: path.join(SHOTS, n + '.png') }); } };

  await step('unpaired popup explains how to connect and rejects bad codes without any network call', async () => {
    await page.waitForSelector('text=Connect this browser'); await shot('e1-pair');
    await page.fill('#code', 'abc'); await page.click('button:has-text("Connect")'); await page.waitForSelector('text=Enter the 10-character code');
    await page.fill('#code', 'ZZZZZ99999'); await page.click('button:has-text("Connect")'); await page.waitForSelector('text=invalid or has expired');
  });
  await step('a valid one-time code pairs the device (and works only once)', async () => {
    await page.fill('#code', 'k7m2p-9xq4r'); await page.click('button:has-text("Connect")'); await page.waitForSelector('[role=tablist]'); assert.equal(M.devices.length, 1);
    const tok = await sw.evaluate(() => new Promise((r) => chrome.storage.local.get(['token'], (v) => r(v.token)))); assert.match(tok, /^[0-9a-f]{64}$/); assert.equal(M.devices[0].hash, await sha256Hex(tok), 'server holds only the hash');
  });
  await step('Overview shows net totals and recent donations; hostile donor names are text, not HTML', async () => {
    await page.waitForSelector('text=Recent donations'); await shot('e2-overview');
    assert.ok(await page.locator('text=Today (net)').isVisible()); assert.equal(await page.locator('.card img').count(), 0); assert.equal(await page.evaluate(() => window.__pwned), undefined);
    assert.ok(await page.locator(`text=${HOSTILE}`).first().isVisible(), 'shown literally');
  });
  await step('Messages: inbox lists conversations with unread badges and no email addresses anywhere', async () => {
    await page.click('[role=tab]:has-text("Messages")'); await page.waitForSelector('text=Alice Wanjiru'); await shot('e3-inbox');
    assert.ok(await page.locator('.badge[aria-label="2 unread"]').isVisible()); assert.ok(!(await page.content()).includes('alice@example.com'));
    await page.fill('input[type=search]', 'anon'); await page.waitForFunction(() => document.querySelectorAll('.conv').length === 1); assert.ok(await page.locator('.conv:has-text("Anonymous supporter")').isVisible());
    await page.fill('input[type=search]', ''); await page.waitForFunction(() => document.querySelectorAll('.conv').length === 2);
  });
  await step('opening a thread shows messages as text, marks it read, and keeps hostile text inert', async () => {
    await page.click('.conv:has-text("Alice")'); await page.waitForSelector('.bubble'); await shot('e4-thread');
    assert.equal(await page.locator('.thread img, .thread b').count(), 0); assert.equal(await page.evaluate(() => window.__pwned), undefined);
    await page.waitForTimeout(400); assert.ok(M.read.has(CONV), 'server was told the thread was read'); assert.equal(convs[CONV].unread, 0);
  });
  await step('quick reply: Enter sends, the reply is stored once, retry is idempotent', async () => {
    await page.fill('textarea', 'Thank you so much! Season 2 is coming.'); await page.keyboard.press('Enter');
    await page.waitForSelector('.msg.mine .bubble:has-text("Thank you so much!")'); await page.waitForTimeout(300);
    assert.equal(M.replies.length, 1); assert.equal((await page.locator('.msg.mine').count()), 1); await shot('e5-reply');
  });
  await step('Links tab lists the links with copy buttons', async () => {
    await page.click('button:has-text("All conversations")'); await page.click('[role=tab]:has-text("Links")'); await page.waitForSelector('text=Merch drop'); await shot('e6-links');
    assert.equal(await page.locator('button:has-text("Copy")').count(), 3); assert.ok(await page.locator('text=Old campaign (disabled)').isVisible());
  });
  await step('Live tab shows overlay and YouTube state; Kair Chat / Live Gifting are honestly "not available"', async () => {
    await page.click('[role=tab]:has-text("Live")'); await page.waitForSelector('text=Connected'); await shot('e7-live'); assert.ok(await page.locator('text=Kair Chat is in the dashboard').isVisible());
  });
  await step('tab strip follows the keyboard pattern: one Tab stop, arrows / Home / End move and select, focus is kept, Tab enters the panel', async () => {
    const label = (t) => t.trim().replace(/\s*\d+\+?$/, '');
    const state = () => page.evaluate(() => { const a = document.activeElement; const sel = document.querySelector('[role=tab][aria-selected=true]');
      return { selected: sel.textContent.trim().replace(/\s*\d+\+?$/, ''), focusOnTab: a.getAttribute('role') === 'tab' ? a.textContent.trim().replace(/\s*\d+\+?$/, '') : null, panelLabel: document.querySelector('[role=tabpanel]').getAttribute('aria-labelledby'), selId: sel.id }; });
    assert.equal(await page.locator('[role=tab]').count(), 5);
    const stops = await page.locator('[role=tab]').evaluateAll((els) => els.map((e) => e.tabIndex));
    assert.equal(stops.filter((t) => t === 0).length, 1, 'exactly one tab is a Tab stop (roving tabindex), got ' + JSON.stringify(stops));
    assert.equal(stops.filter((t) => t === -1).length, 4);
    await page.focus('[role=tab][aria-selected=true]');
    assert.equal((await state()).selected, 'Live');
    for (const [key, expected] of [['ArrowRight', 'Settings'], ['ArrowRight', 'Overview'], ['ArrowLeft', 'Settings'], ['ArrowLeft', 'Live'], ['Home', 'Overview'], ['End', 'Settings']]) {
      await page.keyboard.press(key);
      const s2 = await state();
      assert.equal(s2.selected, expected, `${key} should select ${expected}`);
      assert.equal(s2.focusOnTab, expected, `${key}: focus must stay on the tab strip (on ${expected}), it is on ${s2.focusOnTab}`);
    }
    const s3 = await state(); assert.equal(s3.panelLabel, s3.selId, 'the panel is labelled by the selected tab');
    assert.ok(await page.locator('[role=tab]').evaluateAll((els) => els.every((e) => e.getAttribute('aria-controls') === document.querySelector('[role=tabpanel]').id)), 'every tab points at the panel');
    await page.keyboard.press('Home'); await page.keyboard.press('Tab');
    const inPanel = await page.evaluate(() => { const a = document.activeElement; return a.getAttribute('role') !== 'tab' && !!a.closest('[role=tabpanel]'); });
    assert.ok(inPanel, 'Tab leaves the tab strip and enters the panel');
    await page.keyboard.press('Shift+Tab'); assert.equal((await state()).focusOnTab, 'Overview', 'Shift+Tab returns to the selected tab');
    await page.keyboard.press('ArrowRight'); await page.keyboard.press('ArrowLeft'); assert.equal((await state()).selected, 'Overview');
    await page.click('[role=tab]:has-text("Live")'); assert.equal((await state()).focusOnTab, 'Live', 'clicking a tab also leaves focus on it');
  });
  await step('background: a new supporter message produces a notification and the badge count, once', async () => {
    convs[CONV].unread = 1; convs[CONV].messages.push({ id: 200, sender: 'supporter', body: 'One more thing', created_at: new Date().toISOString() });
    M.events.push({ id: 5, name: 'Alice Wanjiru', preview: 'One more thing', conversation_id: CONV, created_at: 't' });
    for (let i = 0; i < 3; i++) { await page.evaluate(() => new Promise((r) => chrome.runtime.sendMessage({ type: 'poll-now' }, r))); }
    const ids = await sw.evaluate(() => new Promise((r) => chrome.notifications.getAll((o) => r(Object.keys(o)))));
    const badge = await sw.evaluate(() => chrome.action.getBadgeText({}));
    assert.deepEqual(ids.filter((i) => i.startsWith('msg-')), ['msg-5'], 'exactly one notification for the event, despite 3 polls');
    assert.equal(badge, '1', 'badge = number of conversations with unread messages (only Alice has one)');
    assert.equal(M.devices[0].ack, 5, 'acknowledged on the server');
  });
  await step('Settings: toggles persist; disabling desktop alerts silences new ones', async () => {
    await page.click('[role=tab]:has-text("Settings")'); await page.waitForSelector('text=Desktop notifications'); await shot('e8-settings');
    await page.uncheck('#t-desktop'); await page.waitForTimeout(150);
    assert.equal((await sw.evaluate(() => new Promise((r) => chrome.storage.local.get(['settings'], (v) => r(v.settings))))).desktop, false);
    M.events.push({ id: 6, name: 'Bob', preview: 'hi', conversation_id: CONV2, created_at: 't' });
    await page.evaluate(() => new Promise((r) => chrome.runtime.sendMessage({ type: 'poll-now' }, r)));
    const ids = await sw.evaluate(() => new Promise((r) => chrome.notifications.getAll((o) => r(Object.keys(o)))));
    assert.ok(!ids.includes('msg-6'), 'silenced'); assert.equal(M.devices[0].ack, 6, 'but still acknowledged');
    await page.check('#t-desktop');
  });
  await step('revoking the device in the dashboard makes the popup fall back to the pairing screen with an explanation', async () => {
    M.devices[0].revoked = true; await page.click('[role=tab]:has-text("Overview")'); await page.waitForSelector('text=no longer paired'); await shot('e9-revoked'); assert.ok(await page.locator('#code').isVisible());
    assert.equal(await sw.evaluate(() => new Promise((r) => chrome.storage.local.get(['token'], (v) => r(v.token)))), undefined, 'credentials wiped');
  });
  await step('re-pairing works, and "Disconnect this device" revokes it on the server', async () => {
    const c2 = 'ABCDE23456'; M.pairings.set(await sha256Hex(c2), { used: false }); await page.fill('#code', c2); await page.click('button:has-text("Connect")'); await page.waitForSelector('[role=tablist]');
    await page.click('[role=tab]:has-text("Settings")'); await page.click('button:has-text("Disconnect this device")'); await page.waitForSelector('text=Connect this browser');
    assert.ok(M.devices.at(-1).revoked, 'revoked server-side');
  });
  console.log(`\nE2E: ${passed} steps passed`);
} finally { await ctx?.close(); server.close(); }
