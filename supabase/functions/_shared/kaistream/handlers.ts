// Request handlers for the public payment + overlay endpoints, built from injected dependencies.
// index.ts files only wire real dependencies into these; tests wire fakes.
import { appUrl, type Env } from './cors.ts';
import { sha256Hex, verifyPaystackSignature } from './crypto.ts';
import { clientIp, overLimit, readBody, responder } from './http.ts';
import { OVERLAY_EVENT_TYPES, OVERLAY_TOKEN_RE, publicEvent, publicGoal, publicSettings, publicSupporter, publicTop } from './overlay.ts';
import { settleByReference } from './settle.ts';
import { QuoteError, type PaystackApi, type Store } from './types.ts';
import { USD_CUSTOM_MIN_MINOR, USD_PRESETS_MINOR, type FxProvider } from './fx.ts';
import { assertAmountInRange, configProblems, effectiveConfig, gateEffect, parseUsdAmount, publicSuggestedAmounts, validateDonation, ValidationError } from './validate.ts';

const REF_RE = /^kd_[0-9a-f]{32}$/;
const YT_ID_RE = /^[\w-]{11}$/;
const LINK_RE = /^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$/;
const text = (body: string, status: number) => new Response(body, { status, headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } });

interface Deps { env: Env; store: Store; slug: string }

