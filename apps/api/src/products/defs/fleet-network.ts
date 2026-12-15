import { tenantLocalNow, type EntityDef, type HookCtx, type RecordRow } from '../framework';

/*
 * Fleet network (plan 7.8 / 8.2-8.3): sorting hubs are branches of kind "hub", every branch and delivery area points at the
 * hub/branch that serves it, and transport lines run between hubs on a daily departure time. A shipment's route is the
 * earliest-arrival path over those lines (time-dependent Dijkstra: you can only catch a line at its next departure), so
 * Qena -> Qena hub -> line -> Cairo hub -> Nasr City branch is chosen by the system and re-planned when a trip is late.
 * Times are the company's own clock (Settings -> timezone), kept as "local minutes" so HH:MM departures compare directly.
 */

const DAY = 86_400_000, MIN = 60_000;
/** Time a shipment needs at a hub before it can leave on a line (unload, sort, load). */
export const HANDLING_MIN = 60;
/** A shipment reaching its last hub after this local time goes out for delivery the next day. */
export const LAST_MILE_CUTOFF_MIN = 12 * 60;

export const event = (ctx: HookCtx, shipmentId: string, status: string, note?: string) =>
  ctx.create('trackingEvent', { shipmentId, status, ...(note ? { note } : {}), at: ctx.now.toISOString(), seq: ctx.find('trackingEvent', { shipmentId }).length + 1 });

const localNowMs = (ctx: HookCtx) => { const n = tenantLocalNow(ctx); return Date.parse(`${n.date}T00:00:00Z`) + n.minutes * MIN; };
const hm = (t: unknown) => { const s = String(t ?? '00:00'); return Number(s.slice(0, 2)) * 60 + Number(s.slice(3, 5)); };
const at = (date: string, time: unknown) => Date.parse(`${date}T00:00:00Z`) + hm(time) * MIN;
const parts = (ms: number) => { const iso = new Date(ms).toISOString(); return { eta: iso.slice(0, 10), etaTime: iso.slice(11, 16) }; };
/** The first departure at HH:MM that is not before `t`. */
const nextDeparture = (t: number, time: unknown) => { const dep = Math.floor(t / DAY) * DAY + hm(time) * MIN; return dep < t ? dep + DAY : dep; };

/** The hub that serves a branch (a hub serves itself). */
export const hubOf = (ctx: HookCtx, branchId: unknown): string | undefined => {
  const b = branchId ? ctx.get(String(branchId)) : undefined; if (!b) return undefined;
  return b.data.kind === 'hub' ? b.id : b.data.hubId ? String(b.data.hubId) : undefined;
};

export interface RouteRow { hubId: string; lineId?: string; eta: string; etaTime: string }
/** Earliest-arrival path from one hub to another over the active lines, starting at local time `start`. */
function earliestPath(ctx: HookCtx, from: string, to: string, start: number): RouteRow[] | null {
  const lines = ctx.find('transportLine', { active: true });
  const best = new Map<string, number>([[from, start]]); const prev = new Map<string, { hub: string; line: RecordRow; dep: number }>(); const done = new Set<string>();
  for (;;) {
    let u: string | undefined; for (const [h, t] of best) if (!done.has(h) && (u === undefined || t < best.get(u)!)) u = h;
    if (u === undefined) return null; if (u === to) break; done.add(u);
    for (const l of lines) {
      if (l.data.fromHubId !== u) continue;
      const dep = nextDeparture(best.get(u)! + HANDLING_MIN * MIN, l.data.departureTime); const arr = dep + Number(l.data.durationHours) * 60 * MIN; const v = String(l.data.toHubId);
      if (!done.has(v) && arr < (best.get(v) ?? Infinity)) { best.set(v, arr); prev.set(v, { hub: u, line: l, dep }); }
    }
  }
  const rows: RouteRow[] = [{ hubId: to, ...parts(best.get(to)!) }];
  for (let h = to; prev.has(h);) { const p = prev.get(h)!; rows.unshift({ hubId: p.hub, lineId: p.line.id, ...parts(best.get(p.hub)!) }); h = p.hub; }
  return rows;
}

/** The delivery day once the last hub is reached: same day before the cut-off, otherwise the next morning. */
const deliveryDay = (row: RouteRow) => { const ms = at(row.eta, row.etaTime); return parts(hm(row.etaTime) < LAST_MILE_CUTOFF_MIN ? ms : ms + DAY).eta; };

/**
 * Plans (or re-plans) a shipment's route. `keep` rows already travelled stay as they are; the rest is the fastest way from
 * `fromHub` at local time `start`. Returns the fields to store on the shipment. A shipment with no branch, no delivery
 * branch or no line between the two keeps an empty route and its target date (it is handled by hand, as before).
 */
