// Finance V3 Phase 7: end-to-end workflows 1-5 plus webhook/security cases, using the REAL Edge logic against REAL PostgreSQL.
// Run:  FIN3_E2E_DB=<prepared db> node --experimental-strip-types --test supabase/tests/finance_v3/e2e/phase7.e2e.mjs
// (run.sh does this). Only Paystack's verify call and Resend's send call are fakes.
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { identifyWebhookEnvironment, webhookEventKey } from "../../../functions/_shared/paystack_core.ts";
import { handleFinanceV3PaystackEvent } from "../../../functions/_shared/finance_v3_paystack.ts";
import { dispatchDue } from "../../../functions/_shared/finance_v3_email_service.ts";
import { handleWebhook } from "../../../functions/_shared/email_resend_logic.ts";
import { makeFinanceEmailSink } from "../../../functions/_shared/finance_email_sink.ts";
import * as H from "./harness.mjs";

const RUNID = Date.now().toString(36);
const { sql, asUser, asService, count, serviceRpcDE, serviceRpcThrow } = H;
if (!H.HAVE_DB) throw new Error("FIN3_E2E_DB is not set: run through run.sh (these tests need a real PostgreSQL)");

// ---- provider fakes ----------------------------------------------------------------------------------------------------------------
const ring = { test: H.PAYSTACK_TEST_KEY, invalid: false };
const sha = (s) => createHash("sha256").update(s).digest("hex");

/** Delivers one Paystack webhook through the same steps as paystack-webhook/index.ts. `verify` is the fake Paystack verify API. */
async function paystackWebhook(raw, signature, verify) {
  const authn = await identifyWebhookEnvironment(ring, raw, signature);
  if (!authn) return { status: 401 };
  const parsed = JSON.parse(raw);
  const key = `${authn.environment}:${await webhookEventKey(raw, parsed)}`;
  const reference = String(parsed?.data?.reference || "") || null;
  return await handleFinanceV3PaystackEvent({
    rpc: serviceRpcDE, verify, environment: authn.environment, eventKey: key, event: String(parsed.event), reference, parsed,
    handled: ["charge.success", "refund.processed", "refund.failed", "refund.pending", "refund.processing"].includes(parsed.event),
  });
}
/** Fake Paystack verify: answers with what a real transaction would look like. */
const txnIds = new Map(); let txnSeq = 50000000 + (Date.now() % 1000000);
const txnId = (ref) => { if (!txnIds.has(ref)) txnIds.set(ref, ++txnSeq); return txnIds.get(ref); };
const verifyOk = (o) => async (ref) => ({ ok: true, httpStatus: 200, body: { status: true, data: { id: txnId(ref), reference: ref, status: "success", domain: "test", amount: o.amount, currency: o.currency ?? "KES", fees: 250, channel: "card", paid_at: new Date().toISOString() } } });
const verifyDown = async () => ({ ok: false, httpStatus: 0, body: null, networkError: "timeout" });

/** Opens a payment attempt for an invoice (what the public pay page does) and returns the reference and amount. */
function openIntent(s, invoiceId, amount = null) {
  const l = asUser(s.master, "fin3_create_payment_link", { p_org: s.org, p_invoice: invoiceId, p_link_kind: "pay", p_amount: amount, p_expires_days: 30 });
  const i = asService("fin3svc_prepare_intent", { p_token_hash: sha(l.token), p_environment: "test" });
  return { reference: i.reference, minor: Number(i.charge_amount_minor), intent: i };
}
let evId = 9000000 + (Date.now() % 100000) * 10;
const pay = (ref, minor, over = {}) => { const raw = H.paystackEvent({ reference: ref, amount: minor, id: ++evId, ...over }); return { raw, sig: H.hmac512(H.PAYSTACK_TEST_KEY, raw).toString() }; };

/** One dispatcher pass with a controllable Resend. */
async function dispatch(send) { return await dispatchDue({ rpc: serviceRpcThrow, send, linkBase: "https://pay.studio.test/f", log: () => {} }, { limit: 20 }); }
const resendOk = (calls = []) => async (payload, key) => { calls.push({ payload, key }); return { ok: true, id: `re_${calls.length}_${key.slice(-6)}` }; };
const resendDown = async () => ({ ok: false, unknown: false, retryable: true, status: 503, message: "Resend unavailable" });
const resendTimeout = async () => ({ ok: false, unknown: true, retryable: true, status: 0, message: "timeout" });

