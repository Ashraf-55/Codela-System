import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { business, notice, uid } from './helpers';

/**
 * U-6: how many steps three core daily tasks take in each product, measured in the real UI and kept as a reference.
 * A task starts on the dashboard with the default (essential) menu and ends when the record is saved. It counts what the
 * user does: clicks (menu, buttons, picking a result), inputs (typing into a field or picking from a list) and the page
 * changes the app makes on the way. Each count must stay at or under e2e/scripts/daily-steps-baseline.json, so a later
 * change to the menu or the screens cannot quietly make daily work longer. DAILY_STEPS_RECORD=1 writes the counts
 * measured now into the file instead (only when they went down, or for a new task).
 */
type Count = { clicks: number; inputs: number; navigations: number };
const BASELINE_FILE = join(__dirname, '..', 'scripts', 'daily-steps-baseline.json');
const baseline = JSON.parse(readFileSync(BASELINE_FILE, 'utf8')) as Record<string, Count>;
const RECORD = process.env.DAILY_STEPS_RECORD === '1';
const measured: Record<string, Count> = {};

type Field = { type: string; required?: boolean; default?: unknown; entity?: string; values?: string[]; hidden?: boolean; fields?: Record<string, Field> };
type Meta = { key: string; fields: Record<string, Field> };

/** Counts the user's steps on a page. Every step goes through it, so nothing is done "for free" behind the user's back. */
class Steps {
  c: Count = { clicks: 0, inputs: 0, navigations: 0 };
  private last = '';
  constructor(readonly page: Page) {
    page.on('framenavigated', (f) => { if (f !== page.mainFrame()) return; const u = new URL(f.url()); const k = u.pathname + u.search; if (k !== this.last) { this.last = k; this.c.navigations++; } });
  }
  start() { this.c = { clicks: 0, inputs: 0, navigations: 0 }; const u = new URL(this.page.url()); this.last = u.pathname + u.search; }
  async click(l: Locator) { await l.click(); this.c.clicks++; }
  async fill(l: Locator, v: string) { await l.fill(v); this.c.inputs++; }
  async pick(l: Locator) { // picks the first real option of a list (index 0 is «اختر…»)
    await expect.poll(() => l.locator('option').count(), { message: 'the list has options' }).toBeGreaterThan(1);
    await l.selectOption({ index: 1 }); this.c.inputs++;
  }
  /** Opens a page the way a user does: from the side menu, through «كل الأقسام» and a closed section if needed. */
  async menu(href: string) {
    const aside = this.page.locator('aside');
    const link = aside.locator(`a[href="${href}"]`).first();
    await aside.locator('a[href="/app"]').first().waitFor();
    if (!(await link.isVisible())) {
      const all = aside.getByRole('button', { name: /كل الأقسام|All sections/ });
      if (await all.count()) { await this.click(all); await aside.getByRole('button', { name: /القائمة الأساسية|Essential menu/ }).waitFor(); } // the full menu is drawn
      const group = aside.locator('details:not([open])').filter({ has: this.page.locator(`a[href="${href}"]`) }).locator('> summary');
      if (!(await link.isVisible()) && (await group.count())) await this.click(group.first());
    }
    await this.click(link); await this.page.waitForURL((u) => u.pathname + u.search === href);
  }
}

const today = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
const valueFor = (k: string, f: Field) => f.type === 'phone' ? `010${Math.floor(10_000_000 + Math.random() * 89_999_999)}` : f.type === 'email' ? `${uid()}@steps.test` : f.type === 'money' ? '150' : f.type === 'int' ? '2'
  : f.type === 'date' ? today : f.type === 'time' ? '10:30' : f.type === 'datetime' ? `${today}T10:30` : f.type === 'text' ? 'Daily steps note' : `S${uid().slice(3, 9)}`; // short: some names (a plate) have a small maximum