export function planRoute(ctx: HookCtx, d: Record<string, unknown>, opts: { keep?: RouteRow[]; fromHub?: string; start?: number } = {}): { destBranchId: string | null; route: RouteRow[]; nextLineId: string | null; expectedDate?: string } {
  const area = d.areaId ? ctx.get(String(d.areaId)) : undefined; const destBranchId = area?.data.branchId ? String(area.data.branchId) : null;
  const fromHub = opts.fromHub ?? hubOf(ctx, d.branchId); const toHub = hubOf(ctx, destBranchId);
  const keep = opts.keep ?? [];
  if (!fromHub || !toHub) return { destBranchId, route: keep, nextLineId: null };
  const tail = earliestPath(ctx, fromHub, toHub, opts.start ?? localNowMs(ctx));
  if (!tail) return { destBranchId, route: keep, nextLineId: null };
  const route = [...keep, ...tail];
  return { destBranchId, route, nextLineId: tail[0].lineId ?? null, ...(route.length > 1 ? { expectedDate: deliveryDay(route[route.length - 1]) } : {}) };
}

/** Local departure time of a trip, including its delay. */
const tripDeparture = (trip: RecordRow, line: RecordRow) => at(String(trip.data.date), line.data.departureTime) + Number(trip.data.delayMinutes ?? 0) * MIN;

/** The route up to and including the hop on this line (the part a later re-plan must not change). */
const travelled = (s: RecordRow, line: RecordRow) => { const r = (s.data.route as RouteRow[] | undefined) ?? []; const i = r.findIndex((x) => x.lineId === line.id && x.hubId === line.data.fromHubId); return i < 0 ? [] : r.slice(0, i + 1); };
/** Re-plans everything after the trip's destination hub for a shipment travelling (or booked) on it. */
function replanFromTrip(ctx: HookCtx, s: RecordRow, trip: RecordRow, line: RecordRow, start: number) {
  const p = planRoute(ctx, s.data, { keep: travelled(s, line), fromHub: String(line.data.toHubId), start });
  return { route: p.route, ...(p.expectedDate ? { expectedDate: p.expectedDate } : {}) };
}

/** Prefer urgent, then the earliest promised date, then the lighter parcel: the most urgent load fits first. */
const PRIORITY: Record<string, number> = { urgent: 0, high: 1, normal: 2 };
const byUrgency = (a: RecordRow, b: RecordRow) => (PRIORITY[String(a.data.priority)] ?? 2) - (PRIORITY[String(b.data.priority)] ?? 2) || String(a.data.expectedDate ?? '').localeCompare(String(b.data.expectedDate ?? '')) || Number(a.data.weightGrams) - Number(b.data.weightGrams);

/** Loads waiting shipments on a planned trip up to the line's capacity (bin packing by urgency). */
function fillTrip(ctx: HookCtx, trip: RecordRow) {
  const line = ctx.get(String(trip.data.lineId))!; const cap = Number(line.data.capacityKg) * 1000;
  let load = Number(trip.data.loadGrams ?? 0), count = Number(trip.data.shipmentCount ?? 0);
  const waiting = ctx.find('shipment', { status: 'at_hub', nextLineId: line.id }).filter((s) => !s.data.tripId && s.data.currentHubId === line.data.fromHubId).sort(byUrgency);
  for (const s of waiting) {
    const w = Number(s.data.weightGrams); if (load + w > cap) continue;
    load += w; count += 1; ctx.patch(s.id, { tripId: trip.id });
  }
  ctx.patch(trip.id, { loadGrams: load, shipmentCount: count });
}

/** A shipment that just reached a hub joins the next planned trip of its next line that still has room. */
export function boardNextTrip(ctx: HookCtx, s: RecordRow) {
  if (!s.data.nextLineId || s.data.tripId) return;
  const line = ctx.get(String(s.data.nextLineId)); if (!line) return; const cap = Number(line.data.capacityKg) * 1000; const w = Number(s.data.weightGrams);
  const trip = ctx.find('lineTrip', { lineId: line.id, status: 'planned' }).filter((t) => Number(t.data.loadGrams ?? 0) + w <= cap).sort((a, b) => String(a.data.date).localeCompare(String(b.data.date)))[0];
  if (!trip) return;
  ctx.patch(s.id, { tripId: trip.id }); const load = Number(trip.data.loadGrams ?? 0) + w;
  ctx.patch(trip.id, { loadGrams: load, shipmentCount: Number(trip.data.shipmentCount ?? 0) + 1 });
}

const hubName = (ctx: HookCtx, id: unknown) => String(ctx.get(String(id))?.data.name ?? '');
const mustBeHub = (ctx: HookCtx, id: unknown) => { const b = ctx.get(String(id)); if (!b || b.entityType !== 'branch' || b.data.kind !== 'hub') ctx.fail(400, 'NOT_A_HUB', 'Lines run between sorting hubs: choose a branch whose type is sorting hub'); };

