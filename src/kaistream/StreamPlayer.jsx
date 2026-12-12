import React, { useEffect, useState } from 'react';

// Floating live-stream player. One iframe, never remounted, so playback does not restart when it grows or shrinks.
// mini: small corner player (tap it to expand) | full: large view with "Back to donating" | closed: small "Watch live" pill.
export default function StreamPlayer({ id }) {
  const [mode, setMode] = useState('mini');
  // The large view covers the page like a dialog, so Escape must leave it (the "Back to donating" button is the other way out).
  useEffect(() => {
    if (mode !== 'full') return undefined;
    const onKey = (e) => { if (e.key === 'Escape') setMode('mini'); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [mode]);
  if (!id) return null;
  const src = `https://www.youtube-nocookie.com/embed/${id}?autoplay=1&mute=1&playsinline=1&rel=0&modestbranding=1`;
  if (mode === 'closed') return <button className="sp-pill" onClick={() => setMode('mini')}>📺 Watch live</button>;
  return (
    <>
      {mode === 'full' && <div className="sp-backdrop" onClick={() => setMode('mini')} aria-hidden="true" />}
      <div className={`sp sp-${mode}`}>
        <div className="sp-bar">
          <span><span className="dot on" /> LIVE</span>
          <span className="sp-actions">
            {mode === 'full' ? <button onClick={() => setMode('mini')}>Back to donating</button> : <button onClick={() => setMode('full')}>Expand</button>}
            <a href={`https://www.youtube.com/watch?v=${id}`} target="_blank" rel="noopener noreferrer">Open on YouTube ↗</a>
            <button aria-label="Close player" onClick={() => setMode('closed')}>✕</button>
          </span>
        </div>
        <div className="sp-frame">
          <iframe src={src} title="Live stream" allow="autoplay; picture-in-picture; encrypted-media; fullscreen" allowFullScreen referrerPolicy="strict-origin-when-cross-origin" />
          {mode === 'mini' && <button className="sp-catch" aria-label="Expand stream" onClick={() => setMode('full')} />}
        </div>
      </div>
    </>
  );
}
