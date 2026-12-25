import { describe, it, expect, beforeEach } from 'vitest';
import request from 'supertest';
import { setup, tenantClient, onTier, type TC } from './_helpers';

// Phase 5, batch 2 (plan 7.3): branch warehouses, transfers with a hold and "in transit", counts, partial receipts, approval, alternatives.
let ctx: ReturnType<typeof setup>;
beforeEach(() => { ctx = setup(); });
const shop = (slug = 'alpha') => tenantClient(ctx.app, slug, 'automotive');
const host = (slug = 'alpha') => `${slug}.codela.test`;

async function seed(g: TC) {
  await onTier(ctx.db, g, 'professional'); // more than one branch: needs more than Starter's limit
  const maadi = (await g.create('branch', { name: 'Maadi' })).body.data; const nasr = (await g.create('branch', { name: 'Nasr City' })).body.data;
  const filter = (await g.create('sparePart', { sku: 'OF-1', name: 'Oil filter', price: 8000, cost: 5000 })).body.data;
  const cust = (await g.create('customer', { name: 'Garage Co', phone: '01001234567' })).body.data;
  return { maadi, nasr, filter, cust };
}
const mv = (g: TC, partId: string, type: string, qty: number, branchId?: string) => g.create('partMovement', { partId, type, qty, reason: 't', ...(branchId ? { branchId } : {}) });
const total = async (g: TC, id: string) => (await g.get('sparePart', id)).body.data.data.stock as number;
const balance = async (g: TC, partId: string, branchId: string) => ((await g.list('partBranchLedger', `?partId=${partId}&branchId=${branchId}&pageSize=100`)).body.data as { data: { delta: number } }[]).reduce((a, r) => a + r.data.delta, 0);
const transfer = (g: TC, x: Awaited<ReturnType<typeof seed>>, qty: number, over: object = {}) => g.create('partTransfer', { fromBranchId: x.maadi.id, toBranchId: x.nasr.id, lines: [{ partId: x.filter.id, qty }], ...over });
const step = async (g: TC, id: string, ...st: string[]) => { for (const s of st) expect((await g.patch('partTransfer', id, { status: s })).status, s).toBe(200); };

describe('branch stock', () => {
  it('a branch movement draws only on that branch; unassigned stock is what is left outside any branch', async () => {
    const g = await shop(); const x = await seed(g);
    await mv(g, x.filter.id, 'in', 10); await mv(g, x.filter.id, 'in', 6, x.maadi.id); // 10 unassigned + 6 in Maadi = 16
    expect(await total(g, x.filter.id)).toBe(16); expect(await balance(g, x.filter.id, x.maadi.id)).toBe(6);
    expect((await mv(g, x.filter.id, 'out', 7, x.maadi.id)).body.error.code).toBe('INSUFFICIENT_STOCK'); // Maadi has 6
    expect((await mv(g, x.filter.id, 'out', 11)).body.error.code).toBe('INSUFFICIENT_STOCK'); // 10 outside branches
    expect((await mv(g, x.filter.id, 'out', 10)).status).toBe(201); expect((await mv(g, x.filter.id, 'out', 6, x.maadi.id)).status).toBe(201); expect(await total(g, x.filter.id)).toBe(0);
    expect((await g.list('partBranchLedger')).body.data.length).toBe(2); expect((await g.patch('partBranchLedger', (await g.list('partBranchLedger')).body.data[0].id, { delta: 99 })).status).not.toBe(200);
  });
  it('a sale from a branch takes only that branch\'s stock, and a return puts it back there', async () => {
    const g = await shop(); const x = await seed(g); await mv(g, x.filter.id, 'in', 3, x.maadi.id); await mv(g, x.filter.id, 'in', 5, x.nasr.id);
    const body = (qty: number, branchId: string) => ({ branchId, customerId: x.cust.id, lines: [{ partId: x.filter.id, qty }] });
    expect((await g.create('sale', body(4, x.maadi.id))).body.error.code).toBe('INSUFFICIENT_STOCK'); // 8 in total, but only 3 at Maadi
    const s = (await g.create('sale', body(3, x.maadi.id))).body.data; expect(await balance(g, x.filter.id, x.maadi.id)).toBe(0); expect(await balance(g, x.filter.id, x.nasr.id)).toBe(5);
    await g.create('saleReturn', { saleId: s.id, lines: [{ partId: x.filter.id, qty: 2 }], reason: 'x' }); expect(await balance(g, x.filter.id, x.maadi.id)).toBe(2);
    expect((await g.create('sale', { customerId: x.cust.id, lines: [{ partId: x.filter.id, qty: 1 }] })).body.error.code).toBe('INSUFFICIENT_STOCK'); // nothing unassigned
  });
  it('the last piece at a branch sells once', async () => {
    const g = await shop(); const x = await seed(g); await mv(g, x.filter.id, 'in', 1, x.maadi.id);
    const [a, b] = await Promise.all([1, 2].map(() => g.create('sale', { branchId: x.maadi.id, customerId: x.cust.id, lines: [{ partId: x.filter.id, qty: 1 }] })));
    expect([a.status, b.status].sort()).toEqual([201, 409]);
  });
});

