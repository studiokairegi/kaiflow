// Dashboard navigation model. Pure (no React, no DOM), so it can be unit-tested.
// Kaistream's dashboard is a workspace inside the KairFlow single-page app, so a section is addressed as /?kaistream=<section>
// (the same pattern as Payments' ?payments_return=1). There is no /dashboard path any more.
export const DASH_PARAM = 'kaistream';

export const SECTIONS = [
  { id: 'overview', label: 'Overview', icon: 'overview', blurb: 'How the platform is doing' },
  { id: 'donations', label: 'Donations', icon: 'donations', blurb: 'Every donation and its payment status' },
  { id: 'links', label: 'Donation Links', icon: 'links', blurb: 'Share and manage your donation page' },
  { id: 'messages', label: 'Supporter Messages', icon: 'messages', blurb: 'Private conversations with supporters' },
  { id: 'kair-chat', label: 'Kair Chat', icon: 'chat', blurb: 'Donation messages and live-stream chat' },
  { id: 'live-gifting', label: 'Live Gifting', icon: 'gift', blurb: 'Gifts during live streams' },
  { id: 'overlays', label: 'Stream Overlays', icon: 'overlay', blurb: 'OBS alerts, goal and panel' },
  { id: 'youtube', label: 'YouTube', icon: 'youtube', blurb: 'Super Chat and Super Sticker alerts' },
  { id: 'settings', label: 'Settings', icon: 'settings', blurb: 'Account and preferences' },
];
const IDS = new Set(SECTIONS.map((s) => s.id));

export const pathFor = (id) => `/?${DASH_PARAM}=${IDS.has(id) ? id : 'overview'}`;

// ?kaistream=<section> -> section id. The YouTube OAuth callback returns to /?kaistream=youtube&youtube=<result>.
// Anything unknown shows Overview.
export function parseDashboardSection(search = '') {
  const q = new URLSearchParams(search);
  const seg = q.get(DASH_PARAM);
  if (seg && IDS.has(seg)) return seg;
  return 'overview';
}

export const sectionById = (id) => SECTIONS.find((s) => s.id === id) || SECTIONS[0];
