// YouTube live-chat poller core (Super Chat / Super Sticker only). All I/O is injected so the control flow is testable.
import { classifyYtError, OAuthError, pacificDay, QUOTA_COST, superEvent, type YtResponse } from './youtube.ts';

export interface YtState {
  creator_id: string; refresh_token: string; monitoring: boolean; live_chat_id: string | null; broadcast_id: string | null;
  broadcast_title: string | null; next_page_token: string | null; session_id: string | null; last_error: string | null;
  quota_day: string | null; quota_used: number; failure_count: number;
}
export interface IngestFailure { external_id: string; event_type: string; session_id: string | null; payload: any }
export interface YtApi {
  accessToken(refresh: string): Promise<string>;            // throws OAuthError (permanent or transient)
  liveBroadcasts(token: string): Promise<YtResponse>;
  liveChatMessages(token: string, params: Record<string, string>): Promise<YtResponse>;
}
export interface PollerStore {
  listMonitoring(): Promise<string[]>;
  claimLease(id: string, owner: string, seconds: number): Promise<YtState | null>;
  patch(id: string, owner: string, patch: Record<string, unknown>): Promise<boolean>;   // false => lease lost; throws on DB error
  release(id: string, owner: string, quotaDay: string, used: number): Promise<void>;
  openSession(id: string, externalId: string, title: string): Promise<string | null>;
  endSession(sessionId: string): Promise<void>;
  ingest(id: string, type: string, externalId: string, sessionId: string | null, payload: unknown): Promise<boolean>; // throws on error
  recordIngestFailure(id: string, type: string, externalId: string, sessionId: string | null, payload: unknown, error: string): Promise<void>;
  listIngestFailures(id: string, limit: number): Promise<IngestFailure[]>;
  resolveIngestFailure(id: string, externalId: string): Promise<void>;
}
export interface PollerDeps { store: PollerStore; api: YtApi; owner: string; dailyQuota: number; now: () => number; sleep: (ms: number) => Promise<void>; log?: (...a: unknown[]) => void }

export const LEASE_SECONDS = 75;
const MAX_CONSECUTIVE_ERRORS = 5;   // within one cycle
const MAX_CYCLE_FAILURES = 10;      // consecutive failed cycles (~10 minutes) before monitoring is switched off
const QUOTA_MSG = 'The YouTube API daily quota is used up, so monitoring was switched off. Quota resets at midnight Pacific Time; press Start monitoring again afterwards.';

class Stop extends Error { constructor(m: string) { super(m); this.name = 'Stop'; } }
class LeaseLost extends Error { constructor() { super('lease lost'); this.name = 'LeaseLost'; } }
class Transient extends Error { constructor(m: string) { super(m); this.name = 'Transient'; } }

export type PollResult = 'skipped' | 'waiting' | 'polled' | 'stopped' | 'failed' | 'lease_lost';

