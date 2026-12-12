// extension-api: the ONLY door the Chrome extension uses. Authenticated by a revocable device token (SHA-256 stored), never by the
// creator's Supabase session. Everything returned is an explicit allow-list: display names only, never email addresses or internal ids
// beyond the conversation id needed to open a thread. Scope: read inbox/status/links, reply, mark read. Nothing else exists here.
import { allowedOrigins, corsHeaders, type Env } from './cors.ts';
import { randomHex, sha256Hex } from './crypto.ts';
import { clientIp, overLimit, readBody } from './http.ts';
import type { ExtensionStore } from './types.ts';
import { cleanMultiline, cleanText } from './validate.ts';

const TOKEN_RE = /^[0-9a-f]{64}$/;
const KEY_RE = /^[A-Za-z0-9_-]{8,64}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CODE_RE = /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{10}$/;
const EXT_ORIGIN_RE = /^chrome-extension:\/\/[a-p]{32}$/;

// Pairing codes are typed by hand: accept lower case, spaces and hyphens, then validate the 10-character alphabet.
export const normaliseCode = (s: unknown) => String(s ?? '').toUpperCase().replace(/[\s-]/g, '');

// Allowed browser origins = the app origin(s) + the listed extension origin(s). With EXTENSION_ORIGINS unset the extension is refused (fail closed).
export function extensionOrigins(env: Env): string[] {
  const ext = (env.get('EXTENSION_ORIGINS') ?? '').split(',').map((x) => x.trim()).filter((x) => EXT_ORIGIN_RE.test(x));
  return [...allowedOrigins(env), ...ext];
}

const num = (v: unknown) => (Number.isSafeInteger(v) && (v as number) > 0 ? (v as number) : null);
const isoOrNull = (v: unknown) => (typeof v === 'string' && v.length < 40 && !Number.isNaN(Date.parse(v)) ? new Date(v).toISOString() : null);

// ---- allow-list mappers: the response shapes are defined HERE, not by whatever the database returns ----
export const mapConversations = (items: any[]) => (Array.isArray(items) ? items : []).map((c) => ({
  id: c.id, name: cleanText(String(c.name ?? ''), 60) || 'Supporter', status: c.status === 'closed' ? 'closed' : 'open', blocked: c.blocked === true,
  last_message_at: c.last_message_at ?? null, last_preview: cleanText(String(c.last_preview ?? ''), 120), unread: Number(c.unread) || 0,
}));
export const mapConversation = (d: any) => ({
  conversation: { id: d?.conversation?.id, status: d?.conversation?.status === 'closed' ? 'closed' : 'open', unread: Number(d?.conversation?.unread) || 0 },
  supporter: { name: cleanText(String(d?.supporter?.name ?? ''), 60) || 'Supporter', blocked: d?.supporter?.blocked === true },
  summary: { count: Number(d?.donations?.summary?.count) || 0, gross_minor: Number(d?.donations?.summary?.gross_minor) || 0, currency: /^[A-Z]{3}$/.test(d?.donations?.summary?.currency) ? d.donations.summary.currency : null },
  messages: (Array.isArray(d?.messages) ? d.messages : []).map((m: any) => ({ id: m.id, sender: m.sender === 'creator' ? 'creator' : 'supporter', body: String(m.body ?? ''), created_at: m.created_at })),
});
const mapDonation = (d: any) => ({ id: d.id, amount_minor: Number(d.amount_minor) || 0, currency: /^[A-Z]{3}$/.test(d.currency) ? d.currency : 'KES', name: cleanText(String(d.name ?? ''), 60) || 'Someone', paid_at: d.paid_at });
export const mapPoll = (r: any) => ({
  events: (Array.isArray(r.events) ? r.events : []).map((e: any) => ({ id: e.id, name: cleanText(String(e.name ?? ''), 40) || 'A supporter', preview: r.preview === false ? '' : cleanText(String(e.preview ?? ''), 90),
    conversation_id: UUID_RE.test(String(e.conversation_id)) ? e.conversation_id : null, created_at: e.created_at })),
  cursor: Number(r.cursor) || 0, donations: (Array.isArray(r.donations) ? r.donations : []).map(mapDonation), latest_paid_at: r.latest_paid_at ?? null, unread: Number(r.unread) || 0, preview: r.preview !== false,
});
const mapStatus = (r: any) => ({
  creator_name: cleanText(String(r.creator_name ?? ''), 60), currency: /^[A-Z]{3}$/.test(r.currency) ? r.currency : 'KES',
  today: r.today, week: r.week, recent: (Array.isArray(r.recent) ? r.recent : []).map(mapDonation), unread: Number(r.unread) || 0, overlay_last_seen: r.overlay_last_seen ?? null,
  youtube: { connected: r.youtube?.connected === true, monitoring: r.youtube?.monitoring === true, live: r.youtube?.live === true, channel: r.youtube?.channel ? cleanText(String(r.youtube.channel), 60) : null, error: r.youtube?.error ? cleanText(String(r.youtube.error), 200) : null },
});
const mapLinks = (d: any) => ({
  default: { count: Number(d?.default?.count) || 0, gross_minor: Number(d?.default?.gross_minor) || 0 },
  links: (Array.isArray(d?.links) ? d.links : []).map((l: any) => ({ name: cleanText(String(l.name ?? ''), 60), slug: /^[a-z0-9-]{3,40}$/.test(l.slug) ? l.slug : '', is_active: l.is_active === true, count: Number(l.count) || 0, gross_minor: Number(l.gross_minor) || 0 })).filter((l: any) => l.slug),
});

