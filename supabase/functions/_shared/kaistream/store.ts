// Supabase-backed implementations of the Store interfaces. Every call is error-checked and THROWS on failure:
// callers must never mistake a database error for "no row" or "duplicate".
// `sb` is a supabase-js client created with the service-role key (see lib.ts). No remote imports here.
import type { PollerStore, IngestFailure, YtState } from './poller.ts';
import { QuoteError, type Quote } from './types.ts';
import type { ClaimResult, Creator, DonationLink, DonationRow, EventRow, ListResult, LiveSnapshot, PanelData, SendResult, SettleRpc, Store, SupporterStore, WebhookClaim } from './types.ts';
import type { YtAdminStore, YtStatus } from './youtube-handlers.ts';
import { pacificDay } from './youtube.ts';
import type { PushEvent, PushOutcome, PushStore } from './push.ts';
import type { ExtensionStore } from './types.ts';

function ok<T>(r: { data: T; error: { message: string } | null }, what: string): T {
  if (r.error) throw new Error(`${what}: ${r.error.message}`);
  return r.data;
}
function oneOf<T extends string>(v: unknown, allowed: readonly T[], what: string): T {
  if (typeof v !== 'string' || !(allowed as readonly string[]).includes(v)) throw new Error(`${what}: unexpected result ${String(v)}`);
  return v as T;
}
const CREATOR_COLS = 'id,slug,display_name,bio,currency,suggested_amounts,min_amount_minor,max_amount_minor,goal,alert_settings,is_active,overlay_last_seen';

