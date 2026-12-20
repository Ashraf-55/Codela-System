import { sql } from 'drizzle-orm';
import { rawRun } from '@codela/db';
import { describe, it, expect, beforeEach } from 'vitest';
import request from 'supertest';
import { setup, tenantClient, onTier, employeeAgent, type TC, setJson } from './_helpers';

let ctx: ReturnType<typeof setup>;
beforeEach(() => { ctx = setup(); });
const fleet = (slug = 'alpha') => tenantClient(ctx.app, slug, 'fleet');
const host = (slug = 'alpha') => `${slug}.codela.test`;

async function seed(f: TC) {
  await onTier(ctx.db, f, 'business'); // more than one branch: needs more than Starter's limit
  const branch = (await f.create('branch', { name: 'Cairo Hub', address: '1 Ring Rd' })).body.data;
  const sender = (await f.create('customer', { name: 'Shop Sender', phone: '01001234567' })).body.data;
  await f.create('shippingFeeRule', { name: 'Standard', serviceType: 'standard', baseFee: 5000, perKgFee: 1500, includedKg: 1, codFeeBp: 200 });
  await f.create('shippingFeeRule', { name: 'Express', serviceType: 'express', baseFee: 9000, perKgFee: 2500, includedKg: 1, codFeeBp: 200 });
  const driver = (await f.create('driver', { name: 'Karim Driver', phone: '01111111111', licenseNo: 'L-1', licenseExpiry: '2035-01-01', branchId: branch.id })).body.data;
  const van = (await f.create('fleetVehicle', { plate: 'del 123', type: 'van', capacityKg: 500 })).body.data;
  return { branch, sender, driver, van };
}
const ship = (x: Awaited<ReturnType<typeof seed>>, over: object = {}) => ({ senderId: x.sender.id, branchId: x.branch.id, recipientName: 'Mona Recipient', recipientPhone: '01099998888', recipientAddress: '5 Nile St', recipientCity: 'Giza',
  serviceType: 'standard', weightGrams: 2500, codAmount: 10000, description: 'Books', ...over });
const events = async (f: TC, id: string) => (await f.list('trackingEvent', `?shipmentId=${id}&sort=seq&dir=asc`)).body.data.map((e: { data: { status: string } }) => e.data.status);
const assign = (f: TC, shipmentId: string, x: Awaited<ReturnType<typeof seed>>, over: object = {}) => f.create('assignment', { shipmentId, driverId: x.driver.id, vehicleId: x.van.id, ...over });
const walk = async (f: TC, id: string, ...st: string[]) => { for (const s of st) expect((await f.patch('shipment', id, { status: s })).status, s).toBe(200); };

describe('rates & shipments', () => {
  it('prices from the rate rule with integer math; unknown service has no rate; tracking code issued', async () => {
    const f = await fleet(); const x = await seed(f);
    const r = await f.create('shipment', ship(x, { fee: 1 })); expect(r.status).toBe(201); const d = r.body.data.data;
    expect(r.body.data.code).toBe('SH-0001'); expect(d).toMatchObject({ fee: 8000, codFee: 200, status: 'created', attempts: 0 }); // 3 kg: 5000 + 2*1500
    expect((await f.create('shipment', ship(x, { serviceType: 'express', weightGrams: 900, codAmount: 0 }))).body.data.data).toMatchObject({ fee: 9000, codFee: 0 });
    expect((await f.create('shipment', ship(x, { serviceType: 'same_day' }))).body.error.code).toBe('NO_RATE');
    expect((await f.create('shipment', ship(x, { weightGrams: 0 }))).status).toBe(400);
    expect((await f.create('shippingFeeRule', { name: 'Dup', serviceType: 'standard', baseFee: 1, perKgFee: 1, includedKg: 1 })).body.error.code).toBe('RATE_EXISTS');
    expect(await events(f, r.body.data.id)).toEqual(['created']);
  });
});

describe('dispatch', () => {
  it('driver licence, vehicle capacity, one active assignment, reassignment, terminal shipments', async () => {
    const f = await fleet(); const x = await seed(f);
    const s1 = (await f.create('shipment', ship(x, { weightGrams: 300000 }))).body.data; const s2 = (await f.create('shipment', ship(x, { weightGrams: 300000 }))).body.data;
    const old = (await f.create('driver', { name: 'Old Licence', licenseExpiry: '2020-01-01' })).body.data;
    expect((await assign(f, s1.id, x, { driverId: old.id })).body.error.code).toBe('LICENSE_EXPIRED');
    const a1 = await assign(f, s1.id, x); expect(a1.status).toBe(201); expect((await f.get('shipment', s1.id)).body.data.data.driverId).toBe(x.driver.id);
    expect((await assign(f, s1.id, x)).body.error.code).toBe('ALREADY_ASSIGNED');
    expect((await assign(f, s2.id, x)).body.error.code).toBe('OVER_CAPACITY'); // 600 kg on a 500 kg van
    expect((await f.patch('assignment', a1.body.data.id, { status: 'cancelled' })).status).toBe(200); expect((await f.get('shipment', s1.id)).body.data.data.driverId ?? null).toBeNull();
    expect((await assign(f, s2.id, x)).status).toBe(201); expect((await assign(f, s1.id, x)).body.error.code).toBe('OVER_CAPACITY');
    await f.patch('fleetVehicle', x.van.id, { status: 'maintenance' }); const s3 = (await f.create('shipment', ship(x))).body.data;
    expect((await assign(f, s3.id, x)).body.error.code).toBe('VEHICLE_UNAVAILABLE');
    await f.patch('shipment', s3.id, { status: 'cancelled' }); expect((await assign(f, s3.id, x, { vehicleId: undefined })).body.error.code).toBe('NOT_DISPATCHABLE');
  });
});

