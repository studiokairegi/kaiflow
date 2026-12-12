import React, { useCallback, useEffect, useRef, useState } from 'react';
import { money, supabase } from '../../api.js';
import { groupByDay, timeLabel } from '../../chat/logic.js';
import { amountLabel, isPartlyRefunded, isRefunded, mergeFeed, moreAfterEarlier, moreAfterRefresh, notShownReason, PAGE, replayOutcome, withHidden } from '../kairchat-logic.js';
import { startPolling } from '../polling.js';
import { tierFor } from '../../overlayEngine.js';
import { useDash } from '../context.js';
import { Chip, EmptyState, PageHeader, Panel } from '../ui.jsx';
import { pathFor } from '../nav.js';
import '../../chat/chat.css';

const FILTERS = [['', 'All'], ['paystack', 'Donations'], ['youtube', 'YouTube']];
const TIER_LABEL = { 1: null, 2: 'Big', 3: 'Legendary' };

export function RulesCard({ settings, onNavigate }) {
  if (!settings) return <Panel title="Paid-message rules"><p className="muted">Loading…</p></Panel>;
  const cur = 'KES';
  return (
    <Panel title="Paid-message rules" id="kc-rules" aside={<a href={pathFor('overlays')} onClick={(e) => { e.preventDefault(); onNavigate('overlays'); }}>Edit in Stream Overlays</a>}>
      <ul className="dx-list">
        <li><span>Donor messages shown on stream</span><b>{settings.show_message ? (settings.message_min_minor > 0 ? `from ${money(settings.message_min_minor, cur)}` : 'all amounts') : 'off'}</b></li>
        <li><span>“Big” / “Legendary” alert from</span><b>{money(settings.tier2_min_minor, cur)} / {money(settings.tier3_min_minor, cur)}</b></li>
        <li><span>Blocked words</span><b>{(settings.blocked_words || []).length}</b></li>
        <li><span>Read aloud</span><b>{settings.tts ? `from ${money(settings.tts_min_minor, cur)}` : 'off'}</b></li>
        <li><span>YouTube Super Chats on stream</span><b>{settings.show_youtube ? 'on' : 'off'}</b></li>
      </ul>
    </Panel>
  );
}

export function KairChatView({ items, filter, onFilter, onlyMessages, onOnlyMessages, onHide, onReplay, onEarlier, canLoadMore, loading, error, settings, onNavigate, busyId }) {
  const groups = groupByDay(items);
  const feedRef = useRef(null);
  const stick = useRef(true);                      // follow new messages only while the creator is already at the bottom
  const lastId = items.length ? items[items.length - 1].id : 0;
  const onScroll = () => { const el = feedRef.current; if (el) stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80; };
  useEffect(() => { const el = feedRef.current; if (el && stick.current) el.scrollTop = el.scrollHeight; }, [lastId, items.length]);
  return (
    <>
      <PageHeader title="Kair Chat" blurb="Paid messages from your supporters: donation messages from verified payments, and YouTube Super Chats. Hide a message to keep its text off the stream; replay one on stream. Hiding never removes the payment or the alert." />
      <RulesCard settings={settings} onNavigate={onNavigate} />
      <Panel>
        <div className="kcf-controls">
          <div role="group" aria-label="Source">{FILTERS.map(([v, label]) => <button key={v} type="button" className={`chip${filter === v ? ' on' : ''}`} aria-pressed={filter === v} onClick={() => onFilter(v)}>{label}</button>)}</div>
          <label className="check"><input type="checkbox" checked={onlyMessages} onChange={(e) => onOnlyMessages(e.target.checked)} /> Only messages with text</label>
        </div>
        {error && <p className="error" role="alert">{error}</p>}
        {!loading && !error && items.length === 0 ? <EmptyState title="No paid messages yet">When a supporter donates with a message, or a viewer sends a Super Chat, it appears here.</EmptyState> : (
          <div className="kcf-feed" role="log" aria-live="polite" aria-label="Paid messages" ref={feedRef} onScroll={onScroll}>
            {canLoadMore && <p><button type="button" className="dx-linkbtn" onClick={onEarlier}>Load earlier messages</button></p>}
            {groups.map((g) => (
              <section key={g.label} aria-label={g.label}>
                <div className="kc-day"><span>{g.label}</span></div>
                {g.items.map((it) => {
                  const tier = it.source === 'youtube' ? 1 : tierFor({ source: it.source, amount_minor: it.amount_minor ?? 0 }, settings || { tier2_min_minor: 1e12, tier3_min_minor: 1e12 });
                  const reason = notShownReason(it, settings);
                  return (
                    <article key={it.id} className={`kcf-item${it.hidden ? ' is-hidden' : ''}`} aria-label={`${it.name || 'Someone'}, ${amountLabel(it)}`}>
                      <div className="kcf-meta">
                        <b>{it.name || 'Someone'}</b>
                        <span className={`kcf-amount tier-${tier}`}>{amountLabel(it)}</span>
                        {TIER_LABEL[tier] && <Chip kind="info">{TIER_LABEL[tier]}</Chip>}
                        <Chip kind={it.source === 'youtube' ? 'bad' : 'ok'}>{it.source === 'youtube' ? (it.kind === 'super_sticker' ? 'Super Sticker' : 'Super Chat') : 'Donation'}</Chip>
                        {isRefunded(it) && <Chip kind="warn">Refunded</Chip>}
                        {isPartlyRefunded(it) && <Chip kind="warn">Partly refunded</Chip>}
                        <time dateTime={it.created_at}>{timeLabel(it.created_at)}</time>
                      </div>
                      {it.message ? <div className="kc-msg theirs"><div className="kc-bubble">{it.message}</div></div> : <p className="muted dx-fine">No message.</p>}
                      {reason && <p className="muted dx-fine" role="note">{reason}</p>}
                      <p className="dx-actions kcf-actions">
                        <button type="button" disabled={busyId === it.id} onClick={() => onHide(it)}>{it.hidden ? 'Show text on stream' : 'Hide text from stream'}</button>
                        <button type="button" disabled={busyId === it.id || isRefunded(it)} title={isRefunded(it) ? 'A refunded donation cannot be replayed' : undefined} onClick={() => onReplay(it)}>Replay on stream</button>
                      </p>
                    </article>
                  );
                })}
              </section>
            ))}
          </div>
        )}
      </Panel>
    </>
  );
}