export function createStore(sb: any): Store {
  return {
    async getCreator(slug) {
      return ok(await sb.from('creators').select(CREATOR_COLS).eq('slug', slug).maybeSingle(), 'getCreator') as Creator | null;
    },
    async liveSnapshot(c): Promise<LiveSnapshot> {
      const since = c.goal?.since ?? null;
      const [ys, recent] = await Promise.all([
        sb.from('youtube_state').select('monitoring,live_chat_id,broadcast_id').eq('creator_id', c.id).maybeSingle(),
        sb.from('donations').select('donor_name,is_anonymous,amount_minor,currency').eq('creator_id', c.id).eq('status', 'succeeded').order('paid_at', { ascending: false }).limit(5),
      ]);
      const y = ok(ys, 'liveSnapshot.youtube') as any, rows = ok(recent, 'liveSnapshot.recent') as any[];
      let raised = 0;
      if (c.goal?.enabled) raised = Number(ok(await sb.rpc('goal_raised', { p_creator: c.id, p_since: since }), 'goal_raised') ?? 0);
      return { live: !!(y?.monitoring && y?.live_chat_id), stream_id: y?.monitoring && y?.live_chat_id ? y.broadcast_id : null, raised_minor: raised, recent: rows ?? [] };
    },
    async getLink(creatorId, slug) {
      return ok(await sb.from('donation_links').select('id,slug,name,suggested_amounts,min_amount_minor,max_amount_minor,allow_message')
        .eq('creator_id', creatorId).eq('slug', slug).eq('is_active', true).maybeSingle(), 'getLink') as DonationLink | null;
    },
    async recordChannel(reference, channel) { ok(await sb.rpc('record_donation_channel', { p_reference: reference, p_channel: channel }), 'record_donation_channel'); },
    async saveFxSnapshot(r) {
      const { data, error } = await sb.rpc('fx_snapshot_save', { p_rate: r.rate, p_rate_date: r.rate_date, p_fetched_at: r.fetched_at });
      if (error) throw new Error(`fx_snapshot_save failed: ${error.message}`);
      return String(data);
    },
    async createQuote(usdMinor) {
      const { data, error } = await sb.rpc('donation_quote_create', { p_usd_minor: usdMinor });
      if (error) throw new QuoteError(String(error.details || ''), error.message);
      return data as Quote;
    },
    async claimQuote(quoteId) {
      const { data, error } = await sb.rpc('donation_quote_claim', { p_quote: quoteId });
      if (error) throw new QuoteError(String(error.details || ''), error.message);
      return data as Quote;
    },
    async insertDonation(row) { return ok(await sb.from('donations').insert(row).select('id').single(), 'insertDonation') as { id: string }; },
    async getDonation(reference) {
      return ok(await sb.from('donations').select('id,reference,creator_id,amount_minor,currency,status').eq('reference', reference).maybeSingle(), 'getDonation') as DonationRow | null;
    },
    async settleSuccess(a) {
      const v = ok(await sb.rpc('settle_donation_success', {
        p_reference: a.reference, p_tx_id: a.tx_id, p_fee_minor: a.fee_minor, p_paid_at: a.paid_at, p_amount_minor: a.amount_minor, p_currency: a.currency,
      }), 'settle_donation_success');
      return oneOf<SettleRpc>(v, ['succeeded', 'already_succeeded', 'refunded', 'mismatch', 'not_found'], 'settle_donation_success');
    },
    async recordOutcome(reference, status) { return String(ok(await sb.rpc('record_donation_outcome', { p_reference: reference, p_status: status }), 'record_donation_outcome')); },
    async flagReview(reference, note) { return String(ok(await sb.rpc('flag_donation_review', { p_reference: reference, p_note: note }), 'flag_donation_review')); },
    async settleRefund(reference, refund_minor, currency) {
      return String(ok(await sb.rpc('settle_donation_refund', { p_reference: reference, p_refund_minor: refund_minor, p_currency: currency }), 'settle_donation_refund'));
    },
    async claimWebhook(key) {
      return oneOf<WebhookClaim>(ok(await sb.rpc('claim_webhook_event', { p_key: key }), 'claim_webhook_event'), ['claimed', 'duplicate', 'in_progress'], 'claim_webhook_event');
    },
    async completeWebhook(key) { ok(await sb.rpc('complete_webhook_event', { p_key: key }), 'complete_webhook_event'); },
    async failWebhook(key, error) { ok(await sb.rpc('fail_webhook_event', { p_key: key, p_error: error }), 'fail_webhook_event'); },
    async rateLimit(key, windowSeconds, max) {
      return ok(await sb.rpc('rate_limit_hit', { p_key: key, p_window_seconds: windowSeconds, p_max: max }), 'rate_limit_hit') === true;
    },
    async creatorByOverlayHash(hash) {
      return ok(await sb.from('creators').select(CREATOR_COLS).eq('overlay_token_hash', hash).maybeSingle(), 'creatorByOverlayHash') as Creator | null;
    },
    async touchOverlay(creatorId) { ok(await sb.from('creators').update({ overlay_last_seen: new Date().toISOString() }).eq('id', creatorId), 'touchOverlay'); },
    async markOverlayEvent(creatorId) { ok(await sb.rpc('touch_overlay_event', { p_creator: creatorId }), 'touch_overlay_event'); },
    async listOverlayEvents(creatorId, types, since, recentSinceIso): Promise<EventRow[]> {
      let q = sb.from('donation_events').select('id,type,payload,hidden_at').eq('creator_id', creatorId).in('type', types).order('id', { ascending: true }).limit(20);
      q = since > 0 ? q.gt('id', since) : q.gte('created_at', recentSinceIso); // first load: recent only, never replay history
      return (ok(await q, 'listOverlayEvents') as EventRow[]) ?? [];
    },
    async panelData(c): Promise<PanelData> {
      const since = c.goal?.since ?? null;
      let rq = sb.from('donations').select('donor_name,is_anonymous,amount_minor,currency').eq('creator_id', c.id).eq('status', 'succeeded').order('paid_at', { ascending: false }).limit(5);
      if (since) rq = rq.gte('paid_at', since);
      const [raised, top, recent] = await Promise.all([
        sb.rpc('goal_raised', { p_creator: c.id, p_since: since }), sb.rpc('top_donors', { p_creator: c.id, p_since: since, p_limit: 5 }), rq,
      ]);
      return { raised_minor: Number(ok(raised, 'goal_raised') ?? 0), top: (ok(top, 'top_donors') as any[]) ?? [], recent: (ok(recent, 'panel.recent') as any[]) ?? [] };
    },
  };
}

