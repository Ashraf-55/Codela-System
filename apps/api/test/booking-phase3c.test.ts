import { describe, it, expect, beforeEach } from 'vitest';
import request from 'supertest';
import { setup, tenantClient, type TC } from './_helpers';

// Phase 3, batch 3 (plan 7.6): session packages, coupons, loyalty points, customer history.
let ctx: ReturnType<typeof setup>;
beforeEach(() => { ctx = setup(); });
const salon = (slug = 'alpha') => tenantClient(ctx.app, slug, 'booking');
const host = (slug = 'alpha') => `${slug}.codela.test`;
const dayOffset = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
const weekdayOf = (d: string) => new Date(`${d}T00:00:00Z`).getUTCDay();
const nextWeekday = (weekday: number, min = 10) => { let n = min; while (weekdayOf(dayOffset(n)) !== weekday) n++; return dayOffset(n); };
const MON = nextWeekday(1);
const pub = { get: (path: string, h = host()) => request(ctx.app).get(`/api/v1/public/actions/${path}`).set('Host', h), post: (a: string, b: object, h = host()) => request(ctx.app).post(`/api/v1/public/actions/${a}`).set('Host', h).send(b) };

async function seed(s: TC) {
  const branch = (await s.create('branch', { name: 'Maadi', address: '9 Rd', phone: '01001234567' })).body.data;
  const facial = (await s.create('service', { name: 'Facial', durationMin: 60, price: 30000 })).body.data;
  const mask = (await s.create('service', { name: 'Mask', durationMin: 15, price: 10000 })).body.data;
  const nora = (await s.create('staff', { name: 'Nora', branchId: branch.id, skills: [{ serviceId: facial.id }, { serviceId: mask.id }] })).body.data;
  await s.create('schedule', { staffId: nora.id, weekday: 1, from: '09:00', to: '18:00' });
  const cust = (await s.create('customer', { name: 'Dina', phone: '01001112223' })).body.data;
  const other = (await s.create('customer', { name: 'Mona', phone: '01005556667' })).body.data;
  return { branch, facial, mask, nora, cust, other };
}
const bk = (x: Awaited<ReturnType<typeof seed>>, over: object = {}) => ({ customerId: x.cust.id, serviceId: x.facial.id, staffId: x.nora.id, date: MON, startTime: '09:00', ...over });
const finish = async (s: TC, id: string) => { for (const st of ['confirmed', 'arrived', 'in_progress', 'completed']) expect((await s.patch('appointment', id, { status: st })).status).toBe(200); };
const rec = async (s: TC, e: string, id: string) => (await s.get(e, id)).body.data.data;

