import { expect, test } from '@playwright/test';
import { business, watch } from './helpers';

// CODELA 2.0 phase 4: extra fields are added in Settings (no new menu link) and then live in the record type's own form and list.
for (const [locale, w] of [['ar', 390], ['en', 1440]] as const) {
  test(`extra field: add in settings, fill in the form, see and filter it in the list [${locale} ${w}px]`, async ({ browser, baseURL }) => {
    const b = await business(browser, 'business');
    await b.ctx.addCookies([{ name: 'locale', value: locale, url: baseURL ?? 'http://localhost:3000' }]);
    const page = await b.ctx.newPage(); await page.setViewportSize({ width: w, height: 900 }); const problems = watch(page);
    const t = (ar: string, en: string) => (locale === 'ar' ? ar : en);
    await page.goto('/app/settings');
    const sec = page.locator('#custom-fields'); await expect(sec).toBeVisible();
    await sec.getByLabel(t('نوع السجل', 'Record type')).selectOption('customer');
    await sec.getByRole('button', { name: t('+ حقل جديد', '+ New field') }).click();
    const form = sec.getByRole('form', { name: t('بيانات الحقل', 'Field details') });
    await form.getByLabel(t('الاسم بالعربي', 'Name in Arabic')).fill('الفئة'); await form.getByLabel(t('الاسم بالإنجليزي', 'Name in English')).fill('Tier');
    await form.getByLabel(t('النوع', 'Type')).selectOption('enum');
    await form.getByLabel(/الاختيارات|Choices/).fill('ذهبي | Gold\nفضي | Silver');
    await form.getByLabel(t('اعرضه كعمود في القائمة', 'Show it as a list column')).check();
    await form.getByRole('button', { name: t('حفظ الحقل', 'Save field') }).click();
    await expect(sec.getByTestId('custom-field')).toHaveCount(1);
    // the field is part of the customer form now: create one through the form
    await page.goto('/app/e/customer/new');
    await page.getByRole('textbox', { name: t('الاسم *', 'Name *') }).fill('Ali');
    const more = page.locator('details.more-details'); if (await more.count()) await more.evaluate((d) => { (d as HTMLDetailsElement).open = true; });
    await page.getByRole('combobox', { name: t('الفئة', 'Tier') }).selectOption('o1');
    await page.getByRole('button', { name: t('حفظ', 'Save'), exact: true }).click(); await expect(page).not.toHaveURL(/\/new$/);
    await b.mk('customer', { name: 'Mona', cf_1: 'o2' });
    await page.goto('/app/e/customer');
    await expect(page.getByRole('columnheader', { name: t('الفئة', 'Tier') })).toBeVisible();
    await expect(page.getByRole('cell', { name: t('ذهبي', 'Gold') })).toBeVisible();
    await page.goto('/app/e/customer?cf_1=o2');
    await expect(page.getByRole('cell', { name: 'Mona' })).toBeVisible(); await expect(page.getByRole('cell', { name: 'Ali' })).toHaveCount(0);
    const fits = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1); expect(fits).toBe(true);
    expect(problems).toEqual([]);
    await b.ctx.close();
  });
}
