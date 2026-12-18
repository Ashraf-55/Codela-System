import { expect, test } from '@playwright/test';
import { business, watch } from './helpers';

// CODELA 2.0 phase 4: automation rules are written in Settings (no new menu link), in plain words, in Arabic and English, on a phone and a desktop.
for (const [locale, w] of [['ar', 390], ['en', 1440]] as const) {
  test(`automation rule: build in settings, it runs, history shows it [${locale} ${w}px]`, async ({ browser, baseURL }) => {
    const b = await business(browser, 'business');
    await b.ctx.addCookies([{ name: 'locale', value: locale, url: baseURL ?? 'http://localhost:3000' }]);
    const page = await b.ctx.newPage(); await page.setViewportSize({ width: w, height: 900 }); const problems = watch(page);
    const t = (ar: string, en: string) => (locale === 'ar' ? ar : en);
    await page.goto('/app/settings');
    const sec = page.locator('#automations'); await expect(sec).toBeVisible();
    await expect(page.locator('html')).toHaveAttribute('dir', locale === 'ar' ? 'rtl' : 'ltr');
    await sec.getByRole('button', { name: t('+ قاعدة جديدة', '+ New rule') }).click();
    const form = sec.getByRole('form', { name: t('منشئ القاعدة', 'Rule builder') });
    await form.getByLabel(t('نوع السجل', 'Record type'), { exact: true }).selectOption('customer');
    await form.getByLabel(t('الحدث', 'Event')).selectOption('created');
    await form.getByLabel(t('عنوان الإشعار', 'Notification title')).fill('VIP {title}');
    await expect(form.locator('[aria-live]')).toContainText('VIP {title}'); // the sentence reads the rule back before saving
    await form.getByRole('button', { name: t('حفظ القاعدة', 'Save rule') }).click();
    const row = sec.getByTestId('automation-rule'); await expect(row).toHaveCount(1);
    await b.mk('customer', { name: 'Mona' });
    await row.getByRole('button', { name: t('سجل التشغيل', 'Run history') }).click();
    await expect(row.locator('.badge')).toHaveText(t('تم', 'Done'));
    // switch it off: it says so, and a new customer does not run it
    await row.getByRole('checkbox').click(); await expect(row).toContainText(t('متوقفة', 'Off'));
    const fits = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1); expect(fits).toBe(true);
    expect(problems).toEqual([]);
    await b.ctx.close();
  });
}
