import { describe, it, expect, beforeEach } from 'vitest';
import request from 'supertest';
import { setup, tenantClient, type TC } from './_helpers';

// Phase 3, batch 2 (plan 7.6): products + stock consumed by services, repeating bookings, job roles.
let ctx: ReturnType<typeof setup>;
beforeEach(() => { ctx = setup(); });
const salon = (slug = 'alpha') => tenantClient(ctx.app, slug, 'booking');
const dayOffset = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
const weekdayOf = (d: string) => new Date(`${d}T00:00:00Z`).getUTCDay();
const nextWeekday = (weekday: number, min = 10) => { let n = min; while (weekdayOf(dayOffset(n)) !== weekday) n++; return dayOffset(n); };
const MON = nextWeekday(1);
const plusDays = (d: string, n: number) => { const t = new Date(`${d}T00:00:00Z`); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };
const PW = 'Emp-Pass-1234!';

async function seed(s: TC, usage?: (p: { id: string }) => { productId: string; qty: number }[]) {
  const branch = (await s.create('branch', { name: 'Maadi', address: '9 Rd', phone: '01001234567' })).body.data;
  const dye = (await s.create('product', { name: 'Hair dye', sku: 'DYE-1', unit: 'tube', cost: 4000, price: 9000 })).body.data;
  const cut = (await s.create('service', { name: 'Haircut', durationMin: 60, price: 20000 })).body.data;
  const color = (await s.create('service', { name: 'Color', durationMin: 120, price: 50000, usage: usage ? usage(dye) : [{ productId: dye.id, qty: 2 }] })).body.data;
  const nora = (await s.create('staff', { name: 'Nora', branchId: branch.id, skills: [{ serviceId: cut.id }, { serviceId: color.id }] })).body.data;
  await s.create('schedule', { staffId: nora.id, weekday: 1, from: '09:00', to: '18:00' });
  const cust = (await s.create('customer', { name: 'Dina', phone: '01001112223' })).body.data;
  return { branch, dye, cut, color, nora, cust };
}
const bk = (x: Awaited<ReturnType<typeof seed>>, over: object = {}) => ({ customerId: x.cust.id, serviceId: x.color.id, staffId: x.nora.id, date: MON, startTime: '09:00', ...over });
const finish = async (s: TC, id: string) => { for (const st of ['confirmed', 'arrived', 'in_progress', 'completed']) expect((await s.patch('appointment', id, { status: st })).status).toBe(200); };
const stockOf = async (s: TC, id: string) => (await s.get('product', id)).body.data.data.stock;

describe('products and the stock ledger', () => {
  it('stock only moves through movements; withdrawals beyond stock are refused; movements are permanent', async () => {
    const s = await salon(); const x = await seed(s);
    expect(await stockOf(s, x.dye.id)).toBe(0);
    expect((await s.patch('product', x.dye.id, { stock: 99 })).status).toBe(400); expect(await stockOf(s, x.dye.id)).toBe(0); // stock cannot be typed in
    expect((await s.create('stockMovement', { productId: x.dye.id, type: 'in', qty: 10, reason: 'Purchase' })).status).toBe(201); expect(await stockOf(s, x.dye.id)).toBe(10);
    expect((await s.create('stockMovement', { productId: x.dye.id, type: 'out', qty: 11 })).body.error.code).toBe('INSUFFICIENT_STOCK');
    const out = await s.create('stockMovement', { productId: x.dye.id, type: 'adjust_down', qty: 3 }); expect(out.status).toBe(201); expect(await stockOf(s, x.dye.id)).toBe(7);
    expect(out.body.data.data.unitCost).toBe(4000);
    expect((await s.patch('stockMovement', out.body.data.id, { qty: 1 })).status).not.toBe(200);
    expect((await s.del('stockMovement', out.body.data.id)).status).not.toBe(204);
    expect((await s.create('stockMovement', { productId: x.dye.id, type: 'consume', qty: 1 })).status).toBe(400); // only visits consume
  });
});

