import { describe, it, expect, beforeEach } from 'vitest';
import request from 'supertest';
import { eq } from 'drizzle-orm';
import { notificationOutbox } from '@codela/db';
import { setup, tenantClient, onTier, type TC } from './_helpers';

// Restaurant gaps (plan 7.2): order types and the parked order, QR table orders, waitlist, joined tables, voiding with a reason, merging bills,
// branch prices, supplier returns, loyalty points by phone, the books fed by sales/purchases/stock, and theoretical vs actual usage.
let ctx: ReturnType<typeof setup>;
beforeEach(() => { ctx = setup(); });
const host = (slug = 'rg-a') => `${slug}.codela.test`;
const R = '/api/v1/tenant/restaurant';
async function seed(s: TC) {
  const cat = (await s.create('menuCategory', { name: 'Mains' })).body.data;
  const st = (await s.create('station', { name: 'Grill' })).body.data;
  const burger = (await s.create('menuItem', { name: 'Burger', categoryId: cat.id, price: 10000, stationId: st.id })).body.data;
  const fries = (await s.create('menuItem', { name: 'Fries', categoryId: cat.id, price: 4000, stationId: st.id })).body.data;
  const beef = (await s.create('ingredient', { name: 'Beef', unit: 'g', unitCost: 10 })).body.data;
  await s.create('recipe', { itemId: burger.id, lines: [{ ingredientId: beef.id, qty: 150 }] });
  expect((await s.create('ingredientMovement', { ingredientId: beef.id, type: 'in', qty: 5000, unitCost: 10 })).status).toBe(201);
  const t1 = (await s.create('restaurantTable', { number: 'T1', seats: 4 })).body.data; const t2 = (await s.create('restaurantTable', { number: 'T2', seats: 4 })).body.data;
  const t3 = (await s.create('restaurantTable', { number: 'T3', seats: 6 })).body.data;
  return { cat, burger, fries, beef, t1, t2, t3 };
}
const order = async (s: TC, body: object) => s.create('order', { taxBp: 0, ...body });

describe('order types and the parked order', () => {
  it('pickup needs a phone and a time; drive-thru is handed over when ready; a held order reaches the kitchen only when sent', async () => {
    const s = await tenantClient(ctx.app, 'rg-a', 'restaurant'); const x = await seed(s);
    expect((await order(s, { type: 'pickup', customerPhone: '01001112223', lines: [{ itemId: x.burger.id, qty: 1 }] })).status).toBe(400);
    const p = (await order(s, { type: 'pickup', customerPhone: '01001112223', pickupAt: '19:30', lines: [{ itemId: x.burger.id, qty: 1 }] })).body.data;
    expect(p.data).toMatchObject({ type: 'pickup', pickupAt: '19:30', status: 'new' });
    const d = (await order(s, { type: 'drive_thru', carNote: 'White Kia', lines: [{ itemId: x.fries.id, qty: 2 }] })).body.data;
    for (const st of ['preparing', 'ready']) expect((await s.patch('order', d.id, { status: st })).status).toBe(200);
    expect((await s.patch('order', d.id, { status: 'served' })).status).toBe(409);
    expect((await s.patch('order', d.id, { paymentStatus: 'paid', paymentMethod: 'cash' })).status).toBe(200);
    expect((await s.patch('order', d.id, { status: 'completed' })).status).toBe(200);
    const h = (await order(s, { type: 'dine_in', tableId: x.t1.id, hold: true, lines: [{ itemId: x.burger.id, qty: 1 }] })).body.data;
    expect(h.data.status).toBe('held'); expect((await s.list('kitchenTicket', `?orderId=${h.id}`)).body.data).toHaveLength(0);
    expect((await s.patch('order', h.id, { status: 'preparing' })).status).toBe(409); // a parked order is sent first
    expect((await s.patch('order', h.id, { status: 'new' })).status).toBe(200);
    expect((await s.list('kitchenTicket', `?orderId=${h.id}`)).body.data).toHaveLength(1);
  });
});

