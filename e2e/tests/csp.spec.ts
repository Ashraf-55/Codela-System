import { expect, test, type Page } from '@playwright/test';
import { business } from './helpers';

/**
 * P1-2: the strict Content-Security-Policy is on by default (CSP_STRICT=0 switches it off): scripts run only with the
 * per-request nonce, and nothing the app does on its own pages is blocked. The screen sweep (sweep.spec) checks every
 * menu page in Chromium, Firefox and WebKit for blocked content; this spec checks the header and the pop-up receipt.
 */
const DEMO_PASSWORD = process.env.DEMO_PASSWORD ?? 'Demo-Pass-2026!';
const strict = (csp: string | undefined) => { expect(csp, 'a Content-Security-Policy header').toBeTruthy(); expect(csp).toMatch(/script-src 'self' 'nonce-[A-Za-z0-9+/=]+' 'strict-dynamic'/); expect(csp).toContain("object-src 'none'"); expect(csp).toContain("frame-ancestors 'self'");
  expect(csp, 'fonts are self-hosted: no outside font host is allowed').not.toMatch(/fonts\.(googleapis|gstatic)\.com/); };
const blocked = (page: Page, out: string[]) => page.on('console', (m) => { if (/Content.Security.Policy/i.test(m.text())) out.push(m.text().slice(0, 200)); });

test('strict CSP with a fresh nonce on the product, the dashboard and a business website', async ({ browser }) => {
  const b = await business(browser, 'booking', { publish: true }); const page = await b.ctx.newPage(); const errs: string[] = []; blocked(page, errs);
  const nonces = new Set<string>();
  for (const path of ['/login', '/app', `/sites/${b.slug}`, '/']) {
    const res = await page.goto(path); const csp = res?.headers()['content-security-policy']; strict(csp); nonces.add(/nonce-([^']+)/.exec(csp!)![1]);
    await page.waitForLoadState('networkidle').catch(() => {});
    if (path === '/app') await page.locator('aside a[href="/app"]').first().waitFor(); // the app's scripts ran: the menu is drawn on the client
  }
  expect(nonces.size, 'a new nonce per request').toBe(4);
  expect(errs, 'blocked by the CSP').toEqual([]);
  await b.ctx.close();
});

test('the POS receipt prints in its own window without being blocked', async ({ browser }) => {
  const ctx = await browser.newContext(); const page = await ctx.newPage(); const errs: string[] = []; blocked(page, errs);
  await page.goto('/login'); await page.getByLabel(/email|البريد/i).fill('demo-restaurant@demo.local'); await page.getByLabel(/password|كلمة/i).fill(DEMO_PASSWORD);
  await page.getByRole('button', { name: /login|دخول/i }).click(); await page.waitForURL(/\/app/);
  await page.goto('/app/pos'); const print = page.getByRole('button', { name: /^(طباعة|Print)$/ }).first(); await print.waitFor();
  // the slip window prints and then closes itself; a blocked script would leave it open
  ctx.on('console', (m) => { if (m.page() !== page && /Content.Security.Policy/i.test(m.text())) errs.push(`slip: ${m.text().slice(0, 200)}`); });
  const [slip] = await Promise.all([page.waitForEvent('popup'), print.click()]);
  const text = await slip.locator('h1').textContent({ timeout: 2_000 }).catch(() => null); if (text !== null) expect(text).toMatch(/إيصال|Receipt/); // it may already have printed and closed
  if (!slip.isClosed()) await slip.waitForEvent('close', { timeout: 10_000 });
  expect(errs, 'blocked by the CSP').toEqual([]);
  await ctx.close();
});
