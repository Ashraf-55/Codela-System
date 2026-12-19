import { applyBasisPoints } from '@codela/shared';
import { latinDigits, type EntityDef, type HookCtx, type ProductDef } from '../framework';
import { INCIDENT_SETTINGS, alertRecipient, incident } from './fleet-incidents';
import { DISPATCH_SETTINGS, currentPool, dispatchEnv, evaluate } from './fleet-dispatch';
import { OR_SETTINGS, PLACE_FIELDS, deliveryRoute, placeAndWindow } from './fleet-or';
import { cashCollection, cashHandover, invoice, invoiceShipment, merchantSettlement, payment } from './fleet-finance';
import { boardNextTrip, event, hubOf, lineTrip, planRoute, transportLine, type RouteRow } from './fleet-network';
import { forEachSeq, reduceSeq } from '../../async-seq';

const normPhone = (p: unknown) => latinDigits(String(p ?? '')).replace(/[\s\-().]/g, '');
const today = (ctx: HookCtx) => ctx.now.toISOString().slice(0, 10);

/** Branches and sorting hubs are one list: a hub is a branch of kind "hub", and every branch names the hub that sorts its parcels. */
const branch: EntityDef = { key: 'branch', module: 'branches', labelEn: 'Branch', labelAr: 'فرع', titleField: 'name', subtitleField: 'kind', searchFields: ['name', 'address'], filterable: ['active', 'kind', 'hubId'],
  fields: { name: { type: 'string', required: true }, kind: { type: 'enum', values: ['branch', 'hub'], default: 'branch' }, hubId: { type: 'ref', entity: 'branch' }, dailyCapacity: { type: 'int', min: 1, max: 1_000_000 },
    address: { type: 'string' }, phone: { type: 'phone' }, active: { type: 'bool', default: true }, ...PLACE_FIELDS },
  beforeSave: async (ctx, { data: input, existing }) => {
    const data = 'lat' in input || 'lng' in input ? placeAndWindow(ctx, { ...existing?.data, ...input }) : input; const d = { ...(existing?.data ?? {}), ...data };
    if (d.kind === 'hub') return { ...data, hubId: null }; // a hub sorts its own parcels
    if (d.hubId) { const h = await ctx.get(String(d.hubId)); if (!h || h.entityType !== 'branch' || h.data.kind !== 'hub' || h.id === existing?.id) ctx.fail(400, 'NOT_A_HUB', 'Lines run between sorting hubs: choose a branch whose type is sorting hub'); }
    return data;
  },
  public: { fields: ['name', 'address', 'phone'], filter: { active: true }, title: ['فروعنا ومراكز الفرز', 'Our branches and hubs'] } };
const customer: EntityDef = { key: 'customer', module: 'fleetCustomers', labelEn: 'Customer', labelAr: 'عميل', titleField: 'name', subtitleField: '$code', autoCode: 'CU-', searchFields: ['name', 'phone', 'email', 'company'],
  fields: { name: { type: 'string', required: true }, company: { type: 'string' }, phone: { type: 'phone', required: true, unique: true }, email: { type: 'email' }, address: { type: 'string' } } };
const driver: EntityDef = { key: 'driver', module: 'drivers', labelEn: 'Driver', labelAr: 'سائق', titleField: 'name', searchFields: ['name', 'phone', 'licenseNo'], filterable: ['active', 'branchId'],
  fields: { name: { type: 'string', required: true }, phone: { type: 'phone' }, licenseNo: { type: 'string', max: 40 }, licenseExpiry: { type: 'date' }, branchId: { type: 'ref', entity: 'branch' }, active: { type: 'bool', default: true },
    // smart dispatch: the driver's usual vehicle, the areas they cover and their daily shift
    vehicleId: { type: 'ref', entity: 'fleetVehicle' }, shiftStart: { type: 'time' }, shiftEnd: { type: 'time' }, zones: { type: 'lines', max: 30, fields: { areaId: { type: 'ref', entity: 'area', required: true } } },
    userId: { type: 'string', readonly: true }, // login account (driver portal), set by the owner through /tenant/fleet/driver-accounts
    lastLat: { type: 'string', readonly: true, hidden: true }, lastLng: { type: 'string', readonly: true, hidden: true }, lastSeenAt: { type: 'datetime', readonly: true } } }; // last point the driver app reported (driver portal), set by the owner through /tenant/fleet/driver-accounts
