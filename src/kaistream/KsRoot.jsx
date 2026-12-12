import React, { useLayoutEffect, useRef } from 'react';
import { applyTheme } from './theme.js';
import './tokens.css';
import './styles.css';

// Every Kaistream screen renders inside this container: all Kaistream CSS is scoped to .ks-root (see tokens.css / styles.css), so nothing here
// can restyle KairFlow and nothing in KairFlow's CSS reaches in. Fonts load with this chunk only.
import '@fontsource-variable/inter';
import '@fontsource-variable/space-grotesk';

export default function KsRoot({ fallbackTheme = 'auto', className = '', children }) {
  const ref = useRef(null);
  useLayoutEffect(() => { applyTheme(undefined, fallbackTheme); }, [fallbackTheme]);
  return <div ref={ref} className={`ks-root ${className}`.trim()} data-ks-root="">{children}</div>;
}
