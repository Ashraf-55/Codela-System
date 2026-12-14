import { describe, it, expect, beforeEach } from 'vitest';
import request from 'supertest';
import { setup, tenantClient, type TC } from './_helpers';

// Phase 5, batch 1 (plan 7.3): parts catalog, car models and fitment, counter sales, returns, credit sales, weighted-average cost.
let ctx: ReturnType<typeof setup>;
beforeEach(() => { ctx = setup(); });
const shop = (slug = 'alpha') => tenantClient(ctx.app, slug, 'automotive');
const host = (slug = 'alpha') => `${slug}.codela.test`;
const pub = (path: string, slug = 'alpha') => request(ctx.app).get(`/api/v1/public/actions/${path}`).set('Host', host(slug));
const stock = async (g: TC, id: string) => (await g.get('sparePart', id)).body.data.data.stock as number;

async function seed(g: TC) {
  const toyota = (await g.create('supportedMake', { make: 'Toyota' })).body.data; const kia = (await g.create('supportedMake', { make: 'Kia' })).body.data;
  const corolla = (await g.create('carModel', { makeId: toyota.id, name: 'Corolla', yearFrom: 2014, yearTo: 2022 })).body.data; const yaris = (await g.create('carModel', { makeId: toyota.id, name: 'Yaris' })).body.data;
  const filter = (await g.create('sparePart', { sku: 'OF-1', name: 'Oil filter', brand: 'Bosch', price: 8000, wholesalePrice: 6500, cost: 5000, oemNumber: '90915-YZZE1', unit: 'piece', shelf: 'A-3' })).body.data;
  const pads = (await g.create('sparePart', { sku: 'BP-1', name: 'Brake pads', brand: 'Brembo', price: 25000, cost: 15000, unit: 'set' })).body.data;
  await g.create('partMovement', { partId: filter.id, type: 'in', qty: 10, reason: 'opening' }); await g.create('partMovement', { partId: pads.id, type: 'in', qty: 4, reason: 'opening' });
  const cust = (await g.create('customer', { name: 'Garage Co', phone: '01001234567' })).body.data;
  return { toyota, kia, corolla, yaris, filter, pads, cust };
}

describe('parts catalog and lookup', () => {
  it('barcodes are unique across the shop; a scan, an SKU or an OEM number finds the part', async () => {
    const g = await shop(); const x = await seed(g);
    expect((await g.create('partBarcode', { partId: x.filter.id, code: '6281000000012' })).status).toBe(201); expect((await g.create('partBarcode', { partId: x.filter.id, code: '6281000000999' })).status).toBe(201); // several per part
    expect((await g.create('partBarcode', { partId: x.pads.id, code: '6281000000012' })).status).toBe(409); // never the same code on two parts
    const find = async (code: string) => g.agent.get(`/api/v1/tenant/auto/lookup?code=${encodeURIComponent(code)}`);
    for (const code of ['6281000000999', 'OF-1', '90915-YZZE1']) { const r = await find(code); expect(r.status, code).toBe(200); expect(r.body.data).toMatchObject({ id: x.filter.id, price: 8000, wholesalePrice: 6500, stock: 10, shelf: 'A-3' }); }
    expect((await find('nope')).status).toBe(404); expect((await request(ctx.app).get('/api/v1/tenant/auto/lookup?code=OF-1')).status).toBe(401);
    expect((await g.list('sparePart', '?q=90915')).body.data).toHaveLength(1); // OEM number is searchable
  });
  it('an inactive part is not found at the counter', async () => {
    const g = await shop(); const x = await seed(g); await g.patch('sparePart', x.filter.id, { active: false });
    expect((await g.agent.get('/api/v1/tenant/auto/lookup?code=OF-1')).status).toBe(404);
  });
});

