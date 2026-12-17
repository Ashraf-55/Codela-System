# End-to-end tests (Playwright)
Separate from the root workspace on purpose (the root `npm ci` is unaffected).

## One command (recommended)
From the repo root: `npm run verify`. It runs lint, typecheck, Vitest and the build, then starts the API and the built web app on their own ports (4100 / 3100) with a fresh database (demo data + a throw-away admin) and runs this suite against them. The same command runs in GitHub Actions (`.github/workflows/verify.yml`).
- `npm run verify -- --all-browsers` adds the screen sweep in Firefox and WebKit (nightly in CI).
- `npm run verify` ends with the page-weight budget: `npm run size` (in e2e) prints the HTML, CSS and JS each public page loads before its first paint and fails when a page is over its line in `scripts/site-size-budget.json` (raw KB). After a change that makes pages lighter, `npm run size -- --write` records the new sizes (+3%) so they cannot grow back.
- `npm run verify -- --lighthouse` adds the Lighthouse bar: each page runs 3 times (`LH_RUNS`); accessibility, best practices and SEO = 100 in every run, and the median performance ≥ 90 (every run is printed).
- `npm run verify -- --skip-check -- tests/tour.spec.ts` skips step 1 and runs one spec.
Reports go to the OS temp folder (`VERIFY_OUT`), never into the repo.

Once: `cd e2e && npm install && npm run install:browsers` (Chromium, Firefox, WebKit). On a machine that already has a Chromium, `E2E_CHROMIUM_PATH=<path to chrome>` uses it.

## By hand
Start the API and the web app (`npm run dev:api`, `npm run dev:web`), with a database that has the demo data (`npm run seed:demo`), then `cd e2e && npm test`.
Env: `E2E_BASE_URL` (default http://localhost:3000); `E2E_ADMIN_EMAIL` / `E2E_ADMIN_PASSWORD` / `E2E_ADMIN_TOTP_SECRET` for the Super Admin journeys (platform staff must use two-step sign-in: make the admin with `ADMIN_TOTP_SECRET=<base32> npm run create-admin`; `npm run verify` does all of this with random values); `DEMO_PASSWORD` if the demo was seeded with another password.

## What is here
| Spec | What it proves |
|---|---|
| all-products, product-sites-responsive, responsive | every product: published site, dashboard, menu links, no sideways scroll at desktop / tablet / phone |
| sweep | every screen of every product with the demo data, at 1440 and 390 px, in Chromium, Firefox and WebKit: no script error, refused call, `undefined`/`NaN`, or overflow |
| scenarios | real job roles step by step (employee, manager, accountant; fleet dispatcher → driver → hub → accountant → owner → customer service). The fleet roles change the demo data, so they run once per fresh seed (verify always seeds fresh) |
| navigation, tour | no duplicate menu links or names; the first-visit tour never covers a control |
| security-and-isolation | tenant isolation, cookies, CSRF, hostile input, staff permissions, stored markup, open redirects, lock-out, disguised uploads |
| a11y | axe-core WCAG 2.1 AA on public pages, every site and dashboard |
| the rest | product journeys (medical, quotations, site builder, estate map, lead performance, lesson media, manual payment, platform features) |

`npm run lighthouse` (in e2e) runs Lighthouse on the login page and every demo site. `node scripts/scenarios.cjs` (repo root) runs the scenarios alone, as before.
Shared helpers (a throw-away business, the problem watcher, UI login, the menu, the app's messages) live in `tests/helpers.ts`: one copy only.
