// Client for the extension-api Edge Function. Never throws: network failures and timeouts become { status: 0 }.
import { CONFIG } from '../config.js';

export async function call(action, payload = {}, { token, signal, timeoutMs = 12000, fetchImpl = fetch } = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  const onAbort = () => ctrl.abort();
  signal?.addEventListener('abort', onAbort);
  try {
    const r = await fetchImpl(`${CONFIG.API_URL}/kaistream-extension-api`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action, ...(token ? { token } : {}), ...payload }), signal: ctrl.signal,
    });
    return { status: r.status, json: await r.json().catch(() => ({})) };
  } catch { return { status: 0, json: { error: 'Network problem. Check your connection.' } }; }
  finally { clearTimeout(timer); signal?.removeEventListener('abort', onAbort); }
}
