import { HttpError } from '../../errors';
import { checkCoords, productSetting, tenantLocalNow, type EntityDef, type HookCtx, type ProductSetting, type RecordRow } from '../framework';
import { flatMapSeq, mapSeq, reduceSeq } from '../../async-seq';

/*
 * Operations research for last-mile delivery (plan 3 / "OR phase"):
 *  - places: a branch, a delivery area (its centre) and a shipment (its exact drop point) can carry map coordinates;
 *  - distance: great-circle distance times a road factor the owner sets (no outside routing service is called; one can replace `roadKm` later);
 *  - routes: a capacitated vehicle routing plan with delivery time windows (CVRPTW), built by cheapest feasible insertion and improved by 2-opt
 *    and moving stops between routes; it respects each vehicle's free capacity, each shipment's window and the driver's shift end;
 *  - demand: next days' shipments forecast from the same weekday of the last 8 weeks, weighted toward recent weeks, with a trend;
 *  - cost: every applied route keeps its kilometres and cost, so the dashboard shows the cost per kilometre and per delivery.
 */
const G = { groupAr: 'تخطيط المسارات والمسافات', groupEn: 'Route planning & distances' };
export const OR_SETTINGS: Record<string, ProductSetting> = {
  roadFactorPct: { ...G, labelAr: 'معامل الطريق (%)', labelEn: 'Road factor (%)', hintAr: 'المسافة على الطريق أطول من الخط المستقيم: 130 تعني 30% زيادة', hintEn: 'Roads are longer than a straight line: 130 means 30% more', min: 100, max: 300, default: 130 },
  avgSpeedKmh: { ...G, labelAr: 'متوسط السرعة داخل المدينة (كم/س)', labelEn: 'Average city speed (km/h)', min: 5, max: 120, default: 25 },
  serviceMinutes: { ...G, labelAr: 'دقائق التسليم عند كل عنوان', labelEn: 'Minutes spent at each stop', min: 0, max: 120, default: 8 },
  routeStartHour: { ...G, labelAr: 'ساعة خروج المسارات', labelEn: 'Hour routes leave', min: 0, max: 23, default: 9 },
  dispatchProximityWeight: { groupAr: 'التوزيع الذكي للمناديب', groupEn: 'Smart dispatch', labelAr: 'أهمية قرب المندوب من العنوان', labelEn: 'Weight: driver close to the address', hintAr: 'يُحسب فقط لما يكون موقع المندوب والعنوان معروفين', hintEn: 'Counts only when both the driver and the address have a location', min: 0, max: 100, default: 25 },
  proximityMaxKm: { groupAr: 'التوزيع الذكي للمناديب', groupEn: 'Smart dispatch', labelAr: 'أبعد مسافة مقبولة للمندوب (كم)', labelEn: 'Farthest useful distance (km)', min: 1, max: 500, default: 20 },
};
const set = async (ctx: HookCtx, k: string) => await productSetting(ctx, OR_SETTINGS, k);

export type Pt = { lat: number; lng: number };
export const pointOf = (d: Record<string, unknown> | undefined): Pt | null => {
  if (!d) return null; const lat = Number(d.lat), lng = Number(d.lng);
  return d.lat !== undefined && d.lat !== '' && d.lng !== undefined && d.lng !== '' && Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 ? { lat, lng } : null;
};
/** Great-circle distance in km. */
export function haversineKm(a: Pt, b: Pt) {
  const R = 6371, r = Math.PI / 180, dLat = (b.lat - a.lat) * r, dLng = (b.lng - a.lng) * r;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dLng / 2) ** 2; return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}
