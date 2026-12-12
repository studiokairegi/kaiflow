import React, { useEffect, useState } from "react";
import { S, T, Btn, Pill, Banner, Modal, useBusy } from "../finance/ui.jsx";
import { mergeProviders, offeredToClients, COMING_SOON_LABEL } from "./providers.js";
import * as api from "./api.js";
import { WiseManualSettings } from "./ManualTransfers.jsx";

// finance/ui.jsx is frozen (Finance V2 hash baseline), so its components and shared styles can't be annotated there.
// The adapters below state the contract Btn and Banner already honour (`small`, `style` and `action` are optional, and an
// omitted one renders nothing extra) and forward to the real components, so rendering is unchanged. The style constants
// narrow S.card / S.row, whose string values TypeScript widens, to the exact CSS keywords they hold.
/** @type {React.CSSProperties} */
const cardStyle = { ...S.card, flexDirection: "column" };
/** @type {React.CSSProperties} */
const rowStyle = { ...S.row, flexWrap: "wrap" };
/** @param {React.ButtonHTMLAttributes<HTMLButtonElement> & { kind?: string, small?: boolean, style?: React.CSSProperties }} props */
function Button({ small, style, children, ...rest }) { return <Btn small={small} style={style} {...rest}>{children}</Btn>; }
/** @param {{ tone?: string, children?: React.ReactNode, action?: React.ReactNode }} props */
function Notice({ action, children, ...rest }) { return <Banner action={action} {...rest}>{children}</Banner>; }

// Payment Providers: Paystack is the default; PayPal and Payoneer are shown greyed out as "Coming soon — not configured".
// This screen manages configuration; the only provider call is the server-side connection check.
function ProviderCard({ p, onManage }) {
  const soon = !p.available;
  return (
    <div style={{ ...cardStyle, opacity: soon ? 0.55 : 1, borderColor: p.primary ? `${T.accentText}88` : undefined, minWidth: 240 }} aria-disabled={soon}>
      <div style={{ ...rowStyle, justifyContent: "space-between" }}>
        <h3 style={{ ...S.h3, margin: 0 }}>{p.name}</h3>
        {p.primary && <Pill tone="info">★ Primary</Pill>}
      </div>
      {p.subtitle && <span style={S.sub}>{p.subtitle}</span>}
      {soon ? (
        <div style={{ marginTop: 10 }}><Pill tone="muted">{COMING_SOON_LABEL}</Pill></div>
      ) : (
        <>
          <div style={{ ...rowStyle, marginTop: 10 }}>
            <Pill tone={p.enabled ? "ok" : "muted"}>{p.enabled ? "✓ Enabled" : "Disabled"}</Pill>
            <Pill tone={p.connected ? "ok" : "warn"}>{p.connected ? "Connected" : "Not connected"}</Pill>
          </div>
          <div style={{ marginTop: 12 }}><Button small onClick={() => onManage(p)}>Manage</Button></div>
        </>
      )}
    </div>
  );
}

const CHANNEL_LABELS = { card: "Card", apple_pay: "Apple Pay" };
const CURRENCIES = ["KES", "USD", "NGN", "GHS", "ZAR"];

