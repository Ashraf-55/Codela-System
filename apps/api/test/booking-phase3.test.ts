import { describe, it, expect, beforeEach } from 'vitest';
import request from 'supertest';
import { and, eq } from 'drizzle-orm';
import { records, notificationOutbox } from '@codela/db';
import { setup, tenantClient, employeeAgent, type TC } from './_helpers';
import { getOne, runQuery } from '@codela/db';
import { isUniqueViolation } from '@codela/db';

let ctx: ReturnType<typeof setup>;
beforeEach(() => { ctx = setup(); });
const salon = (slug = 'alpha') => tenantClient(ctx.app, slug, 'booking');
const host = (slug = 'alpha') => `${slug}.codela.test`;
const dayOffset = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
const weekdayOf = (d: string) => new Date(`${d}T00:00:00Z`).getUTCDay();
const nextWeekday = (weekday: number, min = 10) => { let n = min; while (weekdayOf(dayOffset(n)) !== weekday) n++; return dayOffset(n); };
const MON = nextWeekday(1);
const pub = {
  get: (path: string, h = host()) => request(ctx.app).get(`/api/v1/public/actions/${path}`).set('Host', h),
  post: (action: string, b: object, h = host()) => request(ctx.app).post(`/api/v1/public/actions/${action}`).set('Host', h).send(b),
};
const claims = async (tenantId: string) => (await ctx.db.select().from(records).where(and(eq(records.tenantId, tenantId), eq(records.entityType, 'slotClaim'))));

/** A salon with two stylists who both do cut + color, a Monday schedule, and two rooms. */
async function seed(s: TC, opts: { rooms?: number; needsRoom?: boolean } = {}) {
  const branch = (await s.create('branch', { name: 'Maadi', address: '9 Rd', phone: '01001234567' })).body.data;
  const cut = (await s.create('service', { name: 'Haircut', durationMin: 60, bufferMin: 15, price: 20000, needsRoom: opts.needsRoom ?? false })).body.data;
  const color = (await s.create('service', { name: 'Color', durationMin: 120, price: 50000, needsRoom: opts.needsRoom ?? false })).body.data;
  const skills = [{ serviceId: cut.id }, { serviceId: color.id }];
  const nora = (await s.create('staff', { name: 'Nora', branchId: branch.id, skills })).body.data;
  const omar = (await s.create('staff', { name: 'Omar', branchId: branch.id, skills })).body.data;
  const cutOnly = (await s.create('staff', { name: 'Cutter', branchId: branch.id, skills: [{ serviceId: cut.id }] })).body.data;
  for (const st of [nora, omar, cutOnly]) await s.create('schedule', { staffId: st.id, weekday: 1, from: '09:00', to: '18:00' });
  const rooms: { id: string }[] = [];
  for (let i = 0; i < (opts.rooms ?? 0); i++) rooms.push((await s.create('room', { name: `Room ${String.fromCharCode(65 + i)}`, branchId: branch.id })).body.data);
  const cust = (await s.create('customer', { name: 'Dina', phone: '01001112223' })).body.data;
  return { branch, cut, color, nora, omar, cutOnly, rooms, cust };
}
const bk = (x: Awaited<ReturnType<typeof seed>>, over: object = {}) => ({ customerId: x.cust.id, serviceId: x.cut.id, staffId: x.nora.id, date: MON, startTime: '09:00', ...over });
const who = { name: 'Walk In', phone: '01009990000' };