/** Fills what the form asks for: every required field without a ready value, and the first line of a required list. */
async function fillRequired(s: Steps, meta: Meta) {
  const form = s.page.locator('form'); let lineSets = 0;
  for (const [k, f] of Object.entries(meta.fields)) {
    if (!f.required || f.hidden || f.default !== undefined || f.type === 'bool') continue;
    if (f.type === 'lines') {
      await s.click(form.getByRole('button', { name: /^(إضافة صف|Add row)$/ }).nth(lineSets++));
      for (const [sk, sf] of Object.entries(f.fields ?? {})) {
        if (!sf.required || sf.default !== undefined || sf.type === 'bool') continue;
        const c = form.locator(`#${k}-0-${sk}`);
        if (sf.type === 'ref' || sf.type === 'enum') await s.pick(c); else await s.fill(c, valueFor(sk, sf));
      }
      continue;
    }
    const c = form.locator(`#f-${k}`);
    if (f.type === 'ref' || f.type === 'enum') await s.pick(c); else await s.fill(c, valueFor(k, f));
  }
}

/** The common path: menu → «إضافة» → the required fields → save, ending on the new record. */
async function createFromMenu(s: Steps, metas: Meta[], entity: string, more?: (s: Steps) => Promise<void>, href = `/app/e/${entity}`) {
  const meta = metas.find((m) => m.key === entity); expect(meta, `${entity} is in this product`).toBeTruthy();
  await s.menu(href);
  if (href !== `/app/e/${entity}/new`) await s.click(s.page.locator('main, body').getByRole('link', { name: /^(إضافة|جديد|Create|New|Add)$/ }).first());
  await s.page.waitForURL(new RegExp(`/app/e/${entity}/new`));
  await fillRequired(s, meta!); await more?.(s);
  await s.click(s.page.locator('form').getByRole('button', { name: /^(حفظ|Save)$/ }));
  await s.page.waitForURL((u) => new RegExp(`/app/e/${entity}/[^/]+$`).test(u.pathname) && !u.pathname.endsWith('/new'), { timeout: 20_000 }).catch(async () => { throw new Error(`${entity} was not saved: ${await notice(s.page).allTextContents()}`); });
}

type B = Awaited<ReturnType<typeof business>>;
type Task = { name: string; setup?: (b: B) => Promise<void>; run: (s: Steps, metas: Meta[], b: B) => Promise<void> };
/** A task done with the record form; `more` fills what the form needs beyond its required fields (a rule of the product, such as a line's price). */
const form = (name: string, entity: string, setup?: Task['setup'], more?: (s: Steps) => Promise<void>): Task => ({ name, setup, run: (s, m) => createFromMenu(s, m, entity, more) });

