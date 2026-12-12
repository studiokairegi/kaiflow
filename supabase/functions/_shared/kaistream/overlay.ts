// The ONLY place that decides what leaves the server for the OBS overlay / panel / public page.
// Everything is an explicit allow-list with clamped values. Anything not listed here is never returned.
import { cleanText } from './validate.ts';

export const POSITIONS = ['top-left', 'top-center', 'top-right', 'bottom-left', 'bottom-center', 'bottom-right'];
export const OVERLAY_TOKEN_RE = /^[0-9a-f]{48}$/; // rotate_overlay_token() = 24 random bytes as hex
const CUR_RE = /^[A-Z]{3}$/;
const EFFECTS = ['none', 'confetti', 'hearts', 'fireworks'];
export const OVERLAY_EVENT_TYPES = ['donation.succeeded', 'alert.test', 'youtube.superchat', 'youtube.supersticker'];

const num = (v: unknown, lo: number, hi: number, d: number) => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN;
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d;
};
const bool = (v: unknown, d: boolean) => (typeof v === 'boolean' ? v : d);

export function publicSettings(raw: any) {
  const s = raw && typeof raw === 'object' ? raw : {};
  const words: string[] = Array.isArray(s.blocked_words)
    ? s.blocked_words.filter((w: unknown) => typeof w === 'string').map((w: string) => cleanText(w, 40)).filter((w: string) => w.length >= 2).slice(0, 100)
    : [];
  return {
    duration_ms: Math.round(num(s.duration_ms, 3000, 30000, 7000)),
    accent: typeof s.accent === 'string' && /^#[0-9a-fA-F]{6}$/.test(s.accent) ? s.accent : '#ff5a8a',
    show_message: bool(s.show_message, true),
    position: POSITIONS.includes(s.position) ? s.position : 'top-center',
    show_youtube: bool(s.show_youtube, true),
    min_amount_minor: Math.round(num(s.min_amount_minor, 0, 1e9, 0)),
    message_min_minor: Math.round(num(s.message_min_minor, 0, 1e9, 0)),
    sound: bool(s.sound, true),
    volume: num(s.volume, 0, 1, 0.7),
    tts: bool(s.tts, false),
    tts_min_minor: Math.round(num(s.tts_min_minor, 0, 1e9, 50000)),
    blocked_words: words,
    tier2_min_minor: Math.round(num(s.tier2_min_minor, 0, 1e9, 100000)),
    tier3_min_minor: Math.round(num(s.tier3_min_minor, 0, 1e9, 500000)),
    fireworks_min_minor: Math.round(num(s.fireworks_min_minor, 0, 1e9, 100000)),
    paused: bool(s.paused, false),
    skip_nonce: Math.round(num(s.skip_nonce, 0, 1e12, 0)),
  };
}

// Returns null for anything malformed so the overlay never receives a half-valid event.
export function publicEvent(row: { id: unknown; type: unknown; payload: unknown; hidden_at?: unknown }) {
  const id = Number(row?.id);
  const type = String(row?.type);
  if (!Number.isSafeInteger(id) || id <= 0 || !OVERLAY_EVENT_TYPES.includes(type)) return null;
  const p: any = row.payload && typeof row.payload === 'object' ? row.payload : {};
  const yt = type.startsWith('youtube.') || (type === 'alert.test' && p.source === 'youtube');
  const out: Record<string, unknown> = {
    source: yt ? 'youtube' : 'paystack',
    name: cleanText(typeof p.name === 'string' ? p.name : '', 60) || (yt ? 'Someone' : 'Anonymous'),
    // A message the creator hid is NEVER returned (the alert and the amount still are): enforced here, not in the browser.
    message: row.hidden_at ? null : typeof p.message === 'string' ? cleanText(p.message, 250) || null : null,
  };
  if (p.test === true) out.test = true;
  if (p.replay === true) out.replay = true;
  if (yt) {
    out.kind = type === 'youtube.supersticker' || p.kind === 'super_sticker' ? 'super_sticker' : 'super_chat';
    out.display = cleanText(typeof p.display === 'string' ? p.display : '', 40) || null;
    out.currency = typeof p.currency === 'string' && CUR_RE.test(p.currency) ? p.currency : null;
    if (typeof p.sticker === 'string') out.sticker = cleanText(p.sticker, 100) || null;
    if (!out.display) return null;
  } else {
    const amount = Number(p.amount_minor);
    if (!Number.isSafeInteger(amount) || amount < 0 || amount > 1e12) return null;
    out.amount_minor = amount;
    out.currency = typeof p.currency === 'string' && CUR_RE.test(p.currency) ? p.currency : null;
    if (!out.currency) return null;
    out.effect = EFFECTS.includes(p.effect) ? p.effect : 'none';
  }
  return { id, type, payload: out };
}

export function publicSupporter(r: { donor_name?: unknown; is_anonymous?: unknown; amount_minor?: unknown; currency?: unknown }) {
  const name = r.is_anonymous === true ? '' : cleanText(typeof r.donor_name === 'string' ? r.donor_name : '', 60);
  return { name: name || 'Anonymous', amount_minor: Number(r.amount_minor) || 0, currency: typeof r.currency === 'string' && CUR_RE.test(r.currency) ? r.currency : 'KES' };
}
export const publicTop = (r: { name?: unknown; total_minor?: unknown }) => ({
  name: cleanText(typeof r.name === 'string' ? r.name : '', 60) || 'Supporter', total_minor: Number(r.total_minor) || 0,
});

export function publicGoal(g: any, currency: string, raised: number) {
  if (!g || g.enabled !== true) return null;
  return {
    title: cleanText(typeof g.title === 'string' ? g.title : 'Stream goal', 60) || 'Stream goal',
    target_minor: Math.round(num(g.target_minor, 100, 1e11, 1000000)), raised_minor: Math.max(0, Math.round(Number(raised) || 0)), currency,
  };
}
