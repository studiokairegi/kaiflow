// Pure helpers for the USD-priced donation page. No React, no DOM, no network. The SERVER makes the price (a quote); nothing here decides what is charged.
// Money is integer minor units (cents) so there is no floating-point drift.
export const DEFAULT_PRESETS_MINOR = [200, 500, 1000, 2500];
export const CUSTOM_MIN_MINOR = 100;
export const CUSTOM_MAX_MINOR = 100000000;   // the database refuses more than $1,000,000

// "5" -> 500, "7.25" -> 725, "7.5" -> 750. null for anything that is not a plain amount of at least $1 (the page then shows no price).
export function parseUsdInput(text) {
  const s = String(text ?? '').trim();
  const m = /^(\d{1,7})(?:\.(\d{1,2}))?$/.exec(s);
  if (!m) return null;
  const minor = Number(m[1]) * 100 + Number((m[2] ?? '').padEnd(2, '0') || '0');
  return minor >= CUSTOM_MIN_MINOR && minor <= CUSTOM_MAX_MINOR ? minor : null;
}

// 500 -> "$5", 725 -> "$7.25"
export const formatUsd = (minor) => {
  const n = Number(minor) || 0;
  const whole = n % 100 === 0;
  return `$${(n / 100).toLocaleString('en-US', { minimumFractionDigits: whole ? 0 : 2, maximumFractionDigits: 2 })}`;
};

// "129.5" -> "1 USD = 129.50 KES". The direction is always spelled out.
export function describeRate(rate, quoteCurrency = 'KES') {
  const r = Number(rate);
  if (!Number.isFinite(r) || r <= 0) return '';
  return `1 USD = ${r.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 4 })} ${quoteCurrency}`;
}

export const quoteSecondsLeft = (q, now = Date.now()) => (q?.expires_at ? Math.max(0, Math.floor((new Date(q.expires_at).getTime() - now) / 1000)) : 0);
export const quoteIsLive = (q, now = Date.now()) => !!q && quoteSecondsLeft(q, now) > 0;

// Codes the server returns when the donor must be shown a fresh price and confirm again. Nothing was charged or created.
export const REQUOTE_CODES = new Set(['quote_expired', 'quote_used', 'quote_invalid', 'quote_required']);
export const needsRequote = (code) => REQUOTE_CODES.has(code);

// What a fireworks effect costs, in USD, at the rate the donor was quoted (rate = KES per USD). null when there is no rate yet.
export function usdForKesMinor(kesMinor, rate) {
  const r = Number(rate);
  return Number.isFinite(r) && r > 0 ? Math.ceil(Number(kesMinor) / r) : null;
}
