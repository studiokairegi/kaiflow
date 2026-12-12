import React, { Suspense } from 'react';
import KsRoot from './KsRoot.jsx';
import DonatePage from './DonatePage.jsx';
import ThanksPage from './ThanksPage.jsx';
import OverlayPage from './OverlayPage.jsx';
import PanelPage from './PanelPage.jsx';
import SupporterChatPage from './SupporterChatPage.jsx';
import { configError } from './api.js';

// Public (donor / OBS) side of Kaistream, rendered by main.jsx for /kaistream/... paths. This whole chunk is loaded only on those routes,
// so a donor never downloads KairFlow's app and KairFlow users never download the donor page.
const PAGES = { donate: DonatePage, thanks: ThanksPage, overlay: OverlayPage, panel: PanelPage, messages: SupporterChatPage, blank: () => null };
const Loading = () => <main className="card" aria-busy="true"><p className="muted">Loading…</p></main>;

export default function KaistreamPublic({ route }) {
  const Page = PAGES[route.page] || DonatePage;
  return (
    <KsRoot>
      {configError ? <main className="card"><p className="error">{configError}</p></main> : <Suspense fallback={<Loading />}><Page {...route.props} /></Suspense>}
    </KsRoot>
  );
}
