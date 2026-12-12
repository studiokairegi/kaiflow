// Deno/Supabase bindings. This is the ONLY Kaistream module that touches Deno globals or remote imports; everything under test
// lives in the other files. Secrets are read from Edge Function secrets at call time, never hardcoded.
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.45.0';
import type { Env } from './cors.ts';
import { paystackClient } from './paystack.ts';
import type { PaystackApi } from './types.ts';
import { setTrustedIpHeader } from './http.ts';
import { resolvePaystackConfig } from '../paystack_core.ts';

// KAISTREAM_<NAME> wins; otherwise the shared KairFlow secret of the same name (APP_URL, VAPID_*, GOOGLE_CLIENT_*, CRON_SECRET, ...).
// This lets Kaistream reuse project-wide secrets yet be overridden on its own (e.g. KAISTREAM_APP_URL for a separate donation domain).
export const env: Env = { get: (k) => Deno.env.get(`KAISTREAM_${k}`) ?? Deno.env.get(k) };
setTrustedIpHeader(env.get('TRUSTED_IP_HEADER'));   // see http.ts: which header carries the real client address

// Kaistream's tables live in their own schema. The service client defaults to it, so every .from()/.rpc() below targets kaistream.*
export const db = () =>
  createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false, autoRefreshToken: false }, db: { schema: 'kaistream' } });

// Single-creator module: the creator is chosen HERE (server side), never by the browser.
export const creatorSlug = () => env.get('CREATOR_SLUG') || 'studiokairegi';

// Shares KairFlow's Paystack account: PAYSTACK_MODE picks test/live and the key prefix must match (same rules as Payments).
// Nothing falls back from one environment to the other, and the key never appears in an error.
export const paystackSecret = () => {
  const cfg = resolvePaystackConfig(env);
  if (!cfg.ok) throw new Error(`Paystack not available for Kaistream: ${cfg.code}`);
  return cfg.secretKey;
};
// Built lazily so a missing secret yields a clean 5xx on use instead of a function that fails to boot.
export const lazyPaystack = (): PaystackApi => ({
  initialize: (b) => paystackClient(paystackSecret(), env.get('PAYSTACK_API_BASE')).initialize(b),
  verify: (r) => paystackClient(paystackSecret(), env.get('PAYSTACK_API_BASE')).verify(r),
});