// ---------------------------------------------------------------------------------------------------- donate
export function makeDonateHandler(d: Deps & { paystack: PaystackApi; fx?: FxProvider }) {
  // Best effort, never throws: a provider outage must not stop a donation that a still-fresh snapshot can price.
  // (How often the provider is really called is bounded by the provider object itself, see throttledFx.)
  const refreshFx = async () => {
    if (!d.fx) return;
    try { const r = await d.fx.latest(); if (r) await d.store.saveFxSnapshot(r); } catch (e) { console.error('fx snapshot not refreshed:', (e as Error).message); }
  };
  return async (req: Request): Promise<Response> => {
    const r = responder(req, d.env);
    if (req.method === 'OPTIONS') return r.preflight();
    const blocked = r.blockedOrigin(); if (blocked) return blocked;
    try {
      // The creator is ALWAYS the configured Studio Kairegi row. Any slug in the query/body is ignored.
      const c = await d.store.getCreator(d.slug);
      if (!c || !c.is_active) return r.json({ error: 'Not found' }, 404);

      // Optional donation link. It only changes what the page offers inside the creator's limits; an unknown or disabled link is a 404.
      const wantLink = req.method === 'GET' ? new URL(req.url).searchParams.get('link') : null;
      let link: Awaited<ReturnType<Store['getLink']>> = null;
      const resolveLink = async (slug: unknown): Promise<boolean> => {
        if (slug === undefined || slug === null || slug === '') return true;
        if (typeof slug !== 'string' || !LINK_RE.test(slug)) return false;
        link = await d.store.getLink(c.id, slug);
        return link !== null;
      };

      if (req.method === 'GET') {
        if (!(await resolveLink(wantLink))) return r.json({ error: 'Not found' }, 404);
        const eff = effectiveConfig(c, link);
        if (configProblems(c).length) return r.json({ error: 'Donations are temporarily unavailable' }, 503);
        const live = await d.store.liveSnapshot(c);
        const fw = Number.isSafeInteger(c.alert_settings?.fireworks_min_minor) ? c.alert_settings.fireworks_min_minor : 100000;
        return r.json({
          display_name: c.display_name, bio: c.bio, currency: c.currency,
          // Presets are priced in USD (cents) and charged in `currency` (KES) at a rate the server quotes; see ?action=quote.
          usd_presets_minor: USD_PRESETS_MINOR, usd_custom_min_minor: USD_CUSTOM_MIN_MINOR,
          suggested_amounts: publicSuggestedAmounts(eff), min_amount_minor: eff.min_amount_minor, max_amount_minor: eff.max_amount_minor,
          allow_message: eff.allow_message, link: link ? { slug: (link as any).slug, name: (link as any).name } : null,
          fireworks_min_minor: fw,
          live: live.live, stream_id: live.live && live.stream_id && YT_ID_RE.test(live.stream_id) ? live.stream_id : null,
          goal: publicGoal(c.goal, c.currency, live.raised_minor),
          recent: live.recent.map(publicSupporter),
        });
      }
      if (req.method !== 'POST') return r.json({ error: 'Method not allowed' }, 405);

      const ip = clientIp(req.headers);
      const action = new URL(req.url).searchParams.get('action');

      // ---- step 1: price a USD amount. Nothing is created; the donor sees the KES they would be charged and confirms it.
      if (action === 'quote') {
        if (await overLimit(d.store, [['quote-ip', ip, 600, 60]])) return r.json({ error: 'Too many attempts. Please wait a few minutes.' }, 429);
        const rawQ = await readBody(req, 2048);
        if (rawQ === null) return r.json({ error: 'Request too large' }, 413);
        let q: any;
        try { q = JSON.parse(rawQ); } catch { return r.json({ error: 'Invalid request' }, 400); }
        if (!q || typeof q !== 'object' || Array.isArray(q)) return r.json({ error: 'Invalid request' }, 400);
        if (!(await resolveLink(q.link))) return r.json({ error: 'Not found' }, 404);
        const usd = parseUsdAmount(q.usd_amount);
        await refreshFx();
        try {
          const quote = await d.store.createQuote(usd);
          assertAmountInRange(quote.kes_minor, effectiveConfig(c, link));   // the creator's KES limits apply to what is actually charged
          return r.json({ quote: { ...quote, currency: c.currency } });
        } catch (e) {
          if (e instanceof QuoteError) return r.json({ error: e.message, code: e.code }, e.code === 'fx_unavailable' ? 503 : 400);
          throw e;
        }
      }

      // ---- step 2: the donor confirmed a quote. The donation is made from the QUOTE's KES amount; nothing the browser sends sets money.
      if (await overLimit(d.store, [['donate-ip', ip, 600, 10]])) return r.json({ error: 'Too many attempts. Please wait a few minutes.' }, 429);

      const raw = await readBody(req, 8192);
      if (raw === null) return r.json({ error: 'Request too large' }, 413);
      let body: unknown;
      try { body = JSON.parse(raw); } catch { return r.json({ error: 'Invalid request' }, 400); }

      if (!(await resolveLink((body as any)?.link))) return r.json({ error: 'Not found' }, 404);
      const eff = effectiveConfig(c, link);
      const v = validateDonation(body, eff);
      // Per (IP, email) rather than email alone: one attacker cannot lock a victim's email address out of donating.
      if (await overLimit(d.store, [['donate-ip-email', `${ip}|${v.email}`, 600, 5]])) return r.json({ error: 'Too many attempts. Please wait a few minutes.' }, 429);

      let quote;
      try { quote = await d.store.claimQuote(v.quote_id); }
      catch (e) { if (e instanceof QuoteError) return r.json({ error: e.message, code: e.code }, 409); throw e; }
      assertAmountInRange(quote.kes_minor, eff);
      const amount_minor = quote.kes_minor;
      const effect = gateEffect(v.effect, amount_minor, c);

      const reference = 'kd_' + crypto.randomUUID().replaceAll('-', '');
      const row = await d.store.insertDonation({
        creator_id: c.id, reference, amount_minor, currency: c.currency, donor_email: v.email,
        donor_name: v.name, message: v.message, is_anonymous: v.anonymous, effect, link_id: link ? (link as any).id : null,
        usd_minor: quote.usd_minor, fx_rate: quote.rate, fx_quote_id: quote.quote_id,
      });
      try {
        const init = await d.paystack.initialize({
          email: v.email, amount: amount_minor, currency: c.currency, reference,
          callback_url: `${appUrl(d.env)}/kaistream/thanks`, metadata: { donation_id: row.id, creator: c.slug, usd_minor: quote.usd_minor, fx_rate: quote.rate },
        });
        return r.json({ url: init.authorization_url, access_code: init.access_code, reference });
      } catch (e) {
        console.error('paystack initialize failed:', (e as Error).message);
        await d.store.recordOutcome(reference, 'failed').catch((e2) => console.error('could not mark donation failed', e2));
        return r.json({ error: 'Could not start payment. Please try again.' }, 502);
      }
    } catch (e) {
      if (e instanceof ValidationError) return r.json(e.code ? { error: e.message, code: e.code } : { error: e.message }, e.status);
      console.error('donate error:', e);
      return r.json({ error: 'Something went wrong' }, 500);
    }
  };
}

