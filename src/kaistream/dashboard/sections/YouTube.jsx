import React from 'react';
import { useDash } from '../context.js';
import { agoIso, quotaFraction } from '../format.js';
import { Chip, PageHeader, Panel } from '../ui.jsx';

const MESSAGES = { connected: 'Connected.', denied: 'Connection was cancelled.', no_offline_access: 'Google did not return offline access. Try again.', no_channel: 'That Google account has no YouTube channel.', error: 'Something went wrong connecting.' };

// Pure view: what the poller is doing, so a problem is visible before alerts silently stop.
export function YtDiagnostics({ yt }) {
  const used = yt.quota_used_today ?? 0, budget = Number(yt.quota_budget) > 0 ? Number(yt.quota_budget) : 10000, frac = quotaFraction(used, budget);
  const pending = yt.pending_failures;   // null = the count itself could not be read: shown as unknown, never as 0
  return (
    <Panel title="Diagnostics" id="yt-diag">
      <ul className="dx-list">
        <li><span>Last successful check</span><b>{yt.last_polled_at ? agoIso(yt.last_polled_at) : yt.monitoring ? 'waiting for the first check' : 'monitoring is off'}</b></li>
        <li><span>Consecutive failed checks</span><b>{yt.failure_count ?? 0}</b></li>
        <li><span>Events waiting to be retried</span><b>{pending === null || pending === undefined ? 'unknown' : pending}</b></li>
      </ul>
      <label className="dx-fine muted" htmlFor="yt-quota" style={{ display: 'block', margin: '10px 0 4px' }}>API quota used today (estimate): {used.toLocaleString()} of {budget.toLocaleString()} units</label>
      <progress id="yt-quota" className="dx-meter" value={Math.round(frac * 100)} max="100" aria-label="YouTube API quota used today" />
      <p className="muted dx-fine">Quota resets at midnight Pacific Time. Monitoring switches itself off before the quota runs out. {pending > 0 ? 'Events that could not be saved are kept and retried automatically on the next check.' : ''}</p>
    </Panel>
  );
}

export default function YouTube() {
  const { yt, ytEvents, ytAct, ytCall, setNote } = useDash();
  const ytParam = new URLSearchParams(window.location.search).get('youtube');
  return (
    <>
      <PageHeader title="YouTube" blurb="Read-only access: Super Chats and Super Stickers can appear in your OBS alerts. Nothing is ever written to YouTube.">
        <Chip kind={!yt ? 'idle' : yt.connected ? (yt.monitoring ? 'ok' : 'info') : 'idle'}>{!yt ? 'Checking…' : yt.connected ? (yt.monitoring ? 'Monitoring' : 'Connected') : 'Not connected'}</Chip>
      </PageHeader>
      <Panel title="Connection" id="yt-conn">
        {ytParam && MESSAGES[ytParam] && <p className="muted" role="status">{MESSAGES[ytParam]}</p>}
        {!yt ? <p className="muted">Checking…</p> : !yt.connected ? (
          <>
            <p className="muted">Connect read-only access so Super Chats and Super Stickers can appear in your OBS alerts. Native YouTube payments are only displayed, never processed here.</p>
            <button className="primary dx-auto" onClick={async () => { try { const { url } = await ytCall('auth-url'); window.location.href = url; } catch (e) { setNote(e.message); } }}>Connect YouTube</button>
          </>
        ) : (
          <>
            <p>Channel: <b>{yt.channel || 'connected'}</b> · {yt.monitoring ? (yt.live ? <>Monitoring <b>{yt.broadcast}</b></> : 'Monitoring: waiting for a live broadcast…') : 'Monitoring off'}</p>
            {yt.error && <p className="error" role="alert">{yt.error}</p>}
            <p className="muted">API quota used today (estimate): {(yt.quota_used_today ?? 0).toLocaleString()} / {(Number(yt.quota_budget) > 0 ? Number(yt.quota_budget) : 10000).toLocaleString()}. Each chat poll costs 5 units and quota resets at midnight Pacific Time, so monitoring is on-demand: start it when you go live.</p>
            <p className="dx-actions">
              {yt.monitoring ? <button onClick={() => ytAct('stop')}>Stop monitoring</button> : <button className="primary dx-auto" onClick={() => ytAct('start')}>Start monitoring</button>}
              <button onClick={() => { if (window.confirm('Disconnect YouTube?')) ytAct('disconnect'); }}>Disconnect</button>
            </p>
          </>
        )}
      </Panel>
      {yt && yt.connected && <YtDiagnostics yt={yt} />}
      {ytEvents.length > 0 && (
        <Panel title="Recent Super Chats and Stickers" id="yt-events">
          <div className="dx-table">
            <table>
              <thead><tr><th>When</th><th>From</th><th>Type</th><th>Amount</th><th>Message</th></tr></thead>
              <tbody>{ytEvents.map((e) => (
                <tr key={e.id}><td>{new Date(e.created_at).toLocaleString()}</td><td>{e.payload.name}</td><td>{e.payload.kind === 'super_sticker' ? 'Super Sticker' : 'Super Chat'}</td><td>{e.payload.display}</td><td>{e.payload.message}</td></tr>
              ))}</tbody>
            </table>
          </div>
          <p className="muted dx-fine">YouTube amounts are what viewers paid YouTube. They are shown separately and are not part of the Paystack totals.</p>
        </Panel>
      )}
    </>
  );
}