describe('session packages', () => {
  it('a sale snapshots the package; a visit reserves a session, completion uses it, and the visit costs nothing', async () => {
    const s = await salon(); const x = await seed(s);
    const pkg = (await s.create('servicePackage', { name: '3 facials', serviceId: x.facial.id, sessions: 3, price: 75000, validDays: 90 })).body.data;
    const sold = (await s.create('customerPackage', { customerId: x.cust.id, packageId: pkg.id, paidAmount: 75000 })).body.data;
    expect(sold.data).toMatchObject({ sessions: 3, remaining: 3, price: 75000, serviceId: x.facial.id, status: 'active' });
    expect(sold.data.expiresOn).toBe(dayOffset(90));
    await s.patch('servicePackage', pkg.id, { price: 1 }); expect((await rec(s, 'customerPackage', sold.id)).price).toBe(75000); // later price change never rewrites a sale
    const a = (await s.create('appointment', bk(x, { customerPackageId: sold.id }))).body.data;
    expect(a.data).toMatchObject({ grossPrice: 30000, discount: 30000, price: 0, paymentStatus: 'paid' });
    expect((await s.create('payment', { appointmentId: a.id, amount: 100, method: 'cash' })).body.error.code).toBe('NOT_PAYABLE');
    expect((await rec(s, 'customerPackage', sold.id)).remaining).toBe(3); // reserved, not yet used
    await finish(s, a.id);
    expect(await rec(s, 'customerPackage', sold.id)).toMatchObject({ remaining: 2, status: 'active' });
  });
  it('refuses another customer, the wrong service, an empty or expired or cancelled package, and over-booking the last sessions', async () => {
    const s = await salon(); const x = await seed(s);
    const pkg = (await s.create('servicePackage', { name: '1 facial', serviceId: x.facial.id, sessions: 1, price: 30000 })).body.data;
    const sold = (await s.create('customerPackage', { customerId: x.cust.id, packageId: pkg.id, paidAmount: 0 })).body.data;
    expect((await s.create('appointment', bk(x, { customerId: x.other.id, customerPackageId: sold.id }))).body.error.code).toBe('PACKAGE_NOT_OWNED');
    expect((await s.create('appointment', bk(x, { serviceId: x.mask.id, customerPackageId: sold.id }))).body.error.code).toBe('PACKAGE_SERVICE_MISMATCH');
    const a = (await s.create('appointment', bk(x, { customerPackageId: sold.id }))).body.data;
    expect((await s.create('appointment', bk(x, { startTime: '12:00', customerPackageId: sold.id }))).body.error.code).toBe('PACKAGE_EMPTY'); // the only session is already reserved
    await s.patch('appointment', a.id, { status: 'cancelled' });
    const b = await s.create('appointment', bk(x, { startTime: '12:00', customerPackageId: sold.id })); expect(b.status).toBe(201); // cancelling freed the reservation
    await finish(s, b.body.data.id); expect((await rec(s, 'customerPackage', sold.id))).toMatchObject({ remaining: 0, status: 'used_up' });
    expect((await s.create('appointment', bk(x, { startTime: '14:00', customerPackageId: sold.id }))).body.error.code).toBe('PACKAGE_NOT_ACTIVE');
    const pkg2 = (await s.create('servicePackage', { name: 'x', serviceId: x.facial.id, sessions: 2, price: 100 })).body.data;
    const c2 = (await s.create('customerPackage', { customerId: x.cust.id, packageId: pkg2.id })).body.data;
    expect((await s.patch('customerPackage', c2.id, { status: 'cancelled' })).status).toBe(200);
    expect((await s.create('appointment', bk(x, { startTime: '14:00', customerPackageId: c2.id }))).body.error.code).toBe('PACKAGE_NOT_ACTIVE');
    expect((await s.patch('customerPackage', c2.id, { status: 'active' })).body.error.code).toBe('INVALID_TRANSITION');
    expect((await s.create('customerPackage', { customerId: x.cust.id, packageId: pkg2.id, paidAmount: 999 })).body.error.code).toBe('OVERPAYMENT');
  });
  it('a package that has expired cannot be used', async () => {
    const s = await salon(); const x = await seed(s);
    const pkg = (await s.create('servicePackage', { name: 'p', serviceId: x.facial.id, sessions: 2, price: 100, validDays: 5 })).body.data;
    const sold = (await s.create('customerPackage', { customerId: x.cust.id, packageId: pkg.id })).body.data;
    expect((await s.create('appointment', bk(x, { customerPackageId: sold.id }))).status).toBe(201); // valid today
    ctx.db.$client.prepare("update records set data = json_set(data, '$.expiresOn', ?) where id = ?").run(dayOffset(-1), sold.id); // time passes
    expect((await s.create('appointment', bk(x, { startTime: '12:00', customerPackageId: sold.id }))).body.error.code).toBe('PACKAGE_EXPIRED');
  });
});

describe('coupons', () => {
  it('a percent coupon reduces the price, counts its use, and gives the use back when the booking is cancelled', async () => {
    const s = await salon(); const x = await seed(s);
    const cp = (await s.create('coupon', { code: 'welcome10', kind: 'percent', bp: 1000, maxUses: 1 })).body.data; expect(cp.data.code).toBe('WELCOME10');
    const a = (await s.create('appointment', bk(x, { couponCode: 'welcome10' }))).body.data;
    expect(a.data).toMatchObject({ grossPrice: 30000, discount: 3000, price: 27000, couponCode: 'WELCOME10' });
    expect((await rec(s, 'coupon', cp.id)).usedCount).toBe(1);
    expect((await s.create('appointment', bk(x, { startTime: '12:00', couponCode: 'WELCOME10' }))).body.error.code).toBe('COUPON_EXHAUSTED');
    await s.patch('appointment', a.id, { status: 'cancelled' }); expect((await rec(s, 'coupon', cp.id)).usedCount).toBe(0);
    expect((await s.create('appointment', bk(x, { startTime: '12:00', couponCode: 'WELCOME10' }))).status).toBe(201);
  });
  it('a fixed coupon never goes below zero; unknown, off, minimum-total and out-of-dates coupons are refused', async () => {
    const s = await salon(); const x = await seed(s);
    await s.create('coupon', { code: 'BIG', kind: 'fixed', amount: 999999 }); await s.create('coupon', { code: 'OFF', kind: 'fixed', amount: 100, active: false });
    await s.create('coupon', { code: 'MIN', kind: 'fixed', amount: 100, minTotal: 90000 }); await s.create('coupon', { code: 'OLD', kind: 'fixed', amount: 100, endsOn: dayOffset(-1) });
    expect((await s.create('appointment', bk(x, { couponCode: 'BIG' }))).body.data.data).toMatchObject({ discount: 30000, price: 0 });
    for (const code of ['NOPE', 'OFF', 'OLD']) expect((await s.create('appointment', bk(x, { startTime: '11:00', couponCode: code }))).body.error.code).toBe('COUPON_INVALID');
    expect((await s.create('appointment', bk(x, { startTime: '11:00', couponCode: 'MIN' }))).body.error.code).toBe('COUPON_MIN_TOTAL');
  });
  it('a customer can use a coupon from the public booking', async () => {
    const s = await salon(); const x = await seed(s); await s.create('coupon', { code: 'SAVE', kind: 'fixed', amount: 5000 });
    const r = await pub.post('book', { serviceId: x.facial.id, date: MON, startTime: '09:00', staffId: x.nora.id, couponCode: 'save', customer: { name: 'Walk', phone: '01009990000' } });
    expect(r.status).toBe(201); expect(r.body.data.price).toBe(25000);
  });
});

