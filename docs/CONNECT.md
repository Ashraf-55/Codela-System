# Codela Connect (CODELA 2.0, Phase 3)

Settings → Developers (`/app/settings/developers`), for the owner and any custom role given `developers.manage`.
There is no new menu, and webhooks don't get their own queue: deliveries go through the existing outbox.

## What was tested, and against what

| Part | Tested here | Against the real service |
|---|---|---|
| API keys, webhooks, signatures, SSRF | Vitest (`connect-api-keys`, `connect-webhooks`) and Playwright (`developers.spec.ts`) | Not applicable: this is our own code |
| Paymob | Vitest against an in-process fake of Paymob's documented endpoints (`connect-paymob`, `paymob`) | **Never run.** There are no Paymob keys yet |
| WhatsApp Cloud API, Twilio SMS, Resend e-mail | Vitest with a fake transport (`connect-messaging`, `delivery`) | **Never run.** There are no accounts yet |

Once the keys are in the server environment, run `npm run connect:live-check -- paymob|whatsapp|sms|email`:

| Exit code | Meaning |
|---|---|
| 0 | Passed |
| 1 | The provider answered with an error |
| 2 | Keys are missing, so nothing was called |

- `LIVE_CHECK_TO=<number or e-mail>` also sends one real message.
- For Paymob, the check registers a 1.00 EGP test order and prints the hosted payment page. Pay on it with a test card, then confirm that the callback reached the server.
- The check never prints a key.

## API keys
- **Format:** `cdl_` followed by 43 random characters. The key is shown once. Only its SHA-256 hash and the first 12 characters are stored.
- **Usage:** send `Authorization: Bearer cdl_...` to `/api/v1/tenant/...` and `/api/v1/search`. No cookie or CSRF token is needed. The web proxy passes on only this form of the header.
- **Scopes:** chosen from the same permission catalogue as custom roles.
  - The person creating the key can only pick permissions they hold themselves.
  - Every request uses the key's scopes that its creator still holds. If the creator loses a permission or leaves, the key loses it too.
- **Where a key is refused (403 `API_KEY_NOT_ALLOWED`):** sign-in routes, notifications, and key/webhook management. The platform admin never accepts a key.
- **Other limits:** at most 20 active keys per business. Expiry, revoke, and a "last used" time are tracked. The existing rate limit applies.
- **Audit:** creating and revoking a key are audited. A record changed with a key is audited under its creator.

## Webhooks
- **Events:** `<entity>.created`, `.updated`, `.deleted` and `.status_changed`.
  - They are emitted by `products/store.ts` for every record change, including changes made by hooks, in the same transaction as the change.
  - An endpoint only gets events for modules its creator can read.
  - Sensitive fields are never sent. For a sensitive entity, only the id, code and status are sent.
  - `ping` is a test event.
- **Delivery:** each delivery is a `notification_outbox` row with channel `webhook`. The existing worker and back-off retry it up to 6 times (1, 2, 4, 8, 16 and 32 minutes).
  - The delivery log shows the HTTP status of each delivery.
  - After 5 deliveries in a row fail, the endpoint is switched off, and the business gets a notification and an audit row.
- **Signature:** `Codela-Signature: t=<unix>,v1=<hex HMAC-SHA256(secret, "<t>.<raw body>")>`. Other headers are `Codela-Event` and `Codela-Delivery`.
  - Receivers should reject a signature older than 5 minutes.
  - The secret is shown once and stored sealed with `SECRETS_KEY` (AES-256-GCM). Without `SECRETS_KEY` the feature is visibly off (501).
- **SSRF protection:**
  - https only in production.
  - No credentials in the URL, and only ports 80, 443 and 8000–9999.
  - Every resolved address must be public, and the connection is pinned to the address that was checked.
  - Redirects are not followed.
  - Limits: 10 s per request, a 256 KB body, and 16 KB of the response read.

## Paymob
See [PAYMENTS.md](PAYMENTS.md). Phase 3 adds:
- **Billing page:** a "Pay by card" button when `PAYMENT_PROVIDER=paymob`.
- **Signed browser return:** `GET /api/v1/webhooks/paymob/return` is verified with the same HMAC as the server callback. It goes through the same de-duplicated path, so a callback and a return apply once. It then sends the customer to `/app/billing?payment=success|failed|pending|invalid|error`.

## Messaging
The WhatsApp Cloud API, Twilio SMS and Resend adapters sit behind the existing outbox provider interface (`providers/notify.ts`).

Some failures can't be fixed by sending again: a malformed recipient, or an HTTP 400, 404 or 422 from the provider. These use up all attempts at once instead of being retried.