describe('car models and fitment', () => {
  it('the public search shows only the parts that fit the chosen car', async () => {
    const g = await shop(); const x = await seed(g);
    await g.create('partFit', { partId: x.filter.id, makeId: x.toyota.id, modelId: x.corolla.id, yearFrom: 2015, yearTo: 2020, engine: '1.6' });
    await g.create('partFit', { partId: x.pads.id, makeId: x.toyota.id }); // every Toyota
    const names = (r: { body: { data: { name: string }[] } }) => r.body.data.map((p) => p.name).sort();
    expect(names(await pub(`partsByCar?makeId=${x.toyota.id}`))).toEqual(['Brake pads', 'Oil filter']);
    expect(names(await pub(`partsByCar?makeId=${x.toyota.id}&modelId=${x.corolla.id}&year=2018`))).toEqual(['Brake pads', 'Oil filter']);
    expect(names(await pub(`partsByCar?makeId=${x.toyota.id}&modelId=${x.corolla.id}&year=2010`))).toEqual(['Brake pads']); // filter does not fit a 2010
    expect(names(await pub(`partsByCar?makeId=${x.toyota.id}&modelId=${x.yaris.id}`))).toEqual(['Brake pads']); // the filter is Corolla only
    expect((await pub(`partsByCar?makeId=${x.kia.id}`)).body.data).toEqual([]);
    expect(names(await pub(`partsByCar?makeId=${x.toyota.id}&q=brem`))).toEqual(['Brake pads']);
    const row = (await pub(`partsByCar?makeId=${x.toyota.id}&q=oil`)).body.data[0]; expect(row).toMatchObject({ sku: 'OF-1', price: 8000, inStock: true, oemNumber: '90915-YZZE1' }); expect(JSON.stringify(row)).not.toContain('6500'); // wholesale and cost stay private
    expect((await pub(`partsByCar?makeId=nope`)).status).toBe(404); expect((await pub(`partsByCar?makeId=${x.toyota.id}&year=abc`)).status).toBe(400);
  });
  it('an inactive part is hidden; a model must belong to its make; year ranges must make sense', async () => {
    const g = await shop(); const x = await seed(g); await g.create('partFit', { partId: x.filter.id, makeId: x.toyota.id }); await g.patch('sparePart', x.filter.id, { active: false });
    expect((await pub(`partsByCar?makeId=${x.toyota.id}`)).body.data).toEqual([]);
    expect((await g.create('partFit', { partId: x.pads.id, makeId: x.kia.id, modelId: x.corolla.id })).status).toBe(400);
    expect((await g.create('partFit', { partId: x.pads.id, makeId: x.toyota.id, yearFrom: 2020, yearTo: 2010 })).status).toBe(400);
    expect((await g.create('carModel', { makeId: x.toyota.id, name: 'Bad', yearFrom: 2020, yearTo: 2010 })).status).toBe(400);
  });
  it('car models are public for the site selectors', async () => {
    const g = await shop(); const x = await seed(g);
    const r = await request(ctx.app).get(`/api/v1/public/catalog/carModel`).set('Host', host()); expect(r.status).toBe(200); expect(r.body.data.map((m: { name: string }) => m.name).sort()).toEqual(['Corolla', 'Yaris']); expect(x.corolla.id).toBeTruthy();
  });
});

describe('counter sales', () => {
  it('prices each line by tier, snapshots the cost, takes the stock out, and totals with discount and tax', async () => {
    const g = await shop(); const x = await seed(g);
    expect((await g.create('sale', { lines: [{ partId: x.filter.id, qty: 2 }] })).body.error.code).toBe('PAYMENT_SHORT'); // nothing paid and no customer: refused
    const ok = (await g.create('sale', { customerId: x.cust.id, lines: [{ partId: x.filter.id, qty: 2 }, { partId: x.pads.id, qty: 1 }], discount: 1000, taxBp: 1400, payments: [{ method: 'cash', amount: 30000 }, { method: 'card', amount: 8740 }] })).body.data;
    // subtotal 2*8000 + 25000 = 41000; minus 1000 = 40000; tax 14% = 5600; total 45600
    expect(ok.data).toMatchObject({ subtotal: 41000, tax: 5600, total: 45600, paidAmount: 38740, dueAmount: 6860, status: 'completed' });
    expect(ok.data.items[0]).toMatchObject({ unitPrice: 8000, unitCost: 5000, lineTotal: 16000 });
    expect(await stock(g, x.filter.id)).toBe(8); expect(await stock(g, x.pads.id)).toBe(3);
  });
  it('wholesale uses the wholesale price when the part has one, else the normal price', async () => {
    const g = await shop(); const x = await seed(g);
    const s = (await g.create('sale', { tier: 'wholesale', customerId: x.cust.id, lines: [{ partId: x.filter.id, qty: 1 }, { partId: x.pads.id, qty: 1 }], payments: [{ method: 'cash', amount: 31500 }] })).body.data;
    expect(s.data.items.map((i: { unitPrice: number }) => i.unitPrice)).toEqual([6500, 25000]); expect(s.data.total).toBe(31500);
  });
  it('refuses more than is in stock (also across lines of the same part), overpayment, and a discount above the total', async () => {
    const g = await shop(); const x = await seed(g);
    expect((await g.create('sale', { customerId: x.cust.id, lines: [{ partId: x.pads.id, qty: 5 }] })).body.error.code).toBe('INSUFFICIENT_STOCK');
    expect((await g.create('sale', { customerId: x.cust.id, lines: [{ partId: x.pads.id, qty: 3 }, { partId: x.pads.id, qty: 2 }] })).body.error.code).toBe('INSUFFICIENT_STOCK');
    expect(await stock(g, x.pads.id)).toBe(4); // nothing was taken
    expect((await g.create('sale', { lines: [{ partId: x.pads.id, qty: 1 }], payments: [{ method: 'cash', amount: 99999 }] })).body.error.code).toBe('OVERPAYMENT');
    expect((await g.create('sale', { customerId: x.cust.id, lines: [{ partId: x.pads.id, qty: 1 }], discount: 99999 })).status).toBe(400);
    await g.patch('sparePart', x.pads.id, { active: false }); expect((await g.create('sale', { customerId: x.cust.id, lines: [{ partId: x.pads.id, qty: 1 }] })).body.error.code).toBe('NOT_AVAILABLE');
  });
  it('the last piece sells once: two sales racing for it, the second is refused', async () => {
    const g = await shop(); const x = await seed(g);
    const one = (await g.create('sparePart', { sku: 'LAST', name: 'Last one', price: 1000, cost: 500 })).body.data; await g.create('partMovement', { partId: one.id, type: 'in', qty: 1 });
    const [a, b] = await Promise.all([g.create('sale', { customerId: x.cust.id, lines: [{ partId: one.id, qty: 1 }] }), g.create('sale', { customerId: x.cust.id, lines: [{ partId: one.id, qty: 1 }] })]);
    expect([a.status, b.status].sort()).toEqual([201, 409]); expect(await stock(g, one.id)).toBe(0);
  });
  it('a repeated idempotency key never sells twice; a sale cannot be edited or deleted', async () => {
    const g = await shop(); const x = await seed(g); const body = { customerId: x.cust.id, idempotencyKey: 'till-1-0001', lines: [{ partId: x.filter.id, qty: 1 }] };
    const first = await g.create('sale', body); expect(first.status).toBe(201); expect((await g.create('sale', body)).status).toBe(409); expect(await stock(g, x.filter.id)).toBe(9);
    expect((await g.patch('sale', first.body.data.id, { discount: 1 })).status).not.toBe(200); expect((await g.del('sale', first.body.data.id)).status).not.toBe(204);
  });
});

