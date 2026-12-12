import React, { useCallback, useEffect, useRef, useState } from 'react';
import { money, supabase } from '../../api.js';
import { useDash } from '../context.js';
import DailyChart from '../charts.jsx';
import { bucketDaily } from '../chartdata.js';
import { fmtDate } from '../format.js';
import { startPolling } from '../polling.js';
import { DASH_TZ, PRESETS, rangeFor } from '../ranges.js';
import { pathFor } from '../nav.js';
import { Chip, EmptyState, PageHeader, Panel, Stat, StatusChip } from '../ui.jsx';

const ago = (s) => (s < 60 ? `${Math.round(s)}s ago` : s < 3600 ? `${Math.round(s / 60)}m ago` : s < 86400 ? `${Math.round(s / 3600)}h ago` : `${Math.round(s / 86400)}d ago`);
const CHANNEL = { card: 'Card', mobile_money: 'Mobile money', bank: 'Bank', bank_transfer: 'Bank transfer', ussd: 'USSD', qr: 'QR', unknown: 'Not recorded' };

// Pure view: everything it shows is passed in, so it can be rendered and tested with sample data.
export function OverviewView({ preset, onPreset, data, loading, error, recent, seen, obsConnected, yt, ytEvents, onNavigate }) {
  const cur = data?.currency || 'KES';
  const fmt = (m) => money(m, cur);
  const net = data ? data.gross_minor - data.refunded_minor - data.fees_minor : 0;
  const st = data?.statuses || {};
  return (
    <>
      <PageHeader title="Overview" blurb="Money figures count only verified payments. Failed, pending, abandoned and unreviewed payments are never counted as donations.">
        <label className="dx-select">Period
          <select value={preset} onChange={(e) => onPreset(e.target.value)}>{PRESETS.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}</select>
        </label>
      </PageHeader>
      {error && <p className="error" role="alert">{error}</p>}
      <div className="dx-stats dx-stats-6" aria-busy={loading}>
        <Stat label="Gross donations" value={data ? fmt(data.gross_minor) : '…'} />
        <Stat label="Refunded" value={data ? fmt(data.refunded_minor) : '…'} hint="Refunds of payments made in this period" />
        <Stat label="Paystack fees" value={data ? fmt(data.fees_minor) : '…'} />
        <Stat label="Net" value={data ? fmt(net) : '…'} hint="Gross − refunds − fees" />
        <Stat label="Donations" value={data ? data.count : '…'} hint={data && data.count ? `Average ${fmt(Math.round(data.gross_minor / data.count))}` : undefined} />
        <Stat label="Supporters" value={data ? data.supporters.unique : '…'} hint={data ? `${data.supporters.returning} returning (gave more than once, ever)` : undefined} />
      </div>

      <Panel title="Donations over time" id="ov-chart">
        {!data ? <p className="muted">Loading…</p> : data.daily.length === 0 ? <EmptyState title="No verified donations in this period">Try a longer period.</EmptyState> : <DailyChart {...bucketDaily(data.daily, { from: rangeFor(preset).from })} currency={cur} format={fmt} />}
      </Panel>

      <div className="dx-cols">
        <div className="dx-stack">
        <Panel title="Recent donations" id="ov-recent" aside={<a href={pathFor('donations')} onClick={(e) => { e.preventDefault(); onNavigate('donations'); }}>View all</a>}>
          {recent.length === 0 ? <EmptyState title="No verified donations yet">They appear here as soon as Paystack confirms a payment.</EmptyState> : (
            <ul className="dx-list">{recent.map((r) => (
              <li key={r.id}><span>{r.is_anonymous ? 'Anonymous' : r.donor_name || r.donor_email}</span><b>{money(r.amount_minor, r.currency)}</b><small className="muted">{fmtDate(r.paid_at || r.created_at)}</small></li>
            ))}</ul>
          )}
        </Panel>

        <Panel title="Integrations" id="ov-status">
          <ul className="dx-list">
            <li><span>OBS overlay</span><Chip kind={obsConnected ? 'ok' : 'idle'}>{obsConnected ? 'Connected' : seen === null ? 'Never connected' : `Last seen ${ago(seen)}`}</Chip></li>
            <li><span>YouTube</span><Chip kind={!yt ? 'idle' : yt.connected ? (yt.monitoring ? 'ok' : 'info') : 'idle'}>{!yt ? 'Checking…' : yt.connected ? (yt.monitoring ? 'Monitoring' : 'Connected, monitoring off') : 'Not connected'}</Chip></li>
            <li><span>YouTube events (recent)</span><b>{ytEvents.length}</b></li>
          </ul>
        </Panel>
        </div>
        <Panel title="Payment activity" id="ov-activity">
          <p className="muted dx-fine" style={{ marginTop: 0 }}>Attempts created in this period, by status.</p>
          <ul className="dx-list">
            {['succeeded', 'pending', 'failed', 'abandoned', 'needs_review', 'refunded'].map((k) => <li key={k}><StatusChip status={k} /><b>{st[k] || 0}</b></li>)}
          </ul>
          {data && data.channels.length > 0 && (<>
            <h3 className="dx-sub">By payment method</h3>
            <ul className="dx-list">{data.channels.map((c) => <li key={c.channel}><span>{CHANNEL[c.channel] || c.channel}</span><span><b>{fmt(c.gross_minor)}</b> <small className="muted">· {c.count}</small></span></li>)}</ul>
            {data.channels.some((c) => c.channel === 'unknown') && <p className="muted dx-fine">“Not recorded” covers donations made before payment method tracking began.</p>}
          </>)}
        </Panel>

      </div>
    </>
  );
}

export default function Overview({ onNavigate }) {
  const { ok, seen, obsConnected, yt, ytEvents } = useDash();
  const [preset, setPreset] = useState('30d');
  const [state, setState] = useState({ data: null, loading: true, error: '' });
  const req = useRef(0);
  const fetchIt = useCallback(async () => {
    const id = ++req.current;
    const { from, to } = rangeFor(preset);
    const { data, error } = await supabase.rpc('dashboard_overview', { p_from: from, p_to: to, p_tz: DASH_TZ });
    if (id !== req.current) return; // a newer request superseded this one
    setState((s) => ({ data: error ? s.data : data, loading: false, error: error ? `Could not load figures: ${error.message}` : '' }));
  }, [preset]);
  // Every 30 s while the tab is visible; a hidden tab does no work here (the shell keeps the unread count current), and returning refreshes at once.
  useEffect(() => { setState((s) => ({ ...s, loading: true })); const stop = startPolling({ full: fetchIt, light: () => {}, intervalMs: 30000 }); return () => { stop(); req.current++; }; }, [fetchIt]);
  return <OverviewView preset={preset} onPreset={setPreset} {...state} recent={ok.slice(0, 5)} seen={seen} obsConnected={obsConnected} yt={yt} ytEvents={ytEvents} onNavigate={onNavigate} />;
}
