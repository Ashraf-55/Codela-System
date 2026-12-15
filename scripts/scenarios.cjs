/* eslint-disable @typescript-eslint/no-require-imports -- a plain Node script (CommonJS), run with node directly */
// Real usage scenarios (plan 7.7 "اختبار حقيقي بسيناريوهات موظف ومدير ومحاسب"): an employee on a phone, a department manager, an accountant.
// Every step is a real click or typed value in a browser and is timed; a screenshot is kept per step. Runs against the local demo (npm run seed:demo, API + web started).
// Needs Playwright once:  npm i -D playwright && npx playwright install chromium     then:  node scripts/scenarios.cjs [outDir]     (ONLY=employee|manager|accountant to run one)
// Fleet (phase 8):  SUITE=fleet node scripts/scenarios.cjs [outDir]  — dispatcher, driver (phone), hub supervisor, accountant, owner, customer service, in that order on a fresh seed.
// The manager step approves the request the employee step creates (LV-0003 on a fresh demo database), so run them in order on a fresh seed.
let chromium; try { ({ chromium } = require('playwright')); } catch { console.error('Playwright is not installed: npm i -D playwright && npx playwright install chromium'); process.exit(1); }
const fs = require('fs');
const OUT = process.argv[2] ?? 'scenario-shots'; fs.mkdirSync(OUT, { recursive: true }); const BASE = process.env.BASE_URL ?? 'http://localhost:3000'; const PASS = 'Demo-Pass-2026!';
const in3 = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return d.toISOString().slice(0, 10); };
const results = [];
async function run(name, email, vp, steps) {
  const b = await chromium.launch(); const ctx = await b.newContext({ viewport: vp, deviceScaleFactor: 1, locale: 'ar-EG' });
  await ctx.addCookies([{ name: 'locale', value: 'ar', url: BASE }]);
  const page = await ctx.newPage(); const errs = []; let clicks = 0; let shot = 0;
  page.on('pageerror', (e) => errs.push(`pageerror ${e.message.slice(0, 150)}`)); page.on('dialog', (d) => d.accept()); // confirmations (receive cash, reverse) are answered yes page.on('response', (r) => { if (r.status() >= 500) errs.push(`http ${r.status()} ${r.url()}`); });
  const click = async (loc) => { clicks++; await loc.click(); };
  const snap = async (label) => { await page.waitForTimeout(400); await page.screenshot({ path: `${OUT}/${name}-${String(++shot).padStart(2, '0')}-${label}.png`, fullPage: false }); };
  const t0 = Date.now(); const log = [];
  try {
    await page.goto(`${BASE}/login`); await page.fill('input[type=email]', email); await page.fill('input[type=password]', PASS);
    await Promise.all([page.waitForURL(/\/(app|driver)/), click(page.locator('form button.primary'))]);
    await page.locator('button', { hasText: /^تخطّي$/ }).first().click({ timeout: 3000 }).catch(() => {});
    for (const [label, fn] of steps) { const s = Date.now(); await fn({ page, click, snap }); log.push(`${label}: ${Date.now() - s}ms`); await snap(label.replace(/\s+/g, '-')); }
    results.push({ name, ok: true, clicks, totalMs: Date.now() - t0, log, errs });
  } catch (e) { await snap('FAILED'); results.push({ name, ok: false, error: e.message.split('\n')[0], clicks, log, errs }); }
  await b.close();
}
(async () => {
  const desk = { width: 1440, height: 900 }; const phone = { width: 390, height: 844 };
  // 1) employee on a phone: start the day's first task, finish it, then ask for two days off
  if (process.env.SUITE === 'fleet') return fleet(desk, phone);
  if (!process.env.ONLY || process.env.ONLY === 'employee') await run('employee', 'emp@demo.local', phone, [
    ['يفتح لوحته ويشوف مهامه', async ({ page }) => { await page.getByRole('region', { name: 'مهامي' }).waitFor(); }],
    ['ينجز أول مهمة (ابدأ ثم تم)', async ({ page, click }) => { const card = page.getByRole('region', { name: 'مهامي' }); const before = await card.locator('li').count();
      for (let k = 0; k < 2 && (await card.locator('li').count()) === before; k++) { const r = page.waitForResponse((x) => x.url().includes('/tenant/p/task?') && x.ok()); await click(card.locator('li').first().getByRole('button')); await r; await page.waitForTimeout(300); }
      if ((await card.locator('li').count()) >= before) throw new Error('the task did not leave the list'); }],
    ['يطلب إجازة', async ({ page, click }) => { await click(page.getByRole('link', { name: '+ طلب إجازة' })); await page.getByLabel('من تاريخ').fill(in3(30)); await page.getByLabel('إلى تاريخ').fill(in3(31));
      await Promise.all([page.waitForURL(/\/leaveRequest\/[^n]/), click(page.getByRole('button', { name: 'حفظ' }))]); await page.locator('.badge', { hasText: 'قيد الانتظار' }).first().waitFor(); }],
  ]);
  // 2) department manager: approve the request that just came in
  if (!process.env.ONLY || process.env.ONLY === 'manager') await run('manager', 'mona@demo.local', desk, [
    ['تفتح طلبات الإجازة', async ({ page }) => { await page.goto(`${BASE}/app/e/leaveRequest`); await page.locator('table .badge', { hasText: 'قيد الانتظار' }).first().waitFor(); }],
    ['تفتح الطلب الجديد', async ({ page, click }) => { await click(page.getByRole('row').filter({ hasText: 'قيد الانتظار' }).filter({ hasText: 'LV-0003' }).first()); await page.waitForURL(/\/leaveRequest\/[^n]/); }],
    ['توافق عليه', async ({ page, click }) => { await click(page.getByRole('button', { name: 'موافق عليه' })); await page.locator('.badge', { hasText: 'موافق عليه' }).first().waitFor(); }],
  ]);
  // 3) accountant: invoice a customer, then record the payment
  if (!process.env.ONLY || process.env.ONLY === 'accountant') await run('accountant', 'acc@demo.local', desk, [
    ['يفتح فاتورة جديدة', async ({ page, click }) => { await click(page.getByRole('link', { name: '+ فاتورة' })); await page.getByLabel('العميل').waitFor(); }],
    ['يملأ الفاتورة ويحفظ', async ({ page, click }) => { const sel = page.getByLabel('العميل'); await sel.selectOption({ index: 1 }); await click(page.getByRole('button', { name: 'إضافة صف' }));
      const line = page.locator('fieldset').first(); await line.getByLabel(/الوصف/).first().fill('استشارة تسويقية'); await line.getByLabel(/سعر/).first().fill('1500'); await line.getByLabel(/الكمية/).first().fill('2');
      await Promise.all([page.waitForURL(/\/invoice\/[^n]/), click(page.getByRole('button', { name: 'حفظ' }))]); }],
    ['يصدر الفاتورة', async ({ page, click }) => { await click(page.getByRole('button', { name: /^مصدرة$|^صادرة$/ })); await page.waitForTimeout(800); }],
    ['يسجل الدفعة', async ({ page, click }) => { const url = page.url(); const id = url.split('/').pop(); await page.goto(`${BASE}/app/e/payment/new?invoiceId=${id}`); await page.getByLabel('المبلغ').fill('3000'); await page.getByLabel('طريقة الدفع').selectOption('cash').catch(async () => page.getByLabel(/الطريقة/).selectOption('cash'));
      await Promise.all([page.waitForURL(/\/payment\/[^n]/), click(page.getByRole('button', { name: 'حفظ' }))]); await page.goto(url); await page.locator('.badge', { hasText: /^مدفوع$/ }).first().waitFor(); }],
  ]);
  report();
})();
function report() { console.log(JSON.stringify(results, null, 1)); if (results.some((r) => !r.ok)) process.exitCode = 1; }

