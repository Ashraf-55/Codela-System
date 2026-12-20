import { expect, test } from '@playwright/test';
import { business } from './helpers';

// Fleet alert recipients: the recipient's address is an e-mail or a mobile number (by channel), not a postal address.
// The form asks for exactly that, in one plain input; the stored value is the same text as before.
for (const [locale, w] of [['ar', 390], ['en', 1440]] as const) {
  test(`fleet alert recipient: one e-mail / mobile input by channel, no postal address block [${locale} ${w}px]`, async ({ browser, baseURL }) => {
    const b = await business(browser, 'fleet'); await b.ctx.addCookies([{ name: 'locale', value: locale, url: baseURL ?? 'http://localhost:3000' }]);
    const t = (ar: string, en: string) => (locale === 'ar' ? ar : en);
    const page = await b.ctx.newPage(); await page.setViewportSize({ width: w, height: 900 });
    await page.goto('/app/e/alertRecipient/new'); await page.locator('#f-name').fill('Ops desk');
    await expect(page.getByRole('group', { name: t('العنوان', 'Address') })).toHaveCount(0);
    await page.locator('#f-channel').selectOption('sms');
    await expect(page.getByLabel(t('رقم الموبايل', 'Mobile number'))).toHaveAttribute('type', 'tel');
    await page.locator('#f-channel').selectOption('email');
    const mail = page.getByLabel(t('البريد الإلكتروني', 'E-mail'), { exact: false }).and(page.locator('#f-address'));
    await expect(mail).toHaveAttribute('type', 'email'); await mail.fill('Ops@Example.com');
    await page.getByRole('button', { name: t('حفظ', 'Save'), exact: true }).click(); await expect(page).not.toHaveURL(/\/new$/);
    const id = page.url().split('/').pop()!; const r = await (await b.api.get(`/api/v1/tenant/p/alertRecipient/${id}`)).json();
    expect(r.data.data.address).toBe('ops@example.com'); // stored exactly as before (the server lower-cases e-mails)
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
    await b.ctx.close();
  });
}

// Real estate: one way to add a property. Every "add property" entry opens the short wizard, and the wizard can save from its first step.
for (const [locale, w] of [['ar', 390], ['en', 1440]] as const) {
  test(`real estate: every "add property" entry opens the wizard [${locale} ${w}px]`, async ({ browser, baseURL }) => {
    const b = await business(browser, 'realestate'); await b.ctx.addCookies([{ name: 'locale', value: locale, url: baseURL ?? 'http://localhost:3000' }]);
    const t = (ar: string, en: string) => (locale === 'ar' ? ar : en);
    await b.mk('propertyType', { name: 'شقة' }); await b.mk('location', { name: 'التجمع', governorate: 'cairo', city: 'القاهرة الجديدة' });
    const page = await b.ctx.newPage(); await page.setViewportSize({ width: w, height: 900 });
    // the list's add button
    await page.goto('/app/e/property'); await page.locator('main').getByRole('link', { name: t('إضافة', 'Add'), exact: true }).first().click();
    await expect(page).toHaveURL(/\/app\/property-new$/);
    // the «+ إضافة» menu in the top bar
    await page.goto('/app'); await page.getByRole('button', { name: t('＋ إضافة', '＋ Add') }).click();
    await page.getByRole('menuitem', { name: t('عقار', 'Property'), exact: true }).click(); await expect(page).toHaveURL(/\/app\/property-new$/);
    // an old link to the generic form lands on the wizard; one that carries data for the form (a project's unit) keeps the form
    await page.goto('/app/e/property/new'); await expect(page).toHaveURL(/\/app\/property-new$/);
    await page.goto('/app/e/property/new?unitNumber=A-1'); await expect(page.locator('#f-unitNumber')).toHaveValue('A-1');
    // the wizard saves from its first step: the rest is optional
    await page.goto('/app/property-new');
    await page.getByLabel(t('نوع العقار', 'Property type')).selectOption({ label: 'شقة' }); await page.getByLabel(t('السعر', 'Price')).fill('1500000');
    await page.getByTestId('loc-gov').selectOption('cairo'); await page.getByTestId('loc-city').selectOption('القاهرة الجديدة');
    await page.getByRole('button', { name: t('حفظ ونشر الآن', 'Save & publish now') }).click();
    await expect(page).toHaveURL(/\/app\/e\/property\/[^/]+$/);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
    await b.ctx.close();
  });
}
