import { formatMoney } from './dashboard/format.js';
import { supabase as host } from '../supabaseClient.js';

const url = import.meta.env.VITE_SUPABASE_URL;
const anon = import.meta.env.VITE_SUPABASE_ANON_KEY;
// Only PUBLIC values live in VITE_ variables (they are shipped to every browser). Secrets never belong here.
// The creator is chosen by the server (CREATOR_SLUG secret). The browser cannot select one, so no slug is sent.
export const configError = !url || !anon ? 'This site is missing its Supabase configuration (VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY).' : '';

// ONE Supabase client for the whole app (a second createClient on the same storage key makes GoTrue fight itself), pointed at the
// kaistream schema for tables and RPCs; auth and Edge Function calls go through the host client untouched.
// Needs `kaistream` under Project Settings > Data API > Exposed schemas (see docs/kaistream/README.md).
const ks = configError ? null : host.schema('kaistream');
export const supabase = configError ? null : { from: (t) => ks.from(t), rpc: (n, a, o) => ks.rpc(n, a, o), auth: host.auth, functions: host.functions };

// Every Kaistream Edge Function is namespaced: 'donate' -> kaistream-donate.
export const fnName = (name) => `kaistream-${name}`;
const fn = (name, qs = '') => `${url}/functions/v1/${fnName(name)}${qs}`;
const headers = { 'Content-Type': 'application/json', apikey: anon, Authorization: `Bearer ${anon}` };

// fetch with a hard timeout so a hung request can never stall the UI or the OBS overlay loop.
async function request(u, init = {}, timeoutMs = 15000, outer) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  const onAbort = () => ctrl.abort();
  outer?.addEventListener('abort', onAbort);
  try { return await fetch(u, { ...init, signal: ctrl.signal }); }
  finally { clearTimeout(t); outer?.removeEventListener('abort', onAbort); }
}

export async function getCreator(link) {
  const r = await request(fn('donate', link ? `?link=${encodeURIComponent(link)}` : ''), { headers });
  if (!r.ok) {
    const e = new Error(r.status === 404 && link ? 'This donation link is not available. It may have been turned off, or the address may be wrong.' : 'Donation page unavailable');
    throw Object.assign(e, { status: r.status });
  }
  return r.json();
}
// Step 1 of a donation: ask the SERVER to price a USD amount in KES. Nothing is created. Resolves to the quote
// { quote_id, usd_minor, kes_minor, rate, rate_date, expires_at, currency }; rejects with { message, code, status }.
export async function getQuote({ usdMinor, link, signal }) {
  const r = await request(fn('donate', '?action=quote'), { method: 'POST', headers, body: JSON.stringify({ usd_amount: (usdMinor / 100).toFixed(2), link }) }, 15000, signal);
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(j.error || 'Could not get a price. Please try again.'), { code: j.code, status: r.status });
  return j.quote;
}
// Step 2: the donor confirmed a quote. Only the quote id identifies the amount; the server charges that quote's KES.
export async function startDonation(body) {
  const r = await request(fn('donate'), { method: 'POST', headers, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(j.error || 'Could not start payment'), { code: j.code, status: r.status });
  return j;
}
// Never throws and never invents success: anything other than a clear server answer is reported as "pending".
export async function confirmDonation(reference) {
  try {
    const r = await request(fn('donation-confirm'), { method: 'POST', headers, body: JSON.stringify({ reference }) });
    const j = await r.json().catch(() => null);
    return j && typeof j.status === 'string' ? j : { status: 'pending' };
  } catch { return { status: 'pending' }; }
}
export async function overlayFeed(token, since, signal) {
  const r = await request(fn('overlay-feed', `?token=${encodeURIComponent(token)}&since=${since}`), { headers }, 8000, signal);
  if (!r.ok) { const e = new Error('feed ' + r.status); throw Object.assign(e, { status: r.status }); }
  return r.json();
}
export async function panelFeed(token, signal) {
  const r = await request(fn('overlay-feed', `?token=${encodeURIComponent(token)}&view=panel`), { headers }, 8000, signal);
  if (!r.ok) { const e = new Error('panel ' + r.status); throw Object.assign(e, { status: r.status }); }
  return r.json();
}
export const money = (minor, currency) => formatMoney(minor, currency);
