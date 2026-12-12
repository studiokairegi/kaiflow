// MV3 service worker. It wakes on a chrome.alarms tick (about every 30 s while Chrome is running), asks the server what is new,
// shows desktop notifications, updates the badge, and acknowledges what it handled. It holds no state in memory between wake-ups:
// everything lives in chrome.storage.local, because the worker can be stopped by the browser at any time.
import { CONFIG } from './config.js';
import { call } from './lib/api.js';
import { ALARM_PERIOD_MINUTES, alarmNeedsCreating, badgeText, blockedHelp, healthFor, isDashboardUrl, mergeSettings, planPoll, settleDelivery } from './lib/core.js';
import { get, remove, set } from './lib/storage.js';

const ALARM = 'kd-poll';
const ICON = 'icons/icon128.png';

async function dashboardIsActive() {
  try {
    const tabs = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    return tabs.some((t) => isDashboardUrl(t.url || '', CONFIG.APP_URL));
  } catch { return false; }
}

// chrome.notifications.create reports failure through chrome.runtime.lastError in its callback: wait for it, so a notification that was not
// created is never acknowledged (E-8).
const createNotification = (id, options) => new Promise((resolve) => {
  try { chrome.notifications.create(id, options, () => resolve(!chrome.runtime.lastError)); } catch { resolve(false); }
});

export async function pollOnce() {
  const st = await get(['token', 'cursor', 'since', 'seen', 'settings', 'notifUrls', 'health']);
  // E-10: after a revoke keep the "!" badge until the person has seen it (opening the popup clears it); otherwise it vanished on the next tick.
  if (!st.token) { if (st.health !== 'revoked') await chrome.action.setBadgeText({ text: '' }); return 'unpaired'; }

  const r = await call('poll', { after: st.cursor || 0, since: st.since || null }, { token: st.token });
  if (r.status === 401) {                       // revoked from the dashboard (or never valid): stop and tell the user once
    await remove(['token', 'cursor', 'since', 'seen']);
    await set({ health: 'revoked' });
    await chrome.action.setBadgeText({ text: '!' });
    await chrome.action.setBadgeBackgroundColor({ color: '#f08a90' });
    chrome.notifications.create('kd-unpaired', { type: 'basic', iconUrl: ICON, title: 'Kairegi extension disconnected', message: 'This device was removed. Pair it again from Settings in the dashboard.' });
    return 'revoked';
  }
  if (r.status === 403) {                       // E-4: the server refuses this extension's origin. Say so once, with the exact value to add.
    if (st.health !== 'blocked') {
      await set({ health: 'blocked' });
      await chrome.action.setBadgeText({ text: '!' }); await chrome.action.setBadgeBackgroundColor({ color: '#f5b942' });
      await createNotification('kd-blocked', { type: 'basic', iconUrl: ICON, title: 'Kairegi extension cannot connect', message: blockedHelp(chrome.runtime.id) });
    }
    return 'blocked';
  }
  if (r.status !== 200) { if (st.health !== healthFor(r.status)) await set({ health: healthFor(r.status) }); return 'offline'; }   // network or server trouble: keep state, try again on the next tick
  if (st.health && st.health !== 'ok') await set({ health: 'ok' });

  const plan = planPoll(r.json, { seen: st.seen || [], since: st.since || null }, { appUrl: CONFIG.APP_URL, settings: mergeSettings(st.settings), dashboardActive: await dashboardIsActive() });
  const urls = { ...(st.notifUrls || {}) };
  const failed = [];
  for (const n of plan.notifications) {
    urls[n.id] = n.url;
    // same id => replaced, never duplicated
    if (!(await createNotification(n.id, { type: 'basic', iconUrl: ICON, title: n.title, message: n.message, priority: 1 }))) failed.push(n.id);
  }
  const keep = Object.fromEntries(Object.entries(urls).slice(-50));
  const settled = settleDelivery(plan, st, failed);
  await set({ cursor: settled.cursor, since: settled.since, seen: settled.seen, notifUrls: keep, unread: r.json.unread });
  // Acknowledge AFTER the notifications were created, and only if they all were: otherwise the server offers them again (at-least-once).
  if (settled.ackId) await call('ack', { event_id: settled.ackId }, { token: st.token });
  await chrome.action.setBadgeText({ text: badgeText(r.json.unread) });
  await chrome.action.setBadgeBackgroundColor({ color: '#38b6ff' });
  return 'ok';
}

// E-3: creating an alarm with an existing name replaces it and restarts its schedule, and this file runs again every time the browser wakes the
// worker. So: create it only when it is missing or wrong (and always on install/update, which may change the period).
async function ensureAlarm(force = false) {
  try {
    const existing = force ? null : await chrome.alarms.get(ALARM);
    if (alarmNeedsCreating(existing)) chrome.alarms.create(ALARM, { periodInMinutes: ALARM_PERIOD_MINUTES, delayInMinutes: 0.1 });
  } catch (e) { console.error('alarm setup failed', e); }
}

chrome.runtime.onInstalled.addListener(() => { ensureAlarm(true); pollOnce(); });
chrome.runtime.onStartup.addListener(() => { ensureAlarm(); pollOnce(); });
chrome.alarms.onAlarm.addListener((a) => { if (a.name === ALARM) pollOnce(); });
chrome.runtime.onMessage.addListener((msg, _sender, reply) => {          // the popup asks for an immediate refresh after pairing or replying
  if (msg && msg.type === 'poll-now') { pollOnce().then((s) => reply({ state: s })); return true; }
  return false;
});
chrome.notifications.onClicked.addListener(async (id) => {
  const { notifUrls } = await get(['notifUrls']);
  const url = notifUrls && notifUrls[id];
  chrome.notifications.clear(id);
  // Only ever open a URL on OUR app origin, whatever is in storage.
  if (url) { try { if (new URL(url).origin === new URL(CONFIG.APP_URL).origin) chrome.tabs.create({ url }); } catch { /* ignore a malformed stored url */ } }
});
ensureAlarm();
