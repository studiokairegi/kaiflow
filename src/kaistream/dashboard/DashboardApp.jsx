import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { supabase, money } from '../api.js';
import { DashContext } from './context.js';
import Shell from './Shell.jsx';
import { parseDashboardSection, pathFor, sectionById } from './nav.js';
import KsRoot from '../KsRoot.jsx';
import { startPolling } from './polling.js';
import Overview from './sections/Overview.jsx';
import Donations from './sections/Donations.jsx';
import Links from './sections/Links.jsx';
import { LiveGifting } from './sections/Placeholders.jsx';
import KairChat from './sections/KairChat.jsx';
import Messages from './sections/Messages.jsx';
import Overlays from './sections/Overlays.jsx';
import YouTube from './sections/YouTube.jsx';
import Settings from './sections/Settings.jsx';
import './dashboard.css';

const VIEWS = { overview: Overview, donations: Donations, links: Links, messages: Messages, 'kair-chat': KairChat, 'live-gifting': LiveGifting, overlays: Overlays, youtube: YouTube, settings: Settings };

function useSection() {
  const [section, setSection] = useState(() => parseDashboardSection(window.location.search));
  useEffect(() => {
    const onPop = () => setSection(parseDashboardSection(window.location.search));
    window.addEventListener('popstate', onPop);
    // While the workspace is open its URL says so (the extension and push taps rely on it); leaving it clears the param so a reload
    // does not land here again. Only the Kaistream params are touched; whatever else is in the URL is left alone.
    const q = new URLSearchParams(window.location.search);
    if (!q.has('kaistream')) { q.set('kaistream', parseDashboardSection(window.location.search)); window.history.replaceState(null, '', `/?${q.toString()}`); }
    return () => {
      window.removeEventListener('popstate', onPop);
      const cur = new URLSearchParams(window.location.search);
      if (cur.has('kaistream')) { ['kaistream', 'youtube', 'c'].forEach((k) => cur.delete(k)); const rest = cur.toString(); window.history.replaceState(null, '', rest ? `/?${rest}` : '/'); }
    };
  }, []);
  const navigate = useCallback((id) => {
    const target = pathFor(id);
    if (window.location.pathname + window.location.search !== target) window.history.pushState(null, '', target);
    setSection(parseDashboardSection(target.slice(1)));
    window.scrollTo(0, 0);
  }, []);
  return [section, navigate];
}

// The schema is created by the migrations but must ALSO be exposed to the API once (Supabase > Project Settings > Data API > Exposed schemas).
// Without that every call fails with PGRST106 / "Invalid schema"; say so instead of showing a mystery error.
export const isSchemaNotExposed = (e) => !!e && (e.code === 'PGRST106' || /invalid schema|schema must be one of/i.test(String(e.message || '')));
export const SCHEMA_HINT = 'Kaistream\u2019s database schema is not exposed to the API yet. In Supabase open Project Settings \u2192 Data API \u2192 Exposed schemas, add \u201ckaistream\u201d, save, then reload.';