const TASKS: Record<string, Task[]> = {
  medical: [
    form('register a patient', 'patient'),
    { name: 'book an appointment', setup: async (b) => { await b.mk('patient', { name: 'Mona Steps', phone: '01055500011' }); await b.mk('doctor', { name: 'Dr Steps' }); },
      run: async (s) => {
        await s.menu('/app/today'); await s.click(s.page.getByRole('link', { name: /حجز موعد|Book appointment/ }));
        await s.fill(s.page.getByPlaceholder(/حرفين|2 characters/), 'Mona'); await s.click(s.page.getByRole('button', { name: /Mona Steps/ }));
        const sec = s.page.locator('section.card'); await s.pick(sec.locator('select').first());
        await s.fill(sec.locator('input[type="date"]'), today); await s.fill(sec.locator('input[type="time"]'), '10:30');
        await s.click(s.page.getByRole('button', { name: /^(التالي|Next)$/ })); await s.click(s.page.getByRole('button', { name: /تأكيد الحجز|Confirm booking/ }));
        await s.page.waitForURL((u) => !u.pathname.startsWith('/app/book'), { timeout: 20_000 });
      } },
    form('issue an invoice', 'invoice', async (b) => { await b.mk('patient', { name: 'Invoice Patient', phone: '01055500022' }); }),
  ],
  realestate: [
    form('add a client', 'client'),
    // a property is added with its short wizard (every "add property" entry opens it); it saves from the first step
    { name: 'list a property', setup: async (b) => { await b.mk('location', { name: 'Nasr City', governorate: 'cairo', city: 'Cairo' }); await b.mk('propertyType', { name: 'Apartment' }); },
      run: async (s) => {
        await s.menu('/app/property-new'); await s.page.waitForURL(/\/app\/property-new$/);
        const field = (re: RegExp) => s.page.locator('main label').filter({ hasText: re }).locator('select, input').first();
        await s.pick(field(/نوع العقار|Property type/)); await s.fill(field(/^(السعر|Price)$/), '1500000');
        await s.pick(s.page.getByTestId('loc-gov')); await s.pick(s.page.getByTestId('loc-city')); // the city's only area fills in
        await s.click(s.page.getByRole('button', { name: /^(حفظ ونشر الآن|Save & publish now)$/ }));
        await s.page.waitForURL((u) => /\/app\/e\/property\/[^/]+$/.test(u.pathname) && !u.pathname.endsWith('/new'), { timeout: 20_000 });
      } },
    form('schedule a viewing', 'viewing', async (b) => { await b.mk('lead', { name: 'Viewing Lead', phone: '01055500033' }); }, async (s) => { await s.pick(s.page.locator('form').getByRole('combobox', { name: /^(العقار|Property)$/ })); }), // the property listed in the task before
  ],
  ecommerce: [
    form('add a product', 'product'),
    form('add a customer', 'customer'),
    form('take an order', 'order', async (b) => { await b.mk('customer', { name: 'Order Customer', phone: '01055500044' }); const pr = await b.mk('product', { name: 'Steps shirt', basePrice: 20_000, status: 'active' }); const v = await b.mk('variant', { productId: pr, sku: `SKU-${uid()}`, price: 20_000 }); await b.mk('stockMovement', { variantId: v, type: 'in', qty: 50 }); }),
  ],
  restaurant: [
    form('take a reservation', 'reservation'),
    form('add a menu item', 'menuItem', async (b) => { await b.mk('menuCategory', { name: 'Steps category' }); }),
    form('record a purchase', 'purchase', async (b) => { await b.mk('supplier', { name: 'Steps supplier' }); await b.mk('ingredient', { name: 'Steps flour', unit: 'kg' }); }),
  ],
  automotive: [
    form('add a customer', 'customer'),
    form('add a vehicle', 'vehicle', async (b) => { await b.mk('customer', { name: 'Car Owner', phone: '01055500055' }); }),
    form('open a work order', 'workOrder', async (b) => { const c = await b.mk('customer', { name: 'WO Owner', phone: '01055500066' }); await b.mk('vehicle', { customerId: c, plate: 'ABC 123', make: 'Toyota', model: 'Corolla' }); }),
  ],
  learning: [
    form('register a student', 'student'),
    form('enrol a student', 'enrollment', async (b) => { await b.mk('student', { name: 'Enrol Student', email: `${uid()}@steps.test` }); const i = await b.mk('instructor', { name: 'Steps Teacher' }); const c = await b.mk('course', { title: 'Steps Course', instructorId: i }); await b.mk('lesson', { courseId: c, position: 1, title: 'Lesson one' }); expect((await b.call('patch', `/tenant/p/course/${c}`, { status: 'published' })).status()).toBe(200); }),
    form('record a fee payment', 'feePayment', async (b) => { const st = await b.mk('student', { name: 'Fee Student', email: `${uid()}@steps.test` }); await b.mk('feeInvoice', { studentId: st, title: 'Term fee', lines: [{ description: 'Term fee', amount: 50_000 }] }); }),
  ],
  construction: [
    form('write a site report', 'siteReport', async (b) => { const c = await b.mk('client', { name: 'Site Client' }); await b.mk('project', { name: 'Steps Tower', clientId: c }); }),
    form('record an expense', 'expense', async (b) => { const c = await b.mk('client', { name: 'Cost Client' }); await b.mk('project', { name: 'Steps Villa', clientId: c }); }),
    form('issue an invoice', 'invoice', async (b) => { await b.mk('client', { name: 'Invoice Client' }); }),
  ],
  booking: [
    form('add a customer', 'customer'),
    form('book an appointment', 'appointment', async (b) => { await b.mk('customer', { name: 'Salon Customer', phone: '01055500077' }); const sv = await b.mk('service', { name: 'Haircut', durationMin: 30, price: 15_000 }); const st = await b.mk('staff', { name: 'Steps Stylist', skills: [{ serviceId: sv }] }); for (let weekday = 0; weekday < 7; weekday++) await b.mk('schedule', { staffId: st, weekday, from: '09:00', to: '21:00' }); }),
    form('record a payment', 'payment'), // for the appointment booked in the task before
  ],
  fleet: [
    form('create a shipment', 'shipment', async (b) => { await b.mk('customer', { name: 'Steps Merchant', phone: '01055500099' }); await b.mk('area', { name: 'Steps Area' }); for (const serviceType of ['standard', 'express', 'same_day']) await b.mk('shippingFeeRule', { name: `Steps ${serviceType}`, serviceType, baseFee: 3_000, perKgFee: 500 }); }, async (s) => { await s.pick(s.page.locator('form').getByRole('combobox', { name: /منطقة التوصيل|Delivery area/ })); }), // a shipment needs the delivery area or a city
    form('log a shipping request', 'shippingRequest'),
    form('report an incident', 'incident'),
  ],
  business: [
    form('add a customer', 'customer'),
    form('issue an invoice', 'invoice', async (b) => { await b.mk('customer', { name: 'Billed Customer', phone: '01055500111' }); }, async (s) => { await s.fill(s.page.locator('#lines-0-description'), 'Design work'); await s.fill(s.page.locator('#lines-0-unitPrice'), '500'); }),
    { name: 'record a payment on an invoice', setup: async (b) => { const c = await b.mk('customer', { name: 'Paying Client', phone: '01055500122' }); const inv = await b.mk('invoice', { customerId: c, lines: [{ description: 'Design work', qty: 1, unitPrice: 50_000 }] }); const r = await b.call('patch', `/tenant/p/invoice/${inv}`, { status: 'issued' }); expect(r.status(), await r.text()).toBe(200); },
      run: async (s) => {
        await s.menu('/app/e/invoice'); await s.click(s.page.locator('tbody tr').first()); await s.page.waitForURL(/\/app\/e\/invoice\/[^/]+$/);
        await s.click(s.page.getByRole('button', { name: /ادفع المتبقي|Pay what is left/ })); await expect(s.page.getByText(/تم تسجيل الدفعة|Payment recorded/)).toBeVisible();
      } },
  ],
};