describe('credit sales', () => {
  it('a customer can buy on credit, and later payments settle it without overpaying', async () => {
    const g = await shop(); const x = await seed(g);
    const s = (await g.create('sale', { customerId: x.cust.id, lines: [{ partId: x.pads.id, qty: 2 }], payments: [{ method: 'cash', amount: 10000 }] })).body.data; expect(s.data).toMatchObject({ total: 50000, paidAmount: 10000, dueAmount: 40000 });
    expect((await g.create('salePayment', { saleId: s.id, amount: 40001, method: 'cash' })).body.error.code).toBe('OVERPAYMENT');
    expect((await g.create('salePayment', { saleId: s.id, amount: 15000, method: 'transfer' })).status).toBe(201); expect((await g.get('sale', s.id)).body.data.data).toMatchObject({ paidAmount: 25000, dueAmount: 25000 });
    expect((await g.create('salePayment', { saleId: s.id, amount: 25000, method: 'cash' })).status).toBe(201); expect((await g.get('sale', s.id)).body.data.data.dueAmount).toBe(0);
    expect((await g.create('salePayment', { saleId: s.id, amount: 1, method: 'cash' })).body.error.code).toBe('NOT_PAYABLE');
    expect((await g.patch('salePayment', (await g.list('salePayment')).body.data[0].id, { amount: 1 })).status).not.toBe(200);
  });
});

