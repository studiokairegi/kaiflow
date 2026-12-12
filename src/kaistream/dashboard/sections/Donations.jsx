import React, { useCallback, useEffect, useRef, useState } from 'react';
import { money, supabase } from '../../api.js';
import { fmtDateTime } from '../format.js';
import { PAGE, mergeRows, nextCursor } from '../paging.js';
import { startPolling } from '../polling.js';
import { PRESETS, rangeFor, sanitizeSearch } from '../ranges.js';
import { EmptyState, PageHeader, Panel, StatusChip } from '../ui.jsx';
const STATUSES = ['succeeded', 'pending', 'failed', 'abandoned', 'needs_review', 'refunded'];
const CHANNEL = { card: 'Card', mobile_money: 'Mobile money', bank: 'Bank', bank_transfer: 'Bank transfer', ussd: 'USSD', qr: 'QR' };

function Detail({ r, linkName }) {
  const rows = [
    ['Reference', r.reference], ['Status', String(r.status).replace('_', ' ')], ['Created', fmtDateTime(r.created_at)],
    ['Paid', r.paid_at ? fmtDateTime(r.paid_at) : '—'], ['Email', r.donor_email], ['Payment method', CHANNEL[r.channel] || (r.channel ? r.channel : 'Not recorded')],
    ['Paystack fee', r.fee_minor != null ? money(r.fee_minor, r.currency) : '—'], ['Refunded', r.refunded_minor ? money(r.refunded_minor, r.currency) : '—'],
    ['Link', linkName || 'Default donation page'], ['Paystack transaction', r.paystack_tx_id || '—'],
    // What the donor chose and was shown (the charge itself is the KES amount in the list above).
    ['Donor chose', r.usd_minor != null ? `$${(r.usd_minor / 100).toFixed(2)} at 1 USD = ${Number(r.fx_rate).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 4 })} ${r.currency}` : 'Entered in KES (before USD presets)'],
  ];
  return (
    <dl className="dx-detail">
      {rows.map(([k, v]) => <React.Fragment key={k}><dt>{k}</dt><dd>{v}</dd></React.Fragment>)}
      <dt>Message</dt><dd>{r.message || '—'}</dd>
      {r.review_note && <><dt>Review note</dt><dd>{r.review_note}</dd></>}
    </dl>
  );
}

