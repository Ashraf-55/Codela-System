import { expect, test } from '@playwright/test';
import { business } from './helpers';

test('Auto: point of sale finds a part by name, adds it by a tap or by its code, and records the sale', async ({ browser }) => {
  const { ctx, api, mk } = await business(browser, 'automotive', { name: 'Shop' });
  const front = await mk('sparePart', { sku: 'BP-200', name: 'تيل فرامل أمامي', price: 65000 }); await mk('sparePart', { sku: 'BP-300', name: 'تيل فرامل خلفي', price: 50000 }); const oil = await mk('sparePart', { sku: 'OF-100', name: 'فلتر زيت', price: 15000 });
  for (const partId of [front, oil]) await mk('partMovement', { partId, type: 'in', qty: 5, reason: 'opening' });
  const page = await ctx.newPage(); const missed: string[] = []; page.on('response', (r) => { if (r.status() === 404 && r.url().includes('/auto/lookup')) missed.push(r.url()); }); await page.goto('/app'); await page.getByRole('link', { name: /^(نقطة البيع|Point of sale)$/ }).first().click(); await expect(page).toHaveURL(/\/app\/counter$/);
  const list = page.getByTestId('part-list').getByRole('button'), box = page.getByLabel(/اسم القطعة|Part name/), cart = page.getByRole('region', { name: /الفاتورة الحالية|Current sale/ });
  await expect(list).toHaveCount(3);
  await box.fill('تيل'); await expect(list).toHaveCount(2); await box.press('Enter'); await expect(page.getByRole('status').filter({ hasText: /اختر القطعة|Choose the part/ })).toBeVisible(); // two match: nothing is guessed
  await expect(cart.getByRole('button', { name: '+' })).toHaveCount(0);
  await list.filter({ hasText: 'أمامي' }).click(); await expect(cart.getByText('تيل فرامل أمامي')).toBeVisible();
  await box.fill('زيت'); await box.press('Enter'); await expect(cart.getByText('فلتر زيت')).toBeVisible();   // only one match: added
  await box.fill('of-100'); await box.press('Enter'); await expect(cart.getByRole('button', { name: '+' })).toHaveCount(2); await expect(cart.getByText('2', { exact: true })).toBeVisible(); // a scanned code still works, and adds to the same line
  expect(missed).toEqual([]); // a known name or code is never asked for in vain
  await box.fill('PM-0001'); await box.press('Enter'); await expect(page.getByRole('alert').filter({ hasText: /حركة مخزون|stock movement/ })).toBeVisible();
  await box.fill('BP-2'); await box.press('Enter'); await expect(page.getByRole('status').filter({ hasText: /اختر القطعة|Choose the part/ })).toBeVisible(); await expect(cart.getByText('1', { exact: true })).toBeVisible(); // half a code adds nothing
  await box.fill('مرايا'); await box.press('Enter'); await expect(page.getByRole('alert').filter({ hasText: /لا توجد قطعة|No part/ })).toBeVisible();
  await cart.getByRole('button', { name: /تأكيد البيع|Complete sale/ }).click(); await expect(page.getByText(/تم البيع|Sold/)).toBeVisible();
  const sales = (await (await api.get('/api/v1/tenant/p/sale')).json()).data; expect(sales).toHaveLength(1); expect(sales[0].data.total).toBe(65000 + 2 * 15000);
  await box.fill('زيت'); await expect(list.first()).toContainText(/3/); // the list shows what is left
});
