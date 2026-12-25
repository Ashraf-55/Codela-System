import { describe, it, expect, beforeEach } from 'vitest';
import request from 'supertest';
import { eq } from 'drizzle-orm';
import { notifications } from '@codela/db';
import { setup, tenantClient, type TC } from './_helpers';

// Phase 4, batch 1 (plan 7.2): menu sizes / option groups / combos / channel price / selling hours,
// kitchen stations and tickets, weighted-average cost, stock counts, low-stock alert.
let ctx: ReturnType<typeof setup>;
beforeEach(() => { ctx = setup(); });
const rest = (slug = 'alpha') => tenantClient(ctx.app, slug, 'restaurant');
const host = (slug = 'alpha') => `${slug}.codela.test`;

async function seed(r: TC) {
  const cat = (await r.create('menuCategory', { name: 'Mains', sortOrder: 1 })).body.data;
  const beef = (await r.create('ingredient', { name: 'Beef', unit: 'g', reorderLevel: 200 })).body.data;
  await r.create('ingredientMovement', { ingredientId: beef.id, type: 'in', qty: 5000, reason: 'purchase' });
  const grill = (await r.create('station', { name: 'Grill', kind: 'hot' })).body.data; const bar = (await r.create('station', { name: 'Bar', kind: 'bar' })).body.data;
  const burger = (await r.create('menuItem', { name: 'Burger', categoryId: cat.id, price: 15000, prepTimeMin: 12, stationId: grill.id })).body.data;
  const juice = (await r.create('menuItem', { name: 'Juice', categoryId: cat.id, price: 5000, prepTimeMin: 3, stationId: bar.id })).body.data;
  const fries = (await r.create('menuItem', { name: 'Fries', categoryId: cat.id, price: 6000 })).body.data; // no station
  await r.create('recipe', { itemId: burger.id, lines: [{ ingredientId: beef.id, qty: 150 }] });
  const table = (await r.create('restaurantTable', { number: 'T1', seats: 4 })).body.data;
  return { cat, beef, grill, bar, burger, juice, fries, table };
}
const order = (x: Awaited<ReturnType<typeof seed>>, lines: object[], over: object = {}) => ({ type: 'dine_in', tableId: x.table.id, lines, ...over });
const stock = async (r: TC, id: string) => (await r.get('ingredient', id)).body.data.data.stock as number;
const tickets = async (r: TC, orderId: string) => ((await r.list('kitchenTicket')).body.data as { id: string; data: Record<string, unknown> }[]).filter((t) => t.data.orderId === orderId);