const invoiceRow = (s, id) => asUser(s.master, "fin3_get_invoice", { p_org: s.org, p_invoice: id });
const msgs = (org, where = "true") => JSON.parse(sql(`select coalesce(json_agg(m order by created_at),'[]') from (select id, email_type, status, attempt_count, provider_message_id, created_at from finance_v3.email_messages where organization_id='${org}' and ${where}) m`));
const payments = (org) => count(`select count(*) from finance_v3.payments where organization_id='${org}' and provider_reference is not null`);
const settledEntries = (ref) => count(`select count(*) from finance_v3.journal_entries e join finance_v3.payments p on p.ledger_entry_id = e.id where p.provider_reference='${ref}'`);

// ======================================================================================================================================
test("Workflow 1: full invoice payment, link, email, verified webhook, ledger, receipt, receipt email, history", async () => {
  const s = H.setupStudio("w1"); const inv = H.issueInvoice(s, { unitPrice: "1000.00" });
  const before = H.ledgerTotals(s.org);
  const { reference, minor } = openIntent(s, inv.id);
  assert.equal(minor, 100000);
  assert.match(reference, /^KRL3-T-/);

  // invoice email through Resend (fake)
  asUser(s.master, "fin3_queue_invoice_email", { p_org: s.org, p_invoice: inv.id, p_recipient: null, p_options: {} });
  const sent = []; await dispatch(resendOk(sent));
  assert.equal(msgs(s.org)[0].status, "sent"); const mine = sent.find((c) => c.payload.to[0] === "pay@acme.test"); assert.ok(mine); sent.length = 0; sent.push(mine);
  assert.ok(sent[0].payload.attachments?.length >= 1, "invoice PDF attached");
  assert.equal(sent[0].payload.tags[0].name, "kf_finance_message_id");

  // verified payment
  const e = pay(reference, minor);
  const r = await paystackWebhook(e.raw, e.sig, verifyOk({ amount: minor }));
  assert.equal(r.status, 200, JSON.stringify(r)); assert.equal(r.body.outcome, "recorded");
  const after = invoiceRow(s, inv.id);
  assert.equal(after.status, "paid"); assert.equal(Number(after.outstanding), 0);
  assert.equal(payments(s.org), 1); assert.equal(settledEntries(reference), 1);
  const t = H.ledgerTotals(s.org); assert.equal(t.debits, t.credits, "ledger stays balanced"); assert.ok(t.entries > before.entries);

  // receipt + receipt email
  const receipts = asUser(s.master, "fin3_list_receipts", { p_org: s.org, p_invoice: inv.id, p_limit: 10, p_offset: 0 });
  const list = receipts.items;
  assert.equal(list.length, 1);
  asUser(s.master, "fin3_queue_receipt_email", { p_org: s.org, p_receipt: list[0].id });
  const sent2 = []; await dispatch(resendOk(sent2));
  assert.equal(msgs(s.org, "email_type like '%receipt%'")[0].status, "sent");
  assert.ok(sent2.find((c) => c.payload.attachments?.length >= 1), "receipt PDF attached");

  // delivery webhook (Svix-signed) updates the tracked status
  const m = msgs(s.org, "email_type like '%invoice%'")[0];
  const body = JSON.stringify({ type: "email.delivered", created_at: new Date().toISOString(), data: { email_id: m.provider_message_id, tags: { kf_finance_message_id: m.id }, to: ["pay@acme.test"] } });
  const res = await handleWebhook(H.svixRequest(body, `evt_w1_1_${RUNID}`), { env: (k) => ({ RESEND_WEBHOOK_SECRET: H.SVIX_SECRET, RESEND_API_KEY: "k" }[k]), fetch, now: () => Date.now(),
    store: { providerEnabled: async () => false, getProviderRegistryRow: async () => ({ provider_key: "resend", adapter_key: "resend", enabled: false, display_name: "Resend", capabilities: {} }), applyFinanceDeliveryEvent: makeFinanceEmailSink({ rpc: serviceRpcDE }) } });
  assert.equal(res.status, 200);
  assert.equal(msgs(s.org, `id='${m.id}'`)[0].status, "delivered");

  const hist = asUser(s.master, "fin3_list_invoice_communications", { p_org: s.org, p_invoice: inv.id, p_before: null, p_limit: 50 });
  assert.ok(JSON.stringify(hist).includes("delivered"), "communication history shows the delivery");
});

