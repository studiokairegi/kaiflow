// Pure chat helpers (no React, no DOM): safe to unit-test.
export const MAX_CHARS = 2000;

// Merge two message lists: unique by id, oldest first. Used so polling can never duplicate or reorder a message.
export function mergeMessages(existing, incoming) {
  const byId = new Map();
  for (const m of [...existing, ...incoming]) if (m && Number.isSafeInteger(m.id)) byId.set(m.id, m);
  return [...byId.values()].sort((a, b) => a.id - b.id);
}

// A fresh idempotency key. It must match the server's /^[A-Za-z0-9_-]{8,64}$/. A RETRY reuses the same key, so a message is stored once.
export function newClientKey() {
  const a = new Uint8Array(12);
  /** @type {{ getRandomValues: (a: Uint8Array) => Uint8Array }} */
  const rng = globalThis.crypto || { getRandomValues: (x) => { for (let i = 0; i < x.length; i += 1) x[i] = Math.floor(Math.random() * 256); return x; } };
  rng.getRandomValues(a);
  return 'k' + [...a].map((x) => x.toString(16).padStart(2, '0')).join('');
}

// Day separators and times are shown in `tz` (an IANA zone) or, when it is undefined, in the viewer's own zone. A supporter sees their own
// clock; the creator's dashboard passes Africa/Nairobi so it agrees with the Overview and Donations.
const ymd = (d, tz) => new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);   // YYYY-MM-DD
const dayNum = (s) => Date.UTC(Number(s.slice(0, 4)), Number(s.slice(5, 7)) - 1, Number(s.slice(8, 10))) / 86400000;
export function dayLabel(iso, now = new Date(), tz) {
  const d = new Date(iso); if (Number.isNaN(d.getTime())) return '';
  const a = ymd(now, tz), b = ymd(d, tz); const diff = Math.round(dayNum(a) - dayNum(b));
  if (diff === 0) return 'Today'; if (diff === 1) return 'Yesterday';
  return d.toLocaleDateString(undefined, { timeZone: tz, weekday: 'short', day: 'numeric', month: 'short', year: a.slice(0, 4) === b.slice(0, 4) ? undefined : 'numeric' });
}
export const timeLabel = (iso, tz) => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? '' : d.toLocaleTimeString(undefined, { timeZone: tz, hour: '2-digit', minute: '2-digit' }); };

// [{ label, items: [message...] }] in order, for day separators.
export function groupByDay(messages, now = new Date(), tz) {
  const out = [];
  for (const m of messages) {
    const label = dayLabel(m.created_at, now, tz);
    if (!out.length || out[out.length - 1].label !== label) out.push({ label, items: [] });
    out[out.length - 1].items.push(m);
  }
  return out;
}

export const canSend = (text) => { const t = String(text ?? '').replace(/[\u200B-\u200F\u202A-\u202E\u2060-\u2064\uFEFF]/g, '').trim(); return t.length > 0 && String(text).length <= MAX_CHARS * 2; };
export const backoffMs = (failures, base = 4000, cap = 30000) => (failures ? Math.min(base * 2 ** failures, cap) : base);
export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Tab title with an unread indicator: "(3) Title". Always strips an existing prefix first so counts never stack.
export const titleWithUnread = (title, n) => { const base = String(title ?? '').replace(/^\(\d+\) /, ''); return n > 0 ? `(${n}) ${base}` : base; };

// The server returns at most this many messages per page.
export const PAGE_SIZE = 50;

// A send that did not succeed. It is THROWN, so the outbox keeps the message (with this reason, Retry and Discard) instead of dropping it.
export const sendFailure = (reason) => Object.assign(new Error('send'), { reason });

// Inbox search goes to an RPC that escapes % and _ itself, so the text is sent as typed (only trimmed, control characters removed, capped).
export const sanitizeLiteralSearch = (s) => String(s ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60);

// A name may be stored with a straight (') or a curly (U+2019) apostrophe, and a phone keyboard produces either. An exact-text search cannot
// match both, so a term with an apostrophe is searched in both spellings and the results are merged.
const HAS_APOS = /['\u2018\u2019\u02BC]/, ALL_APOS = /['\u2018\u2019\u02BC]/g;
export function apostropheVariants(term) {
  const t = String(term ?? ''); if (!HAS_APOS.test(t)) return [t];
  return [...new Set([t.replace(ALL_APOS, "'"), t.replace(ALL_APOS, '\u2019')])];
}
