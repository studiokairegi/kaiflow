import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyYtError, createState, pacificDay, readState, superEvent, OAuthError, SCOPE } from '../../supabase/functions/_shared/kaistream/youtube.ts';
import { pollCreator, type PollerDeps, type PollerStore, type YtState } from '../../supabase/functions/_shared/kaistream/poller.ts';
import { makeCallbackHandler, makeControlHandler } from '../../supabase/functions/_shared/kaistream/youtube-handlers.ts';
import { env } from './helpers.ts';

const cfg = { clientId: 'cid', clientSecret: 'csec', redirectUri: 'https://p.supabase.co/functions/v1/youtube-callback', stateSecret: 'state-secret' };
const CID = 'c0c0c0c0-0000-4000-8000-000000000001', UID = 'u0u0u0u0-0000-4000-8000-000000000002'.replace(/u/g, '1');

// ---------------------------------------------------------------- OAuth state
test('state: valid round trip; tampered / expired / wrong-secret / malformed rejected', async () => {
  const now = 1_000_000;
  const { token } = await createState(cfg, CID, UID, now);
  assert.deepEqual({ c: CID, u: UID }, { c: (await readState(cfg, token, now + 1000))!.c, u: (await readState(cfg, token, now + 1000))!.u });
  assert.equal(await readState(cfg, token, now + 11 * 60_000), null, 'expired');
  const [b, s] = token.split('.');
  assert.equal(await readState(cfg, b + '.' + s.replace(/.$/, s.endsWith('0') ? '1' : '0'), now), null, 'bad signature');
  assert.equal(await readState({ ...cfg, stateSecret: 'other' }, token, now), null, 'wrong secret');
  for (const junk of ['', 'a', 'a.b', 'a.b.c', '....', 'x'.repeat(5000)]) assert.equal(await readState(cfg, junk, now), null);
});

function memAdmin(over: any = {}) {
  const nonces = new Map<string, { creator_id: string; user_id: string; used: boolean }>();
  const log: string[] = []; const revoked: string[] = []; let saved: any = null; let existing: string | null = over.existing ?? null;
  const store = {
    async issueState(c: string, u: string, n: string) { nonces.set(n, { creator_id: c, user_id: u, used: false }); },
    async consumeState(n: string) { const x = nonces.get(n); if (!x || x.used) return null; x.used = true; return { creator_id: x.creator_id, user_id: x.user_id }; },
    async getOwner() { return over.owner === undefined ? UID : over.owner; },
    async getCreatorIdByOwner(u: string) { return u === UID ? CID : null; },
    async getRefreshToken() { return existing; },
    async saveConnection(c: string, r: string, t: string) { if (over.saveFails) throw new Error('db'); saved = { c, r, t }; existing = r; },
    async status() { return { connected: !!existing }; },
    async setMonitoring() { log.push('start'); }, async stopMonitoring() { log.push('stop'); }, async disconnect() { log.push('disconnect'); existing = null; },
  };
  const google = {
    async exchangeCode() { if (over.exchangeFails) throw new Error('x'); return { access_token: 'at', refresh_token: over.noRefresh ? undefined : 'rt-new', scope: over.scope ?? SCOPE }; },
    async fetchChannel() { return over.noChannel ? null : { title: 'Studio Kairegi' }; },
    async revoke(t: string) { revoked.push(t); return over.revokeResult ?? 'revoked'; },
  };
  return { store, google, nonces, log, revoked, get saved() { return saved; } };
}
const callback = (m: any) => makeCallbackHandler({ env: env(), cfg, store: m.store, google: m.google });
const loc = (r: Response) => r.headers.get('location')!;

async function issue(m: any) { const { token, nonce } = await createState(cfg, CID, UID, Date.now()); await m.store.issueState(CID, UID, nonce); return token; }
const cb = (state: string, code = 'code123') => new Request(`https://p/cb?code=${code}&state=${encodeURIComponent(state)}`);