describe('QR table orders and the floor', () => {
  it('a table QR code orders to that table and waits for a waiter; a wrong code is refused', async () => {
    const s = await tenantClient(ctx.app, 'rg-a', 'restaurant'); const x = await seed(s);
    const codes = (await s.post(`${R}/tables/qr`)).body.data as { number: string; token: string }[]; const t1 = codes.find((c) => c.number === 'T1')!;
    expect(t1.token).toMatch(/^[\w-]{10,}$/);
    expect((await request(ctx.app).get(`/api/v1/public/actions/table?t=${t1.token}`).set('Host', host())).body.data).toMatchObject({ number: 'T1' });
    expect((await request(ctx.app).get('/api/v1/public/actions/table?t=nope').set('Host', host())).status).toBe(404);
    const r = await request(ctx.app).post('/api/v1/public/actions/tableOrder').set('Host', host()).send({ t: t1.token, name: 'Guest', lines: [{ itemId: x.burger.id, qty: 2 }] });
    expect(r.status).toBe(201); expect(r.body.data).toMatchObject({ status: 'held', table: 'T1', total: 20000 });
    const floor = (await s.agent.get(`${R}/floor`)).body.data; const ft = floor.tables.find((t: { number: string }) => t.number === 'T1');
    expect(ft.status).toBe('occupied'); expect(ft.orders[0]).toMatchObject({ status: 'held', channel: 'qr' });
  });
  it('waitlist: notify by message, seat on a free table only; joined tables free together', async () => {
    const s = await tenantClient(ctx.app, 'rg-a', 'restaurant'); const x = await seed(s);
    const w = (await s.create('waitlistParty', { name: 'Hany', phone: '0100 222 3333', partySize: 8 })).body.data; expect(w.data.status).toBe('waiting');
    expect((await s.patch('waitlistParty', w.id, { status: 'notified' })).status).toBe(200);
    const out = (await ctx.db.select().from(notificationOutbox).where(eq(notificationOutbox.template, 'table_ready'))); expect(out).toHaveLength(1); expect(out[0].toAddr).toBe('01002223333');
    expect((await s.patch('waitlistParty', w.id, { status: 'seated', tableId: x.t3.id })).body.error.code).toBe('TABLE_TOO_SMALL');
    expect((await s.post(`${R}/tables/merge`, { intoId: x.t3.id, tableIds: [x.t2.id] })).status).toBe(200);
    expect((await s.get('restaurantTable', x.t2.id)).body.data.data).toMatchObject({ status: 'occupied', mergedIntoId: x.t3.id });
    expect((await s.post(`${R}/tables/merge`, { intoId: x.t1.id, tableIds: [x.t2.id] })).body.error.code).toBe('TABLE_BUSY');
    const o = (await order(s, { type: 'dine_in', tableId: x.t3.id, lines: [{ itemId: x.fries.id, qty: 1 }] })).body.data;
    await s.patch('order', o.id, { paymentStatus: 'paid', paymentMethod: 'card' }); for (const st of ['preparing', 'ready', 'served', 'completed']) await s.patch('order', o.id, { status: st });
    expect((await s.get('restaurantTable', x.t2.id)).body.data.data.status).toBe('free'); expect((await s.get('restaurantTable', x.t3.id)).body.data.data.status).toBe('free');
    const w2 = (await s.create('waitlistParty', { name: 'Lina', phone: '01003334444', partySize: 2 })).body.data;
    expect((await s.patch('waitlistParty', w2.id, { status: 'seated', tableId: x.t1.id })).status).toBe(200);
    expect((await s.get('restaurantTable', x.t1.id)).body.data.data.status).toBe('occupied');
  });
});