test("Workflow 2: partial payments then final payment, receipts, balances", async () => {
  const s = H.setupStudio("w2"); const inv = H.issueInvoice(s, { unitPrice: "1000.00" });
  const a = openIntent(s, inv.id, "400.00");
  assert.equal(a.minor, 40000);
  let e = pay(a.reference, a.minor, {});
  { const r = await paystackWebhook(e.raw, e.sig, verifyOk({ amount: a.minor })); assert.equal(r.body.outcome, "recorded", JSON.stringify(r)); }
  let row = invoiceRow(s, inv.id);
  assert.notEqual(row.status, "paid"); assert.equal(Number(row.outstanding), 600);

  const b = openIntent(s, inv.id);           // remaining balance
  assert.equal(b.minor, 60000); assert.notEqual(b.reference, a.reference);
  e = pay(b.reference, b.minor, {});
  assert.equal((await paystackWebhook(e.raw, e.sig, verifyOk({ amount: b.minor }))).body.outcome, "recorded");
  row = invoiceRow(s, inv.id);
  assert.equal(row.status, "paid"); assert.equal(Number(row.outstanding), 0);
  assert.equal(payments(s.org), 2);
  const rc = asUser(s.master, "fin3_list_receipts", { p_org: s.org, p_invoice: inv.id, p_limit: 10, p_offset: 0 });
  assert.equal(rc.items.length, 2, "one receipt per payment");
  const t = H.ledgerTotals(s.org); assert.equal(t.debits, t.credits);
});

test("Workflow 3: Resend failure leaves the invoice valid and untouched; retry succeeds", async () => {
  const s = H.setupStudio("w3"); const inv = H.issueInvoice(s);
  const ledger0 = H.ledgerTotals(s.org);
  asUser(s.master, "fin3_queue_invoice_email", { p_org: s.org, p_invoice: inv.id, p_recipient: null, p_options: {} });
  await dispatch(resendDown); assert.equal(msgs(s.org)[0].attempt_count, 1);
  assert.equal(invoiceRow(s, inv.id).status, "issued");
  assert.deepEqual(H.ledgerTotals(s.org), ledger0, "an email failure never changes the ledger");
  assert.notEqual(msgs(s.org)[0].status, "sent");
  // service restored; make the retry due and dispatch again
  sql(`update finance_v3.email_messages set next_attempt_at = now() - interval '1 minute' where organization_id='${s.org}'`);
  const calls = []; await dispatch(resendOk(calls));
  assert.equal(msgs(s.org)[0].status, "sent", JSON.stringify(msgs(s.org)));
  assert.equal(msgs(s.org)[0].attempt_count, 2);
  assert.equal(msgs(s.org)[0].status, "sent");
  assert.equal(count(`select count(*) from finance_v3.email_messages where organization_id='${s.org}'`), 1, "the retry reuses the same message");
});

test("Workflow 4: the same successful webhook delivered 5 times records one payment, one posting, one reduction", async () => {
  const s = H.setupStudio("w4"); const inv = H.issueInvoice(s, { unitPrice: "500.00" });
  const { reference, minor } = openIntent(s, inv.id);
  const e = pay(reference, minor);
  const outs = [];
  for (let i = 0; i < 5; i++) outs.push(await paystackWebhook(e.raw, e.sig, verifyOk({ amount: minor })));
  assert.ok(outs.every((o) => o.status === 200));
  assert.equal(outs[0].body.outcome, "recorded"); assert.ok(outs.slice(1).every((o) => o.body.duplicate === true));
  assert.equal(payments(s.org), 1); assert.equal(settledEntries(reference), 1);
  assert.equal(Number(invoiceRow(s, inv.id).outstanding), 0);
  // a re-signed event with a NEW event id for the same transaction must also settle only once
  const e2 = pay(reference, minor);
  const o2 = await paystackWebhook(e2.raw, e2.sig, verifyOk({ amount: minor }));
  assert.equal(o2.status, 200); assert.notEqual(o2.body.outcome, "recorded");
  assert.equal(payments(s.org), 1); assert.equal(settledEntries(reference), 1);
  // receipts: one
  const rc = asUser(s.master, "fin3_list_receipts", { p_org: s.org, p_invoice: inv.id, p_limit: 10, p_offset: 0 });
  assert.equal(rc.items.length, 1);
});

