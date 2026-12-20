import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { setup, tenantClient, onTier, type TC } from './_helpers';
import { haversineKm } from '../src/products/defs/fleet-or';
import { productOf } from '../src/products/routes';
import { makeHookCtx } from '../src/products/store';

// Route planning for last-mile delivery (fleet-or.ts): map points, routes within capacity / delivery windows / shift, applying a route, demand forecast, cost per km.
let ctx: ReturnType<typeof setup>;
beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-12-16T06:30:00Z')); ctx = setup(); }); // 08:30 in Cairo: before routes leave at 09:00
afterEach(() => { vi.useRealTimers(); });
const fleet = (slug = 'alpha') => tenantClient(ctx.app, slug, 'fleet');
// a branch in Heliopolis and drop points around east Cairo
const P = { branch: ['30.0900', '31.3200'], nasr: ['30.0566', '31.3301'], korba: ['30.0911', '31.3225'], tagamoa: ['30.0074', '31.4913'], rehab: ['30.0580', '31.4920'], nozha: ['30.1080', '31.3510'], shorouk: ['30.1210', '31.6070'] };
async function seed(f: TC) {
  await onTier(ctx.db, f, 'professional'); // more than one branch: needs more than Starter's limit
  const branch = (await f.create('branch', { name: 'Heliopolis', lat: P.branch[0], lng: P.branch[1] })).body.data;
  const area = (await f.create('area', { name: 'East Cairo', branchId: branch.id, lat: '30.0700', lng: '31.3400' })).body.data;
  const nowhere = (await f.create('area', { name: 'Unmapped', branchId: branch.id })).body.data;
  const sender = (await f.create('customer', { name: 'Shop', phone: '01001234567' })).body.data;
  await f.create('shippingFeeRule', { name: 'Standard', serviceType: 'standard', baseFee: 5000, perKgFee: 0, includedKg: 1 });
  const van = (await f.create('fleetVehicle', { plate: 'van 1', type: 'van', capacityKg: 500, costPerKm: 400 })).body.data;
  const bike = (await f.create('fleetVehicle', { plate: 'bike 1', type: 'bike', capacityKg: 8, costPerKm: 100 })).body.data;
  const karim = (await f.create('driver', { name: 'Karim', phone: '01111111111', branchId: branch.id, vehicleId: van.id })).body.data;
  const ali = (await f.create('driver', { name: 'Ali', phone: '01222222222', branchId: branch.id, vehicleId: bike.id })).body.data;
  const ship = async (over: object) => { const r = await f.create('shipment', { senderId: sender.id, branchId: branch.id, recipientName: 'R', recipientPhone: '01099998888', recipientAddress: 'x', areaId: area.id, serviceType: 'standard', weightGrams: 2000, ...over }); expect(r.status).toBe(201); return r.body.data; };
  return { branch, area, nowhere, sender, van, bike, karim, ali, ship };
}
const plan = async (f: TC, branchId: string) => (await f.agent.get(`/api/v1/tenant/fleet/or/plan?branchId=${branchId}`));

describe('map points and delivery windows', () => {
  it('accepts a point with Arabic digits, refuses half a point or one out of range, and a window that ends before it starts', async () => {
    const f = await fleet(); const x = await seed(f);
    const s = await x.ship({ lat: '٣٠.٠٥٦٦', lng: '٣١.٣٣٠١', windowFrom: '10:00', windowTo: '13:00' }); expect(s.data).toMatchObject({ lat: '30.0566', lng: '31.3301', windowFrom: '10:00' });
    expect((await f.create('branch', { name: 'Half', lat: '30.1' })).status).toBe(400);
    expect((await f.create('area', { name: 'Far', lat: '95', lng: '31' })).status).toBe(400);
    expect((await f.patch('shipment', s.id, { windowFrom: '14:00' })).status).toBe(400); // after its own end (13:00)
    expect((await f.patch('shipment', s.id, { lat: '', lng: '' })).body.data.data.lat).toBeUndefined(); // taken off the map
    expect(haversineKm({ lat: 30.0444, lng: 31.2357 }, { lat: 31.2001, lng: 29.9187 })).toBeGreaterThan(175); // Cairo–Alexandria ≈ 180 km
    expect(haversineKm({ lat: 30.0444, lng: 31.2357 }, { lat: 31.2001, lng: 29.9187 })).toBeLessThan(185);
  });
});

