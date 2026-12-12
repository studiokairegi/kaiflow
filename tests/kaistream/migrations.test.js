import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

// STATIC checks on the SQL (no database is available in CI here): they cannot prove the SQL runs, but they prove that the riskiest change,
// replacing seven working owner functions with wrappers around creator-id-parameterised internals, preserved their bodies exactly.
const read = (f) => fs.readFileSync(new URL(`../../supabase/${f}`, import.meta.url), 'utf8');
const B = read('migrations/20270119130000_kaistream_dashboard_phase_b.sql'), C = read('migrations/20270119140000_kaistream_supporter_messages.sql');
const E = read('migrations/20270119160000_kaistream_chrome_extension.sql'), DOWN = read('rollback/20270119160000_kaistream_chrome_extension.rollback.sql');
const fn = (src, name) => { const s = src.indexOf(`create or replace function kaistream.${name}(`); assert.ok(s >= 0, 'missing ' + name); const e = src.indexOf('end $$;', s) + 'end $$;'.length; return src.slice(s, e); };
const TARGETS = [['creator_list_conversations', C], ['creator_get_conversation', C], ['creator_mark_read', C], ['creator_send_message', C], ['creator_unread_total', C], ['dashboard_overview', B], ['dashboard_links', B]];

for (const [name, src] of TARGETS) {
  test(`${name}: the internal copy is the ORIGINAL body, changed only to take the creator id as a parameter`, () => {
    const orig = fn(src, name), internal = fn(E, '_' + name);
    const expected = orig.replace(`function kaistream.${name}(`, `function kaistream._${name}(p_cid uuid${/function kaistream\.\w+\(\)/.test(orig) ? '' : ', '}`).replace('cid uuid := kaistream.my_creator_id()', 'cid uuid := p_cid');
    assert.equal(internal, expected);
    assert.ok(!internal.includes('my_creator_id'), 'internal functions never read auth.uid()');
  });
  test(`${name}: the wrapper keeps the same parameters, defaults, return type and volatility, and passes the caller's own creator id`, () => {
    const orig = fn(src, name), wrap = fn(E, name);
    const sig = (t) => t.match(/function kaistream\.\w+\(([\s\S]*?)\) returns (\w+)\n(language plpgsql( stable)?)/).slice(1, 5).map((x) => (x || '').trim());
    assert.deepEqual(sig(wrap), sig(orig), 'same signature, return type, language and volatility');
    assert.match(wrap, /security definer set search_path = kaistream, pg_temp/); assert.match(wrap, new RegExp(`kaistream\\._${name}\\(kaistream\\.my_creator_id\\(\\)`));
  });
  test(`${name}: the rollback restores the original definition EXACTLY`, () => { assert.ok(DOWN.includes(fn(src, name)), 'original text present in the rollback'); });
}

