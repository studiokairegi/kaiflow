import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { MAX_CHARS, canSend, groupByDay, timeLabel } from './logic.js';

// Text-only conversation view. All text is rendered as React text nodes (line breaks via CSS), never as HTML.
// `mine` is the sender role shown on the right ('supporter' on the supporter page, 'creator' in the dashboard).
export function MessageList({ messages, outbox = [], mine, onRetry, onDiscard, emptyText = undefined, tz = undefined, earlier = undefined }) {
  const end = useRef(null), listRef = useRef(null), prev = useRef({ first: null, last: 0, scroller: null, height: 0 });
  const last = messages.length ? messages[messages.length - 1].id : 0;
  useEffect(() => { end.current?.scrollIntoView?.({ block: 'end' }); }, [last, outbox.length]);
  // Older messages added ABOVE must not move what the person is reading. Whichever element is really scrolling (the list itself in the
  // creator's inbox, the whole page on the supporter's screen) is kept anchored by the height that was added above.
  useLayoutEffect(() => {
    const el = listRef.current; if (!el) return;
    const scroller = el.scrollHeight > el.clientHeight + 1 ? el : (document.scrollingElement || document.documentElement);
    const first = messages.length ? messages[0].id : null, p = prev.current;
    if (p.first !== null && first !== null && first < p.first && last === p.last && p.scroller) p.scroller.scrollTop += p.scroller.scrollHeight - p.height;
    prev.current = { first, last, scroller, height: scroller.scrollHeight };
  });
  const groups = groupByDay(messages, new Date(), tz);
  return (
    <div className="kc-list" role="log" aria-live="polite" aria-label="Conversation" ref={listRef}>
      {earlier?.show && <p className="kc-earlier"><button type="button" className="dx-linkbtn" onClick={earlier.onClick} disabled={earlier.loading}>{earlier.loading ? 'Loading…' : 'Load earlier messages'}</button></p>}
      {messages.length === 0 && outbox.length === 0 && <p className="kc-empty muted">{emptyText || 'No messages yet.'}</p>}
      {groups.map((g) => (
        <section key={g.label} aria-label={g.label}>
          <div className="kc-day"><span>{g.label}</span></div>
          {g.items.map((m) => (
            <div key={m.id} className={`kc-msg ${m.sender === mine ? 'mine' : 'theirs'}`}>
              <div className="kc-bubble">{m.body}</div>
              <time dateTime={m.created_at}>{timeLabel(m.created_at, tz)}</time>
            </div>
          ))}
        </section>
      ))}
      {outbox.map((o) => (
        <div key={o.key} className="kc-msg mine pending">
          <div className="kc-bubble">{o.body}</div>
          <span className="kc-state" role={o.status === 'failed' ? 'alert' : undefined}>
            {o.status === 'failed'
              ? <>Not sent{o.reason ? `: ${o.reason}` : '.'} <button type="button" className="dx-linkbtn" onClick={() => onRetry(o.key)}>Retry</button>{onDiscard && <> · <button type="button" className="dx-linkbtn" onClick={() => onDiscard(o.key)}>Discard</button></>}</>
              : 'Sending…'}
          </span>
        </div>
      ))}
      <div ref={end} />
    </div>
  );
}

export function Composer({ onSend, disabled, disabledText, placeholder = 'Write a message', error = undefined }) {
  const [text, setText] = useState('');
  const ok = !disabled && canSend(text);
  const submit = () => { if (!ok) return; onSend(text); setText(''); };
  return (
    <div className="kc-composer">
      {disabled && disabledText && <p className="muted kc-note" role="status">{disabledText}</p>}
      {error && <p className="error kc-note" role="alert">{error}</p>}
      <div className="kc-row">
        <label className="dx-sr" htmlFor="kc-input">Message</label>
        <textarea id="kc-input" rows={2} maxLength={MAX_CHARS} value={text} disabled={disabled} placeholder={placeholder}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); submit(); } }} />
        <button type="button" className="primary dx-auto" disabled={!ok} onClick={submit}>Send</button>
      </div>
      <small className="muted">Enter sends · Shift+Enter adds a line · {text.length}/{MAX_CHARS}</small>
    </div>
  );
}
