import { describe, it, expect, beforeEach } from 'vitest';
import request from 'supertest';
import { setup, tenantClient, type TC } from './_helpers';
import { addMonths, splitAmount } from '../src/realestate';

// Phase 2 (plan 7.5): advert title, map links from one point, amenities list, instalments, collections, maintenance, roles.
let env: ReturnType<typeof setup>;
beforeEach(() => { env = setup(); });
const PW = 'Emp-Pass-1234!'; const E = '/api/v1/tenant/realestate';
const agency = (slug = 'alpha') => tenantClient(env.app, slug, 'realestate');
async function seed(a: TC) {
  const type = (await a.create('propertyType', { name: 'شقة' })).body.data; const loc = (await a.create('location', { name: 'التجمع', city: 'القاهرة' })).body.data;
  const broker = (await a.create('broker', { name: 'Karim', commissionBp: 250 })).body.data; const client = (await a.create('client', { name: 'Hossam', phone: '01112223334', type: 'buyer' })).body.data;
  const prop = (await a.create('property', { purpose: 'sale', typeId: type.id, locationId: loc.id, brokerId: broker.id, price: 1_000_000, area: 120 })).body.data;
  return { type, loc, broker, client, prop };
}
const deal = async (a: TC, s: Awaited<ReturnType<typeof seed>>, price = 1_000_000) => (await a.create('saleDeal', { propertyId: s.prop.id, clientId: s.client.id, brokerId: s.broker.id, price })).body.data;
async function staffAs(c: TC, role: string) {
  const email = `${role}@${c.tenantId.slice(0, 6)}.test`; expect((await c.post('/api/v1/tenant/employees', { name: role, email, password: PW, role })).status).toBe(201);
  const a = request.agent(env.app); const l = await a.post('/api/v1/auth/login').send({ email, password: PW }); const csrf = l.body.data.csrfToken as string;
  return { list: (e: string) => a.get(`/api/v1/tenant/p/${e}`), create: (e: string, b: object) => a.post(`/api/v1/tenant/p/${e}`).set('x-csrf-token', csrf).send(b), post: (u: string, b: object = {}) => a.post(`${E}${u}`).set('x-csrf-token', csrf).send(b),
    get: (u: string) => a.get(`${E}${u}`), kpis: async () => (await a.get('/api/v1/tenant/dashboard')).body.data.kpis as Record<string, number> };
}

describe('helpers', () => {
  it('addMonths keeps the day, clamps to month end, crosses years; splitAmount always adds up', () => {
    expect(addMonths('2030-01-31', 1)).toBe('2030-02-28'); expect(addMonths('2028-01-31', 1)).toBe('2028-02-29'); expect(addMonths('2030-11-15', 3)).toBe('2031-02-15'); expect(addMonths('2030-05-10', 0)).toBe('2030-05-10');
    expect(splitAmount(1000, 3)).toEqual([333, 333, 334]); expect(splitAmount(10, 1)).toEqual([10]); expect(splitAmount(1_000_001, 7).reduce((a, b) => a + b, 0)).toBe(1_000_001);
  });
});

