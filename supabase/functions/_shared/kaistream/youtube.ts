// YouTube / Google OAuth helpers. Pure apart from fetch; secrets are injected via YtConfig and never logged.
import { randomHex, signToken, verifyToken } from './crypto.ts';
import type { Env } from './cors.ts';
import { cleanText } from './validate.ts';

export const SCOPE = 'https://www.googleapis.com/auth/youtube.readonly'; // read-only: we never post to chat or touch the channel
export interface YtConfig { clientId: string; clientSecret: string; redirectUri: string; stateSecret: string }

export function ytConfigFromEnv(env: Env): YtConfig {
  const need = (k: string) => { const v = env.get(k); if (!v) throw new Error(`${k} is not set`); return v; };
  return {
    clientId: need('GOOGLE_CLIENT_ID'), clientSecret: need('GOOGLE_CLIENT_SECRET'), stateSecret: need('YOUTUBE_STATE_SECRET'),
    redirectUri: `${need('SUPABASE_URL')}/functions/v1/kaistream-youtube-callback`,
  };
}

// ------------------------------------------------------------------------------------------- OAuth state
export const STATE_TTL_SECONDS = 600;
// The daily YouTube quota budget (Google's default project quota is 10,000 units). ONE definition, used by the poller and reported to the dashboard (D-5).
export const dailyQuotaFrom = (raw: string | null | undefined): number => Math.max(100, Number(raw) || 10_000);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NONCE_RE = /^[0-9a-f]{32}$/;

// state = signed {c: creator, u: user, n: one-time nonce, e: expiry}. The nonce is ALSO stored server-side and
// consumed exactly once by the callback, so a captured callback URL cannot be replayed.
export async function createState(cfg: YtConfig, creatorId: string, userId: string, now = Date.now(), nonce = randomHex(16)) {
  const token = await signToken(cfg.stateSecret, { c: creatorId, u: userId, n: nonce, e: now + STATE_TTL_SECONDS * 1000 });
  return { token, nonce };
}
export async function readState(cfg: YtConfig, token: string, now = Date.now()): Promise<{ c: string; u: string; n: string } | null> {
  const o: any = await verifyToken(cfg.stateSecret, token);
  if (!o || !UUID_RE.test(o.c) || !UUID_RE.test(o.u) || !NONCE_RE.test(o.n) || typeof o.e !== 'number') return null;
  if (o.e <= now || o.e > now + (STATE_TTL_SECONDS + 60) * 1000) return null; // expired, or an implausibly distant expiry
  return { c: o.c, u: o.u, n: o.n };
}

export function buildAuthUrl(cfg: YtConfig, state: string) {
  const q = new URLSearchParams({
    client_id: cfg.clientId, redirect_uri: cfg.redirectUri, response_type: 'code', scope: SCOPE,
    access_type: 'offline', prompt: 'consent', include_granted_scopes: 'false', state,
  });
  return `https://accounts.google.com/o/oauth2/v2/auth?${q}`;
}

// ------------------------------------------------------------------------------------------- Google token endpoint
export class OAuthError extends Error {
  code: string; permanent: boolean;
  constructor(message: string, code: string, permanent: boolean) { super(message); this.name = 'OAuthError'; this.code = code; this.permanent = permanent; }
}
// A 4xx OAuth answer means this grant/credential is unusable (revoked, expired, wrong client): retrying will never help.
// Network failures and 5xx are transient.
async function tokenCall(cfg: YtConfig, params: Record<string, string>) {
  let r: Response;
  try {
    r = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, signal: AbortSignal.timeout(12_000),
      body: new URLSearchParams({ client_id: cfg.clientId, client_secret: cfg.clientSecret, ...params }),
    });
  } catch (e) { throw new OAuthError(`token endpoint unreachable: ${(e as Error).message}`, 'network', false); }
  const j: any = await r.json().catch(() => ({}));
  if (!r.ok) throw new OAuthError(String(j.error_description ?? j.error ?? `HTTP ${r.status}`), String(j.error ?? r.status), r.status >= 400 && r.status < 500 && r.status !== 429);
  if (typeof j.access_token !== 'string') throw new OAuthError('token response had no access_token', 'malformed', false);
  return j as { access_token: string; refresh_token?: string; scope?: string };
}
export const exchangeCode = (cfg: YtConfig, code: string) => tokenCall(cfg, { code, grant_type: 'authorization_code', redirect_uri: cfg.redirectUri });
export const refreshAccessToken = async (cfg: YtConfig, refresh: string) => (await tokenCall(cfg, { refresh_token: refresh, grant_type: 'refresh_token' })).access_token;

