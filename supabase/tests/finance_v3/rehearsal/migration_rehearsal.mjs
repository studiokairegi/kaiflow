// Finance V3 Phase 7: legacy-invoice migration rehearsal on a DISPOSABLE database with SYNTHETIC V2-style data.
// This proves the staging/validation/import/reconciliation tooling and its idempotence on a realistic mix. It does NOT touch, and
// cannot prove anything about, your real V2 data: that must be rehearsed on a staging copy (see docs/finance-v3/PHASE_7_CUTOVER_RUNBOOK.md).
// Run: FIN3_E2E_DB=<prepared db> node --experimental-strip-types supabase/tests/finance_v3/rehearsal/migration_rehearsal.mjs [out.json]
import fs from "node:fs";
import * as H from "../e2e/harness.mjs";
const { sql, asUser } = H;

// deterministic PRNG (mulberry32) so the rehearsal is reproducible
let seed = 20261127; const rnd = () => { seed |= 0; seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const pick = (a) => a[Math.floor(rnd() * a.length)];
const cents = (n) => BigInt(Math.round(n * 100));
const fmt = (c) => { const neg = c < 0n; const a = neg ? -c : c; return `${neg ? "-" : ""}${a / 100n}.${String(a % 100n).padStart(2, "0")}`; };

const names = ["Acme Films", "Nairobi Pixel Co", "Zuri & Sons Ltd", "Müller Studio GmbH", "Kijani Media", "O'Brien Animation", "株式会社アニメ", "Lagos Frames", "Savanna Pictures", "Baraka Ads"];
const recs = []; const expect = { KES: 0n, USD: 0n }; let n = 0;
const iso = (d) => new Date(Date.UTC(2026, 0, 1) + d * 86400000).toISOString().slice(0, 10);
function add(r) { recs.push({ source_id: `V2-${++n}`, ...r }); }
// 180 open / partially paid
for (let i = 0; i < 180; i++) { const cur = rnd() < 0.8 ? "KES" : "USD"; const amt = cents(50 + rnd() * 90000); const paid = rnd() < 0.4 ? cents(Math.floor(rnd() * Number(amt) / 100)) : 0n;
  const d = Math.floor(rnd() * 200); add({ invoice_number: `OLD-${1000 + n}`, client_name: pick(names), currency: cur, amount: fmt(amt), amount_paid: fmt(paid), issue_date: iso(d), due_date: iso(d + 30), status: pick(["sent", "overdue", "partial"]) });
  expect[cur] += amt - paid; }
// 60 paid (historical documents, nothing posted)
for (let i = 0; i < 60; i++) { const amt = cents(100 + rnd() * 50000); const d = Math.floor(rnd() * 150); add({ invoice_number: `OLD-${1000 + n}`, client_name: pick(names), currency: "KES", amount: fmt(amt), amount_paid: fmt(amt), issue_date: iso(d), due_date: iso(d + 14), status: "paid" }); }
// 20 drafts (skipped)
for (let i = 0; i < 20; i++) add({ invoice_number: `OLD-${1000 + n}`, client_name: pick(names), currency: "KES", amount: "100.00", issue_date: iso(5), due_date: iso(35), status: "draft" });
// extreme amounts (valid)
for (const a of ["999999999.99", "0.01", "12345678.90"]) { add({ invoice_number: `OLD-${1000 + n}`, client_name: "Big Client", currency: "KES", amount: a, amount_paid: "0.00", issue_date: iso(9), due_date: iso(39), status: "sent" }); expect.KES += cents(Number(a)) === 0n ? 0n : BigInt(a.replace(".", "")); }
// invalid: symbol currency, zero, negative, missing client, bad date, overpaid
const bad = [
  { currency: "KSh", amount: "10.00" }, { currency: "$", amount: "10.00" }, { currency: "KES", amount: "0.00" }, { currency: "KES", amount: "-50.00" },
  { currency: "KES", amount: "10.00", client_name: "" }, { currency: "KES", amount: "10.00", issue_date: "31/02/2026" }, { currency: "KES", amount: "100.00", amount_paid: "250.00" }, { currency: "EUR", amount: "10.00" },
];
for (const b of bad) add({ invoice_number: `OLD-${1000 + n}`, client_name: "Bad Data Co", issue_date: iso(3), due_date: iso(33), status: "sent", ...b });
const INVALID = bad.length;
// duplicates: same invoice number as an earlier record (different source id) and an exact repeated source id
const dupNo = recs[3].invoice_number; add({ invoice_number: dupNo, client_name: recs[3].client_name, currency: "KES", amount: "77.00", issue_date: iso(2), due_date: iso(32), status: "sent" });

const org = H.setupStudio("rehearsal"); 
asUser(org.master, "fin3_update_org_profile", { p_org: org.org, p_profile: { collect_currencies: ["KES", "USD"] } });

const arNet = () => BigInt(sql(`select coalesce(sum(case l.side when 'debit' then (l.amount_native*100)::bigint else -(l.amount_native*100)::bigint end),0) from finance_v3.journal_lines l join finance_v3.accounts a on a.id=l.account_id where a.organization_id='${org.org}' and a.system_key='accounts_receivable'`));
const t0 = Date.now(); const out = { generated_with: "synthetic data, deterministic seed 20261127", records_staged: recs.length };
const ar0 = arNet();
const run = asUser(org.master, "fin3_migration_start_run", { p_org: org.org, p_cutoff_date: "2026-11-27", p_note: "phase 7 rehearsal" }); const runId = run.run_id;
for (let i = 0; i < recs.length; i += 100) asUser(org.master, "fin3_migration_stage", { p_org: org.org, p_run: runId, p_records: recs.slice(i, i + 100) });
const v = asUser(org.master, "fin3_migration_validate", { p_org: org.org, p_run: runId }); out.validation = v.counts;
const imp = asUser(org.master, "fin3_migration_import", { p_org: org.org, p_run: runId }); out.import = imp.counts ?? imp;
const rep = asUser(org.master, "fin3_migration_report", { p_org: org.org, p_run: runId }); out.report = rep;
out.ar_delta_minor = String(arNet() - ar0);
out.expected_open_minor = Object.fromEntries(Object.entries(expect).map(([k, x]) => [k, String(x)]));
out.expected_ar_kes_minor = String(expect.KES);
const t = H.ledgerTotals(org.org); out.ledger_balanced = t.debits === t.credits; out.ledger = t;
// idempotence: importing again, and staging the same records again in a new run, must not duplicate anything
const ar1 = arNet(); const inv1 = Number(sql(`select count(*) from finance_v3.receivables where organization_id='${org.org}'`));
const imp2 = asUser(org.master, "fin3_migration_import", { p_org: org.org, p_run: runId }); 
const run2 = asUser(org.master, "fin3_migration_start_run", { p_org: org.org, p_cutoff_date: "2026-11-27", p_note: "re-run" });
asUser(org.master, "fin3_migration_stage", { p_org: org.org, p_run: run2.run_id, p_records: recs.slice(0, 100) });
const v2 = asUser(org.master, "fin3_migration_validate", { p_org: org.org, p_run: run2.run_id }); let imp3; try { imp3 = asUser(org.master, "fin3_migration_import", { p_org: org.org, p_run: run2.run_id }); } catch (e) { imp3 = { error: e.pgmessage } }
out.idempotent = { ar_unchanged: arNet() === ar1, invoice_count_unchanged: Number(sql(`select count(*) from finance_v3.receivables where organization_id='${org.org}'`)) === inv1, reimport_counts: imp2.counts ?? imp2, rerun_validation: v2.counts, rerun_import: imp3.counts ?? imp3 };
out.v2_untouched = sql(`select count(*) from information_schema.tables where table_schema='public' and table_name in ('invoices','projects')`) === "0" ? "n/a: V2 tables absent in the disposable database; V2 migration files are hash-pinned (docs/finance-v3/v2-baseline.sha256)" : "see runbook";
out.elapsed_ms = Date.now() - t0;
// ---- hard assertions: independent JS expectations vs what the database reports and posted ----
const failures = []; const check = (name, ok, detail = "") => { if (!ok) failures.push(`${name} ${detail}`); };
check("validation counts", out.validation.valid === 244 && out.validation.invalid === INVALID - 1 && out.validation.skipped === 20 && out.validation.duplicate === 1, JSON.stringify(out.validation)); // EUR is a valid ISO currency, so 7 of the 8 bad rows are invalid
check("import counts", out.import.imported === 244 && out.import.invalid === INVALID - 1 && out.import.duplicate === 1, JSON.stringify(out.import));
const expectedCur = { KES: expect.KES, USD: expect.USD, EUR: 1000n };
for (const row of rep.by_currency) {
  const want = fmt(expectedCur[row.currency]);
  check(`${row.currency} legacy open total`, row.legacy_open_total === want, `${row.legacy_open_total} vs independent ${want}`);
  check(`${row.currency} imported total`, row.imported_open_total === want);
  check(`${row.currency} ledger opening total`, row.ledger_opening_total === want);
  check(`${row.currency} difference`, row.difference_legacy_vs_imported === "0.00");
}
check("every expected currency reported", ["KES", "USD", "EUR"].every((c) => rep.by_currency.some((r) => r.currency === c)));
check("ledger balanced", out.ledger_balanced);
check("idempotent", out.idempotent.ar_unchanged && out.idempotent.invoice_count_unchanged && out.idempotent.rerun_import.duplicate === 100);
out.assertions = { failures, passed: failures.length === 0 };
delete out.ar_delta_minor; delete out.expected_ar_kes_minor;   // mixed-currency native sum: not meaningful; per-currency reconciliation above is the check
fs.writeFileSync(process.argv[2] || "/tmp/rehearsal.json", JSON.stringify(out, null, 2));
console.log(JSON.stringify({ assertions: out.assertions, validation: out.validation, import: out.import, ledger_balanced: out.ledger_balanced, idempotent: out.idempotent, by_currency: rep.by_currency, elapsed_ms: out.elapsed_ms }, null, 1));

if (!out.assertions.passed) { console.error("REHEARSAL FAILED:\n" + failures.join("\n")); process.exit(1); }
