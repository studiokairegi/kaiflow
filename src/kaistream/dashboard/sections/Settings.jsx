import React, { useCallback, useEffect, useState } from 'react';
import { supabase } from '../../api.js';
import { getTheme, resolveTheme, setTheme } from '../../theme.js';
import { useDash } from '../context.js';
import { currentSubscription, disablePush, enablePush, pushConfigured, pushState, pushSupported } from '../../push.js';
import { Chip, PageHeader, Panel } from '../ui.jsx';


const PUSH_LABEL = { unsupported: ['idle', 'Not supported by this browser'], unconfigured: ['idle', 'Not configured yet'], blocked: ['bad', 'Blocked in browser settings'], off: ['idle', 'Off on this device'], on: ['ok', 'On for this device'] };

// Pure view (state in, callbacks out) so every state can be rendered and tested.
export function NotificationsView({ state, devices, prefs, prefsError, busy, error, onEnable, onDisable, onPrefs }) {
  const [kind, label] = PUSH_LABEL[state] || PUSH_LABEL.off;
  return (
    <Panel title="Notifications" id="st-notify" aside={<Chip kind={kind}>{label}</Chip>}>
      <p className="muted">Get a desktop alert when a supporter sends you a message, even when this page is closed. It works while your browser is running; it cannot reach a browser that is fully closed.</p>
      {state === 'unconfigured' && <p className="muted" role="status">Push alerts need the server keys to be set up first (see the deployment guide). Until then you will see the unread badge in the sidebar and tab title while this dashboard is open.</p>}
      {state === 'blocked' && <p className="error" role="status">Notifications are blocked for this site. Allow them in your browser's site settings, then reload.</p>}
      {error && <p className="error" role="alert">{error}</p>}
      <p className="dx-actions">
        {state === 'on' ? <button type="button" disabled={busy} onClick={onDisable}>Disable on this device</button>
          : <button type="button" className="primary dx-auto" disabled={busy || state === 'unsupported' || state === 'unconfigured' || state === 'blocked'} onClick={onEnable}>{busy ? 'Working…' : 'Enable on this device'}</button>}
      </p>
      {devices !== null && <p className="muted dx-fine">{devices} device{devices === 1 ? '' : 's'} will be notified.</p>}
      <label className="check"><input type="checkbox" checked={prefs.push} disabled={!!prefsError} onChange={(e) => onPrefs({ push: e.target.checked })} /> Send push notifications at all</label>
      <label className="check"><input type="checkbox" checked={prefs.preview} disabled={!!prefsError} onChange={(e) => onPrefs({ preview: e.target.checked })} /> Show the supporter's name and a message preview (turn off to hide message text on lock screens)</label>
      {prefsError && <p className="muted dx-fine" role="status">{prefsError}</p>}
    </Panel>
  );
}

function Notifications() {
  const { setNote } = useDash();
  const [thisDevice, setThis] = useState(false);
  const [devices, setDevices] = useState(null);
  const [prefs, setPrefs] = useState({ push: true, preview: true });
  const [prefsError, setPrefsError] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const permission = typeof Notification === 'undefined' ? 'default' : Notification.permission;

  const refresh = useCallback(async () => {
    const sub = await currentSubscription().catch(() => null);
    setThis(!!sub);
    const st = await supabase.rpc('creator_push_status', { p_endpoint: sub ? sub.endpoint : null });
    setDevices(st.error ? null : st.data.devices);
    const pr = await supabase.from('creators').select('notify_prefs').maybeSingle();
    if (pr.error) setPrefsError('Preferences are not available until the notifications update has been applied.');
    else { setPrefsError(''); if (pr.data?.notify_prefs) setPrefs({ push: pr.data.notify_prefs.push !== false, preview: pr.data.notify_prefs.preview !== false }); }
  }, []);
  useEffect(() => { refresh(); }, [refresh]);

  const run = (fn, done) => async () => { setBusy(true); setError(''); try { await fn(); setNote(done); } catch (e) { setError(e.message || 'Something went wrong.'); } setBusy(false); refresh(); };
  const onPrefs = async (patch) => {
    const next = { ...prefs, ...patch }; setPrefs(next);
    const { error: e } = await supabase.rpc('save_notify_prefs', { p: next });
    if (e) { setError(e.message); refresh(); }
  };
  return <NotificationsView state={pushState({ supported: pushSupported(), configured: pushConfigured(), permission, thisDevice })} devices={devices} prefs={prefs} prefsError={prefsError} busy={busy} error={error}
    onEnable={run(enablePush, 'Notifications turned on for this device.')} onDisable={run(disablePush, 'Notifications turned off for this device.')} onPrefs={onPrefs} />;
}

// Pure view for the Chrome extension pairing panel.
export function ExtensionView({ devices, code, secondsLeft, busy, error, onGenerate, onRevoke }) {
  const mins = Math.floor(secondsLeft / 60), secs = String(secondsLeft % 60).padStart(2, '0');
  return (
    <Panel title="Chrome extension" id="st-extension">
      <p className="muted">Pair the Kairegi Chrome extension to see donations, reply to supporters and get desktop notifications. The extension never gets your login: it receives its own device key that can only read your inbox and status and send replies, and you can revoke it here at any time.</p>
      {error && <p className="error" role="alert">{error}</p>}
      {code && secondsLeft > 0 ? (
        <div className="card-inline" role="status">
          <p className="muted dx-fine" style={{ marginTop: 0 }}>Type this code in the extension (works once, expires in {mins}:{secs}). It is shown only now.</p>
          <p className="dx-code" aria-label={`Pairing code ${code.split('').join(' ')}`}>{code}</p>
        </div>
      ) : null}
      <p className="dx-actions"><button type="button" className="primary dx-auto" disabled={busy} onClick={onGenerate}>{busy ? 'Working…' : 'Generate pairing code'}</button></p>
      <h3 className="dx-sub">Paired devices</h3>
      {devices === null ? <p className="muted dx-fine">Loading…</p> : devices.length === 0 ? <p className="muted dx-fine">No devices paired yet.</p> : (
        <ul className="dx-list">{devices.map((d) => (
          <li key={d.id}><span><b>{d.name}</b><br /><small className="muted">Paired {new Date(d.created_at).toLocaleDateString()} · {d.last_used_at ? `last active ${new Date(d.last_used_at).toLocaleString()}` : 'not used yet'}</small></span>
            <button type="button" disabled={busy} onClick={() => onRevoke(d)}>Revoke</button></li>))}
        </ul>
      )}
      <p className="muted dx-fine">Up to 5 devices. Alerts need Chrome to be running. If you also enable browser push above, use only one of them to avoid duplicate alerts.</p>
    </Panel>
  );
}

function ExtensionPairing() {
  const { setNote } = useDash();
  const [devices, setDevices] = useState(null);
  const [code, setCode] = useState('');
  const [expiresAt, setExpiresAt] = useState(0);
  const [now, setNow] = useState(Date.now());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const load = useCallback(async () => {
    const { data, error: e } = await supabase.rpc('list_extension_devices');
    if (e) { setDevices([]); setError('Extension pairing is not available until the extension update has been applied.'); } else { setDevices(data); }
  }, []);
  useEffect(() => { load(); }, [load]);
  useEffect(() => { if (!code) return undefined; const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t); }, [code]);
  const secondsLeft = Math.max(0, Math.round((expiresAt - now) / 1000));
  useEffect(() => { if (code && secondsLeft === 0) setCode(''); }, [code, secondsLeft]);   // an expired code is removed from the screen
  async function generate() {
    setBusy(true); setError('');
    const { data, error: e } = await supabase.rpc('create_extension_pairing');
    setBusy(false);
    if (e) { setError(e.message); return; }
    setCode(data.code); setExpiresAt(Date.now() + data.expires_in_seconds * 1000); setNow(Date.now());
  }
  async function revoke(d) {
    if (!window.confirm(`Revoke "${d.name}"? It will stop working immediately.`)) return;
    setBusy(true); const { error: e } = await supabase.rpc('revoke_extension_device', { p_id: d.id }); setBusy(false);
    setNote(e ? e.message : 'Device revoked.'); load();
  }
  return <ExtensionView devices={devices} code={code} secondsLeft={secondsLeft} busy={busy} error={error} onGenerate={generate} onRevoke={revoke} />;
}