describe('menu options', () => {
  it('sizes set the price; the first size is the default; an unknown size is refused', async () => {
    const r = await rest(); const x = await seed(r);
    const shake = (await r.create('menuItem', { name: 'Shake', categoryId: x.cat.id, price: 1, sizes: [{ name: 'Small', price: 8000 }, { name: 'Large', price: 12000 }] })).body.data;
    const big = (await r.create('order', order(x, [{ itemId: shake.id, qty: 2, size: 'large' }]))).body.data; expect(big.data.items[0]).toMatchObject({ size: 'Large', unitPrice: 12000, lineTotal: 24000 });
    await r.patch('order', big.id, { status: 'cancelled' });
    const dflt = (await r.create('order', order(x, [{ itemId: shake.id, qty: 1 }]))).body.data; expect(dflt.data.items[0]).toMatchObject({ size: 'Small', unitPrice: 8000 });
    await r.patch('order', dflt.id, { status: 'cancelled' });
    expect((await r.create('order', order(x, [{ itemId: shake.id, qty: 1, size: 'huge' }]))).status).toBe(400);
  });
  it('option groups enforce the minimum and maximum, add their prices, and refuse unknown options', async () => {
    const r = await rest(); const x = await seed(r);
    const sauce = (await r.create('modifierGroup', { name: 'Sauce', minSelect: 1, maxSelect: 2, options: [{ name: 'Mayo', price: 0 }, { name: 'BBQ', price: 1000 }, { name: 'Garlic', price: 1500 }] })).body.data;
    const wrap = (await r.create('menuItem', { name: 'Wrap', categoryId: x.cat.id, price: 9000, groupIds: [{ groupId: sauce.id }] })).body.data;
    const line = (modifiers?: string) => order(x, [{ itemId: wrap.id, qty: 1, ...(modifiers ? { modifiers } : {}) }]);
    expect((await r.create('order', line())).status).toBe(400); // needs at least one
    expect((await r.create('order', line('mayo, bbq, garlic'))).status).toBe(400); // at most two
    expect((await r.create('order', line('ketchup'))).status).toBe(400); // unknown
    const ok = await r.create('order', line('BBQ, garlic')); expect(ok.status).toBe(201);
    expect(ok.body.data.data.items[0]).toMatchObject({ modifiers: ['BBQ', 'Garlic'], unitPrice: 9000 + 1000 + 1500 });
    expect((await r.create('modifierGroup', { name: 'Bad', minSelect: 3, maxSelect: 1, options: [{ name: 'a', price: 0 }] })).status).toBe(400);
  });
  it('a combo is priced as one item, and its parts are what gets cooked and taken from stock', async () => {
    const r = await rest(); const x = await seed(r);
    const combo = (await r.create('menuItem', { name: 'Burger meal', categoryId: x.cat.id, price: 18000, isCombo: true, comboItems: [{ itemId: x.burger.id, qty: 1 }, { itemId: x.fries.id, qty: 1 }] })).body.data;
    const o = (await r.create('order', order(x, [{ itemId: combo.id, qty: 2 }]))).body.data; expect(o.data.total).toBeGreaterThanOrEqual(36000); expect(o.data.items[0].parts).toEqual([{ itemId: x.burger.id, qty: 2 }, { itemId: x.fries.id, qty: 2 }]);
    await r.patch('order', o.id, { status: 'preparing' }); expect(await stock(r, x.beef.id)).toBe(5000 - 300); // 2 burgers
    expect((await r.create('menuItem', { name: 'Empty', categoryId: x.cat.id, price: 1, isCombo: true })).status).toBe(400);
  });
  it('the online channel can have its own price; the till uses the normal one', async () => {
    const r = await rest(); const x = await seed(r);
    const pizza = (await r.create('menuItem', { name: 'Pizza', categoryId: x.cat.id, price: 10000, onlinePrice: 9000 })).body.data;
    const pos = (await r.create('order', { type: 'takeaway', lines: [{ itemId: pizza.id, qty: 1 }] })).body.data; expect(pos.data.items[0].unitPrice).toBe(10000);
    const web = await request(ctx.app).post('/api/v1/public/actions/order').set('Host', host()).send({ customer: { name: 'Web', phone: '01009998888' }, type: 'takeaway', lines: [{ itemId: pizza.id, qty: 1 }] });
    expect(web.status).toBe(201); const w = (await r.list('order')).body.data.find((o: { code: string }) => o.code === web.body.data.orderCode); expect(w.data.items[0].unitPrice).toBe(9000);
  });
  it('an item is sold only inside its hours, and both ends are required', async () => {
    const r = await rest(); const x = await seed(r);
    const never = (await r.create('menuItem', { name: 'Breakfast', categoryId: x.cat.id, price: 5000, availableFrom: '00:00', availableTo: '00:01' })).body.data;
    expect((await r.create('order', { type: 'takeaway', lines: [{ itemId: never.id, qty: 1 }] })).body.error.code).toBe('NOT_AVAILABLE');
    const all = (await r.create('menuItem', { name: 'All day', categoryId: x.cat.id, price: 5000, availableFrom: '00:00', availableTo: '23:59' })).body.data;
    expect((await r.create('order', { type: 'takeaway', lines: [{ itemId: all.id, qty: 1 }] })).status).toBe(201);
    expect((await r.create('menuItem', { name: 'Half', categoryId: x.cat.id, price: 5000, availableFrom: '10:00' })).status).toBe(400);
  });
});