const fleetVehicle: EntityDef = { key: 'fleetVehicle', module: 'fleetVehicles', labelEn: 'Vehicle', labelAr: 'مركبة', titleField: 'plate', searchFields: ['plate', 'plateSearch'], filterable: ['status', 'type'],
  fields: { plate: { type: 'string', required: true, unique: true, max: 20 }, plateSearch: { type: 'string', readonly: true }, type: { type: 'enum', values: ['bike', 'car', 'van', 'truck'], required: true }, capacityKg: { type: 'int', min: 1, max: 100000, required: true },
    costPerKm: { type: 'money' }, status: { type: 'enum', values: ['active', 'maintenance', 'retired'], default: 'active' } },
  beforeSave: (_c, { data }) => { const plate = String(data.plate).trim().replace(/\s+/g, ' ').toUpperCase(); return { ...data, plate, plateSearch: plate.replace(/\s+/g, '').toLowerCase() }; } };

const shippingFeeRule: EntityDef = { key: 'shippingFeeRule', module: 'rates', labelEn: 'Shipping rate', labelAr: 'تعرفة شحن', titleField: 'name', searchFields: ['name'], filterable: ['serviceType', 'active'],
  fields: { name: { type: 'string', required: true }, serviceType: { type: 'enum', values: ['standard', 'express', 'same_day'], required: true }, baseFee: { type: 'money', required: true }, perKgFee: { type: 'money', required: true },
    includedKg: { type: 'int', min: 1, max: 1000, default: 1 }, codFeeBp: { type: 'int', min: 0, max: 10000, default: 0 }, targetDays: { type: 'int', min: 0, max: 60 }, active: { type: 'bool', default: true } },
  beforeSave: async (ctx, { data, existing }) => {
    if (data.active !== false && (await ctx.find('shippingFeeRule', { serviceType: data.serviceType, active: true })).some((r) => r.id !== existing?.id)) ctx.fail(409, 'RATE_EXISTS', 'An active rate already exists for this service type');
  },
  public: { fields: ['name', 'serviceType', 'baseFee', 'perKgFee', 'includedKg'], filter: { active: true }, title: ['أسعار الشحن', 'Shipping rates'] } };