describe('cashier: void with a reason and merge bills', () => {
  it('voiding part of a line lowers the total, returns its stock and is kept on the order; merging moves items and closes the other bill', async () => {
    const s = await tenantClient(ctx.app, 'rg-a', 'restaurant'); const x = await seed(s);
    const a = (await order(s, { type: 'dine_in', tableId: x.t1.id, lines: [{ itemId: x.burger.id, qty: 3 }, { itemId: x.fries.id, qty: 1 }] })).body.data;
    await s.patch('order', a.id, { status: 'preparing' }); expect((await s.get('ingredient', x.beef.id)).body.data.data.stock).toBe(5000 - 450);
    expect((await s.post(`${R}/orders/${a.id}/void`, { index: 0, qty: 1, reason: 'x' })).status).toBe(400); // a reason is required
    const v = (await s.post(`${R}/orders/${a.id}/void`, { index: 0, qty: 1, reason: 'Customer changed mind' })).body.data;
    expect(v.data).toMatchObject({ subtotal: 24000, total: 24000 }); expect(v.data.items[0].qty).toBe(2); expect(v.data.voids[0]).toMatchObject({ name: 'Burger', qty: 1, amount: 10000, reason: 'Customer changed mind' });
    expect((await s.get('ingredient', x.beef.id)).body.data.data.stock).toBe(5000 - 300);
    const b = (await order(s, { type: 'dine_in', tableId: x.t2.id, lines: [{ itemId: x.burger.id, qty: 1 }] })).body.data;
    const m = (await s.post(`${R}/orders/merge`, { fromId: b.id, intoId: a.id })).body.data;
    expect(m.data.total).toBe(34000); expect(m.data.items).toHaveLength(3);
    expect((await s.get('ingredient', x.beef.id)).body.data.data.stock).toBe(5000 - 450); // the merged burger is now cooked under the first bill
    const bb = (await s.get('order', b.id)).body.data.data; expect(bb).toMatchObject({ status: 'cancelled', mergedIntoId: a.id });
    expect((await s.get('restaurantTable', x.t2.id)).body.data.data.status).toBe('free');
    await s.patch('order', a.id, { paymentStatus: 'paid', paymentMethod: 'cash' });
    expect((await s.post(`${R}/orders/${a.id}/void`, { index: 0, qty: 1, reason: 'Too late' })).body.error.code).toBe('NOT_EDITABLE');
  });
});

