import { expect, test } from '@playwright/test';
import { business, loginUi, menuLinks, watch } from './helpers';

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

/* Someone given only the «المطورين» permission cannot open Settings itself, so the menu's Settings section takes them straight to
 * Developers (the one entry, no second link); the owner keeps a single Settings entry and reaches Developers from inside it. */
test('Developers: a staff member with only the Developers permission reaches it from the menu', async ({ browser }) => {
  const b = await business(browser, 'business', { name: 'DevNav' });
  const role = await b.call('post', '/tenant/roles', { name: 'integrator', permissions: ['developers.manage'] }); expect(role.status(), await role.text()).toBe(201);
  const email = `dev@${b.slug}.test`; const emp = await b.call('post', '/tenant/employees', { name: 'Dev', email, password: 'Emp-Pass-1234!', role: 'integrator' }); expect(emp.status(), await emp.text()).toBe(201);
  const owner = await b.ctx.newPage(); await owner.goto('/app');
  expect((await menuLinks(owner)).map((l) => l.href).filter((h) => h.startsWith('/app/settings'))).toEqual(['/app/settings']); await owner.close();

  const ctx = await browser.newContext(); const page = await ctx.newPage(); const problems = watch(page);
  await loginUi(page, email, 'Emp-Pass-1234!');
  for (const [locale, name, dir] of [['ar', 'المطورين', 'rtl'], ['en', 'Developers', 'ltr']] as const) {
    await ctx.addCookies([{ name: 'locale', value: locale, url: new URL(page.url()).origin }]);
    for (const [w, h] of [[390, 844], [1440, 900]] as const) {
      await page.setViewportSize({ width: w, height: h }); await page.goto('/app');
      if (w === 390) await page.getByRole('button', { name: 'Menu', exact: true }).click();
      const all = page.locator('aside').getByRole('button', { name: /كل الأقسام|All sections/ }); if (await all.count()) await all.click();
      const links = page.locator('aside a[href^="/app/settings"]'); await expect(links).toHaveCount(1);
      await expect(links).toHaveText(name); await links.click(); await page.waitForURL(/\/app\/settings\/developers$/);
      await expect(page.getByRole('heading', { name, exact: true })).toBeVisible(); await expect(page.locator('#keys-h')).toBeVisible();
      expect(await page.getAttribute('html', 'dir')).toBe(dir);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), `${locale} ${w}px`).toBeLessThanOrEqual(0);
    }
  }
  expect(problems).toEqual([]);
  await ctx.close(); await b.ctx.close();
});
