import { describe, it, expect, beforeEach } from 'vitest';
import request from 'supertest';
import { setup, tenantClient, type TC } from './_helpers';
import { withTransaction } from '@codela/db';
import { makeHookCtx } from '../src/products/store';
import { productOf } from '../src/products/routes';
import { releaseExpiredHolds } from '../src/products/defs/realestate-more';
import { testRun } from './_db';

// Estate gaps (plan 7.5): developers / phases / buildings, project units as properties, timed holds, price quotes that open the deal and its
// instalments, the office's expenses with reversing entries, monthly targets, finance, auto-assigned leads, own-rows for sales reps, and the client portal.
let env: ReturnType<typeof setup>;
beforeEach(() => { env = setup(); });
const PW = 'Emp-Pass-1234!'; const E = '/api/v1/tenant/realestate';
const agency = (slug = 'est-a') => tenantClient(env.app, slug, 'realestate');
async function base(a: TC) {
  const type = (await a.create('propertyType', { name: 'شقة' })).body.data;
  const loc = (await a.create('location', { name: 'التجمع', governorate: 'cairo', city: 'القاهرة الجديدة' })).body.data;
  const dev = (await a.create('developer', { name: 'Palm Dev' })).body.data;
  const pj = (await a.create('project', { name: 'Palm', locationId: loc.id, developerId: dev.id })).body.data;
  const ph = (await a.create('projectPhase', { projectId: pj.id, name: 'Phase 1' })).body.data;
  const bl = (await a.create('building', { projectId: pj.id, phaseId: ph.id, name: 'A', floors: 8 })).body.data;
  const broker = (await a.create('broker', { name: 'Karim', commissionBp: 200, takesLeads: true })).body.data;
  const client = (await a.create('client', { name: 'Hossam', phone: '01112223334', email: 'hossam@x.test' })).body.data;
  const unit = (await a.create('property', { purpose: 'sale', typeId: type.id, projectId: pj.id, buildingId: bl.id, unitNumber: 'A-101', price: 1_000_000, area: 120 })).body.data;
  return { type, loc, dev, pj, ph, bl, broker, client, unit };
}

describe('project structure: units are properties', () => {
  it('a unit takes its location from the project and its phase from the building; a building of another project is refused', async () => {
    const a = await agency(); const s = await base(a);
    expect(s.unit.data).toMatchObject({ locationId: s.loc.id, phaseId: s.ph.id, inProject: true, title: 'Palm — A-101', status: 'available' });
    const other = (await a.create('project', { name: 'Other' })).body.data;
    expect((await a.create('property', { purpose: 'sale', typeId: s.type.id, projectId: other.id, buildingId: s.bl.id, unitNumber: 'X', price: 5 })).status).toBe(400);
    expect((await a.create('unit', { projectId: s.pj.id, unitNumber: 'old' })).status).toBe(405); // the old unit list is read-only
    const pub = await request(env.app).get(`/api/v1/public/catalog/property?projectId=${s.pj.id}`).set('Host', 'est-a.codela.test');
    expect(pub.body.data.map((x: { unitNumber: string }) => x.unitNumber)).toEqual(['A-101']);
  });
});

describe('holds', () => {
  it('a hold takes the unit off the market, only its client can buy it, and it ends by itself', async () => {
    const a = await agency(); const s = await base(a);
    const other = (await a.create('client', { name: 'Other', phone: '01000000009' })).body.data;
    const h = (await a.create('unitHold', { propertyId: s.unit.id, clientId: s.client.id, hours: 2 })).body.data;
    expect(h.data.status).toBe('active'); expect(Date.parse(h.data.expiresAt) - Date.now()).toBeGreaterThan(3_500_000);
    expect((await a.get('property', s.unit.id)).body.data.data.status).toBe('held');
    expect((await a.create('unitHold', { propertyId: s.unit.id, clientId: other.id })).status).toBe(409); // one hold at a time
    expect((await a.create('saleDeal', { propertyId: s.unit.id, clientId: other.id, brokerId: s.broker.id, price: 1_000_000 })).status).toBe(409);
    const pub = await request(env.app).get(`/api/v1/public/catalog/property?projectId=${s.pj.id}`).set('Host', 'est-a.codela.test'); expect(pub.body.data).toHaveLength(0);
    // time runs out: the sweeper (or the next look at the unit) frees it
    (await testRun(env.db, `update records set data = json_set(data, '$.expiresAt', '2000-01-01T00:00:00.000Z') where id = ?`, h.id));
    const product = await productOf(env.db, a.tenantId); await withTransaction(env.db, async (tx) => await releaseExpiredHolds(makeHookCtx({ db: tx as never, tenantId: a.tenantId, userId: null, product }, tx as never), s.unit.id));
    expect((await a.get('unitHold', h.id)).body.data.data.status).toBe('expired'); expect((await a.get('property', s.unit.id)).body.data.data.status).toBe('available');
  });
  it('buying the held unit for the same client converts the hold; releasing frees the unit', async () => {
    const a = await agency(); const s = await base(a);
    const h = (await a.create('unitHold', { propertyId: s.unit.id, clientId: s.client.id })).body.data;
    expect((await a.create('saleDeal', { propertyId: s.unit.id, clientId: s.client.id, brokerId: s.broker.id, price: 1_000_000 })).status).toBe(201);
    expect((await a.get('unitHold', h.id)).body.data.data.status).toBe('converted');
    const u2 = (await a.create('property', { purpose: 'sale', typeId: s.type.id, projectId: s.pj.id, unitNumber: 'A-102', price: 900_000 })).body.data;
    const h2 = (await a.create('unitHold', { propertyId: u2.id, clientId: s.client.id })).body.data;
    expect((await a.patch('unitHold', h2.id, { status: 'released' })).status).toBe(200); expect((await a.get('property', u2.id)).body.data.data.status).toBe('available');
  });
});