describe('transfers between branches', () => {
  it('goes requested -> approved (held) -> in transit (left the source) -> received (joined the target); the total never changes', async () => {
    const g = await shop(); const x = await seed(g); await mv(g, x.filter.id, 'in', 10, x.maadi.id);
    const t = (await transfer(g, x, 4)).body.data; expect(t.data.status).toBe('requested'); expect(t.data.requestedAt).toBeTruthy();
    await step(g, t.id, 'approved'); expect(await balance(g, x.filter.id, x.maadi.id)).toBe(10); // still on the shelf...
    expect((await g.create('sale', { branchId: x.maadi.id, customerId: x.cust.id, lines: [{ partId: x.filter.id, qty: 7 }] })).body.error.code).toBe('INSUFFICIENT_STOCK'); // ...but 4 are held, 6 can be sold
    expect((await g.create('sale', { branchId: x.maadi.id, customerId: x.cust.id, lines: [{ partId: x.filter.id, qty: 6 }] })).status).toBe(201);
    expect((await mv(g, x.filter.id, 'out', 1, x.maadi.id)).body.error.code).toBe('INSUFFICIENT_STOCK'); // the hold also protects against manual movements
    await step(g, t.id, 'in_transit'); expect(await balance(g, x.filter.id, x.maadi.id)).toBe(0); expect(await balance(g, x.filter.id, x.nasr.id)).toBe(0); expect(await total(g, x.filter.id)).toBe(4); // on the road, owned by the shop
    await step(g, t.id, 'received'); expect(await balance(g, x.filter.id, x.nasr.id)).toBe(4); expect(await total(g, x.filter.id)).toBe(4);
    const done = (await g.get('partTransfer', t.id)).body.data.data; expect(done.shippedAt && done.receivedAt && done.approvedAt).toBeTruthy();
    expect((await g.patch('partTransfer', t.id, { status: 'cancelled' })).status).toBe(409); // finished
  });
  it('checks stock at the request and again at approval, refuses nonsense and keeps the lines fixed', async () => {
    const g = await shop(); const x = await seed(g); await mv(g, x.filter.id, 'in', 5, x.maadi.id);
    expect((await transfer(g, x, 6)).body.error.code).toBe('INSUFFICIENT_STOCK'); expect((await transfer(g, x, 1, { toBranchId: x.maadi.id })).status).toBe(400);
    expect((await g.create('partTransfer', { fromBranchId: x.maadi.id, toBranchId: x.nasr.id, lines: [{ partId: x.filter.id, qty: 1 }, { partId: x.filter.id, qty: 1 }] })).status).toBe(400);
    const a = (await transfer(g, x, 4)).body.data; const b = (await transfer(g, x, 4)).body.data; // both look fine on their own...
    await step(g, a.id, 'approved'); expect((await g.patch('partTransfer', b.id, { status: 'approved' })).body.error.code).toBe('INSUFFICIENT_STOCK'); // ...only one can hold the stock
    expect((await g.patch('partTransfer', a.id, { lines: [{ partId: x.filter.id, qty: 1 }] })).body.error.code).toBe('IMMUTABLE');
    expect((await g.patch('partTransfer', a.id, { status: 'received' })).body.error.code).toBe('INVALID_TRANSITION'); // cannot skip "in transit"
    expect((await g.patch('partTransfer', a.id, { status: 'requested' })).body.error.code).toBe('INVALID_TRANSITION');
  });
  it('rejecting or cancelling before shipping releases the hold; cancelling in transit sends the goods back to the source', async () => {
    const g = await shop(); const x = await seed(g); await mv(g, x.filter.id, 'in', 5, x.maadi.id);
    const a = (await transfer(g, x, 5)).body.data; await step(g, a.id, 'approved'); await step(g, a.id, 'cancelled'); expect((await g.create('sale', { branchId: x.maadi.id, customerId: x.cust.id, lines: [{ partId: x.filter.id, qty: 5 }] })).status).toBe(201); // hold released
    await mv(g, x.filter.id, 'in', 5, x.maadi.id); const r = (await transfer(g, x, 2)).body.data; await step(g, r.id, 'rejected'); expect((await g.patch('partTransfer', r.id, { status: 'approved' })).status).toBe(409);
    const b = (await transfer(g, x, 5)).body.data; await step(g, b.id, 'approved', 'in_transit'); expect(await balance(g, x.filter.id, x.maadi.id)).toBe(0);
    await step(g, b.id, 'cancelled'); expect(await balance(g, x.filter.id, x.maadi.id)).toBe(5); expect(await balance(g, x.filter.id, x.nasr.id)).toBe(0);
  });
  it("another shop cannot use this shop's branches", async () => {
    const a = await shop('alpha'); const xa = await seed(a); const b = await shop('beta'); const xb = await seed(b); await mv(a, xa.filter.id, 'in', 3, xa.maadi.id);
    expect((await b.create('partTransfer', { fromBranchId: xa.maadi.id, toBranchId: xb.nasr.id, lines: [{ partId: xb.filter.id, qty: 1 }] })).status).toBe(400);
    expect((await b.list('partTransfer')).body.data).toHaveLength(0); expect((await b.list('partBranchLedger')).body.data).toHaveLength(0);
  });
});

