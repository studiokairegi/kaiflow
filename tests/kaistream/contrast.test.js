import test from 'node:test';
import assert from 'node:assert/strict';
import { auditTokens, hex, loadThemes, mix, ratio } from '../../scripts/kaistream/lib/contrast.mjs';

// Phase A audit, A-1 and A-2: the light theme inherited KairFlow values that fail WCAG AA, and control borders were ~1.2:1.
// Every colour pair the UI draws is computed from src/tokens.css, so a future palette edit cannot silently regress it.
const themes = loadThemes();

test('the maths is right (known WCAG values)', () => {
  assert.equal(ratio(hex('#000'), hex('#fff')).toFixed(2), '21.00');
  assert.equal(ratio(hex('#777'), hex('#fff')).toFixed(2), '4.48');
  assert.equal(ratio(hex('#fff'), hex('#fff')).toFixed(2), '1.00');
  assert.deepEqual(mix([100, 100, 100], [0, 0, 0], 0.5), [50, 50, 50]);
});

for (const name of ['dark', 'light']) {
  test(`${name} theme: every text pair is >= 4.5:1 and every control, icon and focus pair is >= 3:1`, () => {
    const rows = auditTokens(themes[name]);
    assert.equal(rows.length, 36, 'the audit must keep checking all 36 pairs');
    const bad = rows.filter((x) => x.r < x.min).map((x) => `${x.r.toFixed(2)} < ${x.min}  ${x.label}`);
    assert.deepEqual(bad, []);
  });
}

test('the two copies of the light theme in tokens.css (OS preference and forced) are identical for every colour they define', () => {
  assert.deepEqual(themes.lightAuto, themes.lightForced);
});

test('the audit fires: the Phase A values fail it (so a pass above means something)', () => {
  const old = { ...themes.light, accent: '#1b8fd0', muted: '#6b7782', 'violet-b': '#9174fb', 'control-border': '#c9d0d8' };
  const bad = auditTokens(old).filter((x) => x.r < x.min).map((x) => x.label);
  for (const expected of ['primary button: on-accent on accent', 'link: accent on bg', 'muted on bg', 'placeholder (muted) on field', 'control border vs panel', 'tier-3 amount (violet-b) on raise']) assert.ok(bad.includes(expected), 'old values should fail: ' + expected);
});

test('dark theme stays exactly KairFlow\'s: only the new control-border token was added', () => {
  assert.equal(themes.dark.accent, '#38b6ff'); assert.equal(themes.dark.muted, '#8a9a96'); assert.equal(themes.dark['violet-b'], '#9174fb'); assert.equal(themes.dark['on-accent'], '#06324d');
});