describe('rooms and resources', () => {
  it('auto-assigns the first free room, then the next, then refuses when all are busy', async () => {
    const s = await salon(); const x = await seed(s, { rooms: 2, needsRoom: true });
    const a = await s.create('appointment', bk(x)); expect(a.status).toBe(201); expect(a.body.data.data.roomId).toBe(x.rooms[0].id);
    const b = await s.create('appointment', bk(x, { staffId: x.omar.id })); expect(b.body.data.data.roomId).toBe(x.rooms[1].id);
    const c = await s.create('appointment', bk(x, { staffId: x.cutOnly.id })); expect(c.status).toBe(409); expect(c.body.error.code).toBe('NO_ROOM_AVAILABLE');
    expect((await s.create('appointment', bk(x, { staffId: x.cutOnly.id, startTime: '12:00' }))).status).toBe(201); // free again later in the day
  });
  it('an explicitly chosen room that is busy is refused, and availability hides slots with no free room', async () => {
    const s = await salon(); const x = await seed(s, { rooms: 1, needsRoom: true });
    await s.create('appointment', bk(x));
    const r = await s.create('appointment', bk(x, { staffId: x.omar.id, roomId: x.rooms[0].id })); expect(r.body.error.code).toBe('ROOM_TAKEN');
    const av = await pub.get(`availability?serviceId=${x.cut.id}&date=${MON}&staffId=${x.omar.id}`);
    expect(av.body.data[0].slots).not.toContain('09:00'); expect(av.body.data[0].slots).not.toContain('10:00'); expect(av.body.data[0].slots).toContain('10:15');
  });
  it('freeing a room (cancel) makes it bookable again; services that need no room ignore rooms entirely', async () => {
    const s = await salon(); const x = await seed(s, { rooms: 1, needsRoom: true });
    const a = (await s.create('appointment', bk(x))).body.data; await s.patch('appointment', a.id, { status: 'cancelled' });
    expect((await s.create('appointment', bk(x, { staffId: x.omar.id }))).status).toBe(201);
    const t = await salon('beta'); const y = await seed(t); expect((await t.create('appointment', bk(y))).body.data.data.roomId).toBeUndefined();
  });
});

describe('several services in one booking', () => {
  it('adds durations and prices, snapshots every line, and needs a staff member who does all of them', async () => {
    const s = await salon(); const x = await seed(s);
    const r = await s.create('appointment', bk(x, { extraServices: [{ serviceId: x.color.id }] })); expect(r.status).toBe(201);
    expect(r.body.data.data).toMatchObject({ durationMin: 180, blockMin: 180, price: 70000, endTime: '12:00' });
    expect(r.body.data.data.items.map((i: { name: string }) => i.name)).toEqual(['Haircut', 'Color']);
    await s.patch('service', x.color.id, { price: 1 }); expect((await s.get('appointment', r.body.data.id)).body.data.data.price).toBe(70000);
    expect((await s.create('appointment', bk(x, { staffId: x.cutOnly.id, startTime: '13:00', extraServices: [{ serviceId: x.color.id }] }))).body.error.code).toBe('STAFF_CANNOT_PERFORM');
  });
  it('adding a service to an existing booking re-validates the longer slot and re-prices; it cannot drop below what was paid', async () => {
    const s = await salon(); const x = await seed(s);
    const a = (await s.create('appointment', bk(x))).body.data; await s.create('appointment', bk(x, { startTime: '10:30' }));
    expect((await s.patch('appointment', a.id, { extraServices: [{ serviceId: x.color.id }] })).body.error.code).toBe('SLOT_TAKEN'); // 09:00 + 180 min runs into the 10:30 booking
    const b = (await s.create('appointment', bk(x, { staffId: x.omar.id }))).body.data;
    const up = await s.patch('appointment', b.id, { extraServices: [{ serviceId: x.color.id }] }); expect(up.status).toBe(200);
    expect(up.body.data.data).toMatchObject({ price: 70000, durationMin: 180, endTime: '12:00' });
    await s.create('payment', { appointmentId: b.id, amount: 60000, method: 'cash' });
    expect((await s.patch('appointment', b.id, { extraServices: [] })).body.error.code).toBe('PRICE_BELOW_PAID');
  });
  it('public availability and booking accept several services', async () => {
    const s = await salon(); const x = await seed(s);
    const av = await pub.get(`availability?serviceIds=${x.cut.id},${x.color.id}&date=${MON}`); expect(av.status).toBe(200);
    expect(av.body.data.map((e: { staffName: string }) => e.staffName).sort()).toEqual(['Nora', 'Omar']); // the cut-only stylist cannot do both
    const slots = av.body.data[0].slots as string[]; expect(slots).toContain('09:00'); expect(slots).not.toContain('16:30'); // 180 min must end by 18:00
    const r = await pub.post('book', { serviceIds: [x.cut.id, x.color.id], date: MON, startTime: '09:00', customer: who }); expect(r.status).toBe(201);
    expect(r.body.data).toMatchObject({ price: 70000, endTime: '12:00' });
    const st = await pub.get(`status?code=${r.body.data.code}&phone=${who.phone}`); expect(st.body.data.services).toEqual(['Haircut', 'Color']);
  });
});