// ---------------------------------------------------------------------------------------------- donation-confirm
export function makeConfirmHandler(d: Deps & { paystack: PaystackApi }) {
  return async (req: Request): Promise<Response> => {
    const r = responder(req, d.env);
    if (req.method === 'OPTIONS') return r.preflight();
    const blocked = r.blockedOrigin(); if (blocked) return blocked;
    if (req.method !== 'POST') return r.json({ error: 'Method not allowed' }, 405);
    try {
      const raw = await readBody(req, 2048);
      let reference: unknown;
      try { reference = raw === null ? null : JSON.parse(raw)?.reference; } catch { reference = null; }
      if (typeof reference !== 'string' || !REF_RE.test(reference)) return r.json({ error: 'Bad reference' }, 400);
      // Each call may trigger a Paystack verify, so bound it per IP and per reference.
      if (await overLimit(d.store, [['confirm-ip', clientIp(req.headers), 600, 120], ['confirm-ref', reference, 600, 40]]))
        return r.json({ status: 'pending', retry_after: 30 }, 429);
      return r.json({ status: await settleByReference(reference, d) });
    } catch (e) {
      // Settlement could not be completed (Paystack/DB trouble). Never claim success; tell the client to try again.
      console.error('confirm error:', (e as Error).message);
      return r.json({ status: 'pending', retry: true }, 503);
    }
  };
}

// ------------------------------------------------------------------------------------------------ paystack-webhook
export function makeWebhookHandler(d: { store: Store; paystack: PaystackApi; secret: string }) {
  return async (req: Request): Promise<Response> => {
    if (req.method !== 'POST') return text('method not allowed', 405);
    const raw = await readBody(req, 200_000);
    if (raw === null) return text('too large', 413);
    if (!(await verifyPaystackSignature(d.secret, raw, req.headers.get('x-paystack-signature')))) return text('bad signature', 401);

    let evt: any;
    try { evt = JSON.parse(raw); } catch { return text('bad json', 400); }
    return processKaistreamWebhookEvent(d, evt);
  };
}

// True for a reference minted by kaistream-donate. KairFlow's single paystack-webhook endpoint uses this to hand such events over
// (same pattern as Finance V3's KRL3-* references): Paystack allows ONE webhook URL per account.
export const isKaistreamReference = (ref: unknown): boolean => typeof ref === 'string' && REF_RE.test(ref);

// Everything after the signature has been proven. The caller (this module's own webhook, or KairFlow's shared endpoint) MUST have
// verified x-paystack-signature over the raw body with the account key; this function trusts nothing in the event for money anyway
// (settleByReference re-verifies with Paystack and checks amount, currency and reference against our stored row).
export async function processKaistreamWebhookEvent(d: { store: Store; paystack: PaystackApi }, evt: any): Promise<Response> {
  const event = String(evt?.event ?? '');
  const data = evt?.data ?? {};
  if (event !== 'charge.success' && event !== 'refund.processed') return text('ignored', 200);

  const ref = event === 'refund.processed' ? (data.transaction_reference ?? data.transaction?.reference ?? data.reference) : data.reference;
  if (typeof ref !== 'string' || !REF_RE.test(ref)) return text('ignored', 200); // not one of ours

  const unique = event === 'refund.processed' ? (data.refund_reference ?? data.id ?? `${ref}:${data.amount}`) : (data.id ?? ref);
  const key = `${event}:${String(unique)}`.slice(0, 300);

  let claim;
  try { claim = await d.store.claimWebhook(key); }
  catch (e) { console.error('webhook claim failed:', (e as Error).message); return text('retry', 500); } // a DB error is NOT a duplicate
  if (claim === 'duplicate') return text('duplicate', 200);
  if (claim === 'in_progress') return text('in progress', 503);

  try {
    if (event === 'charge.success') {
      const s = await settleByReference(ref, d);
      // pending/failed/abandoned after a success event is contradictory or not yet visible: let Paystack retry.
      if (s === 'pending' || s === 'failed' || s === 'abandoned') throw new Error(`charge.success but settlement is ${s}`);
    } else {
      // If the success webhook hasn't been processed yet, settle first so the refund has something to apply to.
      await settleByReference(ref, d);
      const amount = Number(data.amount);
      const res = await d.store.settleRefund(ref, Number.isSafeInteger(amount) ? amount : 0, typeof data.currency === 'string' ? data.currency : null);
      if (['invalid_amount', 'currency_mismatch', 'not_succeeded', 'not_found'].includes(res)) console.error('refund not applied:', ref, res);
    }
    await d.store.completeWebhook(key);
  } catch (e) {
    console.error('webhook processing failed:', (e as Error).message);
    await d.store.failWebhook(key, (e as Error).message).catch((e2) => console.error('could not release webhook claim', e2));
    return text('retry', 500); // claim released (or goes stale): Paystack's retry will process it again
  }
  return text('ok', 200);
}

