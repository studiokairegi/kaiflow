import { fileURLToPath } from 'node:url';
// Static accessibility lint for the mechanical failures a script can find. It does NOT replace a screen-reader and keyboard pass
// (docs/PHASE_F.md section 4): it cannot judge reading order, announcements, focus management or colour contrast.
import fs from 'node:fs';
import path from 'node:path';

const root = fileURLToPath(new URL('../../', import.meta.url));
const walk = (d, ex) => fs.readdirSync(path.join(root, d), { withFileTypes: true }).flatMap((e) => { const r = path.join(d, e.name); return e.isDirectory() ? walk(r, ex) : ex.some((x) => e.name.endsWith(x)) ? [r] : []; });

// reads one JSX opening tag starting at `<`, honouring {...} and quotes, returns { tag, attrs, end, selfClosing }
function readTag(src, i) {
  let j = i + 1, name = ''; while (/[A-Za-z0-9.]/.test(src[j])) name += src[j++];
  let depth = 0, q = null, k = j;
  for (; k < src.length; k++) {
    const c = src[k];
    if (q) { if (c === q && src[k - 1] !== '\\') q = null; continue; }
    if (depth === 0 && (c === '"' || c === "'")) { q = c; continue; }
    if (c === '{') depth++; else if (c === '}') depth--;
    else if (c === '>' && depth === 0) break;
  }
  const attrs = src.slice(j, k); return { tag: name, attrs, end: k, selfClosing: attrs.trimEnd().endsWith('/') };
}
const has = (attrs, a) => new RegExp(`(^|\\s)${a}(=|\\s|$|/)`).test(attrs);

export function lintJsx(file, src) {
  const out = []; const line = (i) => src.slice(0, i).split('\n').length;
  for (let i = src.indexOf('<'); i !== -1; i = src.indexOf('<', i + 1)) {
    if (!/[a-z]/.test(src[i + 1] ?? '') ) continue; // lower-case element names only
    const { tag, attrs, end, selfClosing } = readTag(src, i);
    const add = (rule, msg) => out.push({ file, line: line(i), rule, msg: `<${tag}> ${msg}` });
    if (tag === 'img' && !has(attrs, 'alt')) add('img-alt', 'has no alt attribute');
    if (['div', 'span', 'li', 'p', 'section', 'td', 'tr'].includes(tag) && has(attrs, 'onClick') && !/aria-hidden=("true"|\{true\})/.test(attrs) && !(has(attrs, 'role') && has(attrs, 'tabIndex'))) add('click-on-static', 'has onClick but no role and tabIndex (not keyboard reachable)');
    if (tag === 'a' && !has(attrs, 'href') && has(attrs, 'onClick')) add('anchor-no-href', 'is an anchor without href (use a button)');
    if (/tabIndex=\{?["']?[1-9]/.test(attrs)) add('positive-tabindex', 'uses a positive tabIndex');
    if (['input', 'select', 'textarea'].includes(tag) && !/type=["'](hidden|checkbox|radio|submit|button)["']/.test(attrs)) {
      const before = src.slice(Math.max(0, i - 400), i);
      const wrapped = before.lastIndexOf('<label') > before.lastIndexOf('</label>');
      if (!wrapped && !has(attrs, 'aria-label') && !has(attrs, 'aria-labelledby') && !has(attrs, 'id')) add('control-label', 'has no label, aria-label, aria-labelledby or id');
    }
    if (tag === 'button' && !selfClosing) {
      const close = src.indexOf('</button>', end); const inner = close === -1 ? '' : src.slice(end + 1, close);
      const hasName = has(attrs, 'aria-label') || has(attrs, 'aria-labelledby') || has(attrs, 'title');
      const stripped = inner.replace(/<[^>]*>/g, ' ');
      if (!hasName && !/[A-Za-z]/.test(stripped) && !/\{/.test(stripped)) add('button-name', 'has no accessible name (icon only without aria-label)');
    }
  }
  return out;
}

// Elements that receive focus only programmatically (tabIndex={-1}, e.g. the skip-link target) legitimately have no outline.
export const PROGRAMMATIC_FOCUS_TARGETS = ['.dx-main', '.ks-root .dx-main'];   // selectors are scoped under .ks-root (see tokens.css)
export function lintCss(file, src) {
  const out = [];
  const blocks = [...src.matchAll(/([^{}]+)\{([^{}]*)\}/g)];
  for (const m of blocks) {
    if (/outline\s*:\s*(none|0)\b/.test(m[2]) && !/:focus-visible|:focus-within/.test(m[1])) {
      const sel = m[1].trim().split('\n').pop().trim();
      const hasReplacement = /box-shadow|border/.test(m[2]) || PROGRAMMATIC_FOCUS_TARGETS.includes(sel);
      if (!hasReplacement) out.push({ file, line: src.slice(0, m.index).split('\n').length, rule: 'focus-outline', msg: `"${sel}" removes the outline with no replacement` });
    }
  }
  return out;
}

export function lintAll() {
  const out = [];
  for (const f of walk('src/kaistream', ['.jsx'])) out.push(...lintJsx(f, fs.readFileSync(path.join(root, f), 'utf8')));
  for (const f of walk('src/kaistream', ['.css'])) out.push(...lintCss(f, fs.readFileSync(path.join(root, f), 'utf8')));
  // index.html belongs to KairFlow (the host page), not to Kaistream, so its lang/viewport are not linted here.
  return out;
}
if (process.argv[1] && process.argv[1].endsWith('a11y-lint.mjs')) {
  const r = lintAll(); for (const x of r) console.log(`${x.file}:${x.line}  [${x.rule}]  ${x.msg}`);
  console.log(`\n${r.length} finding(s)`); process.exit(r.length ? 1 : 0);
}
