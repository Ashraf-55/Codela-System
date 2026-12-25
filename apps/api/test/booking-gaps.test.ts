import { describe, it, expect, beforeEach } from 'vitest';
import request from 'supertest';
import { eq } from 'drizzle-orm';
import { notificationOutbox, records } from '@codela/db';
import { FIND_MAX_ROWS } from '../src/products/store';
import { setup, tenantClient, onTier, type TC } from './_helpers';
import { runQuery } from '@codela/db';
import { withTransaction } from '@codela/db';

// Salon gaps (plan 7.6): monthly memberships, segments + campaigns, suppliers / purchase orders / stock per branch, staff who see only their own
// schedule, online deposit that confirms the booking, and the calendar range filter.
let ctx: ReturnType<typeof setup>;
beforeEach(() => { ctx = setup(); });
const PW = 'Emp-Pass-1234!';
const salon = (slug = 'gap-a') => tenantClient(ctx.app, slug, 'booking');
const dayOffset = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
const nextWeekday = (weekday: number, min = 10) => { let n = min; while (new Date(`${dayOffset(n)}T00:00:00Z`).getUTCDay() !== weekday) n++; return dayOffset(n); };
const MON = nextWeekday(1);
async function seed(s: TC) {
  await onTier(ctx.db, s, 'professional'); // more than one branch: needs more than Starter's limit
  const branch = (await s.create('branch', { name: 'Maadi' })).body.data; const branch2 = (await s.create('branch', { name: 'Zamalek' })).body.data;
  const facial = (await s.create('service', { name: 'Facial', durationMin: 60, price: 30000 })).body.data;
  const nora = (await s.create('staff', { name: 'Nora', email: 'nora@gap.test', branchId: branch.id, skills: [{ serviceId: facial.id }] })).body.data;
  const omar = (await s.create('staff', { name: 'Omar', branchId: branch.id, skills: [{ serviceId: facial.id }] })).body.data;
  for (const st of [nora, omar]) await s.create('schedule', { staffId: st.id, weekday: 1, from: '09:00', to: '18:00' });
  const cust = (await s.create('customer', { name: 'Dina', phone: '01001112223', email: 'dina@x.test' })).body.data;
  const other = (await s.create('customer', { name: 'Mona', phone: '01005556667', acceptsMarketing: false })).body.data;
  return { branch, branch2, facial, nora, omar, cust, other };
}
const finish = async (s: TC, id: string) => { for (const st of ['confirmed', 'arrived', 'in_progress', 'completed']) expect((await s.patch('appointment', id, { status: st })).status).toBe(200); };

describe('memberships', () => {
  it('a membership covers whole months and takes its discount off every visit in them; overlapping ones are refused', async () => {
    const s = await salon(); const x = await seed(s);
    const plan = (await s.create('membershipPlan', { name: 'Gold', monthlyPrice: 50000, discountBp: 2000 })).body.data;
    const m = (await s.create('membership', { customerId: x.cust.id, planId: plan.id, startDate: dayOffset(0), months: 3, paidAmount: 150000 })).body.data;
    expect(m.data).toMatchObject({ price: 150000, discountBp: 2000, status: 'active' }); expect(m.data.endDate > dayOffset(85)).toBe(true);
    expect((await s.create('membership', { customerId: x.cust.id, planId: plan.id, startDate: dayOffset(30) })).body.error.code).toBe('MEMBERSHIP_OVERLAP');
    expect((await s.create('membership', { customerId: x.cust.id, planId: plan.id, paidAmount: 999999 })).status).toBe(409); // more than the price
    expect((await s.patch('membership', m.id, { months: 1 })).status).toBe(409); // a sale is never edited
    const a = (await s.create('appointment', { customerId: x.cust.id, serviceId: x.facial.id, staffId: x.nora.id, date: MON, startTime: '10:00' })).body.data;
    expect(a.data).toMatchObject({ grossPrice: 30000, memberDiscount: 6000, discount: 6000, price: 24000, membershipId: m.id });
    const b = (await s.create('appointment', { customerId: x.other.id, serviceId: x.facial.id, staffId: x.omar.id, date: MON, startTime: '10:00' })).body.data;
    expect(b.data).toMatchObject({ price: 30000, discount: 0 }); // not a member
    expect((await s.patch('membership', m.id, { status: 'cancelled' })).status).toBe(200);
    const c = (await s.create('appointment', { customerId: x.cust.id, serviceId: x.facial.id, staffId: x.nora.id, date: MON, startTime: '12:00' })).body.data; expect(c.data.price).toBe(30000);
  });
});