describe('property form: advert title, map links, amenities', () => {
  it('builds the advert title from type + area + place when empty, and keeps a typed one', async () => {
    const a = await agency(); const s = await seed(a);
    expect(s.prop.data.title).toBe('شقة 120 m² التجمع');
    const own = (await a.create('property', { title: 'My own title', purpose: 'sale', typeId: s.type.id, locationId: s.loc.id, price: 5 })).body.data; expect(own.data.title).toBe('My own title');
    expect((await a.patch('property', s.prop.id, { title: '' })).body.data.data.title).toBe('شقة 120 m² التجمع'); // blanking it regenerates
  });
  it('derives the map link and the embed link from the one map point', async () => {
    const a = await agency(); const s = await seed(a);
    const p = (await a.create('property', { purpose: 'rent', typeId: s.type.id, locationId: s.loc.id, price: 5, lat: '30.0444', lng: '31.2357' })).body.data.data;
    expect(p.mapUrl).toBe('https://www.google.com/maps?q=30.0444,31.2357'); expect(p.mapEmbedUrl).toBe('https://maps.google.com/maps?q=30.0444,31.2357&z=15&output=embed');
    const moved = (await a.patch('property', s.prop.id, { lat: '25.7', lng: '32.6' })).body.data.data; expect(moved.mapUrl).toContain('25.7,32.6');
    expect((await a.create('property', { purpose: 'rent', typeId: s.type.id, locationId: s.loc.id, price: 5, lat: '30.1' })).status).toBe(400); // both or neither
  });
  it('amenities come from a list, each once, and are part of the public advert', async () => {
    const a = await agency(); const s = await seed(a);
    const ok = await a.patch('property', s.prop.id, { amenities: [{ item: 'elevator' }, { item: 'garden' }] }); expect(ok.status).toBe(200);
    expect((await a.patch('property', s.prop.id, { amenities: [{ item: 'pool' }, { item: 'pool' }] })).status).toBe(400);
    expect((await a.patch('property', s.prop.id, { amenities: [{ item: 'rocket' }] })).status).toBe(400);
    const pub = await request(env.app).get('/api/v1/public/catalog/property').set('Host', 'alpha.codela.test'); expect(pub.body.data[0].amenities).toEqual([{ item: 'elevator' }, { item: 'garden' }]);
  });
});

