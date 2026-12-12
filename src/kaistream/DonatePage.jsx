import React, { useEffect, useState } from 'react';
import { getCreator, getQuote, startDonation, money } from './api.js';
import { DEFAULT_PRESETS_MINOR, describeRate, formatUsd, needsRequote, parseUsdInput, quoteIsLive, usdForKesMinor } from './usd.js';
import ConfirmStatus from './ConfirmStatus.jsx';
import MessageCreator from './MessageCreator.jsx';
import StreamPlayer from './StreamPlayer.jsx';

// Paystack's on-page popup keeps this page (and the stream player) alive. Falls back to a redirect if it can't load.
function loadPaystack() {
  return new Promise((resolve) => {
    if (/** @type {any} */ (window).PaystackPop) return resolve(true);
    const t = setTimeout(() => resolve(false), 6000);
    const el = document.createElement('script');
    el.src = 'https://js.paystack.co/v2/inline.js';
    el.onload = () => { clearTimeout(t); resolve(!!/** @type {any} */ (window).PaystackPop); };
    el.onerror = () => { clearTimeout(t); resolve(false); };
    document.head.appendChild(el);
  });
}
const EFFECTS = [['none', 'None'], ['confetti', '🎊 Confetti'], ['hearts', '💖 Hearts'], ['fireworks', '🎆 Fireworks']];