export async function pollCreator(d: PollerDeps, id: string, deadline: number): Promise<PollResult> {
  const { store, api, owner } = d;
  const log = d.log ?? (() => {});
  let s = await store.claimLease(id, owner, LEASE_SECONDS);
  if (!s) return 'skipped';

  // Quota "day" is the PACIFIC date: YouTube resets quota at midnight Pacific Time, not UTC.
  const today = pacificDay(d.now());
  let used = s.quota_day === today ? s.quota_used : 0;

  const save = async (patch: Record<string, unknown>) => {
    s = { ...(s as YtState), ...patch } as YtState;
    if (!(await store.patch(id, owner, { ...patch, quota_day: today, quota_used: used }))) throw new LeaseLost();
  };
  const stop = async (msg: string) => {
    const st = s as YtState;
    if (st.session_id) await store.endSession(st.session_id).catch((e) => log('endSession failed', e));
    await save({ monitoring: false, live_chat_id: null, broadcast_id: null, broadcast_title: null, next_page_token: null, session_id: null, last_error: msg, failure_count: 0 });
  };
  // Charge BEFORE the call (failed/invalid requests also cost at least 1 unit). Refuse to exceed the daily budget.
  const charge = (cost: number) => { if (used + cost > d.dailyQuota) throw new Stop(QUOTA_MSG); used += cost; };
  const token = async () => {
    try { return await api.accessToken((s as YtState).refresh_token); }
    catch (e) {
      if (e instanceof OAuthError && e.permanent) throw new Stop('YouTube access was revoked or has expired. Please reconnect YouTube.');
      throw new Transient(`Could not refresh YouTube access (${(e as Error).message})`);
    }
  };
  const apiError = (r: YtResponse): never => {
    const k = classifyYtError(r.status, r.reason);
    const label = `YouTube error ${r.status}${r.reason ? ': ' + r.reason : ''}`;
    if (k === 'ended') throw new Stop('The stream ended, so monitoring was switched off.');
    if (k === 'quota') { used = d.dailyQuota; throw new Stop(QUOTA_MSG); }
    if (k === 'permanent' || k === 'bad_request' || k === 'auth') throw new Stop(`${label}. Monitoring was switched off; fix the problem and press Start monitoring.`);
    throw new Transient(label);
  };

  try {
    let tok = await token();

    // Recover events a previous cycle could not insert (they were parked in youtube_ingest_failures).
    for (const f of await store.listIngestFailures(id, 20)) {
      try { await store.ingest(id, f.event_type, f.external_id, f.session_id, f.payload); await store.resolveIngestFailure(id, f.external_id); }
      catch (e) {
        log('ingest recovery failed', f.external_id, (e as Error).message);
        // Bump the attempt counter so a permanently failing row stops being retried (the list query caps attempts).
        await store.recordIngestFailure(id, f.event_type, f.external_id, f.session_id, f.payload, (e as Error).message).catch(() => {});
      }
    }

    // 1) Find the active broadcast.
    if (!(s as YtState).live_chat_id) {
      charge(QUOTA_COST.liveBroadcastsList);
      let r = await api.liveBroadcasts(tok);
      if (!r.ok && classifyYtError(r.status, r.reason) === 'auth') { tok = await token(); charge(QUOTA_COST.liveBroadcastsList); r = await api.liveBroadcasts(tok); }
      if (!r.ok) apiError(r);
      const b = r.body?.items?.[0];
      if (!b?.id || !b?.snippet?.liveChatId) {
        await save({ last_error: b ? 'The live broadcast has no live chat (is chat disabled?).' : null, last_polled_at: new Date(d.now()).toISOString(), failure_count: 0 });
        return 'waiting';
      }
      // Atomic open-or-reuse: a crash between this call and the save below can never create a second session.
      const sid = await store.openSession(id, String(b.id), String(b.snippet.title ?? ''));
      await save({ live_chat_id: b.snippet.liveChatId, broadcast_id: b.id, broadcast_title: String(b.snippet.title ?? '').slice(0, 200), next_page_token: null, session_id: sid, last_error: null });
    }

    // 2) Poll chat. The first call (no token) returns history, so on a fresh start only recent super events are shown.
    let fresh = !(s as YtState).next_page_token;
    let consecutive = 0, storeFailures = 0, refreshed = false, resetPageToken = false;
    while (d.now() < deadline) {
      charge(QUOTA_COST.liveChatMessagesList);
      const params: Record<string, string> = { liveChatId: (s as YtState).live_chat_id as string, part: 'snippet,authorDetails', maxResults: '200' };
      if ((s as YtState).next_page_token) params.pageToken = (s as YtState).next_page_token as string;
      const r = await api.liveChatMessages(tok, params);

      if (!r.ok) {
        const k = classifyYtError(r.status, r.reason);
        if (k === 'auth' && !refreshed) { refreshed = true; tok = await token(); continue; }
        if (k === 'bad_request' && params.pageToken && !resetPageToken) { // stale/invalid page token: restart once; dedup makes this safe
          resetPageToken = true; fresh = true; await save({ next_page_token: null }); continue;
        }
        if (k !== 'rate' && k !== 'transient') apiError(r); // ended / quota / permanent: stop; never retried forever
        if (++consecutive >= MAX_CONSECUTIVE_ERRORS) throw new Transient(`YouTube error ${r.status}${r.reason ? ': ' + r.reason : ''}`);
        await d.sleep(Math.min(Math.min(5000 * 2 ** (consecutive - 1), 30_000), Math.max(0, deadline - d.now())));
        continue;
      }
      consecutive = 0;

      let pageStored = true;
      for (const it of r.body?.items ?? []) {
        const ev = superEvent(it);                                   // ordinary chat => null => ignored entirely
        if (!ev) continue;
        if (fresh && Date.parse(ev.publishedAt) < d.now() - 120_000) continue;
        try { await store.ingest(id, ev.type, ev.externalId, (s as YtState).session_id, ev.payload); }
        catch (e) {
          try { await store.recordIngestFailure(id, ev.type, ev.externalId, (s as YtState).session_id, ev.payload, (e as Error).message); log('parked failed ingest', ev.externalId); }
          catch (e2) { pageStored = false; log('could not store or park event', ev.externalId, (e2 as Error).message); break; }
        }
      }
      if (!pageStored) {
        // Do NOT advance the page token: the same page is fetched again (dedup by YouTube message id makes that safe).
        if (++storeFailures >= MAX_CONSECUTIVE_ERRORS) throw new Transient('Could not store Super Chat events (database error)');
        await d.sleep(Math.min(5000, Math.max(0, deadline - d.now())));
        continue;
      }
      fresh = false; storeFailures = 0;
      await save({ next_page_token: r.body?.nextPageToken ?? (s as YtState).next_page_token, last_polled_at: new Date(d.now()).toISOString(), last_error: null, failure_count: 0 });
      if (r.body?.offlineAt) throw new Stop('The stream went offline, so monitoring was switched off.');
      await d.sleep(Math.min(Math.max(Number(r.body?.pollingIntervalMillis) || 5000, 3000), Math.max(0, deadline - d.now())));
    }
    return 'polled';
  } catch (e) {
    try {
      if (e instanceof LeaseLost) return 'lease_lost';
      if (e instanceof Stop) { await stop(e.message); return 'stopped'; }
      // Transient or unexpected: keep monitoring, count the failure, give up after MAX_CYCLE_FAILURES in a row.
      log('poll cycle failed', (e as Error).message);
      const n = ((s as YtState).failure_count ?? 0) + 1;
      if (n >= MAX_CYCLE_FAILURES) { await stop(`YouTube kept failing (${(e as Error).message}). Monitoring was switched off; press Start monitoring to retry.`); return 'stopped'; }
      await save({ failure_count: n, last_error: `Temporary problem (${(e as Error).message}). Retrying automatically.` });
      return 'failed';
    } catch (e2) { return e2 instanceof LeaseLost ? 'lease_lost' : 'failed'; }
  } finally {
    await store.release(id, owner, today, used).catch((e) => log('release failed', e));
  }
}

export async function runPoll(d: PollerDeps, loopMs = 55_000) {
  const deadline = d.now() + loopMs;
  const ids = await d.store.listMonitoring();
  const results: Record<string, PollResult> = {};
  await Promise.all(ids.map(async (id) => { results[id] = await pollCreator(d, id, deadline).catch((e) => { d.log?.('poll crashed', e); return 'failed' as PollResult; }); }));
  return results;
}