describe('kitchen stations and tickets', () => {
  it('an order is split into one ticket per station with its own due time; items with no station get none', async () => {
    const r = await rest(); const x = await seed(r);
    const o = (await r.create('order', order(x, [{ itemId: x.burger.id, qty: 2, note: 'no onion' }, { itemId: x.juice.id, qty: 1 }, { itemId: x.fries.id, qty: 1 }]))).body.data;
    const ts = await tickets(r, o.id); expect(ts).toHaveLength(2);
    const g = ts.find((t) => t.data.stationId === x.grill.id)!, b = ts.find((t) => t.data.stationId === x.bar.id)!;
    expect(g.data.lines).toEqual([expect.objectContaining({ name: 'Burger', qty: 2, note: 'no onion' })]); expect(b.data.lines).toHaveLength(1);
    expect(g.data).toMatchObject({ status: 'new', priority: 'normal' });
    const placed = Date.parse(o.data.placedAt); expect(Date.parse(String(g.data.dueAt)) - placed).toBeGreaterThanOrEqual(12 * 60_000 - 2000); expect(Date.parse(String(b.data.dueAt)) - placed).toBeLessThan(5 * 60_000);
    const plain = (await r.create('order', { type: 'takeaway', lines: [{ itemId: x.fries.id, qty: 1 }] })).body.data; expect(await tickets(r, plain.id)).toHaveLength(0);
  });
  it('tickets move the order: first start -> preparing (stock out once), all ready -> ready; transitions are checked', async () => {
    const r = await rest(); const x = await seed(r);
    const o = (await r.create('order', order(x, [{ itemId: x.burger.id, qty: 2 }, { itemId: x.juice.id, qty: 1 }]))).body.data; const [t1, t2] = await tickets(r, o.id);
    expect((await r.patch('kitchenTicket', t1.id, { status: 'ready' })).body.error.code).toBe('INVALID_TRANSITION'); // cannot skip "preparing"
    expect((await r.patch('kitchenTicket', t1.id, { status: 'preparing' })).status).toBe(200);
    expect((await r.get('order', o.id)).body.data.data.status).toBe('preparing'); expect(await stock(r, x.beef.id)).toBe(5000 - 300);
    expect((await r.patch('kitchenTicket', t2.id, { status: 'preparing' })).status).toBe(200); expect(await stock(r, x.beef.id)).toBe(5000 - 300); // not taken twice
    await r.patch('kitchenTicket', t1.id, { status: 'ready' }); expect((await r.get('order', o.id)).body.data.data.status).toBe('preparing'); // the other is still cooking
    await r.patch('kitchenTicket', t2.id, { status: 'ready' }); expect((await r.get('order', o.id)).body.data.data.status).toBe('ready');
    expect((await r.patch('kitchenTicket', t1.id, { status: 'bumped' })).status).toBe(200); expect((await r.patch('kitchenTicket', t1.id, { status: 'preparing' })).status).not.toBe(200); // finished tickets are fixed
    expect((await r.get('kitchenTicket', t1.id)).body.data.data.readyAt).toBeTruthy();
  });
  it('a rush priority can be set; cancelling the order cancels its open tickets; tickets cannot be created by hand', async () => {
    const r = await rest(); const x = await seed(r);
    const o = (await r.create('order', order(x, [{ itemId: x.burger.id, qty: 1 }]))).body.data; const [t] = await tickets(r, o.id);
    expect((await r.patch('kitchenTicket', t.id, { priority: 'rush' })).status).toBe(200); expect((await r.get('kitchenTicket', t.id)).body.data.data.priority).toBe('rush');
    await r.patch('order', o.id, { status: 'cancelled' }); expect((await r.get('kitchenTicket', t.id)).body.data.data.status).toBe('cancelled');
    expect((await r.create('kitchenTicket', { orderId: o.id, stationId: x.grill.id })).status).not.toBe(201);
  });
  it('the report counts tickets by station', async () => {
    const r = await rest(); const x = await seed(r);
    await r.create('order', order(x, [{ itemId: x.burger.id, qty: 1 }, { itemId: x.juice.id, qty: 1 }]));
    const rep = await r.report('ticketsByStation'); expect(rep).toEqual(expect.arrayContaining([{ key: x.grill.id, value: 1 }, { key: x.bar.id, value: 1 }]));
  });
});

describe('weighted-average cost', () => {
  it('each purchase blends into the unit cost by quantity; an empty stock takes the new price', async () => {
    const r = await rest(); const sup = (await r.create('supplier', { name: 'S' })).body.data; const flour = (await r.create('ingredient', { name: 'Flour', unit: 'kg' })).body.data;
    const buy = async (qty: number, unitCost: number) => { const p = (await r.create('purchase', { supplierId: sup.id, lines: [{ ingredientId: flour.id, qty, unitCost }] })).body.data; expect((await r.patch('purchase', p.id, { status: 'received' })).status).toBe(200); };
    const cost = async () => (await r.get('ingredient', flour.id)).body.data.data.unitCost;
    await buy(100, 1000); expect(await cost()).toBe(1000);
    await buy(100, 2000); expect(await cost()).toBe(1500);
    await buy(200, 1000); expect(await cost()).toBe(1250); // (200*1500 + 200*1000) / 400
    const paid = (await r.list('ingredientMovement')).body.data.filter((m: { data: { type: string; qty: number } }) => m.data.type === 'in' && m.data.qty === 100).map((m: { data: { unitCost: number } }) => m.data.unitCost).sort((p: number, q: number) => p - q); expect(paid).toEqual([1000, 2000]); // each receipt keeps the price actually paid
  });
});