describe('delivery lifecycle & cash', () => {
  it('records every status change; out-for-delivery needs dispatch; delivery books COD collection; settlement is final', async () => {
    const f = await fleet(); const x = await seed(f); const s = (await f.create('shipment', ship(x))).body.data;
    expect((await f.patch('shipment', s.id, { status: 'delivered' })).body.error.code).toBe('INVALID_TRANSITION');
    await walk(f, s.id, 'picked_up', 'at_hub'); expect((await f.patch('shipment', s.id, { status: 'out_for_delivery' })).body.error.code).toBe('NOT_DISPATCHED');
    await assign(f, s.id, x); await walk(f, s.id, 'out_for_delivery', 'delivered');
    expect(await events(f, s.id)).toEqual(['created', 'picked_up', 'at_hub', 'assigned', 'out_for_delivery', 'delivered']);
  });
  it('COD collection and settlement', async () => {
    const f = await fleet(); const x = await seed(f); const s = (await f.create('shipment', ship(x))).body.data; const s0 = (await f.create('shipment', ship(x, { codAmount: 0 }))).body.data;
    await assign(f, s.id, x); await walk(f, s.id, 'picked_up', 'out_for_delivery', 'delivered');
    const col = (await f.list('cashCollection')).body.data; expect(col).toHaveLength(1); expect(col[0].data).toMatchObject({ amount: 10000, status: 'collected', shipmentId: s.id, driverId: x.driver.id });
    expect((await f.get('shipment', s.id)).body.data.data.deliveredAt).toBeTruthy(); expect((await f.patch('shipment', s.id, { recipientName: 'x' })).body.error.code).toBe('IMMUTABLE');
    expect((await f.kpis()).unsettledCash).toBe(10000); expect((await f.report('unsettledByDriver'))[0]).toEqual({ key: x.driver.id, value: 10000 });
    expect((await f.patch('cashCollection', col[0].id, { status: 'settled' })).body.error.code).toBe('HANDOVER_ONLY'); // custody is closed by a handover only
    expect((await f.create('cashHandover', { driverId: x.driver.id, countedAmount: 10000 })).body.data.data).toMatchObject({ expectedAmount: 10000, difference: 0, status: 'matched', collections: 1 });
    expect((await f.get('cashCollection', col[0].id)).body.data.data.settledAt).toBeTruthy();
    expect((await f.patch('cashCollection', col[0].id, { status: 'collected' })).body.error.code).toBe('IMMUTABLE'); expect((await f.create('cashCollection', { shipmentId: s.id, amount: 1 })).status).toBe(405);
    expect((await f.kpis()).unsettledCash).toBe(0);
    await assign(f, s0.id, x, { vehicleId: undefined }); await walk(f, s0.id, 'picked_up', 'out_for_delivery', 'delivered'); expect((await f.list('cashCollection')).body.meta.total).toBe(1);
  });
  it('failed attempts increment; the third failure returns the shipment; cancel only before transit', async () => {
    const f = await fleet(); const x = await seed(f); const s = (await f.create('shipment', ship(x))).body.data; await assign(f, s.id, x); await walk(f, s.id, 'picked_up');
    for (let i = 1; i <= 2; i++) { await walk(f, s.id, 'out_for_delivery', 'failed_attempt'); expect((await f.get('shipment', s.id)).body.data.data.attempts).toBe(i); }
    await walk(f, s.id, 'out_for_delivery'); await f.patch('shipment', s.id, { status: 'failed_attempt', failureReason: 'No answer' });
    const fin = (await f.get('shipment', s.id)).body.data.data; expect(fin.attempts).toBe(3); expect(fin.status).toBe('returned');
    expect((await f.patch('shipment', s.id, { status: 'out_for_delivery' })).body.error.code).toBe('IMMUTABLE');
    const c = (await f.create('shipment', ship(x))).body.data; await walk(f, c.id, 'picked_up', 'at_hub'); expect((await f.patch('shipment', c.id, { status: 'cancelled' })).body.error.code).toBe('INVALID_TRANSITION');
  });
});

describe('expenses, KPIs, reports', () => {
  it('fleet expenses ledger; KPIs and reports from real data', async () => {
    const f = await fleet(); const x = await seed(f);
    expect((await f.create('fleetExpense', { vehicleId: x.van.id, driverId: x.driver.id, type: 'fuel', amount: 45000, date: new Date().toISOString().slice(0, 10) })).status).toBe(201);
    expect((await f.create('fleetExpense', { vehicleId: x.van.id, type: 'fuel', amount: 1.5, date: '2030-01-01' })).status).toBe(400);
    expect((await f.del('fleetExpense', (await f.list('fleetExpense')).body.data[0].id)).status).toBe(405); expect((await f.del('fleetVehicle', x.van.id)).body.error.code).toBe('IN_USE');
    const s = (await f.create('shipment', ship(x))).body.data; await assign(f, s.id, x); await walk(f, s.id, 'picked_up');
    const k = await f.kpis(); expect(k.shipmentsToday).toBe(1); expect(k.inTransit).toBe(1); expect(k.activeDrivers).toBe(1);
    expect((await f.report('shipmentsByStatus'))[0]).toEqual({ key: 'picked_up', value: 1 }); expect((await f.report('expensesByType'))[0]).toEqual({ key: 'fuel', value: 45000 });
  });
});