describe('counts', () => {
  it('compares with the unassigned stock or one branch and records the difference', async () => {
    const g = await shop(); const x = await seed(g); await mv(g, x.filter.id, 'in', 10); await mv(g, x.filter.id, 'in', 6, x.maadi.id);
    const c1 = (await g.create('partCount', { partId: x.filter.id, countedQty: 8 })).body.data; expect(c1.data).toMatchObject({ expectedQty: 10, variance: -2, varianceCost: -10000 }); expect(await total(g, x.filter.id)).toBe(14);
    const c2 = (await g.create('partCount', { partId: x.filter.id, branchId: x.maadi.id, countedQty: 7 })).body.data; expect(c2.data).toMatchObject({ expectedQty: 6, variance: 1 }); expect(await balance(g, x.filter.id, x.maadi.id)).toBe(7);
    const n = (await g.list('partMovement')).body.data.length; await g.create('partCount', { partId: x.filter.id, branchId: x.maadi.id, countedQty: 7 }); expect((await g.list('partMovement')).body.data).toHaveLength(n); // an exact count adds nothing
    expect((await g.patch('partCount', c1.id, { countedQty: 1 })).status).not.toBe(200); expect((await g.del('partCount', c1.id)).status).not.toBe(204);
  });
});

describe('purchase approval and partial receipts', () => {
  const po = async (g: TC, x: Awaited<ReturnType<typeof seed>>, qty = 10, unitCost = 7000) => { const sup = (await g.create('supplier', { name: `S${Math.random()}` })).body.data; return (await g.create('purchaseOrder', { supplierId: sup.id, lines: [{ partId: x.filter.id, qty, unitCost }] })).body.data; };
  it('draft -> awaiting approval -> approved; goods cannot be received before approval, and jumps are refused', async () => {
    const g = await shop(); const x = await seed(g); const p = await po(g, x);
    expect((await g.patch('purchaseOrder', p.id, { status: 'approved' })).body.error.code).toBe('INVALID_TRANSITION'); // must be sent for approval first
    expect((await g.patch('purchaseOrder', p.id, { status: 'partially_received' })).body.error.code).toBe('INVALID_TRANSITION'); // only a receipt can set this
    expect((await g.patch('purchaseOrder', p.id, { status: 'pending_approval' })).status).toBe(200);
    expect((await g.create('poReceipt', { purchaseOrderId: p.id, lines: [{ partId: x.filter.id, qty: 1 }] })).body.error.code).toBe('INVALID_TRANSITION'); // not yet approved
    expect((await g.patch('purchaseOrder', p.id, { status: 'received' })).body.error.code).toBe('INVALID_TRANSITION');
    expect((await g.patch('purchaseOrder', p.id, { status: 'approved' })).status).toBe(200);
  });
  it('receives in parts: the order becomes partly received, then received; never more than ordered; cost is averaged', async () => {
    const g = await shop(); const x = await seed(g); await mv(g, x.filter.id, 'in', 10); // 10 in stock at cost 5000
    const p = await po(g, x, 10, 7000); await g.patch('purchaseOrder', p.id, { status: 'pending_approval' }); await g.patch('purchaseOrder', p.id, { status: 'approved' });
    const r1 = await g.create('poReceipt', { purchaseOrderId: p.id, branchId: x.maadi.id, lines: [{ partId: x.filter.id, qty: 4 }] }); expect(r1.status).toBe(201);
    expect((await g.get('purchaseOrder', p.id)).body.data.data.status).toBe('partially_received'); expect(await total(g, x.filter.id)).toBe(14); expect(await balance(g, x.filter.id, x.maadi.id)).toBe(4);
    expect((await g.get('sparePart', x.filter.id)).body.data.data.cost).toBe(5571); // (10*5000 + 4*7000) / 14 = 5571.4, rounded
    expect((await g.create('poReceipt', { purchaseOrderId: p.id, lines: [{ partId: x.filter.id, qty: 7 }] })).body.error.code).toBe('RECEIVE_TOO_MANY'); // 6 still expected
    const other = (await g.create('sparePart', { sku: 'X', name: 'X', price: 1 })).body.data; expect((await g.create('poReceipt', { purchaseOrderId: p.id, lines: [{ partId: other.id, qty: 1 }] })).body.error.code).toBe('NOT_ORDERED');
    expect((await g.create('poReceipt', { purchaseOrderId: p.id, lines: [{ partId: x.filter.id, qty: 6 }] })).status).toBe(201);
    const done = (await g.get('purchaseOrder', p.id)).body.data.data; expect(done.status).toBe('received'); expect(done.receivedAt).toBeTruthy(); expect(await total(g, x.filter.id)).toBe(20);
    expect((await g.create('poReceipt', { purchaseOrderId: p.id, lines: [{ partId: x.filter.id, qty: 1 }] })).status).toBe(409); // closed
    expect((await g.patch('poReceipt', r1.body.data.id, { note: 'x' })).status).not.toBe(200);
  });
  it('marking an order received after a partial receipt takes in only what is still expected', async () => {
    const g = await shop(); const x = await seed(g); const p = await po(g, x, 10);
    await g.create('poReceipt', { purchaseOrderId: p.id, lines: [{ partId: x.filter.id, qty: 4 }] }); expect(await total(g, x.filter.id)).toBe(4);
    expect((await g.patch('purchaseOrder', p.id, { status: 'received' })).status).toBe(200); expect(await total(g, x.filter.id)).toBe(10); // not 14
  });
  it('a draft order can still be received whole, as before', async () => {
    const g = await shop(); const x = await seed(g); const p = await po(g, x, 5); expect((await g.patch('purchaseOrder', p.id, { status: 'received' })).status).toBe(200); expect(await total(g, x.filter.id)).toBe(5);
    expect((await g.patch('purchaseOrder', p.id, { status: 'cancelled' })).status).toBe(409);
  });
});

