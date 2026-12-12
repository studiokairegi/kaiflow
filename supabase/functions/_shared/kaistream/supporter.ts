// Public Edge Function logic for supporters (people without accounts). Their only credential is a random session secret
// chosen by the browser (or made by the server for older pages) at `claim`; only its SHA-256 is stored. The conversation is always resolved from that secret server-side.
// Nothing here ever returns an email address, another conversation, or any id the caller could use to reach other data.
import type { Env } from './cors.ts';
import { randomHex, sha256Hex } from './crypto.ts';
import { clientIp, overLimit, readBody, responder } from './http.ts';
import type { SupporterStore } from './types.ts';
import { cleanMultiline } from './validate.ts';

const REF_RE = /^kd_[0-9a-f]{32}$/;
const TOKEN_RE = /^[0-9a-f]{64}$/;
const KEY_RE = /^[A-Za-z0-9_-]{8,64}$/;
export const MAX_MESSAGE_CHARS = 2000;

export function makeSupporterChatHandler(d: { env: Env; store: SupporterStore; onNewMessage?: () => void }) {
  return async (req: Request): Promise<Response> => {
    const r = responder(req, d.env);
    if (req.method === 'OPTIONS') return r.preflight();
    const blocked = r.blockedOrigin(); if (blocked) return blocked;
    if (req.method !== 'POST') return r.json({ error: 'Method not allowed' }, 405);
    try {
      const ip = clientIp(req.headers);
      if (await overLimit(d.store, [['supporter-ip', ip, 60, 240]])) return r.json({ error: 'Too many requests' }, 429);
      const raw = await readBody(req, 8192);
      if (raw === null) return r.json({ error: 'Request too large' }, 413);
      let b: any;
      try { b = JSON.parse(raw); } catch { return r.json({ error: 'Invalid request' }, 400); }
      if (!b || typeof b !== 'object' || Array.isArray(b)) return r.json({ error: 'Invalid request' }, 400);

      // ---- claim: exchange a VERIFIED donation reference for a session (one device per claim; repeating the SAME claim is safe) ----
      if (b.action === 'claim') {
        if (typeof b.reference !== 'string' || !REF_RE.test(b.reference)) return r.json({ error: 'Bad reference' }, 400);
        if (await overLimit(d.store, [['claim-ip', ip, 600, 8], ['claim-ref', b.reference, 600, 10]])) return r.json({ error: 'Too many attempts. Please wait a few minutes.' }, 429);
        // The browser chooses the session secret (256 random bits, sent in the body over TLS) so that it can safely REPEAT a claim whose answer it
        // never received: the database recognises "this exact secret is already a live session of whoever claimed this donation". Pages that send
        // none (opened before this change) still get a server-made secret, exactly as before. A secret that is present but malformed is refused.
        let token: string;
        if (b.token === undefined) token = randomHex(32);
        else if (typeof b.token === 'string' && TOKEN_RE.test(b.token)) token = b.token;
        else return r.json({ error: 'Bad request' }, 400);
        const res = await d.store.claim(b.reference, await sha256Hex(token));
        switch (res.status) {
          case 'ok': return r.json({ token });   // the server keeps only its hash
          case 'not_found': return r.json({ error: 'We could not find that donation.' }, 404);
          case 'not_eligible': return r.json({ error: 'Messaging opens once your payment is confirmed.', status: 'not_eligible' }, 403);
          case 'already_claimed': return r.json({ error: 'Messaging for this donation was already opened on a device. Open it there, or use a newer donation.', status: 'already_claimed' }, 409);
          default: return r.json({ error: 'Messaging is not available for this donation.' }, 403);
        }
      }

      // ---- everything else needs a valid session secret ----
      if (typeof b.token !== 'string' || !TOKEN_RE.test(b.token)) return unauthorized();
      const hash = await sha256Hex(b.token);
      if (await overLimit(d.store, [['supporter-token', hash, 60, 120]])) return r.json({ error: 'Too many requests' }, 429);

      async function unauthorized() {
        // Failed credentials are counted per IP so guessing is throttled; valid sessions never reach this.
        if (await overLimit(d.store, [['supporter-bad', ip, 300, 20]])) return r.json({ error: 'Too many requests' }, 429);
        return r.json({ error: 'Your messaging session is not valid. Open messaging again from your donation confirmation.' }, 401);
      }

      switch (b.action) {
        case 'messages': {
          const after = Number.isSafeInteger(b.after) && b.after > 0 ? b.after : null;
          const before = Number.isSafeInteger(b.before) && b.before > 0 ? b.before : null;
          const res = await d.store.messages(hash, after, before, after ? 100 : 50);
          if (res.status !== 'ok') return unauthorized();
          return r.json({ conversation_status: res.conversation_status, blocked: res.blocked, creator_name: res.creator_name, messages: res.messages });
        }
        case 'send': {
          if (typeof b.body !== 'string') return r.json({ error: 'Write a message first.' }, 400);
          if (typeof b.client_key !== 'string' || !KEY_RE.test(b.client_key)) return r.json({ error: 'Bad request' }, 400);
          const body = cleanMultiline(b.body, MAX_MESSAGE_CHARS);
          if (!body) return r.json({ error: 'Write a message first.' }, 400);
          if (await overLimit(d.store, [['supporter-send', hash, 600, 20], ['supporter-send-ip', ip, 600, 60]])) return r.json({ error: 'You are sending messages too quickly. Please wait a moment.' }, 429);
          const res = await d.store.postMessage(hash, body, b.client_key);
          switch (res.status) {
            case 'ok':
              // Nudge the push dispatcher for a genuinely NEW message only; a retry (duplicate) must never alert twice, and a failure here must never affect the reply.
              if (!res.duplicate) { try { d.onNewMessage?.(); } catch (e) { console.error('onNewMessage failed:', (e as Error).message); } }
              return r.json({ id: res.id, created_at: res.created_at, duplicate: res.duplicate });
            case 'unauthorized': return unauthorized();
            case 'closed': return r.json({ error: 'This conversation is closed.', status: 'closed' }, 409);
            case 'blocked': return r.json({ error: 'Messaging is not available.', status: 'blocked' }, 403);
            default: return r.json({ error: 'Your message could not be sent.' }, 400);
          }
        }
        case 'logout': await d.store.logout(hash); return r.json({ ok: true });
        default: return r.json({ error: 'Unknown action' }, 400);
      }
    } catch (e) {
      console.error('kaistream-supporter-chat error:', (e as Error).message);
      return r.json({ error: 'Something went wrong. Please try again.' }, 500);
    }
  };
}