describe('public tracking portal', () => {
  const get = (p: string, h = host()) => request(ctx.app).get(`/api/v1/public/${p}`).set('Host', h);
  it('timeline by tracking number + sender or recipient phone; no internal data; isolation', async () => {
    const f = await fleet(); const x = await seed(f); const o = await fleet('beta'); await seed(o);
    const s = (await f.create('shipment', ship(x))).body.data; await assign(f, s.id, x); await walk(f, s.id, 'picked_up');
    for (const phone of ['01099998888', '٠١٠٠١٢٣٤٥٦٧']) {
      const t = await get(`actions/track?code=SH-0001&phone=${phone}`); expect(t.status).toBe(200);
      expect(t.body.data).toMatchObject({ code: 'SH-0001', status: 'picked_up', serviceType: 'standard' }); expect(t.body.data.timeline.map((e: { status: string }) => e.status)).toContain('picked_up');
      expect(JSON.stringify(t.body)).not.toMatch(/driver|vehicleId|tenantId|senderId|codFee|01111111111/i);
    }
    expect((await get('actions/track?code=SH-0001&phone=01000000000')).status).toBe(404); expect((await get('actions/track?code=SH-0001&phone=01099998888', host('beta'))).status).toBe(404);
    const q = await request(ctx.app).post('/api/v1/public/actions/quote').set('Host', host()).send({ serviceType: 'standard', weightGrams: 2500, codAmount: 10000 });
    expect(q.status).toBe(200); expect(q.body.data).toMatchObject({ fee: 8000, codFee: 200, total: 8200 }); expect((await request(ctx.app).post('/api/v1/public/actions/quote').set('Host', host()).send({ serviceType: 'same_day', weightGrams: 1 })).status).toBe(409);
  });
  it('shipping request and inquiry forms; catalogue of services; private entities hidden', async () => {
    const f = await fleet(); await seed(f); const o = await fleet('beta');
    const r = await request(ctx.app).post('/api/v1/public/forms/shippingRequest').set('Host', host()).send({ name: 'Visitor', phone: '٠١٠٢٢٢٢٣٣٣٣', pickupAddress: 'A', dropAddress: 'B', weightGrams: 1000, serviceType: 'standard' });
    expect(r.status).toBe(201); expect((await f.list('shippingRequest')).body.meta.total).toBe(1); expect((await o.list('shippingRequest')).body.meta.total).toBe(0);
    expect((await request(ctx.app).post('/api/v1/public/forms/inquiry').set('Host', host()).send({ name: 'V', phone: '01011112222', message: 'hello' })).status).toBe(201);
    expect((await get('catalog/shippingFeeRule')).body.data.map((s: { serviceType: string }) => s.serviceType).sort()).toEqual(['express', 'standard']);
    expect(JSON.stringify((await get('catalog/shippingFeeRule')).body)).not.toMatch(/codFeeBp|tenantId/); expect((await get('catalog/branch')).body.data[0].name).toBe('Cairo Hub');
    for (const p of ['shipment', 'driver', 'cashCollection', 'fleetExpense']) expect((await get(`catalog/${p}`)).status).toBe(404);
  });
});

describe('permissions & search', () => {
  it('dispatcher role can dispatch but not settle cash or see expenses; search covers shipments, drivers, vehicles', async () => {
    const f = await fleet(); const x = await seed(f); const e = await employeeAgent(ctx.app, f, 'alpha');
    const s = (await f.create('shipment', ship(x))).body.data;
    expect((await e.agent.post('/api/v1/tenant/p/assignment').set('x-csrf-token', e.csrf).send({ shipmentId: s.id, driverId: x.driver.id, vehicleId: x.van.id })).status).toBe(201);
    expect((await e.agent.get('/api/v1/tenant/p/fleetExpense')).status).toBe(403); expect((await e.agent.get('/api/v1/tenant/p/shipment')).status).toBe(200);
    await f.patch('shipment', s.id, { status: 'picked_up' }); await f.patch('shipment', s.id, { status: 'out_for_delivery' }); await f.patch('shipment', s.id, { status: 'delivered' });
    const col = (await f.list('cashCollection')).body.data[0]; expect((await e.agent.get('/api/v1/tenant/p/cashCollection')).status).toBe(200);
    expect((await e.agent.patch(`/api/v1/tenant/p/cashCollection/${col.id}`).set('x-csrf-token', e.csrf).send({ status: 'settled' })).status).toBe(403);
    const t = async (q: string) => (await f.search(q)).map((r) => r.entityType);
    expect(await t('SH-0001')).toContain('shipment'); expect(await t('karim')).toContain('driver'); expect(await t('del123')).toContain('fleetVehicle'); expect(await t('mona')).toContain('shipment'); expect(await t('0109999')).toContain('shipment');
  });
});