/** Plan 8.2: each service has a target time. A rate without its own target uses these. */
const TARGET_DAYS: Record<string, number> = { same_day: 0, express: 1, standard: 3 };
const addDays = (iso: string, n: number) => { const d = new Date(`${iso}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
/** Expected delivery date: the service's target time, or the delivery area's own time when that is longer. */
async function expectedDate(ctx: HookCtx, from: string, serviceType: unknown, areaId: unknown) {
  const r = (await ctx.find('shippingFeeRule', { serviceType, active: true }))[0]; const area = areaId ? await ctx.get(String(areaId)) : undefined;
  const days = Math.max(Number(r?.data.targetDays ?? TARGET_DAYS[String(serviceType)] ?? 3), Number(area?.data.estimatedDays ?? 0));
  return addDays(from, days);
}
async function computeFee(ctx: HookCtx, d: { serviceType: unknown; weightGrams: unknown; codAmount?: unknown }) {
  const r = (await ctx.find('shippingFeeRule', { serviceType: d.serviceType, active: true }))[0]; if (!r) ctx.fail(409, 'NO_RATE', 'No active rate for this service type');
  const kg = Math.ceil(Number(d.weightGrams) / 1000); const extra = Math.max(0, kg - Number(r!.data.includedKg ?? 1));
  const fee = Number(r!.data.baseFee) + extra * Number(r!.data.perKgFee); const cod = Number(d.codAmount ?? 0);
  const codFee = cod > 0 ? applyBasisPoints(cod, Number(r!.data.codFeeBp ?? 0)) : 0;
  return { fee, codFee, total: fee + codFee };
}

const trackingEvent: EntityDef = { key: 'trackingEvent', module: 'tracking', labelEn: 'Tracking event', labelAr: 'حدث تتبع', titleField: 'status', noCreate: true, noUpdate: true, noDelete: true, filterable: ['shipmentId', 'status'],
  fields: { shipmentId: { type: 'ref', entity: 'shipment', readonly: true }, status: { type: 'string', readonly: true }, note: { type: 'string', readonly: true }, at: { type: 'datetime', readonly: true }, seq: { type: 'int', readonly: true } } };
const ACTIVE_A = ['assigned', 'accepted'];
const activeAssignments = async (ctx: HookCtx, shipmentId: string) => (await ctx.find('assignment', { shipmentId })).filter((a) => ACTIVE_A.includes(String(a.data.status)));

// in_transit is set by the line trip only (departed -> in_transit, arrived -> at_hub at the next hub)
const S_NEXT: Record<string, string[]> = { created: ['picked_up', 'cancelled'], picked_up: ['at_hub', 'out_for_delivery'], at_hub: ['out_for_delivery', 'returned'], out_for_delivery: ['delivered', 'failed_attempt'], failed_attempt: ['out_for_delivery', 'returned'] };
const EDITABLE = ['status', 'branchId', 'recipientName', 'recipientPhone', 'recipientAddress', 'recipientCity', 'areaId', 'priority', 'notes', 'failureReason', 'lat', 'lng', 'windowFrom', 'windowTo'];
/** Route, delivery branch and next line from the network; the date from the route when there is one, else the service target. */
const routed = async (ctx: HookCtx, d: Record<string, unknown>, base: string) => { const { expectedDate: eta, ...p } = await planRoute(ctx, d); return { ...d, ...p, expectedDate: eta ?? base }; };
const shipment: EntityDef = { key: 'shipment', module: 'shipments', labelEn: 'Shipment', labelAr: 'شحنة', titleField: '$code', subtitleField: 'status', autoCode: 'SH-', noDelete: true,
  searchFields: ['recipientName', 'recipientPhone', 'recipientCity', 'description'], filterable: ['status', 'serviceType', 'priority', 'areaId', 'senderId', 'branchId', 'destBranchId', 'currentHubId', 'nextLineId', 'tripId', 'driverId', 'createdDate', 'expectedDate'],
  immutableWhen: { field: 'status', values: ['delivered', 'returned', 'cancelled'] }, flow: S_NEXT,
  fields: { senderId: { type: 'ref', entity: 'customer', required: true }, branchId: { type: 'ref', entity: 'branch' }, recipientName: { type: 'string', required: true }, recipientPhone: { type: 'phone', required: true }, recipientAddress: { type: 'string', required: true },
    recipientCity: { type: 'string' }, areaId: { type: 'ref', entity: 'area', essential: true }, priority: { type: 'enum', values: ['normal', 'high', 'urgent'], default: 'normal' }, requestId: { type: 'ref', entity: 'shippingRequest', hidden: true }, serviceType: { type: 'enum', values: ['standard', 'express', 'same_day'], required: true }, weightGrams: { type: 'int', min: 1, max: 2_000_000, required: true },
    description: { type: 'string' }, codAmount: { type: 'money', default: 0 }, notes: { type: 'text' }, failureReason: { type: 'string', max: 300 },
    // the exact drop point and the hours the recipient accepts delivery (both optional; route planning uses them)
    ...PLACE_FIELDS, windowFrom: { type: 'time' }, windowTo: { type: 'time' }, routeId: { type: 'ref', entity: 'deliveryRoute', readonly: true }, routeSeq: { type: 'int', readonly: true },
    status: { type: 'enum', values: ['created', 'picked_up', 'at_hub', 'in_transit', 'out_for_delivery', 'delivered', 'failed_attempt', 'returned', 'cancelled'], default: 'created' },
    fee: { type: 'money', readonly: true }, codFee: { type: 'money', readonly: true }, attempts: { type: 'int', readonly: true }, driverId: { type: 'ref', entity: 'driver', readonly: true }, vehicleId: { type: 'ref', entity: 'fleetVehicle', readonly: true },
    createdDate: { type: 'date', readonly: true }, expectedDate: { type: 'date', readonly: true },
    // the route the network chose (each row: a hub, the line leaving it, and when the shipment is there)
    destBranchId: { type: 'ref', entity: 'branch', readonly: true }, currentHubId: { type: 'ref', entity: 'branch', readonly: true }, nextLineId: { type: 'ref', entity: 'transportLine', readonly: true }, tripId: { type: 'ref', entity: 'lineTrip', readonly: true },
    route: { type: 'lines', readonly: true, fields: { hubId: { type: 'ref', entity: 'branch' }, lineId: { type: 'ref', entity: 'transportLine' }, eta: { type: 'date' }, etaTime: { type: 'time' } } }, deliveredAt: { type: 'datetime', readonly: true }, deliveredDate: { type: 'date', readonly: true }, onTime: { type: 'bool', readonly: true },
    // proof of delivery, written by the driver portal only
    proofName: { type: 'string', readonly: true }, proofNote: { type: 'text', readonly: true }, proofFileId: { type: 'string', readonly: true }, collectedAmount: { type: 'money', readonly: true }, lastLocation: { type: 'string', readonly: true, max: 40 }, lastLocationAt: { type: 'datetime', readonly: true } },
  beforeSave: async (ctx, { action, data, existing }) => {
    // the delivery area names the city when no city is typed (the old free-text city keeps working)
    const city = async (d: Record<string, unknown>) => { if (!d.recipientCity && d.areaId) d.recipientCity = (await ctx.get(String(d.areaId)))?.data.name; if (!d.recipientCity) ctx.fail(400, 'VALIDATION_ERROR', 'Choose the delivery area or type the city'); return d; };
    if (action === 'create') {
      if (data.requestId) { const rq = await ctx.get(String(data.requestId)); if (!rq || rq.entityType !== 'shippingRequest' || rq.data.status !== 'new') ctx.fail(409, 'REQUEST_HANDLED', 'This shipping request was already converted or rejected'); }
      const f = await computeFee(ctx, data as { serviceType: unknown; weightGrams: unknown; codAmount?: unknown });
      data = placeAndWindow(ctx, data);
      return await city(await routed(ctx, { ...data, status: 'created', fee: f.fee, codFee: f.codFee, attempts: 0, createdDate: today(ctx) }, await expectedDate(ctx, today(ctx), data.serviceType, data.areaId)));
    }
    let out: Record<string, unknown> = { ...existing!.data }; for (const k of EDITABLE) if (k in data) out[k] = data[k];
    if (['lat', 'lng', 'windowFrom', 'windowTo'].some((k) => k in data)) out = placeAndWindow(ctx, out);
    if (out.areaId !== existing!.data.areaId) { const was = existing!.data.areaId ? (await ctx.get(String(existing!.data.areaId)))?.data.name : undefined; if (out.areaId && (!out.recipientCity || out.recipientCity === was)) out.recipientCity = null; out.expectedDate = await expectedDate(ctx, String(existing!.data.createdDate), out.serviceType, out.areaId); }
    if (existing!.data.status === 'created' && (out.areaId !== existing!.data.areaId || out.branchId !== existing!.data.branchId)) Object.assign(out, await routed(ctx, out, String(out.expectedDate))); // not moved yet: plan again
    await city(out);
    const prev = String(existing!.data.status), next = String(out.status);
    if (next !== prev) {
      if (!S_NEXT[prev]?.includes(next)) ctx.fail(409, 'INVALID_TRANSITION', `Cannot change shipment from ${prev} to ${next}`);
      if (next === 'out_for_delivery' && !existing!.data.driverId) ctx.fail(409, 'NOT_DISPATCHED', 'Assign a driver before sending the shipment out for delivery');
      if (next === 'out_for_delivery' && out.nextLineId) ctx.fail(409, 'ROUTE_PENDING', 'The shipment has not reached its delivery hub yet');
      if (next === 'at_hub' && !out.currentHubId) out.currentHubId = (out.route as RouteRow[] | undefined)?.[0]?.hubId ?? await hubOf(ctx, out.branchId) ?? null; // received at the first hub
      if (next === 'failed_attempt') out.attempts = Number(existing!.data.attempts ?? 0) + 1;
      if (next === 'delivered') { out.deliveredAt = ctx.now.toISOString(); out.deliveredDate = today(ctx); out.onTime = !out.expectedDate || String(out.deliveredDate) <= String(out.expectedDate); }
    }
    return out;
  },
  afterSave: async (ctx, { action, record, previous }) => {
    if (action === 'create') { if (record.data.requestId) await ctx.patch(String(record.data.requestId), { status: 'converted', shipmentId: record.id, customerId: record.data.senderId }); return void event(ctx, record.id, 'created'); } // the web request becomes this shipment
    const d = record.data; if (d.status === previous!.data.status) return;
    await event(ctx, record.id, String(d.status), d.status === 'failed_attempt' && d.failureReason ? String(d.failureReason) : undefined);
    if (d.status === 'at_hub') await boardNextTrip(ctx, record); // sorted: it waits for the next trip of its line
    const closeAssignments = async (to: string) => await forEachSeq(await activeAssignments(ctx, record.id), async (a) => await ctx.patch(a.id, { status: to }));
    if (d.status === 'delivered') {
      await closeAssignments('completed');
      if (Number(d.codAmount) > 0) await ctx.create('cashCollection', { shipmentId: record.id, driverId: d.driverId, senderId: d.senderId, amount: d.codAmount, status: 'collected', collectedAt: ctx.now.toISOString() });
      await invoiceShipment(ctx, (await ctx.get(record.id))!);
    } else if (d.status === 'returned') { await closeAssignments('completed'); await invoiceShipment(ctx, (await ctx.get(record.id))!); }
    else if (d.status === 'cancelled') await closeAssignments('cancelled');
    else if (d.status === 'failed_attempt' && Number(d.attempts) >= 3) { await ctx.patch(record.id, { status: 'returned' }); await event(ctx, record.id, 'returned', 'Maximum delivery attempts reached'); await closeAssignments('completed'); await invoiceShipment(ctx, (await ctx.get(record.id))!); }
  } };

const A_NEXT: Record<string, string[]> = { assigned: ['accepted', 'cancelled'], accepted: ['cancelled'] };
const assignment: EntityDef = { key: 'assignment', module: 'dispatch', labelEn: 'Dispatch assignment', labelAr: 'تكليف توصيل', titleField: '$code', subtitleField: 'status', autoCode: 'AS-', noDelete: true, filterable: ['shipmentId', 'driverId', 'vehicleId', 'status'],
  immutableWhen: { field: 'status', values: ['completed', 'cancelled'] }, flow: A_NEXT,
  fields: { shipmentId: { type: 'ref', entity: 'shipment', required: true }, driverId: { type: 'ref', entity: 'driver', required: true }, vehicleId: { type: 'ref', entity: 'fleetVehicle' },
    status: { type: 'enum', values: ['assigned', 'accepted', 'completed', 'cancelled'], default: 'assigned' },
    score: { type: 'int', readonly: true }, reason: { type: 'string', readonly: true }, routeId: { type: 'ref', entity: 'deliveryRoute', readonly: true }, seq: { type: 'int', readonly: true } }, // how well the chosen driver fits (0-100) and why, written when assigned
  beforeSave: async (ctx, { action, data, existing }) => {
    if (action === 'create') {
      const s = (await ctx.get(String(data.shipmentId)))!;
      if (!['created', 'picked_up', 'at_hub', 'failed_attempt'].includes(String(s.data.status))) ctx.fail(409, 'NOT_DISPATCHABLE', 'This shipment cannot be dispatched in its current state');
      if ((await activeAssignments(ctx, s.id)).length) ctx.fail(409, 'ALREADY_ASSIGNED', 'The shipment already has an active assignment');
      const d = (await ctx.get(String(data.driverId)))!; if (!data.vehicleId && d.data.vehicleId) data = { ...data, vehicleId: d.data.vehicleId }; // the driver's usual vehicle
      if (d.data.active === false) ctx.fail(409, 'DRIVER_INACTIVE', 'The driver is not active');
      if (d.data.licenseExpiry && String(d.data.licenseExpiry) < today(ctx)) ctx.fail(409, 'LICENSE_EXPIRED', "The driver's licence has expired");
      if (data.vehicleId) {
        const v = (await ctx.get(String(data.vehicleId)))!; if (v.data.status !== 'active') ctx.fail(409, 'VEHICLE_UNAVAILABLE', 'The vehicle is not available');
        const load = await reduceSeq((await ctx.find('assignment', { vehicleId: v.id })).filter((a) => ACTIVE_A.includes(String(a.data.status))), async (t, a) => t + Number((await ctx.get(String(a.data.shipmentId)))!.data.weightGrams), 0);
        if (load + Number(s.data.weightGrams) > Number(v.data.capacityKg) * 1000) ctx.fail(409, 'OVER_CAPACITY', 'The vehicle capacity would be exceeded');
      }
      const fit = await evaluate(ctx, await dispatchEnv(ctx), s, d, await currentPool(ctx));
      return { ...data, status: 'assigned', ...(fit.ok ? { score: fit.score, reason: fit.reason } : { score: 0, reason: fit.why }) };
    }
    const next = String(data.status); const prev = String(existing!.data.status);
    if (next !== prev) {
      if (!A_NEXT[prev]?.includes(next)) ctx.fail(409, 'INVALID_TRANSITION', `Cannot change assignment from ${prev} to ${next}`);
      if (next === 'cancelled' && (await ctx.get(String(existing!.data.shipmentId)))!.data.status === 'out_for_delivery') ctx.fail(409, 'CANNOT_CANCEL_IN_TRANSIT', 'The shipment is already out for delivery');
    }
    return { ...existing!.data, status: next };
  },
  afterSave: async (ctx, { action, record, previous }) => {
    if (action === 'create') { await ctx.patch(String(record.data.shipmentId), { driverId: record.data.driverId, vehicleId: record.data.vehicleId ?? null }); return void event(ctx, String(record.data.shipmentId), 'assigned'); }
    if (record.data.status === 'cancelled' && previous!.data.status !== 'cancelled') { await ctx.patch(String(record.data.shipmentId), { driverId: null, vehicleId: null }); await event(ctx, String(record.data.shipmentId), 'unassigned'); }
  } };

const fleetExpense: EntityDef = { key: 'fleetExpense', module: 'fleetExpenses', labelEn: 'Fleet expense', labelAr: 'مصروف أسطول', titleField: '$code', subtitleField: 'type', autoCode: 'FX-', noUpdate: true, noDelete: true, filterable: ['vehicleId', 'driverId', 'type', 'date'],
  fields: { vehicleId: { type: 'ref', entity: 'fleetVehicle', required: true }, driverId: { type: 'ref', entity: 'driver' }, type: { type: 'enum', values: ['fuel', 'maintenance', 'toll', 'fine', 'other'], required: true }, amount: { type: 'money', min: 1, required: true }, date: { type: 'date', required: true }, note: { type: 'string' } } };
const shippingRequest: EntityDef = { key: 'shippingRequest', module: 'shippingRequests', labelEn: 'Shipping request', labelAr: 'طلب شحن', titleField: 'name', searchFields: ['name', 'phone'], filterable: ['status'],
  fields: { name: { type: 'string', required: true }, phone: { type: 'phone', required: true }, pickupAddress: { type: 'string', required: true }, dropAddress: { type: 'string', required: true }, weightGrams: { type: 'int', min: 1, max: 2_000_000 },
    serviceType: { type: 'enum', values: ['standard', 'express', 'same_day'] }, description: { type: 'string' }, status: { type: 'enum', values: ['new', 'converted', 'rejected'], default: 'new' },
    customerId: { type: 'ref', entity: 'customer', readonly: true }, shipmentId: { type: 'ref', entity: 'shipment', readonly: true } },
  immutableWhen: { field: 'status', values: ['converted'] } };
const inquiry: EntityDef = { key: 'inquiry', module: 'inquiries', labelEn: 'Inquiry', labelAr: 'استفسار', titleField: 'name', searchFields: ['name', 'phone', 'message'], filterable: ['status'],
  fields: { name: { type: 'string', required: true }, phone: { type: 'phone', required: true }, email: { type: 'email' }, message: { type: 'text', required: true }, status: { type: 'enum', values: ['new', 'handled'], default: 'new' } } };

/** Delivery areas: managed in the dashboard and shown on the public site as the coverage areas. */
const area: EntityDef = { key: 'area', module: 'areas', labelEn: 'Delivery area', labelAr: 'منطقة توصيل', titleField: 'name', subtitleField: 'governorate', searchFields: ['name', 'governorate'], filterable: ['active', 'governorate', 'branchId'],
  fields: { name: { type: 'string', required: true, unique: true, max: 120 }, governorate: { type: 'string', max: 80 }, branchId: { type: 'ref', entity: 'branch' }, estimatedDays: { type: 'int', min: 0, max: 60 }, notes: { type: 'text' }, active: { type: 'bool', default: true }, ...PLACE_FIELDS }, // the area's centre on the map
  beforeSave: (ctx, { data, existing }) => ('lat' in data || 'lng' in data ? placeAndWindow(ctx, { ...existing?.data, ...data }) : data),
  public: { fields: ['name', 'governorate', 'estimatedDays'], filter: { active: true }, title: ['مناطق التغطية', 'Where we deliver'] } };
export const fleet: ProductDef = {
  slug: 'fleet',
  entities: [branch, customer, driver, fleetVehicle, shippingFeeRule, area, transportLine, lineTrip, shipment, incident, alertRecipient, trackingEvent, assignment, deliveryRoute, cashCollection, cashHandover, fleetExpense, invoice, payment, merchantSettlement, shippingRequest, inquiry],
  kpis: [
    { key: 'shipmentsToday', labelEn: 'Shipments today', labelAr: 'شحنات اليوم', entity: 'shipment', agg: 'count', period: 'today', dateField: 'createdDate' },
    { key: 'inTransit', labelEn: 'In transit', labelAr: 'قيد النقل', entity: 'shipment', agg: 'count', where: { status: ['picked_up', 'at_hub', 'in_transit', 'out_for_delivery'] } },
    { key: 'openIncidents', labelEn: 'Open incidents', labelAr: 'حوادث مفتوحة', entity: 'incident', agg: 'count', where: { status: ['open', 'in_progress'] } },
    { key: 'activeDrivers', labelEn: 'Active drivers', labelAr: 'سائقون نشطون', entity: 'driver', agg: 'count', where: { active: true } },
    { key: 'unsettledCash', labelEn: 'Unsettled cash', labelAr: 'نقدية غير مسوّاة', entity: 'cashCollection', agg: 'sum', field: 'amount', where: { status: 'collected' }, money: true },
    // plan 8.9: the month's performance. The building blocks are hidden; each rate divides one by another.
    { key: '_deliveredMonth', labelEn: 'Delivered (month)', labelAr: 'اتسلمت (الشهر)', entity: 'shipment', agg: 'count', where: { status: 'delivered' }, period: 'month', dateField: 'deliveredDate', hidden: true },
    { key: '_onTimeMonth', labelEn: 'Delivered on time (month)', labelAr: 'اتسلمت في الميعاد (الشهر)', entity: 'shipment', agg: 'count', where: { status: 'delivered', onTime: true }, period: 'month', dateField: 'deliveredDate', hidden: true },
    { key: '_firstAttemptMonth', labelEn: 'Delivered first time (month)', labelAr: 'اتسلمت من أول محاولة (الشهر)', entity: 'shipment', agg: 'count', where: { status: 'delivered', attempts: 0 }, period: 'month', dateField: 'deliveredDate', hidden: true },
    { key: '_vehiclesUsedMonth', labelEn: 'Vehicles that delivered (month)', labelAr: 'مركبات سلّمت (الشهر)', entity: 'shipment', agg: 'distinct', field: 'vehicleId', where: { status: 'delivered' }, period: 'month', dateField: 'deliveredDate', hidden: true },
    { key: '_activeVehicles', labelEn: 'Active vehicles', labelAr: 'مركبات نشطة', entity: 'fleetVehicle', agg: 'count', where: { status: 'active' }, hidden: true },
    { key: '_expensesMonth', labelEn: 'Fleet expenses (month)', labelAr: 'مصروفات الأسطول (الشهر)', entity: 'fleetExpense', agg: 'sum', field: 'amount', period: 'month', dateField: 'date', money: true, hidden: true },
    { key: '_tripCostMonth', labelEn: 'Line trips cost (month)', labelAr: 'تكلفة رحلات الخطوط (الشهر)', entity: 'lineTrip', agg: 'sum', field: 'cost', where: { status: ['departed', 'arrived'] }, period: 'month', dateField: 'date', money: true, hidden: true },
    { key: '_costMonth', labelEn: 'Operating cost (month)', labelAr: 'تكلفة التشغيل (الشهر)', entity: 'fleetExpense', agg: 'sum', money: true, hidden: true, derived: { plus: ['_expensesMonth', '_tripCostMonth'] } },
    { key: 'onTimeRate', labelEn: 'On-time delivery', labelAr: 'التسليم في الميعاد', entity: 'shipment', agg: 'count', derived: { ratio: ['_onTimeMonth', '_deliveredMonth'], percent: true } },
    { key: 'firstAttemptRate', labelEn: 'First-attempt success', labelAr: 'النجاح من أول محاولة', entity: 'shipment', agg: 'count', derived: { ratio: ['_firstAttemptMonth', '_deliveredMonth'], percent: true } },
    { key: 'costPerShipment', labelEn: 'Cost per shipment (month)', labelAr: 'تكلفة الشحنة (الشهر)', entity: 'fleetExpense', agg: 'sum', money: true, derived: { ratio: ['_costMonth', '_deliveredMonth'] } },
    // route planning: kilometres of the applied delivery routes, against the real operating cost and the deliveries
    { key: '_kmMonth', labelEn: 'Route kilometres (month)', labelAr: 'كيلومترات المسارات (الشهر)', entity: 'deliveryRoute', agg: 'sum', field: 'km', where: { status: ['planned', 'completed'] }, period: 'month', dateField: 'date', hidden: true },
    { key: 'costPerKm', labelEn: 'Cost per km (month)', labelAr: 'التكلفة لكل كيلومتر (الشهر)', entity: 'fleetExpense', agg: 'sum', money: true, derived: { ratio: ['_costMonth', '_kmMonth'] } },
    { key: 'kmPerDelivery', labelEn: 'Km per delivery (month)', labelAr: 'كيلومترات لكل تسليم (الشهر)', entity: 'deliveryRoute', agg: 'sum', derived: { ratio: ['_kmMonth', '_deliveredMonth'] } },
    { key: 'vehicleUtilization', labelEn: 'Vehicle utilization', labelAr: 'استغلال المركبات', entity: 'fleetVehicle', agg: 'count', derived: { ratio: ['_vehiclesUsedMonth', '_activeVehicles'], percent: true } },
    { key: 'avgResolutionMinutes', labelEn: 'Average time to resolve an incident (min)', labelAr: 'متوسط زمن حل الحادثة (دقيقة)', entity: 'incident', agg: 'avg', field: 'resolutionMinutes', where: { status: 'resolved' }, period: 'month', dateField: 'resolvedAt' },
  ],
  reports: [
    { key: 'shipmentsByStatus', labelEn: 'Shipments by status', labelAr: 'الشحنات حسب الحالة', entity: 'shipment', groupBy: 'status', agg: 'count' },
    { key: 'shipmentsByService', labelEn: 'Shipments by service', labelAr: 'الشحنات حسب الخدمة', entity: 'shipment', groupBy: 'serviceType', agg: 'count' },
    { key: 'deliveredByDriver', labelEn: 'Deliveries by driver', labelAr: 'التسليمات حسب السائق', entity: 'shipment', groupBy: 'driverId', agg: 'count', where: { status: 'delivered' } },
    { key: 'unsettledByDriver', labelEn: 'Unsettled cash by driver', labelAr: 'نقدية غير مسوّاة حسب السائق', entity: 'cashCollection', groupBy: 'driverId', agg: 'sum', field: 'amount', where: { status: 'collected' } },
    { key: 'shipmentsByArea', labelEn: 'Shipments by delivery area', labelAr: 'الشحنات حسب منطقة التوصيل', entity: 'shipment', groupBy: 'areaId', agg: 'count' },
    { key: 'incidentsByType', labelEn: 'Incidents by type', labelAr: 'الحوادث حسب النوع', entity: 'incident', groupBy: 'type', agg: 'count' },
    { key: 'deliveredByVehicle', labelEn: 'Deliveries by vehicle', labelAr: 'التسليمات حسب المركبة', entity: 'shipment', groupBy: 'vehicleId', agg: 'count', where: { status: 'delivered' } },
    { key: 'expensesByType', labelEn: 'Expenses by type', labelAr: 'المصروفات حسب النوع', entity: 'fleetExpense', groupBy: 'type', agg: 'sum', field: 'amount' },
  ],
  publicForms: [{ key: 'shippingRequest', entity: 'shippingRequest', fields: ['name', 'phone', 'pickupAddress', 'dropAddress', 'weightGrams', 'serviceType', 'description'] }, { key: 'inquiry', entity: 'inquiry', fields: ['name', 'phone', 'email', 'message'] }],
  publicActions: [
    { key: 'quote', method: 'POST', write: false, handler: async (ctx, b) => await computeFee(ctx, { serviceType: b.serviceType, weightGrams: b.weightGrams, codAmount: b.codAmount }) },
    { key: 'track', method: 'GET', write: false, handler: async (ctx, q) => {
      const s = await ctx.byCode('shipment', String(q.code ?? '').toUpperCase()); const phone = normPhone(q.phone); const sender = s && await ctx.get(String(s.data.senderId));
      if (!s || !phone || (s.data.recipientPhone !== phone && sender?.data.phone !== phone)) ctx.fail(404, 'NOT_FOUND', 'Shipment not found');
      const timeline = (await ctx.find('trackingEvent', { shipmentId: s!.id })).sort((a, b) => Number(a.data.seq) - Number(b.data.seq)).filter((e) => !['assigned', 'unassigned'].includes(String(e.data.status))).map((e) => ({ status: e.data.status, at: e.data.at }));
      return { code: s!.code, status: s!.data.status, serviceType: s!.data.serviceType, recipientCity: s!.data.recipientCity, createdDate: s!.data.createdDate, expectedDate: s!.data.expectedDate ?? null, deliveredAt: s!.data.deliveredAt ?? null, timeline };
    } },
  ],
  settings: { ...DISPATCH_SETTINGS, ...OR_SETTINGS, ...INCIDENT_SETTINGS },
  // job roles (plan 14.3 / step 7), enforced by the API like any role; approving a settlement stays with the owner (or a role given settlements.approve)
  roles: {
    dispatcher: { labelEn: 'Dispatcher', labelAr: 'مسؤول التوزيع', modules: { shipments: ['read', 'create', 'update'], dispatch: ['read', 'create', 'update'], drivers: ['read'], fleetVehicles: ['read'], tracking: ['read'], areas: ['read'], branches: ['read'], network: ['read'], lineTrips: ['read', 'update'], incidents: ['read', 'create', 'update'], fleetCustomers: ['read'], shippingRequests: ['read', 'update'], collections: ['read'] } },
    hub_supervisor: { labelEn: 'Hub supervisor', labelAr: 'مشرف مركز فرز', modules: { shipments: ['read', 'update'], lineTrips: ['read', 'create', 'update'], network: ['read'], branches: ['read'], areas: ['read'], tracking: ['read'], dispatch: ['read'], drivers: ['read'], fleetVehicles: ['read'], incidents: ['read', 'create', 'update'] } },
    accountant: { labelEn: 'Accountant', labelAr: 'محاسب', modules: { invoices: ['read', 'create', 'update', 'export'], payments: ['read', 'create', 'export'], collections: ['read', 'create'], settlements: ['read', 'create', 'update', 'export'], incidents: ['read', 'update'], fleetExpenses: ['read', 'create', 'export'], shipments: ['read'], fleetCustomers: ['read'], drivers: ['read'], fleetVehicles: ['read'], rates: ['read'] } },
    customer_service: { labelEn: 'Customer service', labelAr: 'خدمة العملاء', modules: { shipments: ['read', 'create'], fleetCustomers: ['read', 'create', 'update'], shippingRequests: ['read', 'update'], inquiries: ['read', 'update'], incidents: ['read', 'create', 'update'], tracking: ['read'], invoices: ['read'], rates: ['read'], areas: ['read'], branches: ['read'] } },
  },
  employeeModules: { shipments: ['read', 'create', 'update'], fleetCustomers: ['read', 'create', 'update'], drivers: ['read'], fleetVehicles: ['read'], dispatch: ['read', 'create', 'update'], tracking: ['read'], collections: ['read'],
    shippingRequests: ['read', 'update'], inquiries: ['read', 'update'], branches: ['read'], network: ['read'], incidents: ['read', 'create', 'update'], lineTrips: ['read', 'create', 'update'], rates: ['read'], areas: ['read'], invoices: ['read'] },
};
