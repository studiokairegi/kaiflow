import test from 'node:test';
import assert from 'node:assert/strict';
import { lintAll, lintCss, lintJsx } from '../../scripts/kaistream/a11y-lint.mjs';

// Static, mechanical checks only. A screen-reader and keyboard-only pass is still required (docs/PHASE_F.md).
test('the shipped front end has no mechanical accessibility findings', () => {
  const found = lintAll();
  assert.deepEqual(found.map((f) => `${f.file}:${f.line} [${f.rule}] ${f.msg}`), []);
});

const rules = (src) => lintJsx('x.jsx', src).map((f) => f.rule);
test('each rule fires on a bad sample and stays quiet on a good one (so a clean result above means something)', () => {
  assert.deepEqual(rules('<img src="a.png" />'), ['img-alt']);
  assert.deepEqual(rules('<img src="a.png" alt="" />'), []);
  assert.deepEqual(rules('<div onClick={() => go()}>x</div>'), ['click-on-static']);
  assert.deepEqual(rules('<div role="button" tabIndex={0} onClick={() => go()}>x</div>'), []);
  assert.deepEqual(rules('<div aria-hidden="true" onClick={() => close()} />'), [], 'a decorative scrim that duplicates a real button is allowed');
  assert.deepEqual(rules('<a onClick={go}>x</a>'), ['anchor-no-href']);
  assert.deepEqual(rules('<a href="#x">x</a>'), []);
  assert.deepEqual(rules('<div tabIndex={3}>x</div>'), ['positive-tabindex']);
  assert.deepEqual(rules('<input value={v} onChange={(e) => set(e.target.value)} />'), ['control-label']);
  assert.deepEqual(rules('<input aria-label="Search" value={v} />'), []);
  assert.deepEqual(rules('<label>Name<input value={v} /></label>'), []);
  assert.deepEqual(rules('<button onClick={x}><svg /></button>'), ['button-name']);
  assert.deepEqual(rules('<button aria-label="Close" onClick={x}><svg /></button>'), []);
  assert.deepEqual(rules('<button onClick={x}>Save</button>'), []);
  assert.deepEqual(rules('<button onClick={() => a > b}>{label}</button>'), [], 'an arrow function containing ">" inside an attribute does not confuse the parser');
});
test('the CSS rule flags a removed focus outline with no replacement and accepts the programmatic focus target', () => {
  assert.equal(lintCss('x.css', 'button { outline: none; }').length, 1);
  assert.equal(lintCss('x.css', 'button:focus-visible { outline: none; box-shadow: 0 0 0 2px red; }').length, 0);
  assert.equal(lintCss('x.css', 'input { outline: 0; border: 1px solid blue; }').length, 0);
  assert.equal(lintCss('x.css', '.dx-main { outline: none; }').length, 0);
});
