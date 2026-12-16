import { expect, test } from '@playwright/test';
import { PRODUCTS, business, menuLinks } from './helpers';

/** The side menu never lists the same page twice, nor two different pages under the same name (plan TD-6, P0-2 / P0-9). */
for (const product of PRODUCTS) {
  test(`${product}: menu has no duplicate names or destinations`, async ({ browser }) => {
    const b = await business(browser, product); const page = await b.ctx.newPage(); await page.goto('/app'); await page.locator('aside a[href="/app"]').first().waitFor();
    const links = await menuLinks(page); expect(links.length).toBeGreaterThan(0);
    const dup = (k: 'href' | 'name') => links.filter((l, i) => links.findIndex((m) => m[k] === l[k]) !== i).map((l) => `${l.name} → ${l.href}`);
    expect(dup('href'), 'the same page twice').toEqual([]); expect(dup('name'), 'two pages, one name').toEqual([]);
    await b.ctx.close();
  });
}