describe('services consume products when a visit is completed', () => {
  it('takes the products out once, at that day\'s cost, and only when the visit is completed', async () => {
    const s = await salon(); const x = await seed(s);
    await s.create('stockMovement', { productId: x.dye.id, type: 'in', qty: 10 });
    const a = (await s.create('appointment', bk(x))).body.data;
    for (const st of ['confirmed', 'arrived', 'in_progress']) await s.patch('appointment', a.id, { status: st });
    expect(await stockOf(s, x.dye.id)).toBe(10); // nothing yet
    await s.patch('appointment', a.id, { status: 'completed' });
    expect(await stockOf(s, x.dye.id)).toBe(8);
    const mv = (await s.list('stockMovement')).body.data.filter((m: { data: { type: string } }) => m.data.type === 'consume');
    expect(mv).toHaveLength(1); expect(mv[0].data).toMatchObject({ productId: x.dye.id, qty: 2, unitCost: 4000, appointmentId: a.id });
    await s.patch('product', x.dye.id, { cost: 9999 }); // a later price change never rewrites history
    expect((await s.list('stockMovement')).body.data.find((m: { data: { type: string } }) => m.data.type === 'consume').data.unitCost).toBe(4000);
    expect(await s.report('productUsage')).toEqual([{ key: x.dye.id, value: 2 }]);
  });
  it('adds up several services of one visit, ignores cancelled visits, and never blocks completion when stock is short', async () => {
    const s = await salon(); const x = await seed(s);
    const gel = (await s.create('product', { name: 'Gel', cost: 100 })).body.data;
    const cut2 = (await s.create('service', { name: 'Style', durationMin: 30, price: 10000, usage: [{ productId: x.dye.id, qty: 1 }, { productId: gel.id, qty: 3 }] })).body.data;
    await s.patch('staff', x.nora.id, { skills: [{ serviceId: x.cut.id }, { serviceId: x.color.id }, { serviceId: cut2.id }] });
    const c = (await s.create('appointment', bk(x, { startTime: '14:00' }))).body.data; await s.patch('appointment', c.id, { status: 'cancelled' });
    expect(await stockOf(s, x.dye.id)).toBe(0);
    const a = (await s.create('appointment', bk(x, { extraServices: [{ serviceId: cut2.id }] }))).body.data; await finish(s, a.id); // stock is 0: still completes
    expect(await stockOf(s, x.dye.id)).toBe(-3); expect(await stockOf(s, gel.id)).toBe(-3); // dye 2 + 1, gel 3
    const plain = (await s.create('appointment', bk(x, { serviceId: x.cut.id, startTime: '16:00' }))).body.data; await finish(s, plain.id);
    expect(await stockOf(s, x.dye.id)).toBe(-3); // a service with no usage takes nothing
  });
});

describe('repeating bookings', () => {
  it('books every occurrence together, linked to one series', async () => {
    const s = await salon(); const x = await seed(s);
    const a = (await s.create('appointment', bk(x, { serviceId: x.cut.id, repeatEveryDays: 7, repeatCount: 3 }))).body.data;
    const all = (await s.list('appointment')).body.data as { id: string; data: { date: string; startTime: string; seriesId?: string } }[];
    expect(all).toHaveLength(4);
    expect(all.map((r) => r.data.date).sort()).toEqual([0, 7, 14, 21].map((n) => plusDays(MON, n)));
    expect(new Set(all.map((r) => r.data.seriesId))).toEqual(new Set([a.id]));
    expect(all.every((r) => r.data.startTime === '09:00')).toBe(true);
  });
  it('is all or nothing: one unavailable date cancels the whole series with a clear message', async () => {
    const s = await salon(); const x = await seed(s);
        await s.create('appointment', bk(x, { serviceId: x.cut.id, date: plusDays(MON, 14) })); // Nora is taken on the 3rd Monday
    const r = await s.create('appointment', bk(x, { serviceId: x.cut.id, repeatEveryDays: 7, repeatCount: 3 }));
    expect(r.status).toBe(409); expect(r.body.error.code).toBe('SERIES_CONFLICT');
    expect((await s.list('appointment')).body.data).toHaveLength(1); // only the pre-existing one
  });
  it('limits the series length', async () => {
    const s = await salon(); const x = await seed(s);
    expect((await s.create('appointment', bk(x, { repeatEveryDays: 7, repeatCount: 13 }))).status).toBe(400);
  });
});