/** Road distance with the owner's road factor already read (the planner's inner loops measure thousands of legs with one setting). */
const kmWith = (factorPct: number) => (a: Pt, b: Pt) => (haversineKm(a, b) * factorPct) / 100;
export const roadKm = async (ctx: HookCtx, a: Pt, b: Pt) => kmWith(await set(ctx, 'roadFactorPct'))(a, b);
/** Where a shipment goes: its own drop point, else the centre of its delivery area. */
export const shipmentPoint = async (ctx: HookCtx, s: RecordRow) => pointOf(s.data) ?? (s.data.areaId ? pointOf((await ctx.get(String(s.data.areaId)))?.data) : null);
/** Where a driver is: the last point the driver app reported in the last 3 hours, else their branch. */
export async function driverPoint(ctx: HookCtx, d: RecordRow): Promise<Pt | null> {
  const fresh = d.data.lastSeenAt && Date.parse(String(d.data.lastSeenAt)) > ctx.now.getTime() - 3 * 3_600_000; const own = fresh ? pointOf({ lat: d.data.lastLat, lng: d.data.lastLng }) : null;
  return own ?? (d.data.branchId ? pointOf((await ctx.get(String(d.data.branchId)))?.data) : null);
}
/** 0-1: how close a driver is to the address (1 = there, 0 = at or past the farthest useful distance), or null when either place is unknown. */
export async function proximity(ctx: HookCtx, s: RecordRow, d: RecordRow): Promise<{ score: number; km: number } | null> {
  const a = await shipmentPoint(ctx, s), b = await driverPoint(ctx, d); if (!a || !b) return null; const km = await roadKm(ctx, b, a);
  return { score: Math.max(0, 1 - km / await set(ctx, 'proximityMaxKm')), km: Math.round(km * 10) / 10 };
}

/** Map point fields shared by branches, delivery areas and shipments. */
export const PLACE_FIELDS = { lat: { type: 'string', max: 20 }, lng: { type: 'string', max: 20 } } as const;
/** Normalizes the map point (Arabic digits, both or neither) and checks a delivery window ("from" before "to"). */
export function placeAndWindow(ctx: HookCtx, d: Record<string, unknown>) {
  const pt = checkCoords(ctx, d); const out: Record<string, unknown> = { ...d, lat: pt?.lat ?? null, lng: pt?.lng ?? null };
  if ('windowFrom' in d || 'windowTo' in d) { const f = d.windowFrom ? String(d.windowFrom) : '', t = d.windowTo ? String(d.windowTo) : '';
    if (f && t && f >= t) ctx.fail(400, 'VALIDATION_ERROR', 'The delivery window must end after it starts', 'windowTo'); }
  return out;
}

/* ---------------------------------------------------------------- CVRPTW */
export interface Stop { id: string; code: string | null; pt: Pt; grams: number; from: number; to: number; priority: number }
export interface Vehicle { driverId: string; driverName: string; vehicleId: string; plate: string; capGrams: number; endMin: number; costPerKm: number }
interface Leg { stop: Stop; arrive: number; km: number }
export interface PlannedRoute { vehicle: Vehicle; legs: Leg[]; km: number; backKm: number; minutes: number; grams: number; cost: number }
export interface Plan { routes: PlannedRoute[]; unplanned: { id: string; code: string | null; why: string }[]; km: number; ms: number }

/** Simulates one sequence: arrival at each stop (waiting when early) and the return; when strict, null if a window, the capacity or the shift end is broken. */
function simulate(order: Stop[], v: Vehicle, depot: Pt, dist: (a: Pt, b: Pt) => number, speed: number, service: number, start: number, strict = true): { legs: Leg[]; km: number; backKm: number; end: number; grams: number } | null {
  let t = start, at = depot, km = 0, grams = 0; const legs: Leg[] = [];
  for (const s of order) {
    grams += s.grams; if (strict && grams > v.capGrams) return null;
    const d = dist(at, s.pt); t += (d / speed) * 60; if (t < s.from) t = s.from; if (strict && t > s.to) return null;
    legs.push({ stop: s, arrive: t, km: d }); km += d; t += service; at = s.pt;
  }
  const back = order.length ? dist(at, depot) : 0; const end = t + (back / speed) * 60; if (strict && order.length && end > v.endMin + 60) return null; // an hour of grace to drive back after the shift
  return { legs, km: km + back, backKm: back, end, grams };
}

/**
 * Plans delivery routes from one depot. Tight windows and urgent shipments are placed first; each one goes where it adds the least distance
 * among all feasible positions of all routes (a vehicle not used yet starts a new route). Then 2-opt inside each route and moving single
 * stops between routes shorten the plan while every rule still holds. A shipment that fits nowhere comes back with the reason.
 */
