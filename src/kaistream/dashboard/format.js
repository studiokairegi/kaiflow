// Small pure formatters (no DOM, no React) so they can be unit-tested.
import { DASH_TZ } from './ranges.js';
export function agoIso(iso, now = Date.now()) {
  const t = Date.parse(iso); if (!iso || Number.isNaN(t)) return null;
  const s = Math.max(0, (now - t) / 1000);
  return s < 10 ? 'just now' : s < 60 ? `${Math.round(s)} s ago` : s < 3600 ? `${Math.round(s / 60)} min ago` : s < 86400 ? `${Math.round(s / 3600)} h ago` : `${Math.round(s / 86400)} d ago`;
}
// The four overlay states, kept DISTINCT (each can be true without the next):
//   saved -> url_generated -> browser source connected -> events actually delivered
export function overlaySteps(status, now = Date.now()) {
  const st = status || {};
  const seen = st.last_seen ? (now - Date.parse(st.last_seen)) / 1000 : null;
  return [
    { id: 'saved', label: 'Alert style saved', kind: 'ok', text: 'Saved' },
    { id: 'url', label: 'Overlay link generated', kind: st.url_generated ? 'ok' : 'idle', text: st.url_generated ? 'Generated' : 'Not generated yet' },
    { id: 'source', label: 'OBS browser source connected', kind: seen !== null && seen < 30 ? 'ok' : seen !== null ? 'warn' : 'idle', text: seen === null ? 'Never connected' : seen < 30 ? 'Connected now' : `Last seen ${agoIso(st.last_seen, now)}` },
    { id: 'events', label: 'Receiving alert events', kind: st.last_event_at ? 'ok' : 'idle', text: st.last_event_at ? `Last event ${agoIso(st.last_event_at, now)}` : 'No events delivered yet' },
  ];
}
// YouTube API quota as a fraction of the daily budget (default project quota is 10,000 units; resets at midnight Pacific Time).
export const quotaFraction = (used, budget = 10000) => Math.min(1, Math.max(0, (Number(used) || 0) / budget));

// THE money formatter (api.js re-exports it as money()). Every value is shown EXACTLY: whole shillings without decimals, anything else with
// two. Rounding each figure separately made Gross / Fees / Net fail to add up on screen (a KES 7.50 fee showed as 8, net 492.50 as 493).
export function formatMoney(minor, currency = 'KES') {
  const n = Number(minor) || 0;
  const digits = Number.isInteger(n) && n % 100 === 0 ? 0 : 2;
  try { return new Intl.NumberFormat('en-KE', { style: 'currency', currency, minimumFractionDigits: digits, maximumFractionDigits: digits }).format(n / 100); }
  catch { return `${currency} ${(n / 100).toFixed(digits)}`; }
}

// Dates in the lists use the SAME time zone as the Overview's day buckets (Nairobi), not whatever zone the browser is in.
const dtf = (opts) => new Intl.DateTimeFormat('en-KE', { timeZone: DASH_TZ, ...opts });
export function fmtDateTime(iso) { const d = new Date(iso); return !iso || Number.isNaN(d.getTime()) ? '—' : dtf({ dateStyle: 'medium', timeStyle: 'short' }).format(d); }
export function fmtDate(iso) { const d = new Date(iso); return !iso || Number.isNaN(d.getTime()) ? '—' : dtf({ dateStyle: 'medium' }).format(d); }
