import React, { useEffect, useRef, useState } from 'react';
import { overlayFeed, money } from './api.js';
import { burst } from './effects.js';
import { play } from './sounds.js';
import { clean } from './moderation.js';
import { speak, stopSpeaking, currencyWords } from './tts.js';
import { createOverlayEngine, DEFAULTS } from './overlayEngine.js';

const POSITIONS = ['top-left', 'top-center', 'top-right', 'bottom-left', 'bottom-center', 'bottom-right'];
const HEX = /^#[0-9a-fA-F]{6}$/;

// OBS Browser Source page. Transparent background. All text is rendered as React text nodes (never HTML).
export default function OverlayPage({ token }) {
  const [alert, setAlert] = useState(null);
  const [settings, setSettings] = useState(DEFAULTS);
  const canvas = useRef(null);

  useEffect(() => { document.body.classList.add('overlay'); return () => document.body.classList.remove('overlay'); }, []);

  useEffect(() => {
    const engine = createOverlayEngine({
      fetchFeed: (since, signal) => overlayFeed(token, since, signal),
      onAlert: setAlert, onSettings: setSettings, onFatal: (why) => console.warn('overlay stopped:', why),
      play, burst, speak, stopSpeaking, clean, currencyWords, getCanvas: () => canvas.current,
    });
    engine.start();
    return () => engine.stop(); // cancels timers, the in-flight request, effects and speech
  }, [token]);

  const yt = alert?.source === 'youtube';
  const accent = HEX.test(settings.accent) ? settings.accent : DEFAULTS.accent;
  const pos = POSITIONS.includes(settings.position) ? settings.position : DEFAULTS.position;
  return (
    <>
      <canvas ref={canvas} className="fx" />
      {alert && (
        <div className={`alert pos-${pos} tier-${alert.tier}`} style={/** @type {any} */ ({ '--accent': accent })}>
          {yt && <div className="alert-tag">YouTube</div>}
          {alert.label && <div className="alert-tag">{alert.label}</div>}
          <div className="alert-title">
            <strong>{alert.name}</strong> {yt ? (alert.kind === 'super_sticker' ? 'sent a Super Sticker' : 'sent a Super Chat') : 'donated'}{' '}
            <strong>{yt ? alert.display : money(alert.amount_minor, alert.currency)}</strong>
          </div>
          {alert.message ? <div className="alert-msg">{alert.message}</div> : null}
        </div>
      )}
    </>
  );
}
