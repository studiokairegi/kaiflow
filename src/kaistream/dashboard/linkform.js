// Donation-link form helpers (pure). The form works in MAJOR units; the database RPC takes MINOR units and re-validates everything.
export const slugify = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
// While TYPING a link address a trailing hyphen must survive (it is the first half of "summer-drive"); slugify() strips it on blur and on save.
export const slugifyTyping = (s) => String(s).toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/-{2,}/g, '-').replace(/^-+/, '').slice(0, 40);
export const EMPTY = { id: '', name: '', slug: '', suggested: '', min: '', max: '', allow_message: true, is_active: true };

// "200, 500, abc" -> { values: [200, 500], bad: ['abc'] }. Only whole numbers count; nothing is guessed, nothing is silently dropped.
export function parseSuggested(text) {
  const values = [], bad = [];
  for (const t of String(text ?? '').split(',').map((x) => x.trim()).filter(Boolean)) { if (/^\d+$/.test(t) && Number.isSafeInteger(Number(t))) values.push(Number(t)); else bad.push(t); }
  return { values, bad };
}

// Everything the owner can get wrong, caught before the request, in plain words. Server still re-validates. Returns [] when fine.
// limits = the creator's own bounds in major units ({ min, max }).
export function validateLinkForm(f, limits) {
  const errs = [];
  const has = (v) => String(v).trim() !== '';
  const min = has(f.min) ? Number(f.min) : null, max = has(f.max) ? Number(f.max) : null;
  if (min !== null && !Number.isFinite(min)) errs.push('Minimum must be a number.');
  if (max !== null && !Number.isFinite(max)) errs.push('Maximum must be a number.');
  if (min !== null && Number.isFinite(min) && (min < limits.min || min > limits.max)) errs.push(`Minimum must be between ${limits.min} and ${limits.max}.`);
  if (max !== null && Number.isFinite(max) && (max < limits.min || max > limits.max)) errs.push(`Maximum must be between ${limits.min} and ${limits.max}.`);
  if (min !== null && max !== null && Number.isFinite(min) && Number.isFinite(max) && max < min) errs.push('Maximum must be at least the minimum.');
  const { values, bad } = parseSuggested(f.suggested);
  if (bad.length) errs.push(`Suggested amounts must be whole numbers separated by commas. Not understood: ${bad.map((b) => `"${b}"`).join(', ')}.`);
  if (new Set(values).size > 8) errs.push('At most 8 suggested amounts.');
  const lo = min !== null && Number.isFinite(min) ? min : limits.min, hi = max !== null && Number.isFinite(max) ? max : limits.max;
  const out = [...new Set(values)].filter((v) => v < lo || v > hi);
  if (out.length) errs.push(`Suggested amounts must be between ${lo} and ${hi}. Outside: ${out.join(', ')}.`);
  return errs;
}

// Convert the form (major units) to the RPC payload (minor units). Server re-validates everything.
export function toPayload(f) {
  const p = { name: f.name, allow_message: f.allow_message, is_active: f.is_active };
  if (f.id) p.id = f.id; else p.slug = slugify(f.slug);
  const sug = [...new Set(parseSuggested(f.suggested).values)];
  if (sug.length) p.suggested_amounts = sug;
  if (String(f.min).trim() !== '') p.min_amount_minor = Math.round(Number(f.min) * 100);
  if (String(f.max).trim() !== '') p.max_amount_minor = Math.round(Number(f.max) * 100);
  return p;
}
