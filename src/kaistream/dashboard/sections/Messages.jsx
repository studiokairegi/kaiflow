import React, { useCallback, useEffect, useRef, useState } from 'react';
import { money, supabase } from '../../api.js';
import { Composer, MessageList } from '../../chat/Thread.jsx';
import { PAGE_SIZE, UUID_RE, apostropheVariants, dayLabel, mergeMessages, sanitizeLiteralSearch, sendFailure, timeLabel } from '../../chat/logic.js';
import { useOutbox } from '../../chat/useOutbox.js';
import { fmtDate } from '../format.js';
import { startPolling } from '../polling.js';
import { DASH_TZ } from '../ranges.js';
import { useDash } from '../context.js';
import { Chip, EmptyState, PageHeader } from '../ui.jsx';
import '../../chat/chat.css';

// Nairobi time, like the Overview and Donations.
const when = (iso) => (iso ? `${dayLabel(iso, new Date(), DASH_TZ)}, ${timeLabel(iso, DASH_TZ)}` : '');

export function InboxList({ items, selectedId, onSelect, search, onSearch, loading, error }) {
  return (
    <div className="kc-side">
      <div className="kc-search" role="search"><label className="dx-sr" htmlFor="kc-q">Search conversations</label>
        <input id="kc-q" type="search" placeholder="Search name, email or message" value={search} onChange={(e) => onSearch(e.target.value)} /></div>
      {error && <p className="error kc-note" role="alert" style={{ padding: '8px 12px' }}>{error}</p>}
      {!loading && !error && items.length === 0 ? <EmptyState title={search ? 'No conversations match' : 'No messages yet'}>{search ? 'Try a different search.' : 'Supporters can message you after a verified donation.'}</EmptyState> : (
        <ul className="kc-convs">
          {items.map((c) => (
            <li key={c.id}>
              <button type="button" className="kc-conv" aria-current={c.id === selectedId} onClick={() => onSelect(c.id)}>
                <span className="kc-conv-top"><span className="kc-conv-name">{c.name}{c.blocked ? ' (blocked)' : ''}</span><small>{when(c.last_message_at)}</small></span>
                <span className="kc-conv-top"><span className="kc-conv-prev">{c.last_preview}</span>{c.unread > 0 && <span className="kc-badge" aria-label={`${c.unread} unread`}>{c.unread}</span>}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function ConversationPane({ detail, older, outbox, onRetry, onDiscard, onSend, onBack, onToggleStatus, onToggleBlock, onMarkUnread, onEarlier, earlier = { loading: false, done: false }, loadError }) {
  if (loadError) return <div className="kc-main"><p className="error" role="alert">{loadError}</p></div>;
  if (!detail) return <div className="kc-main"><p className="kc-pick muted">Loading…</p></div>;
  const { conversation: c, supporter: s, donations: d } = detail;
  const messages = mergeMessages(older, detail.messages);
  const sum = d.summary || { count: 0, gross_minor: 0, currency: 'KES' };
  return (
    <div className="kc-main">
      <div className="kc-bar">
        <div>
          <button type="button" className="kc-back dx-linkbtn" onClick={onBack}>← All conversations</button>
          <h2>{s.name} {c.status === 'closed' && <Chip kind="idle">Closed</Chip>} {s.blocked && <Chip kind="bad">Blocked</Chip>}</h2>
          <p className="kc-info">{s.email}</p>
          <p className="kc-info">Verified donations: <b>{sum.count}</b>{sum.count ? <> · {money(sum.gross_minor, sum.currency || 'KES')}</> : null}</p>
        </div>
        <p className="dx-actions">
          <button type="button" onClick={onMarkUnread}>Mark unread</button>
          <button type="button" onClick={onToggleStatus}>{c.status === 'closed' ? 'Reopen' : 'Close'}</button>
          <button type="button" onClick={onToggleBlock}>{s.blocked ? 'Unblock' : 'Block'}</button>
        </p>
      </div>
      {d.recent.length > 0 && (
        <details className="dx-fine"><summary>Donation history ({d.recent.length})</summary>
          <ul className="dx-list">{d.recent.map((x) => <li key={x.id}><span>{x.paid_at ? fmtDate(x.paid_at) : ''} {x.message ? `· “${x.message}”` : ''}</span><b>{money(x.amount_minor, x.currency)}</b></li>)}</ul>
        </details>
      )}
      <MessageList messages={messages} outbox={outbox} mine="creator" onRetry={onRetry} onDiscard={onDiscard} tz={DASH_TZ} emptyText="No messages."
        earlier={{ show: messages.length >= PAGE_SIZE && !earlier.done, loading: earlier.loading, onClick: onEarlier }} />
      <Composer onSend={onSend} disabled={s.blocked} disabledText="Unblock this supporter to reply." placeholder="Write a reply" />
    </div>
  );
}

export function MessagesView({ list, search, onSearch, selectedId, onSelect, pane }) {
  return (
    <>
      <PageHeader title="Supporter Messages" blurb="Private one-to-one conversations with supporters who have a verified donation. These are never shown on stream or in any public feed." />
      <div className={`kc-inbox${selectedId ? ' has-sel' : ''}`}>
        <InboxList items={list.items} selectedId={selectedId} onSelect={onSelect} search={search} onSearch={onSearch} loading={list.loading} error={list.error} />
        {selectedId ? pane : <div className="kc-main"><p className="kc-pick muted">Select a conversation.</p></div>}
      </div>
    </>
  );
}

export default function Messages() {
  const { setNote, refreshUnread } = useDash();
  const [search, setSearch] = useState('');
  const [q, setQ] = useState('');
  const [list, setList] = useState({ items: [], loading: true, error: '' });
  const [selectedId, setSelectedId] = useState(() => { const c = new URLSearchParams(window.location.search).get('c'); return UUID_RE.test(c || '') ? c : null; });
  const [detail, setDetail] = useState(null);
  const [older, setOlder] = useState([]);
  const [loadError, setLoadError] = useState('');
  const [earlier, setEarlier] = useState({ loading: false, done: false });
  const listReq = useRef(0), detReq = useRef(0);
  const hold = useRef(null);   // the conversation the creator explicitly marked unread: do not auto-mark it read again while it stays open

  useEffect(() => { const t = setTimeout(() => setQ(sanitizeLiteralSearch(search)), 300); return () => clearTimeout(t); }, [search]);

  const loadList = useCallback(async () => {
    const id = ++listReq.current;
    // A term with an apostrophe is searched in both spellings (straight and curly) and the results merged.
    const results = await Promise.all((q ? apostropheVariants(q) : [null]).map((t) => supabase.rpc('creator_list_conversations', { p_search: t, p_limit: PAGE_SIZE })));
    if (id !== listReq.current) return;
    const failed = results.find((r) => r.error);
    const seen = new Set();
    const items = failed ? [] : results.flatMap((r) => r.data || []).filter((c) => !seen.has(c.id) && seen.add(c.id)).sort((a, b) => String(b.last_message_at).localeCompare(String(a.last_message_at))).slice(0, PAGE_SIZE);
    setList({ items, loading: false, error: failed ? `Could not load conversations: ${failed.error.message}` : '' });
  }, [q]);
  // Every 5 s while the tab is visible; a hidden tab does no work here (the shell keeps the unread count current) and catches up on return.
  useEffect(() => { const stop = startPolling({ full: loadList, light: () => {}, intervalMs: 5000 }); return () => { stop(); listReq.current++; }; }, [loadList]);

  const loadDetail = useCallback(async (id) => {
    const rid = ++detReq.current;
    const { data, error } = await supabase.rpc('creator_get_conversation', { p_conversation_id: id, p_limit: 50 });
    if (rid !== detReq.current) return;
    if (error) { setLoadError(`Could not load this conversation: ${error.message}`); return; }
    setLoadError(''); setDetail(data);
    if (data.conversation.unread > 0 && document.visibilityState === 'visible' && hold.current !== id) {   // reading it marks it read (unless it was just marked unread on purpose)
      await supabase.rpc('creator_mark_read', { p_conversation_id: id, p_unread: false });
      loadList(); refreshUnread?.();
    }
  }, [loadList, refreshUnread]);
  useEffect(() => { hold.current = null; setEarlier({ loading: false, done: false }); }, [selectedId]);   // only SWITCHING conversations clears the hold
  useEffect(() => {
    setDetail(null); setOlder([]); setLoadError('');
    if (!selectedId) return undefined;
    const stop = startPolling({ full: () => loadDetail(selectedId), light: () => {}, intervalMs: 3000 });
    return () => { stop(); detReq.current++; };
  }, [selectedId, loadDetail]);

  const select = (id) => { setSelectedId(id); const u = new URL(window.location.href); if (id) u.searchParams.set('c', id); else u.searchParams.delete('c'); window.history.replaceState(null, '', u); };

  const send = useCallback(async (body, key) => {
    const { data, error } = await supabase.rpc('creator_send_message', { p_conversation_id: selectedId, p_body: body, p_client_key: key });
    // Any failure THROWS, so the message stays in the list with its reason, Retry and Discard (it used to be cleared and lost).
    if (error) throw sendFailure(error.message);
    if (data.status === 'ok') return;
    throw sendFailure(data.status === 'blocked' ? 'Unblock this supporter to reply.' : 'That message could not be sent.');
  }, [selectedId]);
  const outbox = useOutbox(send, () => { loadDetail(selectedId); loadList(); refreshUnread?.(); });

  const act = async (fn, msg) => { const { error } = await fn(); setNote(error ? error.message : msg); await loadDetail(selectedId); loadList(); refreshUnread?.(); };
  const pane = (
    <ConversationPane detail={detail} older={older} outbox={outbox.items} onRetry={outbox.retry} onDiscard={outbox.discard} onSend={outbox.add} onBack={() => select(null)} loadError={loadError} earlier={earlier}
      onMarkUnread={() => { hold.current = selectedId; act(() => supabase.rpc('creator_mark_read', { p_conversation_id: selectedId, p_unread: true }), 'Marked unread.'); }}
      onToggleStatus={() => act(() => supabase.rpc('creator_set_conversation_status', { p_conversation_id: selectedId, p_status: detail.conversation.status === 'closed' ? 'open' : 'closed' }), 'Conversation updated.')}
      onToggleBlock={() => { const blocking = !detail.supporter.blocked; if (blocking && !window.confirm('Block this supporter? Their messaging sessions end immediately.')) return; act(() => supabase.rpc('creator_set_blocked', { p_supporter_id: detail.supporter.id, p_blocked: blocking }), blocking ? 'Supporter blocked.' : 'Supporter unblocked.'); }}
      onEarlier={async () => {
        const first = mergeMessages(older, detail.messages)[0]; if (!first) return;
        setEarlier((e) => ({ ...e, loading: true }));
        const { data, error } = await supabase.rpc('creator_get_conversation', { p_conversation_id: selectedId, p_before: first.id, p_limit: PAGE_SIZE });
        if (error || !data) { setEarlier({ loading: false, done: false }); setNote(error ? error.message : 'Could not load earlier messages.'); return; }
        setOlder((o) => mergeMessages(o, data.messages)); setEarlier({ loading: false, done: data.messages.length < PAGE_SIZE });
      }} />
  );
  return <MessagesView list={list} search={search} onSearch={setSearch} selectedId={selectedId} onSelect={select} pane={pane} />;
}