describe('booking holds', () => {
  it('a hold blocks the slot for others, converts into the booking, and releases the lock', async () => {
    const s = await salon(); const x = await seed(s);
    const h = await pub.post('hold', { serviceId: x.cut.id, date: MON, startTime: '09:00', staffId: x.nora.id }); expect(h.status).toBe(201); expect(h.body.data.holdCode).toBeTruthy();
    expect((await s.create('appointment', bk(x))).body.error.code).toBe('SLOT_TAKEN');
    expect((await pub.post('hold', { serviceId: x.cut.id, date: MON, startTime: '09:30', staffId: x.nora.id })).body.error.code).toBe('SLOT_TAKEN');
    const av = await pub.get(`availability?serviceId=${x.cut.id}&date=${MON}&staffId=${x.nora.id}`); expect(av.body.data[0].slots).not.toContain('09:00');
    const b = await pub.post('book', { holdCode: h.body.data.holdCode, customer: who }); expect(b.status).toBe(201); expect(b.body.data).toMatchObject({ date: MON, startTime: '09:00' });
    const hold = (await s.list('bookingHold')).body.data[0]; expect(hold.data.status).toBe('converted');
    expect((await pub.post('book', { holdCode: h.body.data.holdCode, customer: who })).body.error.code).toBe('HOLD_EXPIRED'); // a converted hold cannot be used twice
  });
  it('an expired hold blocks nobody (even its leftover database lock) and cannot be used to book', async () => {
    const s = await salon(); const x = await seed(s);
    const h = await pub.post('hold', { serviceId: x.cut.id, date: MON, startTime: '09:00', staffId: x.nora.id });
    const row = (await getOne(ctx.db.select().from(records).where(and(eq(records.tenantId, s.tenantId), eq(records.entityType, 'bookingHold')))))!;
    (await runQuery(ctx.db.update(records).set({ data: { ...row.data, expiresAt: new Date(Date.now() - 60_000).toISOString() } }).where(eq(records.id, row.id))));
    expect((await pub.post('book', { holdCode: h.body.data.holdCode, customer: who })).body.error.code).toBe('HOLD_EXPIRED');
    expect((await s.create('appointment', bk(x))).status).toBe(201);
  });
  it('the hold length follows the booking rule', async () => {
    const s = await salon(); const x = await seed(s); await s.create('bookingRule', { name: 'Default', holdMinutes: 3 });
    const h = await pub.post('hold', { serviceId: x.cut.id, date: MON, startTime: '09:00', staffId: x.nora.id });
    const mins = (Date.parse(h.body.data.expiresAt) - Date.now()) / 60_000; expect(mins).toBeGreaterThan(2.5); expect(mins).toBeLessThanOrEqual(3);
  });
});

describe('database-level slot locks (no double booking even if an app check is bypassed)', () => {
  it('an active booking holds its cells; cancelling releases them; the unique index refuses a second claim', async () => {
    const s = await salon(); const x = await seed(s);
    const a = (await s.create('appointment', bk(x))).body.data; expect((await claims(s.tenantId))).toHaveLength(15); // 60 min + 15 min buffer = 75 min = 15 five-minute cells
    const dup = async () => (await runQuery(ctx.db.insert(records).values({ tenantId: s.tenantId, entityType: 'slotClaim', uniqueKey: (await claims(s.tenantId))[0].uniqueKey, data: {} })));
    await expect(dup()).rejects.toSatisfy(isUniqueViolation);
    await s.patch('appointment', a.id, { status: 'cancelled' }); expect((await claims(s.tenantId))).toHaveLength(0);
  });
  it('a booking that skips the application overlap check is still stopped by the lock', async () => {
    const s = await salon(); const x = await seed(s); await s.create('appointment', bk(x));
    // simulate an unchecked write: the same moment inserted straight into the table, then handed to the lock sync as an update
    const legacy = (await s.create('appointment', bk(x, { startTime: '13:00' }))).body.data;
    const row = (await getOne(ctx.db.select().from(records).where(eq(records.id, legacy.id))))!;
    (await runQuery(ctx.db.update(records).set({ data: { ...row.data, startTime: '09:30' } }).where(eq(records.id, legacy.id))));
    const { syncClaims } = await import('../src/products/defs/booking-ext');
    const { makeHookCtx } = await import('../src/products/store');
    const { getProduct } = await import('../src/products/registry');
    const k = { db: ctx.db, tenantId: s.tenantId, userId: 'x', product: getProduct('booking') };
    const rec = (await getOne(ctx.db.select().from(records).where(eq(records.id, legacy.id))))!;
    await expect(syncClaims(makeHookCtx(k, ctx.db), { id: rec.id, tenantId: rec.tenantId, entityType: 'appointment', code: rec.code, data: rec.data, createdAt: rec.createdAt, updatedAt: rec.updatedAt })).rejects.toThrow(/already booked/);
  });
  it('reschedule moves the lock with the booking', async () => {
    const s = await salon(); const x = await seed(s);
    const a = (await s.create('appointment', bk(x))).body.data; await s.patch('appointment', a.id, { startTime: '14:00' });
    expect((await s.create('appointment', bk(x, { startTime: '09:00' }))).status).toBe(201); expect((await s.create('appointment', bk(x, { startTime: '14:30' }))).body.error.code).toBe('SLOT_TAKEN');
  });
});

