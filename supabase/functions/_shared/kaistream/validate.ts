// Pure validation for donation input. No I/O.
import { USD_CUSTOM_MIN_MINOR } from './fx.ts';
//
// CURRENCY ASSUMPTION (explicit): every supported currency below uses a minor unit of 1/100 and Paystack takes the
// amount in that minor unit (KES 500 -> 50000). Currencies not listed are rejected rather than guessed.
// The currency must also be enabled on the Paystack account.
export const MINOR_UNIT_DECIMALS: Record<string, number> = { KES: 2, NGN: 2, GHS: 2, ZAR: 2, USD: 2 };
export const EFFECTS = ['none', 'confetti', 'hearts', 'fireworks'] as const;

export class ValidationError extends Error {
  status: number;
  code?: string;     // machine-readable reason the page can act on (e.g. quote_required: show the price again and ask to confirm)
  constructor(message: string, status = 400, code?: string) { super(message); this.name = 'ValidationError'; this.status = status; this.code = code; }
}

export const decimalsFor = (currency: string) => {
  const d = MINOR_UNIT_DECIMALS[String(currency).toUpperCase()];
  if (d === undefined) throw new ValidationError('Unsupported currency', 500);
  return d;
};
export const toMajor = (minor: number, currency: string) => minor / 10 ** decimalsFor(currency);

// "500", "500.5", 500, 500.25 -> minor units, with integer arithmetic only (no float rounding surprises).
export function parseMajorToMinor(input: unknown, currency: string): number {
  const dec = decimalsFor(currency);
  let s: string;
  if (typeof input === 'number') { if (!Number.isFinite(input)) throw new ValidationError('Enter a valid amount'); s = String(input); }
  else if (typeof input === 'string') s = input.trim();
  else throw new ValidationError('Enter a valid amount');
  const m = new RegExp(`^(\\d{1,9})(?:\\.(\\d{1,${dec}}))?$`).exec(s);
  if (!m) throw new ValidationError(`Enter a valid amount with at most ${dec} decimal places`);
  const minor = Number(m[1]) * 10 ** dec + Number((m[2] ?? '').padEnd(dec, '0') || '0');
  if (!Number.isSafeInteger(minor) || minor <= 0) throw new ValidationError('Enter a valid amount');
  return minor;
}

export interface CreatorConfig {
  currency: string; min_amount_minor: number; max_amount_minor: number; suggested_amounts: number[]; alert_settings?: any;
}

// Returns a list of configuration problems (empty = fine). Used to fail safely if the creator row is misconfigured.
export function configProblems(c: CreatorConfig): string[] {
  const p: string[] = [];
  if (!(String(c.currency).toUpperCase() in MINOR_UNIT_DECIMALS)) p.push(`currency ${c.currency} is not supported`);
  if (!Number.isSafeInteger(c.min_amount_minor) || c.min_amount_minor <= 0) p.push('min_amount_minor must be a positive integer');
  if (!Number.isSafeInteger(c.max_amount_minor) || c.max_amount_minor < c.min_amount_minor) p.push('max_amount_minor must be >= min_amount_minor');
  return p;
}

// Suggested amounts are stored in MAJOR units; keep only whole, in-range ones so a chip can never fail validation.
export function publicSuggestedAmounts(c: CreatorConfig): number[] {
  if (configProblems(c).length) return [];
  const f = 10 ** decimalsFor(c.currency);
  return (c.suggested_amounts ?? []).filter((a) => Number.isInteger(a) && a * f >= c.min_amount_minor && a * f <= c.max_amount_minor).slice(0, 8);
}

// A donation link only narrows/choses what the PAGE offers, always inside the creator's own limits. NULL = inherit.
export interface LinkConfig { suggested_amounts: number[] | null; min_amount_minor: number | null; max_amount_minor: number | null; allow_message: boolean }
export type EffectiveConfig = CreatorConfig & { allow_message: boolean };
export function effectiveConfig(c: CreatorConfig, link: LinkConfig | null): EffectiveConfig {
  if (!link) return { ...c, allow_message: true };
  const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
  const min = clamp(link.min_amount_minor ?? c.min_amount_minor, c.min_amount_minor, c.max_amount_minor);
  const max = clamp(link.max_amount_minor ?? c.max_amount_minor, min, c.max_amount_minor);
  return { ...c, min_amount_minor: min, max_amount_minor: max, suggested_amounts: link.suggested_amounts ?? c.suggested_amounts, allow_message: link.allow_message !== false };
}

