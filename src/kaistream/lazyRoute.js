import { lazy } from 'react';
import { withReloadOnce } from './reloadOnce.js';

// React.lazy with the reload-once recovery from reloadOnce.js (kept separate so it can be unit-tested without React).
export const lazyRoute = (load) => lazy(withReloadOnce(load));
