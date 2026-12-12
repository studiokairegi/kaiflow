import { fileURLToPath } from 'node:url';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { buildModel, byName, loadMigrations } from '../../scripts/kaistream/lib/sqlmodel.mjs';
import { countAssertions, plannedCount } from '../../scripts/kaistream/lib/tapcount.mjs';
import { generate } from '../../scripts/kaistream/gen-privilege-test.mjs';

// Static guards for supabase/tests/kaistream/*.test.sql. These files need a real Postgres (supabase test db) and have NOT been
// executed by the author. What can be checked without one is checked here, so that an edit cannot silently break the suite.
const dir = path.join(fileURLToPath(new URL('../../', import.meta.url)), 'supabase/tests/kaistream');
const files = fs.readdirSync(dir).filter((f) => f.endsWith('.test.sql')).sort();
const read = (f) => fs.readFileSync(path.join(dir, f), 'utf8');
const model = buildModel();

test('the expected fourteen database test files exist', () => {
  assert.deepEqual(files.map((f) => f.slice(0, 2)), ['01', '02', '03', '04', '05', '06', '07', '08', '09', '10', '11', '12', '13', '14']);
});

for (const f of files) {
  test(`${f}: plan(N) equals the number of assertions, and the file is a single rolled-back transaction`, () => {
    const s = read(f);
    assert.equal(plannedCount(s), countAssertions(s), `plan(${plannedCount(s)}) but ${countAssertions(s)} assertions: run node scripts/fix-db-test-plans.mjs`);
    assert.match(s, /^begin;$/m);
    assert.match(s, /^select \* from finish\(\);$/m);
    assert.match(s, /^rollback;\s*$/m);
    assert.ok(!/^\s*commit\s*;/im.test(s), 'tests must never commit');
    assert.ok(s.indexOf('begin;') < s.indexOf('select plan(') && s.indexOf('select plan(') < s.indexOf('finish()'));
  });
  test(`${f}: no unexpanded macro, no stray placeholder text`, () => {
    const s = read(f);
    assert.ok(!/^@\w+;/m.test(s), 'unexpanded @macro');
    assert.ok(!/placeholder/i.test(s));
    assert.ok(!/\bTODO\b|\bFIXME\b/.test(s));
  });
  test(`${f}: every kaistream.function(...) it calls exists in the migrations`, () => {
    const s = read(f);
    const names = new Set([...s.matchAll(/\bkaistream\.(\w+)\(/g)].map((m) => m[1]));
    for (const n of names) {
      if (n.startsWith('_probe')) continue; // created by the test itself
      assert.ok(byName(model, n).length === 1, `${f} calls kaistream.${n}() which the migrations do not define exactly once`);
    }
  });
  test(`${f}: every kaistream.table it names exists`, () => {
    const s = read(f);
    for (const m of s.matchAll(/\bkaistream\.(\w+)\b(?!\()/g)) {
      if (m[1].startsWith('_probe')) continue;
      if (byName(model, m[1]).length) continue;
      assert.ok(model.tables.has(m[1]), `${f}: unknown relation kaistream.${m[1]}`);
    }
  });
  test(`${f}: no role is left switched on at the end without being reset by the rollback (no 'set role' without local)`, () => {
    assert.ok(!/\bset role\b/i.test(read(f).replace(/--.*$/gm, '')), "use 'set local role' so a failure cannot leak a role into the next file");
  });
}

test('01_privileges.test.sql is exactly what the generator produces from the current migrations', () => {
  assert.equal(read('01_privileges.test.sql'), generate(), 'run: node scripts/gen-privilege-test.mjs');
});

test('every function and table is exercised by at least one behavioural test (files 02 to 09)', () => {
  const sql = files.filter((f) => !f.startsWith('01')).map(read).join('\n');
  const INDIRECT = new Set(['_clamp_num', '_bool_setting']); // pure helpers, exercised through every save_* call and its range/type errors
  const missing = [...new Set([...model.functions.values()].map((f) => f.name))].filter((n) => !INDIRECT.has(n) && !new RegExp(`\\b${n}\\(`).test(sql));
  assert.deepEqual(missing, [], 'untested functions: ' + missing.join(', '));
  const missingT = [...model.tables.keys()].filter((t) => !new RegExp(`\\b${t}\\b`).test(sql));
  assert.deepEqual(missingT, [], 'untested tables: ' + missingT.join(', '));
});

test('every SECURITY DEFINER function pins its search_path and ends it with pg_temp (static twin of the runtime check in 09)', () => {
  const alteredLater = new Set();
  const defs = [];
  for (const { sql } of loadMigrations()) {
    for (const m of sql.matchAll(/alter function kaistream\.(\w+)\([^)]*\)\s+set search_path\s*=\s*([^;]+);/gi)) if (/pg_temp/.test(m[2])) alteredLater.add(m[1]);
    for (const m of sql.matchAll(/alter function ([\s\S]*?);/gi)) if (/set search_path[^;]*pg_temp/i.test(m[0])) for (const n of m[0].matchAll(/kaistream\.(\w+)\(/g)) alteredLater.add(n[1]);
    for (const m of sql.matchAll(/create or replace function kaistream\.(\w+)\(([\s\S]*?)\bas \$\$/g)) defs.push({ name: m[1], header: m[2] });
  }
  assert.ok(defs.length >= 73);
  // only the LAST definition of each function survives in the database (create or replace), so judge that one
  const last = new Map(); for (const d of defs) last.set(d.name + '/' + (d.header.match(/^[^)]*\)/)?.[0] ?? ''), d);
  const bad = [...last.values()].filter((d) => /security definer/i.test(d.header) && !(/set search_path\s*=[^$]*pg_temp/i.test(d.header) || alteredLater.has(d.name))).map((d) => d.name);
  assert.deepEqual([...new Set(bad)], []);
});

test('the privilege generator really encodes the model (mutation: flipping one grant changes the generated file)', () => {
  const a = generate();
  assert.match(a, /array\[has_function_privilege\('anon', 'kaistream\.save_alert_style\(jsonb\)', 'execute'\)[^;]*array\[false, true, true\]/);
  assert.match(a, /'kaistream\.settle_donation_success\(text,text,bigint,timestamptz,bigint,text\)'[^;]*array\[false, false, true\]/);
});