describe('segments and campaigns', () => {
  it('a segment picks customers by visits and spend; a campaign goes through the outbox to those who accept offers, once', async () => {
    const s = await salon(); const x = await seed(s);
    const a = (await s.create('appointment', { customerId: x.cust.id, serviceId: x.facial.id, staffId: x.nora.id, date: MON, startTime: '10:00' })).body.data; await finish(s, a.id);
    const b = (await s.create('appointment', { customerId: x.other.id, serviceId: x.facial.id, staffId: x.omar.id, date: MON, startTime: '10:00' })).body.data; await finish(s, b.id);
    await s.create('customer', { name: 'New', phone: '01009998887' }); // never visited
    const seg = (await s.create('customerSegment', { name: 'Visited once', minVisits: 1 })).body.data;
    const prev = (await s.agent.get(`/api/v1/tenant/booking/segments/${seg.id}/customers`)).body.data;
    expect(prev).toMatchObject({ count: 2, reachable: 1, withPhone: 1 }); expect(prev.rows.map((r: { name: string }) => r.name).sort()).toEqual(['Dina', 'Mona']);
    const big = (await s.create('customerSegment', { name: 'Big', minSpend: 40000 })).body.data;
    expect((await s.agent.get(`/api/v1/tenant/booking/segments/${big.id}/customers`)).body.data.count).toBe(0);
    await s.create('coupon', { code: 'back20', kind: 'percent', bp: 2000 });
    expect((await s.create('campaign', { name: 'X', segmentId: seg.id, message: 'Hi', couponCode: 'NOPE' })).status).toBe(400);
    const cp = (await s.create('campaign', { name: 'Come back', segmentId: seg.id, channel: 'email', message: 'خصم 20% هذا الأسبوع', couponCode: 'back20' })).body.data;
    expect(cp.data.couponCode).toBe('BACK20');
    expect((await s.patch('campaign', cp.id, { status: 'sent' })).status).toBe(200);
    const sent = (await s.get('campaign', cp.id)).body.data.data; expect(sent).toMatchObject({ sentCount: 1, skippedCount: 1 }); expect(sent.sentAt).toBeTruthy();
    const out = (await ctx.db.select().from(notificationOutbox).where(eq(notificationOutbox.tenantId, s.tenantId))).filter((o) => o.template === 'campaign');
    expect(out).toHaveLength(1); expect(out[0].toAddr).toBe('dina@x.test'); expect(JSON.stringify(out[0].payload)).toContain('BACK20');
    expect((await s.patch('campaign', cp.id, { message: 'changed' })).status).toBe(409); // a sent campaign is final
  });
});

