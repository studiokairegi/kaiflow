// Alert queue + polling loop for the OBS overlay, kept free of React so it can be tested.
// Guarantees: one alert at a time (explicit phase machine), no overlapping feed requests, duplicate event ids are
// ignored, every timer/request is cancelled on stop(), network failures back off instead of hammering.
export const DEFAULTS = {
  duration_ms: 7000, accent: '#ff5a8a', show_message: true, position: 'top-center', show_youtube: true, min_amount_minor: 0, message_min_minor: 0,
  sound: true, volume: 0.7, tts: false, tts_min_minor: 50000, blocked_words: [], tier2_min_minor: 100000, tier3_min_minor: 500000,
  fireworks_min_minor: 100000, paused: false, skip_nonce: 0,
};
// Alerts scale with the amount: bigger gift, bigger sound, effect and stage time.
export const TIERS = {
  1: { sound: 'ding', effect: 'none', mult: 1, label: '' },
  2: { sound: 'chime', effect: 'confetti', mult: 1.3, label: 'Big support!' },
  3: { sound: 'fanfare', effect: 'fireworks', mult: 1.8, label: 'LEGENDARY' },
};
export const tierFor = (p, s) => (p.source === 'youtube' ? 1 : p.amount_minor >= s.tier3_min_minor ? 3 : p.amount_minor >= s.tier2_min_minor ? 2 : 1);

const MAX_QUEUE = 100, MAX_SEEN = 500, POLL_MS = 2000, GAP_MS = 600, REQUEST_TIMEOUT_MS = 8000, MAX_BACKOFF_MS = 30000;

export function createOverlayEngine(d) {
  const T = { set: (f, ms) => globalThis.setTimeout(f, ms), clear: (id) => globalThis.clearTimeout(id) };
  let dead = false, started = false, cursor = 0, phase = 'idle', skipSeen = null, stopFx = null, failures = 0;
  let live = DEFAULTS, ctrl = null, pollTimer = null, showTimer = null, speakTimer = null, gapTimer = null;
  const queue = [], seen = new Set();

  function finish() {
    if (phase !== 'showing') return;                 // a second "skip" or a late timer can never double-advance the queue
    T.clear(showTimer); T.clear(speakTimer); showTimer = speakTimer = null;
    stopFx?.(); stopFx = null; d.stopSpeaking?.();
    d.onAlert(null);
    phase = 'gap';
    gapTimer = T.set(() => { gapTimer = null; phase = 'idle'; next(); }, GAP_MS);
  }

  function next() {
    if (dead || phase !== 'idle' || live.paused || !queue.length) return; // paused: alerts wait in the queue, nothing is lost
    const p = queue.shift(), s = live, tier = tierFor(p, s), cfg = TIERS[tier];
    const name = d.clean(p.name, s.blocked_words) || 'Someone';
    const message = s.show_message && p.message ? d.clean(p.message, s.blocked_words) : '';
    const yt = p.source === 'youtube';
    phase = 'showing';
    d.onAlert({ ...p, name, message, tier, label: cfg.label });
    if (s.sound) d.play?.(cfg.sound, s.volume);
    const fx = p.effect && p.effect !== 'none' ? p.effect : cfg.effect;
    const canvas = d.getCanvas?.();
    if (fx !== 'none' && canvas) stopFx = d.burst?.(canvas, fx) ?? null;
    if (s.tts && (yt || p.amount_minor >= s.tts_min_minor)) {
      const amt = yt ? p.display : `${Math.round(p.amount_minor / 100)} ${d.currencyWords?.(p.currency) ?? p.currency}`;
      speakTimer = T.set(() => d.speak?.(`${name} ${yt ? 'sent' : 'donated'} ${amt}. ${message}`, s.volume), 700);
    }
    showTimer = T.set(finish, (s.duration_ms || 7000) * cfg.mult);
  }

  function ingest(r) {
    live = { ...DEFAULTS, ...r.settings };
    d.onSettings?.(live);
    if (skipSeen === null) skipSeen = live.skip_nonce;
    else if (live.skip_nonce !== skipSeen) { skipSeen = live.skip_nonce; finish(); } // streamer pressed "Skip"
    for (const ev of r.events ?? []) {
      cursor = Math.max(cursor, Number(ev.id) || 0);     // always advance, even for alerts we filter out
      if (seen.has(ev.id)) continue;                      // duplicate delivery of the same event: never show twice
      seen.add(ev.id);
      if (seen.size > MAX_SEEN) seen.delete(seen.values().next().value);
      const p = { ...ev.payload, type: ev.type };
      if (p.source !== 'youtube' && !p.test && p.amount_minor < (live.min_amount_minor || 0)) continue;
      queue.push(p);
      if (queue.length > MAX_QUEUE) queue.shift();
    }
    if (Number.isSafeInteger(r.cursor)) cursor = Math.max(cursor, r.cursor);
    next();
  }

  async function tick() {
    pollTimer = null;
    if (dead) return;
    ctrl = new AbortController();
    const to = T.set(() => ctrl.abort(), REQUEST_TIMEOUT_MS);
    try {
      const r = await d.fetchFeed(cursor, ctrl.signal);
      if (dead) return;
      failures = 0; ingest(r);
    } catch (e) {
      if (dead) return;
      if (e?.status === 401) { d.onFatal?.('invalid-token'); return; } // token was rotated or is wrong: polling can never succeed
      failures++;                                                        // network blip: back off, keep the queue running
    } finally { T.clear(to); ctrl = null; }
    // The next request is scheduled only after this one finished: requests can never overlap.
    if (!dead) pollTimer = T.set(tick, failures ? Math.min(POLL_MS * 2 ** failures, MAX_BACKOFF_MS) : POLL_MS);
  }

  return {
    start() { if (started) return; started = true; tick(); },
    stop() {
      dead = true;
      [pollTimer, showTimer, speakTimer, gapTimer].forEach((t) => t && T.clear(t));
      pollTimer = showTimer = speakTimer = gapTimer = null;
      ctrl?.abort(); stopFx?.(); stopFx = null; d.stopSpeaking?.(); queue.length = 0;
    },
    _debug: () => ({ phase, queue: queue.length, cursor, failures }),
  };
}