describe('instalment schedule and collection', () => {
  it('splits the price into a down payment plus equal instalments that add up exactly; one schedule per deal', async () => {
    const a = await agency(); const s = await seed(a); const d = await deal(a, s);
    const r = await a.post(`${E}/schedule`, { dealId: d.id, downPayment: 200_000, count: 3, everyMonths: 1, firstDueDate: '2031-01-31' });
    expect(r.status).toBe(201); const rows = r.body.data.map((x: { data: Record<string, unknown> }) => x.data);
    expect(rows.map((x: { kind: string }) => x.kind)).toEqual(['down_payment', 'installment', 'installment', 'installment']);
    expect(rows.map((x: { dueDate: string }) => x.dueDate)).toEqual(['2031-01-31', '2031-02-28', '2031-03-31', '2031-04-30']);
    expect(rows.map((x: { amount: number }) => x.amount)).toEqual([200_000, 266_666, 266_666, 266_668]); expect(rows.reduce((t: number, x: { amount: number }) => t + x.amount, 0)).toBe(1_000_000);
    expect(rows.every((x: { clientId: string; status: string }) => x.clientId === s.client.id && x.status === 'pending')).toBe(true);
    expect((await a.post(`${E}/schedule`, { dealId: d.id, count: 2 })).body.error.code).toBe('SCHEDULE_EXISTS');
    expect((await a.post(`${E}/schedule`, { dealId: d.id, contractId: 'x', count: 2 })).status).toBe(400);
  });
  it('rejects a down payment above the price, a missing count, and a cancelled deal', async () => {
    const a = await agency(); const s = await seed(a); const d = await deal(a, s);
    expect((await a.post(`${E}/schedule`, { dealId: d.id, downPayment: 2_000_000, count: 2 })).status).toBe(400);
    expect((await a.post(`${E}/schedule`, { dealId: d.id, downPayment: 100 })).status).toBe(400);
    await a.patch('saleDeal', d.id, { status: 'cancelled' }); expect((await a.post(`${E}/schedule`, { dealId: d.id, count: 2 })).body.error.code).toBe('NOT_AVAILABLE');
  });
  it('collects part by part: part payment, overpayment refused, full payment closes it, the ledger is never edited', async () => {
    const a = await agency(); const s = await seed(a); const d = await deal(a, s);
    const ins = (await a.post(`${E}/schedule`, { dealId: d.id, count: 2, firstDueDate: '2031-01-10' })).body.data[0];
    const pay = (amount: number, over: object = {}) => a.create('installmentPayment', { installmentId: ins.id, amount, method: 'bank_transfer', ...over });
    const p1 = await pay(200_000); expect(p1.status).toBe(201); expect(p1.body.data.code).toBe('IP-0001'); expect(p1.body.data.data.paidOn).toMatch(/^\d{4}-/);
    expect((await a.get('installment', ins.id)).body.data.data).toMatchObject({ status: 'partial', paidAmount: 200_000 });
    expect((await pay(300_001)).body.error.code).toBe('OVERPAYMENT');
    expect((await a.patch('installment', ins.id, { amount: 400_000 })).status).toBe(409); // amount frozen after a part payment
    expect((await a.patch('installment', ins.id, { status: 'cancelled' })).body.error.code).toBe('INVALID_TRANSITION');
    expect((await pay(300_000)).status).toBe(201); expect((await a.get('installment', ins.id)).body.data.data).toMatchObject({ status: 'paid', paidAmount: 500_000 });
    expect((await pay(1)).body.error.code).toBe('NOT_PAYABLE');
    expect((await a.patch('installmentPayment', p1.body.data.id, { amount: 1 })).status).toBe(405); expect((await a.del('installmentPayment', p1.body.data.id)).status).toBe(405);
    expect((await a.patch('installment', ins.id, { note: 'x' })).body.error.code).toBe('IMMUTABLE');
  });
  it('the collections board separates overdue from upcoming and shows the client and what is still owed', async () => {
    const a = await agency(); const s = await seed(a); const d = await deal(a, s);
    const rows = (await a.post(`${E}/schedule`, { dealId: d.id, count: 2, firstDueDate: '2020-01-15' })).body.data; // both long overdue
    await a.create('installmentPayment', { installmentId: rows[0].id, amount: 100_000 });
    const od = (await a.agent.get(`${E}/collections?scope=overdue`)).body.data;
    expect(od.items).toHaveLength(2); expect(od.items[0]).toMatchObject({ clientName: 'Hossam', remaining: 400_000, status: 'partial' }); expect(od.items[0].daysLate).toBeGreaterThan(1000); expect(od.total).toBe(900_000);
    const d2 = await deal(a, { ...s, prop: (await a.create('property', { purpose: 'sale', typeId: s.type.id, locationId: s.loc.id, price: 1_000_000 })).body.data });
    const far = '2099-01-01'; await a.post(`${E}/schedule`, { dealId: d2.id, count: 1, firstDueDate: far });
    expect((await a.agent.get(`${E}/collections?scope=upcoming&days=30`)).body.data.items).toHaveLength(0);
    expect((await a.agent.get(`${E}/collections?scope=overdue`)).body.data.items).toHaveLength(2);
    expect((await a.kpis()).receivables).toBe(900_000 + 1_000_000);
  });
  it('builds one rent instalment per month for a rental contract', async () => {
    const a = await agency(); const s = await seed(a);
    const rent = (await a.create('property', { purpose: 'rent', typeId: s.type.id, locationId: s.loc.id, price: 5000 })).body.data;
    const c = (await a.create('rentalContract', { propertyId: rent.id, clientId: s.client.id, monthlyRent: 5000, startDate: '2031-01-31', endDate: '2032-01-30' })).body.data;
    const r = await a.post(`${E}/schedule`, { contractId: c.id }); expect(r.status).toBe(201); expect(r.body.data).toHaveLength(12);
    expect(r.body.data[0].data).toMatchObject({ kind: 'rent', dueDate: '2031-01-31', amount: 5000 }); expect(r.body.data[1].data.dueDate).toBe('2031-02-28'); expect(r.body.data[11].data.dueDate).toBe('2031-12-31');
  });
  it('an instalment can be cancelled before any payment; another agency cannot schedule on this deal', async () => {
    const a = await agency('alpha'); const b = await agency('beta'); const s = await seed(a); const d = await deal(a, s);
    const ins = (await a.post(`${E}/schedule`, { dealId: d.id, count: 1 })).body.data[0];
    expect((await b.post(`${E}/schedule`, { dealId: d.id, count: 1 })).status).toBe(404);
    expect((await a.patch('installment', ins.id, { status: 'cancelled' })).body.data.data.status).toBe('cancelled');
  });
});

