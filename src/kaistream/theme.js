// Per-viewer appearance preference. localStorage can be unavailable (private mode, blocked); every access is guarded.
// The theme is applied to the .ks-root container(s), never to <html>: Kaistream shares a page with KairFlow, which has its own look.
const KEY = 'kd-theme';
export const getTheme = () => { try { const v = localStorage.getItem(KEY); return v === 'dark' || v === 'light' ? v : 'auto'; } catch { return 'auto'; } };
// `fallback` is what 'auto' means: public pages follow the OS ('auto'); the dashboard inside KairFlow defaults to 'dark', like KairFlow.
export const resolveTheme = (t = getTheme(), fallback = 'auto') => (t === 'auto' ? fallback : t);
export function applyTheme(t = getTheme(), fallback = 'auto') {
  const v = resolveTheme(t, fallback);
  document.querySelectorAll('.ks-root').forEach((/** @type {HTMLElement} */ el) => { if (v === 'dark' || v === 'light') el.dataset.theme = v; else delete el.dataset.theme; });
}
export function setTheme(t, fallback = 'auto') {
  try { if (t === 'auto') localStorage.removeItem(KEY); else localStorage.setItem(KEY, t); } catch { /* preference just won't persist */ }
  applyTheme(t, fallback);
}