describe('loyalty points', () => {
  it('points are earned on what is actually paid at completion, once', async () => {
    const s = await salon(); const x = await seed(s); await s.create('loyaltyRule', { name: 'Std', earnPer: 10000, earnPoints: 5, pointValue: 200 }); // 5 points per 100.00 spent
    const a = (await s.create('appointment', bk(x))).body.data; await finish(s, a.id);
    expect((await rec(s, 'customer', x.cust.id)).points).toBe(15);
    const led = (await s.list('loyaltyEntry')).body.data; expect(led).toHaveLength(1); expect(led[0].data).toMatchObject({ type: 'earn', points: 15, balanceAfter: 15, appointmentId: a.id });
  });
  it('redeeming takes points off the balance and money off the price, and a cancellation returns the points', async () => {
    const s = await salon(); const x = await seed(s); await s.create('loyaltyRule', { name: 'Std', earnPer: 10000, earnPoints: 1, pointValue: 100 });
    await s.create('loyaltyEntry', { customerId: x.cust.id, type: 'adjust_up', points: 100, reason: 'Welcome gift' });
    expect((await rec(s, 'customer', x.cust.id)).points).toBe(100);
    expect((await s.create('appointment', bk(x, { redeemPoints: 101 }))).body.error.code).toBe('INSUFFICIENT_POINTS');
    expect((await s.create('appointment', bk(x, { redeemPoints: 100 }))).body.data.data.price).toBe(20000); // 100 points x 1.00
    expect((await rec(s, 'customer', x.cust.id)).points).toBe(0);
    const bad = await s.create('loyaltyEntry', { customerId: x.other.id, type: 'adjust_up', points: 1 }); expect(bad.status).toBe(400); // reason is required
    const id = (await s.list('appointment')).body.data[0].id; await s.patch('appointment', id, { status: 'cancelled' });
    expect((await rec(s, 'customer', x.cust.id)).points).toBe(100); // returned once
  });
  it('points cannot exceed what is left to pay; the ledger is permanent and only hand adjustments can be added', async () => {
    const s = await salon(); const x = await seed(s); await s.create('loyaltyRule', { name: 'Std', earnPer: 10000, earnPoints: 1, pointValue: 1000 });
    await s.create('loyaltyEntry', { customerId: x.cust.id, type: 'adjust_up', points: 500, reason: 'Import' });
    expect((await s.create('appointment', bk(x, { redeemPoints: 400 }))).body.error.code).toBe('REDEEM_TOO_HIGH'); // 400 x 10.00 > 300.00
    expect((await s.create('loyaltyEntry', { customerId: x.cust.id, type: 'earn', points: 10, reason: 'cheat' })).status).toBe(400);
    expect((await s.create('loyaltyEntry', { customerId: x.cust.id, type: 'adjust_down', points: 501, reason: 'oops' })).body.error.code).toBe('INSUFFICIENT_POINTS');
    const e = (await s.list('loyaltyEntry')).body.data[0]; expect((await s.patch('loyaltyEntry', e.id, { points: 1 })).status).not.toBe(200); expect((await s.del('loyaltyEntry', e.id)).status).not.toBe(204);
    expect((await s.patch('customer', x.cust.id, { points: 9999 })).status).toBe(400);
  });
  it('with no loyalty rule nothing is earned and nothing can be redeemed', async () => {
    const s = await salon(); const x = await seed(s); const a = (await s.create('appointment', bk(x))).body.data; await finish(s, a.id);
    expect((await s.list('loyaltyEntry')).body.data).toHaveLength(0);
    await s.create('loyaltyEntry', { customerId: x.cust.id, type: 'adjust_up', points: 5, reason: 'x' });
    expect((await s.create('appointment', bk(x, { startTime: '12:00', redeemPoints: 5 }))).body.error.code).toBe('LOYALTY_OFF');
  });
});