describe('maintenance requests', () => {
  it('moves open -> assigned -> in progress -> done -> closed; a technician is needed; closed is final', async () => {
    const a = await agency(); const s = await seed(a);
    const m = (await a.create('maintenanceRequest', { propertyId: s.prop.id, title: 'Leaking tap', priority: 'high' })).body.data; expect(m.code).toBe('MT-0001'); expect(m.data.reportedOn).toMatch(/^\d{4}-/);
    expect((await a.patch('maintenanceRequest', m.id, { status: 'assigned' })).status).toBe(400);
    expect((await a.patch('maintenanceRequest', m.id, { status: 'assigned', technician: 'Ali' })).body.data.data.status).toBe('assigned');
    expect((await a.patch('maintenanceRequest', m.id, { status: 'done' })).body.error.code).toBe('INVALID_TRANSITION');
    await a.patch('maintenanceRequest', m.id, { status: 'in_progress' });
    const done = await a.patch('maintenanceRequest', m.id, { status: 'done', cost: 15000 }); expect(done.body.data.data.completedAt).toBeTruthy();
    expect((await a.patch('maintenanceRequest', m.id, { status: 'closed' })).body.data.data.status).toBe('closed'); expect((await a.patch('maintenanceRequest', m.id, { title: 'x' })).body.error.code).toBe('IMMUTABLE');
    expect((await a.create('maintenanceRequest', { title: 'No target' })).status).toBe(400);
  });
});

describe('roles', () => {
  it('lists the real estate job roles', async () => {
    const a = await agency(); const names = (await a.agent.get('/api/v1/tenant/roles')).body.data.map((r: { name: string }) => r.name);
    expect(names).toEqual(expect.arrayContaining(['sales_manager', 'sales_rep', 'accountant', 'project_manager', 'broker']));
  });
  it('the accountant collects instalments but cannot make deals; the sales rep works leads but never sees instalments or money', async () => {
    const a = await agency(); const s = await seed(a); const d = await deal(a, s); const acc = await staffAs(a, 'accountant'); const rep = await staffAs(a, 'sales_rep');
    const sch = await acc.post('/schedule', { dealId: d.id, count: 1 }); expect(sch.status).toBe(201);
    expect((await acc.create('installmentPayment', { installmentId: sch.body.data[0].id, amount: 100 })).status).toBe(201);
    expect((await acc.create('saleDeal', { propertyId: s.prop.id, clientId: s.client.id, brokerId: s.broker.id, price: 5 })).status).toBe(403);
    const repBroker = (await a.create('broker', { name: 'Rep', email: `sales_rep@${a.tenantId.slice(0, 6)}.test` })).body.data; // the rep's own broker record (same e-mail): their leads point at it
    const mine = await rep.create('lead', { name: 'New lead', phone: '01001234567' }); expect(mine.status).toBe(201); expect(mine.body.data.data.brokerId).toBe(repBroker.id);
    expect((await rep.list('installment')).status).toBe(403); expect((await rep.get('/collections')).status).toBe(403); expect((await rep.post('/schedule', { dealId: d.id, count: 1 })).status).toBe(403);
    expect((await rep.list('saleDeal')).status).toBe(403); expect((await rep.kpis()).receivables).toBeUndefined();
  });
  it('the schedule and collections routes only exist for real estate businesses', async () => {
    const m = await tenantClient(env.app, 'clinic', 'medical'); expect((await m.agent.get(`${E}/collections`)).status).toBe(404);
  });
});
