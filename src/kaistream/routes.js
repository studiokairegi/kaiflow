// Public Kaistream routes. Pure (no React, no DOM) so they can be unit-tested. Everything lives under /kaistream so it can share an origin with KairFlow:
//   /kaistream                 donation page            /kaistream/thanks         landing page after Paystack checkout
//   /kaistream/l/<slug>        a donation link          /kaistream/messages       supporter chat
//   /kaistream/overlay/<token> OBS alert source         /kaistream/panel/<token>  OBS goal + supporters source
// The owner's dashboard is NOT a path: it is the Kaistream workspace inside the KairFlow app (see dashboard/nav.js).
export const KS_PREFIX = '/kaistream';
export const TOKEN_RE = /^[0-9a-f]{48}$/;

// Returns null when the path is not a Kaistream public path (the caller then renders the normal app).
export function parseKaistreamPath(pathname = '/') {
  const path = String(pathname).replace(/\/+$/, '') || '/';
  if (path !== KS_PREFIX && !path.startsWith(`${KS_PREFIX}/`)) return null;
  const seg = path.slice(KS_PREFIX.length).split('/').filter(Boolean);   // '/kaistream/l/x' -> ['l', 'x']
  if (seg.length === 0) return { page: 'donate', props: {} };
  if (seg.length === 1 && seg[0] === 'thanks') return { page: 'thanks', props: {} };
  if (seg.length === 1 && seg[0] === 'messages') return { page: 'messages', props: {} };
  if (seg[0] === 'l' && seg.length === 2) return { page: 'donate', props: { link: seg[1] } };   // the server validates the slug
  if ((seg[0] === 'panel' || seg[0] === 'overlay') && seg.length <= 2) {
    // A malformed token renders nothing (transparent) and makes no requests.
    if (!TOKEN_RE.test(seg[1] || '')) return { page: 'blank', props: {}, overlay: true };
    return { page: seg[0], props: { token: seg[1] }, overlay: true };
  }
  return { page: 'donate', props: {} };   // unknown sub-path: the donation page, as the standalone app did
}
