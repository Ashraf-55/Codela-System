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

/** De-duplication is by destination, not by name: in English the «Attendance» day sheet and the attendance records share a name,
 * and the quotations page and the quotations board share one in both languages. Every destination stays in the menu, each under its own name. */
for (const [locale, w] of [['ar', 390], ['en', 1440]] as const) {
  test(`business: two destinations with one name both stay in the menu [${locale} ${w}px]`, async ({ browser, baseURL }) => {
    const b = await business(browser, 'business'); await b.ctx.addCookies([{ name: 'locale', value: locale, url: baseURL ?? 'http://localhost:3000' }]);
    const page = await b.ctx.newPage(); await page.setViewportSize({ width: w, height: 900 }); await page.goto('/app');
    const links = await menuLinks(page); const hrefs = links.map((l) => l.href);
    for (const h of ['/app/attendance', '/app/e/attendance', '/app/quotations', '/app/board?b=quotations']) expect(hrefs, h).toContain(h);
    // the day sheet and the records list are told apart by their names, not by one letter
    expect(links.find((l) => l.href === '/app/e/attendance')?.name).toBe(locale === 'ar' ? 'سجل الحضور' : 'Attendance records');
    const dup = (k: 'href' | 'name') => links.filter((l, i) => links.findIndex((m) => m[k] === l[k]) !== i).map((l) => `${l.name} → ${l.href}`);
    expect(dup('href')).toEqual([]); expect(dup('name')).toEqual([]);
    await b.ctx.close();
  });
}
