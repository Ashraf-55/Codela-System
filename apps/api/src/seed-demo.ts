import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { createDb, seedPlatform } from '@codela/db';
import { createApp } from './app';
import { databaseFile, loadEnv } from './env';

// LOCAL DEMO DATA ONLY.   npm run seed:demo
// Never runs with NODE_ENV=production (plan rule 9). Creates one demo business per product (demo-<product>) with a few Arabic records.
// Safe to re-run: existing demo businesses are skipped. Login: demo-<product>@demo.local / DEMO_PASSWORD (default below, local use only).
loadEnv();
if (process.env.NODE_ENV === 'production') { console.error('[seed:demo] refused: NODE_ENV=production. Demo data is never created in production.'); process.exit(1); }
const PASSWORD = process.env.DEMO_PASSWORD ?? 'Demo-Pass-2026!';
const PRODUCTS = ['medical', 'realestate', 'ecommerce', 'restaurant', 'automotive', 'learning', 'construction', 'booking', 'fleet', 'business'];
const NAMES: Record<string, string> = { medical: 'عيادة النور (تجريبي)', realestate: 'عقارات الأمل (تجريبي)', ecommerce: 'متجر الزهور (تجريبي)', restaurant: 'مطعم الشام (تجريبي)', automotive: 'مركز الصيانة (تجريبي)', learning: 'أكاديمية المستقبل (تجريبي)', construction: 'مقاولات البناء (تجريبي)', booking: 'صالون الجمال (تجريبي)', fleet: 'شحن السريع (تجريبي)', business: 'شركة الأعمال (تجريبي)' };
const SAMPLES: Record<string, [string, object][]> = {
  medical: [['specialty', { name: 'باطنة' }], ['patient', { name: 'أحمد علي', phone: '01112223334', gender: 'male', birthDate: '1990-05-01' }], ['patient', { name: 'منى سعيد', phone: '01009998887', gender: 'female', birthDate: '1995-02-10' }],
    ['doctor', { name: 'د. هاني', consultationFee: 30000 }], ['noteTemplate', { name: 'باطنة (Internal medicine)', kind: 'internal', sections: [{ title: 'الشكوى' }, { title: 'الفحص الإكلينيكي' }, { title: 'الخطة والعلاج' }] }],
    ['appointmentType', { name: 'كشف جديد', color: '#1a9e8f', durationMin: 30, price: 30000 }], ['appointmentType', { name: 'متابعة', color: '#e0a800', durationMin: 15, price: 15000 }],
    ['insuranceCompany', { name: 'مصر للتأمين (تجريبي)', coverageBp: 8000 }], ['service', { name: 'حشو (تجريبي)', price: 45000, durationMin: 45 }]],
  realestate: [['propertyType', { name: 'شقة' }], ['location', { name: 'التجمع الخامس', city: 'القاهرة' }]],
};

