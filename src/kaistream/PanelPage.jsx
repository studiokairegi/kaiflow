import React, { useEffect, useRef, useState } from 'react';
import { panelFeed, money } from './api.js';
import { burst } from './effects.js';

const HEX = /^#[0-9a-fA-F]{6}$/;

// Second OBS Browser Source (suggested 400x600): live goal bar, top supporters, recent donations.
export default function PanelPage({ token }) {
  const [d, setD] = useState(null);
  const [cheer, setCheer] = useState(false);
  const canvas = useRef(null);

  useEffect(() => { document.body.classList.add('overlay'); return () => document.body.classList.remove('overlay'); }, []);
  useEffect(() => {
    let dead = false, prev = null, failures = 0, timer = null, cheerTimer = null, ctrl = null, stopFx = null;
    async function tick() {
      timer = null;
      ctrl = new AbortController();
      try {
        const r = await panelFeed(token, ctrl.signal);
        if (dead) return;
        failures = 0;
        const g = r.goal;
        // Celebrate the moment the goal is crossed (not on page load if it was already reached).
        if (g && prev !== null && prev < g.target_minor && g.raised_minor >= g.target_minor && canvas.current) {
          stopFx?.(); stopFx = burst(canvas.current, 'fireworks'); setCheer(true);
          clearTimeout(cheerTimer); cheerTimer = setTimeout(() => setCheer(false), 8000);
        }
        prev = g ? g.raised_minor : null;
        setD(r);
      } catch (e) {
        if (dead) return;
        if (e?.status === 401) return;               // wrong/rotated token: stop polling
        failures++;
      }
      if (!dead) timer = setTimeout(tick, failures ? Math.min(4000 * 2 ** failures, 30000) : 4000); // one request at a time
    }
    tick();
    return () => { dead = true; clearTimeout(timer); clearTimeout(cheerTimer); ctrl?.abort(); stopFx?.(); };
  }, [token]);

  if (!d) return null;
  const g = d.goal, pct = g ? Math.min(100, Math.round((g.raised_minor / g.target_minor) * 100)) : 0;
  const accent = HEX.test(d.settings?.accent || '') ? d.settings.accent : '#ff5a8a';
  return (
    <div className="panel-ov" style={/** @type {any} */ ({ '--accent': accent })}>
      <canvas ref={canvas} className="fx" />
      {g && (
        <div className="goal">
          <div className="goal-head"><span>{cheer ? '🎉 Goal reached!' : g.title}</span><span>{pct}%</span></div>
          <div className="bar"><div className="fill" style={{ width: `${pct}%` }} /></div>
          <div className="goal-foot">{money(g.raised_minor, d.currency)} / {money(g.target_minor, d.currency)}</div>
        </div>
      )}
      {d.top.length > 0 && <div className="list"><h3>Top supporters</h3>{d.top.map((t, i) => <div key={i} className="row"><span>{i + 1}. {t.name}</span><b>{money(t.total_minor, d.currency)}</b></div>)}</div>}
      {d.recent.length > 0 && <div className="list"><h3>Latest</h3>{d.recent.map((t, i) => <div key={i} className="row"><span>{t.name}</span><b>{money(t.amount_minor, t.currency)}</b></div>)}</div>}
    </div>
  );
}