// 'revoked' (200), 'already_invalid' (400 invalid_token: nothing left to revoke), 'failed' (anything else).
export async function revokeToken(token: string): Promise<'revoked' | 'already_invalid' | 'failed'> {
  try {
    const r = await fetch('https://oauth2.googleapis.com/revoke', {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ token }), signal: AbortSignal.timeout(10_000),
    });
    if (r.ok) return 'revoked';
    const j: any = await r.json().catch(() => ({}));
    return r.status === 400 && j.error === 'invalid_token' ? 'already_invalid' : 'failed';
  } catch { return 'failed'; }
}

// ------------------------------------------------------------------------------------------- YouTube Data API
export interface YtResponse { ok: boolean; status: number; body: any; reason?: string }
export async function ytGet(path: string, params: Record<string, string>, token: string): Promise<YtResponse> {
  try {
    const r = await fetch(`https://www.googleapis.com/youtube/v3/${path}?${new URLSearchParams(params)}`, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(12_000) });
    const body = await r.json().catch(() => ({}));
    return { ok: r.ok, status: r.status, body, reason: body?.error?.errors?.[0]?.reason };
  } catch { return { ok: false, status: 0, body: {}, reason: 'network' }; }
}

export type YtErrorKind = 'ended' | 'quota' | 'auth' | 'rate' | 'bad_request' | 'permanent' | 'transient';
// Reasons are from the official liveChatMessages.list error table plus the common API-wide ones.
export function classifyYtError(status: number, reason?: string): YtErrorKind {
  if (reason && ['liveChatEnded', 'liveChatNotFound', 'liveChatDisabled'].includes(reason)) return 'ended';
  if (reason && ['quotaExceeded', 'dailyLimitExceeded'].includes(reason)) return 'quota';
  if (status === 429 || (reason && ['rateLimitExceeded', 'userRateLimitExceeded'].includes(reason))) return 'rate';
  if (status === 401) return 'auth';
  if (status === 0 || status >= 500) return 'transient';
  if (status === 400) return 'bad_request';
  return 'permanent'; // other 4xx (403 forbidden, accessNotConfigured, 404...): retrying will not change the answer
}

// YouTube Data API quota resets at midnight Pacific Time, so the quota "day" is the Pacific calendar date.
export function pacificDay(ms: number): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ms));
}
// Documented costs: https://developers.google.com/youtube/v3/determine_quota_cost
export const QUOTA_COST = { liveBroadcastsList: 1, liveChatMessagesList: 5, channelsList: 1 } as const;

// ------------------------------------------------------------------------------------------- event extraction
// ONLY Super Chats and Super Stickers pass. Ordinary chat, memberships, etc. return null and are never stored.
export function superEvent(item: any) {
  const t = item?.snippet?.type;
  if (t !== 'superChatEvent' && t !== 'superStickerEvent') return null;
  const id = item?.id;
  if (typeof id !== 'string' || id.length < 1 || id.length > 200) return null;
  const sticker = t === 'superStickerEvent';
  const d = sticker ? item.snippet.superStickerDetails : item.snippet.superChatDetails;
  if (!d || typeof d !== 'object') return null;
  const display = cleanText(typeof d.amountDisplayString === 'string' ? d.amountDisplayString : '', 40);
  if (!display) return null;
  const micros = String(d.amountMicros ?? '');
  return {
    type: sticker ? 'youtube.supersticker' : 'youtube.superchat',
    externalId: id,
    publishedAt: String(item.snippet.publishedAt ?? ''),
    payload: {
      source: 'youtube', kind: sticker ? 'super_sticker' : 'super_chat',
      name: cleanText(typeof item.authorDetails?.displayName === 'string' ? item.authorDetails.displayName : '', 60) || 'Someone',
      display, currency: typeof d.currency === 'string' && /^[A-Z]{3}$/.test(d.currency) ? d.currency : null,
      amount_micros: /^\d{1,18}$/.test(micros) ? micros : null,
      message: typeof d.userComment === 'string' ? cleanText(d.userComment, 250) || null : null,
      sticker: typeof d.superStickerMetadata?.altText === 'string' ? cleanText(d.superStickerMetadata.altText, 100) || null : null,
    } as Record<string, unknown>,
  };
}