describe('segments for a salon with a large customer base (P0-5)', () => {
  it('previews and sends to segments correctly when there are more customers than a hook may load at once', async () => {
    const s = await salon(); const x = await seed(s);
    const a = (await s.create('appointment', { customerId: x.cust.id, serviceId: x.facial.id, staffId: x.nora.id, date: MON, startTime: '10:00' })).body.data; await finish(s, a.id);
    const n = FIND_MAX_ROWS + 50; // customers who never visited (imported from an old system), some of them with a phone
    await withTransaction(ctx.db, async () => { for (let i = 0; i < n; i++) (await runQuery(ctx.db.insert(records).values({ tenantId: s.tenantId, entityType: 'customer', code: `IMP-${i}`, data: { name: `Imported ${i}`, ...(i % 2 ? { phone: `0100${String(i).padStart(7, '0')}` } : {}) } }))); });
    const plan = (await s.create('membershipPlan', { name: 'Gold', monthlyPrice: 50000, discountBp: 1000 })).body.data; await s.create('membership', { customerId: x.other.id, planId: plan.id, startDate: dayOffset(0), months: 1, paidAmount: 50000 });
    const preview = async (data: object) => { const c = await s.create('customerSegment', { name: `S${Math.random()}`, ...data }); expect(c.status, JSON.stringify(c.body)).toBe(201); const seg = c.body.data; const t0 = performance.now(); const r = await s.agent.get(`/api/v1/tenant/booking/segments/${seg.id}/customers`); return { seg, r, ms: performance.now() - t0 }; };
    const loyal = await preview({ minVisits: 1 }); expect(loyal.r.status, JSON.stringify(loyal.r.body)).toBe(200); expect(loyal.r.body.data).toMatchObject({ count: 1 }); expect(loyal.r.body.data.rows[0].name).toBe('Dina');
    const away = await preview({ notVisitedForDays: 30 }); expect(away.r.body.data).toMatchObject({ count: n + 1, reachable: n, withPhone: Math.floor(n / 2) }); expect(away.r.body.data.rows).toHaveLength(200); expect(away.ms).toBeLessThan(3000); // Mona opted out
    expect((await preview({ membership: 'members' })).r.body.data).toMatchObject({ count: 1, rows: [{ name: 'Mona' }] });
    expect((await preview({ membership: 'non_members' })).r.body.data.count).toBe(n + 1);
    const cp = (await s.create('campaign', { name: 'Back', segmentId: away.seg.id, channel: 'sms', message: 'Hi' })).body.data;
    const t0 = performance.now(); const sent = await s.patch('campaign', cp.id, { status: 'sent' }); expect(sent.status, JSON.stringify(sent.body)).toBe(200); expect(performance.now() - t0).toBeLessThan(3000);
    expect((await s.get('campaign', cp.id)).body.data.data).toMatchObject({ sentCount: Math.floor(n / 2), skippedCount: n + 1 - Math.floor(n / 2) });
  });
});

describe('suppliers, purchases and stock per branch', () => {
  it('receiving a purchase brings stock into its branch at an average cost; transfers move it; a branch cannot give more than it has', async () => {
    const s = await salon(); const x = await seed(s);
    const oil = (await s.create('product', { name: 'Argan oil', cost: 1000 })).body.data;
    const sup = (await s.create('supplier', { name: 'Beauty Supply' })).body.data;
    expect((await s.create('purchaseOrder', { supplierId: sup.id, branchId: x.branch.id, lines: [] })).status).toBe(400);
    const po = (await s.create('purchaseOrder', { supplierId: sup.id, branchId: x.branch.id, lines: [{ productId: oil.id, qty: 10, unitCost: 2000 }] })).body.data; expect(po.data.total).toBe(20000);
    expect((await s.patch('purchaseOrder', po.id, { status: 'received' })).status).toBe(409); // must be ordered first
    await s.patch('purchaseOrder', po.id, { status: 'ordered' });
    expect((await s.patch('purchaseOrder', po.id, { lines: [{ productId: oil.id, qty: 99, unitCost: 1 }] })).status).toBe(409);
    expect((await s.patch('purchaseOrder', po.id, { status: 'received' })).status).toBe(200);
    expect((await s.get('product', oil.id)).body.data.data).toMatchObject({ stock: 10, cost: 2000 });
    const mv = (await s.list('stockMovement', `?purchaseOrderId=${po.id}`)).body.data; expect(mv).toHaveLength(1); expect(mv[0].data.branchId).toBe(x.branch.id);
    expect((await s.create('stockMovement', { productId: oil.id, type: 'out', qty: 1, branchId: x.branch2.id })).body.error.code).toBe('INSUFFICIENT_STOCK');
    const tr = await s.post('/api/v1/tenant/booking/stock/transfer', { productId: oil.id, fromBranchId: x.branch.id, toBranchId: x.branch2.id, qty: 4 }); expect(tr.status).toBe(201);
    expect((await s.post('/api/v1/tenant/booking/stock/transfer', { productId: oil.id, fromBranchId: x.branch2.id, toBranchId: x.branch.id, qty: 5 })).status).toBe(409);
    const st = (await s.agent.get('/api/v1/tenant/booking/stock')).body.data.products.find((p: { id: string }) => p.id === oil.id);
    expect(st).toMatchObject({ total: 10, byBranch: { [x.branch.id]: 6, [x.branch2.id]: 4 } });
  });
});

