import React, { useEffect, useRef, useState } from 'react';
import Icon from './icons.jsx';
import { SECTIONS, pathFor } from './nav.js';

// Sidebar on desktop; on small screens a top bar with a drawer. Landmarks, skip link, aria-current and Escape-to-close
// keep it usable with keyboard and screen readers.
export default function Shell({ section, onNavigate, name, note, badges = {}, children }) {
  const [open, setOpen] = useState(false);
  const mainRef = useRef(null);
  const toggleRef = useRef(null);

  // Close the drawer and put keyboard focus back on the menu button, so it is never left inside a hidden drawer.
  const closeDrawer = (returnFocus) => { setOpen(false); if (returnFocus) toggleRef.current?.focus(); };

  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e) => { if (e.key === 'Escape') closeDrawer(true); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);

  // While the drawer is open the page behind it must not take focus (it is covered by the scrim).
  useEffect(() => { if (mainRef.current) mainRef.current.inert = open; }, [open]);

  // Widening the window past the drawer breakpoint (rotating a tablet) must not leave the page inert behind a static sidebar.
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return undefined;
    const mq = window.matchMedia('(max-width: 860px)');
    const onChange = () => { if (!mq.matches) setOpen(false); };
    mq.addEventListener?.('change', onChange);
    return () => mq.removeEventListener?.('change', onChange);
  }, []);

  const go = (e, id) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.button === 1) return; // let the browser open it in a new tab
    e.preventDefault();
    setOpen(false);
    onNavigate(id);
    mainRef.current?.focus({ preventScroll: true });
  };

  return (
    <div className="dx">
      <a className="dx-skip" href="#dx-main">Skip to content</a>
      <header className="dx-top">
        <button type="button" className="dx-iconbtn" aria-label={open ? 'Close menu' : 'Open menu'} aria-expanded={open} aria-controls="dx-nav" ref={toggleRef} onClick={() => setOpen((o) => !o)}>
          <Icon name={open ? 'close' : 'menu'} />
        </button>
        <span className="dx-brand-name">{name}</span>
      </header>
      {open && <div className="dx-scrim" onClick={() => closeDrawer(true)} aria-hidden="true" />}
      <nav id="dx-nav" className={`dx-side${open ? ' open' : ''}`} aria-label="Dashboard">
        <div className="dx-brand"><span className="dx-logo" aria-hidden="true">K</span><span className="dx-brand-name">{name}</span></div>
        <ul>
          {SECTIONS.map((s) => (
            <li key={s.id}>
              <a href={pathFor(s.id)} onClick={(e) => go(e, s.id)} aria-current={s.id === section ? 'page' : undefined} className={s.id === section ? 'on' : ''}>
                <Icon name={s.icon} /><span>{s.label}</span>
                {badges[s.id] > 0 && <span className="kc-badge dx-navbadge" aria-label={`${badges[s.id]} conversation${badges[s.id] === 1 ? '' : 's'} with unread messages`}>{badges[s.id]}</span>}
              </a>
            </li>
          ))}
        </ul>
      </nav>
      <main id="dx-main" className="dx-main" tabIndex={-1} ref={mainRef}>
        <div className="dx-note" role="status" aria-live="polite">{note}</div>
        {children}
      </main>
    </div>
  );
}
