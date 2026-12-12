// Shared interfaces. Handlers depend on these (not on supabase-js), which is what makes them unit-testable.
export interface Creator {
  id: string; slug: string; display_name: string; bio: string; currency: string;
  suggested_amounts: number[]; min_amount_minor: number; max_amount_minor: number;
  goal: any; alert_settings: any; is_active: boolean; overlay_last_seen?: string | null;
}
export interface DonationRow { id: string; reference: string; creator_id: string; amount_minor: number; currency: string; status: string }
export type SettleRpc = 'succeeded' | 'already_succeeded' | 'refunded' | 'mismatch' | 'not_found';
export type WebhookClaim = 'claimed' | 'duplicate' | 'in_progress';
export interface EventRow { id: number; type: string; payload: any; hidden_at?: string | null }
export interface LiveSnapshot { live: boolean; stream_id: string | null; raised_minor: number; recent: { donor_name: string | null; is_anonymous: boolean; amount_minor: number; currency: string }[] }
export interface PanelData { raised_minor: number; top: { name: string; total_minor: number }[]; recent: { donor_name: string | null; is_anonymous: boolean; amount_minor: number; currency: string }[] }

export interface PaystackVerify { id: number | string; status: string; reference: string; amount: number; currency: string; fees?: number | null; paid_at?: string | null; channel?: string | null }
export interface DonationLink { id: string; slug: string; name: string; suggested_amounts: number[] | null; min_amount_minor: number | null; max_amount_minor: number | null; allow_message: boolean }
export interface PaystackInit { authorization_url: string; reference: string; access_code: string }
export interface PaystackApi {
  initialize(body: Record<string, unknown>): Promise<PaystackInit>;
  verify(reference: string): Promise<PaystackVerify>;
}

// A donation price quote made by the database (kaistream.donation_quote_create): USD shown to the donor, KES charged, held for 15 minutes.
export interface Quote { quote_id: string; usd_minor: number; kes_minor: number; rate: string; rate_date: string; expires_at?: string }
// code is the database's `detail`: quote_invalid_amount | fx_unavailable | quote_invalid | quote_used | quote_expired
export class QuoteError extends Error {
  code: string;
  constructor(code: string, message: string) { super(message); this.name = 'QuoteError'; this.code = code; }
}

export interface Store {
  saveFxSnapshot(r: { rate: number; rate_date: string; fetched_at: string }): Promise<string>;   // 'saved' | 'not_newer' | 'rejected'; best effort
  createQuote(usdMinor: number): Promise<Quote>;                                                  // throws QuoteError
  claimQuote(quoteId: string): Promise<Quote>;                                                    // single use; throws QuoteError
  getCreator(slug: string): Promise<Creator | null>;
  liveSnapshot(c: Creator): Promise<LiveSnapshot>;
  getLink(creatorId: string, slug: string): Promise<DonationLink | null>;           // active links only; throws on DB error
  recordChannel(reference: string, channel: string): Promise<void>;                 // best effort, never affects settlement
  insertDonation(row: Record<string, unknown>): Promise<{ id: string }>;           // throws on any DB error
  getDonation(reference: string): Promise<DonationRow | null>;                      // throws on DB error; null = not found
  settleSuccess(a: { reference: string; tx_id: string; fee_minor: number; paid_at: string | null; amount_minor: number; currency: string }): Promise<SettleRpc>;
  recordOutcome(reference: string, status: 'failed' | 'abandoned'): Promise<string>;
  flagReview(reference: string, note: string): Promise<string>;
  settleRefund(reference: string, refund_minor: number, currency: string | null): Promise<string>;
  claimWebhook(key: string): Promise<WebhookClaim>;
  completeWebhook(key: string): Promise<void>;
  failWebhook(key: string, error: string): Promise<void>;
  rateLimit(key: string, windowSeconds: number, max: number): Promise<boolean>;
  creatorByOverlayHash(hash: string): Promise<Creator | null>;
  touchOverlay(creatorId: string): Promise<void>;
  markOverlayEvent(creatorId: string): Promise<void>;                               // best effort: events were delivered to a browser source
  listOverlayEvents(creatorId: string, types: string[], since: number, recentSinceIso: string): Promise<EventRow[]>;
  panelData(c: Creator): Promise<PanelData>;
}

export type ClaimResult = { status: 'ok'; conversation_id: string } | { status: 'not_found' | 'not_eligible' | 'already_claimed' | 'blocked' };
export type SendResult = { status: 'ok'; id: number; created_at: string; duplicate: boolean } | { status: 'unauthorized' | 'blocked' | 'closed' | 'invalid' };
export interface ChatMessage { id: number; sender: 'creator' | 'supporter'; body: string; created_at: string }
export type ListResult = { status: 'ok'; conversation_status: string; blocked: boolean; creator_name: string; messages: ChatMessage[] } | { status: 'unauthorized' };
export interface SupporterStore {
  claim(reference: string, tokenHash: string): Promise<ClaimResult>;                       // throws on DB error
  postMessage(tokenHash: string, body: string, clientKey: string): Promise<SendResult>;
  messages(tokenHash: string, after: number | null, before: number | null, limit: number): Promise<ListResult>;
  logout(tokenHash: string): Promise<void>;
  rateLimit(key: string, windowSeconds: number, max: number): Promise<boolean>;
}

export type ExtResult<T> = ({ status: 'ok' } & T) | { status: 'unauthorized' };
export interface ExtensionStore {
  pair(codeHash: string, tokenHash: string, name: string): Promise<{ status: 'ok'; creator_name: string } | { status: 'invalid' }>;
  poll(tokenHash: string, after: number | null, since: string | null): Promise<ExtResult<{ events: any[]; cursor: number; donations: any[]; latest_paid_at: string | null; unread: number; preview: boolean }>>;
  ack(tokenHash: string, eventId: number): Promise<void>;
  status(tokenHash: string): Promise<ExtResult<Record<string, any>>>;
  conversations(tokenHash: string, search: string | null): Promise<ExtResult<{ items: any[] }>>;
  conversation(tokenHash: string, id: string, before: number | null): Promise<ExtResult<{ data: any }> | { status: 'not_found' }>;
  reply(tokenHash: string, id: string, body: string, clientKey: string): Promise<{ status: 'ok'; id: number; created_at: string; duplicate: boolean } | { status: 'unauthorized' | 'blocked' | 'invalid' | 'not_found' }>;
  markRead(tokenHash: string, id: string, unread: boolean): Promise<{ status: 'ok' | 'unauthorized' | 'not_found' }>;
  links(tokenHash: string): Promise<ExtResult<{ data: any }>>;
  logout(tokenHash: string): Promise<void>;
  rateLimit(key: string, windowSeconds: number, max: number): Promise<boolean>;
}