describe('staff see only their own schedule', () => {
  it('a service staff login sees and works only its own bookings, schedule and time off', async () => {
    const s = await salon(); const x = await seed(s);
    const mine = (await s.create('appointment', { customerId: x.cust.id, serviceId: x.facial.id, staffId: x.nora.id, date: MON, startTime: '10:00' })).body.data;
    const theirs = (await s.create('appointment', { customerId: x.other.id, serviceId: x.facial.id, staffId: x.omar.id, date: MON, startTime: '10:00' })).body.data;
    await s.create('timeOff', { staffId: x.omar.id, fromDate: dayOffset(40), toDate: dayOffset(41) });
    expect((await s.post('/api/v1/tenant/employees', { name: 'Nora', email: 'nora@gap.test', password: PW, role: 'service_staff' })).status).toBe(201);
    const ag = request.agent(ctx.app); const l = await ag.post('/api/v1/auth/login').send({ email: 'nora@gap.test', password: PW }); const csrf = l.body.data.csrfToken as string;
    const list = (await ag.get('/api/v1/tenant/p/appointment')).body.data as { id: string }[]; expect(list.map((r) => r.id)).toEqual([mine.id]);
    expect((await ag.get(`/api/v1/tenant/p/appointment/${theirs.id}`)).status).toBe(404);
    expect((await ag.patch(`/api/v1/tenant/p/appointment/${theirs.id}`).set('x-csrf-token', csrf).send({ status: 'confirmed' })).status).toBe(404);
    expect((await ag.patch(`/api/v1/tenant/p/appointment/${mine.id}`).set('x-csrf-token', csrf).send({ status: 'confirmed' })).status).toBe(200);
    expect(((await ag.get('/api/v1/tenant/p/schedule')).body.data as { data: { staffId: string } }[]).every((r) => r.data.staffId === x.nora.id)).toBe(true);
    expect((await ag.get('/api/v1/tenant/p/timeOff')).body.data).toHaveLength(0);
  });
});

describe('online deposit and the calendar range', () => {
  it('an approved online deposit confirms the pending booking by itself', async () => {
    const s = await salon(); const x = await seed(s); await s.create('bookingRule', { name: 'Deposit', depositType: 'percent', depositBp: 5000 });
    await s.create('paymentAccount', { method: 'instapay', handle: 'salon@instapay' });
    const a = (await s.create('appointment', { customerId: x.cust.id, serviceId: x.facial.id, staffId: x.nora.id, date: MON, startTime: '10:00' })).body.data; expect(a.data.depositDue).toBe(15000);
    const sub = await request(ctx.app).post('/api/v1/public/actions/submitPayment').set('Host', 'gap-a.codela.test').send({ code: a.code, phone: '01001112223', method: 'instapay', amount: 15000, reference: 'IP-777' });
    expect(sub.status).toBe(201); expect((await s.get('appointment', a.id)).body.data.data.status).toBe('pending');
    const req = (await s.list('paymentRequest')).body.data[0]; expect((await s.patch('paymentRequest', req.id, { status: 'approved' })).status).toBe(200);
    expect((await s.get('appointment', a.id)).body.data.data).toMatchObject({ status: 'confirmed', paidAmount: 15000, paymentStatus: 'partial' });
  });
  it('lists bookings for a date range only', async () => {
    const s = await salon(); const x = await seed(s); const MON2 = nextWeekday(1, 20);
    await s.create('appointment', { customerId: x.cust.id, serviceId: x.facial.id, staffId: x.nora.id, date: MON, startTime: '10:00' });
    await s.create('appointment', { customerId: x.cust.id, serviceId: x.facial.id, staffId: x.nora.id, date: MON2, startTime: '10:00' });
    expect((await s.list('appointment', `?date_from=${MON}&date_to=${MON}`)).body.data).toHaveLength(1);
  });
});