// Pure view for rendering/testing with sample data.
export function DonationsView({ f, setF, rows, total, loading, error, onMore, onRefresh, linkNames, open, setOpen }) {
  return (
    <>
      <PageHeader title="Donations" blurb="Status comes from Paystack verification. There is no way to mark a payment as successful by hand." />
      <Panel>
        <div className="dx-filters" role="search">
          <label>Search<input type="search" placeholder="Name, email, reference or message" value={f.q} onChange={(e) => setF({ ...f, q: e.target.value })} /></label>
          <label>Status<select value={f.status} onChange={(e) => setF({ ...f, status: e.target.value })}><option value="">All</option>{STATUSES.map((s) => <option key={s} value={s}>{s.replace('_', ' ')}</option>)}</select></label>
          <label>Period<select value={f.range} onChange={(e) => setF({ ...f, range: e.target.value })}>{PRESETS.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}</select></label>
          <label>Payment method<select value={f.channel} onChange={(e) => setF({ ...f, channel: e.target.value })}><option value="">All</option>{Object.entries(CHANNEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
        </div>
        {error && <p className="error" role="alert">{error}</p>}
        <p className="muted dx-fine">
          <span role="status" aria-live="polite">{loading ? 'Loading…' : `${total} record${total === 1 ? '' : 's'}${f.status ? '' : ' (every status, including unpaid attempts)'}`}</span>
          {' · '}Times are Nairobi time (EAT). New donations appear on their own.{' '}
          <button type="button" className="dx-linkbtn" onClick={onRefresh} disabled={loading}>Refresh now</button>
        </p>
        {!loading && rows.length === 0 ? <EmptyState title="No donations match">Change the filters, or share your donation link to get started.</EmptyState> : (
          <div className="dx-table">
            <table>
              <thead><tr><th scope="col">When</th><th scope="col">Supporter</th><th scope="col">Amount</th><th scope="col">Status</th><th scope="col">Message</th><th scope="col"><span className="dx-sr">Details</span></th></tr></thead>
              <tbody>
                {rows.map((r) => (
                  <React.Fragment key={r.id}>
                    <tr>
                      <td>{fmtDateTime(r.created_at)}</td>
                      <td>{r.is_anonymous ? 'Anonymous' : r.donor_name || r.donor_email}</td>
                      <td>{money(r.amount_minor, r.currency)}</td>
                      <td><StatusChip status={r.status} /></td>
                      <td className="dx-clip">{r.message}</td>
                      <td><button type="button" className="dx-linkbtn" aria-expanded={open === r.id} aria-label={`${open === r.id ? 'Hide details for' : 'Details for'} ${r.is_anonymous ? 'Anonymous' : r.donor_name || r.donor_email}, ${money(r.amount_minor, r.currency)}`} onClick={() => setOpen(open === r.id ? null : r.id)}>{open === r.id ? 'Hide' : 'Details'}</button></td>
                    </tr>
                    {open === r.id && <tr><td colSpan={6} className="dx-detail-cell"><Detail r={r} linkName={r.link_id ? linkNames[r.link_id] || 'Link' : ''} /></td></tr>}
                  </React.Fragment>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {rows.length < total && <p><button type="button" onClick={onMore} disabled={loading}>Load more ({total - rows.length} remaining)</button></p>}
      </Panel>
    </>
  );
}

export default function Donations() {
  const [f, setF] = useState({ q: '', status: '', range: '30d', channel: '' });
  const [debounced, setDebounced] = useState(f);
  const [rows, setRows] = useState([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [open, setOpen] = useState(null);
  const [linkNames, setLinkNames] = useState({});
  const gen = useRef(0);
  const rowsRef = useRef(rows); rowsRef.current = rows;

  useEffect(() => { const t = setTimeout(() => setDebounced(f), 300); return () => clearTimeout(t); }, [f]);
  useEffect(() => { supabase.rpc('dashboard_links').then(({ data }) => { if (data) setLinkNames(Object.fromEntries(data.links.map((l) => [l.id, l.name]))); }); }, []);

  // mode 'first': start over (filters changed, or "Refresh now"). 'more': the next older page. 'refresh': background, merge the newest page in.
  // Pages are keyed on created_at, not on an offset: an offset shifts when a donation arrives between two requests and showed a row twice.
  const run = useCallback(async (mode) => {
    const mine = mode === 'first' ? ++gen.current : gen.current;
    if (mode !== 'refresh') setLoading(true);
    const { from } = rangeFor(debounced.range);
    let q = supabase.from('donations').select('*', mode === 'more' ? undefined : { count: 'exact' }).order('created_at', { ascending: false }).order('id', { ascending: false }).limit(PAGE);
    if (debounced.status) q = q.eq('status', debounced.status);
    if (from) q = q.gte('created_at', from);
    if (debounced.channel) q = q.eq('channel', debounced.channel);
    const term = sanitizeSearch(debounced.q);
    if (term) q = q.or(['donor_name', 'donor_email', 'reference', 'message'].map((c) => `${c}.ilike.%${term}%`).join(','));
    if (mode === 'more') { const cursor = nextCursor(rowsRef.current); if (cursor) q = q.lte('created_at', cursor); }
    const { data, count, error: err } = await q;
    if (mine !== gen.current) return;         // a newer filter change replaced this request
    if (mode !== 'refresh') setLoading(false);
    if (err) { if (mode !== 'refresh') setError(`Could not load donations: ${err.message}`); return; }
    setError('');
    if (mode !== 'more') setTotal(count ?? 0);
    setRows((prev) => (mode === 'first' ? mergeRows([], data) : mergeRows(prev, data)));
  }, [debounced]);
  useEffect(() => { setOpen(null); run('first'); }, [run]);
  // New donations appear by themselves while the tab is visible; a hidden tab does no work (the shell keeps the unread count current).
  useEffect(() => startPolling({ full: () => run('refresh'), light: () => {}, intervalMs: 30000, immediate: false }), [run]);

  return <DonationsView f={f} setF={setF} rows={rows} total={total} loading={loading} error={error} onMore={() => run('more')} onRefresh={() => run('first')} linkNames={linkNames} open={open} setOpen={setOpen} />;
}
