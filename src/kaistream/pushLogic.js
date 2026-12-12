// Pure helpers for push subscriptions (no DOM, no imports), so they can be unit-tested.
// VAPID public keys are URL-safe base64; PushManager.subscribe needs the raw bytes.
export function urlBase64ToUint8Array(b64) {
  const s = String(b64 || '').trim();
  if (!/^[A-Za-z0-9_-]+=*$/.test(s)) throw new Error('Invalid VAPID public key');
  const raw = atob(s.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(s.length / 4) * 4, '='));
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}
// A P-256 uncompressed public key is 65 bytes starting with 0x04. Anything else is a misconfigured key, caught before subscribing.
export const isValidVapidKey = (b64) => { try { const k = urlBase64ToUint8Array(b64); return k.length === 65 && k[0] === 4; } catch { return false; } };

// -> { endpoint, keys: { p256dh, auth }, user_agent } or null when the browser gave us something unusable.
export function subscriptionPayload(sub, userAgent = '') {
  const j = sub && typeof sub.toJSON === 'function' ? sub.toJSON() : sub;
  if (!j || typeof j.endpoint !== 'string' || !j.endpoint.startsWith('https://') || !j.keys || !j.keys.p256dh || !j.keys.auth) return null;
  return { endpoint: j.endpoint, keys: { p256dh: j.keys.p256dh, auth: j.keys.auth }, user_agent: String(userAgent).slice(0, 300) };
}

// What the Settings panel should show. `permission` is Notification.permission.
export function pushState({ supported, configured, permission, thisDevice }) {
  if (!supported) return 'unsupported';
  if (!configured) return 'unconfigured';
  if (permission === 'denied') return 'blocked';
  return thisDevice ? 'on' : 'off';
}
