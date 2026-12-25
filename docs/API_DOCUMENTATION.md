# API_DOCUMENTATION

Base path `/api/v1`. JSON in/out: success `{ "data": …, "meta"?: { total, page, pageSize } }`; error `{ "error": { "code", "message", "fields"? } }` (`fields` = `{ field: [messages] }`, nested rows as `lines.0.desc`). Auth = httpOnly cookie (`sid` tenant users, `psid` Codela staff). Every mutating authenticated request must send `x-csrf-token` equal to the `csrf` (`pcsrf`) cookie. Global rate limit 600 req/min/IP; auth and public-form endpoints have stricter limits (`429 RATE_LIMITED`).
Error codes you will meet: `VALIDATION_ERROR` 400 · `REFERENCE_NOT_FOUND` 400 · `UNAUTHORIZED` 401 · `FORBIDDEN`/`ACCOUNT_SUSPENDED` 403 · `PLAN_LIMIT_EXCEEDED` 403 · `SUBSCRIPTION_INACTIVE` 402 · `NOT_FOUND` 404 · `CONFLICT`/`IN_USE`/`IMMUTABLE`/`INVALID_TRANSITION` 409 · `METHOD_NOT_ALLOWED` 405 (append-only/system records) · `PAYMENT_NOT_CONFIGURED` 501 + product-specific 409 codes (`SLOT_TAKEN`, `INSUFFICIENT_STOCK`, `OVERPAYMENT`, …).

## Public (no session)
| Method & path | Purpose |
|---|---|
| `GET /health` | liveness |
| `GET /public/products` · `GET /public/plans?productSlug=` | marketing data (active products/plans only) |
| `POST /public/leads` | demo/contact request → Codela sales pipeline (honeypot `website`, rate limited) |
| `GET /public/site` · `GET /public/site-meta` | published tenant site + its public catalogs/forms (tenant from Host) |
| `GET /public/catalog/:entity?…filters&sort&page` | public catalog of an entity flagged `public` (forced availability filters) |
| `POST /public/forms/:key` | public forms (inquiries, booking requests, …) |
| `GET\|POST /public/actions/:key` | product actions: `quote`, `checkout`, `track`, `availability`, `book`, `status`, `cancel`, `course`, `register`, `verify`, `order` |
| `POST /webhooks/:provider` | signed payment webhooks (idempotent) |

## Auth
`POST /auth/register-business` (creates tenant + owner + trial) · `POST /auth/login` · `POST /auth/logout` · `GET /auth/me` · staff: `POST /platform/auth/login`, `POST /platform/auth/logout`, `GET /platform/me`.

## Tenant (session + permissions)
| Area | Endpoints |
|---|---|
| Generic product data | `GET /tenant/p-meta` · `GET /tenant/dashboard` · `GET /tenant/reports/:key` · `GET\|POST /tenant/p/:entity` · `GET\|PATCH\|DELETE /tenant/p/:entity/:id` (list supports `q`, `page`, `pageSize`, `sort`, `dir`, equality filters and `<field>_from/_to` ranges for declared filterable fields) |
| Search | `GET /search?q=&page=&pageSize=&type=` (tenant + permission scoped) |
| Subscription | `GET /tenant/subscription` · `POST …/checkout` · `POST …/checkout/:txId/sandbox-confirm` · `POST …/activate` (sandbox shortcut) · `POST …/cancel` · `POST …/change-plan` · `GET /tenant/billing/invoices` |
| Add-ons | `GET /tenant/addons` · `POST /tenant/addons/:key/activate` · `POST …/cancel` |
| Website & domains | `GET\|PUT /tenant/site` · `POST /tenant/site/publish` · `GET\|POST /tenant/domains` · `POST …/:id/verify` · `POST …/:id/primary` · `DELETE …/:id` |
| Team & settings | `GET\|POST /tenant/employees` · `PATCH /tenant/employees/:id` · `GET\|PATCH /tenant/settings` · `GET /tenant/audit-logs` |
| Messaging | `GET /tenant/notifications` · `POST …/:id/read` · `GET /tenant/outbox` · `POST /tenant/outbox/:id/retry` |

## Codela platform (staff session)
`GET /platform/tenants[?q&product&status&subscription&page]` · `GET /platform/tenants/:id` · `PATCH /platform/tenants/:id/status` · `GET /platform/products` · `PATCH /platform/products/:slug` · `GET /platform/plans` · `PATCH /platform/plans/:id` · `GET\|POST /platform/addons` · `PATCH /platform/addons/:key` · `GET /platform/analytics` · `GET\|POST /platform/leads` · `GET /platform/leads/pipeline` · `PATCH /platform/leads/:id` · `GET\|POST /platform/tasks` · `PATCH /platform/tasks/:id` · `GET\|PUT /platform/settings/:key` · `POST /platform/staff` · `GET /platform/audit-logs`.

## Product entities
`GET /tenant/p-meta` returns, for the signed-in user, every readable entity of the tenant's product with its fields, types, enums and permissions — that is the authoritative per-product reference. Each product's rules live in `apps/api/src/products/defs/<product>.ts` and are exercised by `apps/api/test/<product>.test.ts`.

## Legacy customers API
`GET|POST /tenant/customers` · `GET|PATCH|DELETE /tenant/customers/:id` is **deprecated** (audit L-1). It still works exactly as before (same answers, permissions `customers.*`, plan limits and audit), but every answer carries `Deprecation: true` and `Link: <…#legacy-customers-api>; rel="deprecation"`, and each call is marked `"deprecated": true` in the request log so its use can be measured. Nothing is removed without the owner's decision.
**Use instead:** the product's own customer records through the generic entity API, `GET|POST /tenant/p/:entity` and `GET|PATCH /tenant/p/:entity/:id`, with the entity of the product (`customer` in most products, `patient` in Medical, `client` in Estate and Build, `student` in Learn; `GET /tenant/p-meta` lists them). One person across roles is found through `GET /tenant/parties/match?phone=&email=`.

## Codela AI, Connect, Automation and Outlook
All under `/api/v1/tenant`, session + CSRF as above; each route checks the caller's permissions.

| Area | Endpoints |
|---|---|
| AI assistant and agents | `GET /ai/status` (includes `agents`, `provider`) · `PUT /ai/settings` (`enabled`, `monthlyBudgetUsd`, `medicalConsent`, `disabledAgents`) · `POST /ai/chat` (`message`, `history`, optional `agent`) |
| Forecasts and alerts | `GET /outlook`: six complete months of income and spending, next-month trend, unusual months, items running out, with `sources` and `assumptions`. Needs `reports.read` and read on each source |
| Connect | `/developers/keys`, `/developers/webhooks`, `/developers/deliveries/:id/redeliver` (see the developers page in the app) |
| Plan limits | `maxApiKeys`, `maxWebhooks`, `maxAutomationRules`, `maxAiUsdMonthly` in a plan's `limits` |
