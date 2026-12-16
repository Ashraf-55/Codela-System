import { expect, test, type Page } from '@playwright/test';

/**
 * Real job-role scenarios on the demo data (npm run seed:demo, on a fresh database): every step is a real click or typed value, timed, with a screenshot.
 * Business (plan 7.7): an employee on a phone, the department manager, the accountant. Fleet (plan 8.9): dispatcher, driver (phone), hub, accountant,
 * owner, customer service; the merchant settlement goes prepared -> reviewed -> approved -> paid, so the fleet roles run in order, once per seed.
 * Moved here from scripts/scenarios.cjs (P0-7); that script now runs this spec.
 */
const DEMO_PW = process.env.DEMO_PASSWORD ?? 'Demo-Pass-2026!'; // the seed's local-only default
const desk = { width: 1440, height: 900 }; const phone = { width: 390, height: 844 };
const inDays = (n: number) => { const d = new Date(); d.setDate(d.getDate() + n); return d.toISOString().slice(0, 10); };
type Step = [string, (page: Page) => Promise<void>];

async function role(browser: import('@playwright/test').Browser, email: string, viewport: { width: number; height: number }, steps: Step[]) {
  const ctx = await browser.newContext({ viewport, locale: 'ar-EG' }); await ctx.addCookies([{ name: 'locale', value: 'ar', url: test.info().project.use.baseURL ?? 'http://localhost:3000' }]);
  const page = await ctx.newPage(); const errs: string[] = [];
  page.on('pageerror', (e) => errs.push(`script: ${e.message.slice(0, 150)}`)); page.on('dialog', (d) => void d.accept()); // confirmations (receive cash, reverse) are answered yes
  page.on('response', (r) => { if (r.status() >= 500) errs.push(`HTTP ${r.status()} ${r.url()}`); });
  await page.goto('/login'); await page.fill('input[type=email]', email); await page.fill('input[type=password]', DEMO_PW);
  await Promise.all([page.waitForURL(/\/(app|driver)/), page.locator('form button.primary').click()]);
  await page.locator('button', { hasText: /^تخطّي$/ }).first().click({ timeout: 3000 }).catch(() => {});
  for (const [label, fn] of steps) await test.step(label, async () => { const t0 = Date.now(); await fn(page); test.info().annotations.push({ type: 'step', description: `${label}: ${Date.now() - t0}ms` }); await test.info().attach(label, { body: await page.screenshot(), contentType: 'image/png' }); });
  expect(errs, errs.join('\n')).toEqual([]); await ctx.close();
}

test.describe('Business roles', () => {
  test.describe.configure({ mode: 'serial' });
  let leave = ''; // the request the employee files is the one the manager approves
  test('employee on a phone: finishes the first task, asks for two days off', async ({ browser }) => {
    await role(browser, 'emp@demo.local', phone, [
      ['يفتح لوحته ويشوف مهامه', async (page) => { await page.getByRole('region', { name: 'مهامي' }).waitFor(); }],
      ['ينجز أول مهمة (ابدأ ثم تم)', async (page) => { const card = page.getByRole('region', { name: 'مهامي' }); const before = await card.locator('li').count();
        for (let k = 0; k < 2 && (await card.locator('li').count()) === before; k++) { const r = page.waitForResponse((x) => x.url().includes('/tenant/p/task?') && x.ok()); await card.locator('li').first().getByRole('button').click(); await r; await page.waitForTimeout(300); }
        expect(await card.locator('li').count(), 'the task leaves the list').toBeLessThan(before); }],
      ['يطلب إجازة', async (page) => { await page.getByRole('link', { name: '+ طلب إجازة' }).click(); await page.getByLabel('من تاريخ').fill(inDays(30)); await page.getByLabel('إلى تاريخ').fill(inDays(31));
        await Promise.all([page.waitForURL(/\/leaveRequest\/[^n]/), page.getByRole('button', { name: 'حفظ' }).click()]); await page.locator('.badge', { hasText: 'قيد الانتظار' }).first().waitFor();
        leave = (await page.locator('main').innerText()).match(/LV-\d{4}/)?.[0] ?? ''; expect(leave, 'the new request has a code').not.toBe(''); }],
    ]);
  });
  // approves the employee's request, or (run alone with ONLY=manager) the newest pending one
  test('department manager: approves the request that just came in', async ({ browser }) => {
    await role(browser, 'mona@demo.local', desk, [
      ['تفتح طلبات الإجازة', async (page) => { await page.goto('/app/e/leaveRequest'); await page.locator('table .badge', { hasText: 'قيد الانتظار' }).first().waitFor(); }],
      ['تفتح الطلب الجديد', async (page) => { await page.getByRole('row').filter({ hasText: 'قيد الانتظار' }).filter({ hasText: leave || /LV-/ }).first().click(); await page.waitForURL(/\/leaveRequest\/[^n]/); }],
      ['توافق عليه', async (page) => { await page.getByRole('button', { name: 'موافق عليه' }).click(); await page.locator('.badge', { hasText: 'موافق عليه' }).first().waitFor(); }],
    ]);
  });
  test('accountant: invoices a customer, issues it, records the payment', async ({ browser }) => {
    await role(browser, 'acc@demo.local', desk, [
      ['يفتح فاتورة جديدة', async (page) => { await page.getByRole('link', { name: '+ فاتورة' }).click(); await page.getByLabel('العميل').waitFor(); }],
      ['يملأ الفاتورة ويحفظ', async (page) => { await page.getByLabel('العميل').selectOption({ index: 1 }); await page.getByRole('button', { name: 'إضافة صف' }).click();
        const line = page.locator('fieldset').first(); await line.getByLabel(/الوصف/).first().fill('استشارة تسويقية'); await line.getByLabel(/سعر/).first().fill('1500'); await line.getByLabel(/الكمية/).first().fill('2');
        await Promise.all([page.waitForURL(/\/invoice\/[^n]/), page.getByRole('button', { name: 'حفظ' }).click()]); }],
      ['يصدر الفاتورة', async (page) => { await page.getByRole('button', { name: /^مصدرة$|^صادرة$/ }).click(); await page.waitForTimeout(800); }],
      ['يسجل الدفعة', async (page) => { const url = page.url(); const id = url.split('/').pop(); await page.goto(`/app/e/payment/new?invoiceId=${id}`); await page.getByLabel('المبلغ').fill('3000'); await page.getByLabel('طريقة الدفع').selectOption('cash').catch(async () => page.getByLabel(/الطريقة/).selectOption('cash'));
        await Promise.all([page.waitForURL(/\/payment\/[^n]/), page.getByRole('button', { name: 'حفظ' }).click()]); await page.goto(url); await page.locator('.badge', { hasText: /^مدفوع$/ }).first().waitFor(); }],
    ]);
  });
});

