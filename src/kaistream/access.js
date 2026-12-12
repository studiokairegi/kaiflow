// Kaistream is ADMIN ONLY, like Payments. This is the single UI-side definition; the real enforcement is in the database
// (kaistream.creators.owner_user_id = auth.uid() on every owner RPC and RLS policy, linked only by an admin through claim_owner)
// and in the Edge Functions. Hiding UI is never the control. Fails closed: until settings have loaded, isAdmin is false.
export function canAccessKaistream(settings) {
  return settings?.isAdmin === true;
}
