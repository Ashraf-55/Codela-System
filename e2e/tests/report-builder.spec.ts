import { expect, test } from '@playwright/test';
import { business, watch } from './helpers';

// CODELA 2.0 phase 4: a report is built on the existing reports page (no new menu link), shows next to the built-in ones, and can be pinned to the dashboard.
for (const [locale, w] of [['ar', 390], ['en', 1440]] as const) {
  test(`report builder: build, see figures, pin to the dashboard [${locale} ${w}px]`, async ({ browser, baseURL }) => {
    const b = await business(browser, 'business');
    await b.ctx.addCookies([{ name: 'locale', value: locale, url: baseURL ?? 'http://localhost:3000' }]);
    for (const [title, status] of [['A', 'todo'], ['B', 'done'], ['C', 'done']]) await b.mk('task', { title, status });
    const page = await b.ctx.newPage(); await page.setViewportSize({ width: w, height: 900 }); const problems = watch(page);
    const t = (ar: string, en: string) => (locale === 'ar' ? ar : en);
    await page.goto('/app');
    await page.getByRole('link', { name: t('كل التقارير وبناء تقرير', 'All reports & build one') }).click(); await page.waitForURL(/\/app\/reports/);
    const sec = page.locator('#report-builder');
    await sec.getByRole('button', { name: t('+ بناء تقرير', '+ Build a report') }).click();
    const form = sec.getByRole('form', { name: t('منشئ التقرير', 'Report builder') });
    await form.getByLabel(t('نوع السجل', 'Record type')).selectOption('task');
    await form.getByLabel(t('التجميع حسب', 'Group by')).selectOption('status');
    await form.getByLabel(t('اسم التقرير (اختياري)', 'Report name (optional)')).fill('Tasks by status');
    await form.getByRole('button', { name: t('حفظ التقرير', 'Save report') }).click();
    await expect(sec.getByTestId('custom-report')).toHaveCount(1);
    const card = page.getByRole('region', { name: 'Tasks by status' }); await expect(card).toBeVisible();
    await expect(card).toContainText(t('٢', '2')); // two tasks done
    await page.goto('/app'); await expect(page.getByRole('region', { name: 'Tasks by status' })).toBeVisible(); // pinned by default
    const fits = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1); expect(fits).toBe(true);
    expect(problems).toEqual([]);
    await b.ctx.close();
  });
}
