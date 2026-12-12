import { fileURLToPath } from 'node:url';
// WCAG 2.x contrast maths and the token audit shared by tests/contrast.test.js and docs/audit/phase-a.
import fs from 'node:fs';

export const hex = (h) => { h = h.replace('#', ''); if (h.length === 3) h = [...h].map((c) => c + c).join(''); return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)); };
const lin = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
const lum = (c) => 0.2126 * lin(c[0]) + 0.7152 * lin(c[1]) + 0.0722 * lin(c[2]);
export const ratio = (a, b) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
export const mix = (fg, bg, p) => fg.map((v, i) => v * p + bg[i] * (1 - p)); // colour-mix(in srgb, fg p%, transparent) over bg

const decls = (block) => Object.fromEntries([...block.matchAll(/--kf-([a-z0-9-]+):\s*(#[0-9a-fA-F]{3,6})\b/g)].map((m) => [m[1], m[2]]));
const braceBlock = (css, start) => { let d = 0; for (let i = css.indexOf('{', start); i < css.length; i++) { if (css[i] === '{') d++; else if (css[i] === '}' && --d === 0) return css.slice(css.indexOf('{', start) + 1, i); } throw new Error('unbalanced'); };

// Returns { dark, lightAuto, lightForced, light } token maps. lightAuto is the prefers-color-scheme block, lightForced is data-theme="light".
export function loadThemes(file = fileURLToPath(new URL('../../../src/kaistream/tokens.css', import.meta.url))) {
  const css = fs.readFileSync(file, 'utf8');
  const dark = decls(braceBlock(css, css.indexOf('.ks-root {')));
  const lightAuto = decls(braceBlock(css, css.indexOf(".ks-root:not([data-theme='dark'])")));
  const lightForced = decls(braceBlock(css, css.indexOf(".ks-root[data-theme='light']")));
  return { dark, lightAuto, lightForced, light: { ...dark, ...lightForced } };
}

// Every foreground/background combination the UI actually draws. min: 4.5 normal text, 3 for non-text UI (WCAG 1.4.11) and the focus ring.
export function auditTokens(t) {
  const C = (k) => { if (!t[k]) throw new Error('missing token --kf-' + k); return hex(t[k]); };
  const out = []; const chk = (label, fg, bg, min) => out.push({ label, r: ratio(fg, bg), min });
  for (const s of ['bg', 'panel', 'raise', 'field', 'hover']) for (const f of ['ink', 'ink-2', 'muted']) chk(`${f} on ${s}`, C(f), C(s), 4.5);
  chk('placeholder (muted) on field', C('muted'), C('field'), 4.5);
  chk('link: accent on bg', C('accent'), C('bg'), 4.5); chk('link: accent on panel', C('accent'), C('panel'), 4.5); chk('.dx-linkbtn: accent on raise', C('accent'), C('raise'), 4.5);
  chk('primary button: on-accent on accent', C('on-accent'), C('accent'), 4.5);
  chk('brand on panel', C('brand'), C('panel'), 3);
  for (const k of ['ok', 'warn', 'danger']) { chk(`${k} text on panel`, C(k), C('panel'), 4.5); chk(`chip ${k}: text on 10% tint over panel`, C(k), mix(C(k), C('panel'), 0.10), 4.5); }
  chk('chip info: accent on 10% tint over panel', C('accent'), mix(C('accent'), C('panel'), 0.10), 4.5);
  chk('active nav: ink on 14% accent tint over panel', C('ink'), mix(C('accent'), C('panel'), 0.14), 4.5);
  chk('focus ring on panel', C('focus'), C('panel'), 3); chk('focus ring on bg', C('focus'), C('bg'), 3);
  chk('nav icon on panel', C('icon'), C('panel'), 3);
  chk('control border vs field fill', C('control-border'), C('field'), 3); chk('control border vs panel', C('control-border'), C('panel'), 3);
  chk('tier-3 amount (violet-b) on raise', C('violet-b'), C('raise'), 4.5); chk('tier-2 amount (warn) on raise', C('warn'), C('raise'), 4.5);
  return out;
}
