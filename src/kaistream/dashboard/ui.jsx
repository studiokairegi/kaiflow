import React, { useState, useId } from 'react';
import Icon from './icons.jsx';

export function PageHeader({ title, blurb, children = null }) {
  return (
    <header className="dx-head">
      <div><h1>{title}</h1>{blurb && <p className="muted">{blurb}</p>}</div>
      {children && <div className="dx-head-actions">{children}</div>}
    </header>
  );
}

// kind: ok | warn | bad | idle | info. Colour is never the only signal: the label text always carries the meaning.
export const Chip = ({ kind = 'idle', children }) => <span className={`dx-chip dx-chip-${kind}`}>{children}</span>;

export const STATUS_KIND = { succeeded: 'ok', pending: 'warn', failed: 'bad', abandoned: 'idle', needs_review: 'warn', refunded: 'info' };
export const StatusChip = ({ status }) => <Chip kind={STATUS_KIND[status] || 'idle'}>{String(status).replace('_', ' ')}</Chip>;

export function Stat({ label, value, hint = undefined }) {
  return <div className="dx-stat"><span>{label}</span><b>{value}</b>{hint && <small>{hint}</small>}</div>;
}

export function Panel({ title = undefined, aside = undefined, children = null, id = undefined }) {
  return (
    <section className="dx-panel" aria-labelledby={id ? `${id}-t` : undefined}>
      {(title || aside) && <div className="dx-panel-head">{title && <h2 id={id ? `${id}-t` : undefined}>{title}</h2>}{aside}</div>}
      {children}
    </section>
  );
}

export function EmptyState({ title = undefined, children = null }) {
  return <div className="dx-empty"><b>{title}</b>{children && <p className="muted">{children}</p>}</div>;
}

// Honest placeholder for sections whose backend does not exist yet. It never shows invented data.
export function NotBuilt({ title, children }) {
  return (
    <Panel>
      <EmptyState title={title}>{children}</EmptyState>
    </Panel>
  );
}

export function CopyField({ label, value }) {
  const id = useId();
  const [state, setState] = useState('');
  async function copy() {
    try { await navigator.clipboard.writeText(value); setState('Copied'); } catch { setState('Select the text and copy it'); }
    setTimeout(() => setState(''), 2500);
  }
  // The label belongs to the input only. Wrapping the button and the status line inside it made the field read as
  // "<label> Copy <label>" to a screen reader.
  return (
    <div className="dx-copy">
      <label htmlFor={id}>{label}</label>
      <span className="dx-copy-row">
        <input id={id} readOnly value={value} onFocus={(e) => e.target.select()} />
        <button type="button" onClick={copy} aria-label={`Copy ${label}`}><Icon name="copy" size={16} /> Copy</button>
      </span>
      <span className="muted dx-copy-state" role="status" aria-live="polite">{state}</span>
    </div>
  );
}