export function makeExtensionApiHandler(d: { env: Env; store: ExtensionStore }) {
  return async (req: Request): Promise<Response> => {
    const allowed = extensionOrigins(d.env);
    const origin = req.headers.get('origin');
    const base = corsHeaders(origin, allowed);
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...base, 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } });
    // A browser-originated request from any other origin is refused. A request with NO Origin header is not a browser page: the device token is the credential.
    if (origin && !allowed.includes(origin)) return json({ error: 'Origin not allowed' }, 403);
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: base });
    if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405);
    try {
      const ip = clientIp(req.headers);
      if (await overLimit(d.store, [['ext-ip', ip, 60, 240]])) return json({ error: 'Too many requests' }, 429);
      const raw = await readBody(req, 8192);
      if (raw === null) return json({ error: 'Request too large' }, 413);
      let b: any; try { b = JSON.parse(raw); } catch { return json({ error: 'Invalid request' }, 400); }
      if (!b || typeof b !== 'object' || Array.isArray(b)) return json({ error: 'Invalid request' }, 400);

      // ---- pair: swap a one-time pairing code for a device token ----
      if (b.action === 'pair') {
        const code = normaliseCode(b.code);
        if (!CODE_RE.test(code)) return json({ error: 'That code is not valid. It has 10 letters and numbers.' }, 400);
        if (await overLimit(d.store, [['ext-pair-ip', ip, 600, 8]])) return json({ error: 'Too many attempts. Please wait a few minutes.' }, 429);
        const token = randomHex(32);
        const res = await d.store.pair(await sha256Hex(code), await sha256Hex(token), cleanText(String(b.name ?? ''), 60) || 'Chrome');
        if (res.status !== 'ok') {
          if (await overLimit(d.store, [['ext-pair-bad', ip, 600, 5]])) return json({ error: 'Too many attempts. Please wait a few minutes.' }, 429);
          return json({ error: 'That code is invalid or has expired. Generate a new one in the dashboard.' }, 401);
        }
        return json({ token, creator_name: res.creator_name }); // shown once; the server keeps only the hash
      }

      // ---- everything else needs a valid device token ----
      const unauthorized = async () => {
        if (await overLimit(d.store, [['ext-bad', ip, 300, 20]])) return json({ error: 'Too many requests' }, 429);
        return json({ error: 'This extension is no longer paired. Pair it again from the dashboard.' }, 401);
      };
      if (typeof b.token !== 'string' || !TOKEN_RE.test(b.token)) return unauthorized();
      const hash = await sha256Hex(b.token);
      if (await overLimit(d.store, [['ext-token', hash, 60, 120]])) return json({ error: 'Too many requests' }, 429);

      switch (b.action) {
        case 'status': { const r = await d.store.status(hash); return r.status === 'ok' ? json(mapStatus(r)) : unauthorized(); }
        case 'poll': {
          const r = await d.store.poll(hash, Number.isSafeInteger(b.after) && b.after >= 0 ? b.after : null, isoOrNull(b.since));
          return r.status === 'ok' ? json(mapPoll(r)) : unauthorized();
        }
        case 'ack': {
          if (!num(b.event_id)) return json({ error: 'Bad request' }, 400);
          await d.store.ack(hash, b.event_id); return json({ ok: true });
        }
        case 'conversations': {
          const search = typeof b.search === 'string' ? cleanText(b.search, 60) || null : null;
          const r = await d.store.conversations(hash, search); return r.status === 'ok' ? json({ items: mapConversations(r.items) }) : unauthorized();
        }
        case 'conversation': {
          if (typeof b.id !== 'string' || !UUID_RE.test(b.id)) return json({ error: 'Bad request' }, 400);
          const r: any = await d.store.conversation(hash, b.id, num(b.before));
          if (r.status === 'unauthorized') return unauthorized();
          if (r.status === 'not_found') return json({ error: 'Conversation not found' }, 404);
          return json(mapConversation(r.data));
        }
        case 'reply': {
          if (typeof b.id !== 'string' || !UUID_RE.test(b.id) || typeof b.body !== 'string' || typeof b.client_key !== 'string' || !KEY_RE.test(b.client_key)) return json({ error: 'Bad request' }, 400);
          const body = cleanMultiline(b.body, 2000); if (!body) return json({ error: 'Write a reply first.' }, 400);
          if (await overLimit(d.store, [['ext-reply', hash, 600, 30]])) return json({ error: 'You are replying too quickly. Please wait a moment.' }, 429);
          const r = await d.store.reply(hash, b.id, body, b.client_key);
          switch (r.status) {
            case 'ok': return json({ id: r.id, created_at: r.created_at, duplicate: r.duplicate });
            case 'unauthorized': return unauthorized();
            case 'blocked': return json({ error: 'Unblock this supporter in the dashboard to reply.', status: 'blocked' }, 403);
            case 'not_found': return json({ error: 'Conversation not found' }, 404);
            default: return json({ error: 'Your reply could not be sent.' }, 400);
          }
        }
        case 'mark_read': {
          if (typeof b.id !== 'string' || !UUID_RE.test(b.id)) return json({ error: 'Bad request' }, 400);
          const r = await d.store.markRead(hash, b.id, b.unread === true);
          return r.status === 'ok' ? json({ ok: true }) : r.status === 'not_found' ? json({ error: 'Conversation not found' }, 404) : unauthorized();
        }
        case 'links': { const r = await d.store.links(hash); return r.status === 'ok' ? json(mapLinks(r.data)) : unauthorized(); }
        case 'logout': await d.store.logout(hash); return json({ ok: true });
        default: return json({ error: 'Unknown action' }, 400);
      }
    } catch (e) {
      console.error('kaistream-extension-api error:', (e as Error).message);
      return json({ error: 'Something went wrong. Please try again.' }, 500);
    }
  };
}
