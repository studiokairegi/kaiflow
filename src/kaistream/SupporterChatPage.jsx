import React, { useCallback, useEffect, useRef, useState } from 'react';
import { chatCall, clearToken, getToken } from './supporterApi.js';
import { Composer, MessageList } from './chat/Thread.jsx';
import { PAGE_SIZE, backoffMs, mergeMessages, sendFailure } from './chat/logic.js';
import { useOutbox } from './chat/useOutbox.js';
import './chat/chat.css';

// /messages: the supporter's private conversation with the creator. Text only. Polls while open (no accounts, no Realtime).
export default function SupporterChatPage() {
  const [token] = useState(getToken);
  const [state, setState] = useState({ messages: [], creator: '', status: 'open', blocked: false, loaded: false, ended: false, error: '' });
  const [earlier, setEarlier] = useState({ loading: false, done: false });
  const last = useRef(0);
  const alive = useRef(true);
  const msgsRef = useRef([]); msgsRef.current = state.messages;

  const poll = useCallback(async (signal) => {
    const r = await chatCall('messages', last.current ? { token, after: last.current } : { token }, signal);
    if (!alive.current || signal?.aborted) return 'stop';
    if (r.status === 401) { clearToken(); setState((s) => ({ ...s, ended: true, loaded: true })); return 'stop'; }
    if (r.status !== 200) { setState((s) => ({ ...s, loaded: true, error: r.json.error || 'Could not load messages.' })); return 'retry'; }
    const incoming = r.json.messages || [];
    setState((s) => { const merged = mergeMessages(s.messages, incoming); last.current = merged.length ? merged[merged.length - 1].id : 0; return { ...s, messages: merged, creator: r.json.creator_name || s.creator, status: r.json.conversation_status, blocked: !!r.json.blocked, loaded: true, error: '' }; });
    return 'ok';
  }, [token]);

  useEffect(() => {
    alive.current = true;
    if (!token) { setState((s) => ({ ...s, loaded: true })); return undefined; }
    let timer = null, ctrl = null, failures = 0, waiting = false;
    const loop = async () => {
      if (document.hidden) { waiting = true; return; }   // nobody is looking at this page: do not poll (becoming visible resumes at once)
      waiting = false;
      ctrl = new AbortController();
      const res = await poll(ctrl.signal);
      if (!alive.current || res === 'stop') return;
      failures = res === 'retry' ? failures + 1 : 0;
      timer = setTimeout(loop, backoffMs(failures)); // one request at a time; backs off when the network is bad
    };
    const onVisible = () => { if (!document.hidden && waiting) { clearTimeout(timer); loop(); } };
    document.addEventListener('visibilitychange', onVisible);
    loop();
    return () => { alive.current = false; clearTimeout(timer); ctrl?.abort(); document.removeEventListener('visibilitychange', onVisible); };
  }, [token, poll]);

  const send = useCallback(async (body, key) => {
    const r = await chatCall('send', { token, body, client_key: key });
    if (r.status === 200) return;
    if (r.status === 401) { clearToken(); setState((s) => ({ ...s, ended: true })); throw sendFailure('This device is no longer signed in.'); }
    // ANY other answer (closed, blocked, rejected, rate limited, server error, no network) is a failure that KEEPS the message, with the
    // server's reason, Retry and Discard. Nothing the supporter wrote is ever dropped silently.
    throw sendFailure(r.json.error || (r.status === 0 ? 'Network problem. Check your connection, then retry.' : 'Your message could not be sent.'));
  }, [token]);
  const outbox = useOutbox(send, () => poll());

  // Older messages: the first page is the latest 50; this walks back through the rest.
  const loadEarlier = useCallback(async () => {
    const first = msgsRef.current[0]; if (!first) return;
    setEarlier((e) => ({ ...e, loading: true }));
    const r = await chatCall('messages', { token, before: first.id });
    if (!alive.current) return;
    if (r.status === 401) { clearToken(); setState((s) => ({ ...s, ended: true })); return; }
    if (r.status !== 200) { setEarlier({ loading: false, done: false }); setState((s) => ({ ...s, error: r.json.error || 'Could not load earlier messages.' })); return; }
    const older = r.json.messages || [];
    setState((s) => ({ ...s, messages: mergeMessages(s.messages, older) }));
    setEarlier({ loading: false, done: older.length < PAGE_SIZE });
  }, [token]);

  if (!state.loaded) return <main className="card"><p>Loading…</p></main>;
  if (!token || state.ended) {
    return (
      <main className="card">
        <h1>Messages</h1>
        <p>{state.ended ? 'This device is no longer signed in to messaging.' : 'Private messaging opens after you make a donation.'}</p>
        <p className="muted">Donate, then use “Message the creator” on the confirmation page to open your conversation. Messaging works on up to 3 devices.</p>
        <p><a href="/kaistream">Go to the donation page</a></p>
      </main>
    );
  }
  const closed = state.status === 'closed' || state.blocked;
  return (
    <main className="kc-page">
      <header className="kc-head">
        <div><h1>{state.creator || 'Creator'}</h1><p className="muted">Private conversation. Only you and the creator can see these messages.</p></div>
        <button type="button" onClick={async () => { await chatCall('logout', { token }); clearToken(); window.location.assign('/kaistream'); }}>Sign out of this device</button>
      </header>
      <MessageList messages={state.messages} outbox={outbox.items} mine="supporter" onRetry={outbox.retry} onDiscard={outbox.discard} earlier={{ show: state.messages.length >= PAGE_SIZE && !earlier.done, loading: earlier.loading, onClick: loadEarlier }} emptyText="Say hello! Your first message goes straight to the creator." />
      <Composer onSend={outbox.add} disabled={closed} disabledText={state.blocked ? 'Messaging is not available.' : 'This conversation is closed.'} error={state.error} />
    </main>
  );
}