function ManageDialog({ provider, row, onClose, onChanged }) {
  const { busy, error, run } = useBusy();
  const [status, setStatus] = useState(null);
  const [channels, setChannels] = useState(() => new Set((row?.settings?.channels || ["card"]).filter((c) => c !== "bank_transfer")));
  const [currencies, setCurrencies] = useState(() => new Set(row?.settings?.currencies || ["KES"]));
  const [saved, setSaved] = useState(false);
  useEffect(() => { api.getPaystackStatus().then(setStatus).catch(() => setStatus({ ok: false, message: "Could not read the server configuration." })); }, []);
  const toggle = () => run(async () => { await api.setProviderEnabled(provider.id, !provider.enabled); await onChanged(); });
  const makePrimary = () => run(async () => { await api.setPrimaryProvider(provider.id); await onChanged(); });
  const connect = () => run(async () => { await api.connectPaystack(); setStatus(await api.getPaystackStatus()); await onChanged(); });
  const flip = (set, setter, v) => { const n = new Set(set); n.has(v) ? n.delete(v) : n.add(v); setter(n); setSaved(false); };
  const saveOptions = () => run(async () => { await api.setPaystackOptions([...channels], [...currencies]); setSaved(true); await onChanged(); });
  const env = status?.environment;
  return (
    <Modal title={`${provider.name}${provider.subtitle ? ` · ${provider.subtitle}` : ""}`} onClose={onClose} width={560} footer={<Button onClick={onClose}>Close</Button>}>
      {error && <Notice tone="bad">{error}</Notice>}
      {status && (status.ok && env === "live"
        ? <Notice tone="ok">Paystack Live is configured. Client payment links use real Paystack checkout.</Notice>
        : <Notice tone="bad">{status.ok ? "Production Payments requires Paystack Live mode." : status.message}</Notice>)}
      <div style={rowStyle}>
        <Pill tone={provider.enabled ? "ok" : "muted"}>{provider.enabled ? "✓ Enabled" : "Disabled"}</Pill>
        <Pill tone={provider.connected ? "ok" : "warn"}>{provider.connected ? `Connected${row?.environment && row.environment !== "none" ? ` (${row.environment === "sandbox" ? "test" : "live"})` : ""}` : "Not connected"}</Pill>
      </div>
      <p style={S.sub}>The live secret key is a server secret and is never entered or stored in the browser. “Connect” verifies the configured Paystack Live key against Paystack.</p>
      <div style={rowStyle}>
        <Button small kind="primary" disabled={busy || !status?.ok || status?.environment !== "live"} onClick={connect}>{provider.connected ? "Re-check connection" : "Connect"}</Button>
        <Button small disabled={busy} onClick={toggle}>{provider.enabled ? "Disable" : "Enable"}</Button>
        <Button small disabled={busy || !provider.enabled || provider.primary} onClick={makePrimary}>{provider.primary ? "Default provider" : "Make default"}</Button>
      </div>
      {provider.connected && (
        <>
          <h4 style={{ ...S.h3, marginTop: 16 }}>Enabled on your Paystack account</h4>
          <p style={S.sub}>Enable only payment methods and currencies that are actually active on your Paystack merchant account. Apple Pay must first be activated in Paystack Dashboard; it is then shown here as an available checkout channel.</p>
          <div style={rowStyle}>{Object.entries(CHANNEL_LABELS).map(([k, l]) => <label key={k}><input type="checkbox" checked={channels.has(k)} onChange={() => flip(channels, setChannels, k)} /> {l}</label>)}</div>
          <div style={{ ...rowStyle, marginTop: 8 }}>{CURRENCIES.map((c) => <label key={c}><input type="checkbox" checked={currencies.has(c)} onChange={() => flip(currencies, setCurrencies, c)} /> {c}</label>)}</div>
          {!currencies.has("KES") && <p style={{ ...S.sub, color: "#F2A65A" }}>KES is not selected. Checkout charges in Kenyan shillings, so clients will see “online payment isn’t available” until KES is enabled.</p>}
          <div style={{ marginTop: 10 }}><Button small disabled={busy || !channels.size || !currencies.size} onClick={saveOptions}>{saved ? "Saved" : "Save channels and currencies"}</Button></div>
        </>
      )}
    </Modal>
  );
}

export default function ProvidersTab() {
  const [rows, setRows] = useState(null);
  const [managing, setManaging] = useState(null);
  const { busy, error, run } = useBusy();
  const load = () => run(async () => { setRows(await api.listProviders()); });
  useEffect(() => { load(); }, []);
  const providers = mergeProviders(rows || []);
  const offered = providers.filter(offeredToClients);
  const current = managing && providers.find((p) => p.id === managing.id);
  return (
    <>
      <div><h2 style={S.h2}>Payment providers</h2><p style={S.sub}>Clients pay through a StudioKairegi checkout page. The methods they see come from the providers below; the invoice and finance screens never depend on which provider was used.</p></div>
      {error && <Notice tone="warn" action={<Button small onClick={load} disabled={busy}>Retry</Button>}>Couldn't load saved provider settings ({error}). Showing defaults, read-only. If this is the first run, apply the 20261021090000 and 20261025090000 migrations.</Notice>}
      <div style={S.grid(240)}>
        {providers.map((p) => <ProviderCard key={p.id} p={p} onManage={error ? () => {} : setManaging} />)}
      </div>
      <div style={cardStyle}>
        <h3 style={S.h3}>What clients see</h3>
        {offered.length === 0
          ? <p style={S.sub}>No payment method is live yet, so a payment link would show “online payment isn’t available for this invoice”. Connect Paystack above to turn on card payments.</p>
          : <p style={S.sub}>Offered at checkout, in order: {offered.map((p) => p.name).join(", ")}.</p>}
        <p style={S.sub}>Payment links look like <code>/pay/&#123;secure-token&#125;</code>. The token is random and unguessable; invoice IDs are never in the link.</p>
      </div>
      {!error && rows && <WiseManualSettings row={(rows || []).find((r) => r.provider === "wise")} onChanged={load} />}
      {current && <ManageDialog provider={current} row={(rows || []).find((r) => r.provider === current.id)} onClose={() => setManaging(null)} onChanged={load} />}
    </>
  );
}