test('internal functions are not callable by anon or authenticated; extension functions are service-role only', () => {
  const revoke = E.slice(E.indexOf('revoke execute on function'), E.indexOf('grant execute on function'));
  for (const [name] of TARGETS) assert.ok(revoke.includes(`kaistream._${name}(`), `_${name} revoked`);
  assert.match(revoke, /from public, anon, authenticated/);
  for (const f of ['ext_pair', 'ext_context', 'ext_poll', 'ext_ack', 'ext_status', 'ext_logout']) assert.ok(revoke.includes(`kaistream.${f}(`), f);
  const toAuth = E.match(/grant execute on function kaistream\.create_extension_pairing[^;]*to authenticated;/)[0]; assert.ok(!toAuth.includes('ext_') && !toAuth.includes('._'), 'authenticated only gets the three owner pairing functions');
});
test('new tables have RLS on and no client grants', () => {
  for (const t of ['extension_pairings', 'extension_devices']) { assert.match(E, new RegExp(`alter table kaistream\\.${t} enable row level security`)); assert.match(E, /revoke all on kaistream\.extension_pairings, kaistream\.extension_devices from anon, authenticated/); }
});
test('every SECURITY DEFINER function in the hardening-and-later migrations pins its search_path', () => {
  const files = fs.readdirSync(new URL('../../supabase/migrations/', import.meta.url)).filter((f) => f.includes('_kaistream_') && f >= '20270119120000').sort();
  let checked = 0;
  for (const f of files) {
    const sql = read('migrations/' + f);
    for (const m of sql.matchAll(/create or replace function [\s\S]*?\$\$/g)) {
      const head = m[0]; if (!/security definer/i.test(head)) continue; checked++;
      assert.match(head, /set search_path = kaistream[^$]*pg_temp/, `${f}: ${head.slice(0, 90).replace(/\n/g, ' ')}`);
    }
  }
  assert.ok(checked > 40, 'checked ' + checked);
});
test('pairing codes are generated with gen_random_bytes (not random()) and an unbiased 32-letter alphabet', () => {
  const f = fn(E, 'create_extension_pairing'); assert.match(f, /gen_random_bytes\(10\)/); assert.ok(!/\brandom\s*\(/.test(f)); assert.match(f, /% 32/);
  const alphabet = f.match(/alphabet constant text := '([A-Z2-9]+)'/)[1]; assert.equal(alphabet.length, 32); assert.equal(new Set(alphabet).size, 32); assert.ok(!/[IO01]/.test(alphabet));
  assert.match(f, /interval '10 minutes'/);
});
test('the device cap, one-time pairing and non-replay baseline are present in ext_pair', () => {
  const f = fn(E, 'ext_pair'); assert.match(f, /used_at is null and expires_at > now\(\) for update/); assert.match(f, /used_at = now\(\)/); assert.match(f, /offset 4\b/); assert.match(f, /max\(id\), 0\) into last_ev/);
});

