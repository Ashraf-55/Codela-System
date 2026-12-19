import { expect, test } from '@playwright/test';
import { watch } from './helpers';

/**
 * Company sign-in (SSO) sits beside the password login as a secondary link, so the login page keeps exactly one sign-in
 * button. The link opens the SSO step (business address), which explains a business without company sign-in in the
 * person's language. Signing in through a real identity provider is covered by apps/api/test/sso-keycloak.test.ts
 * (Keycloak in Docker, the sso-keycloak CI job); this spec needs no provider.
 */
for (const [locale, width, dir] of [['ar', 390, 'rtl'], ['en', 1440, 'ltr']] as const) {
  test(`[${locale}] login page: one sign-in button, SSO as a link to its own step`, async ({ browser }) => {
    const ctx = await browser.newContext({ viewport: { width, height: 900 } }); await ctx.addCookies([{ name: 'locale', value: locale, url: test.info().project.use.baseURL ?? 'http://localhost:3000' }]);
    const page = await ctx.newPage(); const problems = watch(page);
    await page.goto('/login'); await expect(page.locator('html')).toHaveAttribute('dir', dir);
    await expect(page.getByRole('button', { name: /log ?in|دخول/i })).toHaveCount(1);
    const link = page.getByRole('link', { name: locale === 'ar' ? /SSO/ : 'Company sign-in (SSO)' }); await expect(link).toBeVisible();
    await link.click(); await page.waitForURL(/\/login\/sso$/);
    await expect(page.getByRole('heading', { name: locale === 'ar' ? 'الدخول بحساب الشركة' : 'Company sign-in' })).toBeVisible();
    await page.getByLabel(locale === 'ar' ? 'عنوان النشاط' : 'Business address').fill('no-such-business-e2e');
    await page.getByRole('button', { name: locale === 'ar' ? 'متابعة لصفحة دخول الشركة' : 'Continue to your company sign-in' }).click();
    await expect(page.getByRole('alert')).toBeVisible(); await expect(page).toHaveURL(/\/login\/sso$/); // nothing leaves the site for an unknown business
    await page.getByRole('link', { name: locale === 'ar' ? 'الدخول بالبريد وكلمة المرور' : 'Log in with e-mail and password' }).click(); await page.waitForURL(/\/login$/);
    expect(problems).toEqual([]);
    await ctx.close();
  });
}