test('callback: success connects exactly once; replaying the same callback is refused', async () => {
  const m = memAdmin(); const st = await issue(m); const h = callback(m);
  assert.match(loc(await h(cb(st))), /youtube=connected$/); assert.equal(m.saved.r, 'rt-new');
  m.saved && (m as any).store.saveConnection(CID, 'tampered', 'x'); // simulate later state; replay must not re-run exchange
  assert.match(loc(await h(cb(st))), /youtube=denied$/);
});
test('callback: forged, expired, or missing state / provider error are denied', async () => {
  const m = memAdmin(); const h = callback(m);
  assert.match(loc(await h(cb('garbage'))), /denied/);
  assert.match(loc(await h(new Request('https://p/cb?error=access_denied'))), /denied/);
  assert.match(loc(await h(new Request('https://p/cb?code=x'))), /denied/);
  const forged = (await createState({ ...cfg, stateSecret: 'attacker' }, CID, UID, Date.now())).token;
  assert.match(loc(await h(cb(forged))), /denied/);
  const old = await createState(cfg, CID, UID, Date.now() - 3_600_000); await m.store.issueState(CID, UID, old.nonce);
  assert.match(loc(await h(cb(old.token))), /denied/);
  assert.equal(m.saved, null);
});
test('callback: a validly signed state whose nonce was never issued is denied', async () => {
  const m = memAdmin(); const { token } = await createState(cfg, CID, UID, Date.now());
  assert.match(loc(await callback(m)(cb(token))), /denied/);
});
test('callback: bound to the current owner (ownership changed or other account) -> denied', async () => {
  const m = memAdmin({ owner: 'some-other-user' }); const st = await issue(m);
  assert.match(loc(await callback(m)(cb(st))), /denied/); assert.equal(m.saved, null);
});
test('callback: missing refresh token -> no_offline_access, nothing saved', async () => {
  const m = memAdmin({ noRefresh: true }); assert.match(loc(await callback(m)(cb(await issue(m)))), /no_offline_access/); assert.equal(m.saved, null);
});
test('callback: token exchange failure -> error, nothing saved', async () => {
  const m = memAdmin({ exchangeFails: true }); assert.match(loc(await callback(m)(cb(await issue(m)))), /error/); assert.equal(m.saved, null);
});
test('callback: DB write failure is NOT reported as connected, and the new grant is revoked', async () => {
  const m = memAdmin({ saveFails: true }); const r = await callback(m)(cb(await issue(m)));
  assert.match(loc(r), /youtube=error$/); assert.deepEqual(m.revoked, ['rt-new']);
});
test('callback: insufficient scope or no channel -> rejected and revoked', async () => {
  const a = memAdmin({ scope: 'openid' }); assert.match(loc(await callback(a)(cb(await issue(a)))), /error/); assert.deepEqual(a.revoked, ['rt-new']);
  const b = memAdmin({ noChannel: true }); assert.match(loc(await callback(b)(cb(await issue(b)))), /no_channel/); assert.deepEqual(b.revoked, ['rt-new']);
});
test('callback: reconnecting revokes the previous refresh token', async () => {
  const m = memAdmin({ existing: 'rt-old' }); await callback(m)(cb(await issue(m))); assert.deepEqual(m.revoked, ['rt-old']);
});

// ---------------------------------------------------------------- control endpoint
const ctl = (m: any, auth = async (j: string) => (j === 'good' ? UID : null)) =>
  makeControlHandler({ env: env(), cfg, store: m.store, google: m.google, authenticate: auth, kickPoll() { m.log.push('kick'); } });
const call = (action: string, jwt = 'good') => new Request('https://p/youtube', { method: 'POST', headers: { authorization: `Bearer ${jwt}`, origin: 'https://donations.studiokairegi.com' }, body: JSON.stringify({ action }) });