describe('branches, purchasing, loyalty and the books', () => {
  it('a branch price replaces the menu price there only; a branch that does not sell an item refuses it', async () => {
    const s = await tenantClient(ctx.app, 'rg-a', 'restaurant'); const x = await seed(s);
    await onTier(ctx.db, s, 'professional'); // two branches: more than Starter's one
    const b1 = (await s.create('branch', { name: 'Nasr City' })).body.data; const b2 = (await s.create('branch', { name: 'Zayed' })).body.data;
    expect((await s.create('branchPrice', { branchId: b1.id, itemId: x.burger.id, price: 12000 })).status).toBe(201);
    expect((await s.create('branchPrice', { branchId: b1.id, itemId: x.burger.id, price: 13000 })).status).toBe(409);
    await s.create('branchPrice', { branchId: b2.id, itemId: x.fries.id, available: false });
    expect((await order(s, { type: 'takeaway', branchId: b1.id, lines: [{ itemId: x.burger.id, qty: 1 }] })).body.data.data.subtotal).toBe(12000);
    expect((await order(s, { type: 'takeaway', branchId: b2.id, lines: [{ itemId: x.burger.id, qty: 1 }] })).body.data.data.subtotal).toBe(10000);
    expect((await order(s, { type: 'takeaway', branchId: b2.id, lines: [{ itemId: x.fries.id, qty: 1 }] })).body.error.code).toBe('NOT_AVAILABLE');
  });
  it('purchase ordered then received into a branch; a return lowers stock and what we owe; payments, sales and stock land in the journal', async () => {
    const s = await tenantClient(ctx.app, 'rg-a', 'restaurant'); const x = await seed(s);
    const br = (await s.create('branch', { name: 'Nasr City' })).body.data; const sup = (await s.create('supplier', { name: 'Meat Co' })).body.data;
    const pu = (await s.create('purchase', { supplierId: sup.id, branchId: br.id, lines: [{ ingredientId: x.beef.id, qty: 1000, unitCost: 12 }] })).body.data;
    expect((await s.patch('purchase', pu.id, { status: 'ordered' })).status).toBe(200); expect((await s.patch('purchase', pu.id, { status: 'received' })).status).toBe(200);
    expect((await s.list('branchStockLedger', `?branchId=${br.id}`)).body.data[0].data.delta).toBe(1000);
    expect((await s.create('purchaseReturn', { purchaseId: pu.id, reason: 'Spoiled', lines: [{ ingredientId: x.beef.id, qty: 1500 }] })).body.error.code).toBe('RETURN_TOO_MUCH');
    const rt = (await s.create('purchaseReturn', { purchaseId: pu.id, reason: 'Spoiled', lines: [{ ingredientId: x.beef.id, qty: 200 }] })).body.data; expect(rt.data.amount).toBe(2400);
    expect((await s.get('ingredient', x.beef.id)).body.data.data.stock).toBe(5000 + 1000 - 200);
    expect((await s.create('supplierPayment', { purchaseId: pu.id, amount: 10000, method: 'cash' })).body.error.code).toBe('OVERPAYMENT'); // 12,000 - 2,400 returned
    expect((await s.create('supplierPayment', { purchaseId: pu.id, amount: 9600, method: 'bank' })).status).toBe(201);
    expect((await s.get('purchase', pu.id)).body.data.data.paymentStatus).toBe('paid'); expect((await s.kpis()).supplierDue).toBe(0);
    const o = (await order(s, { type: 'takeaway', lines: [{ itemId: x.burger.id, qty: 1 }], taxBp: 1400 })).body.data;
    await s.patch('order', o.id, { status: 'preparing' }); await s.patch('order', o.id, { paymentStatus: 'paid', paymentMethod: 'cash' });
    const acc = (await s.agent.get('/api/v1/tenant/auto/accounting')).body.data;
    const bal = (code: string) => acc.trialBalance.rows.find((r: { code: string }) => r.code === code)?.balance ?? 0;
    expect(bal('1000')).toBe(11400); expect(bal('4000')).toBe(-10000); expect(bal('2100')).toBe(-1400); // till, sales, tax owed
    expect(bal('1010')).toBe(-9600); expect(bal('2000')).toBe(0); expect(bal('5000')).toBe(1500); // supplier paid from the bank; burger cost 150 g x 10
    expect(acc.balanceSheet.balanced).toBe(true);
  });
  it('points by phone: earned when paid, redeemed on the next order, refunded if it is cancelled', async () => {
    const s = await tenantClient(ctx.app, 'rg-a', 'restaurant'); const x = await seed(s);
    await s.create('loyaltyRule', { name: 'Std', earnPer: 1000, earnPoints: 1, pointValue: 100 });
    const a = (await order(s, { type: 'takeaway', customerName: 'Sara', customerPhone: '010 1234 5678', lines: [{ itemId: x.burger.id, qty: 2 }] })).body.data;
    await s.patch('order', a.id, { paymentStatus: 'paid', paymentMethod: 'card' });
    const c = (await s.list('customer', '?q=01012345678')).body.data[0]; expect(c.data).toMatchObject({ name: 'Sara', points: 20, visits: 1, spend: 20000 });
    expect((await order(s, { type: 'takeaway', customerPhone: '01012345678', redeemPoints: 50, lines: [{ itemId: x.fries.id, qty: 1 }] })).body.error.code).toBe('INSUFFICIENT_POINTS');
    const b = (await order(s, { type: 'takeaway', customerPhone: '01012345678', redeemPoints: 15, lines: [{ itemId: x.fries.id, qty: 1 }] })).body.data;
    expect(b.data).toMatchObject({ pointsDiscount: 1500, total: 2500, customerId: c.id }); expect((await s.get('customer', c.id)).body.data.data.points).toBe(5);
    await s.patch('order', b.id, { status: 'cancelled' }); expect((await s.get('customer', c.id)).body.data.data.points).toBe(20);
  });
  it('usage: theoretical from the recipes sold against actual with waste and count losses', async () => {
    const s = await tenantClient(ctx.app, 'rg-a', 'restaurant'); const x = await seed(s);
    const o = (await order(s, { type: 'takeaway', lines: [{ itemId: x.burger.id, qty: 4 }] })).body.data; await s.patch('order', o.id, { status: 'preparing' });
    await s.create('ingredientMovement', { ingredientId: x.beef.id, type: 'waste', qty: 60, reason: 'dropped' });
    await s.create('stockCount', { ingredientId: x.beef.id, countedQty: 4300 }); // book 4,340 → 40 g missing
    const u = (await s.agent.get(`${R}/usage`)).body.data; const beef = u.rows.find((r: { name: string }) => r.name === 'Beef');
    expect(beef).toMatchObject({ theoretical: 600, waste: 60, countLoss: 40, actual: 700, variance: 100, variancePct: 16.7, purchased: 0 });
    expect(u.lossCost).toBe(1000);
  });
});