describe('customer history (public)', () => {
  it('shows the customer their bookings, points and packages after proving the phone and one booking code; refuses strangers', async () => {
    const s = await salon(); const x = await seed(s); await s.create('loyaltyRule', { name: 'Std', earnPer: 10000, earnPoints: 1, pointValue: 100 });
    const pkg = (await s.create('servicePackage', { name: '3 facials', serviceId: x.facial.id, sessions: 3, price: 75000 })).body.data; await s.create('customerPackage', { customerId: x.cust.id, packageId: pkg.id });
    const a = (await s.create('appointment', bk(x))).body.data; await finish(s, a.id); await s.create('appointment', bk(x, { date: dayOffset(parseInt('0') + 17 + ((1 - weekdayOf(dayOffset(17)) + 7) % 7)), startTime: '10:00' }));
    const h = await pub.get(`history?code=${a.code}&phone=01001112223`); expect(h.status).toBe(200);
    expect(h.body.data.name).toBe('Dina'); expect(h.body.data.points).toBe(3); expect(h.body.data.packages).toEqual([expect.objectContaining({ name: '3 facials', remaining: 3 })]);
    expect(h.body.data.bookings).toHaveLength(2); expect(h.body.data.bookings[0].date >= h.body.data.bookings[1].date).toBe(true); expect(h.body.data.bookings[0].services).toEqual(['Facial']);
    expect((await pub.get(`history?code=${a.code}&phone=01009999999`)).status).toBe(404);
    expect((await pub.get(`history?code=NOPE&phone=01001112223`)).status).toBe(404);
    const o = (await s.create('appointment', bk(x, { customerId: x.other.id, startTime: '14:00' }))).body.data;
    expect((await pub.get(`history?code=${o.code}&phone=01001112223`)).status).toBe(404); // someone else's code does not open your history
  });
});

describe('isolation', () => {
  it('packages, coupons and points of one business cannot be used by another', async () => {
    const a = await salon('alpha'); const xa = await seed(a); const b = await salon('beta'); const xb = await seed(b);
    await a.create('coupon', { code: 'ALPHA', kind: 'fixed', amount: 100 });
    expect((await b.create('appointment', bk(xb, { couponCode: 'ALPHA' }))).body.error.code).toBe('COUPON_INVALID');
    const pkg = (await a.create('servicePackage', { name: 'p', serviceId: xa.facial.id, sessions: 1, price: 1 })).body.data;
    expect((await b.create('customerPackage', { customerId: xb.cust.id, packageId: pkg.id })).body.error.code).toBe('REFERENCE_NOT_FOUND');
  });
});

describe('staff availability (booking screen)', () => {
  it('a signed-in user who can create bookings sees free times; one who cannot is refused; strangers are refused', async () => {
    const s = await salon(); const x = await seed(s);
    const r = await s.agent.get(`/api/v1/tenant/booking/availability?serviceIds=${x.facial.id},${x.mask.id}&date=${MON}`); expect(r.status).toBe(200);
    expect(r.body.data[0]).toMatchObject({ staffId: x.nora.id }); expect(r.body.data[0].slots).toContain('09:00');
    expect((await s.agent.get(`/api/v1/tenant/booking/availability?serviceIds=${x.facial.id}&date=bad`)).status).toBe(400);
    const email = 'ss@alpha.test'; await s.post('/api/v1/tenant/employees', { name: 'SS', email, password: 'Emp-Pass-1234!', role: 'service_staff' });
    const a = request.agent(ctx.app); await a.post('/api/v1/auth/login').send({ email, password: 'Emp-Pass-1234!' });
    expect((await a.get(`/api/v1/tenant/booking/availability?serviceIds=${x.facial.id}&date=${MON}`)).status).toBe(403);
    expect((await request(ctx.app).get(`/api/v1/tenant/booking/availability?serviceIds=${x.facial.id}&date=${MON}`)).status).toBe(401);
  });
});