test("Workflow 5: payment recorded, receipt email fails, receipt retried and delivered; payment untouched", async () => {
  const s = H.setupStudio("w5"); const inv = H.issueInvoice(s);
  const { reference, minor } = openIntent(s, inv.id);
  const e = pay(reference, minor); await paystackWebhook(e.raw, e.sig, verifyOk({ amount: minor }));
  const rc = asUser(s.master, "fin3_list_receipts", { p_org: s.org, p_invoice: inv.id, p_limit: 10, p_offset: 0 });
  const rid = rc.items[0].id;
  const ledger0 = H.ledgerTotals(s.org);
  asUser(s.master, "fin3_queue_receipt_email", { p_org: s.org, p_receipt: rid });
  await dispatch(resendDown); assert.equal(msgs(s.org)[0].attempt_count, 1);
  assert.equal(payments(s.org), 1); assert.equal(invoiceRow(s, inv.id).status, "paid"); assert.deepEqual(H.ledgerTotals(s.org), ledger0);
  sql(`update finance_v3.email_messages set next_attempt_at = now() - interval '1 minute' where organization_id='${s.org}'`);
  await dispatch(resendOk()); assert.equal(msgs(s.org)[0].status, "sent");
  // queueing the same receipt again must not create a second message
  asUser(s.master, "fin3_queue_receipt_email", { p_org: s.org, p_receipt: rid });
  assert.equal(count(`select count(*) from finance_v3.email_messages where organization_id='${s.org}' and email_type like '%receipt%'`), 1);
});

// ---- Paystack audit list (C) ----------------------------------------------------------------------------------------------------------
test("Paystack: invalid signature, tampered body, wrong key -> 401 and nothing recorded", async () => {
  const s = H.setupStudio("ps1"); const inv = H.issueInvoice(s); const { reference, minor } = openIntent(s, inv.id);
  const raw = H.paystackEvent({ reference, amount: minor });
  assert.equal((await paystackWebhook(raw, "00".repeat(64), verifyOk({ amount: minor }))).status, 401);
  assert.equal((await paystackWebhook(raw + " ", H.hmac512(H.PAYSTACK_TEST_KEY, raw), verifyOk({ amount: minor }))).status, 401, "body changed after signing");
  assert.equal((await paystackWebhook(raw, H.hmac512(["sk", "test", "someOtherKey"].join("_") + "0000000000", raw), verifyOk({ amount: minor }))).status, 401);
  assert.equal((await paystackWebhook(raw, null, verifyOk({ amount: minor }))).status, 401);
  assert.equal(payments(s.org), 0); assert.equal(count(`select count(*) from finance_v3.provider_events where provider_reference='${reference}'`), 0);
});

test("Paystack: wrong amount and wrong currency go to review; no payment, no posting", async () => {
  const s = H.setupStudio("ps2"); const inv = H.issueInvoice(s); const { reference, minor } = openIntent(s, inv.id);
  const e = pay(reference, minor);
  let r = await paystackWebhook(e.raw, e.sig, verifyOk({ amount: minor - 100 }));
  assert.equal(r.body.outcome, "needs_review"); assert.equal(payments(s.org), 0);
  const s2 = H.setupStudio("ps3"); const inv2 = H.issueInvoice(s2); const i2 = openIntent(s2, inv2.id);
  const e2 = pay(i2.reference, i2.minor, {});
  r = await paystackWebhook(e2.raw, e2.sig, verifyOk({ amount: i2.minor, currency: "USD" }));
  assert.equal(r.body.outcome, "needs_review"); assert.equal(payments(s2.org), 0);
  assert.equal(invoiceRow(s2, inv2.id).status, "issued");
});

test("Paystack: forged amount in the event body is ignored in favour of the verified amount", async () => {
  const s = H.setupStudio("ps4"); const inv = H.issueInvoice(s); const { reference, minor } = openIntent(s, inv.id);
  const e = pay(reference, 1);    // body claims 1 cent
  const r = await paystackWebhook(e.raw, e.sig, verifyOk({ amount: minor }));
  assert.equal(r.body.outcome, "recorded"); assert.equal(invoiceRow(s, inv.id).status, "paid");
});