describe('phase 8 step 2: one request, one contact; area, priority and expected date', () => {
  it('a web shipping request becomes a shipment: the sender is matched by phone or added, and the request is closed', async () => {
    const f = await fleet(); const x = await seed(f);
    const send = (phone: string) => request(ctx.app).post('/api/v1/public/forms/shippingRequest').set('Host', host()).send({ name: 'Web Shop', phone, pickupAddress: 'Qena st', dropAddress: '9 Tahrir', weightGrams: 3000, serviceType: 'express', description: 'Phones' });
    expect((await send('01001234567')).status).toBe(201); expect((await send('01055556666')).status).toBe(201);
    const reqs = (await f.list('shippingRequest', '?sort=createdAt&dir=asc')).body.data as { id: string }[];
    const known = (await f.post(`/api/v1/tenant/fleet/shipping-requests/${reqs[0].id}/convert`)).body.data; expect(known.customerId).toBe(x.sender.id); // same phone: the existing customer
    const fresh = (await f.post(`/api/v1/tenant/fleet/shipping-requests/${reqs[1].id}/convert`)).body.data; expect(fresh.customerId).not.toBe(x.sender.id);
    expect((await f.list('customer')).body.meta.total).toBe(2);
    expect(fresh.prefill).toMatchObject({ requestId: reqs[1].id, senderId: fresh.customerId, recipientAddress: '9 Tahrir', weightGrams: 3000, serviceType: 'express' });
    const s = await f.create('shipment', { ...fresh.prefill, recipientName: 'R', recipientPhone: '01099998888', recipientCity: 'Cairo' }); expect(s.status).toBe(201);
    const rq = (await f.get('shippingRequest', reqs[1].id)).body.data.data; expect(rq).toMatchObject({ status: 'converted', shipmentId: s.body.data.id, customerId: fresh.customerId });
    expect((await f.create('shipment', { ...fresh.prefill, recipientName: 'R', recipientPhone: '01099998888', recipientCity: 'Cairo' })).body.error.code).toBe('REQUEST_HANDLED'); // only once
    expect((await f.post(`/api/v1/tenant/fleet/shipping-requests/${reqs[1].id}/convert`)).status).toBe(409);
  });
  it('the delivery area names the city and sets the expected date with the service target; priority is kept; tracking shows the date', async () => {
    const f = await fleet(); const x = await seed(f); const today = new Date().toISOString().slice(0, 10); const plus = (n: number) => { const d = new Date(`${today}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
    const aswan = (await f.create('area', { name: 'Aswan', governorate: 'Aswan', estimatedDays: 5 })).body.data; const giza = (await f.create('area', { name: 'Giza', estimatedDays: 0 })).body.data;
    const a = (await f.create('shipment', ship(x, { recipientCity: undefined, areaId: aswan.id, priority: 'urgent' }))).body.data;
    expect(a.data).toMatchObject({ recipientCity: 'Aswan', expectedDate: plus(5), priority: 'urgent' }); // the area is slower than the 3-day standard target
    const b = (await f.create('shipment', ship(x, { areaId: giza.id, serviceType: 'express' }))).body.data; expect(b.data.expectedDate).toBe(plus(1)); expect(b.data.recipientCity).toBe('Giza');
    expect((await f.create('shipment', ship(x, { recipientCity: undefined }))).status).toBe(400); // neither area nor city
    expect((await f.patch('shipment', a.id, { areaId: giza.id })).body.data.data).toMatchObject({ recipientCity: 'Giza', expectedDate: plus(3) });
    const t = await request(ctx.app).get(`/api/v1/public/actions/track?code=${a.code}&phone=01099998888`).set('Host', host()); expect(t.body.data.expectedDate).toBe(plus(3));
  });
});

describe('phase 8 step 3: hubs, transport lines and automatic routing', () => {
  async function network(f: TC) {
    const x = await seed(f);
    const qenaHub = (await f.create('branch', { name: 'Qena Hub', kind: 'hub' })).body.data; const cairoHub = (await f.create('branch', { name: 'Cairo Hub 2', kind: 'hub' })).body.data;
    const assiutHub = (await f.create('branch', { name: 'Assiut Hub', kind: 'hub' })).body.data;
    const qena = (await f.create('branch', { name: 'Qena Branch', hubId: qenaHub.id })).body.data; const nasr = (await f.create('branch', { name: 'Nasr Branch', hubId: cairoHub.id })).body.data;
    const area = (await f.create('area', { name: 'Nasr City', branchId: nasr.id, estimatedDays: 1 })).body.data;
    const direct = (await f.create('transportLine', { fromHubId: qenaHub.id, toHubId: cairoHub.id, departureTime: '22:00', durationHours: 10, capacityKg: 5, costPerTrip: 150000 })).body.data;
    await f.create('transportLine', { fromHubId: qenaHub.id, toHubId: assiutHub.id, departureTime: '22:00', durationHours: 4, capacityKg: 100 });
    await f.create('transportLine', { fromHubId: assiutHub.id, toHubId: cairoHub.id, departureTime: '09:00', durationHours: 6, capacityKg: 100 }); // slower via Assiut: the direct line wins
    return { x, qenaHub, cairoHub, qena, nasr, area, direct };
  }
  it('only hubs sort parcels and run lines; the line is named from its hubs', async () => {
    const f = await fleet(); const n = await network(f);
    expect((await f.create('branch', { name: 'Bad', hubId: n.qena.id })).body.error.code).toBe('NOT_A_HUB');
    expect((await f.create('transportLine', { fromHubId: n.qena.id, toHubId: n.cairoHub.id, departureTime: '10:00', durationHours: 2, capacityKg: 10 })).body.error.code).toBe('NOT_A_HUB');
    expect((await f.create('transportLine', { fromHubId: n.cairoHub.id, toHubId: n.cairoHub.id, departureTime: '10:00', durationHours: 2, capacityKg: 10 })).status).toBe(400);
    expect(n.direct.data.name).toBe('Qena Hub ← Cairo Hub 2 22:00');
    expect((await f.patch('branch', n.qenaHub.id, { hubId: n.cairoHub.id })).body.data.data.hubId).toBeFalsy(); // a hub sorts its own parcels
  });
  it('a shipment routes itself (branch -> hub -> line -> hub -> delivery branch), rides a trip by urgency and capacity, and a delay moves its date', async () => {
    const f = await fleet(); const n = await network(f);
    const mk = async (over: object) => (await f.create('shipment', ship(n.x, { branchId: n.qena.id, areaId: n.area.id, recipientCity: undefined, ...over }))).body.data;
    const a = await mk({ weightGrams: 2500 }); const d = a.data;
    expect(d).toMatchObject({ destBranchId: n.nasr.id, nextLineId: n.direct.id });
    expect(d.route.map((r: { hubId: string; lineId?: string }) => [r.hubId, r.lineId ?? null])).toEqual([[n.qenaHub.id, n.direct.id], [n.cairoHub.id, null]]);
    expect(d.route[1].etaTime).toBe('08:00'); expect(d.expectedDate).toBe(d.route[1].eta); // 22:00 + 10h, before the noon cut-off: delivered that day
    const b = await mk({ weightGrams: 2500, priority: 'urgent' }); const c = await mk({ weightGrams: 2000 });
    for (const s of [a, b, c]) await walk(f, s.id, 'picked_up', 'at_hub');
    expect((await f.get('shipment', a.id)).body.data.data.currentHubId).toBe(n.qenaHub.id);
    expect((await assign(f, a.id, n.x)).status).toBe(201);
    expect((await f.patch('shipment', a.id, { status: 'out_for_delivery' })).body.error.code).toBe('ROUTE_PENDING'); // still in Qena
    const day = d.route[0].eta; const trip = (await f.create('lineTrip', { lineId: n.direct.id, date: day })).body.data;
    expect((await f.create('lineTrip', { lineId: n.direct.id, date: day })).body.error.code).toBe('TRIP_EXISTS');
    const t1 = (await f.get('lineTrip', trip.id)).body.data.data; expect(t1).toMatchObject({ shipmentCount: 2, loadGrams: 4500 }); // 5 kg: urgent first, then the lighter one; the third waits
    const on = async (id: string) => (await f.get('shipment', id)).body.data.data;
    expect((await on(b.id)).tripId).toBe(trip.id); expect((await on(c.id)).tripId).toBe(trip.id); expect((await on(a.id)).tripId).toBeUndefined();
    expect((await f.patch('lineTrip', trip.id, { delayMinutes: 300 })).status).toBe(200); // 03:00 departure, 13:00 arrival: after the cut-off
    const late = await on(b.id); expect(late.route[1].etaTime).toBe('13:00'); expect(late.expectedDate > late.route[1].eta).toBe(true);
    await f.patch('lineTrip', trip.id, { status: 'departed' }); expect((await on(b.id)).status).toBe('in_transit'); expect(await events(f, b.id)).toContain('in_transit');
    expect((await f.patch('shipment', b.id, { status: 'out_for_delivery' })).status).toBe(409);
    await f.patch('lineTrip', trip.id, { status: 'arrived' });
    const there = await on(b.id); expect(there).toMatchObject({ status: 'at_hub', currentHubId: n.cairoHub.id, nextLineId: null }); expect(there.tripId).toBeNull();
    expect((await f.patch('lineTrip', trip.id, { status: 'departed' })).status).toBe(409); // arrived trips are closed
    const next = (await f.create('lineTrip', { lineId: n.direct.id, date: '2099-01-01' })).body.data; expect((await on(a.id)).tripId).toBe(next.id); // the one left behind takes the next trip
    await f.patch('lineTrip', next.id, { status: 'cancelled' }); expect((await on(a.id)).tripId).toBeNull();
  });
  it('without a network the shipment keeps the service target date and can go straight out for delivery', async () => {
    const f = await fleet(); const x = await seed(f);
    const s = (await f.create('shipment', ship(x))).body.data; expect(s.data.route).toEqual([]); expect(s.data.nextLineId).toBeFalsy();
    await assign(f, s.id, x); await walk(f, s.id, 'picked_up', 'at_hub', 'out_for_delivery');
  });
});

describe('phase 8 step 4: smart dispatch', () => {
  it('suggests the best driver per shipment (zone, tasks, vehicle room, shift) with a reason; settings weigh it; the dispatcher approves or changes it', async () => {
    const f = await fleet(); const x = await seed(f);
    const settings = (b: object) => f.agent.patch('/api/v1/tenant/settings').set('x-csrf-token', f.csrf).send(b);
    const nasr = (await f.create('area', { name: 'Nasr' })).body.data; const giza = (await f.create('area', { name: 'Giza Area' })).body.data;
    await f.patch('driver', x.driver.id, { zones: [{ areaId: nasr.id }], vehicleId: x.van.id });
    const bike = (await f.create('fleetVehicle', { plate: 'bk 1', type: 'bike', capacityKg: 10, costPerKm: 150 })).body.data;
    const ali = (await f.create('driver', { name: 'Ali', phone: '01222222222', zones: [{ areaId: giza.id }], vehicleId: bike.id, shiftStart: '00:00', shiftEnd: '23:59' })).body.data;
    await f.create('driver', { name: 'Old Licence', phone: '01233333333', licenseExpiry: '2001-01-01' });
    const mk = async (over: object) => (await f.create('shipment', ship(x, { recipientCity: undefined, ...over }))).body.data;
    const s1 = await mk({ areaId: nasr.id, priority: 'urgent' }); const s2 = await mk({ areaId: giza.id }); const s3 = await mk({ areaId: giza.id, weightGrams: 20000 });
    const sug = (await f.agent.get('/api/v1/tenant/fleet/dispatch/suggest')).body.data; const by = (id: string) => sug.items.find((i: { shipmentId: string }) => i.shipmentId === id);
    expect(sug.items[0].shipmentId).toBe(s1.id); // urgent first
    expect(by(s1.id)).toMatchObject({ driverId: x.driver.id, vehicleId: x.van.id }); expect(by(s1.id).reason).toMatch(/منطقته|zone/);
    expect(by(s2.id).driverId).toBe(ali.id); expect(by(s3.id).driverId).toBe(x.driver.id); // 20 kg does not fit the 10 kg bike
    expect(sug.items.every((i: { score: number }) => i.score > 0 && i.score <= 100)).toBe(true);
    // the owner's weights: out of range and unknown keys are refused, the defaults are listed with their labels
    expect((await settings({ productSettings: { dispatchZoneWeight: 500 } })).status).toBe(400); expect((await settings({ productSettings: { nope: 1 } })).status).toBe(400);
    const st = (await f.agent.get('/api/v1/tenant/settings')).body.data; expect(st.productSettings.dispatchZoneWeight).toBe(40); expect(st.productSettingDefs.dispatchMaxTasks.labelAr).toBeTruthy();
    // the dispatcher changes one (s2 to Karim) and approves all in one go: each assignment keeps the chosen driver's score and reason, and the driver's vehicle
    const ap = (await f.post('/api/v1/tenant/fleet/dispatch/apply', { items: [{ shipmentId: s1.id, driverId: x.driver.id }, { shipmentId: s2.id, driverId: x.driver.id }, { shipmentId: s3.id, driverId: x.driver.id }] })).body.data;
    expect(ap).toMatchObject({ assigned: 3, failed: [] });
    const as = (await f.list('assignment', `?shipmentId=${s2.id}`)).body.data[0].data; expect(as).toMatchObject({ driverId: x.driver.id, vehicleId: x.van.id }); expect(as.reason).toMatch(/خارج منطقته|outside/);
    expect((await f.post('/api/v1/tenant/fleet/dispatch/apply', { items: [{ shipmentId: s1.id, driverId: ali.id }] })).body.data.failed).toHaveLength(1); // already assigned
    expect((await settings({ productSettings: { dispatchMaxTasks: 1 } })).status).toBe(200);
    const s4 = await mk({ areaId: nasr.id }); const again = (await f.agent.get('/api/v1/tenant/fleet/dispatch/suggest')).body.data;
    expect(again.items.find((i: { shipmentId: string }) => i.shipmentId === s4.id).driverId).toBe(ali.id); // Karim holds 3 tasks now, over the limit of 1
    await f.post('/api/v1/tenant/fleet/dispatch/apply', { items: [{ shipmentId: s4.id, driverId: ali.id }] }); const s5 = await mk({ areaId: nasr.id });
    expect((await f.agent.get('/api/v1/tenant/fleet/dispatch/suggest')).body.data.none.map((n: { shipmentId: string }) => n.shipmentId)).toEqual([s5.id]); // nobody left
    const emp = await employeeAgent(ctx.app, f, 'alpha'); expect((await emp.agent.get('/api/v1/tenant/fleet/dispatch/suggest')).status).toBe(200); // staff dispatch
  });
});

describe('phase 8 step 5: incidents with deadlines and escalation', () => {
  it('opens delay incidents by itself, gives each a department and a deadline, escalates past the deadline once, and closes only with a resolution', async () => {
    const { runFleetIncidents } = await import('../src/fleet-incidents');
    const f = await fleet(); const x = await seed(f); const settings = (b: object) => f.agent.patch('/api/v1/tenant/settings').set('x-csrf-token', f.csrf).send(b);
    expect((await settings({ productSettings: { incidentLossHours: 2 } })).status).toBe(200);
    const s = (await f.create('shipment', ship(x))).body.data; const later = new Date(Date.now() + 10 * 86_400_000); // 10 days on: past the 3-day standard date
    const lost = (await f.create('incident', { shipmentId: s.id, type: 'lost', description: 'Parcel missing at hub' })).body.data;
    expect(lost.data).toMatchObject({ department: 'operations', status: 'open', source: 'manual', escalated: false });
    expect(Date.parse(lost.data.dueAt) - Date.parse(lost.createdAt)).toBeGreaterThan(2 * 3_600_000 - 5000); expect(Date.parse(lost.data.dueAt) - Date.parse(lost.createdAt)).toBeLessThan(2 * 3_600_000 + 5000);
    expect((await f.create('incident', { shipmentId: s.id, type: 'lost' })).body.error.code).toBe('INCIDENT_OPEN'); // one open incident per shipment and type
    expect((await f.create('incident', { shipmentId: s.id, type: 'cod_mismatch' })).body.data.data.department).toBe('finance');
    const first = await runFleetIncidents(ctx.db, later); expect(first.opened).toBe(1); expect(first.escalated).toBe(2); // the delay one is new (due later); lost and cod are past due
    expect(await runFleetIncidents(ctx.db, later)).toEqual({ opened: 0, escalated: 1 }); // the new delay incident's 24 h ran out too (10 days on)
    expect(await runFleetIncidents(ctx.db, later)).toEqual({ opened: 0, escalated: 0 }); // nothing repeats
    const all = (await f.list('incident', `?shipmentId=${s.id}`)).body.data as { id: string; data: Record<string, unknown> }[];
    const delay = all.find((i) => i.data.type === 'delay')!; expect(delay.data).toMatchObject({ source: 'auto', department: 'operations' });
    expect(all.find((i) => i.id === lost.id)!.data.escalated).toBe(true);
    const notes = (await f.agent.get('/api/v1/tenant/notifications')).body.data as { type: string }[]; expect(notes.some((n) => n.type === 'incident_escalated')).toBe(true); expect(notes.some((n) => n.type === 'incident')).toBe(true);
    expect((await f.patch('incident', lost.id, { status: 'resolved' })).status).toBe(400); // needs the resolution
    const done = (await f.patch('incident', lost.id, { status: 'resolved', resolution: 'Found in Cairo hub, re-routed' })).body.data.data; expect(done.resolutionMinutes).toBeGreaterThanOrEqual(0); expect(done.resolvedAt).toBeTruthy();
    expect((await f.patch('incident', lost.id, { status: 'open' })).status).toBe(409); // closed for good
    expect((await f.kpis()).openIncidents).toBe(2);
  });
  it('a driver reports a problem on their own shipment only, and it lands as an incident from the driver', async () => {
    const f = await fleet(); const x = await seed(f); const s = (await f.create('shipment', ship(x))).body.data; await assign(f, s.id, x);
    expect((await f.post('/api/v1/tenant/fleet/driver-accounts', { driverId: x.driver.id, email: 'karim@alpha.test', password: 'Driver-Pass-1234!' })).status).toBe(201);
    const d = request.agent(ctx.app); const l = await d.post('/api/v1/auth/login').send({ email: 'karim@alpha.test', password: 'Driver-Pass-1234!' }); const csrf = l.body.data.csrfToken as string;
    const r = await d.post(`/api/v1/tenant/driver/shipments/${s.id}/incident`).set('x-csrf-token', csrf).send({ type: 'damaged', note: 'Box crushed' }); expect(r.status).toBe(201);
    const inc = (await f.list('incident', `?shipmentId=${s.id}`)).body.data[0].data; expect(inc).toMatchObject({ type: 'damaged', source: 'driver', driverId: x.driver.id, department: 'operations' });
    const other = (await f.create('shipment', ship(x))).body.data;
    expect((await d.post(`/api/v1/tenant/driver/shipments/${other.id}/incident`).set('x-csrf-token', csrf).send({ type: 'lost', note: 'not mine' })).status).toBe(404);
  });
});

describe('phase 8 step 6: one finance cycle', () => {
  async function staff(f: TC, role: string, email: string) {
    expect((await f.post('/api/v1/tenant/employees', { name: email, email, password: 'Staff-Pass-1234!', role })).status).toBe(201);
    const agent = request.agent(ctx.app); const csrf = (await agent.post('/api/v1/auth/login').send({ email, password: 'Staff-Pass-1234!' })).body.data.csrfToken as string;
    const w = (m: 'post' | 'patch', e: string, b: object, id = '') => agent[m](`/api/v1/tenant/p/${e}${id ? `/${id}` : ''}`).set('x-csrf-token', csrf).send(b);
    return { create: (e: string, b: object) => w('post', e, b), patch: (e: string, id: string, b: object) => w('patch', e, b, id) };
  }
  it('bills each finished shipment, reconciles the driver custody, settles the merchant with four eyes and corrects only by a reversing settlement', async () => {
    const f = await fleet(); const x = await seed(f);
    const go = async (over: object, ...st: string[]) => { const s = (await f.create('shipment', ship(x, over))).body.data; await assign(f, s.id, x, { vehicleId: undefined }); await walk(f, s.id, 'picked_up', ...st); return s.id as string; };
    const s1 = await go({ codAmount: 50000 }, 'out_for_delivery', 'delivered'); const s2 = await go({ codAmount: 0 }, 'out_for_delivery', 'delivered');
    const s3 = await go({ codAmount: 20000 }, 'at_hub', 'returned'); const s4 = await go({ codAmount: 30000 }, 'out_for_delivery', 'delivered');
    // 1. one issued invoice per finished shipment: the fee, plus the cash-on-delivery fee only when cash was collected
    const inv = async (sid: string) => (await f.list('invoice', `?shipmentId=${sid}`)).body.data as { id: string; data: Record<string, unknown> }[];
    expect((await inv(s1))[0].data).toMatchObject({ status: 'issued', total: 9000, customerId: x.sender.id }); expect((await inv(s2))[0].data.total).toBe(8000);
    expect((await inv(s3))[0].data.total).toBe(8000); expect((await inv(s4))[0].data.total).toBe(8600);
    // 2. custody: the counted cash against the expected; a difference opens a finance incident by itself
    const cc = (await f.list('cashCollection', `?shipmentId=${s4}`)).body.data[0]; expect(cc.data.senderId).toBe(x.sender.id);
    expect((await f.patch('cashCollection', cc.id, { status: 'settled' })).body.error.code).toBe('HANDOVER_ONLY');
    const ho = (await f.create('cashHandover', { driverId: x.driver.id, countedAmount: 79500, receiptNo: 'R-1' })).body.data;
    expect(ho.data).toMatchObject({ expectedAmount: 80000, difference: -500, status: 'mismatch', collections: 2 });
    const incd = (await f.get('incident', ho.data.incidentId)).body.data.data; expect(incd).toMatchObject({ type: 'cod_mismatch', department: 'finance', source: 'auto', amount: 500, driverId: x.driver.id });
    expect((await f.create('cashHandover', { driverId: x.driver.id, countedAmount: 1 })).body.error.code).toBe('NOTHING_TO_HAND_OVER');
    expect((await f.patch('cashHandover', ho.id, { countedAmount: 80000 })).status).toBe(405);
    // 3. the settlement: matched cash − shipping fees − return fees; prepared, reviewed and approved by three different people
    const a = await staff(f, 'accountant', 'acc1@alpha.test'); const b = await staff(f, 'accountant', 'acc2@alpha.test');
    const ms = (await a.create('merchantSettlement', { customerId: x.sender.id })).body.data;
    expect(ms.data).toMatchObject({ status: 'draft', codTotal: 80000, feesTotal: 25600, returnsTotal: 8000, payable: 46400, preparedBy: 'acc1@alpha.test' });
    expect((await f.create('merchantSettlement', { customerId: x.sender.id })).body.error.code).toBe('SETTLEMENT_OPEN');
    expect((await a.patch('merchantSettlement', ms.id, { status: 'approved' })).status).toBe(403); // approving needs settlements.approve
    expect((await a.patch('merchantSettlement', ms.id, { status: 'reviewed' })).body.error.code).toBe('SAME_PERSON');
    expect((await b.patch('merchantSettlement', ms.id, { status: 'paid' })).body.error.code).toBe('INVALID_TRANSITION');
    expect((await b.patch('merchantSettlement', ms.id, { status: 'reviewed' })).body.data.data.reviewedBy).toBe('acc2@alpha.test');
    expect((await b.patch('merchantSettlement', ms.id, { status: 'approved' })).status).toBe(403); // an accountant reviews; approving is management's
    expect((await f.patch('merchantSettlement', ms.id, { status: 'approved' })).body.data.data.approvedBy).toBe('Owner');
    expect((await a.patch('merchantSettlement', ms.id, { status: 'paid', reference: 'TRX-77' })).body.data.data.status).toBe('paid');
    for (const sid of [s1, s2, s3, s4]) expect((await inv(sid))[0].data.status).toBe('paid'); // the fees were taken out of the cash
    expect((await f.list('payment', '?method=settlement')).body.meta.total).toBe(4);
    expect((await f.create('payment', { invoiceId: (await inv(s1))[0].id, amount: 1, method: 'settlement' })).body.error.code).toBe('SETTLEMENT_ONLY');
    expect((await f.patch('merchantSettlement', ms.id, { note: 'edit' })).body.error.code).toBe('IMMUTABLE');
    expect((await f.create('merchantSettlement', { customerId: x.sender.id })).body.error.code).toBe('NOTHING_TO_SETTLE'); // its cash is taken
    // 4. a correction is a reversing settlement with its own review and approval; it reopens the fees and frees the cash
    const rv = (await a.create('merchantSettlement', { customerId: x.sender.id, reversalOf: ms.id })).body.data; expect(rv.data).toMatchObject({ payable: -46400, codTotal: -80000 });
    expect((await a.create('merchantSettlement', { customerId: x.sender.id, reversalOf: ms.id })).body.error.code).toBe('SETTLEMENT_OPEN');
    await b.patch('merchantSettlement', rv.id, { status: 'reviewed' }); await f.patch('merchantSettlement', rv.id, { status: 'approved' }); expect((await a.patch('merchantSettlement', rv.id, { status: 'paid' })).status).toBe(200);
    expect((await f.get('merchantSettlement', ms.id)).body.data.data).toMatchObject({ status: 'reversed', reversedBy: rv.id });
    for (const sid of [s1, s2, s3, s4]) expect((await inv(sid))[0].data).toMatchObject({ status: 'issued', paidAmount: 0 });
    expect((await f.list('payment', '?method=settlement')).body.meta.total).toBe(8); // nothing deleted: four reversing entries
    expect((await f.create('merchantSettlement', { customerId: x.sender.id, reversalOf: ms.id })).body.error.code).toBe('NOT_REVERSIBLE');
    // a rejected settlement frees its cash at once
    const again = (await a.create('merchantSettlement', { customerId: x.sender.id })).body.data; expect(again.data.payable).toBe(46400);
    expect((await b.patch('merchantSettlement', again.id, { status: 'rejected' })).status).toBe(200);
    const own = (await f.create('merchantSettlement', { customerId: x.sender.id })).body.data; await a.patch('merchantSettlement', own.id, { status: 'reviewed' });
    expect((await f.patch('merchantSettlement', own.id, { status: 'approved' })).body.error.code).toBe('SAME_PERSON'); // whoever prepares it never approves it
    await f.patch('merchantSettlement', own.id, { status: 'rejected' });
    expect((await a.create('merchantSettlement', { customerId: x.sender.id })).status).toBe(201);
  });
});

describe('phase 8 step 7: performance KPIs and job roles', () => {
  it('on-time and first-attempt rates, cost per shipment, vehicle utilization and incident resolution time from real data', async () => {
    const f = await fleet(); const x = await seed(f); const today = new Date().toISOString().slice(0, 10);
    await f.create('fleetVehicle', { plate: 'bk 1', type: 'bike', capacityKg: 20 }); // 2 active vehicles, 1 of them delivers
    const s1 = (await f.create('shipment', ship(x))).body.data; await assign(f, s1.id, x); await walk(f, s1.id, 'picked_up', 'out_for_delivery', 'delivered');
    const s2 = (await f.create('shipment', ship(x))).body.data; await assign(f, s2.id, x); await walk(f, s2.id, 'picked_up', 'out_for_delivery', 'failed_attempt', 'out_for_delivery', 'delivered');
    const s3 = (await f.create('shipment', ship(x))).body.data; await assign(f, s3.id, x);
    await setJson(ctx.db, 'records', 'data', { expectedDate: '2000-01-01' }, s3.id); // already late
    await walk(f, s3.id, 'picked_up', 'out_for_delivery', 'delivered'); expect((await f.get('shipment', s3.id)).body.data.data.onTime).toBe(false);
    expect((await f.get('shipment', s1.id)).body.data.data.onTime).toBe(true);
    await f.create('fleetExpense', { vehicleId: x.van.id, type: 'fuel', amount: 10000, date: today });
    const h1 = (await f.create('branch', { name: 'Hub A', kind: 'hub' })).body.data; const h2 = (await f.create('branch', { name: 'Hub B', kind: 'hub' })).body.data;
    const line = (await f.create('transportLine', { fromHubId: h1.id, toHubId: h2.id, departureTime: '21:00', durationHours: 5, capacityKg: 500, costPerTrip: 5000, active: true })).body.data;
    const trip = (await f.create('lineTrip', { lineId: line.id, date: today })).body.data; expect((await f.patch('lineTrip', trip.id, { status: 'departed' })).body.data.data.cost).toBe(5000);
    const inc = (await f.create('incident', { shipmentId: s1.id, type: 'complaint' })).body.data; await f.patch('incident', inc.id, { status: 'resolved', resolution: 'Called the customer' });
    const k = await f.kpis();
    expect(k).toMatchObject({ onTimeRate: 67, firstAttemptRate: 67, costPerShipment: 5000, vehicleUtilization: 50, avgResolutionMinutes: 0 }); // 2/3, 2/3, (10000 + 5000) / 3, 1 of 2
    expect(Object.keys(k).some((key) => key.startsWith('_'))).toBe(false); // the building blocks stay hidden
    expect((await f.report('deliveredByVehicle'))[0]).toEqual({ key: x.van.id, value: 3 });
    // a dispatcher sees the delivery rates but not the money
    const e = await employeeAgent(ctx.app, f, 'alpha'); const ek = (await e.agent.get('/api/v1/tenant/dashboard')).body.data.kpis;
    expect(ek.onTimeRate).toBe(67); expect(ek.costPerShipment).toBeUndefined();
  });
  it('each job role reaches only its own work', async () => {
    const f = await fleet(); const x = await seed(f);
    (await rawRun(ctx.db, sql`update subscriptions set plan_id = (select id from plans where product_slug = 'fleet' and tier = 'professional') where tenant_id = ${f.tenantId}`)); // Starter allows 3 users
    const as = async (role: string) => {
      const email = `${role}@alpha.test`; expect((await f.post('/api/v1/tenant/employees', { name: role, email, password: 'Staff-Pass-1234!', role })).status).toBe(201);
      const agent = request.agent(ctx.app); await agent.post('/api/v1/auth/login').send({ email, password: 'Staff-Pass-1234!' }); return agent;
    };
    const can = async (agent: request.Agent, path: string) => (await agent.get(`/api/v1/tenant/p/${path}`)).status;
    const d = await as('dispatcher'); expect(await can(d, 'assignment')).toBe(200); expect(await can(d, 'invoice')).toBe(403); expect(await can(d, 'merchantSettlement')).toBe(403);
    const h = await as('hub_supervisor'); expect(await can(h, 'lineTrip')).toBe(200); expect(await can(h, 'fleetExpense')).toBe(403); expect(await can(h, 'cashCollection')).toBe(403);
    const a = await as('accountant'); expect(await can(a, 'merchantSettlement')).toBe(200); expect(await can(a, 'cashHandover')).toBe(200); expect(await can(a, 'assignment')).toBe(403);
    const c = await as('customer_service'); expect(await can(c, 'inquiry')).toBe(200); expect(await can(c, 'incident')).toBe(200); expect(await can(c, 'merchantSettlement')).toBe(403);
    void x;
  });
});