describe('booking rules and deposit', () => {
  it('limits online booking by notice and by how far ahead, but never staff entering a booking by hand', async () => {
    const s = await salon(); const x = await seed(s);
    const rule = (await s.create('bookingRule', { name: 'Online', minNoticeMin: 43_200, maxAdvanceDays: 90 })).body.data; // 30 days' notice
    expect((await pub.post('book', { serviceId: x.cut.id, date: MON, startTime: '09:00', staffId: x.nora.id, customer: who })).body.error.code).toBe('TOO_SOON');
    expect((await s.create('appointment', bk(x))).status).toBe(201); // staff are not held to it
    await s.patch('bookingRule', rule.id, { minNoticeMin: 0, maxAdvanceDays: 1 });
    expect((await pub.post('book', { serviceId: x.cut.id, date: MON, startTime: '14:00', staffId: x.omar.id, customer: who })).body.error.code).toBe('TOO_FAR_AHEAD');
  });
  it('a percentage deposit is snapshotted and must be paid before the booking can be confirmed', async () => {
    const s = await salon(); const x = await seed(s); await s.create('bookingRule', { name: 'Deposit', depositType: 'percent', depositBp: 5000 });
    const a = (await s.create('appointment', bk(x))).body.data; expect(a.data.depositDue).toBe(10000);
    expect((await s.patch('appointment', a.id, { status: 'confirmed' })).body.error.code).toBe('DEPOSIT_REQUIRED');
    await s.create('payment', { appointmentId: a.id, amount: 10000, method: 'cash' });
    expect((await s.patch('appointment', a.id, { status: 'confirmed' })).status).toBe(200);
    const pubb = await pub.post('book', { serviceId: x.cut.id, date: MON, startTime: '14:00', staffId: x.omar.id, customer: who }); expect(pubb.body.data.depositDue).toBe(10000);
  });
  it('a fixed deposit never exceeds the price; with no rule there is no deposit', async () => {
    const s = await salon(); const x = await seed(s);
    expect((await s.create('appointment', bk(x))).body.data.data.depositDue).toBe(0);
    await s.create('bookingRule', { name: 'Fixed', depositType: 'fixed', depositAmount: 99999 });
    expect((await s.create('appointment', bk(x, { startTime: '14:00' }))).body.data.data.depositDue).toBe(20000);
  });
});