export async function planRoutes(ctx: HookCtx, depot: Pt, stops: Stop[], vehicles: Vehicle[], start: number): Promise<Plan> {
  const t0 = performance.now(); const speed = await set(ctx, 'avgSpeedKmh'), service = await set(ctx, 'serviceMinutes');
  const km = kmWith(await set(ctx, 'roadFactorPct'));
  const cache = new Map<string, number>(); const dist = (a: Pt, b: Pt) => { const k = `${a.lat},${a.lng}|${b.lat},${b.lng}`; let v = cache.get(k); if (v === undefined) { v = km(a, b); cache.set(k, v); } return v; };
  const sim = (o: Stop[], v: Vehicle) => simulate(o, v, depot, dist, speed, service, start);
  const routes: { v: Vehicle; order: Stop[]; km: number }[] = []; const free = [...vehicles].sort((a, b) => b.capGrams - a.capGrams); const unplanned: Plan['unplanned'] = [];
  const queue = [...stops].sort((a, b) => a.priority - b.priority || a.to - b.to || dist(depot, b.pt) - dist(depot, a.pt));
  for (const s of queue) {
    let best: { r: number; i: number; delta: number } | null = null;
    routes.forEach((r, ri) => { for (let i = 0; i <= r.order.length; i++) { const o = [...r.order.slice(0, i), s, ...r.order.slice(i)]; const x = sim(o, r.v); if (x && (!best || x.km - r.km < best.delta)) best = { r: ri, i, delta: x.km - r.km }; } });
    const fresh = free.find((v) => sim([s], v)); const freshKm = fresh ? sim([s], fresh)!.km : Infinity;
    if (best && (best as { delta: number }).delta <= freshKm) { const b = best as { r: number; i: number }; const r = routes[b.r]; r.order.splice(b.i, 0, s); r.km = sim(r.order, r.v)!.km; continue; }
    if (fresh) { free.splice(free.indexOf(fresh), 1); routes.push({ v: fresh, order: [s], km: freshKm }); continue; }
    const why = !vehicles.length ? 'no vehicle' : vehicles.every((v) => s.grams > v.capGrams) ? 'too heavy' : vehicles.every((v) => !sim([s], { ...v, capGrams: Infinity, endMin: Infinity })) ? 'window' : vehicles.every((v) => !sim([s], { ...v, capGrams: Infinity })) ? 'shift' : 'full';
    unplanned.push({ id: s.id, code: s.code, why });
  }
  // 2-opt inside each route
  for (const r of routes) {
    let better = true, guard = 0;
    while (better && guard++ < 50) { better = false;
      for (let i = 0; i < r.order.length - 1; i++) for (let j = i + 1; j < r.order.length; j++) {
        const o = [...r.order.slice(0, i), ...r.order.slice(i, j + 1).reverse(), ...r.order.slice(j + 1)]; const x = sim(o, r.v); if (x && x.km < r.km - 1e-6) { r.order = o; r.km = x.km; better = true; }
      } }
  }
  // move single stops between routes (also empties a route when its stops fit elsewhere)
  let moved = true, guard = 0;
  while (moved && guard++ < 20) { moved = false;
    for (const a of routes) for (let i = 0; i < a.order.length; i++) for (const b of routes) { if (a === b) continue;
      const from = [...a.order.slice(0, i), ...a.order.slice(i + 1)]; const fa = from.length ? sim(from, a.v) : { km: 0 }; if (!fa) continue;
      for (let j = 0; j <= b.order.length; j++) { const to = [...b.order.slice(0, j), a.order[i], ...b.order.slice(j)]; const fb = sim(to, b.v);
        if (fb && fa.km + fb.km < a.km + b.km - 1e-6) { a.order = from; a.km = fa.km; b.order = to; b.km = fb.km; moved = true; break; } }
      if (moved) break; }
  }
  const out: PlannedRoute[] = routes.filter((r) => r.order.length).map((r) => { const x = sim(r.order, r.v)!; const km = Math.round(x.km * 10) / 10;
    return { vehicle: r.v, legs: x.legs.map((l) => ({ ...l, km: Math.round(l.km * 10) / 10 })), km, backKm: Math.round(x.backKm * 10) / 10, minutes: Math.round(x.end - start), grams: x.grams, cost: Math.round(x.km * r.v.costPerKm) }; });
  return { routes: out, unplanned, km: Math.round(out.reduce((a, r) => a + r.km, 0) * 10) / 10, ms: Math.round(performance.now() - t0) };
}
export const hhmm = (m: number) => `${String(Math.floor(m / 60) % 24).padStart(2, '0')}:${String(Math.round(m) % 60).padStart(2, '0')}`;
export const minutesOf = (t: unknown, d: number) => (t && /^\d{2}:\d{2}/.test(String(t)) ? Number(String(t).slice(0, 2)) * 60 + Number(String(t).slice(3, 5)) : d);
export const routeStart = async (ctx: HookCtx) => Math.max(await set(ctx, 'routeStartHour') * 60, (await tenantLocalNow(ctx)).minutes);

