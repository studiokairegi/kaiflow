// Pure crypto helpers (Web Crypto only; no Deno or remote imports, so they run under Deno and Node alike).
const enc = new TextEncoder();
const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('');

export const sha256Hex = async (s: string) => hex(await crypto.subtle.digest('SHA-256', enc.encode(s)));

export async function hmacSha512Hex(key: string, data: string) {
  const k = await crypto.subtle.importKey('raw', enc.encode(key), { name: 'HMAC', hash: 'SHA-512' }, false, ['sign']);
  return hex(await crypto.subtle.sign('HMAC', k, enc.encode(data)));
}

// Constant-time comparison over bytes. Differing lengths still walk the longer input, so timing does not reveal
// where the first mismatch is. (Length itself is not secret here: signatures have a fixed public length.)
export function safeEqual(a: string, b: string) {
  const x = enc.encode(a), y = enc.encode(b);
  let r = x.length ^ y.length;
  const n = Math.max(x.length, y.length);
  for (let i = 0; i < n; i++) r |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return r === 0;
}

export const randomHex = (bytes = 16) => hex(crypto.getRandomValues(new Uint8Array(bytes)).buffer as ArrayBuffer);

// Paystack signs the RAW request body with the secret key (HMAC-SHA512, hex).
export async function verifyPaystackSignature(secret: string, rawBody: string, signature: string | null) {
  if (!secret || !signature) return false;
  const expected = await hmacSha512Hex(secret, rawBody);
  return safeEqual(expected, signature.trim().toLowerCase());
}

const b64u = (s: string) => btoa(s).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
const unb64u = (s: string) => atob(s.replaceAll('-', '+').replaceAll('_', '/'));

// Generic signed token: base64url(JSON payload) + '.' + HMAC-SHA512 hex. Payload must be JSON-safe ASCII.
export async function signToken(secret: string, payload: Record<string, unknown>) {
  if (!secret) throw new Error('signing secret is not configured');
  const body = b64u(JSON.stringify(payload));
  return `${body}.${await hmacSha512Hex(secret, body)}`;
}
export async function verifyToken(secret: string, token: string): Promise<Record<string, unknown> | null> {
  if (!secret || typeof token !== 'string' || token.length > 2048) return null;
  const parts = token.split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) return null;
  if (!safeEqual(await hmacSha512Hex(secret, parts[0]), parts[1])) return null;
  try {
    const o = JSON.parse(unb64u(parts[0]));
    return o && typeof o === 'object' && !Array.isArray(o) ? o : null;
  } catch { return null; }
}