export function assertAmountInRange(minor: number, c: CreatorConfig) {
  if (minor < c.min_amount_minor || minor > c.max_amount_minor)
    throw new ValidationError(`Amount must be between ${toMajor(c.min_amount_minor, c.currency)} and ${toMajor(c.max_amount_minor, c.currency)} ${c.currency}`);
}

// Strip control / zero-width / bidi-override characters, normalise, collapse whitespace, cap by code points.
// Output is plain text; the frontend renders it as text (never HTML).
export function cleanText(input: string, maxChars: number): string {
  const s = String(input)
    .normalize('NFC')
    .replace(/[\u0000-\u001F\u007F-\u009F\u200B-\u200F\u2028\u2029\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return Array.from(s).slice(0, maxChars).join('').trim();
}

// Private-message text: keeps line breaks (max 2 in a row) but strips every other control / zero-width / bidi-override character.
// Output is plain text and is only ever rendered as text, never as HTML.
export function cleanMultiline(input: string, maxChars: number): string {
  const s = String(input)
    .normalize('NFC')
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u200B-\u200F\u2028\u2029\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF]/g, ' ')
    .replace(/[ \t]+/g, ' ')
    .replace(/ ?\n ?/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return Array.from(s).slice(0, maxChars).join('').trim();
}

const EMAIL_RE = /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$/;
export function normaliseEmail(v: unknown): string {
  const e = typeof v === 'string' ? v.trim().toLowerCase() : '';
  if (e.length < 6 || e.length > 254 || e.split('@')[0].length > 64 || !EMAIL_RE.test(e) || e.includes('..'))
    throw new ValidationError('A valid email is required for your receipt');
  return e;
}

function optionalText(v: unknown, field: string, max: number): string | null {
  if (v === undefined || v === null || v === '') return null;
  if (typeof v !== 'string') throw new ValidationError(`${field} must be text`);
  return cleanText(v, max) || null;
}

// The donor chooses an amount in USD; the server converts it (kaistream.donation_quote_create) and the donation is made from that quote.
// The browser never sends KES, a rate or a currency.
export interface DonationInput { quote_id: string; email: string; name: string | null; message: string | null; anonymous: boolean; effect: string }

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// "5", "5.5", 5.25 -> USD cents, at least $1.00 (the same floor the database enforces).
export function parseUsdAmount(input: unknown): number {
  const minor = parseMajorToMinor(input, 'USD');
  if (minor < USD_CUSTOM_MIN_MINOR) throw new ValidationError('Enter an amount of at least $1.');
  return minor;
}

export function validateDonation(body: any, c: CreatorConfig & { allow_message?: boolean }): DonationInput {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new ValidationError('Invalid request');
  const problems = configProblems(c);
  if (problems.length) throw new ValidationError('Donations are temporarily unavailable', 503);
  if (typeof body.quote_id !== 'string' || !UUID_RE.test(body.quote_id)) throw new ValidationError('Please review the amount and confirm again.', 409, 'quote_required');
  const email = normaliseEmail(body.email);
  if (body.anonymous !== undefined && typeof body.anonymous !== 'boolean') throw new ValidationError('Invalid request');
  const name = optionalText(body.name, 'Name', 60);
  const message = c.allow_message === false ? null : optionalText(body.message, 'Message', 250); // link without a message box ignores one
  const effect = typeof body.effect === 'string' && (EFFECTS as readonly string[]).includes(body.effect) ? body.effect : 'none';
  return { quote_id: body.quote_id.toLowerCase(), email, name, message, anonymous: body.anonymous === true, effect };
}

// A big effect is unlocked by the amount actually charged (KES), decided server-side after the quote is known.
export function gateEffect(effect: string, amount_minor: number, c: CreatorConfig): string {
  const fw = Number.isSafeInteger(c.alert_settings?.fireworks_min_minor) ? c.alert_settings.fireworks_min_minor : 100000;
  return effect === 'fireworks' && amount_minor < fw ? 'confetti' : effect;
}