export default function KairChat({ onNavigate }) {
  const { settings, setNote } = useDash();
  const [filter, setFilter] = useState('');
  const [onlyMessages, setOnlyMessages] = useState(true);
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [canLoadMore, setMore] = useState(false);
  const [busyId, setBusy] = useState(null);
  const req = useRef(0);
  const pagedBack = useRef(false);               // D-1: an earlier page was requested, so the newest-page refresh must not re-offer "load earlier"

  const fetchPage = useCallback(async (before) => {
    const { data, error: e } = await supabase.rpc('kair_chat_feed', { p_limit: PAGE, p_before: before ?? null, p_source: filter || null, p_only_messages: onlyMessages });
    return { data, e };
  }, [filter, onlyMessages]);

  const refresh = useCallback(async () => {
    const id = ++req.current;
    const { data, e } = await fetchPage(null);
    if (id !== req.current) return;                 // a newer filter change superseded this request
    setLoading(false);
    if (e) { setError(`Could not load paid messages: ${e.message}`); return; }
    setError(''); setItems((prev) => mergeFeed(prev, data, filter));
    setMore((m) => moreAfterRefresh({ prev: m, pagedBack: pagedBack.current, count: data.length }));
  }, [fetchPage, filter]);
  useEffect(() => { setItems([]); setLoading(true); setMore(false); pagedBack.current = false; req.current++; }, [filter, onlyMessages]);
  // D-4: no polling while the tab is hidden; everything refreshes the moment the creator comes back.
  useEffect(() => { const stop = startPolling({ full: refresh, light: () => {}, intervalMs: 5000 }); return () => { stop(); req.current++; }; }, [refresh]);

  const act = async (it, fn, ok, apply) => {
    setBusy(it.id); const { data, error: e } = await fn(); setBusy(null);
    if (e) { setNote(e.message); return; }
    const out = ok(data); setNote(out.note);
    if (out.ok !== false && apply) setItems(apply);   // D-2: older messages are not re-read by the refresh, so update the loaded list now
    refresh();
  };
  return <KairChatView items={items} filter={filter} onFilter={setFilter} onlyMessages={onlyMessages} onOnlyMessages={setOnlyMessages} settings={settings} onNavigate={onNavigate} loading={loading} error={error} busyId={busyId} canLoadMore={canLoadMore}
    onHide={(it) => act(it, () => supabase.rpc('kair_chat_set_hidden', { p_event_id: it.id, p_hidden: !it.hidden }), () => ({ ok: true, note: it.hidden ? 'Message text will show on stream again.' : 'Message text hidden from stream.' }), (prev) => withHidden(prev, it.id, !it.hidden))}
    onReplay={(it) => act(it, () => supabase.rpc('replay_event', { p_event_id: it.id }), replayOutcome)}
    onEarlier={async () => { pagedBack.current = true; const oldest = Math.min(...items.map((x) => x.id)); const { data, e } = await fetchPage(oldest); if (e) { setError(e.message); return; } setItems((p) => mergeFeed(p, data, filter)); setMore(moreAfterEarlier(data.length)); }} />;
}