describe('price quotes', () => {
  it('prices from the unit, locks once sent, and accepting opens the deal with its down payment and instalments', async () => {
    const a = await agency(); const s = await base(a);
    const q = (await a.create('priceQuote', { propertyId: s.unit.id, clientId: s.client.id, brokerId: s.broker.id, listPrice: 1, discount: 100_000, downPayment: 300_000, installmentsCount: 4, everyMonths: 3, firstDueDate: '2031-01-15' })).body.data;
    expect(q.data).toMatchObject({ listPrice: 1_000_000, netPrice: 900_000, installmentAmount: 150_000, status: 'draft' }); expect(q.data.validUntil).toBeTruthy();
    expect((await a.patch('priceQuote', q.id, { status: 'accepted' })).body.error.code).toBe('INVALID_TRANSITION'); // only along the flow: draft → sent → accepted
    expect((await a.patch('priceQuote', q.id, { status: 'sent' })).status).toBe(200);
    expect((await a.patch('priceQuote', q.id, { discount: 200_000 })).body.error.code).toBe('QUOTE_LOCKED');
    const ok = (await a.patch('priceQuote', q.id, { status: 'accepted' })).body.data; expect(ok.data.dealId, JSON.stringify(ok)).toBeTruthy();
    const deal = (await a.get('saleDeal', ok.data.dealId)).body.data; expect(deal.data).toMatchObject({ price: 900_000, clientId: s.client.id, status: 'reserved' });
    const inst = (await a.list('installment', `?dealId=${deal.id}&sort=dueDate&dir=asc`)).body.data as { data: { kind: string; dueDate: string; amount: number; clientId: string } }[];
    expect(inst.map((x) => [x.data.kind, x.data.dueDate, x.data.amount])).toEqual([['down_payment', '2031-01-15', 300_000], ['installment', '2031-04-15', 150_000], ['installment', '2031-07-15', 150_000], ['installment', '2031-10-15', 150_000], ['installment', '2032-01-15', 150_000]]);
    expect(inst.every((x) => x.data.clientId === s.client.id)).toBe(true);
    expect((await a.create('priceQuote', { propertyId: s.unit.id, clientId: s.client.id, discount: 2_000_000 })).status).toBe(409); // the unit is no longer free
  });
  it('refuses a discount above the price and instalments missing when the down payment is not the full price', async () => {
    const a = await agency(); const s = await base(a);
    expect((await a.create('priceQuote', { propertyId: s.unit.id, clientId: s.client.id, discount: 1_000_000 })).status).toBe(400);
    expect((await a.create('priceQuote', { propertyId: s.unit.id, clientId: s.client.id, downPayment: 100 })).status).toBe(400);
    expect((await a.create('priceQuote', { propertyId: s.unit.id, clientId: s.client.id, downPayment: 1_000_000 })).status).toBe(201); // cash: one payment
  });
});