/** A planned route once applied: the order of the stops, the kilometres and the cost, for the driver and the cost-per-kilometre figure. */
export const deliveryRoute: EntityDef = { key: 'deliveryRoute', module: 'dispatch', labelEn: 'Delivery route', labelAr: 'مسار توصيل', titleField: '$code', subtitleField: 'status', autoCode: 'RT-', noCreate: true, noDelete: true,
  filterable: ['date', 'driverId', 'vehicleId', 'branchId', 'status'], defaultSort: { field: 'date', dir: 'desc' }, flow: { planned: ['completed', 'cancelled'] },
  fields: { date: { type: 'date', readonly: true }, branchId: { type: 'ref', entity: 'branch', readonly: true }, driverId: { type: 'ref', entity: 'driver', readonly: true }, vehicleId: { type: 'ref', entity: 'fleetVehicle', readonly: true },
    stops: { type: 'lines', readonly: true, fields: { shipmentId: { type: 'ref', entity: 'shipment' }, seq: { type: 'int' }, eta: { type: 'time' }, km: { type: 'string' } } },
    stopCount: { type: 'int', readonly: true }, km: { type: 'int', readonly: true }, minutes: { type: 'int', readonly: true }, cost: { type: 'money', readonly: true },
    status: { type: 'enum', values: ['planned', 'completed', 'cancelled'], default: 'planned' } } };

/* ---------------------------------------------------------------- demand forecast */
const ymd = (ms: number) => new Date(ms).toISOString().slice(0, 10);
/**
 * Shipments expected per day for the next `days` days: for each weekday, the same weekday of the last 8 weeks weighted toward recent weeks
 * (weights 8..1), times the trend of the last 4 weeks against the 4 before (bounded to ±50%). The band is ± one weighted standard deviation.
 */
export async function forecastDemand(ctx: HookCtx, days: number, branchId?: string) {
  const today = Date.parse(`${(await tenantLocalNow(ctx)).date}T00:00:00Z`); const counts = new Map<string, number>();
  for (let i = 1; i <= 56; i++) { const d = ymd(today - i * 86_400_000); counts.set(d, (await ctx.find('shipment', { createdDate: d })).filter((s) => !branchId || s.data.branchId === branchId || s.data.destBranchId === branchId).length); }
  const week = (w: number) => Array.from({ length: 7 }, (_, k) => counts.get(ymd(today - (w * 7 + k + 1) * 86_400_000)) ?? 0).reduce((a, b) => a + b, 0);
  const recent = week(0) + week(1) + week(2) + week(3), older = week(4) + week(5) + week(6) + week(7);
  const trend = older > 0 ? Math.min(1.5, Math.max(0.5, recent / older)) : 1;
  const out = Array.from({ length: days }, (_, k) => {
    const day = today + k * 86_400_000; const hist = Array.from({ length: 8 }, (_, w) => ({ n: counts.get(ymd(day - (w + 1) * 7 * 86_400_000)) ?? 0, w: 8 - w }));
    const W = hist.reduce((a, h) => a + h.w, 0); const mean = hist.reduce((a, h) => a + h.n * h.w, 0) / W; const sd = Math.sqrt(hist.reduce((a, h) => a + h.w * (h.n - mean) ** 2, 0) / W);
    const expected = mean * trend;
    return { date: ymd(day), weekday: new Date(day).getUTCDay(), expected: Math.round(expected * 10) / 10, low: Math.max(0, Math.round((expected - sd) * 10) / 10), high: Math.round((expected + sd) * 10) / 10 };
  });
  const history = Array.from({ length: 28 }, (_, i) => { const d = ymd(today - (28 - i) * 86_400_000); return { date: d, count: counts.get(d) ?? 0 }; });
  return { trendPct: Math.round((trend - 1) * 100), days: out, history, total: Math.round(out.reduce((a, d) => a + d.expected, 0)) };
}

