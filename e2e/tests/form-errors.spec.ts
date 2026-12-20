import { expect, test } from '@playwright/test';
import { business, notice } from './helpers';

// A rule a record type checks itself (a property needs an area and a type) highlights the field it is about, like the
// built-in checks do: the message sits under that field, and the top message does not point at a field that is not marked.
for (const [locale, w] of [['ar', 390], ['en', 1440]] as const) {
  test(`property form: a missing area / type is shown on that field [${locale} ${w}px]`, async ({ browser, baseURL }) => {
    const b = await business(browser, 'realestate'); await b.ctx.addCookies([{ name: 'locale', value: locale, url: baseURL ?? 'http://localhost:3000' }]);
    const t = (ar: string, en: string) => (locale === 'ar' ? ar : en);
    await b.mk('propertyType', { name: 'شقة' }); await b.mk('location', { name: 'التجمع', governorate: 'cairo', city: 'القاهرة الجديدة' });
    const page = await b.ctx.newPage(); await page.setViewportSize({ width: w, height: 900 });
    await page.goto('/app/e/property/new?purpose=sale'); // the generic form (a plain link opens the wizard, which checks these before saving)
    await page.locator('#f-purpose').selectOption('sale'); await page.locator('#f-price').fill('1000');
    const save = page.getByRole('button', { name: t('حفظ', 'Save'), exact: true });
    await save.click();
    const area = page.locator('label.field', { has: page.getByTestId('f-locationId-cascade') }).locator('.err');
    await expect(area).toHaveText(t('اختر المنطقة (أو مشروعًا له منطقة)', 'Choose the area (or a project that has one)'));
    await expect(notice(page).first()).toBeVisible();
    await page.getByTestId('f-locationId-gov').selectOption('cairo'); await page.getByTestId('f-locationId-city').selectOption('القاهرة الجديدة');
    await expect(page.getByTestId('f-locationId-area')).not.toHaveValue(''); // the only area of that city fills in
    await save.click();
    await expect(page.locator('label[for="f-typeId"] .err')).toHaveText(t('اختر نوع العقار', 'Choose the property type'));
    await expect(area).toHaveCount(0);
    await page.locator('#f-typeId').selectOption({ index: 1 }); await save.click(); await expect(page).not.toHaveURL(/\/new$/);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
    await b.ctx.close();
  });
}

