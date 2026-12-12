// OAuth callback + owner control endpoint for the YouTube integration.
import { randomHex } from './crypto.ts';
import { appUrl, type Env } from './cors.ts';
import { readBody, responder } from './http.ts';
import { buildAuthUrl, createState, readState, SCOPE, STATE_TTL_SECONDS, type YtConfig } from './youtube.ts';

export interface GoogleApi {
  exchangeCode(code: string): Promise<{ access_token: string; refresh_token?: string; scope?: string }>;
  fetchChannel(accessToken: string): Promise<{ title: string } | null>;
  revoke(token: string): Promise<'revoked' | 'already_invalid' | 'failed'>;
}
export interface YtStatus { connected: boolean; channel?: string | null; monitoring?: boolean; live?: boolean; broadcast?: string | null; error?: string | null; last_polled_at?: string | null; quota_used_today?: number; failure_count?: number; pending_failures?: number | null; quota_budget?: number }
export interface YtAdminStore {
  issueState(creatorId: string, userId: string, nonce: string, ttlSeconds: number): Promise<void>;
  consumeState(nonce: string): Promise<{ creator_id: string; user_id: string } | null>;
  getOwner(creatorId: string): Promise<string | null>;
  getCreatorIdByOwner(userId: string): Promise<string | null>;
  getRefreshToken(creatorId: string): Promise<string | null>;
  saveConnection(creatorId: string, refreshToken: string, channelTitle: string): Promise<void>;   // throws on DB error
  status(creatorId: string): Promise<YtStatus>;
  setMonitoring(creatorId: string, on: boolean): Promise<void>;
  stopMonitoring(creatorId: string): Promise<void>;
  disconnect(creatorId: string): Promise<void>;
}

// --------------------------------------------------------------------------------------------- youtube-callback
export function makeCallbackHandler(d: { env: Env; cfg: YtConfig; store: YtAdminStore; google: GoogleApi }) {
  return async (req: Request): Promise<Response> => {
    let app: string;
    try { app = appUrl(d.env); } catch (e) { console.error(e); return new Response('Server misconfigured', { status: 500 }); }
    const back = (s: string) => Response.redirect(`${app}/?kaistream=youtube&youtube=${s}`, 302);
    const u = new URL(req.url);
    const code = u.searchParams.get('code'), stateTok = u.searchParams.get('state');
    if (u.searchParams.get('error') || !code || !stateTok || code.length > 2048) return back('denied');

    // 1) Signature + expiry.
    const st = await readState(d.cfg, stateTok);
    if (!st) return back('denied');
    // 2) One-time use. A replayed callback finds the nonce already consumed.
    let claim: { creator_id: string; user_id: string } | null;
    try { claim = await d.store.consumeState(st.n); } catch (e) { console.error('consume state failed', (e as Error).message); return back('error'); }
    if (!claim || claim.creator_id !== st.c || claim.user_id !== st.u) return back('denied');
    // 3) Bound to the account that is CURRENTLY the owner of the Studio Kairegi creator.
    let owner: string | null;
    try { owner = await d.store.getOwner(st.c); } catch (e) { console.error('owner lookup failed', (e as Error).message); return back('error'); }
    if (!owner || owner !== st.u) return back('denied');

    let tokens;
    try { tokens = await d.google.exchangeCode(code); } catch (e) { console.error('token exchange failed', (e as Error).message); return back('error'); }
    // From here on, any failure must revoke what we just obtained so no orphan grant is left behind.
    const bail = async (outcome: string) => { if (tokens.refresh_token) await d.google.revoke(tokens.refresh_token).catch(() => {}); return back(outcome); };
    if (!tokens.refresh_token) return back('no_offline_access');
    if (!(tokens.scope ?? '').split(' ').includes(SCOPE)) return bail('error');

    let channel: { title: string } | null;
    try { channel = await d.google.fetchChannel(tokens.access_token); } catch (e) { console.error('channel lookup failed', (e as Error).message); return bail('error'); }
    if (!channel) return bail('no_channel');

    let previous: string | null = null;
    try { previous = await d.store.getRefreshToken(st.c); } catch { /* best effort: only used to clean up the old grant */ }
    try { await d.store.saveConnection(st.c, tokens.refresh_token, channel.title); }
    catch (e) { console.error('saving connection failed', (e as Error).message); return bail('error'); } // never report "connected" if the write failed
    if (previous && previous !== tokens.refresh_token) await d.google.revoke(previous).catch(() => {});
    return back('connected');
  };
}

// --------------------------------------------------------------------------------------------------- youtube
export function makeControlHandler(d: {
  env: Env; cfg: YtConfig; store: YtAdminStore; google: GoogleApi;
  authenticate(jwt: string): Promise<string | null>;   // returns the Supabase auth user id, or null
  kickPoll(): void;                                    // best-effort immediate poll
  quotaBudget?: number;                                // daily quota budget shown in the diagnostics (D-5); default 10,000
  now?: () => number;
}) {
  return async (req: Request): Promise<Response> => {
    const r = responder(req, d.env);
    if (req.method === 'OPTIONS') return r.preflight();
    const blocked = r.blockedOrigin(); if (blocked) return blocked;
    if (req.method !== 'POST') return r.json({ error: 'Method not allowed' }, 405);
    try {
      const jwt = (req.headers.get('authorization') ?? '').replace(/^Bearer\s+/i, '');
      const userId = jwt ? await d.authenticate(jwt) : null;
      if (!userId) return r.json({ error: 'Unauthorized' }, 401);
      const creatorId = await d.store.getCreatorIdByOwner(userId);
      if (!creatorId) return r.json({ error: 'Not the Studio Kairegi owner' }, 403);

      const raw = await readBody(req, 2048);
      let action: unknown;
      try { action = raw ? JSON.parse(raw)?.action : undefined; } catch { action = undefined; }

      switch (action) {
        case 'auth-url': {
          const { token, nonce } = await createState(d.cfg, creatorId, userId, (d.now ?? Date.now)(), randomHex(16));
          await d.store.issueState(creatorId, userId, nonce, STATE_TTL_SECONDS);
          return r.json({ url: buildAuthUrl(d.cfg, token) });
        }
        case 'status': { const s = await d.store.status(creatorId); return r.json(s.connected ? { ...s, quota_budget: d.quotaBudget ?? 10_000 } : s); }
        case 'start': {
          if (!(await d.store.getRefreshToken(creatorId))) return r.json({ error: 'YouTube is not connected' }, 400);
          await d.store.setMonitoring(creatorId, true);
          d.kickPoll();
          return r.json({ ok: true });
        }
        case 'stop': await d.store.stopMonitoring(creatorId); return r.json({ ok: true });
        case 'disconnect': {
          const refresh = await d.store.getRefreshToken(creatorId);
          if (!refresh) return r.json({ ok: true, revoked: true });
          const outcome = await d.google.revoke(refresh);
          await d.store.disconnect(creatorId);            // local state is removed even if revocation failed
          return r.json({ ok: true, revoked: outcome !== 'failed' });
        }
        default: return r.json({ error: 'Unknown action' }, 400);
      }
    } catch (e) {
      console.error('youtube control error:', (e as Error).message);
      return r.json({ error: 'Something went wrong' }, 500);
    }
  };
}
