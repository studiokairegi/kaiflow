import { fileURLToPath } from 'node:url';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { buildModel, byName, canExecute, splitTopLevel } from '../../scripts/kaistream/lib/sqlmodel.mjs';

// Phase F (static part). The unit tests use in-memory fakes, so a typo in an rpc() name, a parameter name, a column name or a grant
// would pass every test and fail only against a real database. These tests compare the REAL call sites in src/ and
// supabase/functions/ with a model of the REAL migrations. They prove names/arguments/grants line up; they do NOT prove the SQL executes
// (that is what supabase/tests/kaistream/*.test.sql is for).
const root = fileURLToPath(new URL('../../', import.meta.url));
const model = buildModel();

const walk = (dir, exts) => fs.readdirSync(path.join(root, dir), { withFileTypes: true }).flatMap((e) => {
  const rel = path.join(dir, e.name);
  return e.isDirectory() ? walk(rel, exts) : exts.some((x) => e.name.endsWith(x)) ? [rel] : [];
});
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');

function balancedBraces(src, open) {
  let d = 0;
  for (let i = open; i < src.length; i++) { if (src[i] === '{') d++; else if (src[i] === '}') { d--; if (d === 0) return src.slice(open, i + 1); } }
  return null;
}
// top-level keys of an object literal text "{ a: 1, b: { c: 2 }, d }"
function topKeys(obj) {
  return splitTopLevel(obj.slice(1, -1).replace(/[{[]/g, '(').replace(/[}\]]/g, ')')).map((p) => p.match(/^\s*(\w+)\s*(?::|$)/)?.[1]).filter(Boolean);
}
function rpcCalls(file) {
  const src = read(file); const out = [];
  for (const m of src.matchAll(/\brpc\(\s*'(\w+)'/g)) {
    const rest = src.slice(m.index + m[0].length);
    const am = rest.match(/^\s*,\s*(\{|\w)/);
    let keys = null;
    if (am && am[1] === '{') keys = topKeys(balancedBraces(rest, rest.indexOf('{')));
    out.push({ file, name: m[1], keys, line: src.slice(0, m.index).split('\n').length });
  }
  return out;
}

const FRONT = walk('src', ['.js', '.jsx']);
const BACK = walk('supabase/functions', ['.ts']);
const calls = [...FRONT.flatMap(rpcCalls).map((c) => ({ ...c, role: 'authenticated' })), ...BACK.flatMap(rpcCalls).map((c) => ({ ...c, role: 'service_role' }))];

test('the scan finds the call sites it should (guards against the parser silently matching nothing)', () => {
  assert.ok(calls.filter((c) => c.role === 'authenticated').length >= 30, 'frontend rpc calls: ' + calls.filter((c) => c.role === 'authenticated').length);
  assert.ok(calls.filter((c) => c.role === 'service_role').length >= 35, 'backend rpc calls: ' + calls.filter((c) => c.role === 'service_role').length);
});

for (const c of calls) {
  test(`${c.file}:${c.line} rpc ${c.name}: exists, argument names match, required args supplied, ${c.role} may execute it`, () => {
    const fns = byName(model, c.name);
    assert.equal(fns.length, 1, `function ${c.name} must exist exactly once (no overloads: PostgREST cannot disambiguate)`);
    const f = fns[0];
    if (c.keys) {
      const names = new Set(f.params.map((p) => p.name));
      for (const k of c.keys) assert.ok(names.has(k), `unknown argument "${k}" (function takes: ${[...names].join(', ') || 'nothing'})`);
      for (const p of f.params.filter((x) => !x.hasDefault)) assert.ok(c.keys.includes(p.name), `missing required argument "${p.name}"`);
    } else {
      // no literal arguments visible: every parameter must have a default, unless the call passes a variable
      const src = read(c.file).split('\n')[c.line - 1];
      const passesVariable = /rpc\(\s*'\w+'\s*,\s*\w/.test(src) || /rpc\(\s*fn\b/.test(src);
      if (!passesVariable) assert.ok(f.params.every((p) => p.hasDefault), `${c.name} needs arguments`);
    }
    assert.ok(canExecute(f, c.role), `${c.role} cannot execute ${c.name}; replayed grants: ${[...f.acl].join(',')}`);
  });
}

test('the browser (authenticated) can reach ONLY the owner functions, never settlement, ingest, supporter or extension internals', () => {
  const authed = [...model.functions.values()].filter((f) => canExecute(f, 'authenticated')).map((f) => f.name).sort();
  const expected = ['create_extension_pairing', 'creator_get_conversation', 'creator_list_conversations', 'creator_mark_read', 'creator_push_status', 'creator_send_message',
    'creator_set_blocked', 'creator_set_conversation_status', 'claim_owner', 'creator_unread_total', 'dashboard_links', 'dashboard_overview', 'delete_push_subscription', 'kair_chat_feed',
    'kair_chat_set_hidden', 'list_extension_devices', 'my_creator_id', 'overlay_status', 'replay_event', 'replay_last_alert', 'revoke_extension_device', 'rotate_overlay_token',
    'save_alert_style', 'save_donation_link', 'save_goal', 'save_notify_prefs', 'save_profile', 'save_push_subscription', 'send_test_alert', 'set_overlay_control'].sort();
  assert.deepEqual(authed, expected);
});
test('anon can execute NOTHING and no function is left with the implicit PUBLIC grant', () => {
  for (const f of model.functions.values()) { assert.ok(!canExecute(f, 'anon'), `anon can execute ${f.name}`); assert.ok(!f.acl.has('public'), `${f.name} still has PUBLIC execute`); }
});
test('every function the app calls on the service role is also executable by service_role (and none is missing a definition)', () => {
  for (const f of model.functions.values()) assert.ok(canExecute(f, 'service_role'), `service_role cannot execute ${f.name}`);
});

// ---- columns
test('every table a back-end query names exists, and every selected / updated column exists on it', () => {
  let checked = 0;
  for (const file of BACK) {
    const src = read(file);
    for (const m of src.matchAll(/\.from\('(\w+)'\)\s*\.(select|update|upsert|insert)\(/g)) {
      assert.ok(model.tables.has(m[1]), `${file}: unknown table ${m[1]}`);
      const cols = model.tables.get(m[1]).columns;
      const after = src.slice(m.index + m[0].length, m.index + m[0].length + 900);
      let names = [];
      if (m[2] === 'select') {
        let sel = after.match(/^\s*(?:'([^']*)'|(\w+))/);
        if (sel) { const txt = sel[1] ?? ({ CREATOR_COLS: src.match(/CREATOR_COLS = '([^']*)'/)?.[1] }[sel[2]]); if (txt && txt !== '*') names = txt.split(',').map((x) => x.trim()).filter((x) => /^\w+$/.test(x)); }
      } else if (after.trimStart().startsWith('{')) {
        names = topKeys(balancedBraces(after, after.indexOf('{')));
      }
      for (const n of names) { assert.ok(cols.has(n), `${file}: ${m[1]}.${n} does not exist`); checked++; }
    }
  }
  assert.ok(checked > 40, 'checked ' + checked + ' columns');
});

test('the dashboard (browser) selects only creators columns that the authenticated role is granted', () => {
  const sql = fs.readdirSync(path.join(root, 'supabase/migrations')).map((f) => read('supabase/migrations/' + f)).join('\n');
  const granted = new Set([...sql.matchAll(/grant select \(([^)]*)\) on kaistream\.creators to authenticated/g)].flatMap((m) => m[1].split(',').map((x) => x.trim())));
  assert.ok(granted.has('notify_prefs') && granted.has('alert_settings') && granted.size >= 13);
  assert.ok(!granted.has('overlay_token_hash') && !granted.has('owner_user_id'), 'secrets must not be selectable');
  let seen = 0;
  for (const file of FRONT) for (const m of read(file).matchAll(/\.from\('creators'\)\s*\.select\('([^']*)'/g)) {
    assert.notEqual(m[1].trim(), '*', `${file}: select('*') on creators would fail: only some columns are granted`);
    for (const c of m[1].split(',').map((x) => x.trim())) { assert.ok(granted.has(c), `${file}: creators.${c} is not granted to authenticated`); seen++; }
  }
  assert.ok(seen >= 10);
});
test('no browser query uses select(*) on a table that has column-level grants only', () => {
  for (const file of FRONT) assert.ok(!/\.from\('creators'\)\s*\.select\(\s*['"]\*/.test(read(file)), file);
});

test('every table has row level security enabled (deny by default)', () => {
  for (const [name, t] of model.tables) assert.ok(t.rls, `RLS is not enabled on ${name}`);
});

// ---- the integration runner's own rpc() calls (scripts/kaistream/integration/run.mjs)
// A "must be refused" assertion passes vacuously if the call has a typo (PostgREST answers 404 for an unknown signature),
// so the runner's calls are held to the same name/argument contract, grants excepted (some are deliberately forbidden calls).
test('integration runner: every rpc() it makes names a real function with real, complete arguments', () => {
  const runner = rpcCalls('scripts/kaistream/integration/run.mjs');
  assert.ok(runner.length >= 9, 'found ' + runner.length);
  for (const c of runner) {
    const fns = byName(model, c.name); assert.equal(fns.length, 1, `run.mjs:${c.line} unknown function ${c.name}`);
    const names = new Set(fns[0].params.map((p) => p.name));
    for (const k of c.keys ?? []) assert.ok(names.has(k), `run.mjs:${c.line} ${c.name}: unknown argument ${k}`);
    for (const p of fns[0].params.filter((x) => !x.hasDefault)) assert.ok((c.keys ?? []).includes(p.name), `run.mjs:${c.line} ${c.name}: missing ${p.name}`);
  }
});
