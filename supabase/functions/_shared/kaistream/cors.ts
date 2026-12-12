// Origin allow-list. Fails CLOSED: with no APP_URL configured, no browser origin is allowed.
export type Env = { get(key: string): string | undefined };

export function allowedOrigins(env: Env): string[] {
  const out = new Set<string>();
  for (const raw of [env.get('APP_URL'), ...(env.get('ALLOWED_ORIGINS') ?? '').split(',')]) {
    const v = (raw ?? '').trim();
    if (!v) continue;
    try { const u = new URL(v); if (u.protocol === 'https:' || u.hostname === 'localhost' || u.hostname === '127.0.0.1') out.add(u.origin); } catch { /* ignore bad value */ }
  }
  return [...out];
}

export const isOriginAllowed = (origin: string | null, allowed: string[]) => !!origin && allowed.includes(origin);

// Headers for a browser response. Origin is echoed only when allow-listed; never '*'.
export function corsHeaders(origin: string | null, allowed: string[]): Record<string, string> {
  const h: Record<string, string> = {
    Vary: 'Origin',
    'Access-Control-Allow-Headers': 'content-type, authorization, apikey, x-client-info, x-supabase-api-version',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Max-Age': '600',
  };
  if (isOriginAllowed(origin, allowed)) h['Access-Control-Allow-Origin'] = origin as string;
  return h;
}

// The canonical public app URL (no trailing slash). Throws if unusable so misconfiguration is loud, not silent.
export function appUrl(env: Env): string {
  const v = (env.get('APP_URL') ?? '').trim();
  let u: URL;
  try { u = new URL(v); } catch { throw new Error('APP_URL is not set to a valid URL'); }
  if (u.protocol !== 'https:' && u.hostname !== 'localhost' && u.hostname !== '127.0.0.1') throw new Error('APP_URL must be https');
  return u.origin;
}