describe('visit cycle', () => {
  it('confirmed -> arrived -> in progress -> completed, stamping each step; no skipping and no changes once the visit started', async () => {
    const s = await salon(); const x = await seed(s); const a = (await s.create('appointment', bk(x))).body.data;
    expect((await s.patch('appointment', a.id, { status: 'arrived' })).body.error.code).toBe('INVALID_TRANSITION'); // must be confirmed first
    await s.patch('appointment', a.id, { status: 'confirmed' });
    const arr = await s.patch('appointment', a.id, { status: 'arrived' }); expect(arr.body.data.data.arrivedAt).toBeTruthy();
    expect((await s.patch('appointment', a.id, { startTime: '14:00' })).body.error.code).toBe('VISIT_STARTED');
    const prog = await s.patch('appointment', a.id, { status: 'in_progress' }); expect(prog.body.data.data.startedAt).toBeTruthy();
    expect((await s.patch('appointment', a.id, { status: 'no_show' })).body.error.code).toBe('INVALID_TRANSITION');
    const done = await s.patch('appointment', a.id, { status: 'completed' }); expect(done.body.data.data.completedAt).toBeTruthy();
    expect((await s.patch('appointment', a.id, { notes: 'x' })).body.error.code).toBe('IMMUTABLE');
    expect((await claims(s.tenantId))).toHaveLength(0); // the staff member is free again
  });
  it('an arrived or in-progress booking still occupies its slot', async () => {
    const s = await salon(); const x = await seed(s); const a = (await s.create('appointment', bk(x))).body.data;
    await s.patch('appointment', a.id, { status: 'confirmed' }); await s.patch('appointment', a.id, { status: 'arrived' });
    expect((await s.create('appointment', bk(x, { startTime: '09:30' }))).body.error.code).toBe('SLOT_TAKEN');
  });
  it('services can still be added during the visit', async () => {
    const s = await salon(); const x = await seed(s); const a = (await s.create('appointment', bk(x))).body.data;
    await s.patch('appointment', a.id, { status: 'confirmed' }); await s.patch('appointment', a.id, { status: 'arrived' });
    const up = await s.patch('appointment', a.id, { extraServices: [{ serviceId: x.color.id }] }); expect(up.status).toBe(200); expect(up.body.data.data.price).toBe(70000);
  });
});

describe('waitlist', () => {
  it('a customer joins once; when a booking that day is cancelled the first in line is told; booking marks the entry done', async () => {
    const s = await salon(); const x = await seed(s); const a = (await s.create('appointment', bk(x))).body.data;
    const w = await pub.post('waitlist', { serviceId: x.cut.id, date: MON, customer: who }); expect(w.status).toBe(201); expect(w.body.data.status).toBe('waiting');
    expect((await pub.post('waitlist', { serviceId: x.cut.id, date: MON, customer: who })).body.error.code).toBe('CONFLICT');
    expect((await pub.post('waitlist', { serviceId: x.cut.id, date: dayOffset(-2), customer: who })).body.error.code).toBe('PAST_DATE');
    expect((await s.kpis()).waitlistOpen).toBe(1);
    await s.patch('appointment', a.id, { status: 'cancelled' });
    const entry = (await s.list('waitlistEntry')).body.data[0]; expect(entry.data.status).toBe('notified');
    const msgs = (await ctx.db.select().from(notificationOutbox).where(and(eq(notificationOutbox.tenantId, s.tenantId), eq(notificationOutbox.template, 'booking_slot_free'))));
    expect(msgs).toHaveLength(1); expect(msgs[0].toAddr).toBe(who.phone);
    await pub.post('book', { serviceId: x.cut.id, date: MON, startTime: '09:00', staffId: x.nora.id, customer: who });
    expect((await s.list('waitlistEntry')).body.data[0].data.status).toBe('booked');
  });
  it('the public cancel link frees the slot for the waitlist too', async () => {
    const s = await salon(); const x = await seed(s);
    const b = await pub.post('book', { serviceId: x.cut.id, date: MON, startTime: '09:00', staffId: x.nora.id, customer: who });
    await pub.post('waitlist', { serviceId: x.cut.id, date: MON, customer: { name: 'Mona', phone: '01005556666' } });
    await pub.post('cancel', { code: b.body.data.code, phone: who.phone });
    expect((await claims(s.tenantId))).toHaveLength(0); expect((await s.list('waitlistEntry')).body.data[0].data.status).toBe('notified');
  });
});

