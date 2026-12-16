import { expect, test, type Page } from '@playwright/test';
import { PRODUCTS, business } from './helpers';

/** For every one of the ten products: the published site and the owner dashboard at desktop / tablet / mobile widths — no horizontal overflow, every menu link of the site really leads somewhere (anchor target exists / page answers 200), clicking works, and the main controls stay reachable. */
const VIEWPORTS = [{ n: 'desktop', width: 1280, height: 800 }, { n: 'tablet', width: 820, height: 1180 }, { n: 'mobile', width: 390, height: 844 }];
const overflow = (page: Page) => page.evaluate(() => ({ sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth }));
/** What the visitor can actually do: try to scroll sideways. (scrollWidth alone is inflated by the closed off-canvas menu on the non-scrollable side.) */
const sidewaysScroll = (page: Page) => page.evaluate(() => { window.scrollTo(5000, 0); const x = Math.abs(window.scrollX); window.scrollTo(0, 0); return x; });

for (const product of PRODUCTS) {
  test(`${product}: site + dashboard at desktop / tablet / mobile, working menu links`, async ({ browser }) => {
    test.setTimeout(180_000); // 3 viewports x site + dashboard + every menu link; the default 60 s is too tight when workers run in parallel
    const { ctx, slug } = await business(browser, product, { name: 'Resp', publish: true });
    const page = await ctx.newPage(); const problems: string[] = []; page.on('pageerror', (e) => problems.push(e.message));
    for (const vp of VIEWPORTS) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await page.goto(`/sites/${slug}`); await page.waitForLoadState('networkidle').catch(() => {});
      const o = await overflow(page); expect(o.sw, `${product} site overflows at ${vp.n}`).toBeLessThanOrEqual(o.cw + 1);
      const nav = page.getByRole('navigation', { name: 'Site' }); await expect(nav).toBeVisible();
      const links = await nav.getByRole('link').evaluateAll((as) => as.map((a) => (a as HTMLAnchorElement).getAttribute('href') ?? ''));
      expect(links.length, `${product} has no menu links at ${vp.n}`).toBeGreaterThan(0);
      for (const href of links) {
        if (href.startsWith('#')) expect(await page.locator(href).count(), `${product}: menu link ${href} has no target`).toBeGreaterThan(0);
        else if (href.startsWith('/')) { const res = await page.request.get(href); expect(res.status(), `${product}: ${href}`).toBeLessThan(400); }
      }
      // clicking the first anchor link moves the page to its section (when the site uses in-page anchors)
      const anchor = links.find((l) => l.startsWith('#') && l.length > 1);
      if (anchor) { await nav.locator(`a[href="${anchor}"]`).click(); await expect(page).toHaveURL(new RegExp(`${anchor}$`)); await expect(page.locator(anchor)).toBeInViewport({ ratio: 0.01 }); }
      // dashboard
      await page.goto('/app'); await page.waitForLoadState('networkidle').catch(() => {});
      await expect(page.getByRole('main').or(page.locator('main')).first()).toBeVisible();
      expect(await sidewaysScroll(page), `${product} dashboard scrolls sideways at ${vp.n}`).toBeLessThanOrEqual(1);
      // on a phone the menu opens from the top bar; settings sit under «كل الأقسام» in the essential menu (P1-1) and must still be reachable (the click waits for the drawer to finish opening)
      if (vp.n === 'mobile') { const menu = page.getByRole('button', { name: 'Menu', exact: true }); if (await menu.count()) { await menu.click(); const all = page.getByRole('button', { name: /كل الأقسام|All sections/ }); if (await page.getByRole('button', { name: /كل الأقسام|All sections/, includeHidden: true }).count()) await all.click(); await expect(page.getByRole('link', { name: /settings|الإعدادات/i }).first()).toBeVisible(); } }
    }
    expect(problems, 'script errors').toEqual([]);
  });
}
