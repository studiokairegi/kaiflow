import { configError } from './api.js';
import { clearPending as clearPendingIn, pendingSecret as pendingSecretIn } from './chat/secret.js';

// Supporters have no Supabase account. They talk to ONE public function with a random session secret that THIS BROWSER chooses when it claims
// a verified donation (see chat/secret.js). The secret lives only in this browser (localStorage) and the server keeps just its hash.
const KEY = 'kd-supporter-token';
export const getToken = () => { try { const t = localStorage.getItem(KEY); return /^[0-9a-f]{64}$/.test(t || '') ? t : null; } catch { return null; } };
export const setToken = (t) => { try { localStorage.setItem(KEY, t); return true; } catch { return false; } };
export const clearToken = () => { try { localStorage.removeItem(KEY); } catch { /* nothing to clear */ } };

// Confirm this browser can actually keep the secret BEFORE claiming.
export function storageWorks() { try { localStorage.setItem('kd-probe', '1'); localStorage.removeItem('kd-probe'); return true; } catch { return false; } }

const url = import.meta.env.VITE_SUPABASE_URL;
const anon = import.meta.env.VITE_SUPABASE_ANON_KEY;

// Returns { status, json }. Network failures and timeouts become status 0 (never thrown), so callers handle one shape.
export async function chatCall(action, payload = {}, signal) {
  if (configError) return { status: 0, json: { error: configError } };
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 12000);
  const onAbort = () => ctrl.abort();
  signal?.addEventListener('abort', onAbort);
  try {
    const r = await fetch(`${url}/functions/v1/kaistream-supporter-chat`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', apikey: anon, Authorization: `Bearer ${anon}` },
      body: JSON.stringify({ action, ...payload }), signal: ctrl.signal,
    });
    return { status: r.status, json: await r.json().catch(() => ({})) };
  } catch { return { status: 0, json: { error: 'Network problem. Please try again.' } }; }
  finally { clearTimeout(timer); signal?.removeEventListener('abort', onAbort); }
}
export const pendingSecret = (reference) => pendingSecretIn(reference, localStorage);
export const clearPending = (reference) => clearPendingIn(reference, localStorage);
export const claimConversation = (reference, secret) => chatCall('claim', { reference, token: secret });
