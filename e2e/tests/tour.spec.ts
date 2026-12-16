import { expect, test } from '@playwright/test';
import { business } from './helpers';

/** The first-visit tour explains the screen without hiding any of it: while it is open, every button and link of the page can still be clicked (P0-3). */
for (const vp of [{ n: 'desktop', width: 1280, height: 800 }, { n: 'mobile', width: 390, height: 844 }]) {
  test(`tour covers nothing at ${vp.n}`, async ({ browser }) => {
    const b = await business(browser, 'business'); const page = await b.ctx.newPage(); await page.setViewportSize({ width: vp.width, height: vp.height });
    await page.goto('/app'); const tour = page.locator('.tour'); await expect(tour).toBeVisible();
    await expect(tour, 'a new user sees the tour on the first screen').toBeInViewport(); await expect(page.locator('main h1').first(), 'and the page itself').toBeInViewport();
    expect(await page.locator('.tour-target').evaluateAll((els) => els.filter((e) => e.checkVisibility()).length), 'the highlighted part of the screen is visible').toBe(1);
    for (const path of ['/app', '/app/settings', '/app/e/quotation/new']) { // long pages: a control can end up anywhere on screen, the bottom corner included
      await page.goto(path); await expect(tour).toBeVisible(); await page.waitForTimeout(800);
      const covered = await page.locator('main a, main button, main input, main select').evaluateAll((els) => els.filter((el) => {
        if (el.closest('.tour') || !(el as HTMLElement).offsetParent) return false;
        el.scrollIntoView({ block: 'end' }); // the control at the bottom of the screen, where a user scrolling down meets it
        const r = el.getBoundingClientRect(); if (!r.width || !r.height) return false;
        const top = document.elementFromPoint(r.left + r.width / 2, Math.min(r.top + r.height / 2, innerHeight - 1)); return !!top?.closest('.tour');
      }).map((el) => (el.textContent || (el as HTMLInputElement).name || el.tagName).trim().slice(0, 30)));
      expect(covered, `covered by the tour on ${path}`).toEqual([]);
    }
    await page.getByRole('button', { name: /^(تخطّي|Skip)$/ }).click(); await expect(tour).toBeHidden();
    await page.reload(); await expect(page.locator('main')).toBeVisible(); await expect(tour).toBeHidden(); // skipping is remembered
    await b.ctx.close();
  });
}
