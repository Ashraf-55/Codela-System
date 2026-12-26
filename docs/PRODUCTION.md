# Production deployment & operations
**Nothing here has been run on a real server by the author.** Follow it on a staging machine first.

## 1. Topology
Internet → reverse proxy (Caddy/nginx, terminates HTTPS) → Next.js (`:3000`) → API (`127.0.0.1:4000`, never public). Run both on one host.

## 2. Environment (`.env`, see `.env.example`)
`NODE_ENV=production`, `CSRF_SECRET` (≥ 32 random chars), `PAYMENT_PROVIDER=paymob` + Paymob keys, provider keys (Resend/Twilio/WhatsApp), `WEB_HOSTS` (your product domains), `ROOT_DOMAIN`, `API_URL=http://127.0.0.1:4000`.
Proxy trust: API `TRUST_PROXY=loopback` (Next and API on the same host); Web `WEB_TRUST_PROXY_HOPS=1` when exactly one reverse proxy sits in front of Next.js. Wrong values either break rate limiting (all users share one IP) or let clients spoof IPs: test with two different clients.
`PORTAL_REQUIRE_EMAIL_VERIFICATION` must stay on. `DATABASE_URL`: 3b. Persist `UPLOAD_DIR` on a real disk outside the repo/web root.

## 3. HTTPS / domains (Caddy example)
```
codela.example.com, *.codela.example.com {
  reverse_proxy 127.0.0.1:3000
}
```
Wildcard certificates need a DNS-challenge plugin. Tenant custom domains: DNS TXT verification exists in the product, but automatic certificate issuance for them is NOT implemented (use Caddy On-Demand TLS with an `ask` endpoint, or a CDN). Until configured, do not promise customers HTTPS on their own domains.

## 3b. The database: PostgreSQL
Production runs on PostgreSQL 16. Set `DATABASE_URL=postgres://codela:<password>@127.0.0.1:5432/codela` in `.env` (docker compose: only `POSTGRES_PASSWORD`). Without it the API runs on the SQLite file and says so in the log: that is for development.
- **New server:** `sudo -u postgres createuser -P codela && sudo -u postgres createdb -O codela codela`. The first start of the API sets up the empty database. The search index needs the `pg_trgm` extension (package `postgresql-contrib`; a database owner may create it); without it search works, slowly.
- **Moving existing SQLite data:** stop the API, `npm run db:to-pg -- data/codela.db` (compares every table and every business, and writes nothing if one differs), then start. If the SQLite file still holds businesses and the PostgreSQL database is empty, the API refuses to start.
- **Back to SQLite:** `npm run db:pg -- backup <new-file.db>` writes a verified SQLite file.
- **Keep it private:** listen on localhost or a private network, never the internet; the disk encryption of 5.2 applies to PostgreSQL's data folder.

| | Status |
|---|---|
| The whole test suite; two servers started on one empty database; first start, encrypted backup, restore into another database, upgrade | Runs in the `postgres` workflow on every change to the API or the database (`scripts/pg-backup-drill.sh`) |
| Browser tests (227 passed, 3 need a platform admin account) and the load test (100,000 records, 200 users, 9 of 9) | Run by hand on 2026-12-26 |
| `docker-compose.yml` with its PostgreSQL service (`deploy/install.sh`: first start, HTTPS with a test certificate, restart, update, backup) | Runs in the `deploy` workflow |
| A real server with a real domain and certificate | **Never run** yet |

## 4. Build & run
```
npm ci && npm run check
npm run build
# two supervised processes (systemd/pm2): 
npm run start:api      # API
npm run start:web      # Next.js
```
Health: `GET /api/v1/health` (process) and `GET /api/v1/ready` (database). Point uptime monitoring at `/api/v1/ready`.

## 5. Backups (database + uploads, encrypted, off the server) — plan M-2
`npm run backup` (daily via `deploy/systemd/codela-backup.timer`) writes ONE archive `data/backups/codela-YYYYMMDD-HHMMSS.tar.age` containing:
- `db.sqlite`: a consistent snapshot of the database (integrity-checked),
- `uploads.tar`: every uploaded file the snapshot refers to (from local disk or from S3 upload storage),
- `manifest.json`: row counts per table and per company, a SHA-256 per file, app version, last migration, and any file listed in the database but missing from storage (`missingUploads`, also printed as a warning).