// `user` comes from KairFlow ({ id, email }): this module has no sign-in of its own. Access is decided by the database
// (kaistream.creators.owner_user_id = auth.uid(), linked once by an administrator via claim_owner); the tab itself is admin-only like Payments.
export default function DashboardApp({ user }) {
  const session = useMemo(() => (user?.id ? { user: { id: user.id, email: user.email || '' } } : null), [user?.id, user?.email]);
  const [rows, setRows] = useState([]);
  const [ytEvents, setYtEvents] = useState([]);
  const [creator, setCreator] = useState(null);
  const [settings, setSettings] = useState(null);
  const [goal, setGoal] = useState(null);
  const [yt, setYt] = useState(null);
  const [unread, setUnread] = useState(0);
  const [overlayUrl, setOverlayUrl] = useState('');
  const [note, setNote] = useState('');
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [claiming, setClaiming] = useState(false);
  const [section, navigate] = useSection();

  const ytCall = useCallback(async (action) => {
    const { data, error } = await supabase.functions.invoke('kaistream-youtube', { body: { action } });
    if (error) {
      // supabase-js hides the server's message behind a generic one; recover it when possible.
      const body = await error.context?.json?.().catch(() => null);
      throw new Error(body?.error || error.message || 'Request failed');
    }
    return data;
  }, []);

  const refreshUnread = useCallback(async () => {
    const { data, error } = await supabase.rpc('creator_unread_total');
    if (!error && Number.isSafeInteger(data)) setUnread(data); // before the messaging migration is applied this simply stays 0
  }, []);

  const load = useCallback(async () => {
    const [d, e, c] = await Promise.all([
      supabase.from('donations').select('*').order('created_at', { ascending: false }).limit(200),
      supabase.from('donation_events').select('*').eq('source', 'youtube').order('id', { ascending: false }).limit(30),
      supabase.from('creators').select('id,display_name,bio,currency,min_amount_minor,max_amount_minor,alert_settings,overlay_last_seen,goal').maybeSingle(),
    ]);
    const failed = d.error || e.error || c.error;
    setLoadError(failed ? (isSchemaNotExposed(failed) ? SCHEMA_HINT : `Could not load dashboard data: ${failed.message}`) : '');
    setRows(d.data || []); setYtEvents(e.data || []);
    if (c.data) { setCreator(c.data); setSettings((s) => s || c.data.alert_settings); setGoal((g) => g || c.data.goal); }
    setLoaded(true);
    refreshUnread();
    try { setYt(await ytCall('status')); } catch { setYt({ connected: false }); }
  }, [ytCall, refreshUnread]);

  useEffect(() => (session ? startPolling({ full: load, light: refreshUnread }) : undefined), [session, load, refreshUnread]);

  const ctx = useMemo(() => {
    const ok = rows.filter((r) => r.status === 'succeeded');
    const seen = creator?.overlay_last_seen ? (Date.now() - Date.parse(creator.overlay_last_seen)) / 1000 : null;
    const set = (k, v) => setSettings((s) => ({ ...s, [k]: v }));
    return {
      session, rows, ok, ytEvents, unread, refreshUnread, creator, settings, goal, setGoal, yt, overlayUrl, setOverlayUrl, note, setNote, load, loadError, ytCall, set,
      cur: ok[0]?.currency || 'KES',
      gross: ok.reduce((s, r) => s + r.amount_minor, 0),
      fees: ok.reduce((s, r) => s + (r.fee_minor || 0), 0),
      seen, obsConnected: seen !== null && seen < 30,
      async saveSettings() {
        if (settings.tier2_min_minor > settings.tier3_min_minor) { setNote('The “Big” amount must not be above the “Legendary” amount.'); return; }
        const { error } = await supabase.rpc('save_alert_style', { p: settings });
        setNote(error ? error.message : 'Alert style saved. It applies to OBS within a couple of seconds.');
      },
      async control(args, msg) {
        const { error } = await supabase.rpc('set_overlay_control', args);
        setNote(error ? error.message : msg);
        await load();
      },
      async saveGoal(next) {
        const { error } = await supabase.rpc('save_goal', { p: next }); // validated server-side
        setNote(error ? error.message : 'Goal saved.');
      },
      async ytAct(action) {
        try {
          setNote('');
          const r = await ytCall(action);
          if (action === 'disconnect') setNote(r?.revoked === false ? 'Disconnected here, but Google did not confirm the revocation. Remove access at myaccount.google.com/permissions to be sure.' : 'YouTube disconnected and access revoked.');
          await load();
        } catch (e) { setNote(e.message || 'Request failed'); }
      },
    };
  }, [session, rows, ytEvents, creator, settings, goal, yt, overlayUrl, note, load, loadError, ytCall, unread, refreshUnread]);

  if (!session) return <KsRoot fallbackTheme="dark" className="ks-embedded"><main className="card"><p>Sign in to KairFlow to use Kaistream.</p></main></KsRoot>;
  if (!loaded) return <KsRoot fallbackTheme="dark" className="ks-embedded"><main className="card"><p>Loading…</p>{loadError && <p className="error">{loadError}</p>}</main></KsRoot>;
  if (!creator) {
    return (
      <KsRoot fallbackTheme="dark" className="ks-embedded">
        <main className="card">
          <h1>Set up Kaistream</h1>
          {loadError ? <p className="error" role="alert">{loadError}</p> : (
            <>
              <p>Kaistream is not linked to an account yet. Linking makes <b>{session.user.email || 'this administrator'}</b> its owner: the only account that can see donations, supporter messages and overlay links.</p>
              <button className="primary" disabled={claiming} onClick={async () => {
                setClaiming(true); setNote('');
                const { data, error } = await supabase.rpc('claim_owner');
                setClaiming(false);
                if (error) { setLoadError(isSchemaNotExposed(error) ? SCHEMA_HINT : error.message); return; }
                if (data === 'owned_by_someone_else') { setLoadError('Kaistream already belongs to a different account. Ask that administrator, or unlink it in the database first.'); return; }
                setLoaded(false); load();
              }}>{claiming ? 'Linking…' : 'Link Kaistream to my account'}</button>
            </>
          )}
        </main>
      </KsRoot>
    );
  }

  const View = VIEWS[section] || Overview;
  return (
    <KsRoot fallbackTheme="dark" className="ks-embedded">
    <DashContext.Provider value={ctx}>
      <Shell section={section} onNavigate={navigate} name={creator.display_name || 'Kairegi'} note={note || loadError} badges={{ messages: unread }}>
        <View onNavigate={navigate} />
      </Shell>
    </DashContext.Provider>
    </KsRoot>
  );
}

export { money };
