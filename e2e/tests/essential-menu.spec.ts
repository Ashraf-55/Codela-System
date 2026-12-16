import { expect, test, type Page } from '@playwright/test';
import { PRODUCTS, business, menuLinks } from './helpers';

/**
 * P1-1: the side menu opens in an essential mode of at most 12 links for each role, and every page of the full menu
 * stays one click away under «كل الأقسام». The choice is remembered, so a user can go back to the full menu for good.
 * BEFORE is the owner's full menu (unique pages) measured on the build before this change: the full menu must not lose any.
 */
const BEFORE: Record<string, number> = { medical: 55, realestate: 43, ecommerce: 29, restaurant: 52, automotive: 57, learning: 58, construction: 44, booking: 47, fleet: 40, business: 67 };
const MAX = 12;
const EMP_PW = 'Emp-Pass-1234!';

const visibleLinks = (page: Page) => page.locator('aside a[href^="/app"]').evaluateAll((as) => as.filter((a) => (a as HTMLElement).offsetParent !== null).map((a) => a.getAttribute('href') ?? ''));
const allButton = (page: Page) => page.getByRole('button', { name: /كل الأقسام|All sections/ });
const essentialButton = (page: Page) => page.getByRole('button', { name: /القائمة الأساسية|Essential menu/ });

for (const product of PRODUCTS) {
  test(`${product}: essential menu of at most ${MAX} links per role, full menu one click away`, async ({ browser }) => {
    test.setTimeout(240_000);
    const b = await business(browser, product);
    const roles = ((await (await b.api.get('/api/v1/tenant/roles')).json()).data as { name: string; custom: boolean }[]).filter((r) => !r.custom).map((r) => r.name);
    const users: { role: string; email: string; pw?: string }[] = [{ role: 'owner', email: b.email }, ...roles.map((role) => ({ role, email: `${role.replace(/_/g, '')}@${b.slug}.test`, pw: EMP_PW }))];
    for (const u of users) {
      const ctx = u.role === 'owner' ? b.ctx : await browser.newContext();
      // the plan allows 3 staff at once, so each role's account is made just before its check and suspended after it
      let empId = '';
      if (u.role !== 'owner') { const r = await b.call('post', '/tenant/employees', { name: `E ${u.role}`, email: u.email, password: EMP_PW, role: u.role }); expect(r.status(), await r.text()).toBe(201); empId = (await r.json()).data.id; }
      if (u.role !== 'owner') { const l = await ctx.request.post('/api/v1/auth/login', { data: { email: u.email, password: u.pw } }); expect(l.status(), await l.text()).toBe(200); }
      const page = await ctx.newPage(); await page.goto('/app');
      await page.waitForURL(/\/(app|driver)/); if (page.url().includes('/driver')) { await page.close(); await ctx.close(); expect((await b.call('patch', `/tenant/employees/${empId}`, { status: 'suspended' })).status()).toBe(200); continue; } // drivers only get the driver portal
      await page.locator('aside a[href="/app"]').first().waitFor();
      const essential = await visibleLinks(page);
      expect(essential.length, `${u.role}: essential menu ${essential.join(' ')}`).toBeLessThanOrEqual(MAX);
      const hasMore = await allButton(page).count();
      if (hasMore) await allButton(page).click();
      const full = [...new Set((await menuLinks(page)).map((l) => l.href))];
      for (const h of essential) expect(full, `${u.role}: ${h} is in the full menu`).toContain(h);
      if (!hasMore) expect(full.length, `${u.role}: no «all sections» button, so the essential menu is the whole menu`).toBe(essential.length);
      if (u.role === 'owner') expect(full.length, 'the full menu keeps every page').toBeGreaterThanOrEqual(BEFORE[product]);
      if (hasMore) {
        // the choice is remembered: after a reload the full menu is still there, and the essential menu comes back on request
        await page.reload(); await page.locator('aside a[href="/app"]').first().waitFor();
        await expect(essentialButton(page)).toBeVisible();
        await essentialButton(page).click(); await expect(allButton(page)).toBeVisible();
        expect((await visibleLinks(page)).length).toBeLessThanOrEqual(MAX);
      }
      await page.close(); if (u.role !== 'owner') { await ctx.close(); expect((await b.call('patch', `/tenant/employees/${empId}`, { status: 'suspended' })).status()).toBe(200); }
    }
    await b.ctx.close();
  });
}