for (const [product, tasks] of Object.entries(TASKS)) {
  test(`${product}: steps of the daily tasks stay at or under the baseline`, async ({ browser }) => {
    test.setTimeout(420_000);
    const b = await business(browser, product);
    const metas = (await (await b.api.get('/api/v1/tenant/p-meta')).json()).data.entities as Meta[];
    const me = (await (await b.api.get('/api/v1/auth/me')).json()).data as { user: { id: string } };
    // every task starts like a new user's day: the default (essential) menu; the first-visit tour is seen once and is not part of a daily task
    await b.ctx.addInitScript((id) => { localStorage.removeItem('codela.menu'); localStorage.setItem(`codela-tour-${id}`, '1'); }, me.user.id);
    const page = await b.ctx.newPage(); const s = new Steps(page);
    for (const t of tasks) {
      await t.setup?.(b); // what the task works on (a patient, a supplier...) is made through the API and not counted
      await page.goto('/app');
      await page.locator('aside a[href="/app"]').first().waitFor();
      s.start(); await t.run(s, metas, b);
      const key = `${product}: ${t.name}`; measured[key] = { ...s.c };
      const ref = baseline[key];
      if (RECORD) continue;
      expect(ref, `${key} has a baseline (run once with DAILY_STEPS_RECORD=1)`).toBeTruthy();
      expect(s.c.clicks, `${key}: clicks`).toBeLessThanOrEqual(ref.clicks);
      expect(s.c.inputs, `${key}: inputs`).toBeLessThanOrEqual(ref.inputs);
      expect(s.c.navigations, `${key}: page changes`).toBeLessThanOrEqual(ref.navigations);
    }
    await b.ctx.close();
  });
}

test.afterAll(() => {
  if (!RECORD) return;
  // only ever lower a recorded count (or add a new task): a higher one would hide a regression
  const next: Record<string, Count> = { ...baseline };
  for (const [k, c] of Object.entries(measured)) { const r = baseline[k]; next[k] = r ? { clicks: Math.min(r.clicks, c.clicks), inputs: Math.min(r.inputs, c.inputs), navigations: Math.min(r.navigations, c.navigations) } : c; }
  writeFileSync(BASELINE_FILE, JSON.stringify(Object.fromEntries(Object.entries(next).sort(([a], [b]) => a.localeCompare(b))), null, 2) + '\n');
});