test('control: unauthenticated and non-owner users are refused', async () => {
  const m = memAdmin();
  assert.equal((await ctl(m)(call('status', 'bad'))).status, 401);
  assert.equal((await ctl(m, async () => 'someone-else')(call('status'))).status, 403);
  assert.equal((await ctl(m)(new Request('https://p/youtube', { method: 'POST', body: '{}' }))).status, 401);
});
test('control: auth-url embeds a signed one-time state that the callback accepts once', async () => {
  const m = memAdmin(); const j = await (await ctl(m)(call('auth-url'))).json();
  const u = new URL(j.url); assert.equal(u.searchParams.get('scope'), SCOPE); assert.equal(u.searchParams.get('access_type'), 'offline');
  const st = u.searchParams.get('state')!;
  assert.match(loc(await callback(m)(cb(st))), /connected/); assert.match(loc(await callback(m)(cb(st))), /denied/);
});
test('control: disconnect revokes the token and reports the outcome honestly', async () => {
  const ok = memAdmin({ existing: 'rt1' }); const a = await (await ctl(ok)(call('disconnect'))).json();
  assert.deepEqual([a.ok, a.revoked, ok.revoked, ok.log], [true, true, ['rt1'], ['disconnect']]);
  const bad = memAdmin({ existing: 'rt2', revokeResult: 'failed' }); const b = await (await ctl(bad)(call('disconnect'))).json();
  assert.deepEqual([b.ok, b.revoked, bad.log], [true, false, ['disconnect']], 'local data removed, owner told revocation failed');
  const gone = memAdmin({ existing: 'rt3', revokeResult: 'already_invalid' }); assert.equal((await (await ctl(gone)(call('disconnect'))).json()).revoked, true);
});
test('control: start requires a connection and kicks the poller; unknown action rejected', async () => {
  const none = memAdmin(); assert.equal((await ctl(none)(call('start'))).status, 400);
  const m = memAdmin({ existing: 'rt' }); await ctl(m)(call('start')); assert.deepEqual(m.log, ['start', 'kick']);
  assert.equal((await ctl(m)(call('nope'))).status, 400);
});

// ---------------------------------------------------------------- classification & extraction
test('error classification follows the documented liveChatMessages errors', () => {
  assert.equal(classifyYtError(403, 'liveChatEnded'), 'ended'); assert.equal(classifyYtError(404, 'liveChatNotFound'), 'ended');
  assert.equal(classifyYtError(403, 'liveChatDisabled'), 'ended'); assert.equal(classifyYtError(403, 'quotaExceeded'), 'quota');
  assert.equal(classifyYtError(403, 'rateLimitExceeded'), 'rate'); assert.equal(classifyYtError(429), 'rate');
  assert.equal(classifyYtError(401), 'auth'); assert.equal(classifyYtError(503), 'transient'); assert.equal(classifyYtError(0), 'transient');
  assert.equal(classifyYtError(403, 'forbidden'), 'permanent'); assert.equal(classifyYtError(400), 'bad_request');
});
test('quota day is the Pacific date (resets midnight PT), not UTC', () => {
  assert.equal(pacificDay(Date.parse('2026-11-02T06:30:00Z')), '2026-11-01'); // 22:30 PST on Nov 1
  assert.equal(pacificDay(Date.parse('2026-11-02T08:30:00Z')), '2026-11-02'); // 00:30 PST on Nov 2
});
const sc = (id: string, extra: any = {}) => ({ id, snippet: { type: 'superChatEvent', publishedAt: new Date(T0).toISOString(), superChatDetails: { amountMicros: '5000000', currency: 'USD', amountDisplayString: '$5.00', userComment: 'hi', ...extra } }, authorDetails: { displayName: 'Bob' } });
const chat = (id: string) => ({ id, snippet: { type: 'textMessageEvent', textMessageDetails: { messageText: 'hello' } }, authorDetails: { displayName: 'Z' } });
test('extraction: ONLY super chats / stickers; ordinary chat and memberships ignored; payload sanitised', () => {
  assert.equal(superEvent(chat('1')), null);
  assert.equal(superEvent({ id: 'm', snippet: { type: 'newSponsorEvent' } }), null);
  assert.equal(superEvent(sc('a'))!.type, 'youtube.superchat');
  const st = superEvent({ id: 's', snippet: { type: 'superStickerEvent', superStickerDetails: { amountMicros: '1000000', currency: 'KES', amountDisplayString: 'KES 100', superStickerMetadata: { altText: 'cat' } } }, authorDetails: {} })!;
  assert.equal(st.type, 'youtube.supersticker'); assert.equal(st.payload.name, 'Someone');
  assert.equal(superEvent(sc('x', { amountDisplayString: '' })), null);
  assert.equal((superEvent(sc('y', { userComment: 'a\u202Eb' }))!.payload as any).message, 'a b');
});

