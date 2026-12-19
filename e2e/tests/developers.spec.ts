import { expect, test } from '@playwright/test';
import { business, watch } from './helpers';

/* Codela Connect: Settings → Developers. A key and a signing secret are shown once; the key works against the API with only its
 * permissions; a revoked key stops at once. Arabic (RTL) and English (LTR), phone (390) and desktop (1440) without sideways scrolling. */
test('Developers: API key shown once, scoped and revocable; webhook with a one-time secret', async ({ browser }) => {
  const { ctx, api } = await business(browser, 'business', { name: 'Dev' });
  const page = await ctx.newPage(); const problems = watch(page);
  await page.goto('/app/settings'); await page.getByTestId('developers-link').click(); await page.waitForURL(/\/app\/settings\/developers/);
  await expect(page.getByRole('heading', { name: /^(المطورين|Developers)$/ })).toBeVisible();
  await page.getByRole('button', { name: /مفتاح جديد|New key/ }).click();
  await page.getByLabel(/اسم يدلّك|A name that tells/).fill('Accounting sync');
  await page.getByLabel('businessCustomers read').check();
  await page.getByRole('button', { name: /إنشاء المفتاح|Create key/ }).click();
  const key = (await page.getByTestId('shown-once').innerText()).trim(); expect(key).toMatch(/^cdl_/);
  await page.getByRole('button', { name: /تم، أخفِه|Done, hide it/ }).click(); await expect(page.getByTestId('shown-once')).toHaveCount(0);
  await expect(page.getByTestId('api-key').filter({ hasText: 'Accounting sync' })).toContainText(key.slice(0, 12));
  await expect(page.locator('body')).not.toContainText(key.slice(12)); // never shown again

  const bare = await browser.newContext(); // no cookies: the key alone
  expect((await bare.request.get('/api/v1/tenant/p/customer', { headers: { authorization: `Bearer ${key}` } })).status()).toBe(200);
  expect((await bare.request.get('/api/v1/tenant/p/task', { headers: { authorization: `Bearer ${key}` } })).status()).toBe(403);

  // webhook (needs SECRETS_KEY on the server; without it the page says so instead)
  const ready = (await (await api.get('/api/v1/tenant/developers/catalog')).json()).data.webhooksReady as boolean;
  if (ready) {
    await page.getByRole('button', { name: /رابط Webhook جديد|New webhook/ }).click();
    await page.getByLabel(/رابط برنامجك|Your program's URL/).fill('https://hooks.example.com/codela');
    await page.getByLabel('customer.created').check(); await page.getByRole('button', { name: /حفظ الرابط|Save webhook/ }).click();
    await expect(page.getByTestId('shown-once')).toContainText(/^whsec_/); await page.getByRole('button', { name: /تم، أخفِه|Done, hide it/ }).click();
    await expect(page.getByTestId('endpoint')).toContainText('hooks.example.com');
  } else await expect(page.getByText(/SECRETS_KEY/)).toBeVisible();

  for (const [w, h] of [[390, 844], [1440, 900]] as const) {
    await page.setViewportSize({ width: w, height: h }); await page.reload(); await expect(page.locator('#keys-h')).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), `${w}px`).toBeLessThanOrEqual(0);
  }
  await ctx.addCookies([{ name: 'locale', value: 'en', url: page.url() }]); await page.reload();
  await expect(page.getByRole('heading', { name: 'Developers' })).toBeVisible(); expect(await page.getAttribute('html', 'dir')).toBe('ltr');

  page.on('dialog', (d) => void d.accept());
  await page.getByTestId('api-key').filter({ hasText: 'Accounting sync' }).getByRole('button', { name: 'Revoke' }).click();
  await expect(page.getByTestId('api-key').filter({ hasText: 'Accounting sync' })).toContainText('Revoked');
  expect((await bare.request.get('/api/v1/tenant/p/customer', { headers: { authorization: `Bearer ${key}` } })).status()).toBe(401);
  expect(problems).toEqual([]);
  await bare.close(); await ctx.close();
});