export function createPollerStore(sb: any): PollerStore {
  return {
    async listMonitoring() { return ((ok(await sb.from('youtube_state').select('creator_id').eq('monitoring', true), 'listMonitoring') as any[]) ?? []).map((r) => r.creator_id); },
    async claimLease(id, owner, seconds) {
      const rows = ok(await sb.rpc('claim_youtube_lease', { p_creator: id, p_owner: owner, p_seconds: seconds }), 'claim_youtube_lease') as YtState[] | null;
      return rows && rows.length ? rows[0] : null;
    },
    async patch(id, owner, patch) {
      const rows = ok(await sb.from('youtube_state').update(patch).eq('creator_id', id).eq('lease_owner', owner).select('creator_id'), 'youtube_state.patch') as any[];
      return !!rows && rows.length > 0;
    },
    async release(id, owner, quotaDay, used) {
      ok(await sb.from('youtube_state').update({ lease_until: null, lease_owner: null, quota_day: quotaDay, quota_used: used }).eq('creator_id', id).eq('lease_owner', owner), 'release lease');
    },
    async openSession(id, externalId, title) { return (ok(await sb.rpc('open_stream_session', { p_creator: id, p_external_id: externalId, p_title: title }), 'open_stream_session') as string) ?? null; },
    async endSession(sessionId) { ok(await sb.from('stream_sessions').update({ ended_at: new Date().toISOString() }).eq('id', sessionId).is('ended_at', null), 'endSession'); },
    async ingest(id, type, externalId, sessionId, payload) {
      return ok(await sb.rpc('ingest_external_event', { p_creator: id, p_type: type, p_external_id: externalId, p_session: sessionId, p_payload: payload }), 'ingest_external_event') === true;
    },
    async recordIngestFailure(id, type, externalId, sessionId, payload, error) {
      ok(await sb.rpc('record_ingest_failure', { p_creator: id, p_type: type, p_external_id: externalId, p_session: sessionId, p_payload: payload, p_error: error }), 'record_ingest_failure');
    },
    async listIngestFailures(id, limit): Promise<IngestFailure[]> {
      const rows = ok(await sb.from('youtube_ingest_failures').select('external_id,event_type,session_id,payload').eq('creator_id', id).is('resolved_at', null).lt('attempts', 8).order('id', { ascending: true }).limit(limit), 'listIngestFailures') as any[];
      return rows ?? [];
    },
    async resolveIngestFailure(id, externalId) {
      ok(await sb.from('youtube_ingest_failures').update({ resolved_at: new Date().toISOString() }).eq('creator_id', id).eq('external_id', externalId), 'resolveIngestFailure');
    },
  };
}