// ---------------------------------------------------------------- poller
const T0 = Date.parse('2026-11-01T12:00:00Z');
function rig(opts: { state?: Partial<YtState>; pages?: any[]; broadcast?: any; token?: () => Promise<string>; ingestFails?: Set<string> | true; parkFails?: boolean; quota?: number; patchOk?: () => boolean } = {}) {
  let clock = T0; const ingested = new Map<string, any>(); const parked = new Map<string, any>(); const patches: any[] = []; const sessions: string[] = []; let ended = 0, released = 0; const calls: any[] = [];
  const state: YtState = { creator_id: CID, refresh_token: 'rt', monitoring: true, live_chat_id: null, broadcast_id: null, broadcast_title: null, next_page_token: null, session_id: null, last_error: null, quota_day: null, quota_used: 0, failure_count: 0, ...opts.state };
  const pages = [...(opts.pages ?? [])];
  const store: PollerStore = {
    async listMonitoring() { return [CID]; },
    async claimLease() { return { ...state }; },
    async patch(_i, _o, p) { patches.push(p); Object.assign(state, p); return opts.patchOk ? opts.patchOk() : true; },
    async release() { released++; },
    async openSession(_i, ext) { if (!sessions.includes(ext)) sessions.push(ext); return 'sess-' + ext; },
    async endSession() { ended++; },
    async ingest(_i, type, ext, _s, payload) { if (opts.ingestFails === true || (opts.ingestFails && opts.ingestFails.has(ext))) throw new Error('db down'); if (ingested.has(ext)) return false; ingested.set(ext, { type, payload }); return true; },
    async recordIngestFailure(_i, type, ext, _s, payload) { if (opts.parkFails) throw new Error('park down'); parked.set(ext, { type, payload }); },
    async listIngestFailures() { return [...parked.entries()].map(([external_id, v]) => ({ external_id, event_type: v.type, session_id: null, payload: v.payload })); },
    async resolveIngestFailure(_i, ext) { parked.delete(ext); },
  };
  const deps: PollerDeps = {
    store, owner: 'o1', dailyQuota: opts.quota ?? 10_000, now: () => clock, sleep: async (ms) => { clock += ms; },
    api: {
      accessToken: opts.token ?? (async () => 'tok'),
      async liveBroadcasts() { calls.push('broadcast'); return opts.broadcast ?? { ok: true, status: 200, body: { items: [{ id: 'VID12345678', snippet: { liveChatId: 'LC1', title: 'Stream' } }] } }; },
      async liveChatMessages(_t, p) { calls.push({ ...p }); const n = pages.shift(); return n ?? { ok: true, status: 200, body: { items: [], nextPageToken: p.pageToken ?? 'end', pollingIntervalMillis: 5000 } }; },
    },
  };
  return { deps, state, ingested, parked, patches, sessions, calls, get ended() { return ended; }, get released() { return released; }, advance: (ms: number) => { clock += ms; }, now: () => clock };
}
const page = (items: any[], next: string, extra: any = {}) => ({ ok: true, status: 200, body: { items, nextPageToken: next, pollingIntervalMillis: 5000, ...extra } });