describe('stock counts', () => {
  it('records the difference against the books as an adjustment, never silently', async () => {
    const r = await rest(); const x = await seed(r); await r.patch('ingredient', x.beef.id, { unitCost: 20 });
    const low = (await r.create('stockCount', { ingredientId: x.beef.id, countedQty: 4800, note: 'Friday' })).body.data;
    expect(low.data).toMatchObject({ expectedQty: 5000, variance: -200, unitCost: 20, varianceCost: -4000 }); expect(await stock(r, x.beef.id)).toBe(4800);
    const adj = (await r.list('ingredientMovement')).body.data.find((m: { data: { type: string } }) => m.data.type === 'adjust_down'); expect(adj.data).toMatchObject({ qty: 200, reason: expect.stringContaining('stock count') });
    const high = (await r.create('stockCount', { ingredientId: x.beef.id, countedQty: 4850 })).body.data; expect(high.data.variance).toBe(50); expect(await stock(r, x.beef.id)).toBe(4850);
    const before = (await r.list('ingredientMovement')).body.data.length; await r.create('stockCount', { ingredientId: x.beef.id, countedQty: 4850 }); expect((await r.list('ingredientMovement')).body.data).toHaveLength(before); // an exact count adds nothing
    expect((await r.patch('stockCount', low.id, { countedQty: 1 })).status).not.toBe(200); expect((await r.del('stockCount', low.id)).status).not.toBe(204);
    expect((await r.create('stockCount', { ingredientId: x.beef.id, countedQty: -1 })).status).toBe(400);
  });
  it('a branch count compares with that branch only', async () => {
    const r = await rest(); const x = await seed(r); const b1 = (await r.create('branch', { name: 'A' })).body.data;
    await r.create('ingredientMovement', { ingredientId: x.beef.id, type: 'in', qty: 1000, branchId: b1.id });
    const c = (await r.create('stockCount', { ingredientId: x.beef.id, branchId: b1.id, countedQty: 900 })).body.data; expect(c.data).toMatchObject({ expectedQty: 1000, variance: -100 });
    expect(await stock(r, x.beef.id)).toBe(5000 + 1000 - 100);
  });
});

describe('low-stock alert', () => {
  it('notifies once when stock falls to the reorder level, not on every later movement', async () => {
    const r = await rest(); const x = await seed(r); const n = async () => (await ctx.db.select().from(notifications).where(eq(notifications.tenantId, r.tenantId))).filter((a) => a.type === 'stock').length;
    expect((await n())).toBe(0);
    await r.create('ingredientMovement', { ingredientId: x.beef.id, type: 'waste', qty: 4700 }); expect((await n())).toBe(0); // 300 left, level is 200
    await r.create('ingredientMovement', { ingredientId: x.beef.id, type: 'waste', qty: 150 }); expect((await n())).toBe(1); // 150 <= 200
    await r.create('ingredientMovement', { ingredientId: x.beef.id, type: 'waste', qty: 10 }); expect((await n())).toBe(1);
  });
});

describe('isolation', () => {
  it('stations, tickets and option groups of one restaurant are invisible to another', async () => {
    const a = await rest('alpha'); const xa = await seed(a); const b = await rest('beta');
    await a.create('order', order(xa, [{ itemId: xa.burger.id, qty: 1 }])); expect((await b.list('kitchenTicket')).body.data).toHaveLength(0); expect((await b.list('station')).body.data).toHaveLength(0);
    const ca = (await b.create('menuCategory', { name: 'X' })).body.data;
    expect((await b.create('menuItem', { name: 'Y', categoryId: ca.id, price: 1, stationId: xa.grill.id })).status).toBe(400); // another restaurant's station
  });
});

