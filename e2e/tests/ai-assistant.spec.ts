import { expect, test } from '@playwright/test';
import { business, watch } from './helpers';

// Codela AI (CODELA 2.0 phase 2): the assistant opens from the dashboard top bar (no new menu entry), works at phone and desktop
// widths in Arabic (RTL) and English (LTR), is keyboard-operable, and says clearly when the platform has no AI key (as on CI).
for (const [w, h] of [[390, 844], [1440, 900]] as const) for (const lang of ['ar', 'en'] as const) {
  test(`assistant panel ${w}px [${lang}]`, async ({ browser }) => {
    const b = await business(browser, 'business');
    await b.ctx.addCookies([{ name: 'locale', value: lang, url: test.info().project.use.baseURL ?? 'http://localhost:3000' }]);
    const page = await b.ctx.newPage(); await page.setViewportSize({ width: w, height: h }); const problems = watch(page);
    await page.goto('/app');
    await expect(page.locator('html')).toHaveAttribute('dir', lang === 'ar' ? 'rtl' : 'ltr');
    const open = page.getByTestId('ai-open'); await open.click();
    const dlg = page.getByRole('dialog', { name: lang === 'ar' ? /المساعد الذكي/ : /AI assistant/ }); await expect(dlg).toBeVisible();
    const st = await page.request.get('/api/v1/tenant/ai/status'); const configured = (await st.json()).data.configured as boolean;
    if (!configured) await expect(dlg.getByTestId('ai-not-configured')).toContainText(lang === 'ar' ? 'غير مُعَدّ' : 'not set up');
    const box = await dlg.boundingBox(); expect(box!.width).toBeLessThanOrEqual(w); expect(box!.x).toBeGreaterThanOrEqual(-1);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth); expect(overflow).toBeLessThanOrEqual(1);
    await page.keyboard.press('Escape'); await expect(dlg).toBeHidden(); await expect(open).toBeFocused(); // keyboard: closes and gives focus back
    expect(await page.locator('aside a[href^="/app/ai"]').count()).toBe(0); // no new menu entry
    expect(problems).toEqual([]);
    await b.ctx.close();
  });
}

// The whole flow in a browser, with the offline demo model the verify run starts (AI_PROVIDER=demo; it is a stand-in, not the real
// AI service): the owner turns the assistant on in the panel, asks for a new customer, sees the suggestion (nothing saved yet),
// confirms it, and the record exists.
for (const [w, h, lang] of [[390, 844, 'ar'], [1440, 900, 'en']] as const) {
  test(`assistant suggests, then saves only after confirmation ${w}px [${lang}]`, async ({ browser }) => {
    const b = await business(browser, 'business');
    await b.ctx.addCookies([{ name: 'locale', value: lang, url: test.info().project.use.baseURL ?? 'http://localhost:3000' }]);
    const st = await b.api.get('/api/v1/tenant/ai/status'); test.skip(!(await st.json()).data.configured, 'no AI provider on this server (the verify run starts the demo one)');
    const page = await b.ctx.newPage(); await page.setViewportSize({ width: w, height: h }); const problems = watch(page);
    await page.goto('/app'); await page.getByTestId('ai-open').click();
    const dlg = page.getByRole('dialog'); await dlg.getByRole('button', { name: lang === 'ar' ? 'تشغيل المساعد' : 'Turn on the assistant' }).click();
    const box = dlg.getByRole('textbox'); await expect(box).toBeFocused();
    await box.fill(lang === 'ar' ? 'أضف عميل شركة النور' : 'add customer Nour Trading'); await page.keyboard.press('Enter');
    const confirm = dlg.getByRole('button', { name: lang === 'ar' ? 'تأكيد وحفظ' : 'Confirm & save' }); await expect(confirm).toBeVisible();
    const name = lang === 'ar' ? 'شركة النور' : 'Nour Trading';
    const count = async () => (await (await b.api.get(`/api/v1/tenant/p/customer?q=${encodeURIComponent(name)}`)).json()).meta.total as number;
    expect(await count()).toBe(0); // suggested, not saved
    await confirm.click(); await expect(dlg.getByText(lang === 'ar' ? 'تم الحفظ ✔' : 'Saved ✔')).toBeVisible();
    expect(await count()).toBe(1);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth); expect(overflow).toBeLessThanOrEqual(1);
    await page.screenshot({ path: test.info().outputPath(`ai-${w}-${lang}.png`) });
    expect(problems).toEqual([]);
    await b.ctx.close();
  });
}
