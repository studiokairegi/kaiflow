// Pure logic for the extension (no chrome.*, no DOM): decisions about WHAT to notify, formatting and validation.
// Kept separate so it can be unit-tested and shared with the popup and the service worker.
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const MAX_SEEN = 200;

export const money = (minor, currency = 'KES') => {
  try { return new Intl.NumberFormat('en-KE', { style: 'currency', currency, maximumFractionDigits: 0 }).format((Number(minor) || 0) / 100); }
  catch { return `${currency} ${Math.round((Number(minor) || 0) / 100)}`; }
};

// Pairing codes are typed by hand: accept lower case, spaces and hyphens.
export const normaliseCode = (s) => String(s ?? '').toUpperCase().replace(/[\s-]/g, '');
export const isValidCode = (s) => /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{10}$/.test(normaliseCode(s));

export const isDashboardUrl = (url, appUrl) => { try { const u = new URL(url); return u.origin === new URL(appUrl).origin && u.pathname === '/' && u.searchParams.has('kaistream'); } catch { return false; } };
export const conversationUrl = (appUrl, id) => `${String(appUrl).replace(/\/+$/, '')}/?kaistream=messages${UUID_RE.test(String(id)) ? `&c=${id}` : ''}`;
export const trimSeen = (arr, max = MAX_SEEN) => arr.slice(Math.max(0, arr.length - max));
export const badgeText = (unread) => { const n = Number(unread) || 0; return n <= 0 ? '' : n > 99 ? '99+' : String(n); };

export const DEFAULT_SETTINGS = { desktop: true, messages: true, donations: true };
export const mergeSettings = (s) => ({ ...DEFAULT_SETTINGS, ...(s && typeof s === 'object' ? Object.fromEntries(Object.entries(s).filter(([k, v]) => k in DEFAULT_SETTINGS && typeof v === 'boolean')) : {}) });

/**
 * Decide what a poll result means. Pure: all state in, a plan out.
 *  - poll:     the extension-api poll response
 *  - state:    { seen: string[], since: string|null }   (seen = notification ids already shown)
 *  - ctx:      { appUrl, settings, dashboardActive }
 * Rules: never notify twice for the same id (at-least-once delivery + client de-duplication); never notify for the very first
 * poll (baseline); respect the settings; stay silent while the creator is looking at the dashboard (the in-page badge covers it)
 * but STILL acknowledge, so the same events are not replayed later.
 */
export function planPoll(poll, state, ctx) {
  const settings = mergeSettings(ctx.settings);
  const seen = new Set(state.seen || []);
  const notifications = [];
  const quiet = !settings.desktop || ctx.dashboardActive === true;

  for (const e of poll.events || []) {
    const id = `msg-${e.id}`;
    if (seen.has(id)) continue;
    seen.add(id);
    if (quiet || !settings.messages) continue;
    notifications.push({ id, title: 'New message', message: e.preview ? `${e.name}: ${e.preview}` : `${e.name} sent you a message`, url: conversationUrl(ctx.appUrl, e.conversation_id) });
  }
  for (const d of poll.donations || []) {
    const id = `don-${d.id}`;
    if (seen.has(id)) continue;
    seen.add(id);
    if (quiet || !settings.donations) continue;
    notifications.push({ id, title: 'New donation', message: `${d.name} donated ${money(d.amount_minor, d.currency)}`, url: `${String(ctx.appUrl).replace(/\/+$/, '')}/?kaistream=donations` });
  }
  return {
    notifications,
    seen: trimSeen([...seen]),
    cursor: Number(poll.cursor) || 0,
    ackId: (poll.events || []).length ? Number(poll.cursor) || 0 : 0,            // acknowledge only when there were events
    since: poll.latest_paid_at ?? state.since ?? null,                           // donation baseline moves forward to the newest verified donation
    badge: badgeText(poll.unread),
  };
}

// WAI-ARIA tabs, horizontal: which tab a key moves to. Left / Right wrap around, Home / End jump to the ends; any other key is not ours (null).
export function nextTabIndex(key, current, count) {
  if (!Number.isInteger(current) || !Number.isInteger(count) || count < 1 || current < 0 || current >= count) return null;
  if (key === 'ArrowRight') return (current + 1) % count;
  if (key === 'ArrowLeft') return (current - 1 + count) % count;
  if (key === 'Home') return 0;
  if (key === 'End') return count - 1;
  return null;
}

// ---- Phase E audit fixes ----
export const ALARM_PERIOD_MINUTES = 0.5;
// E-3: should the polling alarm be (re)created? Only when it does not exist or has the wrong period. Creating an alarm with an existing name
// REPLACES it and restarts its schedule, and a service worker re-runs its top level every time the browser wakes it.
export const alarmNeedsCreating = (existing, period = ALARM_PERIOD_MINUTES) => !existing || existing.periodInMinutes !== period;

// E-4: what an API status means for this device. 403 = the server refused this extension's origin (EXTENSION_ORIGINS does not list it).
export const healthFor = (status) => (status === 200 ? 'ok' : status === 401 ? 'revoked' : status === 403 ? 'blocked' : 'offline');
export const extensionOrigin = (id) => `chrome-extension://${id}`;
export const blockedHelp = (id) => `Your server does not accept this extension yet. Add ${extensionOrigin(id)} to EXTENSION_ORIGINS in your Supabase secrets, then try again.`;

// E-8: a notification that could not be created must NOT be acknowledged or counted as shown. Given the plan and the ids that failed, return what
// to store: nothing moves past a failed notification, so the server offers it again on the next poll.
export function settleDelivery(plan, prev, failedIds) {
  if (!failedIds || failedIds.length === 0) return { seen: plan.seen, cursor: plan.cursor, since: plan.since, ackId: plan.ackId };
  const failed = new Set(failedIds);
  return { seen: plan.seen.filter((id) => !failed.has(id)), cursor: Number(prev.cursor) || 0, since: prev.since ?? null, ackId: 0 };
}

// E-9: did a logout call reach the server? 200 = removed there; 401 = it was already removed. Anything else (network, server error) did not.
export const logoutReachedServer = (status) => status === 200 || status === 401;