export function createYtAdminStore(sb: any): YtAdminStore {
  const endOpenSession = async (creatorId: string) => {
    const st = ok(await sb.from('youtube_state').select('session_id').eq('creator_id', creatorId).maybeSingle(), 'read session') as any;
    if (st?.session_id) ok(await sb.from('stream_sessions').update({ ended_at: new Date().toISOString() }).eq('id', st.session_id).is('ended_at', null), 'end session');
  };
  return {
    async issueState(creatorId, userId, nonce, ttl) { ok(await sb.rpc('issue_oauth_state', { p_creator: creatorId, p_user: userId, p_nonce: nonce, p_ttl_seconds: ttl }), 'issue_oauth_state'); },
    async consumeState(nonce) {
      const rows = ok(await sb.rpc('consume_oauth_state', { p_nonce: nonce }), 'consume_oauth_state') as any[] | null;
      return rows && rows.length ? { creator_id: rows[0].creator_id, user_id: rows[0].user_id } : null;
    },
    async getOwner(creatorId) { return ((ok(await sb.from('creators').select('owner_user_id').eq('id', creatorId).maybeSingle(), 'getOwner') as any)?.owner_user_id) ?? null; },
    async getCreatorIdByOwner(userId) { return ((ok(await sb.from('creators').select('id').eq('owner_user_id', userId).maybeSingle(), 'getCreatorIdByOwner') as any)?.id) ?? null; },
    async getRefreshToken(creatorId) { return ((ok(await sb.from('youtube_state').select('refresh_token').eq('creator_id', creatorId).maybeSingle(), 'getRefreshToken') as any)?.refresh_token) ?? null; },
    async saveConnection(creatorId, refreshToken, channelTitle) {
      ok(await sb.from('youtube_state').upsert({
        creator_id: creatorId, refresh_token: refreshToken, channel_title: channelTitle, monitoring: false, live_chat_id: null, broadcast_id: null, broadcast_title: null,
        next_page_token: null, session_id: null, last_error: null, lease_until: null, lease_owner: null, failure_count: 0, connected_at: new Date().toISOString(),
      }), 'saveConnection');
    },
    async status(creatorId): Promise<YtStatus> {
      const st = ok(await sb.from('youtube_state').select('channel_title,monitoring,live_chat_id,broadcast_title,last_error,last_polled_at,quota_day,quota_used,failure_count').eq('creator_id', creatorId).maybeSingle(), 'status') as any;
      if (!st) return { connected: false };
      const pend = await sb.from('youtube_ingest_failures').select('id', { count: 'exact', head: true }).eq('creator_id', creatorId).is('resolved_at', null);
      return { connected: true, failure_count: st.failure_count ?? 0, pending_failures: pend.error ? null : pend.count ?? 0, channel: st.channel_title, monitoring: st.monitoring, live: !!st.live_chat_id, broadcast: st.broadcast_title, error: st.last_error, last_polled_at: st.last_polled_at, quota_used_today: st.quota_day === pacificDay(Date.now()) ? st.quota_used : 0 };
    },
    async setMonitoring(creatorId, on) { ok(await sb.from('youtube_state').update({ monitoring: on, last_error: null, failure_count: 0 }).eq('creator_id', creatorId), 'setMonitoring'); },
    async stopMonitoring(creatorId) {
      await endOpenSession(creatorId);
      ok(await sb.from('youtube_state').update({ monitoring: false, live_chat_id: null, broadcast_id: null, broadcast_title: null, next_page_token: null, session_id: null }).eq('creator_id', creatorId), 'stopMonitoring');
    },
    async disconnect(creatorId) {
      await endOpenSession(creatorId);
      ok(await sb.from('youtube_state').delete().eq('creator_id', creatorId), 'disconnect');
    },
  };
}

export function createSupporterStore(sb: any): SupporterStore {
  const known = <T extends string>(v: any, allowed: readonly T[], what: string): any => {
    if (!v || typeof v !== 'object' || !(allowed as readonly string[]).includes(v.status)) throw new Error(`${what}: unexpected result`);
    return v;
  };
  return {
    async claim(reference, tokenHash): Promise<ClaimResult> {
      return known(ok(await sb.rpc('claim_conversation', { p_reference: reference, p_token_hash: tokenHash }), 'claim_conversation'), ['ok', 'not_found', 'not_eligible', 'already_claimed', 'blocked'], 'claim_conversation');
    },
    async postMessage(tokenHash, body, clientKey): Promise<SendResult> {
      return known(ok(await sb.rpc('supporter_post_message', { p_token_hash: tokenHash, p_body: body, p_client_key: clientKey }), 'supporter_post_message'), ['ok', 'unauthorized', 'blocked', 'closed', 'invalid'], 'supporter_post_message');
    },
    async messages(tokenHash, after, before, limit): Promise<ListResult> {
      return known(ok(await sb.rpc('supporter_messages', { p_token_hash: tokenHash, p_after: after, p_before: before, p_limit: limit }), 'supporter_messages'), ['ok', 'unauthorized'], 'supporter_messages');
    },
    async logout(tokenHash) { ok(await sb.rpc('supporter_logout', { p_token_hash: tokenHash }), 'supporter_logout'); },
    async rateLimit(key, windowSeconds, max) { return ok(await sb.rpc('rate_limit_hit', { p_key: key, p_window_seconds: windowSeconds, p_max: max }), 'rate_limit_hit') === true; },
  };
}

