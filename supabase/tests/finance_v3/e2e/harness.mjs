// Finance V3 Phase 7 end-to-end harness.
//
// Runs the REAL Edge logic (webhook signature check, Paystack handler, email dispatcher, Resend webhook + Finance sink) against a REAL
// PostgreSQL database that already has the V3 migrations applied (see run.sh). Only the two external providers are faked:
//   * Paystack: a fake "verify" function the test controls (success / failure / timeout / wrong amount / wrong currency)
//   * Resend:   a fake "send" function the test controls (accepted / 5xx / timeout / rejected)
// Every database call goes through `psql` under the same role the production code uses (service_role for Edge code, authenticated for users).
//
// Nothing here is part of the application bundle. Requires: psql on PATH, PG* variables, FIN3_E2E_DB (a database prepared by run.sh).
import { spawnSync } from "node:child_process";
import { createHmac, randomBytes } from "node:crypto";

export const DB = process.env.FIN3_E2E_DB;
export const HAVE_DB = !!DB;

const lit = (v) => {
  if (v === null || v === undefined) return "null";
  if (typeof v === "number") { if (!Number.isFinite(v)) throw new Error("non-finite number"); return String(v); }
  if (typeof v === "boolean") return v ? "true" : "false";
  if (typeof v === "object") return `'${JSON.stringify(v).replace(/'/g, "''")}'::jsonb`;
  return `'${String(v).replace(/'/g, "''")}'`;
};

