# What you must configure yourself

I could not and did not request or invent any credential. These items are yours:

## Credentials & secrets (never commit them)
| Item | Where it comes from | Where it goes |
|---|---|---|
| Supabase URL + anon key | Supabase → Project Settings → API | Cloudflare Pages env: `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY` (public by design) |
| Paystack secret key (`sk_test_…`/`sk_live_…`) | Paystack → Settings → API Keys | `supabase secrets set PAYSTACK_SECRET_KEY=…` |
| Google OAuth client ID + secret | Google Cloud → Credentials | `supabase secrets set GOOGLE_CLIENT_ID=… GOOGLE_CLIENT_SECRET=…` |
| `YOUTUBE_STATE_SECRET`, `CRON_SECRET` | you generate: `openssl rand -hex 32` | `supabase secrets set …`; the same `CRON_SECRET` goes in the pg_cron SQL |
| `APP_URL` | `https://donations.studiokairegi.com` | `supabase secrets set APP_URL=…` |

## Dashboards / settings
- **Supabase Auth:** disable public sign-ups; Site URL + redirect URL; create the owner user by hand and link `owner_user_id`; configure SMTP for reliable sign-in emails.
- **Supabase extensions:** enable `pg_cron` and `pg_net` (poller schedule). `pgcrypto` is already required by migration 1.
- **Paystack:** webhook URL for test **and** live; KES (and desired channels) enabled; run the test-mode payment, duplicate-webhook and refund checks in DEPLOYMENT §5. Confirm the refund webhook payload field names there.
- **Google:** enable YouTube Data API v3; consent screen with the `youtube.readonly` scope; test user; **publish** the app for permanent refresh tokens (Testing-mode tokens expire in about 7 days); exact redirect URI; check whether Google's verification requirements apply to you.
- **Cloudflare Pages:** build settings, env vars (incl. `NODE_VERSION=22`), custom domain/DNS. No `404.html`.
- **CSP:** `public/_headers` ships `Content-Security-Policy-Report-Only` because the Paystack popup could not be tested live. After testing a real payment with DevTools open (look for CSP violations), rename the header to `Content-Security-Policy` to enforce it, adding any host the popup actually needs.
- **Cloudflare/Supabase IP headers:** per-IP rate limits use `cf-connecting-ip`, then `x-real-ip`, then the first `x-forwarded-for` entry. Confirm in a staging test (two different networks) that the limiter distinguishes clients in your setup.
- **Dependencies:** run `npm install`, commit `package-lock.json`, run `npm audit`.

## Decisions that are yours
- Whether to keep the 48-hour pending → abandoned housekeeping job.
- Whether to encrypt the YouTube refresh token at column level (Supabase Vault) in addition to it being service-role-only.
- Changing suggested/min/max amounts: these now require SQL (service role / SQL editor) by design, not the dashboard, because they are payment-sensitive: `update public.creators set suggested_amounts='{200,500,1000}', min_amount_minor=5000, max_amount_minor=50000000 where slug='studiokairegi';` (amounts: suggested in major units, min/max in minor units).

## Browser push notifications (Phase C2)
Generate the VAPID key pair yourself (`npx web-push generate-vapid-keys`). Private key + subject: Supabase secrets (`VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`, `VAPID_PUBLIC_KEY`). Public key: Cloudflare Pages variable `VITE_VAPID_PUBLIC_KEY`. Steps are in `docs/DEPLOYMENT.md` §1d. Test on the browsers you actually use; push behaviour differs by browser.

## Chrome extension (Phase E)
- `supabase secrets set EXTENSION_ORIGINS=chrome-extension://<id>` after loading the extension (the function refuses it otherwise). The unpacked ID depends on the folder path; for a stable ID publish to the Chrome Web Store or add a fixed `key` to the manifest. Publishing to the Web Store (developer account, review, privacy disclosures) is your decision and was not done.
- Build with `EXT_APP_URL` and `EXT_API_URL` (public URLs only; no secrets are used or embedded).
- Decide whether you want browser push, the extension, or both for notifications (both = duplicate alerts).

## Which header carries the real client address (`TRUSTED_IP_HEADER`, Phase F audit)

Every per-address rate limit (donations, pairing codes, supporter claims, overlay) is only as good as the address the function believes. By default the function takes the first of `cf-connecting-ip`, `x-real-ip` and the first `x-forwarded-for` entry that exists. If the platform in front of your functions does **not** overwrite one of those, a client can send its own value and change it on every request, and the per-address limits stop working (reproduced on a stand-in gateway: rotating `X-Real-IP` was never refused).

Check this once on staging, because only your real deployment can answer it. From any terminal, send 16 donation attempts, each with a different made-up address in one header, and see whether any returns 429:

```
for i in $(seq 1 16); do curl -s -o /dev/null -w "%{http_code} " -X POST "$SUPABASE_URL/functions/v1/donate" \
  -H "apikey: $ANON_KEY" -H "Content-Type: application/json" -H "Origin: $APP_URL" -H "X-Real-IP: 203.0.113.$i" \
  -d '{"amount":500,"email":"probe@example.com","name":"p","message":"","anonymous":false,"effect":"hearts"}'; done
```

Repeat with `-H "CF-Connecting-IP: 203.0.113.$i"` and with `-H "X-Forwarded-For: 203.0.113.$i"`. If any header lets all 16 through, set `TRUSTED_IP_HEADER` to a header the platform sets itself and a client cannot, for example `supabase secrets set TRUSTED_IP_HEADER=cf-connecting-ip`, or `x-forwarded-for:last` to use the last entry a single trusted proxy appends. With it set, only that header is read; if it is missing, every request shares one "unknown" bucket (limits stay on, shared). Run the loop again to confirm the 429s.
