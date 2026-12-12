import { supabase } from './api.js';
import { isValidVapidKey, pushState, subscriptionPayload, urlBase64ToUint8Array } from './pushLogic.js';

// Public by design (it ships to browsers). The PRIVATE key exists only as a server secret.
export const VAPID_PUBLIC_KEY = import.meta.env.VITE_VAPID_PUBLIC_KEY || '';
export const pushConfigured = () => isValidVapidKey(VAPID_PUBLIC_KEY);
export const pushSupported = () => typeof navigator !== 'undefined' && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

export async function currentSubscription() {
  if (!pushSupported()) return null;
  const reg = await navigator.serviceWorker.getRegistration('/');
  return reg ? reg.pushManager.getSubscription() : null;
}

// Must be called from a click (browsers require a user gesture to ask for permission).
export async function enablePush() {
  if (!pushSupported()) throw new Error('This browser does not support push notifications.');
  if (!pushConfigured()) throw new Error('Push notifications are not configured yet.');
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') throw new Error('Notifications are blocked for this site. Allow them in your browser settings, then try again.');
  const reg = await navigator.serviceWorker.register('/sw.js');
  await navigator.serviceWorker.ready;
  const sub = (await reg.pushManager.getSubscription()) || (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlBase64ToUint8Array(VAPID_PUBLIC_KEY) }));
  const payload = subscriptionPayload(sub, navigator.userAgent);
  if (!payload) { await sub.unsubscribe().catch(() => {}); throw new Error('The browser returned an unusable subscription.'); }
  const { error } = await supabase.rpc('save_push_subscription', { p: payload });
  if (error) { await sub.unsubscribe().catch(() => {}); throw new Error(error.message); }   // never leave a browser subscribed that the server does not know about
  return true;
}

export async function disablePush() {
  const sub = await currentSubscription();
  if (!sub) return;
  const { error } = await supabase.rpc('delete_push_subscription', { p_endpoint: sub.endpoint });
  if (error) throw new Error(error.message);
  await sub.unsubscribe();
}

export { pushState };