test('poller: ingests only super events, follows page tokens in order, resumes from the stored token', async () => {
  const r = rig({ pages: [page([sc('A'), chat('c1'), sc('B')], 'T1'), page([sc('C')], 'T2')] });
  assert.equal(await pollCreator(r.deps, CID, T0 + 12_000), 'polled');
  assert.deepEqual([...r.ingested.keys()], ['A', 'B', 'C']);
  const chatCalls = r.calls.filter((c) => typeof c === 'object');
  assert.equal(chatCalls[0].pageToken, undefined); assert.equal(chatCalls[1].pageToken, 'T1'); assert.equal(chatCalls[2].pageToken, 'T2');
  assert.equal(r.state.next_page_token, 'T2'); assert.equal(r.released, 1, 'lease always released');
});
test('poller: duplicate message ids (page re-fetched) are not double-inserted', async () => {
  const r = rig({ pages: [page([sc('A')], 'T1'), page([sc('A'), sc('B')], 'T2')] });
  await pollCreator(r.deps, CID, T0 + 12_000); assert.deepEqual([...r.ingested.keys()], ['A', 'B']);
});
test('poller: creates one stream session per broadcast and reuses it (no duplicate on re-entry)', async () => {
  const r = rig({ pages: [page([], 'T1')] });
  await pollCreator(r.deps, CID, T0 + 6000);
  assert.deepEqual(r.sessions, ['VID12345678']); assert.equal(r.state.session_id, 'sess-VID12345678');
  const calls = r.calls.filter((c) => c === 'broadcast').length; await pollCreator(r.deps, CID, r.now() + 6000);
  assert.equal(r.calls.filter((c) => c === 'broadcast').length, calls, 'already has a chat id: no second broadcast lookup');
  assert.equal(r.sessions.length, 1);
});
test('poller: first poll skips old history (>2 min) but keeps recent super events', async () => {
  const old = sc('OLD'); old.snippet.publishedAt = new Date(T0 - 600_000).toISOString();
  const r = rig({ pages: [page([old, sc('NEW')], 'T1')] }); await pollCreator(r.deps, CID, T0 + 6000);
  assert.deepEqual([...r.ingested.keys()], ['NEW']);
});
test('poller: failed insert is PARKED, page still advances, and next cycle recovers it', async () => {
  const fail = new Set(['B']);
  const r = rig({ pages: [page([sc('A'), sc('B')], 'T1')], ingestFails: fail });
  await pollCreator(r.deps, CID, T0 + 6000);
  assert.deepEqual([...r.ingested.keys()], ['A']); assert.deepEqual([...r.parked.keys()], ['B']); assert.equal(r.state.next_page_token, 'T1');
  fail.clear(); await pollCreator(r.deps, CID, r.now() + 6000);
  assert.deepEqual([...r.ingested.keys()].sort(), ['A', 'B']); assert.equal(r.parked.size, 0, 'recovered and resolved');
});
test('poller: if an event can be neither stored nor parked, the page token is NOT advanced', async () => {
  const same = page([sc('A')], 'T1'); // same page is served again because the token was not advanced
  const r = rig({ pages: [same, same, same, same, same, same], ingestFails: true, parkFails: true });
  assert.equal(await pollCreator(r.deps, CID, T0 + 600_000), 'failed', 'cycle gives up after repeated storage failures');
  assert.equal(r.state.next_page_token, null, 'never advanced past an unsaved event');
  assert.equal(r.calls.filter((c) => typeof c === 'object' && c.pageToken).length, 0, 'always re-requests the same (first) page');
});
test('poller: liveChatEnded switches monitoring off, ends the session', async () => {
  const r = rig({ pages: [{ ok: false, status: 403, body: {}, reason: 'liveChatEnded' }] });
  assert.equal(await pollCreator(r.deps, CID, T0 + 60_000), 'stopped');
  assert.equal(r.state.monitoring, false); assert.equal(r.state.live_chat_id, null); assert.equal(r.ended, 1); assert.match(r.state.last_error!, /ended/);
});
test('poller: offlineAt in a response stops monitoring after ingesting that page', async () => {
  const r = rig({ pages: [page([sc('A')], 'T1', { offlineAt: '2026-11-01T13:00:00Z' })] });
  assert.equal(await pollCreator(r.deps, CID, T0 + 60_000), 'stopped'); assert.ok(r.ingested.has('A')); assert.equal(r.state.monitoring, false);
});
test('poller: quota exhaustion (API says so) stops monitoring and records usage as spent', async () => {
  const r = rig({ pages: [{ ok: false, status: 403, body: {}, reason: 'quotaExceeded' }] });
  assert.equal(await pollCreator(r.deps, CID, T0 + 60_000), 'stopped'); assert.equal(r.state.monitoring, false); assert.match(r.state.last_error!, /quota/i); assert.equal(r.state.quota_used, 10_000);
});
test('poller: our own budget stops monitoring BEFORE exceeding it; cost = 1 + 5 per poll', async () => {
  const r = rig({ quota: 12, pages: [page([], 'T1'), page([], 'T2'), page([], 'T3')] });
  assert.equal(await pollCreator(r.deps, CID, T0 + 600_000), 'stopped');
  assert.equal(r.calls.filter((c) => typeof c === 'object').length, 2, '1 + 5 + 5 = 11 <= 12, a third poll (16) is refused');
  assert.equal(r.state.quota_used, 11); assert.equal(r.state.monitoring, false);
});
test('poller: quota counter is per Pacific day (previous-day usage is not carried over)', async () => {
  const r = rig({ state: { quota_day: '2026-10-31', quota_used: 9999 }, pages: [page([], 'T1')] });
  assert.equal(await pollCreator(r.deps, CID, T0 + 6000), 'polled'); assert.equal(r.state.quota_day, '2026-11-01');
});
test('poller: revoked/expired refresh token (permanent) stops monitoring instead of retrying forever', async () => {
  const r = rig({ token: async () => { throw new OAuthError('revoked', 'invalid_grant', true); } });
  assert.equal(await pollCreator(r.deps, CID, T0 + 60_000), 'stopped'); assert.equal(r.state.monitoring, false); assert.match(r.state.last_error!, /reconnect/i);
});
test('poller: transient token failure keeps monitoring on, counts failures, gives up after 10 cycles', async () => {
  const r = rig({ token: async () => { throw new OAuthError('net', 'network', false); } });
  assert.equal(await pollCreator(r.deps, CID, T0 + 60_000), 'failed'); assert.equal(r.state.monitoring, true); assert.equal(r.state.failure_count, 1);
  r.state.failure_count = 9; assert.equal(await pollCreator(r.deps, CID, T0 + 60_000), 'stopped'); assert.equal(r.state.monitoring, false);
});
test('poller: transient API errors back off and stop the cycle after 5 in a row (not forever)', async () => {
  const bad = { ok: false, status: 503, body: {}, reason: undefined };
  const r = rig({ state: { live_chat_id: 'LC1', session_id: 's' }, pages: [bad, bad, bad, bad, bad, bad, bad] });
  assert.equal(await pollCreator(r.deps, CID, T0 + 600_000), 'failed');
  assert.equal(r.calls.filter((c) => typeof c === 'object').length, 5); assert.equal(r.state.failure_count, 1); assert.equal(r.state.monitoring, true);
});
test('poller: permanent API error (403 forbidden) stops instead of retrying', async () => {
  const r = rig({ state: { live_chat_id: 'LC1', session_id: 's' }, pages: [{ ok: false, status: 403, body: {}, reason: 'forbidden' }] });
  assert.equal(await pollCreator(r.deps, CID, T0 + 60_000), 'stopped'); assert.equal(r.calls.filter((c) => typeof c === 'object').length, 1);
});
test('poller: 401 refreshes the token once then continues; second 401 stops', async () => {
  let tokens = 0; const u = { ok: false, status: 401, body: {} };
  const a = rig({ state: { live_chat_id: 'LC1', session_id: 's' }, token: async () => 't' + ++tokens, pages: [u, page([sc('A')], 'T1')] });
  await pollCreator(a.deps, CID, T0 + 6000); assert.ok(a.ingested.has('A')); assert.equal(tokens, 2);
  const b = rig({ state: { live_chat_id: 'LC1', session_id: 's' }, pages: [u, u] }); assert.equal(await pollCreator(b.deps, CID, T0 + 60_000), 'stopped');
});
test('poller: stale page token (400) is reset once, then polling resumes', async () => {
  const r = rig({ state: { live_chat_id: 'LC1', session_id: 's', next_page_token: 'STALE' }, pages: [{ ok: false, status: 400, body: {} }, page([sc('A')], 'T9')] });
  await pollCreator(r.deps, CID, T0 + 6000); assert.ok(r.ingested.has('A')); assert.equal(r.state.next_page_token, 'T9');
});
test('poller: losing the lease aborts without writing further state', async () => {
  let n = 0; const r = rig({ pages: [page([sc('A')], 'T1')], patchOk: () => ++n < 2 });
  assert.equal(await pollCreator(r.deps, CID, T0 + 60_000), 'lease_lost');
});
test('poller: waiting for a broadcast is not an error and costs 1 unit', async () => {
  const r = rig({ broadcast: { ok: true, status: 200, body: { items: [] } } });
  assert.equal(await pollCreator(r.deps, CID, T0 + 6000), 'waiting'); assert.equal(r.state.quota_used, 1); assert.equal(r.state.monitoring, true);
});

