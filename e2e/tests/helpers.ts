import { createHmac } from 'node:crypto';
import { expect, type Browser, type Page } from '@playwright/test';

/** Shared by the specs (one copy only): a throw-away business per journey, the owner's password, the problem watcher and the UI login. */
export const PW = 'Str0ng-Pass!1';
export const PRODUCTS = ['medical', 'realestate', 'ecommerce', 'restaurant', 'automotive', 'learning', 'construction', 'booking', 'fleet', 'business'] as const;
export const uid = () => `e2e${Math.random().toString(36).slice(2, 9)}`;

/** Registers a new business through the API; its browser context is already signed in as the owner. */
export async function business(browser: Browser, product: string, opts: { name?: string; publish?: boolean } = {}) {
  const slug = uid(); const ctx = await browser.newContext(); const api = ctx.request;
  const r = await api.post('/api/v1/auth/register-business', { data: { businessName: `${opts.name ?? 'E2E'} ${product} ${slug}`, slug, productSlug: product, name: 'Owner', email: `o@${slug}.test`, password: PW } });
  expect(r.status(), await r.text()).toBe(201); const csrf = (await r.json()).data.csrfToken as string;
  const call = (m: 'post' | 'put' | 'patch', u: string, data: object = {}) => api[m](`/api/v1${u}`, { data, headers: { 'x-csrf-token': csrf } });
  if (opts.publish) { const pub = await call('post', '/tenant/site/publish'); expect(pub.status(), await pub.text()).toBe(200); }
  const h = { 'x-csrf-token': csrf };
  /** Creates a record through the API (must succeed) and returns its id. */
  const mk = async (entity: string, data: object) => { const x = await api.post(`/api/v1/tenant/p/${entity}`, { data, headers: h }); expect(x.status(), await x.text()).toBe(201); return (await x.json()).data.id as string; };
  return { ctx, api, slug, csrf, h, call, mk, name: `${opts.name ?? 'E2E'} ${product} ${slug}`, email: `o@${slug}.test` };
}

/** Collects script errors, failed requests and 5xx answers while a page is used. Browser-cancelled requests and unreachable font hosts are not problems. */
export function watch(page: Page) {
  const problems: string[] = [];
  page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
  page.on('requestfailed', (r) => { const err = r.failure()?.errorText ?? ''; if (err.includes('ERR_ABORTED') || /^https:\/\/fonts\.(googleapis|gstatic)\.com\//.test(r.url())) return; problems.push(`requestfailed: ${r.url()} ${err}`); });
  page.on('response', (r) => { if (r.status() >= 500) problems.push(`HTTP ${r.status()}: ${r.url()}`); });
  return problems;
}

export async function loginUi(page: Page, email: string, password = PW) {
  await page.goto('/login'); await page.getByLabel(/email|البريد/i).fill(email); await page.getByLabel(/password|كلمة/i).fill(password);
  await page.getByRole('button', { name: /log ?in|دخول/i }).click(); await page.waitForURL(/\/app/);
}

/** Every link of the side menu with its visible name (emoji and icons stripped), all groups opened. */
export async function menuLinks(page: Page) {
  await page.locator('aside a[href^="/app"]').first().waitFor({ state: 'attached' }); // the menu is drawn once the app has loaded the user (a cold server is slower)
  // the essential menu (P1-1) keeps the other pages under «كل الأقسام»: open it so every page is listed
  const all = page.locator('aside').getByRole('button', { name: /كل الأقسام|All sections/, includeHidden: true }); if (await all.count()) { await all.evaluate((b) => (b as HTMLElement).click()); await page.locator('aside').getByRole('button', { name: /القائمة الأساسية|Essential menu/, includeHidden: true }).waitFor({ state: 'attached' }); } // works with the phone drawer closed too
  await page.locator('aside details:not([open]) > summary').evaluateAll((els) => els.forEach((e) => (e as HTMLElement).click()));
  return page.locator('aside a[href^="/app"]').evaluateAll((as) => as.map((a) => ({ href: a.getAttribute('href') ?? '', name: (a.textContent ?? '').replace(/[^\p{L}\p{N} ]/gu, '').replace(/\s+/g, ' ').trim() })));
}

/** The app's own messages (role="alert"). Next.js keeps a hidden route announcer with role="alert" on every page, so a bare getByRole('alert') matches at once and a test would not wait for the real message (that was the flaky site-builder test, P0-6). */
export const notice = (page: Page) => page.locator('[role="alert"]:not(#__next-route-announcer__)');

/**
 * P1-3: platform staff must use two-step sign-in. The test admin is created with E2E_ADMIN_TOTP_SECRET (npm run verify does it),
 * and every admin sign-in sends the current code. A code is accepted once per account, so a second sign-in in the same
 * 30 seconds uses the next step (still within the server's allowed drift) or waits for it.
 */
const lastStep = new Map<string, number>(); // per secret: a code is accepted once per account
export async function adminOtp(secret = process.env.E2E_ADMIN_TOTP_SECRET ?? ''): Promise<string> {
  expect(secret, 'E2E_ADMIN_TOTP_SECRET (the admin is created with ADMIN_TOTP_SECRET)').toMatch(/^[A-Z2-7]{16,64}$/);
  const cur = Math.floor(Date.now() / 30_000); const step = Math.max(cur, (lastStep.get(secret) ?? 0) + 1);
  if (step > cur + 1) { await new Promise((r) => setTimeout(r, (step - 1) * 30_000 - Date.now() + 500)); }
  lastStep.set(secret, step);
  let bits = ''; for (const c of secret) bits += 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(c).toString(2).padStart(5, '0');
  const key = Buffer.from(bits.match(/.{8}/g)!.map((b) => parseInt(b, 2)));
  const msg = Buffer.alloc(8); msg.writeBigUInt64BE(BigInt(step)); const h = createHmac('sha1', key).update(msg).digest(); const o = h[h.length - 1] & 15;
  return String((((h[o] & 0x7f) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3]) % 1_000_000).padStart(6, '0');
}
/** Signs the platform admin in through the login page, including the code step. */
export async function adminLoginUi(page: Page) {
  await page.goto('/admin/login'); await page.getByLabel(/email|البريد/i).fill(process.env.E2E_ADMIN_EMAIL!); await page.getByLabel(/password|كلمة/i).fill(process.env.E2E_ADMIN_PASSWORD!);
  await page.getByRole('button', { name: /login|دخول/i }).click();
  const code = page.getByLabel(/verification code|رمز التحقق/i); await code.waitFor();
  await code.fill(await adminOtp()); await page.getByRole('button', { name: /login|دخول/i }).click();
  await page.waitForURL((u) => u.pathname.startsWith('/admin') && !u.pathname.startsWith('/admin/login'));
}