export default function Settings() {
  const { session, creator, load, setNote } = useDash();
  const [name, setName] = useState(creator?.display_name || '');
  const [bio, setBio] = useState(creator?.bio || '');
  const [saving, setSaving] = useState(false);
  async function saveProfile(e) {
    e.preventDefault(); setSaving(true);
    const { error } = await supabase.rpc('save_profile', { p: { display_name: name, bio } }); // validated server-side
    setSaving(false); setNote(error ? error.message : 'Profile saved. It appears on your donation page.'); if (!error) load();
  }
  const [theme, setT] = useState(resolveTheme(getTheme(), 'dark'));
  return (
    <>
      <PageHeader title="Settings" blurb="Account and appearance. Feature settings live in their own sections." />
      <Panel title="Account" id="st-account">
        <p>Signed in through KairFlow as <b>{session?.user?.email}</b>.</p>
        <p className="muted dx-fine">Sign out from KairFlow itself. Kaistream is available to administrators only.</p>
      </Panel>
      <Panel title="Creator profile" id="st-profile">
        <form onSubmit={saveProfile}>
          <label>Display name<input required maxLength={60} value={name} onChange={(e) => setName(e.target.value)} /></label>
          <label>Bio<textarea maxLength={280} rows={3} value={bio} onChange={(e) => setBio(e.target.value)} /></label>
          <p className="muted dx-fine">Shown on your public donation page. The internal creator id and link addresses do not change.</p>
          <button className="primary dx-auto" disabled={saving || !name.trim()}>{saving ? 'Saving…' : 'Save profile'}</button>
        </form>
      </Panel>
      <Notifications />
      <ExtensionPairing />
      <Panel title="Appearance" id="st-appearance">
        <label>Theme
          <select value={theme} onChange={(e) => { setT(e.target.value); setTheme(e.target.value, 'dark'); }}>
            <option value="dark">Dark</option><option value="light">Light</option>
          </select>
        </label>
        <p className="muted">Saved in this browser only.</p>
      </Panel>
    </>
  );
}
