import React, { useCallback, useEffect, useState } from 'react';
import { supabase } from '../../api.js';
import { useDash } from '../context.js';
import { overlaySteps } from '../format.js';
import { startPolling } from '../polling.js';
import { Chip, CopyField, PageHeader, Panel } from '../ui.jsx';

const POSITIONS = ['top-left', 'top-center', 'top-right', 'bottom-left', 'bottom-center', 'bottom-right'];

// Pure view: the four overlay states, kept distinct. A connected browser source with no events is normal until an alert happens.
export function OverlayStatusView({ status, error }) {
  const steps = overlaySteps(status);
  return (
    <Panel title="Overlay status" id="ov-status">
      {error && <p className="muted dx-fine" role="status">{error}</p>}
      <ol className="dx-steps-status">
        {steps.map((s, i) => <li key={s.id}><span className="st"><span className="dx-num" aria-hidden="true">{i + 1}</span>{s.label}</span><Chip kind={s.kind}>{s.text}</Chip></li>)}
      </ol>
      <p className="muted dx-fine">“Connected” means OBS is loading the overlay page. “Receiving alert events” means an alert was actually sent to it. Press “Send test alert” to check the last step.</p>
    </Panel>
  );
}

function OverlayStatus() {
  const [status, setStatus] = useState(null);
  const [error, setError] = useState('');
  const load = useCallback(async () => {
    const { data, error: e } = await supabase.rpc('overlay_status');
    if (e) setError('Detailed status is not available until the latest update has been applied.'); else { setError(''); setStatus(data); }
  }, []);
  useEffect(() => startPolling({ full: load, light: () => {}, intervalMs: 10000 }), [load]);   // paused while the tab is hidden
  return <OverlayStatusView status={status} error={error} />;
}