/** Every product: a rule its own record type checks marks the field it is about (ctx.fail with a field), like the built-in checks. */
type Case = { product: string; entity: string; setup?: (mk: (e: string, d: object) => Promise<string>) => Promise<Record<string, string>>; fill: Record<string, string> | ((ids: Record<string, string>) => Record<string, string>); field: string; also?: string[] };
const CASES: Case[] = [
  { product: 'medical', entity: 'appointmentType', fill: { name: 'Checkup', color: 'red' }, field: 'color' },
  { product: 'realestate', entity: 'expense', fill: { category: 'marketing', amount: '0' }, field: 'amount' },
  { product: 'ecommerce', entity: 'coupon', fill: { code: 'TEN', type: 'percent', value: '150' }, field: 'value' },
  { product: 'restaurant', entity: 'modifierGroup', fill: { name: 'Sauces', minSelect: '3', maxSelect: '1' }, field: 'minSelect' },
  { product: 'learning', entity: 'feeDiscountRule', fill: { name: 'Siblings', kind: 'fixed' }, field: 'amount' },
  { product: 'construction', entity: 'project', setup: async (mk) => ({ client: await mk('client', { name: 'Nile Co' }) }), fill: (ids) => ({ name: 'Tower', clientId: ids.client, startDate: '2026-12-10', endDate: '2026-12-01' }), field: 'endDate' },
  { product: 'booking', entity: 'timeOff', setup: async (mk) => ({ staff: await mk('staff', { name: 'Hala' }) }), fill: (ids) => ({ staffId: ids.staff, fromDate: '2026-12-10', toDate: '2026-12-01' }), field: 'toDate' },
  { product: 'fleet', entity: 'transportLine', setup: async (mk) => ({ hub: await mk('branch', { name: 'Hub A', kind: 'hub' }) }), fill: (ids) => ({ fromHubId: ids.hub, toHubId: ids.hub, departureTime: '08:00', durationHours: '5', capacityKg: '100' }), field: 'toHubId' },
  { product: 'business', entity: 'campaign', fill: { name: 'Launch', platform: 'facebook', budget: '100', startDate: '2026-12-01', impressions: '10', clicks: '20' }, field: 'clicks' },
  { product: 'automotive', entity: 'carModel', setup: async (mk) => ({ make: await mk('supportedMake', { make: 'Toyota' }) }), fill: (ids) => ({ makeId: ids.make, name: 'Corolla', yearFrom: '2020', yearTo: '2010' }), field: 'yearTo' },
  // a rule about two fields marks both (here: the hours an item is sold need a start and an end)
  { product: 'restaurant', entity: 'menuItem', setup: async (mk) => ({ cat: await mk('menuCategory', { name: 'Mains' }) }), fill: (ids) => ({ name: 'Koshari', categoryId: ids.cat, price: '50', availableFrom: '12:00' }), field: 'availableFrom', also: ['availableTo'] },
  // shared record types (Egyptian e-invoicing profile, used by the garage): the same rule marks the same field in every product that has it
  { product: 'automotive', entity: 'etaProfile', fill: { companyName: 'Garage Co', rin: '12345', activityCode: '4520', governate: 'Cairo', regionCity: 'Nasr City', street: 'Abbas', buildingNumber: '5', defaultItemCode: 'EG-1-1' }, field: 'rin' },
];
for (const c of CASES) for (const [locale, w] of [['ar', 390], ['en', 1440]] as const) {
  test(`${c.product}: ${c.entity} form marks «${c.field}» when its rule fails [${locale} ${w}px]`, async ({ browser, baseURL }) => {
    const b = await business(browser, c.product); await b.ctx.addCookies([{ name: 'locale', value: locale, url: baseURL ?? 'http://localhost:3000' }]);
    const ids = c.setup ? await c.setup(b.mk) : {}; const fill = typeof c.fill === 'function' ? c.fill(ids) : c.fill;
    const page = await b.ctx.newPage(); await page.setViewportSize({ width: w, height: 900 });
    await page.goto(`/app/e/${c.entity}/new`); await page.locator('form').first().waitFor();
    const more = page.locator('details.more-details'); if (await more.count()) await more.evaluate((d) => { (d as HTMLDetailsElement).open = true; });
    for (const [k, v] of Object.entries(fill)) {
      const el = page.locator(`#f-${k}`); await el.waitFor();
      if (await el.evaluate((x) => x.tagName === 'SELECT')) await el.selectOption(v); else await el.fill(v);
    }
    await page.getByRole('button', { name: locale === 'ar' ? 'حفظ' : 'Save', exact: true }).click();
    const err = page.locator(`label[for="f-${c.field}"] .err`); await expect(err).toBeVisible(); await expect(err).not.toHaveText('');
    for (const o of c.also ?? []) await expect(page.locator(`label[for="f-${o}"] .err`)).toHaveText((await err.textContent()) ?? '');
    await expect(notice(page).first()).toContainText(locale === 'ar' ? 'تأكد من الحقول المميّزة' : 'Please fix the highlighted fields');
    await expect(page).toHaveURL(/\/new$/);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
    await b.ctx.close();
  });
}

/** The address field (governorate, city, area, street) shows its error under it, like every other field. */
for (const [locale, w] of [['ar', 390], ['en', 1440]] as const) {
  test(`address field: its error is shown under it [${locale} ${w}px]`, async ({ browser, baseURL }) => {
    const b = await business(browser, 'booking'); await b.ctx.addCookies([{ name: 'locale', value: locale, url: baseURL ?? 'http://localhost:3000' }]);
    const page = await b.ctx.newPage(); await page.setViewportSize({ width: w, height: 900 });
    await page.goto('/app/e/supplier/new'); await page.locator('#f-name').fill('Beauty Supplies');
    const box = page.getByRole('group', { name: locale === 'ar' ? 'العنوان' : 'Address' });
    if (!(await box.isVisible())) await page.locator('details.more-details').evaluate((d) => { (d as HTMLDetailsElement).open = true; });
    await box.getByLabel(locale === 'ar' ? 'الشارع / التفاصيل' : 'Street / details').fill('x'.repeat(301)); // the address may hold 300 characters
    await page.getByRole('button', { name: locale === 'ar' ? 'حفظ' : 'Save', exact: true }).click();
    await expect(box.locator('.err')).toBeVisible(); await expect(box.locator('.err')).not.toHaveText('');
    await expect(notice(page).first()).toContainText(locale === 'ar' ? 'تأكد من الحقول المميّزة' : 'Please fix the highlighted fields');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
    await b.ctx.close();
  });
}