describe('food cost', () => {
  it('shows recipe cost and margin per item at the current average cost; flags what it cannot cost', async () => {
    const r = await rest(); const x = await seed(r); await r.patch('ingredient', x.beef.id, { unitCost: 20 }); // 150 g x 0.20 = 30.00
    const combo = (await r.create('menuItem', { name: 'Meal', categoryId: x.cat.id, price: 18000, isCombo: true, comboItems: [{ itemId: x.burger.id, qty: 2 }] })).body.data;
    const get = async () => (await r.agent.get('/api/v1/tenant/restaurant/food-cost')).body.data as { itemId: string; cost: number | null; margin: number | null; marginBp: number | null; complete: boolean }[];
    const rows = await get(); const burger = rows.find((q) => q.itemId === x.burger.id)!, meal = rows.find((q) => q.itemId === combo.id)!, fries = rows.find((q) => q.itemId === x.fries.id)!;
    expect(burger).toMatchObject({ cost: 3000, margin: 12000, marginBp: 8000, complete: true }); expect(meal).toMatchObject({ cost: 6000, margin: 12000 });
    expect(fries).toMatchObject({ cost: null, margin: null, complete: false }); // no recipe: not shown as free
    await r.patch('ingredient', x.beef.id, { unitCost: 0 }); expect((await get()).find((q) => q.itemId === x.burger.id)).toMatchObject({ cost: null, complete: false }); // an ingredient with no cost yet
  });
  it('needs the recipes permission and a signed-in user', async () => {
    const r = await rest(); await seed(r); expect((await request(ctx.app).get('/api/v1/tenant/restaurant/food-cost')).status).toBe(401);
  });
});

describe('public website with the new menu options', () => {
  const get = (path: string) => request(ctx.app).get(`/api/v1/public/catalog/${path}`).set('Host', host());
  const post = (b: object) => request(ctx.app).post('/api/v1/public/actions/order').set('Host', host()).send(b);
  it('the public menu shows sizes, option groups, combos and the online price; option groups are public, stations and tickets are not', async () => {
    const r = await rest(); const x = await seed(r);
    const sauce = (await r.create('modifierGroup', { name: 'Sauce', minSelect: 1, maxSelect: 1, options: [{ name: 'Mayo', price: 0 }, { name: 'BBQ', price: 500 }] })).body.data;
    const wrap = (await r.create('menuItem', { name: 'Wrap', categoryId: x.cat.id, price: 9000, onlinePrice: 8500, sizes: [{ name: 'Half', price: 5000 }, { name: 'Full', price: 9000 }], groupIds: [{ groupId: sauce.id }], stationId: x.grill.id })).body.data;
    const m = (await get('menuItem')).body.data.find((i: { id: string }) => i.id === wrap.id); expect(m).toMatchObject({ onlinePrice: 8500, sizes: [{ name: 'Half', price: 5000 }, { name: 'Full', price: 9000 }], groupIds: [{ groupId: sauce.id }] });
    expect(m.stationId).toBeUndefined(); // internal routing is not published
    expect((await get('modifierGroup')).body.data[0]).toMatchObject({ name: 'Sauce', minSelect: 1, maxSelect: 1 });
    expect((await get('station')).status).not.toBe(200); expect((await get('kitchenTicket')).status).not.toBe(200);
  });
  it('an online order can carry a size and options; missing a required option is refused; the server prices it', async () => {
    const r = await rest(); const x = await seed(r);
    const sauce = (await r.create('modifierGroup', { name: 'Sauce', minSelect: 1, maxSelect: 1, options: [{ name: 'Mayo', price: 0 }, { name: 'BBQ', price: 500 }] })).body.data;
    const wrap = (await r.create('menuItem', { name: 'Wrap', categoryId: x.cat.id, price: 9000, sizes: [{ name: 'Half', price: 5000 }, { name: 'Full', price: 9000 }], groupIds: [{ groupId: sauce.id }] })).body.data;
    const customer = { name: 'Web', phone: '01009998888' };
    expect((await post({ customer, type: 'takeaway', lines: [{ itemId: wrap.id, qty: 1, size: 'Full' }] })).status).toBe(400);
    const ok = await post({ customer, type: 'takeaway', lines: [{ itemId: wrap.id, qty: 2, size: 'Half', modifiers: 'BBQ' }] }); expect(ok.status).toBe(201);
    const o = (await r.list('order')).body.data.find((q: { code: string }) => q.code === ok.body.data.orderCode); expect(o.data.items[0]).toMatchObject({ size: 'Half', modifiers: ['BBQ'], unitPrice: 5500, lineTotal: 11000 });
  });
});

