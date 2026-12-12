import { fileURLToPath } from 'node:url';
// Static model of the database, built by reading supabase/migrations/*.sql in order.
// Purpose: Phase F contract checks that need no running Postgres (every rpc() call matches a real function and its parameter
// names; every selected column exists; the EXECUTE privilege matrix is replayed exactly like Postgres would).
// It is a deliberately small parser for THIS project's SQL style. If a migration uses syntax it does not understand
// it throws, rather than silently modelling the wrong thing.
import fs from 'node:fs';
import path from 'node:path';

export const MIGRATIONS_DIR = new URL('../../../supabase/migrations/', import.meta.url);
const HARDENING = '20270119120000_kaistream_hardening.sql';

const TYPE_ALIASES = { int: 'integer', int4: 'integer', int8: 'bigint', bool: 'boolean', timestamptz: 'timestamptz' };
export const normType = (t) => {
  let x = t.trim().toLowerCase().replace(/\s+/g, ' ');
  x = x.replace(/^kaistream\./, '');
  const arr = x.endsWith('[]') ? '[]' : '';
  if (arr) x = x.slice(0, -2);
  return (TYPE_ALIASES[x] ?? x) + arr;
};

// split on commas that are not inside parentheses
export function splitTopLevel(s) {
  const out = []; let depth = 0, cur = '', q = false;
  for (const ch of s) {
    if (ch === "'") q = !q;
    if (!q) { if (ch === '(') depth++; else if (ch === ')') depth--; }
    if (ch === ',' && depth === 0 && !q) { out.push(cur); cur = ''; } else cur += ch;
  }
  if (cur.trim()) out.push(cur);
  return out.map((x) => x.trim()).filter(Boolean);
}

// text between the "(" at index `open` and its matching ")"
function balanced(src, open) {
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    if (src[i] === '(') depth++;
    else if (src[i] === ')') { depth--; if (depth === 0) return [src.slice(open + 1, i), i]; }
  }
  throw new Error('unbalanced parentheses');
}

// strip -- comments (outside of $$ bodies this is safe for this codebase: no '--' appears inside string literals)
const stripComments = (sql) => sql.split('\n').map((l) => { const i = l.indexOf('--'); return i >= 0 && !/'[^']*--[^']*'/.test(l) ? l.slice(0, i) : l; }).join('\n');

export function loadMigrations() {
  const dir = new URL(MIGRATIONS_DIR);
  return fs.readdirSync(dir).filter((f) => f.endsWith('.sql') && f.includes('_kaistream_')).sort().map((f) => ({ file: f, sql: fs.readFileSync(path.join(fileURLToPath(dir), f), 'utf8') }));
}

export function buildModel() {
  const tables = new Map();      // name -> { columns: Map(name -> type), rls: bool }
  const functions = new Map();   // key "name(type,type)" -> { name, params:[{name,type,hasDefault}], returns, acl:Set }
  const column = (t, c, type) => { tables.get(t).columns.set(c, type); };

  for (const { file, sql: raw } of loadMigrations()) {
    const sql = stripComments(raw);
    const afterHardening = file >= HARDENING;

    // ---- tables
    for (const m of sql.matchAll(/create table (?:if not exists )?kaistream\.(\w+) \(/g)) {
      const [body] = balanced(sql, m.index + m[0].length - 1);
      const t = m[1]; tables.set(t, { columns: new Map(), rls: false });
      for (const part of splitTopLevel(body)) {
        if (/^(primary key|unique|constraint|check|foreign key)\b/i.test(part)) continue;
        const cm = part.match(/^(\w+)\s+([a-z_]+(?:\(\d+\))?(?:\[\])?)/i);
        if (!cm) throw new Error(`cannot parse column in ${t}: ${part.slice(0, 60)}`);
        column(t, cm[1], cm[2].toLowerCase());
      }
    }
    for (const m of sql.matchAll(/alter table kaistream\.(\w+) add column (?:if not exists )?(\w+) ([a-z_]+(?:\[\])?)/gi)) {
      if (!tables.has(m[1])) throw new Error('alter of unknown table ' + m[1]);
      column(m[1], m[2], m[3].toLowerCase());
    }
    for (const m of sql.matchAll(/alter table kaistream\.(\w+) enable row level security/g)) tables.get(m[1]).rls = true;

    // ---- functions (create or replace keeps the existing ACL, exactly like Postgres)
    for (const m of sql.matchAll(/create or replace function kaistream\.(\w+)\(/g)) {
      const open = m.index + m[0].length - 1;
      const [paramText, close] = balanced(sql, open);
      const params = paramText.trim() === '' ? [] : splitTopLevel(paramText).map((p) => {
        const hasDefault = /\sdefault\s/i.test(p);
        const head = hasDefault ? p.split(/\sdefault\s/i)[0] : p;
        const mm = head.trim().match(/^(\w+)\s+(.+)$/);
        if (!mm) throw new Error(`cannot parse parameter "${p}" of ${m[1]}`);
        return { name: mm[1], type: normType(mm[2]), hasDefault };
      });
      const key = `${m[1]}(${params.map((p) => p.type).join(',')})`;
      const returns = sql.slice(close + 1, close + 200).match(/^\s*returns\s+([^\n]+?)\s*(?:\n|$)/i)?.[1] ?? '';
      const existing = functions.get(key);
      const acl = existing ? existing.acl : new Set(['public', 'anon', 'authenticated', 'service_role'])   // Postgres: a new function is executable by PUBLIC until a migration revokes it (KairFlow cannot take the database-wide default revoke);
      functions.set(key, { name: m[1], params, returns, acl });
    }

    // ---- EXECUTE grants/revokes, replayed in file order
    const roles = (s) => s.split(',').map((x) => x.trim()).filter(Boolean);
    const sigToKey = (sig) => {
      const mm = sig.trim().match(/^kaistream\.(\w+)\((.*)\)$/s);
      if (!mm) throw new Error('cannot parse signature ' + sig);
      const types = mm[2].trim() === '' ? [] : splitTopLevel(mm[2]).map((x) => normType(x));
      return `${mm[1]}(${types.join(',')})`;
    };
    for (const m of sql.matchAll(/\b(grant|revoke) execute on (all functions in schema kaistream|function\b[\s\S]*?)\s+(to|from)\s+([a-z_, ]+);/gi)) {
      const [, verb, target, , who] = m;
      const rs = roles(who);
      const keys = /^all functions/i.test(target) ? [...functions.keys()] : splitTopLevel(target.replace(/^function\s+/i, '')).map(sigToKey);
      for (const k of keys) {
        const f = functions.get(k);
        if (!f) throw new Error(`${file}: ${verb} on unknown function ${k}`);
        for (const r of rs) { if (verb.toLowerCase() === 'grant') f.acl.add(r); else f.acl.delete(r); }
      }
    }
  }
  return { tables, functions };
}

// Effective EXECUTE: a role has it if granted directly or via PUBLIC.
export const canExecute = (f, role) => f.acl.has(role) || f.acl.has('public');
export const byName = (model, name) => [...model.functions.values()].filter((f) => f.name === name);