The archive is encrypted with [age](https://age-encryption.org) to `BACKUP_AGE_RECIPIENT` (a **public** key, `age1…`). The private key is **never** put on the server: make it on your own computer with `age-keygen -o codela-backup-key.txt`, put the printed public key in `.env`, and keep the key file in two safe places off the server. Without the key no one (including whoever gets the server) can read a backup; if you lose it, every backup is lost too.

With `BACKUP_S3_ENDPOINT`, `BACKUP_S3_BUCKET`, `BACKUP_S3_REGION`, `BACKUP_S3_ACCESS_KEY_ID`, `BACKUP_S3_SECRET_ACCESS_KEY` (optional `BACKUP_S3_PREFIX`) each archive is also sent to S3-compatible storage (AWS S3, Cloudflare R2, Backblaze B2). Give that key **write-only** permission (PutObject, no read, no delete) and turn on bucket versioning or object lock; the app never deletes anything remotely. The storage service checks every upload against its MD5 (`Content-MD5`), so a damaged transfer is refused. An unencrypted backup is never sent: with S3 set and no recipient the backup fails. `BACKUP_KEEP` (default 14) archives stay locally; each run is recorded in `job_runs` (`backup`) and two runs never overlap.

### 5.1 Restore (tested automatically: `apps/api/test/backup.test.ts`, weekly drill `.github/workflows/restore-drill.yml`)
1. Copy the archive to the machine (from `data/backups` or the bucket) and the private key file (only for the restore; delete it afterwards).
2. `npm run restore -- codela-YYYYMMDD-HHMMSS.tar.age data/restored/codela.db --uploads data/restored/uploads --identity /path/codela-backup-key.txt`
   It decrypts, then checks **before writing anything**: every hash in the manifest, the database integrity check, every row count per table and per company, and every file. A wrong key, a damaged or changed archive stops it with nothing written. It writes only to a **new** database file and a **new** (or empty) uploads folder.
3. Stop the API, move the restored database into an EMPTY PostgreSQL database (`npm run db:to-pg -- data/restored/codela.db`), point `DATABASE_URL` and `UPLOAD_DIR` at the restored ones, start the API, sign in and open a few records. (On SQLite: point `DATABASE_FILE` at the restored file.)
Older single-file backups (`codela-*.db`) still restore with `npm run restore -- <file.db> <new.db>`.
Rehearse once a month on a staging machine: `npx tsx scripts/restore-drill.mts` runs the whole cycle (demo data → backup → restore → compare) and also downloads the archive back from the bucket when `BACKUP_S3_*` is set.

### 5.2 Encryption at rest (S6)
- **The server disk:** the SQLite file is not encrypted by the app (only the sensitive secrets inside it are, with `SECRETS_KEY`). Use an encrypted volume: the provider's encrypted block storage, or LUKS on your own machine.
- **Backups leaving the server:** handled by 5 (age, public key only on the server). To inspect an archive by hand: `age -d -i codela-backup-key.txt codela-….tar.age | tar -x`.
- Never commit a backup, a key or `data/` to the repository.

### 5.3 What is proven and what is not (read before going live)
| | Status |
|---|---|
| Encrypted backup, restore, wrong key, damaged archive, changed counts/files, restore to new locations only | Passed in Vitest on every push (in-process fake S3 that checks AWS signatures and MD5) |
| The same S3 code against a real S3-compatible server (RustFS) with signature checks, plus the full restore drill with the archive downloaded back from the bucket | Passed locally and in the weekly `restore-drill` workflow |
| Interoperability with the `age` command-line tool (both directions) | Passed (tests + drill) |
| **Your real bucket (AWS S3 / R2 / B2) and your real keys** | **Never run** — no credentials exist yet. Once they are in `.env` on the server run **`npm run backup:live-check`**: it writes one small encrypted test object and confirms the storage accepted the exact bytes. It exits with code 2 and "Not configured, nothing was sent" when a setting is missing. Then run `npm run backup` once and the restore drill against a copy downloaded from the bucket. |

### 5.3a Disaster recovery (the server is lost)
1. New server: install as in §4, put the same `.env` on it (keep a copy of `.env` and the backup key **off** the server, e.g. in a password manager — without the key the backups cannot be opened).
2. Download the latest archive from the bucket and restore it as in §5.1 (new locations only), move it into the new, empty PostgreSQL with `npm run db:to-pg` and point `UPLOAD_DIR` at the files.
3. Start the API, then the web app, then switch DNS.
4. Check: every business owner can sign in and a stored file opens.

`npm run dr:drill` rehearses steps 2–4 on a copy: it backs up, writes a change **after** the backup, restores into new folders, starts a fresh API on the restored copy, signs in every demo business, downloads a restored file and compares its bytes, and confirms the later change is gone (that is the data you lose). It writes the measured times to `DR_REPORT` (default: the drill folder).

| | Status |
|---|---|
| The drill above with the demo data (10 businesses), archive kept locally | Passed locally: recovery 5.5 s from restore start to sign-ins served, restored data 1.5 s old |
| The same with the archive downloaded back from an S3-compatible server (RustFS) | Runs in the `drill` job of the `restore-drill` workflow (weekly and on changes) |
| **Recovery time on your real data** | **Not measured**: it grows with the database and uploads size and the download from your bucket. Run `npm run dr:drill` with your `BACKUP_S3_*` settings on a spare machine before going live and write the time down |
| **Data loss (RPO)** | At most one backup interval: daily with `codela-backup.timer`. Run backups more often if a day of data is too much to lose |
| A real server rebuild, DNS switch | **Never run**: no production servers yet |

### 5.4 Database upgrades and rollback (plan M-3)
**On PostgreSQL:** after deploying code with new migrations, stop every API instance and run `npm run db:pg -- upgrade data/backups/upgrade-<date>.db`, then start. It refuses while an API is connected, keeps the previous data as schema `codela_old_…` until you drop it, and leaves PostgreSQL unchanged if anything differs. The API does not start on an older schema (exit 75, with this instruction in the log). The whole database is copied, so the pause grows with it: rehearse it on a restored backup first. To go back: restore the backup taken before the upgrade, with the older code.

**On SQLite:**
- On start, the API compares the migrations it ships with the ones already applied (`__drizzle_migrations`). When a database that already has data is about to get new migrations, it first writes `codela-premigrate-YYYYMMDD-HHMMSS-at-<last migration>.db` to `BACKUP_DIR` (integrity-checked, after a free-space check; the newest `BACKUP_KEEP` are kept) and logs `pre-migration backup written`.
- If that copy cannot be made (disk full, folder not writable) **the API does not start** and no migration is applied. The log line reads `API not started: pre-migration backup failed: … pending migration(s) (…) were NOT applied`. Fix the cause and start again.
- Every push tests the upgrade from demo snapshots of older versions (`packages/db/test/snapshots/`, demo data only): all later migrations apply, no table loses rows, `PRAGMA integrity_check` is `ok`, `foreign_key_check` is empty, and the ten demo owners sign in. New migrations that `DROP`, `DELETE`, or `UPDATE` without `WHERE` fail the tests unless the owner approved them and the statement carries `-- migration-approved: <who, when, why>`.
- **Rollback after a bad upgrade:**
  1. Stop the API (`systemctl stop codela-api`).
  2. `npm run restore -- data/backups/codela-premigrate-<time>-at-<NNNN>.db data/rollback/codela.db` (writes a new, checked file; the current database is left untouched for investigation).
  3. Check out / unpack the previous release (`git checkout <previous tag>`, `npm ci`).
  4. Point `DATABASE_FILE` at `data/rollback/codela.db` and start the API. The previous release finds no pending migrations and starts on the copy.
  5. Data written between the upgrade and the rollback is only in the set-aside database: copy anything needed by hand before deleting it.

## 5b. Uploaded files on S3-compatible storage (several API servers)
`UPLOAD_STORAGE=s3` with `UPLOAD_S3_ENDPOINT`, `UPLOAD_S3_BUCKET`, `UPLOAD_S3_REGION`, `UPLOAD_S3_ACCESS_KEY_ID`, `UPLOAD_S3_SECRET_ACCESS_KEY` (optional `UPLOAD_S3_PREFIX`) keeps every uploaded file (documents, X-rays, receipts, proofs, avatars, lesson videos) in a **private** bucket (read/write/delete key, separate from the backup key) instead of `UPLOAD_DIR`; the API still streams them with the same access checks, so the bucket is never public. Default is the local disk. A half-configured S3 setting stops the API at start rather than silently writing to disk. Moving existing files: copy `UPLOAD_DIR/<tenant>/<key>` to `<prefix><tenant>/<key>` with any S3 tool, or restore a backup with `uploadsStorage` (`apps/api/src/backup.ts`). Tested against the in-process fake and RustFS; **not yet against your real bucket**.

## 5c. Company sign-in (SSO, OpenID Connect)
The owner connects the company's identity provider in **Settings > Company sign-in (SSO)**: issuer URL, client ID, client secret (stored encrypted with `SECRETS_KEY`, never shown again), optional allowed e-mail domains. Register the app at the provider as a *web* application with the redirect URI shown there (`https://<your web domain>/login/sso`, from `PUBLIC_WEB_URL` when set) and the scopes `openid email profile`. Staff then follow the link **Company sign-in (SSO)** (Arabic: «شركتك تستخدم SSO؟ ادخل بحساب الشركة») under the login form and enter the business address.
- It works next to the password login (nothing is switched off) and only for people who already have an active login in that business (no automatic accounts). The provider must confirm the e-mail (`email_verified`).
- A user who turned on two-step sign-in still enters the authenticator code after the provider, with the same five-attempt lock-out as the password login; "require two-step sign-in" for the team applies as before.
- Security: authorization code + PKCE (S256), state and nonce in a signed, single-use, 10-minute cookie; ID tokens are accepted only with an asymmetric signature from the provider's published keys (RS/PS/ES), the right issuer, audience, nonce and expiry. Every refusal is written to the audit log (`auth.sso.failed`), every SSO sign-in as `auth.login` with `method: sso`.

| | Status |
|---|---|
| Sign-in, second step, lock-out, forged/expired/wrong-audience/wrong-nonce/`alg: none` tokens, wrong state, replay, unverified/unknown e-mail, other business, domain rule | Passed in Vitest on every push (in-process provider that checks the secret, redirect URI and PKCE) |
| The same code against a real Keycloak (its own login page, real tokens and keys) | Passed locally and in the `sso-keycloak` job of the `restore-drill` workflow |
| **Your company's Microsoft Entra / Google Workspace / Okta tenant** | **Never run** — no IdP account exists yet. After saving the settings run **`npm run sso:live-check -- <business address>`** on the server (discovery + signing keys; exit 2 = not configured), use **Check connection** in Settings, then sign in once with a test account. |

## 5d. More than one API instance
Several API processes can serve the same database behind Caddy (`deploy/Caddyfile.api-pool`, `deploy/systemd/codela-api@.service`): Caddy spreads requests round-robin, skips an instance that fails `/api/v1/health` and retries a request on another one. The web app's `API_URL` points at the pool (`http://127.0.0.1:4000`); the instances listen on 4001, 4002, …
- **Every instance**: `RATE_LIMIT_STORE=database`. The sign-in, form, API and assistant limits then count in the `rate_limit_hits` table, once for all instances; left at the default (`memory`) each instance counts alone and every limit is multiplied by the number of instances. Expired counters are pruned hourly.
- **Exactly one instance** has `MIGRATE_ON_START=1` (the systemd template gives it to port 4001); the others start with `0` and, while a migration is pending, exit with code 75 and are restarted by systemd until it is applied. Two instances never migrate at once.
- **Client addresses**: with the web app and Caddy on the same machine keep `TRUST_PROXY=loopback` on the API (two local proxies). `TRUST_PROXY=1` would make every visitor look like the web app, and one visitor's sign-in limit would block everyone. On separate machines list the web servers in `API_POOL_TRUSTED` (Caddy) and Caddy's address in `TRUST_PROXY`.
- Sessions, background-job locks (`job_runs`) and everything else a request needs are already in the database; uploaded files go to S3 (`UPLOAD_STORAGE=s3`, §5b) once instances run on different machines.
- Known, bounded: the plan-limit check on record counts keeps a 30-second per-process estimate far below the limit (above 95% it always counts exactly), so two instances together can pass a record limit by what the other instance wrote in those 30 seconds while the business was under 95%.

| | Status |
|---|---|
| Shared rate-limit counters, window reset, pruning; two app instances sharing one sign-in limit; sessions valid on the other instance; the non-migrating instance refusing to start while a migration is pending | Passed in Vitest on every push (`rate-limit-store.test.ts`, `multi-instance.test.ts` part 1) |
| Two real API processes behind Caddy 2.10.2 (`deploy/Caddyfile.api-pool`): both answer, one session, the 31st wrong sign-in from one visitor is refused across both while another visitor is not, the pool keeps answering after one instance stops | Passed locally and in the `multi-instance` job of the `restore-drill` workflow. The same test fails with `RATE_LIMIT_STORE=memory` (the 31st attempt gets through) |
| The same on **PostgreSQL** | Two servers on one empty database, one sets it up and the other waits: `postgres` workflow. By hand (2026-12-26): one session on both, and 10 simultaneous bookings of one slot gave one booking each time. The part behind Caddy has **not** been run on PostgreSQL |
| Instances on **separate machines** / your production servers | **Never run**: no servers yet |

## 6. Logging & monitoring
The API logs unhandled errors to stdout (`[api] unhandled error METHOD path message`, no bodies/secrets); collect with journald/pm2 logs. No error-tracking service (Sentry etc.) is integrated; add one if needed.

## 7. Upgrade procedure
Back up (`npm run backup`) → `git pull`/new zip → `npm ci` → `npm run check` → stop the API → `npm run db:pg -- upgrade …` when the API says the schema is behind (5.4) → start the API → restart web. Rollback: 5.4.

## 8. Go-live checklist
- [ ] Staging run of `npm run check` and a manual walk-through
- [ ] Paymob sandbox payment end to end (callback URL reachable over HTTPS), then live keys
- [ ] E-mail/SMS/WhatsApp test messages to your own phone/mailbox
- [ ] `npm run backup:live-check` OK with the real bucket and key, then a backup + restore rehearsal from the bucket copy (5.1, 5.3), encrypted volume (5.2)
- [ ] `/api/v1/ready` monitored; disk space alert
- [ ] Super-admin created with a unique strong password

## Account recovery (owners / staff)
`/recover` (web) + `POST /auth/forgot-password`, `/auth/reset-password`, `/auth/verify-email`, `/auth/resend-verification`. Signed stateless links: reset = 1 hour, single use (bound to the old password hash), revokes every session, clears a lock-out; verification = 24 hours. Always answers identically for unknown accounts. Set `PUBLIC_WEB_URL` so the e-mailed links point at your domain. Platform (Codela staff) accounts have no tenant outbox, so they have NO self-service reset (not implemented): create a replacement super admin with `npm run create-admin` using a new e-mail.

## Error monitoring
Set `SENTRY_DSN` (Sentry, GlitchTip or self-hosted). Without it nothing is sent. The API reports unhandled 5xx errors, `unhandledRejection` and `uncaughtException`; the web app reports server-side render / route-handler errors (`instrumentation.ts`). Only error type, scrubbed message (e-mails, tokens, query strings removed), stack, method and path leave the server — never headers, cookies or bodies. Identical errors are sent at most once a minute, max 30 a minute. This is a small Sentry-protocol client, not the official SDK (no breadcrumbs / traces). Not verified against a live Sentry project.

## Running it (pick one)
* **One command (recommended):** on a clean Ubuntu 24.04 server whose domain already points at it: `sudo bash deploy/install.sh saas.example.com`. It installs Docker, writes `.env` with random secrets, starts everything and creates the platform admin; run it again after `git pull` to update. The `deploy` workflow does exactly this on a clean machine.
* **Docker:** `cp .env.example .env` (fill CSRF_SECRET etc.), `DOMAIN=app.example.com ROOT_DOMAIN=example.com docker compose up -d --build`. Caddy gets HTTPS certificates for `DOMAIN` automatically; tenant subdomains need a wildcard certificate (DNS challenge, see `deploy/Caddyfile`). Data lives in the `codela-pg` (database) and `codela-data` (files, backups) volumes.
* **pm2:** `npm ci && npm run build && pm2 start deploy/ecosystem.config.cjs && pm2 save && pm2 startup`.
* **systemd:** copy `deploy/systemd/*` to `/etc/systemd/system/`, edit `User` / `WorkingDirectory`, `systemctl enable --now codela-api codela-web codela-backup.timer`.
* Always: `DATABASE_URL` set (3b), a reverse proxy in front (`TRUST_PROXY=1`, `WEB_TRUST_PROXY_HOPS=1`), `BACKUP_AGE_RECIPIENT` + `BACKUP_S3_*` set so backups leave the machine encrypted (5).
* None of these files was executed in the authoring environment (no Docker, no network). Treat the first deployment as the test and read the logs.