describe('planning the day', () => {
  it('splits the parcels by capacity and windows, shorter than one trip each, and says why the rest were left out', async () => {
    const f = await fleet(); const x = await seed(f);
    const near = await x.ship({ lat: P.nasr[0], lng: P.nasr[1], weightGrams: 3000 }); const korba = await x.ship({ lat: P.korba[0], lng: P.korba[1], weightGrams: 1000, windowFrom: '09:00', windowTo: '09:30' });
    const tag = await x.ship({ lat: P.tagamoa[0], lng: P.tagamoa[1], weightGrams: 4000 }); const rehab = await x.ship({ lat: P.rehab[0], lng: P.rehab[1], weightGrams: 5000, priority: 'urgent' });
    const nozha = await x.ship({ lat: P.nozha[0], lng: P.nozha[1], weightGrams: 1500 }); const centre = await x.ship({ weightGrams: 1000 }); // no own point: the area's centre
    const lost = await x.ship({ areaId: x.nowhere.id, weightGrams: 1000 }); const heavy = await x.ship({ lat: P.shorouk[0], lng: P.shorouk[1], weightGrams: 900_000 });
    const late = await x.ship({ lat: P.shorouk[0], lng: P.shorouk[1], windowFrom: '06:00', windowTo: '08:00' }); // the window has already passed
    const r = await plan(f, x.branch.id); expect(r.status).toBe(200); const p = r.body.data;
    const placed = p.routes.flatMap((rt: { stops: { shipmentId: string }[] }) => rt.stops.map((s) => s.shipmentId));
    expect(new Set(placed)).toEqual(new Set([near.id, korba.id, tag.id, rehab.id, nozha.id, centre.id]));
    expect(Object.fromEntries(p.unplanned.map((u: { id: string; why: string }) => [u.id, u.why]))).toEqual({ [lost.id]: 'no location', [heavy.id]: 'too heavy', [late.id]: 'window' });
    for (const rt of p.routes) { expect(rt.loadPct).toBeLessThanOrEqual(100); expect(Math.abs(rt.cost - rt.km * (rt.driverId === x.karim.id ? 400 : 100))).toBeLessThanOrEqual(50); }
    const stopOf = (id: string) => p.routes.flatMap((rt: { stops: { shipmentId: string; eta: string }[] }) => rt.stops).find((s: { shipmentId: string }) => s.shipmentId === id);
    expect(stopOf(korba.id).eta >= '09:00' && stopOf(korba.id).eta <= '09:30').toBe(true); // inside its window
    const bikeRoute = p.routes.find((rt: { driverId: string }) => rt.driverId === x.ali.id); if (bikeRoute) expect(bikeRoute.stops.every((s: { shipmentId: string }) => s.shipmentId !== rehab.id)).toBe(true); // the urgent 5 kg parcel goes in the van
    expect(p.km).toBeLessThan(p.naiveKm); expect(p.start).toBe('09:00');
    expect((await plan(f, x.area.id)).status).toBe(404); // not a branch
    const bare = (await f.create('branch', { name: 'No map' })).body.data; expect((await plan(f, bare.id)).body.error.code).toBe('NO_LOCATION');
  });

  it('applies a route in one go: assignments in order, the route with its kilometres and cost, the driver sees the order; a second apply is refused', async () => {
    const f = await fleet(); const x = await seed(f);
    const a = await x.ship({ lat: P.nasr[0], lng: P.nasr[1] }); const b = await x.ship({ lat: P.tagamoa[0], lng: P.tagamoa[1] }); const c = await x.ship({ lat: P.nozha[0], lng: P.nozha[1] });
    const route = (await plan(f, x.branch.id)).body.data.routes.find((rt: { driverId: string }) => rt.driverId === x.karim.id) ?? (await plan(f, x.branch.id)).body.data.routes[0];
    const ids = route.stops.map((s: { shipmentId: string }) => s.shipmentId);
    const r = await f.post('/api/v1/tenant/fleet/or/apply', { branchId: x.branch.id, driverId: route.driverId, shipmentIds: ids }); expect(r.status).toBe(201);
    const dr = (await f.get('deliveryRoute', r.body.data.route.id)).body.data.data;
    expect(dr).toMatchObject({ driverId: route.driverId, stopCount: ids.length, status: 'planned', km: Math.max(1, Math.round(route.km)) }); expect(dr.cost).toBe(route.cost);
    expect(dr.stops.map((s: { shipmentId: string; seq: number }) => [s.shipmentId, s.seq])).toEqual(ids.map((id: string, i: number) => [id, i + 1]));
    for (const [i, id] of ids.entries()) {
      const as = (await f.list('assignment', `?shipmentId=${id}`)).body.data[0].data; expect(as).toMatchObject({ driverId: route.driverId, routeId: r.body.data.route.id, seq: i + 1, status: 'assigned' });
      expect((await f.get('shipment', id)).body.data.data.routeSeq).toBe(i + 1);
    }
    expect([a.id, b.id, c.id].filter((id) => ids.includes(id)).length).toBe(ids.length);
    const again = await f.post('/api/v1/tenant/fleet/or/apply', { branchId: x.branch.id, driverId: route.driverId, shipmentIds: ids }); expect(again.status).toBe(409); expect(again.body.data.failed).toHaveLength(ids.length);
    expect((await f.create('deliveryRoute', { date: '2026-12-16' })).status).toBe(405); // routes come from planning only
  });

  it('smart dispatch also weighs the distance once the driver and the address are on the map', async () => {
    const f = await fleet(); const x = await seed(f);
    const s = await x.ship({ lat: P.nasr[0], lng: P.nasr[1] });
    const sug = (await f.agent.get('/api/v1/tenant/fleet/dispatch/suggest')).body.data.items.find((i: { shipmentId: string }) => i.shipmentId === s.id);
    expect(sug.reason).toMatch(/كم|km/); // both drivers start from the branch
  });
});