export function createPushStore(sb: any): PushStore {
  return {
    async claim(limit): Promise<PushEvent[]> { return (ok(await sb.rpc('claim_push_events', { p_limit: limit }), 'claim_push_events') as PushEvent[]) ?? []; },
    async finish(id: number, state) { ok(await sb.rpc('finish_push_event', { p_id: id, p_state: state }), 'finish_push_event'); },
    async recordResult(subId: string, outcome: PushOutcome) { ok(await sb.rpc('record_push_result', { p_sub_id: subId, p_outcome: outcome }), 'record_push_result'); },
  };
}

export function createExtensionStore(sb: any): ExtensionStore {
  // Resolve the device token, then run the SAME internal functions the dashboard uses, scoped to that device's creator.
  const ctx = async (hash: string): Promise<string | null> => {
    const c = ok(await sb.rpc('ext_context', { p_token_hash: hash }), 'ext_context') as any;
    return c && typeof c.creator_id === 'string' ? c.creator_id : null;
  };
  const notFound = (e: any) => /not found/i.test(String(e?.message ?? ''));
  const rpc = async (fn: string, args: Record<string, unknown>) => sb.rpc(fn, args);
  return {
    async pair(codeHash, tokenHash, name) { return ok(await rpc('ext_pair', { p_code_hash: codeHash, p_token_hash: tokenHash, p_name: name }), 'ext_pair') as any; },
    async poll(hash, after, since) { return ok(await rpc('ext_poll', { p_token_hash: hash, p_after: after, p_since: since }), 'ext_poll') as any; },
    async ack(hash, id) { ok(await rpc('ext_ack', { p_token_hash: hash, p_event_id: id }), 'ext_ack'); },
    async status(hash) { return ok(await rpc('ext_status', { p_token_hash: hash }), 'ext_status') as any; },
    async conversations(hash, search) {
      const cid = await ctx(hash); if (!cid) return { status: 'unauthorized' };
      return { status: 'ok', items: ok(await rpc('_ext_list_conversations', { p_cid: cid, p_search: search, p_limit: 50 }), 'list conversations') as any[] };
    },
    async conversation(hash, id, before) {
      const cid = await ctx(hash); if (!cid) return { status: 'unauthorized' };
      const r = await rpc('_creator_get_conversation', { p_cid: cid, p_conversation_id: id, p_before: before, p_limit: 50 });
      if (r.error) { if (notFound(r.error)) return { status: 'not_found' }; throw new Error(`get conversation: ${r.error.message}`); }
      return { status: 'ok', data: r.data };
    },
    async reply(hash, id, body, key) {
      const cid = await ctx(hash); if (!cid) return { status: 'unauthorized' };
      const r = await rpc('_creator_send_message', { p_cid: cid, p_conversation_id: id, p_body: body, p_client_key: key });
      if (r.error) { if (notFound(r.error)) return { status: 'not_found' }; throw new Error(`send message: ${r.error.message}`); }
      return r.data;
    },
    async markRead(hash, id, unread) {
      const cid = await ctx(hash); if (!cid) return { status: 'unauthorized' };
      const r = await rpc('_creator_mark_read', { p_cid: cid, p_conversation_id: id, p_unread: unread });
      if (r.error) { if (notFound(r.error)) return { status: 'not_found' }; throw new Error(`mark read: ${r.error.message}`); }
      return { status: 'ok' };
    },
    async links(hash) {
      const cid = await ctx(hash); if (!cid) return { status: 'unauthorized' };
      return { status: 'ok', data: ok(await rpc('_dashboard_links', { p_cid: cid }), 'links') };
    },
    async logout(hash) { ok(await rpc('ext_logout', { p_token_hash: hash }), 'ext_logout'); },
    async rateLimit(key, windowSeconds, max) { return ok(await rpc('rate_limit_hit', { p_key: key, p_window_seconds: windowSeconds, p_max: max }), 'rate_limit_hit') === true; },
  };
}
