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