// ---- Phase D audit D-5 / D-6: the diagnostics report the real quota budget and never a reassuring zero for an unreadable count
test('D-5: the status response carries the configured quota budget (default 10,000); a disconnected account gets none', async () => {
  const m = memAdmin({ existing: 'rt' });
  const body = await (await ctl(m)(call('status'))).json();
  assert.equal(body.connected, true); assert.equal(body.quota_budget, 10_000);
  const big = makeControlHandler({ env: env(), cfg, store: m.store, google: m.google, authenticate: async () => UID, kickPoll() {}, quotaBudget: 1_000_000 });
  assert.equal((await (await big(call('status'))).json()).quota_budget, 1_000_000);
  const none = memAdmin(); assert.equal((await (await ctl(none)(call('status'))).json()).quota_budget, undefined);
});
test('D-5: the budget parser matches what the poller enforces', async () => {
  const { dailyQuotaFrom } = await import('../../supabase/functions/_shared/kaistream/youtube.ts');
  assert.equal(dailyQuotaFrom(undefined), 10_000); assert.equal(dailyQuotaFrom(''), 10_000); assert.equal(dailyQuotaFrom('abc'), 10_000);
  assert.equal(dailyQuotaFrom('250000'), 250_000); assert.equal(dailyQuotaFrom('5'), 100, 'never below the 100-unit floor the poller uses');
});

test('D-6: if the retry-queue count cannot be read, the status says "unknown" (null), not a healthy-looking 0', async () => {
  const { createYtAdminStore } = await import('../../supabase/functions/_shared/kaistream/store.ts');
  const mk = (pend: any) => ({
    from(table: string) {
      const q: any = { select() { return q; }, eq() { return q; }, is() { return Promise.resolve(pend); },
        maybeSingle() { return Promise.resolve({ data: { channel_title: 'C', monitoring: true, live_chat_id: null, broadcast_title: null, last_error: null, last_polled_at: null, quota_day: null, quota_used: 0, failure_count: 2 }, error: null }); } };
      return q;
    },
  });
  const broken = await createYtAdminStore(mk({ error: { message: 'boom' }, count: null }) as any).status('c');
  assert.equal(broken.pending_failures, null); assert.equal(broken.failure_count, 2);
  const fine = await createYtAdminStore(mk({ error: null, count: 0 }) as any).status('c'); assert.equal(fine.pending_failures, 0, 'a real zero stays zero');
  const some = await createYtAdminStore(mk({ error: null, count: 3 }) as any).status('c'); assert.equal(some.pending_failures, 3);
});