describe('alternative parts', () => {
  it('the counter and the public car search show active alternatives, without private prices', async () => {
    const g = await shop(); const x = await seed(g); const toyota = (await g.create('supportedMake', { make: 'Toyota' })).body.data;
    const alt = (await g.create('sparePart', { sku: 'OF-2', name: 'Oil filter (alt)', brand: 'Mann', price: 7000, wholesalePrice: 5500, cost: 3000 })).body.data; const dead = (await g.create('sparePart', { sku: 'OF-3', name: 'Old filter', price: 1, active: false })).body.data;
    await mv(g, alt.id, 'in', 2); await g.patch('sparePart', x.filter.id, { alternatives: [{ partId: alt.id }, { partId: dead.id }] }); await g.create('partFit', { partId: x.filter.id, makeId: toyota.id });
    const l = (await g.agent.get('/api/v1/tenant/auto/lookup?code=OF-1')).body.data; expect(l.alternatives).toEqual([expect.objectContaining({ sku: 'OF-2', price: 7000, inStock: true })]); expect(l.alternatives).toHaveLength(1);
    const r = await request(ctx.app).get(`/api/v1/public/actions/partsByCar?makeId=${toyota.id}`).set('Host', host()); const row = r.body.data[0];
    expect(row.alternatives).toEqual([expect.objectContaining({ sku: 'OF-2', price: 7000, inStock: true })]); expect(JSON.stringify(row)).not.toMatch(/5500|3000/);
  });
});
