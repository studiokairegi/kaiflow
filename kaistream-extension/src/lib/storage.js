// Thin wrapper over chrome.storage.local. The device token lives here: it is extension-private (not readable by web pages or other
// extensions), scoped to read/reply only, and revocable from the dashboard at any time. It is NOT the creator's Supabase session.
export const get = (keys) => new Promise((res) => chrome.storage.local.get(keys, (v) => res(v || {})));
export const set = (obj) => new Promise((res) => chrome.storage.local.set(obj, () => res()));
export const remove = (keys) => new Promise((res) => chrome.storage.local.remove(keys, () => res()));
