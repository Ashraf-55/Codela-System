# Production deployment & operations
**Nothing here has been run on a real server by the author.** Follow it on a staging machine first.

## 1. Topology
Internet → reverse proxy (Caddy/nginx, terminates HTTPS) → Next.js (`:3000`) → API (`127.0.0.1:4000`, never public). Run both on one host.

## 2. Environment (`.env`, see `.env.example`)
`NODE_ENV=production`, `CSRF_SECRET` (≥ 32 random chars), `PAYMENT_PROVIDER=paymob` + Paymob keys, provider keys (Resend/Twilio/WhatsApp), `WEB_HOSTS` (your product domains), `ROOT_DOMAIN`, `API_URL=http://127.0.0.1:4000`.
Proxy trust: API `TRUST_PROXY=loopback` (Next and API on the same host); Web `WEB_TRUST_PROXY_HOPS=1` when exactly one reverse proxy sits in front of Next.js. Wrong values either break rate limiting (all users share one IP) or let clients spoof IPs: test with two different clients.
`PORTAL_REQUIRE_EMAIL_VERIFICATION` must stay on. Persist `DATABASE_FILE` and `UPLOAD_DIR` on a real disk outside the repo/web root.

## 3. HTTPS / domains (Caddy example)
```
codela.example.com, *.codela.example.com {
  reverse_proxy 127.0.0.1:3000
}
```
Wildcard certificates need a DNS-challenge plugin. Tenant custom domains: DNS TXT verification exists in the product, but automatic certificate issuance for them is NOT implemented (use Caddy On-Demand TLS with an `ask` endpoint, or a CDN). Until configured, do not promise customers HTTPS on their own domains.

## 4. Build & run
```
npm ci && npm run check
npm run build
# two supervised processes (systemd/pm2): 
npm run start:api      # API
npm run start:web      # Next.js
```
Health: `GET /api/v1/health` (process) and `GET /api/v1/ready` (database). Point uptime monitoring at `/api/v1/ready`.

## 5. Backups (database + uploads)
`npm run backup` writes a consistent, integrity-checked copy to `data/backups` (keeps `BACKUP_KEEP`=14). Schedule it, e.g. cron `15 2 * * * cd /srv/codela && npm run backup`, then copy `data/backups` AND `UPLOAD_DIR` off the machine (rsync/object storage), **encrypted** (5.2).

### 5.1 Restore (tested automatically: `apps/api/test/backup.test.ts`)
1. `npm run restore -- data/backups/codela-YYYYMMDD-HHMMSS.db data/codela-restored.db` checks the backup (SQLite integrity check), writes it to a **new** file and checks that copy. It refuses to write over a file that exists, so the live database is never overwritten by mistake.
2. Stop the API, point `DATABASE_FILE` at the new file (or move the old file aside and rename the new one), restore `UPLOAD_DIR` from the same date, start the API. Pending migrations run on start.
3. Sign in and open a few records. The automated test does the same on every run: real data through the API, backup, restore to a new file, then **every table has the same number of rows** and the owner signs in to the same customers.
Rehearse it on the staging machine once a month and after every upgrade.

### 5.2 Encryption at rest (S6)
- **The server disk:** the SQLite file is not encrypted by the app (only the sensitive secrets inside it are, with `SECRETS_KEY`). Use an encrypted volume: the provider's encrypted block storage (most providers turn it on per volume), or LUKS on your own machine. This is the hosting setup's job, done once when the server is created.
- **Backups leaving the server:** encrypt before the copy leaves the machine, with a key that is **not** stored on that server. With [age](https://age-encryption.org): `age -r <public-key> -o codela-….db.age data/backups/codela-….db` (the private key stays offline). Or with OpenSSL: `openssl enc -aes-256-cbc -pbkdf2 -salt -in codela-….db -out codela-….db.enc -pass file:/root/backup.pass` (keep `/root/backup.pass` readable by root only and keep a copy of it outside the server). Do the same for the uploads archive.
- To restore an encrypted copy: decrypt it to a file first (`age -d -i key.txt …` or `openssl enc -d -aes-256-cbc -pbkdf2 …`), then 5.1.
- Never commit a backup, a key or `data/` to the repository.

## 6. Logging & monitoring
The API logs unhandled errors to stdout (`[api] unhandled error METHOD path message`, no bodies/secrets); collect with journald/pm2 logs. No error-tracking service (Sentry etc.) is integrated; add one if needed.

## 7. Upgrade procedure
Back up → `git pull`/new zip → `npm ci` → `npm run check` → restart API (migrations run on start; they are additive) → restart web.

## 8. Go-live checklist
- [ ] Staging run of `npm run check` and a manual walk-through
- [ ] Paymob sandbox payment end to end (callback URL reachable over HTTPS), then live keys
- [ ] E-mail/SMS/WhatsApp test messages to your own phone/mailbox
- [ ] Backup + restore rehearsal (5.1), encrypted volume and encrypted off-server backups (5.2)
- [ ] `/api/v1/ready` monitored; disk space alert
- [ ] Super-admin created with a unique strong password

## Account recovery (owners / staff)
`/recover` (web) + `POST /auth/forgot-password`, `/auth/reset-password`, `/auth/verify-email`, `/auth/resend-verification`. Signed stateless links: reset = 1 hour, single use (bound to the old password hash), revokes every session, clears a lock-out; verification = 24 hours. Always answers identically for unknown accounts. Set `PUBLIC_WEB_URL` so the e-mailed links point at your domain. Platform (Codela staff) accounts have no tenant outbox, so they have NO self-service reset (not implemented): create a replacement super admin with `npm run create-admin` using a new e-mail.

## Error monitoring
Set `SENTRY_DSN` (Sentry, GlitchTip or self-hosted). Without it nothing is sent. The API reports unhandled 5xx errors, `unhandledRejection` and `uncaughtException`; the web app reports server-side render / route-handler errors (`instrumentation.ts`). Only error type, scrubbed message (e-mails, tokens, query strings removed), stack, method and path leave the server — never headers, cookies or bodies. Identical errors are sent at most once a minute, max 30 a minute. This is a small Sentry-protocol client, not the official SDK (no breadcrumbs / traces). Not verified against a live Sentry project.

## Running it (pick one)
* **Docker:** `cp .env.example .env` (fill CSRF_SECRET etc.), `DOMAIN=app.example.com ROOT_DOMAIN=example.com docker compose up -d --build`. Caddy gets HTTPS certificates for `DOMAIN` automatically; tenant subdomains need a wildcard certificate (DNS challenge, see `deploy/Caddyfile`). Data lives in the `codela-data` volume.
* **pm2:** `npm ci && npm run build && pm2 start deploy/ecosystem.config.cjs && pm2 save && pm2 startup`.
* **systemd:** copy `deploy/systemd/*` to `/etc/systemd/system/`, edit `User` / `WorkingDirectory`, `systemctl enable --now codela-api codela-web codela-backup.timer`.
* Always: ONE api instance (SQLite), a reverse proxy in front (`TRUST_PROXY=1`, `WEB_TRUST_PROXY_HOPS=1`), off-machine copies of `data/backups` and `data/uploads`.
* None of these files was executed in the authoring environment (no Docker, no network). Treat the first deployment as the test and read the logs.