// Fleet (plan 8.9 / step 7): each job role does its own daily work; the settlement goes prepared (cashier, in the seed) -> reviewed -> approved -> paid.
async function fleet(desk, phone) {
  const openMs = async (page) => { await page.goto(`${BASE}/app/e/merchantSettlement`); await page.getByText('MS-0001').first().click(); await page.locator('.sum-eq').waitFor(); };
  const move = async (page, click, label) => { await click(page.locator('.card.flat button.btn.sm', { hasText: label }).first()); await page.getByText('تم الحفظ').waitFor(); };
  await run('dispatcher', 'dispatch@demo.local', desk, [
    ['يوزّع الشحنات تلقائيًا', async ({ page, click }) => { await page.goto(`${BASE}/app/board`); await click(page.getByRole('button', { name: 'وزّع تلقائيًا' })); await page.locator('.dispatch-row').first().waitFor(); }],
    ['يعتمد التوزيع', async ({ page, click }) => { await click(page.getByRole('button', { name: /اعتمد/ })); await page.locator('.dispatch .alert').waitFor(); }],
  ]);
  await run('driver', 'driver@demo.local', phone, [
    ['يستلم الشحنة', async ({ page, click }) => { await page.goto(`${BASE}/driver`); await click(page.locator('article button', { hasText: 'استلمت الشحنة' }).first()); await page.locator('article button', { hasText: 'خرجت للتوصيل' }).first().waitFor(); }],
    ['يخرج للتوصيل', async ({ page, click }) => { await click(page.locator('article button', { hasText: 'خرجت للتوصيل' }).first()); await page.locator('article button', { hasText: 'تم التسليم' }).first().waitFor(); }],
    ['يسلّم ويحصّل', async ({ page, click }) => { await click(page.locator('article button', { hasText: 'تم التسليم' }).first()); await click(page.locator('button', { hasText: 'تأكيد التسليم' })); await page.locator('.alert', { hasText: 'تم التسليم' }).first().waitFor(); }],
  ]);
  await run('hub', 'hub@demo.local', desk, [
    ['يطلّع رحلة الخط', async ({ page, click }) => { await page.goto(`${BASE}/app/e/lineTrip`); await click(page.getByText('TR-0001').first()); await move(page, click, 'غادرت'); }],
  ]);
  await run('fleet-accountant', 'fleet-acc@demo.local', desk, [
    ['يستلم عهدة المندوب', async ({ page, click }) => { await page.goto(`${BASE}/app/cash`); await click(page.locator('button', { hasText: 'استلام العهدة' }).first()); await page.locator('.alert', { hasText: 'تم استلام عهدة' }).waitFor(); }],
    ['يراجع تسوية التاجر', async ({ page, click }) => { await openMs(page); await move(page, click, 'تمت المراجعة'); }],
  ]);
  await run('fleet-owner', 'demo-fleet@demo.local', desk, [
    ['يعتمد التسوية', async ({ page, click }) => { await openMs(page); await move(page, click, 'موافق عليه'); }],
    ['يشوف مؤشرات الأداء', async ({ page }) => { await page.goto(`${BASE}/app`); await page.getByText('التسليم في الميعاد').waitFor(); }],
  ]);
  await run('fleet-accountant-pays', 'fleet-acc@demo.local', desk, [['يصرف التسوية', async ({ page, click }) => { await openMs(page); await move(page, click, 'مدفوع'); }]]);
  await run('customer-service', 'cs@demo.local', phone, [
    ['يسجّل شكوى على شحنة', async ({ page, click }) => { await page.goto(`${BASE}/app/e/shipment`); await click(page.getByText('SH-0004').first()); await click(page.locator('a', { hasText: '+ حادثة' }));
      await page.selectOption('#f-type', 'complaint'); await page.fill('#f-description', 'العميل بيسأل عن ميعاد التسليم'); await Promise.all([page.waitForURL(/incident\/[^n]/), click(page.locator('form button.primary'))]); }],
  ]);
  report();
}