// --------------------------------------------------------------------------------------------------- overlay-feed
export function makeOverlayFeedHandler(d: { env: Env; store: Store; now?: () => number }) {
  const now = d.now ?? Date.now;
  return async (req: Request): Promise<Response> => {
    const r = responder(req, d.env);
    if (req.method === 'OPTIONS') return r.preflight();
    const blocked = r.blockedOrigin(); if (blocked) return blocked;
    if (req.method !== 'GET') return r.json({ error: 'Method not allowed' }, 405);
    try {
      const ip = clientIp(req.headers);
      if (await overLimit(d.store, [['overlay-ip', ip, 60, 240]])) return r.json({ error: 'Too many requests' }, 429);

      const u = new URL(req.url);
      const token = u.searchParams.get('token') ?? '';
      const c = OVERLAY_TOKEN_RE.test(token) ? await d.store.creatorByOverlayHash(await sha256Hex(token)) : null;
      if (!c || !c.is_active) {
        // Failed guesses are counted per IP; legitimate overlays never hit this branch.
        if (await overLimit(d.store, [['overlay-bad', ip, 300, 20]])) return r.json({ error: 'Too many requests' }, 429);
        return r.json({ error: 'Invalid token' }, 401);
      }
      if (await overLimit(d.store, [['overlay-token', token, 60, 180]])) return r.json({ error: 'Too many requests' }, 429);

      if (u.searchParams.get('view') === 'panel') {
        const p = await d.store.panelData(c);
        return r.json({
          settings: publicSettings(c.alert_settings), currency: c.currency,
          goal: publicGoal(c.goal, c.currency, p.raised_minor),
          top: p.top.map(publicTop), recent: p.recent.map(publicSupporter),
        });
      }

      // Heartbeat so the dashboard can show "OBS connected" (at most every 20s). A failure must not break alerts.
      if (!c.overlay_last_seen || now() - Date.parse(c.overlay_last_seen) > 20_000)
        await d.store.touchOverlay(c.id).catch((e) => console.error('heartbeat failed', e));

      const sinceRaw = Number(u.searchParams.get('since') ?? 0);
      const since = Number.isSafeInteger(sinceRaw) && sinceRaw > 0 ? sinceRaw : 0;
      const settings = publicSettings(c.alert_settings);
      const types = OVERLAY_EVENT_TYPES.filter((t) => settings.show_youtube || !t.startsWith('youtube.'));
      const rows = await d.store.listOverlayEvents(c.id, types, since, new Date(now() - 60_000).toISOString());
      const events = rows.map(publicEvent).filter((e): e is NonNullable<typeof e> => e !== null);
      // Paid-message threshold, enforced server-side: a donor message below the minimum amount is withheld (the alert itself still shows).
      // Test/replay alerts and YouTube messages are not affected.
      if (settings.message_min_minor > 0) {
        for (const e of events) { const p: any = e.payload; if (p.source === 'paystack' && !p.test && !p.replay && p.amount_minor < settings.message_min_minor) p.message = null; }
      }
      // Remember that events actually reached a browser source ("receiving events" is a different state from "browser source connected").
      if (events.length > 0) await d.store.markOverlayEvent(c.id).catch((e) => console.error('mark overlay event failed', e));
      // cursor advances past every row we saw, including ones filtered out as malformed.
      const cursor = rows.reduce((m, x) => Math.max(m, Number(x.id) || 0), since);
      return r.json({ settings, events, cursor });
    } catch (e) {
      console.error('kaistream-overlay-feed error:', e);
      return r.json({ error: 'Something went wrong' }, 500);
    }
  };
}