async function main() {
  const db = createDb(databaseFile()); seedPlatform(db);
  const app = createApp({ db, secureCookies: false, authRateLimitMax: 10_000, publicFormRateLimitMax: 10_000, rootDomain: process.env.ROOT_DOMAIN ?? 'localhost' });
  const rows: string[] = [];
  for (const p of PRODUCTS) {
    const slug = `demo-${p}`; const agent = request.agent(app);
    const r = await agent.post('/api/v1/auth/register-business').send({ businessName: NAMES[p], slug, productSlug: p, name: 'مدير تجريبي', email: `${slug}@demo.local`, password: PASSWORD });
    if (r.status !== 201) { rows.push(`${p}: skipped (${r.status} ${r.body?.error?.message ?? ''})`); continue; }
    const csrf = r.body.data.csrfToken as string; let ok = 0, bad = 0;
    for (const [entity, body] of SAMPLES[p] ?? []) { const c = await agent.post(`/api/v1/tenant/p/${entity}`).set('x-csrf-token', csrf).send(body); if (c.status === 201) ok++; else { bad++; console.error(`[seed:demo] ${p}.${entity} failed: ${c.status} ${c.body?.error?.message}`); } }
    if (p === 'business') { // a project with stages, tasks, cost and a deliverable, and an employee login that sees only their own tasks
      const mk = async (entity: string, body: object) => (await agent.post(`/api/v1/tenant/p/${entity}`).set('x-csrf-token', csrf).send(body)).body.data?.id as string;
      const cust = await mk('customer', { name: 'شركة النور (تجريبي)', phone: '01012345678' }); const mona = await mk('employee', { name: 'منى (مدير المشروع)', email: 'mona@demo.local' }); const emp = await mk('employee', { name: 'موظف تجريبي', email: 'emp@demo.local' });
      await agent.post('/api/v1/tenant/employees').set('x-csrf-token', csrf).send({ name: 'موظف تجريبي', email: 'emp@demo.local', password: PASSWORD, role: 'employee' });
      const pj = await mk('project', { name: 'موقع شركة النور', customerId: cust, managerId: mona, status: 'active', budget: 5000000, startDate: new Date().toISOString().slice(0, 10) });
      const d1 = await mk('projectStage', { projectId: pj, name: 'التصميم', position: 1, status: 'doing' }); const d2 = await mk('projectStage', { projectId: pj, name: 'البرمجة', position: 2 });
      const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
      for (const t of [{ title: 'تصميم الصفحة الرئيسية', stageId: d1, assigneeId: emp, status: 'doing', dueDate: day(2) }, { title: 'اعتماد الألوان مع العميل', stageId: d1, assigneeId: mona, status: 'review', dueDate: day(1) }, { title: 'تحليل المتطلبات', stageId: d1, assigneeId: mona, status: 'done', dueDate: day(-3) },
        { title: 'بناء لوحة التحكم', stageId: d2, assigneeId: emp, dueDate: day(10), priority: 'high' }, { title: 'ربط الدفع', stageId: d2, assigneeId: mona, dueDate: day(14) }]) await mk('task', { projectId: pj, ...t });
      await mk('task', { title: 'مهمة بدون مشروع', assigneeId: mona, dueDate: day(5) }); await mk('projectMember', { projectId: pj, employeeId: emp, role: 'مصمم' }); await mk('projectCost', { projectId: pj, category: 'freelancer', amount: 800000, note: 'مصور' }); await mk('deliverable', { projectId: pj, stageId: d1, title: 'مسودة التصميم', status: 'submitted' });
      const till = await mk('cashAccount', { name: 'الخزينة الرئيسية', kind: 'cash', openingBalance: 1000000 }); await mk('cashAccount', { name: 'البنك الأهلي', kind: 'bank', openingBalance: 5000000 });
      await mk('expense', { category: 'rent', amount: 300000, date: new Date().toISOString().slice(0, 10), cashAccountId: till, vendor: 'إيجار المكتب' });
      const inv = await mk('invoice', { customerId: cust, projectId: pj, taxBp: 1400, lines: [{ description: 'دفعة مقدمة — تصميم الموقع', unitPrice: 2000000, qty: 1 }] });
      await agent.patch(`/api/v1/tenant/p/invoice/${inv}`).set('x-csrf-token', csrf).send({ status: 'issued' }); await mk('payment', { invoiceId: inv, amount: 1000000, method: 'transfer' });
      rows.push('business: demo project + employee login emp@demo.local');
    }
    rows.push(`${p}: created ${slug} (${ok} sample records${bad ? `, ${bad} failed` : ''})`);
  }
  // --bulk=12000 : adds that many patients to demo-medical straight into the tables, to see long lists, "10,000+" and fast search on your own machine
  const bulk = Number(process.argv.find((x) => x.startsWith('--bulk='))?.split('=')[1] ?? 0);
  if (bulk > 0) {
    const raw = db.$client; const t = (raw.prepare("select id from tenants where slug = 'demo-medical'").get() as { id: string } | undefined)?.id;
    if (!t) rows.push('bulk: demo-medical not found'); else {
      raw.exec("update plans set limits = json_set(limits, '$.maxRecords', 5000000)"); // local demo database only
      const first = ['محمد', 'أحمد', 'علي', 'عمر', 'خالد', 'منى', 'سارة', 'نور'], last = ['سالم', 'حسين', 'منصور', 'جابر', 'نصار', 'فؤاد', 'رمضان', 'عثمان'];
      const insR = raw.prepare('insert into records (id, tenant_id, entity_type, code, unique_key, data, created_by, created_at) values (?,?,?,?,null,?,null,?)');
      const insS = raw.prepare('insert into search_index (id, tenant_id, entity_type, entity_id, title, subtitle, keywords, permission_key) values (?,?,?,?,?,?,?,?)');
      raw.transaction(() => { for (let i = 0; i < bulk; i++) { const id = randomUUID(); const name = `${first[i % 8]} ${last[(i >> 3) % 8]} ${i + 1}`; const code = `PT-B${i + 1}`;
        insR.run(id, t, 'patient', code, JSON.stringify({ name, phone: `0102${String(1000000 + i)}`, gender: i % 2 ? 'male' : 'female', birthDate: '1990-05-01' }), new Date(Date.UTC(2025, 0, 1) + i * 60000).toISOString());
        insS.run(randomUUID(), t, 'patient', id, name, code, `${name} ${code}`.toLowerCase(), 'patients.read'); } })();
      rows.push(`bulk: ${bulk} patients added to demo-medical`);
    }
  }
  console.log(rows.join('\n')); console.log(`\nLocal logins: demo-<product>@demo.local / ${process.env.DEMO_PASSWORD ? '(your DEMO_PASSWORD)' : PASSWORD}`);
}
main().catch((e) => { console.error('[seed:demo] failed:', (e as Error).message); process.exit(1); });
