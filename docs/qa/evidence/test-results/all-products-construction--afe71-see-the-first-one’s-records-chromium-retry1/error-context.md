# Instructions

- Following Playwright test failed.
- Explain why, be concise, respect Playwright best practices.
- Provide a snippet of code with the fix, if possible.

# Test info

- Name: all-products.spec.ts >> construction >> tenant isolation: a second business of the same product cannot see the first one’s records
- Location: tests/all-products.spec.ts:37:5

# Error details

```
Error: {"error":{"code":"RATE_LIMITED","message":"Too many attempts, try again later","messageAr":"محاولات كثيرة جدًا، حاول مرة أخرى بعد قليل"}}

expect(received).toBe(expected) // Object.is equality

Expected: 201
Received: 429
```

# Test source

```ts
  1  | import { createHmac } from 'node:crypto';
  2  | import { expect, type Browser, type Page } from '@playwright/test';
  3  | 
  4  | /** Shared by the specs (one copy only): a throw-away business per journey, the owner's password, the problem watcher and the UI login. */
  5  | export const PW = 'Str0ng-Pass!1';
  6  | export const PRODUCTS = ['medical', 'realestate', 'ecommerce', 'restaurant', 'automotive', 'learning', 'construction', 'booking', 'fleet', 'business'] as const;
  7  | export const uid = () => `e2e${Math.random().toString(36).slice(2, 9)}`;
  8  | 
  9  | /** Registers a new business through the API; its browser context is already signed in as the owner. */
  10 | export async function business(browser: Browser, product: string, opts: { name?: string; publish?: boolean } = {}) {
  11 |   const slug = uid(); const ctx = await browser.newContext(); const api = ctx.request;
  12 |   const r = await api.post('/api/v1/auth/register-business', { data: { businessName: `${opts.name ?? 'E2E'} ${product} ${slug}`, slug, productSlug: product, name: 'Owner', email: `o@${slug}.test`, password: PW } });
> 13 |   expect(r.status(), await r.text()).toBe(201); const csrf = (await r.json()).data.csrfToken as string;
     |                                      ^ Error: {"error":{"code":"RATE_LIMITED","message":"Too many attempts, try again later","messageAr":"محاولات كثيرة جدًا، حاول مرة أخرى بعد قليل"}}
  14 |   const call = (m: 'post' | 'put' | 'patch', u: string, data: object = {}) => api[m](`/api/v1${u}`, { data, headers: { 'x-csrf-token': csrf } });
  15 |   if (opts.publish) { const pub = await call('post', '/tenant/site/publish'); expect(pub.status(), await pub.text()).toBe(200); }
  16 |   const h = { 'x-csrf-token': csrf };
  17 |   /** Creates a record through the API (must succeed) and returns its id. */
  18 |   const mk = async (entity: string, data: object) => { const x = await api.post(`/api/v1/tenant/p/${entity}`, { data, headers: h }); expect(x.status(), await x.text()).toBe(201); return (await x.json()).data.id as string; };
  19 |   return { ctx, api, slug, csrf, h, call, mk, name: `${opts.name ?? 'E2E'} ${product} ${slug}`, email: `o@${slug}.test` };
  20 | }
  21 | 
  22 | /** Collects script errors, failed requests and 5xx answers while a page is used. Browser-cancelled requests and unreachable font hosts are not problems. */
  23 | export function watch(page: Page) {
  24 |   const problems: string[] = [];
  25 |   page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
  26 |   page.on('requestfailed', (r) => { const err = r.failure()?.errorText ?? ''; if (err.includes('ERR_ABORTED') || /^https:\/\/fonts\.(googleapis|gstatic)\.com\//.test(r.url())) return; problems.push(`requestfailed: ${r.url()} ${err}`); });
  27 |   page.on('response', (r) => { if (r.status() >= 500) problems.push(`HTTP ${r.status()}: ${r.url()}`); });
  28 |   return problems;
  29 | }
  30 | 
  31 | export async function loginUi(page: Page, email: string, password = PW) {
  32 |   await page.goto('/login'); await page.getByLabel(/email|البريد/i).fill(email); await page.getByLabel(/password|كلمة/i).fill(password);
  33 |   await page.getByRole('button', { name: /log ?in|دخول/i }).click(); await page.waitForURL(/\/app/);
  34 | }
  35 | 
  36 | /** Every link of the side menu with its visible name (emoji and icons stripped), all groups opened. */
  37 | export async function menuLinks(page: Page) {
  38 |   await page.locator('aside a[href^="/app"]').first().waitFor({ state: 'attached' }); // the menu is drawn once the app has loaded the user (a cold server is slower)
  39 |   // the essential menu (P1-1) keeps the other pages under «كل الأقسام»: open it so every page is listed
  40 |   const all = page.locator('aside').getByRole('button', { name: /كل الأقسام|All sections/, includeHidden: true }); if (await all.count()) { await all.evaluate((b) => (b as HTMLElement).click()); await page.locator('aside').getByRole('button', { name: /القائمة الأساسية|Essential menu/, includeHidden: true }).waitFor({ state: 'attached' }); } // works with the phone drawer closed too
  41 |   await page.locator('aside details:not([open]) > summary').evaluateAll((els) => els.forEach((e) => (e as HTMLElement).click()));
  42 |   return page.locator('aside a[href^="/app"]').evaluateAll((as) => as.map((a) => ({ href: a.getAttribute('href') ?? '', name: (a.textContent ?? '').replace(/[^\p{L}\p{N} ]/gu, '').replace(/\s+/g, ' ').trim() })));
  43 | }
  44 | 
  45 | /** The app's own messages (role="alert"). Next.js keeps a hidden route announcer with role="alert" on every page, so a bare getByRole('alert') matches at once and a test would not wait for the real message (that was the flaky site-builder test, P0-6). */
  46 | export const notice = (page: Page) => page.locator('[role="alert"]:not(#__next-route-announcer__)');
  47 | 
  48 | /**
  49 |  * P1-3: platform staff must use two-step sign-in. The test admin is created with E2E_ADMIN_TOTP_SECRET (npm run verify does it),
  50 |  * and every admin sign-in sends the current code. A code is accepted once per account, so a second sign-in in the same
  51 |  * 30 seconds uses the next step (still within the server's allowed drift) or waits for it.
  52 |  */
  53 | const lastStep = new Map<string, number>(); // per secret: a code is accepted once per account
  54 | export async function adminOtp(secret = process.env.E2E_ADMIN_TOTP_SECRET ?? ''): Promise<string> {
  55 |   expect(secret, 'E2E_ADMIN_TOTP_SECRET (the admin is created with ADMIN_TOTP_SECRET)').toMatch(/^[A-Z2-7]{16,64}$/);
  56 |   const cur = Math.floor(Date.now() / 30_000); const step = Math.max(cur, (lastStep.get(secret) ?? 0) + 1);
  57 |   if (step > cur + 1) { await new Promise((r) => setTimeout(r, (step - 1) * 30_000 - Date.now() + 500)); }
  58 |   lastStep.set(secret, step);
  59 |   let bits = ''; for (const c of secret) bits += 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(c).toString(2).padStart(5, '0');
  60 |   const key = Buffer.from(bits.match(/.{8}/g)!.map((b) => parseInt(b, 2)));
  61 |   const msg = Buffer.alloc(8); msg.writeBigUInt64BE(BigInt(step)); const h = createHmac('sha1', key).update(msg).digest(); const o = h[h.length - 1] & 15;
  62 |   return String((((h[o] & 0x7f) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3]) % 1_000_000).padStart(6, '0');
  63 | }
  64 | /** Signs the platform admin in through the login page, including the code step. */
  65 | export async function adminLoginUi(page: Page) {
  66 |   await page.goto('/admin/login'); await page.getByLabel(/email|البريد/i).fill(process.env.E2E_ADMIN_EMAIL!); await page.getByLabel(/password|كلمة/i).fill(process.env.E2E_ADMIN_PASSWORD!);
  67 |   await page.getByRole('button', { name: /login|دخول/i }).click();
  68 |   const code = page.getByLabel(/verification code|رمز التحقق/i); await code.waitFor();
  69 |   await code.fill(await adminOtp()); await page.getByRole('button', { name: /login|دخول/i }).click();
  70 |   await page.waitForURL((u) => u.pathname.startsWith('/admin') && !u.pathname.startsWith('/admin/login'));
  71 | }
  72 | 
```