// ---- Phase D: Kair Chat migration ----
const H = read('migrations/20270119120000_kaistream_hardening.sql'), I = read('migrations/20270119110000_kaistream_interactive.sql');
const K = read('migrations/20270119170000_kaistream_kair_chat.sql'), KDOWN = read('rollback/20270119170000_kaistream_kair_chat.rollback.sql');
test('kair chat: save_alert_style is the hardening version plus EXACTLY one new validated key', () => {
  const orig = fn(H, 'save_alert_style'), now = fn(K, 'save_alert_style');
  const added = now.split('\n').filter((l) => !orig.split('\n').includes(l));
  assert.equal(added.length, 1, 'exactly one added line: ' + added.join(' | ')); assert.match(added[0], /'message_min_minor',\s+kaistream\._clamp_num\(p, 'message_min_minor', 0, 1000000000,/);
  assert.equal(now.split('\n').filter((l) => !added.includes(l)).join('\n'), orig, 'nothing else changed');
});
test('kair chat: rollback restores the ORIGINAL save_alert_style and replay_last_alert exactly', () => {
  assert.ok(KDOWN.includes(fn(H, 'save_alert_style'))); assert.ok(KDOWN.includes(fn(I, 'replay_last_alert'))); assert.match(KDOWN, /alter function kaistream\.replay_last_alert\(\) set search_path = kaistream, pg_temp/);
  for (const o of ['hidden_at', 'overlay_last_event_at']) assert.match(KDOWN, new RegExp(`drop column if exists ${o}`));
});
test('kair chat: a hidden message can never come back through a replay (both replay functions strip its text)', () => {
  for (const f of ['replay_last_alert', 'replay_event']) { const t = fn(K, f); assert.match(t, /case when hidden_at is not null then payload \|\| '\{"message":null\}'::jsonb else payload end/, f); assert.match(t, /'\{"replay":true,"test":true\}'/, f); }
  assert.match(fn(K, 'replay_event'), /id = p_event_id and creator_id = cid and type in/, 'only the owner\'s own paid-message events can be replayed');
});
test('kair chat: only the three paid-message types are ever listed or moderated, scoped to the creator; limits are capped', () => {
  const feed = fn(K, 'kair_chat_feed'), hide = fn(K, 'kair_chat_set_hidden');
  for (const t of [feed, hide]) { assert.match(t, /'donation\.succeeded', 'youtube\.superchat', 'youtube\.supersticker'/); assert.match(t, /creator_id = cid/); assert.match(t, /my_creator_id\(\)/); }
  assert.match(feed, /least\(greatest\(coalesce\(p_limit, 50\), 1\), 100\)/); assert.match(feed, /p_source not in \('paystack', 'youtube'\)/); assert.match(hide, /if not found then raise exception 'message not found'/);
});
test('kair chat: overlay_status exposes only booleans/timestamps, never the token hash', () => {
  const t = fn(K, 'overlay_status'); assert.match(t, /overlay_token_hash is not null as url_generated/); assert.equal((t.match(/overlay_token_hash/g) || []).length, 1, 'the hash column is only used inside "is not null"');
  assert.match(t, /jsonb_build_object\('url_generated', r\.url_generated, 'last_seen', r\.overlay_last_seen, 'last_event_at', r\.overlay_last_event_at\)/);
});
test('kair chat: privileges (owner functions -> authenticated; touch_overlay_event -> service role only)', () => {
  const revoke = K.slice(K.indexOf('revoke execute on function'), K.indexOf('grant execute on function'));
  for (const f of ['kair_chat_feed', 'kair_chat_set_hidden', 'replay_event', 'overlay_status', 'touch_overlay_event']) assert.ok(revoke.includes(`kaistream.${f}(`), f + ' revoked from public/anon/authenticated');
  assert.match(K, /grant execute on function kaistream\.kair_chat_feed\(integer, bigint, text, boolean\), kaistream\.kair_chat_set_hidden\(bigint, boolean\), kaistream\.replay_event\(bigint\), kaistream\.overlay_status\(\) to authenticated;/);
  assert.match(K, /grant execute on function kaistream\.touch_overlay_event\(uuid\) to service_role;/); assert.ok(!/to authenticated;[^]*touch_overlay_event[^]*to authenticated/.test(K));
});

test('rollbacks never DROP the functions they restore (they would leave the dashboard without them)', () => {
  assert.ok(!/drop function if exists kaistream\.(save_alert_style|replay_last_alert)\b/.test(KDOWN), 'kair chat rollback');
  for (const [name] of TARGETS) assert.ok(!new RegExp(`drop function if exists kaistream\\.${name}\\(`).test(DOWN), `extension rollback must not drop ${name}`);
  // and every function the rollbacks DO drop is one that the matching migration created
  for (const f of ['touch_overlay_event', 'overlay_status', 'replay_event', 'kair_chat_set_hidden', 'kair_chat_feed']) { assert.match(KDOWN, new RegExp(`drop function if exists kaistream\\.${f}\\(`)); assert.ok(K.includes(`create or replace function kaistream.${f}(`)); }
});

// ---- Phase B audit, B-8: donation_links.suggested_amounts may not hold NULL (migration 10)
const N = read('migrations/20270119180000_kaistream_link_amounts_no_null.sql'), NDOWN = read('rollback/20270119180000_kaistream_link_amounts_no_null.rollback.sql');
const noComments = (x) => x.split('\n').filter((l) => !l.trim().startsWith('--')).join('\n');
test('link amounts migration: cleans existing rows BEFORE adding the constraint (the other order would fail on the rows it is about)', () => {
  const body = noComments(N); const upd = body.indexOf('update kaistream.donation_links'), add = body.indexOf('add constraint donation_links_suggested_no_null_chk');
  assert.ok(upd >= 0 && add > upd, 'update must come before add constraint');
  assert.match(body, /nullif\(array_remove\(suggested_amounts, null\), '\{\}'\)/, 'a list that was only nulls becomes NULL, not an empty array (the existing 1-to-8 check would reject {})');
  assert.match(body, /check \(suggested_amounts is null or cardinality\(array_remove\(suggested_amounts, null\)\) = cardinality\(suggested_amounts\)\)/);
});
test('link amounts migration: additive and declarative only (no function redefined, nothing dropped, no grants touched)', () => {
  const body = noComments(N).toLowerCase();
  for (const bad of ['create or replace function', 'drop ', 'grant ', 'revoke ', 'truncate', 'delete from']) assert.ok(!body.includes(bad), 'must not contain: ' + bad);
  assert.equal((body.match(/\bupdate kaistream\./g) || []).length, 1); assert.equal((body.match(/alter table/g) || []).length, 1);
});
test('link amounts rollback: removes exactly the constraint and nothing else', () => {
  const body = noComments(NDOWN).trim();
  assert.equal(body, 'alter table kaistream.donation_links drop constraint if exists donation_links_suggested_no_null_chk;');
});

// ---- Phase C audit, C-2 and C-6: migration 20261117 redefines claim_conversation and supporter_context with minimal changes
const ORIG = read('migrations/20270119140000_kaistream_supporter_messages.sql');
const M17 = read('migrations/20270119190000_kaistream_supporter_session_fixes.sql'), R17 = read('rollback/20270119190000_kaistream_supporter_session_fixes.rollback.sql');
const fnText = (sql, name) => { const m = sql.match(new RegExp(`create or replace function kaistream\\.${name}\\(.*?\\nend \\$\\$;\\n`, 's')); assert.ok(m, name + ' not found'); return m[0]; };
const OLD_DECL = "declare d kaistream.donations; s kaistream.supporters; cv kaistream.conversations; v_name text;\n";
const NEW_DECL = "declare d kaistream.donations; s kaistream.supporters; cv kaistream.conversations; v_name text; v_cid uuid;\n";
const OLD_EXISTS = "  if exists (select 1 from kaistream.conversation_claims where donation_id = d.id) then return jsonb_build_object('status', 'already_claimed'); end if;\n";
const OLD_UPD = "  update kaistream.supporter_sessions set last_used_at = now() where token_hash = p_token_hash and (last_used_at is null or last_used_at < now() - interval '5 minutes');\n";
test('session fixes migration: undoing exactly the intended edits gives back the original function bodies, byte for byte', () => {
  const claim = fnText(M17, 'claim_conversation'), ctx = fnText(M17, 'supporter_context');
  // reverse the three intended edits; everything else must already be identical
  const claimBack = claim.replace(NEW_DECL, OLD_DECL).replace(/  if exists \(select 1 from kaistream\.conversation_claims where donation_id = d\.id\) then\n[\s\S]*?\n    return jsonb_build_object\('status', 'already_claimed'\);\n  end if;\n/, OLD_EXISTS);
  assert.equal(claimBack, fnText(ORIG, 'claim_conversation'), 'claim_conversation differs from the original in more than the intended lines');
  const ctxBack = ctx.replace(/  -- Activity keeps a session alive[^\n]*\n  update kaistream\.supporter_sessions set last_used_at = now\(\), expires_at = greatest\(expires_at, now\(\) \+ interval '30 days'\) where [^\n]*\n/, OLD_UPD);
  assert.equal(ctxBack, fnText(ORIG, 'supporter_context'), 'supporter_context differs from the original in more than the intended line');
});
test('session fixes migration: signatures unchanged (so no second overload and the privileges survive), exactly two functions, no grants or drops', () => {
  const head = (t) => t.split('\n')[0];
  for (const n of ['claim_conversation', 'supporter_context']) assert.equal(head(fnText(M17, n)), head(fnText(ORIG, n)), n + ' signature changed');
  const body = noComments(M17).toLowerCase();
  assert.equal((body.match(/create or replace function/g) || []).length, 2);
  for (const bad of ['grant ', 'revoke ', 'drop ', 'alter table', 'truncate', 'delete from']) assert.ok(!body.includes(bad), 'must not contain: ' + bad);
});
test('session fixes migration: a repeated claim only revives a LIVE session of the supporter who claimed this donation', () => {
  const c = fnText(M17, 'claim_conversation');
  assert.match(c, /ss\.token_hash = p_token_hash and ss\.revoked_at is null and ss\.expires_at > now\(\)/);
  assert.match(c, /join kaistream\.conversation_claims|from kaistream\.conversation_claims cc/); assert.match(c, /where cc\.donation_id = d\.id/);
  assert.match(c, /return jsonb_build_object\('status', 'already_claimed'\);\n  end if;/, 'any other secret is still refused');
});
test('session fixes migration: the expiry only ever moves OUT (greatest), at most when last_used_at is refreshed', () => {
  const x = fnText(M17, 'supporter_context');
  assert.match(x, /expires_at = greatest\(expires_at, now\(\) \+ interval '30 days'\)/);
  assert.match(x, /\(last_used_at is null or last_used_at < now\(\) - interval '5 minutes'\)/);
});
// The intended edits, spelled out exactly. The reverse-transform test above proves nothing ELSE changed; this proves the edits themselves are
// exactly these (a reviewer can read the specification here and nowhere else needs to be trusted).
const EXPECT_CLAIM_BLOCK = `  if exists (select 1 from kaistream.conversation_claims where donation_id = d.id) then
    -- A repeat of the SAME claim (the answer was lost, the browser retried the request, a double tap): this exact secret is already a live
    -- session of the supporter who claimed this donation, so answer ok again and create nothing. Any other secret (another device) is refused.
    select cv2.id into v_cid
      from kaistream.conversation_claims cc
      join kaistream.supporter_sessions ss on ss.supporter_id = cc.supporter_id and ss.token_hash = p_token_hash and ss.revoked_at is null and ss.expires_at > now()
      join kaistream.conversations cv2 on cv2.supporter_id = cc.supporter_id
     where cc.donation_id = d.id;
    if v_cid is not null then return jsonb_build_object('status', 'ok', 'conversation_id', v_cid); end if;
    return jsonb_build_object('status', 'already_claimed');
  end if;
`;
const EXPECT_CTX_LINES = `  -- Activity keeps a session alive: whenever last_used_at is refreshed (at most every 5 minutes) the expiry moves out to 30 days from now. It is never shortened.
  update kaistream.supporter_sessions set last_used_at = now(), expires_at = greatest(expires_at, now() + interval '30 days') where token_hash = p_token_hash and (last_used_at is null or last_used_at < now() - interval '5 minutes');
`;
test('session fixes migration: the edited blocks are EXACTLY the specified text (not just "something that looks right")', () => {
  assert.ok(fnText(M17, 'claim_conversation').includes(EXPECT_CLAIM_BLOCK), 'the claim block differs from the specification');
  assert.ok(fnText(M17, 'claim_conversation').includes(NEW_DECL));
  assert.ok(fnText(M17, 'supporter_context').includes(EXPECT_CTX_LINES), 'the expiry lines differ from the specification');
});

test('session fixes rollback restores BOTH original function bodies exactly', () => {
  for (const n of ['claim_conversation', 'supporter_context']) assert.equal(fnText(R17, n), fnText(ORIG, n), n);
});

// ---- Phase D audit fixes: migration 20261118 (D-7, D-9, default privileges). Executed on PostgreSQL 16 when this was written; these keep it honest.
const F = read('migrations/20270119200000_kaistream_phase_d_fixes.sql'), FDOWN = read('rollback/20270119200000_kaistream_phase_d_fixes.rollback.sql');
const sigOf = (t) => t.match(/create or replace function kaistream\.\w+\(([\s\S]*?)\) returns (\w+)\n(language [^\n]*)/).slice(1, 4).map((x) => x.trim());
for (const name of ['kair_chat_feed', 'replay_event', 'replay_last_alert', 'save_alert_style']) {
  test(`phase D fixes: ${name} keeps its signature, return type, language and security settings`, () => {
    assert.deepEqual(sigOf(fn(F, name)), sigOf(fn(K, name)));
    assert.match(fn(F, name), /security definer set search_path = kaistream, pg_temp/);
  });
  test(`phase D fixes: the rollback restores ${name} EXACTLY as the Phase D migration defined it`, () => { assert.ok(FDOWN.includes(fn(K, name))); });
}
test('phase D fixes: save_alert_style is the Phase D version plus exactly one added line (Big <= Legendary)', () => {
  const a = fn(K, 'save_alert_style').split('\n'), b = fn(F, 'save_alert_style').split('\n');
  const added = b.filter((l) => !a.includes(l)), removed = a.filter((l) => !b.includes(l));
  assert.equal(added.length, 1); assert.equal(removed.length, 0);
  assert.match(added[0], /tier2_min_minor.*>.*tier3_min_minor.*raise exception/);
});
test('phase D fixes: the feed reports refunds from the donations table and still only reads the owner\'s three paid event types', () => {
  const f = fn(F, 'kair_chat_feed');
  assert.match(f, /left join kaistream\.donations d on d\.id = e\.donation_id/); assert.match(f, /'refunded', coalesce\(d\.status = 'refunded', false\)/); assert.match(f, /'refunded_minor'/);
  assert.match(f, /e\.creator_id = cid/); assert.match(f, /'donation\.succeeded', 'youtube\.superchat', 'youtube\.supersticker'/);
});
test('phase D fixes: a fully refunded donation cannot be replayed (replay_event raises, replay_last_alert skips it)', () => {
  assert.match(fn(F, 'replay_event'), /d\.status = 'refunded'\) then\s+raise exception/);
  assert.match(fn(F, 'replay_last_alert'), /not exists \(select 1 from kaistream\.donations d where d\.id = e\.donation_id and d\.status = 'refunded'\)/);
  assert.match(fn(F, 'replay_event'), /hidden_at is not null then payload \|\| '\{"message":null\}'/, 'hidden text is still stripped');
});
test('phase D fixes: KairFlow does NOT take the standalone app\'s database-wide default-privilege change, and the rollback does not restore one; nothing is dropped', () => {
  // The standalone app ran `alter default privileges for role postgres revoke execute on functions from public;` (no schema = every schema).
  // Inside the shared KairFlow database that would change every future function in every schema, so it must not be here, in code or in the rollback.
  for (const sql of [F, FDOWN]) assert.ok(!/^\s*alter default privileges/im.test(sql), 'no default-privilege statement (they are database-wide)');
  assert.match(F, /anon has no USAGE on schema kaistream/);
  assert.ok(!/drop (function|table)/i.test(F + FDOWN), 'additive: only function bodies are replaced');
  assert.ok(!/grant execute/i.test(F), 'no grant changes: replacing keeps the existing ACL');
});

