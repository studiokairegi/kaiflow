import { useCallback, useEffect, useRef, useState } from 'react';
import { newClientKey } from './logic.js';

// Messages being sent. Each has a stable idempotency key, so "Retry" can never store the same message twice.
// `send(body, key)` must resolve on success and THROW on any failure (optionally with `.reason`, text for the person). A failed message is
// never dropped: it stays in the list with its reason, a Retry and a Discard, until the person decides.
export function useOutbox(send, onSent) {
  const [items, setItems] = useState([]);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const attempt = useCallback(async (item) => {
    setItems((xs) => xs.map((x) => (x.key === item.key ? { ...x, status: 'sending', reason: undefined } : x)));
    try {
      await send(item.body, item.key);
      if (!alive.current) return;
      setItems((xs) => xs.filter((x) => x.key !== item.key));
      onSent?.();
    } catch (e) {
      if (alive.current) setItems((xs) => xs.map((x) => (x.key === item.key ? { ...x, status: 'failed', reason: e && e.reason ? String(e.reason) : undefined } : x)));
    }
  }, [send, onSent]);
  const add = useCallback((body) => { const item = { key: newClientKey(), body, status: 'sending' }; setItems((xs) => [...xs, item]); attempt(item); }, [attempt]);
  const retry = useCallback((key) => { const item = items.find((x) => x.key === key); if (item) attempt(item); }, [items, attempt]);
  const discard = useCallback((key) => setItems((xs) => xs.filter((x) => x.key !== key)), []);
  return { items, add, retry, discard };
}