/* ---------------------------------------------------------------- planning a branch's day */
const PRI: Record<string, number> = { urgent: 0, high: 1, normal: 2 };
const DISPATCHABLE_NOW = ['created', 'picked_up', 'at_hub', 'failed_attempt'];
const OPEN_A = ['assigned', 'accepted'];

/** The depot, its waiting shipments as stops (those already at their delivery branch and not assigned) and the free vehicles of its drivers. */
export async function branchInputs(ctx: HookCtx, branchId: string) {
  const b = await ctx.get(branchId); if (!b || b.entityType !== 'branch') ctx.fail(404, 'NOT_FOUND', 'Branch not found');
  const depot = pointOf(b!.data); if (!depot) ctx.fail(409, 'NO_LOCATION', 'Set the branch location on the map first');
  const busy = new Set<string>(); const load = new Map<string, number>(); const tasks = new Map<string, number>();
  for (const st of OPEN_A) for (const a of await ctx.find('assignment', { status: st })) { busy.add(String(a.data.shipmentId)); tasks.set(String(a.data.driverId), (tasks.get(String(a.data.driverId)) ?? 0) + 1);
    if (a.data.vehicleId) load.set(String(a.data.vehicleId), (load.get(String(a.data.vehicleId)) ?? 0) + Number((await ctx.get(String(a.data.shipmentId)))?.data.weightGrams ?? 0)); }
  const stops: Stop[] = [], missing: Plan['unplanned'] = [];
  const waiting = await flatMapSeq(DISPATCHABLE_NOW, async (st) => [...await ctx.find('shipment', { destBranchId: branchId, status: st }), ...(await ctx.find('shipment', { branchId, status: st })).filter((s) => !s.data.destBranchId)]); // no network route: delivered by the branch that took it
  for (const s of waiting) {
    if (busy.has(s.id) || s.data.nextLineId) continue; const pt = await shipmentPoint(ctx, s);
    if (!pt) { missing.push({ id: s.id, code: s.code, why: 'no location' }); continue; }
    stops.push({ id: s.id, code: s.code, pt, grams: Number(s.data.weightGrams ?? 0), from: minutesOf(s.data.windowFrom, 0), to: minutesOf(s.data.windowTo, 24 * 60), priority: PRI[String(s.data.priority)] ?? 2 });
  }
  const today = (await tenantLocalNow(ctx)).date; const vehicles: Vehicle[] = [];
  for (const d of await ctx.find('driver', { branchId })) {
    if (d.data.active === false || !d.data.vehicleId || (d.data.licenseExpiry && String(d.data.licenseExpiry) < today)) continue;
    const v = await ctx.get(String(d.data.vehicleId)); if (!v || v.data.status !== 'active') continue;
    const cap = Number(v.data.capacityKg) * 1000 - (load.get(v.id) ?? 0); if (cap <= 0) continue;
    vehicles.push({ driverId: d.id, driverName: String(d.data.name), vehicleId: v.id, plate: String(v.data.plate), capGrams: cap, endMin: minutesOf(d.data.shiftEnd, 22 * 60), costPerKm: Number(v.data.costPerKm ?? 0) });
  }
  return { branch: b!, depot: depot!, stops, missing, vehicles, tasks };
}

