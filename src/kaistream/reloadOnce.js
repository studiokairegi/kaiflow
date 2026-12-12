// Route-level code splitting that survives a deploy. A tab opened before a deploy can ask for a hashed chunk that no longer exists
// (the host answers with index.html), which would leave a blank page. On that failure reload once to pick up the new build.
export const RETRY_FLAG = 'kd-chunk-retry';
export function withReloadOnce(load, win = window, store = (() => { try { return sessionStorage; } catch { return null; } })()) {
  return () => load().then(
    (m) => { try { store?.removeItem(RETRY_FLAG); } catch { /* ignore */ } return m; },
    (err) => {
      try { if (store && !store.getItem(RETRY_FLAG)) { store.setItem(RETRY_FLAG, '1'); win.location.reload(); return new Promise(() => {}); } } catch { /* ignore */ }
      throw err;
    },
  );
}