test.describe('Fleet roles (in order, once per fresh seed)', () => {
  test.describe.configure({ mode: 'serial' });
  const openMs = async (page: Page) => { await page.goto('/app/e/merchantSettlement'); await page.getByText('MS-0001').first().click(); await page.locator('.sum-eq').waitFor(); };
  const move = async (page: Page, label: string) => { await page.locator('.card.flat button.btn.sm', { hasText: label }).first().click(); await page.getByText('تم الحفظ').waitFor(); };
  test('dispatcher: assigns the shipments automatically and confirms', async ({ browser }) => {
    await role(browser, 'dispatch@demo.local', desk, [
      ['يوزّع الشحنات تلقائيًا', async (page) => { await page.goto('/app/board'); await page.getByRole('button', { name: 'وزّع تلقائيًا' }).click(); await page.locator('.dispatch-row').first().waitFor(); }],
      ['يعتمد التوزيع', async (page) => { await page.getByRole('button', { name: /اعتمد/ }).click(); await page.locator('.dispatch .alert').waitFor(); }],
    ]);
  });
  test('driver on a phone: picks up, goes out, delivers and collects', async ({ browser }) => {
    await role(browser, 'driver@demo.local', phone, [
      ['يستلم الشحنة', async (page) => { await page.goto('/driver'); await page.locator('article button', { hasText: 'استلمت الشحنة' }).first().click(); await page.locator('article button', { hasText: 'خرجت للتوصيل' }).first().waitFor(); }],
      ['يخرج للتوصيل', async (page) => { await page.locator('article button', { hasText: 'خرجت للتوصيل' }).first().click(); await page.locator('article button', { hasText: 'تم التسليم' }).first().waitFor(); }],
      ['يسلّم ويحصّل', async (page) => { await page.locator('article button', { hasText: 'تم التسليم' }).first().click(); await page.locator('button', { hasText: 'تأكيد التسليم' }).click(); await page.locator('.alert', { hasText: 'تم التسليم' }).first().waitFor(); }],
    ]);
  });
  test('hub supervisor: sends the line trip off', async ({ browser }) => {
    await role(browser, 'hub@demo.local', desk, [['يطلّع رحلة الخط', async (page) => { await page.goto('/app/e/lineTrip'); await page.getByText('TR-0001').first().click(); await move(page, 'غادرت'); }]]);
  });
  test('accountant: receives the driver\'s cash and reviews the merchant settlement', async ({ browser }) => {
    await role(browser, 'fleet-acc@demo.local', desk, [
      ['يستلم عهدة المندوب', async (page) => { await page.goto('/app/cash'); await page.locator('button', { hasText: 'استلام العهدة' }).first().click(); await page.locator('.alert', { hasText: 'تم استلام عهدة' }).waitFor(); }],
      ['يراجع تسوية التاجر', async (page) => { await openMs(page); await move(page, 'تمت المراجعة'); }],
    ]);
  });
  test('owner: approves the settlement and sees the performance figures', async ({ browser }) => {
    await role(browser, 'demo-fleet@demo.local', desk, [
      ['يعتمد التسوية', async (page) => { await openMs(page); await move(page, 'موافق عليه'); }],
      ['يشوف مؤشرات الأداء', async (page) => { await page.goto('/app'); await page.getByText('التسليم في الميعاد').waitFor(); }],
    ]);
  });
  test('accountant: pays the settlement', async ({ browser }) => {
    await role(browser, 'fleet-acc@demo.local', desk, [['يصرف التسوية', async (page) => { await openMs(page); await move(page, 'مدفوع'); }]]);
  });
  // months of shipments in the demo: the shipment is found by search, not by paging
  test('customer service on a phone: files a complaint on a shipment', async ({ browser }) => {
    await role(browser, 'cs@demo.local', phone, [
      ['يسجّل شكوى على شحنة', async (page) => { await page.goto('/app/e/shipment'); await page.getByRole('main').getByRole('searchbox', { name: 'بحث' }).fill('SH-0004'); await page.getByText('SH-0004').first().click(); await Promise.all([page.waitForURL(/\/incident\/new/), page.getByRole('link', { name: '+ حادثة' }).click()]);
        await page.selectOption('#f-type', 'complaint'); await page.fill('#f-description', 'العميل بيسأل عن ميعاد التسليم'); await Promise.all([page.waitForURL(/incident\/[^n]/), page.locator('form button.primary').click()]); }],
    ]);
  });
});
