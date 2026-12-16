import { expect, test, type Page } from '@playwright/test';
import { PW, adminOtp, business, uid } from './helpers';

/**
 * P1-3 in the browser: a business owner requires two-step sign-in from the team, and a team member without it is taken to
 * the setup first; new platform staff likewise. P1-4: a session that ended after inactivity lands on the sign-in page with a note.
 * The idle timeout itself is tested on the server (apps/api/test/session-security.test.ts), where time can be moved.
 */
const EMP_PW = 'Emp-Pass-1234!';

/** Turns on two-step sign-in from the setup card on the page and returns the secret it showed. */
async function enrollOnPage(page: Page) {
  await page.getByRole('button', { name: /^(تفعيل|Enable)$/ }).click();
  const secret = (await page.locator('code.mono').first().textContent())!.trim();
  await page.getByLabel(/الرمز \(6 أرقام\)|Code \(6 digits\)/).fill(await adminOtp(secret));
  await page.getByRole('button', { name: /تأكيد وتفعيل|Confirm & enable/ }).click();
  return secret;
}

test('owner requires two-step sign-in; a team member without it sets it up before anything else', async ({ browser }) => {
  const b = await business(browser, 'business'); const page = await b.ctx.newPage();
  await page.goto('/app/settings'); await page.getByRole('heading', { name: /أمان الفريق|Team security/ }).waitFor();
  // the rule needs the owner's own two-step sign-in first
  const team = page.locator('form', { has: page.getByRole('heading', { name: /أمان الفريق|Team security/ }) });
  await team.getByLabel(/إلزام كل الفريق|Require two-step/).check(); await team.getByRole('button', { name: /حفظ|Save/ }).click();
  await expect(team.getByRole('alert')).toContainText(/لحسابك أولًا|your own two-step/i);
  await enrollOnPage(page); await expect(page.getByText(/تم تفعيل التحقق بخطوتين|Two-factor authentication is on/).first()).toBeVisible();
  await team.getByRole('button', { name: /حفظ|Save/ }).click(); await expect(team.getByRole('status')).toContainText(/تم الحفظ|Saved/);

  const email = `emp-${uid()}@${b.slug}.test`;
  expect((await b.call('post', '/tenant/employees', { name: 'Emp', email, password: EMP_PW, role: 'employee' })).status()).toBe(201);
  const ectx = await browser.newContext(); const ep = await ectx.newPage();
  await ep.goto('/login'); await ep.getByLabel(/email|البريد/i).fill(email); await ep.getByLabel(/password|كلمة/i).fill(EMP_PW); await ep.getByRole('button', { name: /login|دخول/i }).click();
  await ep.waitForURL(/\/app/);
  await expect(ep.getByText(/تشترط شركتك التحقق بخطوتين|requires two-step sign-in/)).toBeVisible();
  await expect(ep.locator('aside')).toHaveCount(0); // nothing else until it is on
  await enrollOnPage(ep);
  await ep.locator('aside a[href="/app"]').first().waitFor(); // the page reloads into the dashboard
  await ectx.close(); await b.ctx.close();
});

test('new platform staff turn on two-step sign-in before they see the admin', async ({ browser }) => {
  test.skip(!process.env.E2E_ADMIN_EMAIL || !process.env.E2E_ADMIN_PASSWORD || !process.env.E2E_ADMIN_TOTP_SECRET, 'needs the platform admin (E2E_ADMIN_EMAIL / _PASSWORD / _TOTP_SECRET)');
  const actx = await browser.newContext();
  const login = await actx.request.post('/api/v1/platform/auth/login', { data: { email: process.env.E2E_ADMIN_EMAIL, password: process.env.E2E_ADMIN_PASSWORD, otp: await adminOtp() } });
  expect(login.status(), await login.text()).toBe(200); const csrf = (await login.json()).data.csrfToken as string;
  const email = `support-${uid()}@codela.test`;
  const made = await actx.request.post('/api/v1/platform/staff', { headers: { 'x-csrf-token': csrf }, data: { email, password: PW, name: 'Support Person', role: 'support', department: 'management' } });
  expect(made.status(), await made.text()).toBe(201); await actx.close();

  const ctx = await browser.newContext(); const page = await ctx.newPage();
  await page.goto('/admin/login'); await page.getByLabel(/email|البريد/i).fill(email); await page.getByLabel(/password|كلمة/i).fill(PW); await page.getByRole('button', { name: /login|دخول/i }).click();
  await expect(page.getByText(/يجب على فريق المنصة تفعيل|Platform staff must turn on/)).toBeVisible();
  expect((await page.request.get('/api/v1/platform/tenants')).status()).toBe(403);
  await enrollOnPage(page);
  await page.locator('aside .brand').waitFor(); // the admin opens after the reload
  expect((await page.request.get('/api/v1/platform/tenants')).status()).toBe(200);
  await ctx.close();
});

test('a session that ended after inactivity lands on the sign-in page with a note', async ({ page }) => {
  await page.goto('/login?idle=1');
  await expect(page.getByRole('status')).toContainText(/انتهت جلستك بعد فترة من عدم النشاط|ended after a period of inactivity/);
  await page.goto('/admin/login?idle=1');
  await expect(page.getByRole('status')).toContainText(/انتهت جلستك|inactivity/);
});