describe('expenses, targets and the month', () => {
  it('expenses are never edited: a reversing entry cancels one, once; finance sums the month', async () => {
    const a = await agency(); const s = await base(a); const day = new Date().toISOString().slice(0, 10); const month = day.slice(0, 7);
    const ex = (await a.create('expense', { date: day, category: 'marketing', amount: 50_000 })).body.data;
    expect((await a.patch('expense', ex.id, { amount: 1 })).status).toBe(405); expect((await a.del('expense', ex.id)).status).toBe(405);
    const rv = (await a.create('expense', { reversesId: ex.id })).body.data; expect(rv.data).toMatchObject({ amount: -50_000, category: 'marketing' });
    expect((await a.create('expense', { reversesId: ex.id })).body.error.code).toBe('ALREADY_REVERSED');
    await a.create('expense', { date: day, category: 'office_rent', amount: 20_000 });
    const d = (await a.create('saleDeal', { propertyId: s.unit.id, clientId: s.client.id, brokerId: s.broker.id, price: 1_000_000 })).body.data;
    const i1 = (await a.create('installment', { dealId: d.id, dueDate: day, amount: 70_000 })).body.data;
    await a.create('installmentPayment', { installmentId: i1.id, amount: 70_000, method: 'instapay', paidOn: day });
    const f = (await a.agent.get(`${E}/finance?month=${month}`)).body.data;
    expect(f).toMatchObject({ month, collectedTotal: 70_000, spentTotal: 20_000, net: 50_000 }); expect(f.spent.find((x: { key: string }) => x.key === 'marketing').total).toBe(0);
  });
  it('a monthly target per broker against completed deals, one target per broker and month', async () => {
    const a = await agency(); const s = await base(a); const month = new Date().toISOString().slice(0, 7);
    expect((await a.create('salesTarget', { brokerId: s.broker.id, month, target: 2_000_000 })).status).toBe(201);
    expect((await a.create('salesTarget', { brokerId: s.broker.id, month, target: 1 })).status).toBe(409);
    expect((await a.create('salesTarget', { brokerId: s.broker.id, month: '2030-13', target: 1 })).status).toBe(400);
    const d = (await a.create('saleDeal', { propertyId: s.unit.id, clientId: s.client.id, brokerId: s.broker.id, price: 1_000_000 })).body.data;
    for (const st of ['contracted', 'completed']) await a.patch('saleDeal', d.id, { status: st });
    const t = (await a.agent.get(`${E}/targets?month=${month}`)).body.data;
    expect(t.rows[0]).toMatchObject({ name: 'Karim', target: 2_000_000, achieved: 1_000_000, deals: 1, pct: 50 }); expect(t.pct).toBe(50);
  });
});

describe('leads: auto-assignment and own rows', () => {
  it('a new lead goes to the broker with the fewest open leads; a sales rep sees only their own', async () => {
    const a = await agency(); const s = await base(a);
    const email = 'rep@est-a.test'; const rep = (await a.create('broker', { name: 'Mona', email, takesLeads: true })).body.data;
    await a.create('lead', { name: 'L1', phone: '01000000001', brokerId: s.broker.id });
    const auto = (await a.create('lead', { name: 'L2', phone: '01000000002' })).body.data; expect(auto.data.brokerId).toBe(rep.id);
    expect((await a.post('/api/v1/tenant/employees', { name: 'Mona', email, password: PW, role: 'sales_rep' })).status).toBe(201);
    const ag = request.agent(env.app); const l = await ag.post('/api/v1/auth/login').send({ email, password: PW }); const csrf = l.body.data.csrfToken as string;
    const mine = (await ag.get('/api/v1/tenant/p/lead')).body.data as { data: { name: string } }[]; expect(mine.map((x) => x.data.name)).toEqual(['L2']);
    const made = (await ag.post('/api/v1/tenant/p/lead').set('x-csrf-token', csrf).send({ name: 'L3', phone: '01000000003' })).body.data; expect(made.data.brokerId).toBe(rep.id);
  });
});

describe('client portal', () => {
  it('shows the client their deals, sent quotes (never drafts), maintenance and instalments, with unit names', async () => {
    const a = await agency('est-p'); const s = await base(a);
    const q = (await a.create('priceQuote', { propertyId: s.unit.id, clientId: s.client.id, brokerId: s.broker.id, downPayment: 1_000_000 })).body.data;
    await a.patch('priceQuote', q.id, { status: 'sent' }); await a.patch('priceQuote', q.id, { status: 'accepted' });
    const u2 = (await a.create('property', { purpose: 'sale', typeId: s.type.id, projectId: s.pj.id, unitNumber: 'A-102', price: 500_000 })).body.data;
    await a.create('priceQuote', { propertyId: u2.id, clientId: s.client.id }); // a draft: never shown
    await a.create('maintenanceRequest', { propertyId: s.unit.id, clientId: s.client.id, title: 'Leak' });
    const agent = request.agent(env.app); const H = 'est-p.codela.test';
    const reg = await agent.post('/api/v1/public/portal/register').set('Host', H).send({ name: 'Hossam', email: 'hossam@x.test', password: PW }); expect(reg.status).toBe(201);
    const my = (await agent.get('/api/v1/public/portal/my').set('Host', H)).body.data;
    expect(my.person.id).toBe(s.client.id);
    expect(my.items.saleDeal).toHaveLength(1); expect(my.items.saleDeal[0]).toMatchObject({ propertyTitle: 'Palm — A-101', price: 1_000_000, status: 'reserved' });
    expect(my.items.priceQuote.map((x: { status: string }) => x.status)).toEqual(['accepted']);
    expect(my.items.maintenanceRequest[0]).toMatchObject({ title: 'Leak', propertyTitle: 'Palm — A-101' });
    const pay = (await agent.get('/api/v1/public/portal/payments').set('Host', H)).body.data; expect(pay.supported).toBe(true); expect(pay.rows).toHaveLength(1);
  });
});