describe('staff commissions', () => {
  it('is earned once at completion from the most specific rule, is a snapshot, and cannot be edited', async () => {
    const s = await salon(); const x = await seed(s);
    await s.create('commissionRule', { kind: 'percent', bp: 1000, staffId: x.nora.id }); // 10% for Nora on anything
    await s.create('commissionRule', { kind: 'fixed', amount: 5000, staffId: x.nora.id, serviceId: x.color.id }); // but a flat 50.00 for color
    const a = (await s.create('appointment', bk(x, { extraServices: [{ serviceId: x.color.id }] }))).body.data;
    expect((await s.list('staffCommission')).body.data).toHaveLength(0);
    for (const st of ['confirmed', 'arrived', 'in_progress', 'completed']) await s.patch('appointment', a.id, { status: st });
    const list = (await s.list('staffCommission')).body.data; expect(list).toHaveLength(1);
    expect(list[0].data).toMatchObject({ staffId: x.nora.id, base: 70000, amount: 2000 + 5000, status: 'accrued' });
    expect((await s.kpis()).commissionsAccrued).toBe(7000);
    expect((await s.patch('staffCommission', list[0].id, { amount: 99 })).body.error.code).toBe('IMMUTABLE');
    expect((await s.patch('staffCommission', list[0].id, { status: 'paid' })).status).toBe(200);
    expect((await s.kpis()).commissionsAccrued).toBe(0);
    expect((await s.patch('staffCommission', list[0].id, { status: 'accrued' })).body.error.code).toBe('INVALID_TRANSITION');
    expect((await s.del('staffCommission', list[0].id)).status).not.toBe(204);
    expect((await s.report('commissionByStaff'))).toEqual([{ key: x.nora.id, value: 7000 }]);
  });
  it('no rule, no commission; a shop-wide rule applies to everyone; no-shows and cancellations earn nothing', async () => {
    const s = await salon(); const x = await seed(s); const a = (await s.create('appointment', bk(x))).body.data;
    for (const st of ['confirmed', 'completed']) await s.patch('appointment', a.id, { status: st });
    expect((await s.list('staffCommission')).body.data).toHaveLength(0);
    await s.create('commissionRule', { kind: 'percent', bp: 1000 }); // shop-wide: 10% for any staff and service
    const b = (await s.create('appointment', bk(x, { startTime: '14:00' }))).body.data; await s.patch('appointment', b.id, { status: 'cancelled' });
    const c = (await s.create('appointment', bk(x, { startTime: '16:00' }))).body.data; await s.patch('appointment', c.id, { status: 'confirmed' }); await s.patch('appointment', c.id, { status: 'no_show' });
    expect((await s.list('staffCommission')).body.data).toHaveLength(0);
    const d = (await s.create('appointment', bk(x, { staffId: x.omar.id }))).body.data; for (const st of ['confirmed', 'completed']) await s.patch('appointment', d.id, { status: st });
    expect((await s.list('staffCommission')).body.data.map((r: { data: { staffId: string; amount: number } }) => [r.data.staffId, r.data.amount])).toEqual([[x.omar.id, 2000]]);
  });
});

describe('isolation and permissions', () => {
  it('rooms, holds, rules and commissions of one business are invisible and unusable by another', async () => {
    const a = await salon('alpha'); const xa = await seed(a, { rooms: 1, needsRoom: true }); const b = await salon('beta'); const xb = await seed(b);
    expect((await b.list('room')).body.data).toHaveLength(0);
    expect((await b.create('appointment', bk(xb, { roomId: xa.rooms[0].id }))).body.error.code).toBe('REFERENCE_NOT_FOUND');
    const h = await pub.post('hold', { serviceId: xa.cut.id, date: MON, startTime: '09:00', staffId: xa.nora.id }, host('alpha'));
    expect((await pub.post('book', { holdCode: h.body.data.holdCode, customer: who }, host('beta'))).status).toBe(404);
    expect((await b.list('bookingHold')).body.data).toHaveLength(0);
  });
  it('an employee can read rooms and the waitlist but not commissions or booking rules', async () => {
    const s = await salon(); await seed(s, { rooms: 1 }); const e = await employeeAgent(ctx.app, s, 'alpha');
    const get = (u: string) => e.agent.get(`/api/v1/tenant/p/${u}`);
    expect((await get('room')).status).toBe(200); expect((await get('waitlistEntry')).status).toBe(200);
    expect((await get('staffCommission')).status).toBe(403); expect((await get('commissionRule')).status).toBe(403); expect((await get('bookingRule')).status).toBe(403);
    const mk = await e.agent.post('/api/v1/tenant/p/room').set('x-csrf-token', e.csrf).send({ name: 'Sneaky' }); expect(mk.status).toBe(403);
  });
});