/** Runs SQL as a role (and optional user id). Returns trimmed stdout. Throws an Error carrying `.sqlstate` and `.pgmessage`. */
export function sql(statement, { role = "postgres", uid = null } = {}) {
  const pre = role === "postgres" ? "" : `set role ${role}; ${uid ? `set request.jwt.claim.sub = '${uid}';` : ""}`;
  const r = spawnSync("psql", ["-X", "-q", "-At", "-v", "ON_ERROR_STOP=1", "-v", "VERBOSITY=verbose", "-d", DB], { input: `${pre}\n${statement}`, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) {
    const m = /ERROR:\s+([0-9A-Z]{5}):\s*(.*)/.exec(r.stderr || "");
    const e = new Error(`psql failed: ${(r.stderr || "").trim().split("\n")[0]}`);
    e.sqlstate = m?.[1] ?? null; e.pgmessage = m?.[2] ?? null; throw e;
  }
  return (r.stdout || "").trim();
}
const parse = (out) => { if (out === "") return null; try { return JSON.parse(out); } catch { return out; } };

/** Named-argument RPC call: public.<name>(p_a => ..., p_b => ...). */
export function rpcSql(name, args = {}) {
  const parts = Object.entries(args).map(([k, v]) => `${k} => ${lit(v)}`);
  return `select public.${name}(${parts.join(", ")})`;
}
export const callAs = (role, uid, name, args) => parse(sql(rpcSql(name, args), { role, uid }));
export const asUser = (uid, name, args) => callAs("authenticated", uid, name, args);
export const asService = (name, args) => callAs("service_role", null, name, args);

/** Adapter in the shape the Paystack handler expects: never throws, returns { data, error }. */
export const serviceRpcDE = async (name, args) => {
  try { return { data: asService(name, args), error: null }; }
  catch (e) { return { data: null, error: { message: e.pgmessage || e.message } }; }
};
/** Adapter in the shape the email dispatcher expects: returns data, throws on error. */
export const serviceRpcThrow = async (name, args) => asService(name, args);

/** Fixtures: a studio with Finance initialised, one client, and a template invoice builder. */
export const uidOf = (tag, role) => sql(`select fin3_t.uid('${tag}','${role}')`);
export const orgOf = (tag) => sql(`select md5('fin3:${tag}:org')::uuid`);

const RUN = Date.now().toString(36);
export function setupStudio(base, { currency = "KES" } = {}) {
  const tag = `${base}-${RUN}`;   // unique per run: the suite is repeatable against a non-fresh database
  sql(`select set_config('fin3_t.suite','phase7e2e',false); select fin3_t.make_org('${tag}')`);
  const org = orgOf(tag), master = uidOf(tag, "master");
  asUser(master, "fin3_init_organization", { p_org: org, p_base_currency: currency });
  asUser(master, "fin3_update_org_profile", { p_org: org, p_profile: { studio_name: "Kairegi Studio", studio_email: "hello@studio.test", email_from_name: "Kairegi Studio", email_from_address: "billing@studio.test", collect_currencies: [currency], is_sandbox: true, payment_instructions: "Bank transfer to account 123" } });
  const client = asUser(master, "fin3_upsert_contact", { p_org: org, p_contact: { kind: "client", name: "Acme Films", email: "pay@acme.test" } });
  return { tag, org, master, client: client.id };
}

let seq = 0;
/** Creates, approves and issues an invoice. Returns the issued invoice row. */
export function issueInvoice(s, { unitPrice = "1000.00", quantity = "1", taxRate = null } = {}) {
  const key = `e2e-${s.tag}-${++seq}-${Date.now()}`;
  const line = { description: "Animation", quantity, unit_price: unitPrice, ...(taxRate ? { tax_rate: taxRate } : {}) };
  const d = asUser(s.master, "fin3_save_invoice_draft", { p_org: s.org, p_key: key, p_invoice: null, p_client: s.client, p_currency: "KES", p_issue_date: null, p_due_date: null, p_terms_days: null, p_notes: null, p_po: null, p_project: null, p_lines: [line] });
  try { asUser(s.master, "fin3_approve_invoice", { p_org: s.org, p_invoice: d.id }); } catch (e) { if (e.sqlstate !== "V3017" && !/approv/i.test(e.message)) throw e; }
  return asUser(s.master, "fin3_issue_invoice", { p_org: s.org, p_invoice: d.id });
}

export const count = (q) => Number(sql(q));
export const ledgerTotals = (org) => JSON.parse(sql(`select json_build_object('entries', (select count(*) from finance_v3.journal_entries where organization_id='${org}'), 'debits', coalesce((select sum(l.amount_native) from finance_v3.journal_lines l join finance_v3.journal_entries e on e.id=l.entry_id where e.organization_id='${org}' and l.side='debit'),0), 'credits', coalesce((select sum(l.amount_native) from finance_v3.journal_lines l join finance_v3.journal_entries e on e.id=l.entry_id where e.organization_id='${org}' and l.side='credit'),0))`));

// ---- Paystack: signed webhook request -----------------------------------------------------------------------------------------------
// A throw-away key generated per run: nothing key-shaped is committed to the repository.
export const PAYSTACK_TEST_KEY = ["sk", "test", randomBytes(16).toString("hex")].join("_");
export const hmac512 = (key, body) => createHmac("sha512", key).update(body).digest("hex");
export function paystackEvent({ event = "charge.success", reference, amount, currency = "KES", id = 4242001, status = "success", domain = "test", extra = {} }) {
  return JSON.stringify({ event, data: { id, reference, amount, currency, status, domain, fees: 250, channel: "card", paid_at: new Date().toISOString(), ...extra } });
}
export const signedPaystackRequest = (rawBody, key = PAYSTACK_TEST_KEY, tamper = false) =>
  ({ rawBody, signature: hmac512(key, tamper ? rawBody + " " : rawBody) });

// ---- Resend: Svix-signed webhook request -------------------------------------------------------------------------------------------
export const SVIX_SECRET_BYTES = Buffer.alloc(24, 7);
export const SVIX_SECRET = "whsec_" + SVIX_SECRET_BYTES.toString("base64");
export function svixRequest(body, id, { tamper = false, ageSeconds = 0 } = {}) {
  const ts = Math.floor(Date.now() / 1000) - ageSeconds;
  const mac = createHmac("sha256", SVIX_SECRET_BYTES).update(`${id}.${ts}.${tamper ? body + " " : body}`).digest("base64");
  return new Request("https://webhook.test/resend", { method: "POST", body, headers: { "svix-id": id, "svix-timestamp": String(ts), "svix-signature": `v1,${mac}` } });
}
