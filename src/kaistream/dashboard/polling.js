// Dashboard refresh schedule. A visible tab refreshes everything every 15 s. A hidden tab refreshes only the one cheap call
// that drives the unread count in the tab title, which is exactly how a creator notices a message while working in another tab.
// Coming back to the tab refreshes everything at once. `immediate: false` skips the first refresh for callers that already load on mount.
// Returns a function that stops it.
export function startPolling({ full, light, intervalMs = 15000, doc = document, immediate = true }) {
  const hidden = () => doc.hidden === true;
  if (immediate) full();
  const timer = setInterval(() => (hidden() ? light() : full()), intervalMs);
  const onVisible = () => { if (!hidden()) full(); };
  doc.addEventListener('visibilitychange', onVisible);
  return () => { clearInterval(timer); doc.removeEventListener('visibilitychange', onVisible); };
}