test("Paystack: verification timeout is retryable; the retry settles exactly once", async () => {
  const s = H.setupStudio("ps5"); const inv = H.issueInvoice(s); const { reference, minor } = openIntent(s, inv.id);
  const e = pay(reference, minor);
  const r1 = await paystackWebhook(e.raw, e.sig, verifyDown); assert.equal(r1.status, 500);
  assert.equal(payments(s.org), 0);
  assert.equal(count(`select count(*) from finance_v3.provider_events where provider_reference='${reference}' and status='failed'`), 1);
  const r2 = await paystackWebhook(e.raw, e.sig, verifyOk({ amount: minor })); assert.equal(r2.status, 200); assert.equal(r2.body.outcome, "recorded");
  const r3 = await paystackWebhook(e.raw, e.sig, verifyOk({ amount: minor })); assert.equal(r3.body.duplicate, true);
  assert.equal(payments(s.org), 1); assert.equal(settledEntries(reference), 1);
});

test("Paystack: failed and pending transactions never settle; unknown or missing-invoice reference is ignored", async () => {
  const s = H.setupStudio("ps6"); const inv = H.issueInvoice(s); const { reference, minor } = openIntent(s, inv.id);
  const failed = async () => ({ ok: true, httpStatus: 200, body: { status: true, data: { id: 1, reference, status: "failed", domain: "test", amount: minor, currency: "KES" } } });
  const pending = async () => ({ ok: true, httpStatus: 200, body: { status: true, data: { id: 1, reference, status: "ongoing", domain: "test", amount: minor, currency: "KES" } } });
  let e = pay(reference, minor, {}); assert.equal((await paystackWebhook(e.raw, e.sig, failed)).status, 200);
  e = pay(reference, minor, {}); assert.equal((await paystackWebhook(e.raw, e.sig, pending)).status, 200);
  assert.equal(payments(s.org), 0); assert.equal(invoiceRow(s, inv.id).status, "issued");
  const ghost = "KRL3-T-AAAAAAAAAAAA-AAAA";
  e = pay(ghost, 5000, {}); const r = await paystackWebhook(e.raw, e.sig, verifyOk({ amount: 5000 }));
  assert.equal(r.status, 200); assert.equal(count(`select count(*) from finance_v3.payments where provider_reference='${ghost}'`), 0);
});

test("Paystack: refund processed after payment is applied once; concurrent notifications settle once", async () => {
  const s = H.setupStudio("ps7"); const inv = H.issueInvoice(s, { unitPrice: "800.00" }); const { reference, minor } = openIntent(s, inv.id);
  // 6 identical notifications racing (each spawns its own psql session)
  const e = pay(reference, minor);
  const outs = await Promise.all(Array.from({ length: 6 }, () => paystackWebhook(e.raw, e.sig, verifyOk({ amount: minor }))));
  assert.ok(outs.every((o) => o.status === 200), JSON.stringify(outs));
  assert.equal(outs.filter((o) => o.body.outcome === "recorded").length, 1);
  assert.equal(payments(s.org), 1); assert.equal(settledEntries(reference), 1);
  // refund event
  const rraw = JSON.stringify({ event: "refund.processed", data: { id: 880001, refund_reference: "rf_1", reference, amount: 30000, currency: "KES", status: "processed", domain: "test" } });
  const rs = H.hmac512(H.PAYSTACK_TEST_KEY, rraw);
  const r1 = await paystackWebhook(rraw, rs, verifyOk({ amount: minor })); assert.equal(r1.status, 200);
  const r2 = await paystackWebhook(rraw, rs, verifyOk({ amount: minor })); assert.equal(r2.body.duplicate, true);
  const t = H.ledgerTotals(s.org); assert.equal(t.debits, t.credits);
});

// ---- Resend audit list (B) --------------------------------------------------------------------------------------------------------------
const hook = (extra = {}) => ({ env: (k) => ({ RESEND_WEBHOOK_SECRET: H.SVIX_SECRET, RESEND_API_KEY: "k" }[k]), fetch, now: () => Date.now(),
  store: { providerEnabled: async () => false, getProviderRegistryRow: async () => ({ provider_key: "resend", adapter_key: "resend", enabled: false, display_name: "Resend", capabilities: {} }), applyFinanceDeliveryEvent: makeFinanceEmailSink({ rpc: serviceRpcDE }), ...extra } });
const evt = (type, m, extra = {}) => JSON.stringify({ type, created_at: new Date().toISOString(), data: { email_id: m.provider_message_id, tags: { kf_finance_message_id: m.id }, to: ["pay@acme.test"], ...extra } });