export default function Overlays() {
  const { settings, set, saveSettings, control, goal, setGoal, saveGoal, overlayUrl, setOverlayUrl, setNote, cur, seen, obsConnected, load } = useDash();
  return (
    <>
      <PageHeader title="Stream Overlays" blurb="Alerts, goal and supporters panel for OBS.">
        <Chip kind={obsConnected ? 'ok' : 'idle'}>{obsConnected ? 'OBS connected' : seen === null ? 'Browser source never connected' : 'Browser source not seen recently'}</Chip>
      </PageHeader>

      <OverlayStatus />

      <Panel title="Connect OBS" id="ov-connect">
        <ol className="muted dx-steps">
          <li>Generate a link (the previous link stops working, so update OBS if it already uses one).</li>
          <li>In OBS: Sources → + → Browser, paste the URL, width 800, height 300. Leave “Shutdown source when not visible” off.</li>
          <li>Press “Send test alert”.</li>
        </ol>
        <p className="dx-actions">
          <button onClick={async () => {
            if (!window.confirm('Generate a new overlay link? Any OBS browser source using the old link will stop working until you paste the new one.')) return;
            const { data, error } = await supabase.rpc('rotate_overlay_token');
            if (error) setNote(error.message); else setOverlayUrl(`${window.location.origin}/kaistream/overlay/${data}`);
          }}>Generate new overlay link</button>
          <button onClick={async () => { const { error } = await supabase.rpc('send_test_alert'); setNote(error ? error.message : 'Test alert sent'); }}>Send test alert</button>
        </p>
        {overlayUrl && <>
          <CopyField label="Alerts source (800×300)" value={overlayUrl} />
          <CopyField label="Goal and supporters panel source (400×600)" value={overlayUrl.replace('/kaistream/overlay/', '/kaistream/panel/')} />
          <p className="muted">Shown once. Treat these like passwords and save them in OBS now.</p></>}
        <p className="dx-actions">
          <button onClick={() => control({ p_paused: !settings?.paused }, settings?.paused ? 'Alerts resumed' : 'Alerts paused. They queue up and play when you resume.')}>{settings?.paused ? '▶ Resume alerts' : '⏸ Pause alerts'}</button>
          <button onClick={() => control({ p_skip: true }, 'Skipped current alert')}>⏭ Skip current</button>
          <button onClick={async () => { const { data, error } = await supabase.rpc('replay_last_alert'); setNote(error ? error.message : data ? 'Replaying last alert' : 'Nothing to replay yet'); await load(); }}>🔁 Replay last</button>
        </p>
      </Panel>

      {settings && (
        <Panel title="Alert style" id="ov-style">
          <div className="grid">
            <label>Duration (seconds)<input type="number" min="3" max="30" value={Math.round(settings.duration_ms / 1000)} onChange={(e) => set('duration_ms', Number(e.target.value) * 1000)} /></label>
            <label>Accent colour<input type="color" value={settings.accent} onChange={(e) => set('accent', e.target.value)} /></label>
            <label>Position<select value={settings.position} onChange={(e) => set('position', e.target.value)}>{POSITIONS.map((p) => <option key={p}>{p}</option>)}</select></label>
            <label>Minimum donation to show ({cur})<input type="number" min="0" value={(settings.min_amount_minor || 0) / 100} onChange={(e) => set('min_amount_minor', Math.round(Number(e.target.value) * 100))} /></label>
            <label>Show donor messages from ({cur})<input type="number" min="0" value={(settings.message_min_minor || 0) / 100} onChange={(e) => set('message_min_minor', Math.round(Number(e.target.value) * 100))} /></label>
            <label className="check"><input type="checkbox" checked={settings.show_message} onChange={(e) => set('show_message', e.target.checked)} /> Show donor messages</label>
            <label className="check"><input type="checkbox" checked={settings.sound} onChange={(e) => set('sound', e.target.checked)} /> Play alert sounds</label>
            <label>Volume ({Math.round(settings.volume * 100)}%)<input type="range" min="0" max="1" step="0.05" value={settings.volume} onChange={(e) => set('volume', Number(e.target.value))} /></label>
            <label className="check"><input type="checkbox" checked={settings.tts} onChange={(e) => set('tts', e.target.checked)} /> Read messages aloud (test in OBS first)</label>
            <label>Read aloud from ({cur})<input type="number" min="0" value={(settings.tts_min_minor || 0) / 100} onChange={(e) => set('tts_min_minor', Math.round(Number(e.target.value) * 100))} /></label>
            <label>"Big" alert from ({cur})<input type="number" min="0" value={settings.tier2_min_minor / 100} onChange={(e) => set('tier2_min_minor', Math.round(Number(e.target.value) * 100))} /></label>
            <label>"Legendary" alert from ({cur})<input type="number" min="0" value={settings.tier3_min_minor / 100} onChange={(e) => set('tier3_min_minor', Math.round(Number(e.target.value) * 100))} /></label>
            <label>Fireworks unlock at ({cur})<input type="number" min="0" value={settings.fireworks_min_minor / 100} onChange={(e) => set('fireworks_min_minor', Math.round(Number(e.target.value) * 100))} /></label>
            <label>Blocked words (comma separated)<input value={(settings.blocked_words || []).join(', ')} onChange={(e) => set('blocked_words', e.target.value.split(',').map((w) => w.trim()).filter(Boolean))} /></label>
            <label className="check"><input type="checkbox" checked={settings.show_youtube} onChange={(e) => set('show_youtube', e.target.checked)} /> Show YouTube Super Chats</label>
          </div>
          <button className="primary dx-auto" onClick={saveSettings}>Save alert style</button>
        </Panel>
      )}

      {goal && (
        <Panel title="Stream goal" id="ov-goal">
          <div className="grid">
            <label className="check"><input type="checkbox" checked={goal.enabled} onChange={(e) => setGoal({ ...goal, enabled: e.target.checked })} /> Show goal on panel and donation page</label>
            <label>Title<input maxLength={60} value={goal.title} onChange={(e) => setGoal({ ...goal, title: e.target.value })} /></label>
            <label>Target ({cur})<input type="number" min="1" value={goal.target_minor / 100} onChange={(e) => setGoal({ ...goal, target_minor: Math.max(100, Math.round(Number(e.target.value) * 100)) })} /></label>
          </div>
          <p className="dx-actions">
            <button onClick={() => saveGoal(goal)}>Save goal</button>
            <button onClick={() => { const g = { ...goal, since: new Date().toISOString() }; setGoal(g); saveGoal(g); }}>Reset progress (start from now)</button>
          </p>
          <p className="muted">Counts Paystack donations since {goal.since ? new Date(goal.since).toLocaleString() : 'the beginning'}. Top supporters on the panel use the same window.</p>
        </Panel>
      )}
    </>
  );
}