describe('returns', () => {
  const paidSale = async (g: TC, x: Awaited<ReturnType<typeof seed>>) => (await g.create('sale', { lines: [{ partId: x.filter.id, qty: 4 }], discount: 2000, taxBp: 1000, payments: [{ method: 'cash', amount: 33000 }] })).body.data;
  it('a partial return refunds at the price actually paid and puts the part back; only what was sold can come back', async () => {
    const g = await shop(); const x = await seed(g); const s = await paidSale(g, x); // 4 x 80.00 = 320.00 - 20.00 = 300.00 + 10% = 330.00
    expect(s.data.total).toBe(33000); expect(await stock(g, x.filter.id)).toBe(6);
    const r1 = (await g.create('saleReturn', { saleId: s.id, lines: [{ partId: x.filter.id, qty: 1 }], reason: 'Wrong part' })).body.data; expect(r1.data).toMatchObject({ refundAmount: 8250, creditedAmount: 0, cashRefund: 8250, lossCost: 0 });
    expect(await stock(g, x.filter.id)).toBe(7); expect((await g.get('sale', s.id)).body.data.data).toMatchObject({ status: 'partially_returned', returnedTotal: 8250 });
    expect((await g.create('saleReturn', { saleId: s.id, lines: [{ partId: x.filter.id, qty: 4 }], reason: 'x' })).body.error.code).toBe('RETURN_TOO_MANY'); // 3 left
    expect((await g.create('saleReturn', { saleId: s.id, lines: [{ partId: x.pads.id, qty: 1 }], reason: 'x' })).body.error.code).toBe('NOT_SOLD');
    await g.create('saleReturn', { saleId: s.id, lines: [{ partId: x.filter.id, qty: 3 }], reason: 'Customer changed mind' }); expect((await g.get('sale', s.id)).body.data.data).toMatchObject({ status: 'returned', returnedTotal: 33000 }); expect(await stock(g, x.filter.id)).toBe(10);
    expect((await g.create('saleReturn', { saleId: s.id, lines: [{ partId: x.filter.id, qty: 1 }], reason: 'again' })).body.error.code).toBe('RETURN_TOO_MANY');
  });
  it('a damaged part is refunded but not put back on the shelf, and its cost is recorded as a loss', async () => {
    const g = await shop(); const x = await seed(g); const s = await paidSale(g, x);
    const r = (await g.create('saleReturn', { saleId: s.id, lines: [{ partId: x.filter.id, qty: 2 }], condition: 'damaged', reason: 'Cracked' })).body.data; expect(r.data).toMatchObject({ refundAmount: 16500, lossCost: 10000 }); expect(await stock(g, x.filter.id)).toBe(6);
  });
  it('a return on a credit sale first reduces what the customer still owes', async () => {
    const g = await shop(); const x = await seed(g); const s = (await g.create('sale', { customerId: x.cust.id, lines: [{ partId: x.pads.id, qty: 2 }], payments: [{ method: 'cash', amount: 10000 }] })).body.data; // 500.00, paid 100.00, owes 400.00
    const r = (await g.create('saleReturn', { saleId: s.id, lines: [{ partId: x.pads.id, qty: 1 }], reason: 'Too many' })).body.data; expect(r.data).toMatchObject({ refundAmount: 25000, creditedAmount: 25000, cashRefund: 0 }); expect((await g.get('sale', s.id)).body.data.data.dueAmount).toBe(15000);
    const r2 = (await g.create('saleReturn', { saleId: s.id, lines: [{ partId: x.pads.id, qty: 1 }], reason: 'Rest' })).body.data; expect(r2.data).toMatchObject({ refundAmount: 25000, creditedAmount: 15000, cashRefund: 10000 }); expect((await g.get('sale', s.id)).body.data.data.dueAmount).toBe(0);
  });
  it('returns cannot be edited or deleted', async () => {
    const g = await shop(); const x = await seed(g); const s = await paidSale(g, x); const r = (await g.create('saleReturn', { saleId: s.id, lines: [{ partId: x.filter.id, qty: 1 }], reason: 'x' })).body.data;
    expect((await g.patch('saleReturn', r.id, { reason: 'y' })).status).not.toBe(200); expect((await g.del('saleReturn', r.id)).status).not.toBe(204);
  });
});

describe('weighted-average part cost', () => {
  it('receiving a purchase order blends the cost by quantity', async () => {
    const g = await shop(); const x = await seed(g); const sup = (await g.create('supplier', { name: 'Parts Co' })).body.data; // filter: 10 in stock at 50.00
    const po = (await g.create('purchaseOrder', { supplierId: sup.id, lines: [{ partId: x.filter.id, qty: 10, unitCost: 7000 }] })).body.data; expect((await g.patch('purchaseOrder', po.id, { status: 'received' })).status).toBe(200);
    expect((await g.get('sparePart', x.filter.id)).body.data.data).toMatchObject({ cost: 6000, stock: 20 }); // (10*5000 + 10*7000) / 20
    const s = (await g.create('sale', { customerId: x.cust.id, lines: [{ partId: x.filter.id, qty: 1 }] })).body.data; expect(s.data.items[0].unitCost).toBe(6000); // the sale snapshots the blended cost
  });
});

describe('isolation and permissions', () => {
  it("one shop's sales, barcodes and fitments are invisible to another", async () => {
    const a = await shop('alpha'); const xa = await seed(a); const b = await shop('beta');
    await a.create('sale', { customerId: xa.cust.id, lines: [{ partId: xa.filter.id, qty: 1 }] }); await a.create('partBarcode', { partId: xa.filter.id, code: 'SHARED-1' });
    expect((await b.list('sale')).body.data).toHaveLength(0); expect((await b.agent.get('/api/v1/tenant/auto/lookup?code=SHARED-1')).status).toBe(404);
    const pb = (await b.create('sparePart', { sku: 'B-1', name: 'B part', price: 1 })).body.data; expect((await b.create('partBarcode', { partId: pb.id, code: 'SHARED-1' })).status).toBe(201); // the same code in another shop is fine
    expect((await b.create('sale', { customerId: (await b.create('customer', { name: 'X' })).body.data.id, lines: [{ partId: xa.filter.id, qty: 1 }] })).status).toBe(400); // another shop's part
  });
});
