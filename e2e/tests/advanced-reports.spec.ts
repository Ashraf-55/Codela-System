import { expect, test } from '@playwright/test';
import { business, watch } from './helpers';

// CODELA 2.0 phase 4, Advanced reports: a built report exported on a schedule, from the same "My reports" list (no new page or menu).
// Off on the starter plan with a clear note; on the Professional plan the server's own worker makes the first export and it downloads as Excel.
for (const [locale, w] of [['ar', 390], ['en', 1440]] as const) {
  test(`advanced reports: scheduled export from My reports [${locale} ${w}px]`, async ({ browser, baseURL }) => {
    test.setTimeout(180_000);
    const b = await business(browser, 'business');
    await b.ctx.addCookies([{ name: 'locale', value: locale, url: baseURL ?? 'http://localhost:3000' }]);
    for (const [title, status] of [['A', 'todo'], ['B', 'done']]) await b.mk('task', { title, status });
    expect((await b.call('post', '/tenant/custom-reports', { name: 'Tasks by status', pinned: false, def: { entity: 'task', groupBy: 'status', agg: 'count' } })).status()).toBe(201);
    const page = await b.ctx.newPage(); await page.setViewportSize({ width: w, height: 900 }); const problems = watch(page);
    const t = (ar: string, en: string) => (locale === 'ar' ? ar : en);
    await page.goto('/app/reports');
    const sec = page.locator('#report-builder'); const every = sec.getByLabel(t('تصدير مجدول', 'Scheduled export'));
    await expect(every).toBeDisabled(); await expect(sec.getByTestId('advanced-reports-off')).toBeVisible(); // starter plan: not included, and it says so
    expect((await b.call('post', '/tenant/subscription/change-plan', { tier: 'professional' })).status()).toBe(200);
    await page.reload(); await expect(every).toBeEnabled(); await expect(sec.getByTestId('advanced-reports-off')).toHaveCount(0);
    await every.selectOption('weekly'); await expect(sec.getByRole('status')).toBeVisible();
    await expect(async () => { await page.reload(); await expect(sec.getByTestId('report-export')).toHaveCount(1, { timeout: 10_000 }); }).toPass({ timeout: 120_000, intervals: [5_000] }); // the worker runs every minute
    const dl = await b.api.get(String(await sec.getByTestId('report-export').getAttribute('href')));
    expect(dl.status()).toBe(200); expect(dl.headers()['content-type']).toContain('spreadsheetml');
    const fits = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1); expect(fits).toBe(true);
    expect(problems).toEqual([]);
    await b.ctx.close();
  });
}