/** The plan shown to the dispatcher, with the distance the same shipments would take one trip each (to show what the plan saves). */
export async function planBranch(ctx: HookCtx, branchId: string) {
  const inp = await branchInputs(ctx, branchId); const start = await routeStart(ctx); const plan = await planRoutes(ctx, inp.depot, inp.stops, inp.vehicles, start);
  const naiveKm = Math.round(await reduceSeq(inp.stops, async (a, s) => a + 2 * await roadKm(ctx, inp.depot, s.pt), 0) * 10) / 10;
  const ship = async (id: string) => (await ctx.get(id))!.data;
  return { branch: { id: inp.branch.id, name: inp.branch.data.name, ...inp.depot }, start: hhmm(start), km: plan.km, naiveKm, ms: plan.ms, vehicles: inp.vehicles.length,
    routes: await mapSeq(plan.routes, async (r) => ({ driverId: r.vehicle.driverId, driverName: r.vehicle.driverName, vehicleId: r.vehicle.vehicleId, plate: r.vehicle.plate, km: r.km, backKm: r.backKm, minutes: r.minutes, cost: r.cost,
      loadPct: Math.round((r.grams / r.vehicle.capGrams) * 100), end: hhmm(start + r.minutes),
      stops: await mapSeq(r.legs, async (l) => ({ shipmentId: l.stop.id, code: l.stop.code, lat: l.stop.pt.lat, lng: l.stop.pt.lng, eta: hhmm(l.arrive), km: l.km, recipientName: (await ship(l.stop.id)).recipientName, window: l.stop.from > 0 || l.stop.to < 1440 ? `${hhmm(l.stop.from)}–${hhmm(l.stop.to)}` : null })) })),
    unplanned: [...plan.unplanned, ...inp.missing] };
}

/**
 * Applies one route the dispatcher approved, in one transaction: an assignment per stop (all the usual assignment rules), then the route
 * with its kilometres and cost measured again here (never taken from the browser). A stop someone assigned meanwhile is reported and skipped.
 */
export async function applyRoute(ctx: HookCtx, branchId: string, driverId: string, shipmentIds: string[]) {
  const inp = await branchInputs(ctx, branchId); const v = inp.vehicles.find((x) => x.driverId === driverId); if (!v) ctx.fail(409, 'DRIVER_UNAVAILABLE', 'The driver has no free vehicle at this branch');
  const done: Stop[] = [], failed: { shipmentId: string; error: string }[] = [];
  for (const id of shipmentIds) {
    const st = inp.stops.find((s) => s.id === id); if (!st) { failed.push({ shipmentId: id, error: 'The shipment is not waiting at this branch any more' }); continue; }
    try { await ctx.createFull('assignment', { shipmentId: id, driverId, vehicleId: v!.vehicleId }); done.push(st); } catch (e) { if (e instanceof HttpError) failed.push({ shipmentId: id, error: e.message }); else throw e; }
  }
  if (!done.length) return { route: null, failed };
  const start = await routeStart(ctx); const x = simulate(done, v!, inp.depot, kmWith(await set(ctx, 'roadFactorPct')), await set(ctx, 'avgSpeedKmh'), await set(ctx, 'serviceMinutes'), start, false)!;
  const rows = x.legs.map((l, i) => ({ shipmentId: l.stop.id, seq: i + 1, eta: hhmm(l.arrive), km: l.km.toFixed(1) }));
  const route = await ctx.create('deliveryRoute', { date: (await tenantLocalNow(ctx)).date, branchId, driverId, vehicleId: v!.vehicleId, stops: rows, stopCount: rows.length, km: Math.max(1, Math.round(x.km)), minutes: Math.round(x.end - start), cost: Math.round(x.km * v!.costPerKm), status: 'planned' });
  for (const r of rows) { for (const a of await ctx.find('assignment', { shipmentId: r.shipmentId })) if (OPEN_A.includes(String(a.data.status))) await ctx.patch(a.id, { routeId: route.id, seq: r.seq }); await ctx.patch(r.shipmentId, { routeId: route.id, routeSeq: r.seq }); }
  return { route: { id: route.id, code: route.code, km: route.data.km, cost: route.data.cost, stops: rows.length }, failed };
}

/** The branches on the map with how many parcels wait at each and how many drivers have a free vehicle: the planning page opens on the busiest. */
export async function branchesOverview(ctx: HookCtx) {
  return (await mapSeq((await ctx.find('branch', { active: true })).filter((b) => pointOf(b.data)).slice(0, 100), async (b) => { const x = await branchInputs(ctx, b.id); return { id: b.id, name: String(b.data.name), kind: String(b.data.kind ?? 'branch'), waiting: x.stops.length + x.missing.length, drivers: x.vehicles.length }; }))
    .sort((a, b) => b.waiting - a.waiting || a.name.localeCompare(b.name, 'ar'));
}