describe('job roles', () => {
  async function staffAs(owner: TC, role: string) {
    const email = `${role}@${owner.tenantId.slice(0, 6)}.test`; expect((await owner.post('/api/v1/tenant/employees', { name: role, email, password: PW, role })).status).toBe(201);
    const a = request.agent(ctx.app); const l = await a.post('/api/v1/auth/login').send({ email, password: PW }); const csrf = l.body.data.csrfToken as string;
    const base = '/api/v1/tenant/p';
    return { get: (e: string) => a.get(`${base}/${e}`).then((r) => r.status), create: (e: string, b: object) => a.post(`${base}/${e}`).set('x-csrf-token', csrf).send(b).then((r) => r.status),
      patch: (e: string, id: string, b: object) => a.patch(`${base}/${e}/${id}`).set('x-csrf-token', csrf).send(b).then((r) => r.status) };
  }
  it('lists the salon job roles', async () => {
    const s = await salon(); const names = (await s.agent.get('/api/v1/tenant/roles')).body.data.map((r: { name: string }) => r.name);
    for (const r of ['branch_manager', 'receptionist', 'service_staff', 'accountant', 'auditor']) expect(names).toContain(r);
  });
  it('the receptionist books and takes payments but cannot see commissions, rules or stock', async () => {
    const s = await salon(); const x = await seed(s); const r = await staffAs(s, 'receptionist');
    expect(await r.create('appointment', bk(x, { serviceId: x.cut.id }))).toBe(201);
    expect(await r.get('payment')).toBe(200);
    for (const e of ['staffCommission', 'commissionRule', 'bookingRule', 'stockMovement']) expect(await r.get(e)).toBe(403);
    expect(await r.create('room', { name: 'X' })).toBe(403);
  });
  it('service staff update the visit but cannot create bookings or see payments (only their own commissions); the accountant sees money but cannot book', async () => {
    const s = await salon(); const x = await seed(s); const a = (await s.create('appointment', bk(x, { serviceId: x.cut.id }))).body.data;
    await s.patch('staff', x.nora.id, { email: `service_staff@${s.tenantId.slice(0, 6)}.test` }); // the login is Nora's: staff work only their own bookings
    const st = await staffAs(s, 'service_staff');
    expect(await st.get('appointment')).toBe(200); expect(await st.patch('appointment', a.id, { status: 'confirmed' })).toBe(200);
    expect(await st.create('appointment', bk(x, { serviceId: x.cut.id, startTime: '12:00' }))).toBe(403); expect(await st.get('payment')).toBe(403); expect(await st.get('staffCommission')).toBe(200); // their own commissions only (own rows)
    const ac = await staffAs(s, 'accountant');
    expect(await ac.get('payment')).toBe(200); expect(await ac.get('staffCommission')).toBe(200); expect(await ac.get('stockMovement')).toBe(200);
    expect(await ac.create('appointment', bk(x, { serviceId: x.cut.id, startTime: '13:00' }))).toBe(403);
  });
  it('the auditor can read everything and change nothing', async () => {
    const s = await salon(); const x = await seed(s); const a = (await s.create('appointment', bk(x, { serviceId: x.cut.id }))).body.data; const au = await staffAs(s, 'auditor');
    for (const e of ['appointment', 'payment', 'staffCommission', 'bookingRule', 'stockMovement', 'product']) expect(await au.get(e)).toBe(200);
    expect(await au.patch('appointment', a.id, { status: 'confirmed' })).toBe(403); expect(await au.create('product', { name: 'Z' })).toBe(403);
  });
});