export default function DonatePage({ link }) {
  const [c, setC] = useState(null);
  const [err, setErr] = useState('');             // a failed donation attempt: shown above the Donate button
  const [loadErr, setLoadErr] = useState('');     // the page data could not be loaded: only matters while there is no data to show
  // The donor picks an amount in USD. The SERVER converts it to KES and holds that price (a quote) for 15 minutes; the donation spends the quote.
  const [choice, setChoice] = useState('');          // '2' | '5' | '10' | '25' | 'custom' | ''
  const [custom, setCustom] = useState('');          // text of the custom USD amount
  const [quote, setQuote] = useState(null);          // { quote_id, usd_minor, kes_minor, rate, rate_date, expires_at, currency }
  const [quoteBusy, setQuoteBusy] = useState(false);
  const [quoteErr, setQuoteErr] = useState('');
  const [requote, setRequote] = useState(0);         // bump to ask for a fresh price (expiry, or the server said the old one cannot be used)
  const [lastRate, setLastRate] = useState(null);
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [message, setMessage] = useState('');
  const [anonymous, setAnonymous] = useState(false);
  const [effect, setEffect] = useState('none');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(null); // { reference } after an in-page payment; ConfirmStatus verifies it server-side

  // Live data (live badge, goal, recent supporters) refreshes while the page is open.
  useEffect(() => {
    let dead = false;
    // A refresh that fails keeps the last data on screen and says nothing; the next one that works clears the problem by itself.
    const load = () => getCreator(link).then((x) => { if (!dead) { setC(x); setLoadErr(''); } }).catch((e) => { if (!dead) setLoadErr(e.message); });
    load();
    const t = setInterval(load, 10000);
    return () => { dead = true; clearInterval(t); };
  }, []);
  const usdMinor = choice === 'custom' ? parseUsdInput(custom) : choice ? Number(choice) * 100 : null;
  useEffect(() => {
    if (!usdMinor) { setQuote(null); setQuoteErr(''); setQuoteBusy(false); return undefined; }
    const ctrl = new AbortController();
    setQuote(null); setQuoteErr(''); setQuoteBusy(true);
    // A custom amount is typed, so wait for a pause; a preset is a deliberate click and is priced at once.
    const t = setTimeout(() => {
      getQuote({ usdMinor, link, signal: ctrl.signal })
        .then((q) => { setQuote(q); setLastRate(q.rate); setQuoteBusy(false); })
        .catch((e) => { if (ctrl.signal.aborted) return; setQuoteErr(e.message); setQuoteBusy(false); });
    }, choice === 'custom' ? 450 : 0);
    return () => { clearTimeout(t); ctrl.abort(); };
  }, [usdMinor, link, requote]);
  // A held price lasts 15 minutes. When it runs out the page quietly asks for a new one and says the price was refreshed.
  useEffect(() => {
    if (!quote) return undefined;
    const ms = Math.max(0, new Date(quote.expires_at).getTime() - Date.now());
    const t = setTimeout(() => setRequote((n) => n + 1), ms);
    return () => clearTimeout(t);
  }, [quote]);

  if (loadErr && !c) return <main className="card"><p className="error" role="alert">{loadErr}</p>{link && <p><a href="/kaistream">Go to the main donation page</a></p>}</main>;
  if (!c) return <main className="card"><p>Loading…</p></main>;

  const g = c.goal, pct = g ? Math.min(100, Math.round((g.raised_minor / g.target_minor) * 100)) : 0;
  const presets = Array.isArray(c.usd_presets_minor) && c.usd_presets_minor.length ? c.usd_presets_minor : DEFAULT_PRESETS_MINOR;
  const live = quoteIsLive(quote);
  const bigEffectOk = !!quote && quote.kes_minor >= c.fireworks_min_minor;
  const fwUsd = usdForKesMinor(c.fireworks_min_minor, quote?.rate ?? lastRate);

  async function submit(e) {
    e.preventDefault();
    setErr('');
    if (!quote || !quoteIsLive(quote)) { setErr('Please wait for the price to show, then press Donate.'); return; }
    setBusy(true);
    try {
      // Only the quote identifies the amount. The server charges that quote's KES; the browser sends no KES, rate or currency.
      const { url, access_code, reference } = await startDonation({ quote_id: quote.quote_id, name, email, message, anonymous, effect, link });
      if (access_code && (await loadPaystack())) {
        new /** @type {any} */ (window).PaystackPop().resumeTransaction(access_code, {
          onSuccess: () => finish(reference),
          onCancel: () => setBusy(false),
          onError: () => { window.location.href = url; }, // popup failed: fall back to hosted checkout
        });
      } else {
        window.location.href = url; // Paystack-hosted checkout
      }
    } catch (e2) {
      // The price expired, or was already used: nothing was charged. Show the new price and let the donor confirm it again.
      if (needsRequote(e2.code)) { setQuote(null); setRequote((n) => n + 1); setErr(`${e2.message} Nothing was charged.`); }
      else setErr(e2.message);
      setBusy(false);
    }
  }

  // Payment finished in the popup. The popup callback is NOT proof of payment: ConfirmStatus asks our server,
  // which verifies with Paystack, and offers "Check again" if Paystack is slow.
  function finish(reference) { setDone({ reference }); setBusy(false); }

  const fromLink = new URLSearchParams(window.location.search).get('stream');
  const streamId = /^[\w-]{11}$/.test(fromLink || '') ? fromLink : c.stream_id; // ?stream=VIDEOID works even without monitoring

  return (
    <main className={streamId ? 'card has-player' : 'card'}>
      <StreamPlayer id={streamId} />
      {c.live && <div className="live-badge"><span className="dot on" /> LIVE NOW. Your donation can show on stream!</div>}
      <h1>{c.display_name}</h1>
      <p className="muted">{c.bio}</p>
      {g && (
        <div className="goal small">
          <div className="goal-head"><span>{g.title}</span><span>{pct}%</span></div>
          <div className="bar"><div className="fill" style={{ width: `${pct}%` }} /></div>
          <div className="goal-foot">{money(g.raised_minor, g.currency)} of {money(g.target_minor, g.currency)}</div>
        </div>
      )}
      {done ? (
        <ConfirmStatus reference={done.reference} successText={c.live ? 'Your donation was received. Watch the stream: your alert is on its way!' : undefined}>
          {(status) => (<>
            {status === 'succeeded' && <MessageCreator reference={done.reference} />}
            <button onClick={() => { setDone(null); setChoice(''); setCustom(''); setQuote(null); setMessage(''); }}>Donate again</button>
          </>)}
        </ConfirmStatus>
      ) : (
      <form onSubmit={submit}>
        <div className="muted small-label" id="amount-label">Choose an amount (USD)</div>
        <div className="chips" role="group" aria-labelledby="amount-label">
          {presets.map((m) => (
            <button type="button" key={m} className={choice === String(m / 100) ? 'chip on' : 'chip'} aria-pressed={choice === String(m / 100)} onClick={() => setChoice(String(m / 100))}>
              {formatUsd(m)}
            </button>
          ))}
          <button type="button" className={choice === 'custom' ? 'chip on' : 'chip'} aria-pressed={choice === 'custom'} onClick={() => setChoice('custom')}>Custom</button>
        </div>
        {choice === 'custom' && (
          <label>Amount (USD)
            <input inputMode="decimal" autoComplete="off" placeholder={`${formatUsd(c.usd_custom_min_minor || 100)} or more`} value={custom} onChange={(e) => setCustom(e.target.value)} />
          </label>
        )}
        {/* The price the donor is about to confirm: the SERVER's conversion, with the rate it used. */}
        <div className="quote" aria-live="polite">
          {quote && (<>
            <div><b>You will be charged {money(quote.kes_minor, quote.currency)}</b> <span className="muted">({formatUsd(quote.usd_minor)})</span></div>
            <div className="muted small">{describeRate(quote.rate, quote.currency)} · rate of {new Date(`${quote.rate_date}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })}. This price is held until {new Date(quote.expires_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}.</div>
          </>)}
          {!quote && quoteBusy && <div className="muted">Getting your price…</div>}
          {!quote && !quoteBusy && quoteErr && <div className="error" role="alert">{quoteErr}</div>}
          {!quote && !quoteBusy && !quoteErr && choice === 'custom' && custom && !usdMinor && <div className="muted">Enter an amount of {formatUsd(c.usd_custom_min_minor || 100)} or more, for example 7.50.</div>}
          {!quote && !quoteBusy && !quoteErr && !choice && <div className="muted">Pick an amount to see the price in {c.currency}.</div>}
          {!quote && !quoteBusy && !quoteErr && choice === 'custom' && !custom && <div className="muted">Type any amount of {formatUsd(c.usd_custom_min_minor || 100)} or more to see the price in {c.currency}.</div>}
        </div>
        <label>Name (optional)
          <input maxLength={60} value={name} onChange={(e) => setName(e.target.value)} disabled={anonymous} />
        </label>
        <label>Email (for your receipt; never shown publicly)
          <input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
        </label>
        {c.allow_message !== false && (
          <label>Message (optional, may be shown on stream)
            <textarea maxLength={250} rows={3} value={message} onChange={(e) => setMessage(e.target.value)} />
          </label>
        )}
        <div className="muted small-label">Stream effect</div>
        <div className="chips">
          {EFFECTS.map(([k, label]) => (
            <button type="button" key={k} className={effect === k ? 'chip on' : 'chip'} onClick={() => setEffect(k)}>{label}</button>
          ))}
        </div>
        {effect === 'fireworks' && !bigEffectOk && <p className="muted">Fireworks unlock at {money(c.fireworks_min_minor, c.currency)}{fwUsd ? ` (about ${formatUsd(fwUsd)})` : ''}. Below that you will get confetti.</p>}
        <label className="check">
          <input type="checkbox" checked={anonymous} onChange={(e) => setAnonymous(e.target.checked)} /> Donate anonymously
        </label>
        {err && <p className="error">{err}</p>}
        <button className="primary" disabled={busy || !live}>{busy ? 'Redirecting…' : quote && live ? `Donate ${formatUsd(quote.usd_minor)} with Paystack` : 'Donate with Paystack'}</button>
      </form>
      )}
      {c.recent.length > 0 && (
        <div className="list" style={{ marginTop: 20 }}>
          <h3>Recent supporters</h3>
          {c.recent.map((r, i) => <div key={i} className="row"><span>{r.name}</span><b>{money(r.amount_minor, r.currency)}</b></div>)}
        </div>
      )}
    </main>
  );
}