/** A daily transport line between two hubs: departure time, trip time, capacity and cost per trip. */
export const transportLine: EntityDef = { key: 'transportLine', module: 'network', labelEn: 'Transport line', labelAr: 'خط نقل', titleField: 'name', searchFields: ['name'], filterable: ['fromHubId', 'toHubId', 'active'],
  fields: { name: { type: 'string', readonly: true }, fromHubId: { type: 'ref', entity: 'branch', required: true }, toHubId: { type: 'ref', entity: 'branch', required: true }, departureTime: { type: 'time', required: true },
    durationHours: { type: 'int', min: 1, max: 96, required: true }, capacityKg: { type: 'int', min: 1, max: 100_000, required: true }, costPerTrip: { type: 'money', default: 0 }, active: { type: 'bool', default: true } },
  beforeSave: (ctx, { data, existing }) => {
    const d = { ...(existing?.data ?? {}), ...data };
    if (d.fromHubId === d.toHubId) ctx.fail(400, 'VALIDATION_ERROR', 'A line must go between two different hubs');
    mustBeHub(ctx, d.fromHubId); mustBeHub(ctx, d.toHubId);
    return { ...data, name: `${hubName(ctx, d.fromHubId)} ← ${hubName(ctx, d.toHubId)} ${d.departureTime}` };
  } };

const T_NEXT: Record<string, string[]> = { planned: ['departed', 'cancelled'], departed: ['arrived'] };
/** One run of a line on a day: it loads the shipments waiting for it, departs, and arrives; a delay re-plans their arrival. */
export const lineTrip: EntityDef = { key: 'lineTrip', module: 'lineTrips', labelEn: 'Line trip', labelAr: 'رحلة نقل', titleField: '$code', subtitleField: 'status', autoCode: 'TR-', noDelete: true, filterable: ['lineId', 'status', 'date'],
  immutableWhen: { field: 'status', values: ['arrived', 'cancelled'] }, flow: T_NEXT,
  fields: { lineId: { type: 'ref', entity: 'transportLine', required: true }, date: { type: 'date', required: true }, status: { type: 'enum', values: ['planned', 'departed', 'arrived', 'cancelled'], default: 'planned' },
    delayMinutes: { type: 'int', min: 0, max: 2880, default: 0 }, vehicleId: { type: 'ref', entity: 'fleetVehicle' }, driverId: { type: 'ref', entity: 'driver' },
    shipmentCount: { type: 'int', readonly: true }, loadGrams: { type: 'int', readonly: true }, cost: { type: 'money', readonly: true }, departedAt: { type: 'datetime', readonly: true }, arrivedAt: { type: 'datetime', readonly: true } },
  beforeSave: (ctx, { action, data, existing }) => {
    if (action === 'create') {
      const line = ctx.get(String(data.lineId)); if (!line || line.entityType !== 'transportLine' || !line.data.active) ctx.fail(400, 'VALIDATION_ERROR', 'Choose an active transport line');
      if (ctx.find('lineTrip', { lineId: data.lineId, date: data.date }).some((t) => t.data.status !== 'cancelled')) ctx.fail(409, 'TRIP_EXISTS', 'This line already has a trip on this day');
      return { ...data, status: 'planned', shipmentCount: 0, loadGrams: 0 };
    }
    const out: Record<string, unknown> = { ...existing!.data, ...data, lineId: existing!.data.lineId, date: existing!.data.date, shipmentCount: existing!.data.shipmentCount, loadGrams: existing!.data.loadGrams };
    const prev = String(existing!.data.status), next = String(out.status);
    if (next !== prev) {
      if (!T_NEXT[prev]?.includes(next)) ctx.fail(409, 'INVALID_TRANSITION', `Cannot change trip from ${prev} to ${next}`);
      if (next === 'departed') { out.departedAt = ctx.now.toISOString(); out.cost = Number(ctx.get(String(out.lineId))?.data.costPerTrip ?? 0); } // the line's trip cost, fixed when it runs (cost per shipment)
      if (next === 'arrived') out.arrivedAt = ctx.now.toISOString();
    }
    return out;
  },
  afterSave: (ctx, { action, record, previous }) => {
    if (action === 'create') return void fillTrip(ctx, record);
    const line = ctx.get(String(record.data.lineId))!; const onboard = ctx.find('shipment', { tripId: record.id }); const st = String(record.data.status);
    if (st !== previous!.data.status) {
      if (st === 'cancelled') for (const s of onboard) ctx.patch(s.id, { tripId: null });
      if (st === 'departed') for (const s of onboard) { ctx.patch(s.id, { status: 'in_transit' }); event(ctx, s.id, 'in_transit', String(line.data.name)); }
      if (st === 'arrived') for (const s of onboard) {
        const p = planRoute(ctx, s.data, { keep: travelled(s, line), fromHub: String(line.data.toHubId) }); // from now: a late arrival may catch a later connection
        const moved = ctx.patch(s.id, { status: 'at_hub', currentHubId: line.data.toHubId, tripId: null, route: p.route, nextLineId: p.nextLineId, ...(p.expectedDate ? { expectedDate: p.expectedDate } : {}) });
        event(ctx, s.id, 'at_hub', hubName(ctx, line.data.toHubId)); boardNextTrip(ctx, moved);
      }
    } else if (Number(record.data.delayMinutes ?? 0) !== Number(previous!.data.delayMinutes ?? 0)) {
      const arrival = tripDeparture(record, line) + Number(line.data.durationHours) * 60 * MIN;
      for (const s of onboard) ctx.patch(s.id, replanFromTrip(ctx, s, record, line, arrival));
    }
  } };