// ---- Phase E audit fixes: migration 20261119 (E-1, E-2, E-5, E-6) ----
const PE = read('migrations/20270119210000_kaistream_phase_e_fixes.sql'), PEDOWN = read('rollback/20270119210000_kaistream_phase_e_fixes.rollback.sql');
test('phase E fixes: ext_poll keeps its signature and is the extension-migration version plus exactly the audited changes', () => {
  assert.deepEqual(sigOf(fn(PE, 'ext_poll')), sigOf(fn(E, 'ext_poll')));
  const a = fn(E, 'ext_poll').split('\n'), b = fn(PE, 'ext_poll').split('\n');
  const text = b.join('\n');
  assert.match(text, /created_at < now\(\) - interval '5 seconds'/, 'E-1 delivery delay');
  assert.match(text, /date_trunc\('milliseconds', paid_at\) > date_trunc\('milliseconds', p_since\)/, 'E-6 precision');
  assert.match(text, /if dons_n >= 20 then latest := dons_max; end if;/, 'E-2 baseline after a full batch');
  assert.ok(a.filter((l) => !b.includes(l)).length <= 6 && b.length - a.length <= 2, 'only the audited lines changed');
});
test('phase E fixes: the rollback restores ext_poll exactly and removes only the new function', () => {
  assert.ok(PEDOWN.includes(fn(E, 'ext_poll'))); assert.match(PEDOWN, /drop function if exists kaistream\._ext_list_conversations\(uuid, text, integer\);/); assert.ok(!/drop table/i.test(PEDOWN));
});
test('phase E fixes: the extension search never matches or returns an email, and only the service role can run it', () => {
  const f = fn(PE, '_ext_list_conversations');
  assert.ok(!/email/.test(f), 'no email anywhere in the function'); assert.ok(!/supporter_id/.test(f.replace('c.supporter_id', '')), 'no supporter id in the output');
  assert.match(f, /s\.display_name ilike pat/); assert.match(f, /c\.last_preview ilike pat/); assert.match(f, /security definer set search_path = kaistream, pg_temp/);
  assert.match(PE, /revoke execute on function kaistream\._ext_list_conversations\(uuid, text, integer\) from public, anon, authenticated;/);
  assert.match(PE, /grant execute on function kaistream\._ext_list_conversations\(uuid, text, integer\) to service_role;/);
});
test('phase E fixes: the extension store uses the email-free search; the dashboard keeps its own', () => {
  const store = fs.readFileSync(new URL('../../supabase/functions/_shared/kaistream/store.ts', import.meta.url), 'utf8');
  assert.match(store, /rpc\('_ext_list_conversations'/); assert.doesNotMatch(store, /rpc\('_creator_list_conversations', \{ p_cid: cid/);
});

// ---- The tail of the migration sequence, in ONE place. Adding a migration means adding one line here (and its rollback).
const TAIL = [
  '20270119180000_kaistream_link_amounts_no_null.sql', '20270119190000_kaistream_supporter_session_fixes.sql', '20270119200000_kaistream_phase_d_fixes.sql',
  '20270119210000_kaistream_phase_e_fixes.sql', '20270119220000_kaistream_phase_f_fixes.sql', '20270119230000_kaistream_admin_owner.sql', '20270119240000_kaistream_usd_presets.sql',
];
test('the migration sequence ends with the expected migrations, in order, each with a same-named rollback', () => {
  const files = fs.readdirSync(new URL('../../supabase/migrations/', import.meta.url)).filter((f) => f.includes('_kaistream_')).sort();
  assert.equal(files.length, 16, 'sixteen Kaistream migrations');
  assert.deepEqual(files.slice(-TAIL.length), TAIL);
  for (const f of TAIL) assert.ok(fs.existsSync(new URL(`../../supabase/rollback/${f.replace(/\.sql$/, '.rollback.sql')}`, import.meta.url)), `rollback for ${f}`);
});

// ---- Phase F audit F-3: migration 20261120 (settle_donation_success refuses needs_review)
const PF = read('migrations/20270119220000_kaistream_phase_f_fixes.sql'), PFDOWN = read('rollback/20270119220000_kaistream_phase_f_fixes.rollback.sql');
const HARD = read('migrations/20270119120000_kaistream_hardening.sql');
test('phase F fixes: settle_donation_success keeps its signature and is the hardening version plus exactly ONE added line', () => {
  const header = (src) => fn(src, 'settle_donation_success').split(/\bas \$\$/)[0].replace(/\s+/g, ' ').trim();   // name, arguments, return type, language and security settings
  assert.equal(header(PF), header(HARD));
  const a = fn(HARD, 'settle_donation_success').split('\n'), b = fn(PF, 'settle_donation_success').split('\n');
  const added = b.filter((l) => !a.includes(l)); assert.equal(added.length, 1); assert.equal(a.filter((l) => !b.includes(l)).length, 0);
  assert.match(added[0], /needs_review.*return 'mismatch'/);
});
test('phase F fixes: the guard sits after the row lock and before anything is written, and uses the value the TypeScript layer already maps to needs_review', () => {
  const f = fn(PF, 'settle_donation_success'); const guard = f.indexOf("needs_review' then return 'mismatch'");
  assert.ok(f.indexOf('for update') > -1 && f.indexOf('for update') < guard, 'after the lock'); assert.ok(guard < f.indexOf('update kaistream.donations'), 'before any write');
  assert.match(fs.readFileSync(new URL('../../supabase/functions/_shared/kaistream/settle.ts', import.meta.url), 'utf8'), /r === 'mismatch'\) \{[^}]*return 'needs_review'/);
});
test('phase F fixes: the rollback restores the hardening body exactly; no grants or drops', () => {
  assert.ok(PFDOWN.includes(fn(HARD, 'settle_donation_success'))); assert.ok(!/grant |drop /i.test(PF + PFDOWN));
});