describe('demand forecast and cost per kilometre', () => {
  it('expects the same weekday as before, rising with the trend, and divides the month cost by the route kilometres', async () => {
    const f = await fleet(); const x = await seed(f);
    const c = makeHookCtx({ db: ctx.db, tenantId: f.tenantId, userId: '', product: await productOf(ctx.db, f.tenantId) }, ctx.db);
    const day = (n: number) => new Date(Date.parse('2026-12-16T00:00:00Z') + n * 86_400_000).toISOString().slice(0, 10);
    for (let k = 1; k <= 56; k++) { const wd = new Date(`${day(-k)}T00:00:00Z`).getUTCDay(); const n = wd === 5 ? 1 : k <= 28 ? 6 : 4; for (let i = 0; i < n; i++) await c.create('shipment', { senderId: x.sender.id, branchId: x.branch.id, recipientName: 'h', recipientPhone: '01000000000', recipientAddress: 'x', recipientCity: 'c', serviceType: 'standard', weightGrams: 1000, status: 'delivered', createdDate: day(-k) }); }
    const fc = (await f.agent.get('/api/v1/tenant/fleet/or/forecast?days=7')).body.data;
    expect(fc.trendPct).toBeGreaterThan(20); // the last four weeks were busier
    const fri = fc.days.find((d: { weekday: number }) => d.weekday === 5), wed = fc.days.find((d: { weekday: number }) => d.weekday === 3);
    expect(fri.expected).toBeLessThan(wed.expected); expect(wed.low).toBeLessThanOrEqual(wed.expected); expect(wed.high).toBeGreaterThanOrEqual(wed.expected);
    expect(fc.history).toHaveLength(28); expect(fc.days).toHaveLength(7);
    expect((await f.agent.get(`/api/v1/tenant/fleet/or/forecast?days=7&branchId=${x.branch.id}`)).body.data.total).toBe(fc.total);
    expect((await f.agent.get('/api/v1/tenant/fleet/or/forecast?days=90')).status).toBe(400);
    // cost per km: this month's real operating cost / kilometres of the applied routes
    await f.create('fleetExpense', { vehicleId: x.van.id, type: 'fuel', amount: 60000, date: '2026-12-10' });
    await c.create('deliveryRoute', { date: '2026-12-10', branchId: x.branch.id, driverId: x.karim.id, vehicleId: x.van.id, stops: [], stopCount: 5, km: 40, minutes: 200, cost: 16000, status: 'completed' });
    await c.create('deliveryRoute', { date: '2026-12-11', branchId: x.branch.id, driverId: x.karim.id, vehicleId: x.van.id, stops: [], stopCount: 5, km: 20, minutes: 100, cost: 8000, status: 'cancelled' });
    const k = await f.kpis(); expect(k.costPerKm).toBe(1500); // 60,000 / 40 km (the cancelled route does not count)
    expect(k._kmMonth).toBeUndefined();
  });

  it('keeps every tenant to its own branches, and other products do not have it', async () => {
    const f = await fleet(); const x = await seed(f); const g = await fleet('beta');
    expect((await plan(g, x.branch.id)).status).toBe(404);
    expect((await g.post('/api/v1/tenant/fleet/or/apply', { branchId: x.branch.id, driverId: x.karim.id, shipmentIds: ['x'] })).status).toBe(404);
    const shop = await tenantClient(ctx.app, 'gamma', 'ecommerce'); expect((await shop.agent.get('/api/v1/tenant/fleet/or/forecast')).status).toBe(404);
  });
});
