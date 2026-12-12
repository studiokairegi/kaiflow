// Pure helpers for the Kair Chat section.
import { formatMoney } from './format.js';

export function amountLabel(it) { return it.source === 'youtube' ? it.display || 'Super Chat' : formatMoney(it.amount_minor ?? 0, it.currency || 'KES'); }

// Why a message's text is not on stream (shown to the creator). null = it is shown normally.
export function notShownReason(it, settings) {
  if (it.hidden) return 'Hidden from stream by you';
  if (it.source === 'paystack' && settings && settings.message_min_minor > 0 && (it.amount_minor ?? 0) < settings.message_min_minor) return 'Below your message minimum, so the text is not shown on stream';
  return null;
}

// Keep a feed consistent while filters change and polling continues: unique by id, only items matching the filter, oldest first.
export function mergeFeed(prev, incoming, source = '') {
  const byId = new Map();
  for (const it of [...prev, ...incoming]) if (it && Number.isSafeInteger(it.id) && (!source || it.source === source)) byId.set(it.id, it);
  return [...byId.values()].sort((a, b) => a.id - b.id);
}

export const PAGE = 50;

// D-1: whether "Load earlier messages" is offered. The newest-page refresh must not turn it back on once the creator has paged back
// (that refresh is always a full page, which used to resurrect the button forever). `pagedBack` = an earlier page was already requested.
export function moreAfterRefresh({ prev, pagedBack, count }) { return pagedBack ? prev : count >= PAGE; }
export function moreAfterEarlier(count) { return count >= PAGE; }

// D-2: the refresh only re-reads the newest page, so a hide/unhide of an older message must be applied to the loaded list directly.
export function withHidden(items, id, hidden) { return items.map((it) => (it.id === id ? { ...it, hidden: !!hidden } : it)); }

// D-7: a fully refunded donation cannot be replayed on stream; a partial refund can (the payment mostly stands).
export const isRefunded = (it) => it.source === 'paystack' && it.refunded === true;
export const isPartlyRefunded = (it) => it.source === 'paystack' && !it.refunded && Number(it.refunded_minor) > 0;

// D-8: replay_event answers false when nothing was replayed (unknown or not replayable message).
export const replayOutcome = (data) => (data === false ? { ok: false, note: 'That message could not be replayed (it may no longer exist).' } : { ok: true, note: 'Replaying on stream.' });