test("Resend: bounce, repeated delivery webhook, bad/old signature, cross-organization isolation", async () => {
  const s = H.setupStudio("rs1"); const inv = H.issueInvoice(s);
  asUser(s.master, "fin3_queue_invoice_email", { p_org: s.org, p_invoice: inv.id, p_recipient: null, p_options: {} });
  await dispatch(resendOk()); const m = msgs(s.org)[0];
  const b = evt("email.bounced", m, { bounce: { type: "Permanent" } });
  assert.equal((await handleWebhook(H.svixRequest(b, `evt_rs1_a_${RUNID}`, { tamper: true }), hook())).status, 401);
  assert.equal((await handleWebhook(H.svixRequest(b, `evt_rs1_a_${RUNID}`, { ageSeconds: 4000 }), hook())).status, 401, "stale timestamp refused");
  assert.equal(msgs(s.org, `id='${m.id}'`)[0].status, "sent", "a rejected webhook changes nothing");
  assert.equal((await handleWebhook(H.svixRequest(b, `evt_rs1_a_${RUNID}`), hook())).status, 200);
  const st1 = msgs(s.org, `id='${m.id}'`)[0].status; assert.match(st1, /bounce/);
  const ev1 = count(`select count(*) from finance_v3.email_events where provider_event_id='evt_rs1_a_${RUNID}'`);
  await handleWebhook(H.svixRequest(b, `evt_rs1_a_${RUNID}`), hook()); await handleWebhook(H.svixRequest(b, `evt_rs1_a_${RUNID}`), hook());
  assert.equal(count(`select count(*) from finance_v3.email_events where provider_event_id='evt_rs1_a_${RUNID}'`), ev1, "a repeated event is not stored twice");
  // a late "delivered" must not move a bounced message backwards
  await handleWebhook(H.svixRequest(evt("email.delivered", m), `evt_rs1_b_${RUNID}`), hook());
  assert.match(msgs(s.org, `id='${m.id}'`)[0].status, /bounce/);
  // another studio cannot read this message through the API
  const other = H.setupStudio("rs2");
  assert.throws(() => asUser(other.master, "fin3_list_invoice_communications", { p_org: s.org, p_invoice: inv.id, p_before: null, p_limit: 10 }), (e) => !!e.sqlstate);
  assert.throws(() => asUser(other.master, "fin3_retry_email", { p_org: s.org, p_message: m.id }), (e) => !!e.sqlstate);
});

test("Resend: ambiguous timeout is never answered with a new idempotency key", async () => {
  const s = H.setupStudio("rs3"); const inv = H.issueInvoice(s);
  asUser(s.master, "fin3_queue_invoice_email", { p_org: s.org, p_invoice: inv.id, p_recipient: null, p_options: {} });
  const mine = (p) => (p.tags || []).some((t) => t.name === "kf_finance_message_id" && t.value === msgs(s.org)[0].id);
  const keys = [];
  const seen = async (p, k) => { if (mine(p)) keys.push(k); return await resendTimeout(); };
  await dispatch(seen); assert.equal(msgs(s.org)[0].attempt_count, 1);
  sql(`update finance_v3.email_messages set next_attempt_at = now() - interval '1 minute' where organization_id='${s.org}'`);
  await dispatch(async (p, k) => { if (mine(p)) keys.push(k); return { ok: true, id: "re_late" }; });
  assert.ok(keys.length >= 1 && new Set(keys).size === 1, `same key on every attempt: ${keys}`);
});

test("Security: unauthorized users cannot send, retry or read Finance email; clients and outsiders are refused", async () => {
  const s = H.setupStudio("sec1"); const inv = H.issueInvoice(s);
  for (const who of ["staff", "freelancer", "client", "outsider", "suspended"]) {
    const uid = H.uidOf(s.tag, who);
    assert.throws(() => asUser(uid, "fin3_queue_invoice_email", { p_org: s.org, p_invoice: inv.id, p_recipient: null, p_options: {} }), (e) => !!e.sqlstate, `${who} must not queue invoice email`);
  }
  assert.throws(() => asService_asUser("fin3svc_claim_emails"), (e) => e.sqlstate === "42501");
  assert.equal(count(`select count(*) from finance_v3.email_messages where organization_id='${s.org}'`), 0);
  function asService_asUser(name) { return asUser(s.master, name, { p_limit: 1, p_lease_seconds: 10 }); }
});
