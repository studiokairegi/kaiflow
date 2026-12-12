// Small HTTP helpers shared by all handlers. Pure (no Deno globals).
import { allowedOrigins, corsHeaders, type Env } from './cors.ts';
import { sha256Hex } from './crypto.ts';
import type { Store } from './types.ts';
type Limiter = { rateLimit: Store['rateLimit'] };

// Which header carries the real client address. Unset = a best-effort order (cf-connecting-ip, x-real-ip, first x-forwarded-for), which is only as
// trustworthy as whatever sits in front of the function: a header the platform does NOT overwrite can be rotated by a client to dodge every per-address
// limit (Phase F audit F-4). Setting TRUSTED_IP_HEADER names the ONE header to believe; all others are ignored. "x-forwarded-for:last" takes the last
// entry (the one a single trusted proxy appends) instead of the first (which a client can write).
let trustedIpHeader: { name: string; last: boolean } | null = null;
export function setTrustedIpHeader(spec: string | null | undefined): void {
  const m = /^([a-z0-9-]{1,64})(:last)?$/.exec((spec ?? '').trim().toLowerCase());
  trustedIpHeader = m ? { name: m[1], last: !!m[2] } : null;
}
export function clientIp(h: Headers): string {
  if (trustedIpHeader) {
    const parts = (h.get(trustedIpHeader.name) ?? '').split(',').map((x) => x.trim()).filter(Boolean);
    return (trustedIpHeader.last ? parts.at(-1) : parts[0]) || 'unknown';   // missing = one shared bucket: fail closed, never "no limit"
  }
  return h.get('cf-connecting-ip') || h.get('x-real-ip') || (h.get('x-forwarded-for') ?? '').split(',')[0].trim() || 'unknown';
}

// Browser-facing responder: CORS is limited to the configured app origin(s); no wildcard, ever.
export function responder(req: Request, env: Env) {
  const allowed = allowedOrigins(env);
  const origin = req.headers.get('origin');
  const base = corsHeaders(origin, allowed);
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { ...base, 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } });
  return {
    json,
    // A browser request from a foreign origin is refused outright (non-browser clients send no Origin and are rate-limited instead).
    blockedOrigin: (): Response | null => (origin && !allowed.includes(origin) ? json({ error: 'Origin not allowed' }, 403) : null),
    preflight: (): Response => (origin && allowed.includes(origin) ? new Response(null, { status: 204, headers: base }) : new Response(null, { status: 403 })),
  };
}

// Returns true when ANY limit is exceeded. A broken rate-limit store fails OPEN (logged) so an outage cannot block donations.
export async function overLimit(store: Limiter, checks: [scope: string, value: string, windowSeconds: number, max: number][]): Promise<boolean> {
  for (const [scope, value, w, m] of checks) {
    const key = `${scope}:${w}:${await sha256Hex(value)}`.slice(0, 200);
    try { if (!(await store.rateLimit(key, w, m))) return true; }
    catch (e) { console.error('rate limit store error (failing open):', (e as Error).message); }
  }
  return false;
}

export async function readBody(req: Request, maxBytes: number): Promise<string | null> {
  const len = Number(req.headers.get('content-length') ?? 0);
  if (len > maxBytes) return null;
  const t = await req.text();
  return t.length > maxBytes ? null : t;
}
