# Codela on Hostinger shared hosting (Business / Cloud "Node.js web app")

For trying the system and showing it to customers. Paying customers belong on a server with PostgreSQL (docs/PRODUCTION.md, `deploy/install.sh`).

`scripts/start-all.mjs` runs everything in **one process**: the host captures `listen()` and refuses connections between processes, so the website hands its API calls to the API in memory (`apps/api/src/inproc.ts`). Start-up itself is `apps/api/src/build.ts`, the same code `server.ts` uses.

## Publish
Shared plans cannot run `next build`. From a clean checkout: `bash scripts/hosting-branch.sh` builds the website and pushes HEAD plus the build to the branch `hostinger-saas`; the host installs every push to it. Never commit to that branch by hand.

hPanel: preset Express, Node.js 22, entry file `scripts/start-all.mjs`, no build script.

## Settings (environment variables)
| Name | Value |
|---|---|
| `WEB_HOSTS`, `ROOT_DOMAIN` | the site's host, e.g. `saas.codela.tech` |
| `CSRF_SECRET` | 32 or more random characters |
| `TRUST_PROXY` | `loopback` |
| `ADMIN_EMAIL`, `ADMIN_PASSWORD` | the first super admin, created only while there is no staff at all; remove them after the first sign-in |

Do not set `NODE_ENV` or `PORT`. `PAYMENT_PROVIDER=sandbox` is ignored here, because it gives paid plans away; `ALLOW_SANDBOX_PAYMENTS=1` allows it for a test.

## Data
Kept in `domains/<domain>/codela-v10-data/` (database, uploads, copies made before a migration, `secrets.key`), outside the web root and outside the per-deploy folders. `DATA_DIR` overrides the place. Copy that folder regularly: nothing on this plan copies it off the server.

## Limits
- SQLite, one process. The host stops it after 5 minutes without a visitor: the next visit takes a few seconds, and reminders, renewals and scheduled jobs only run while someone uses the system.
- Business websites open at `/sites/<slug>`; a subdomain or own domain for each customer needs the server.
