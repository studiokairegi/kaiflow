import React from 'react';
import { NotBuilt, PageHeader } from '../ui.jsx';

export const LiveGifting = () => (
  <>
    <PageHeader title="Live Gifting" blurb="Gifts during live streams." />
    <NotBuilt title="Not available yet">This application has no gifting feature: no gift types, no gift payments and no gift events, so there is nothing to configure or show. If you want gifts (for example paid gifts with their own on-stream animation), describe what they should do and it can be designed on top of the existing verified Paystack flow.</NotBuilt>
  </>
);
