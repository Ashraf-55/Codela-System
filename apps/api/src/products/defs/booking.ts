import { applyBasisPoints } from '@codela/shared';
import { notifyTenant } from '../../notify';
import { enqueue } from '../../outbox';
import { latinDigits, minutesUntilLocal, tenantLocalNow, validateData, type EntityDef, type HookCtx, type ProductDef, type RecordRow } from '../framework';
import { ACTIVE, BOOKING_EXT_ENTITIES, accrueCommission, planBenefits, releaseBenefits, settleVisit, useBenefits, consumeProducts, createSeries, checkRules, depositFor, fmt, hm, holdIsLive, latestRule, newHoldCode, notifyWaitlist, releaseHold, syncClaims, syncHoldClaims } from './booking-ext';
import { BOOKING_MORE_ENTITIES } from './booking-more';
import { mapSeq, findSeq } from '../../async-seq';

const normPhone = (p: unknown) => latinDigits(String(p ?? '')).replace(/[\s\-().]/g, '');

const branch: EntityDef = { key: 'branch', module: 'branches', labelEn: 'Branch', labelAr: 'فرع', titleField: 'name', searchFields: ['name', 'address'], filterable: ['active'],
  fields: { name: { type: 'string', required: true }, address: { type: 'string' }, phone: { type: 'phone' }, hours: { type: 'string' }, active: { type: 'bool', default: true } },
  public: { fields: ['name', 'address', 'phone', 'hours'], filter: { active: true } } };
const serviceCategory: EntityDef = { key: 'serviceCategory', module: 'serviceCategories', labelEn: 'Service category', labelAr: 'تصنيف خدمة', titleField: 'name', searchFields: ['name'],
  fields: { name: { type: 'string', required: true, unique: true } }, public: { fields: ['name'] } };
const service: EntityDef = { key: 'service', module: 'services', labelEn: 'Service', labelAr: 'خدمة', titleField: 'name', searchFields: ['name', 'description'], filterable: ['categoryId', 'active'],
  fields: { name: { type: 'string', required: true, unique: true }, categoryId: { type: 'ref', entity: 'serviceCategory' }, durationMin: { type: 'int', min: 5, max: 720, required: true }, bufferMin: { type: 'int', min: 0, max: 240, default: 0 },
    price: { type: 'money', required: true }, description: { type: 'text' }, needsRoom: { type: 'bool', default: false },
    usage: { type: 'lines', max: 30, fields: { productId: { type: 'ref', entity: 'product', required: true }, qty: { type: 'int', min: 1, max: 100000, required: true } } }, active: { type: 'bool', default: true } },
  public: { fields: ['name', 'categoryId', 'durationMin', 'price', 'description'], filter: { active: true }, filterable: ['categoryId'] } };
const staff: EntityDef = { key: 'staff', module: 'staffMembers', labelEn: 'Staff member', labelAr: 'موظف', titleField: 'name', searchFields: ['name', 'title', 'phone', 'email'], filterable: ['branchId', 'active'],
  fields: { name: { type: 'string', required: true }, title: { type: 'string' }, bio: { type: 'text' }, phone: { type: 'phone' }, email: { type: 'email' }, branchId: { type: 'ref', entity: 'branch' },
    skills: { type: 'lines', max: 100, fields: { serviceId: { type: 'ref', entity: 'service', required: true } } }, active: { type: 'bool', default: true } },
  public: { fields: ['name', 'title', 'bio', 'branchId'], filter: { active: true } } };
/** service staff see (and change) only their own bookings, schedule, time off and commissions: their staff record has their login e-mail */
export const OWN_STAFF = { roles: ['service_staff'], field: 'staffId', from: 'staff' };
const schedule: EntityDef = { key: 'schedule', module: 'schedules', labelEn: 'Working schedule', labelAr: 'جدول عمل', titleField: 'weekday', filterable: ['staffId', 'weekday'], ownRows: OWN_STAFF,
  fields: { staffId: { type: 'ref', entity: 'staff', required: true }, weekday: { type: 'int', min: 0, max: 6, required: true }, from: { type: 'time', required: true }, to: { type: 'time', required: true } },
  beforeSave: (ctx, { data }) => { if (hm(String(data.from)) >= hm(String(data.to))) ctx.fail(400, 'VALIDATION_ERROR', 'from must be before to'); } };
const timeOff: EntityDef = { key: 'timeOff', module: 'timeOff', labelEn: 'Time off', labelAr: 'إجازة', titleField: 'reason', filterable: ['staffId'], ownRows: OWN_STAFF,
  fields: { staffId: { type: 'ref', entity: 'staff', required: true }, fromDate: { type: 'date', required: true }, toDate: { type: 'date', required: true }, reason: { type: 'string' } },
  beforeSave: (ctx, { data }) => { if (String(data.toDate) < String(data.fromDate)) ctx.fail(400, 'VALIDATION_ERROR', 'toDate cannot be before fromDate'); } };
const customer: EntityDef = { key: 'customer', module: 'bookingCustomers', labelEn: 'Customer', labelAr: 'عميل', titleField: 'name', subtitleField: '$code', autoCode: 'CU-', searchFields: ['name', 'phone', 'email'],
  fields: { name: { type: 'string', required: true }, phone: { type: 'phone', required: true, unique: true }, email: { type: 'email' }, notes: { type: 'text' }, points: { type: 'int', readonly: true },
    acceptsMarketing: { type: 'bool', default: true } } }; // offers and campaigns only go to customers who accept them
const policy: EntityDef = { key: 'policy', module: 'policies', labelEn: 'Cancellation policy', labelAr: 'سياسة الإلغاء', titleField: 'name',
  fields: { name: { type: 'string', required: true }, freeCancelHours: { type: 'int', min: 0, max: 720, default: 24 }, lateFeeBp: { type: 'int', min: 0, max: 10000, default: 0 }, noShowFeeBp: { type: 'int', min: 0, max: 10000, default: 0 }, active: { type: 'bool', default: true } } };

interface Slot { date: string; startTime: string; durationMin: number; blockMin: number }
type Span = { s: number; e: number };
/** Busy spans of one staff member or room on a date: live bookings plus live (unexpired) holds. */
async function busyFor(ctx: HookCtx, kind: 'staff' | 'room', id: string, date: string, excludeId?: string, exceptHold?: string): Promise<Span[]> {
  const where = kind === 'staff' ? { staffId: id, date } : { roomId: id, date };
  const span = (r: RecordRow): Span => ({ s: hm(String(r.data.startTime)), e: hm(String(r.data.startTime)) + Number(r.data.blockMin) });
  return [...(await ctx.find('appointment', where)).filter((a) => a.id !== excludeId && ACTIVE.includes(String(a.data.status))).map(span),
    ...(await ctx.find('bookingHold', where)).filter((h) => h.id !== exceptHold && holdIsLive(ctx, h)).map(span)];
}
const blocksFor = async (ctx: HookCtx, staffId: string, date: string, excludeId?: string, exceptHold?: string) => await busyFor(ctx, 'staff', staffId, date, excludeId, exceptHold);
const onTimeOff = async (ctx: HookCtx, staffId: string, date: string) => (await ctx.find('timeOff', { staffId })).some((t) => String(t.data.fromDate) <= date && date <= String(t.data.toDate));
const canDo = (st: RecordRow, serviceId: string) => ((st.data.skills as { serviceId: string }[] | undefined) ?? []).some((x) => x.serviceId === serviceId);
const overlaps = (list: Span[], s: number, block: number) => list.some((b) => s < b.e && b.s < s + block);

/** Rooms a staff member could use: the one asked for, or every active room of their branch (rooms with no branch fit anywhere). */
async function roomCandidates(ctx: HookCtx, st: RecordRow, explicit?: string): Promise<RecordRow[]> {
  if (explicit) {
    const r = await ctx.get(explicit); if (!r || r.entityType !== 'room') ctx.fail(400, 'REFERENCE_NOT_FOUND', 'Unknown room');
    if (r!.data.active === false) ctx.fail(409, 'ROOM_INACTIVE', 'This room is not available'); return [r!];
  }
  return (await ctx.find('room', { active: true })).filter((r) => !r.data.branchId || !st.data.branchId || r.data.branchId === st.data.branchId).sort((a, b) => String(a.data.name).localeCompare(String(b.data.name)));
}
const serviceList = async (ctx: HookCtx, ids: string[]) => await mapSeq([...new Set(ids)], async (id) => { const x = await ctx.get(id); if (!x || x.entityType !== 'service') ctx.fail(400, 'REFERENCE_NOT_FOUND', 'Unknown service'); return x!; });
const totalBlock = (svcs: RecordRow[]) => { const dur = svcs.reduce((n, x) => n + Number(x.data.durationMin), 0); return { dur, block: dur + Number(svcs[svcs.length - 1].data.bufferMin ?? 0) }; };

/** Throws the first violated booking rule (order matters: it is the order users see). One or several services in a single visit: the durations add up and the staff member must do all of them. */
async function planVisit(ctx: HookCtx, d: { serviceIds: string[]; staffId: string; date: string; startTime: string; roomId?: string; excludeId?: string; exceptHold?: string }) {
  const svcs = await serviceList(ctx, d.serviceIds); const st = (await ctx.get(d.staffId))!;
  for (const x of svcs) if (x.data.active === false) ctx.fail(409, 'NOT_AVAILABLE', 'This service is not available');
  if (await minutesUntilLocal(ctx, d.date, d.startTime) < 0) ctx.fail(409, 'PAST_DATE', 'The appointment time is in the past');
  for (const x of svcs) if (!canDo(st, x.id)) ctx.fail(409, 'STAFF_CANNOT_PERFORM', 'This staff member does not perform this service');
  if (st.data.active === false) ctx.fail(409, 'STAFF_INACTIVE', 'This staff member is not available');
  if (await onTimeOff(ctx, d.staffId, d.date)) ctx.fail(409, 'STAFF_OFF', 'The staff member is off on this date');
  const { dur, block } = totalBlock(svcs); const s = hm(d.startTime), wd = new Date(`${d.date}T00:00:00Z`).getUTCDay();
  if (!(await ctx.find('schedule', { staffId: d.staffId })).some((w) => Number(w.data.weekday) === wd && hm(String(w.data.from)) <= s && s + dur <= hm(String(w.data.to)))) ctx.fail(409, 'OUTSIDE_SCHEDULE', 'The staff member does not work at this time');
  if (overlaps(await blocksFor(ctx, d.staffId, d.date, d.excludeId, d.exceptHold), s, block)) ctx.fail(409, 'SLOT_TAKEN', 'This time slot is already booked');
  let roomId: string | undefined;
  if (d.roomId || svcs.some((x) => x.data.needsRoom === true)) {
    const free = await findSeq((await roomCandidates(ctx, st, d.roomId)), async (r) => !overlaps(await busyFor(ctx, 'room', r.id, d.date, d.excludeId, d.exceptHold), s, block));
    if (!free) ctx.fail(409, d.roomId ? 'ROOM_TAKEN' : 'NO_ROOM_AVAILABLE', d.roomId ? 'This room is already booked at this time' : 'No room is free at this time');
    roomId = free!.id;
  }
  const items = svcs.map((x) => ({ serviceId: x.id, name: String(x.data.name), durationMin: Number(x.data.durationMin), price: Number(x.data.price) }));
  return { svcs, dur, block, endTime: fmt(s + dur), price: items.reduce((n, i) => n + i.price, 0), items, roomId };
}
/** Free start times (15-minute grid) per staff member for one or several services on a date. */
export async function computeSlots(ctx: HookCtx, serviceId: string | string[], date: string, staffId?: string, excludeId?: string, exceptHold?: string) {
  const svcs = await serviceList(ctx, Array.isArray(serviceId) ? serviceId : [serviceId]); const { dur, block } = totalBlock(svcs); const wd = new Date(`${date}T00:00:00Z`).getUTCDay();
  const needRoom = svcs.some((x) => x.data.needsRoom === true);
  const out: { staffId: string; staffName: string; slots: string[] }[] = [];
  for (const st of await ctx.find('staff', {})) {
    if (staffId && st.id !== staffId) continue;
    if (st.data.active === false || !svcs.every((x) => canDo(st, x.id)) || await onTimeOff(ctx, st.id, date)) continue;
    const busy = await blocksFor(ctx, st.id, date, excludeId, exceptHold); const slots: string[] = [];
    const rooms = needRoom ? await mapSeq((await roomCandidates(ctx, st)), async (r) => await busyFor(ctx, 'room', r.id, date, excludeId, exceptHold)) : [];
    for (const w of (await ctx.find('schedule', { staffId: st.id })).filter((x) => Number(x.data.weekday) === wd)) {
      for (let s = hm(String(w.data.from)); s + dur <= hm(String(w.data.to)); s += 15)
        if (await minutesUntilLocal(ctx, date, fmt(s)) >= 0 && !overlaps(busy, s, block) && (!needRoom || rooms.some((r) => !overlaps(r, s, block))) && !slots.includes(fmt(s))) slots.push(fmt(s));
    }
    if (slots.length) out.push({ staffId: st.id, staffName: String(st.data.name), slots: slots.sort() });
  }
  return out;
}
async function feeFor(ctx: HookCtx, d: { date: string; startTime: string; price: number }, kind: 'cancel' | 'no_show') {
  const p = (await ctx.find('policy', { active: true })).sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0]; if (!p) return 0;
  if (kind === 'no_show') return applyBasisPoints(d.price, Number(p.data.noShowFeeBp ?? 0));
  const hours = await minutesUntilLocal(ctx, d.date, d.startTime) / 60;
  return hours < Number(p.data.freeCancelHours ?? 24) ? applyBasisPoints(d.price, Number(p.data.lateFeeBp ?? 0)) : 0;
}

const NEXT: Record<string, string[]> = { pending: ['confirmed', 'cancelled'], confirmed: ['arrived', 'completed', 'cancelled', 'no_show'], arrived: ['in_progress', 'completed', 'cancelled'], in_progress: ['completed'] };
const extraIds = (x: unknown) => ((x as { serviceId: string }[] | undefined) ?? []).map((r) => r.serviceId);
const appointment: EntityDef = { key: 'appointment', module: 'appointments', labelEn: 'Appointment', labelAr: 'حجز', titleField: '$code', subtitleField: 'date', autoCode: 'BK-', searchFields: ['date'], noDelete: true,
  filterable: ['status', 'date', 'staffId', 'customerId', 'serviceId', 'branchId', 'paymentStatus', 'roomId'], defaultSort: { field: 'date', dir: 'desc' }, immutableWhen: { field: 'status', values: ['completed', 'cancelled', 'no_show'] }, ownRows: OWN_STAFF,
  fields: { customerId: { type: 'ref', entity: 'customer', required: true }, serviceId: { type: 'ref', entity: 'service', required: true }, staffId: { type: 'ref', entity: 'staff', required: true }, branchId: { type: 'ref', entity: 'branch' }, roomId: { type: 'ref', entity: 'room' },
    extraServices: { type: 'lines', max: 9, fields: { serviceId: { type: 'ref', entity: 'service', required: true } } },
    date: { type: 'date', required: true }, startTime: { type: 'time', required: true }, status: { type: 'enum', values: ['pending', 'confirmed', 'arrived', 'in_progress', 'completed', 'cancelled', 'no_show'], default: 'pending' }, notes: { type: 'text' },
    endTime: { type: 'time', readonly: true }, durationMin: { type: 'int', readonly: true }, blockMin: { type: 'int', readonly: true }, price: { type: 'money', readonly: true }, paidAmount: { type: 'money', readonly: true }, depositDue: { type: 'money', readonly: true },
    items: { type: 'lines', max: 10, readonly: true, fields: { serviceId: { type: 'ref', entity: 'service' }, name: { type: 'string' }, durationMin: { type: 'int' }, price: { type: 'money' } } },
    customerPackageId: { type: 'ref', entity: 'customerPackage' }, couponCode: { type: 'string', max: 40 }, redeemPoints: { type: 'int', min: 1, max: 1000000 },
    grossPrice: { type: 'money', readonly: true }, discount: { type: 'money', readonly: true }, memberDiscount: { type: 'money', readonly: true }, membershipId: { type: 'ref', entity: 'membership', readonly: true }, packageConsumed: { type: 'bool', readonly: true }, benefitsReleased: { type: 'bool', readonly: true },
    repeatEveryDays: { type: 'int', min: 1, max: 60 }, repeatCount: { type: 'int', min: 1, max: 12 }, seriesId: { type: 'ref', entity: 'appointment', readonly: true },
    arrivedAt: { type: 'datetime', readonly: true }, startedAt: { type: 'datetime', readonly: true }, completedAt: { type: 'datetime', readonly: true },
    paymentStatus: { type: 'enum', values: ['unpaid', 'partial', 'paid', 'partially_refunded', 'refunded'], readonly: true }, cancelFee: { type: 'money', readonly: true }, refundedAmount: { type: 'money', readonly: true } },
  beforeSave: async (ctx, { action, data, existing }) => {
    if (action === 'create') {
      const v = await planVisit(ctx, { serviceIds: [String(data.serviceId), ...extraIds(data.extraServices)], staffId: String(data.staffId), date: String(data.date), startTime: String(data.startTime), roomId: data.roomId as string | undefined });
      const b = await planBenefits(ctx, { customerId: String(data.customerId), date: String(data.date), customerPackageId: data.customerPackageId as string | undefined, couponCode: data.couponCode as string | undefined, redeemPoints: data.redeemPoints as number | undefined, items: v.items, itemIds: [], gross: v.price });
      const net = Math.max(0, v.price - b.discount); // what the customer actually pays; the gross price stays on the record
      return { ...data, couponCode: data.couponCode ? String(data.couponCode).trim().toUpperCase() : undefined, status: 'pending', endTime: v.endTime, durationMin: v.dur, blockMin: v.block, grossPrice: v.price, discount: b.discount, memberDiscount: b.memberAmount || undefined, membershipId: b.membershipId, price: net, items: v.items, roomId: v.roomId, depositDue: await depositFor(ctx, net), paidAmount: 0, paymentStatus: net === 0 && v.price > 0 ? 'paid' : 'unpaid', cancelFee: 0, refundedAmount: 0 };
    }
    const e = existing!.data; const out: Record<string, unknown> = { ...e };
    for (const k of ['status', 'notes', 'date', 'startTime', 'staffId', 'roomId', 'extraServices']) if (k in data) out[k] = data[k];
    const prev = String(e.status), next = String(out.status);
    if (next !== prev) {
      if (!NEXT[prev]?.includes(next)) ctx.fail(409, 'INVALID_TRANSITION', `Cannot change booking from ${prev} to ${next}`);
      if (next === 'confirmed' && Number(e.paidAmount ?? 0) < Number(e.depositDue ?? 0)) ctx.fail(409, 'DEPOSIT_REQUIRED', 'The deposit must be paid before this booking can be confirmed');
      if (next === 'cancelled') out.cancelFee = await feeFor(ctx, { date: String(e.date), startTime: String(e.startTime), price: Number(e.price) }, 'cancel');
      if (next === 'no_show') out.cancelFee = await feeFor(ctx, { date: String(e.date), startTime: String(e.startTime), price: Number(e.price) }, 'no_show');
      const stamp = { arrived: 'arrivedAt', in_progress: 'startedAt', completed: 'completedAt' }[next]; if (stamp) out[stamp] = ctx.now.toISOString();
    }
    const movedSlot = out.date !== e.date || out.startTime !== e.startTime || out.staffId !== e.staffId, changedRoom = out.roomId !== e.roomId;
    const addedServices = JSON.stringify(out.extraServices ?? []) !== JSON.stringify(e.extraServices ?? []);
    if (ACTIVE.includes(next) && (movedSlot || changedRoom || addedServices)) {
      if (movedSlot && ['arrived', 'in_progress'].includes(next)) ctx.fail(409, 'VISIT_STARTED', 'The visit has started: its time and staff can no longer be changed');
      // a change of time/staff/room keeps the booked services (and their snapshot price); a change of services re-prices the visit
      const ids = addedServices ? [String(e.serviceId), ...extraIds(out.extraServices)] : ((e.items as { serviceId: string }[] | undefined)?.map((i) => i.serviceId) ?? [String(e.serviceId), ...extraIds(e.extraServices)]);
      const v = await planVisit(ctx, { serviceIds: ids, staffId: String(out.staffId), date: String(out.date), startTime: String(out.startTime), roomId: out.roomId as string | undefined, excludeId: existing!.id });
      out.endTime = v.endTime; out.blockMin = v.block; out.durationMin = v.dur; out.roomId = v.roomId;
      if (addedServices) {
        const pkg = e.customerPackageId ? await ctx.get(String(e.customerPackageId)) : undefined;
        if (pkg && !v.items.some((i) => i.serviceId === pkg.data.serviceId)) ctx.fail(409, 'PACKAGE_SERVICE_MISMATCH', 'This package does not cover the booked service');
        const discount = Math.min(Number(e.discount ?? 0), v.price), net = Math.max(0, v.price - discount);
        if (net < Number(e.paidAmount ?? 0)) ctx.fail(409, 'PRICE_BELOW_PAID', 'The new total is lower than what was already paid');
        out.grossPrice = v.price; out.discount = discount; out.price = net; out.items = v.items;
      }
    }
    return out;
  },
  afterSave: async (ctx, { action, record, previous }) => {
    await syncClaims(ctx, record);
    if (action === 'create') { await useBenefits(ctx, record); await createSeries(ctx, record); }
    const was = previous && String(previous.data.status), now = String(record.data.status);
    if (was && was !== now) { if (now === 'cancelled' || now === 'no_show') { await notifyWaitlist(ctx, record); await releaseBenefits(ctx, record); } if (now === 'completed') { await accrueCommission(ctx, record); await consumeProducts(ctx, record); await settleVisit(ctx, record); } }
  } };
const payment: EntityDef = { key: 'payment', module: 'payments', labelEn: 'Payment', labelAr: 'دفعة', titleField: '$code', subtitleField: 'method', autoCode: 'PAY-', noUpdate: true, noDelete: true, filterable: ['appointmentId', 'method'],
  fields: { appointmentId: { type: 'ref', entity: 'appointment', required: true }, amount: { type: 'money', min: 1, required: true }, method: { type: 'enum', values: ['cash', 'card', 'transfer', 'wallet'], required: true }, paidAt: { type: 'datetime' } },
  beforeSave: async (ctx, { data }) => {
    const a = (await ctx.get(String(data.appointmentId)))!; const due = ['cancelled', 'no_show'].includes(String(a.data.status)) ? Number(a.data.cancelFee) : Number(a.data.price);
    if (due === 0) ctx.fail(409, 'NOT_PAYABLE', 'Nothing is due for this booking');
    if (Number(data.amount) > due - Number(a.data.paidAmount)) ctx.fail(409, 'OVERPAYMENT', 'Payment exceeds the outstanding balance');
    return { ...data, paidAt: data.paidAt ?? ctx.now.toISOString() };
  },
  afterSave: async (ctx, { record }) => {
    const a = (await ctx.get(String(record.data.appointmentId)))!; const due = ['cancelled', 'no_show'].includes(String(a.data.status)) ? Number(a.data.cancelFee) : Number(a.data.price);
    const paid = Number(a.data.paidAmount) + Number(record.data.amount); await ctx.patch(a.id, { paidAmount: paid, paymentStatus: paid >= due ? 'paid' : 'partial' });
    // the deposit asked for online is now paid: the booking is confirmed without waiting for the front desk
    if (a.data.status === 'pending' && Number(a.data.depositDue ?? 0) > 0 && paid >= Number(a.data.depositDue)) await ctx.patch(a.id, { status: 'confirmed' });
  } };

/** Money returned to a customer after a cancellation / no-show. The retained cancellation fee is never refunded; total refunds can never exceed what was paid. Records are immutable and audited. */
const refund: EntityDef = { key: 'refund', module: 'refunds', labelEn: 'Refund', labelAr: 'استرداد', titleField: '$code', subtitleField: 'method', autoCode: 'RF-', noUpdate: true, noDelete: true, filterable: ['appointmentId', 'method'],
  fields: { appointmentId: { type: 'ref', entity: 'appointment', required: true }, amount: { type: 'money', min: 1, required: true }, method: { type: 'enum', values: ['cash', 'card', 'transfer', 'wallet'], required: true }, reason: { type: 'text', required: true, max: 500 }, refundedAt: { type: 'datetime' } },
  beforeSave: async (ctx, { data }) => {
    const a = (await ctx.get(String(data.appointmentId)))!;
    if (!['cancelled', 'no_show'].includes(String(a.data.status))) ctx.fail(409, 'NOT_REFUNDABLE', 'Only a cancelled or no-show booking can be refunded; cancel it first');
    const refundable = Math.max(0, Number(a.data.paidAmount ?? 0) - Number(a.data.cancelFee ?? 0) - Number(a.data.refundedAmount ?? 0));
    if (Number(data.amount) > refundable) ctx.fail(409, 'OVER_REFUND', `At most ${refundable} can still be refunded (paid minus the retained cancellation fee minus earlier refunds)`);
    return { ...data, refundedAt: data.refundedAt ?? ctx.now.toISOString() };
  },
  afterSave: async (ctx, { record }) => {
    const a = (await ctx.get(String(record.data.appointmentId)))!; const total = Number(a.data.refundedAmount ?? 0) + Number(record.data.amount);
    await ctx.patch(a.id, { refundedAmount: total, paymentStatus: total >= Number(a.data.paidAmount) ? 'refunded' : 'partially_refunded' });
  } };

/** Service ids from `serviceIds` (array or comma list) or the single `serviceId`. */
const idsOf = (q: Record<string, unknown>): string[] => { const raw = q.serviceIds ?? q.serviceId; const list = Array.isArray(raw) ? raw : typeof raw === 'string' ? raw.split(',') : []; return [...new Set(list.map((x) => String(x).trim()).filter(Boolean))].slice(0, 10); };
const custFields = { name: { type: 'string', required: true }, phone: { type: 'phone', required: true }, email: { type: 'email' } } as const;
export const booking: ProductDef = {
  slug: 'booking',
  entities: [branch, serviceCategory, service, staff, schedule, timeOff, customer, policy, appointment, payment, refund, ...BOOKING_EXT_ENTITIES, ...BOOKING_MORE_ENTITIES],
  kpis: [
    { key: 'appointmentsToday', labelEn: 'Bookings today', labelAr: 'حجوزات اليوم', entity: 'appointment', agg: 'count', period: 'today', dateField: 'date' },
    { key: 'pendingConfirmations', labelEn: 'Pending confirmations', labelAr: 'حجوزات بانتظار التأكيد', entity: 'appointment', agg: 'count', where: { status: 'pending' } },
    { key: 'customers', labelEn: 'Customers', labelAr: 'العملاء', entity: 'customer', agg: 'count' },
    { key: 'refundsMonth', labelEn: 'Refunds this month', labelAr: 'مبالغ مستردة هذا الشهر', entity: 'refund', agg: 'sum', field: 'amount', period: 'month', dateField: 'refundedAt', money: true },
    { key: 'commissionsAccrued', labelEn: 'Commissions owed', labelAr: 'عمولات مستحقة', entity: 'staffCommission', agg: 'sum', field: 'amount', where: { status: 'accrued' }, money: true, permission: 'staffCommissions.read' },
    { key: 'waitlistOpen', labelEn: 'Waiting customers', labelAr: 'عملاء في قائمة الانتظار', entity: 'waitlistEntry', agg: 'count', where: { status: 'waiting' } },
    { key: 'revenueMonth', labelEn: 'Revenue this month', labelAr: 'إيراد الشهر', entity: 'payment', agg: 'sum', field: 'amount', period: 'month', dateField: 'paidAt', money: true },
  ],
  reports: [
    { key: 'appointmentsByStatus', labelEn: 'Bookings by status', labelAr: 'الحجوزات حسب الحالة', entity: 'appointment', groupBy: 'status', agg: 'count' },
    { key: 'appointmentsByStaff', labelEn: 'Bookings by staff', labelAr: 'الحجوزات حسب الموظف', entity: 'appointment', groupBy: 'staffId', agg: 'count' },
    { key: 'bookingsByService', labelEn: 'Bookings by service', labelAr: 'الحجوزات حسب الخدمة', entity: 'appointment', groupBy: 'serviceId', agg: 'count' },
    { key: 'bookingsByRoom', labelEn: 'Bookings by room', labelAr: 'الحجوزات حسب الغرفة', entity: 'appointment', groupBy: 'roomId', agg: 'count' },
    { key: 'commissionByStaff', labelEn: 'Commissions by staff', labelAr: 'العمولات حسب الموظف', entity: 'staffCommission', groupBy: 'staffId', agg: 'sum', field: 'amount', permission: 'staffCommissions.read' },
    { key: 'productUsage', labelEn: 'Product usage', labelAr: 'استهلاك المنتجات', entity: 'stockMovement', groupBy: 'productId', agg: 'sum', field: 'qty', where: { type: 'consume' }, permission: 'inventory.read' },
    { key: 'revenueByMethod', labelEn: 'Revenue by payment method', labelAr: 'الإيراد حسب طريقة الدفع', entity: 'payment', groupBy: 'method', agg: 'sum', field: 'amount' },
  ],
  publicForms: [],
  publicActions: [
    { key: 'availability', method: 'GET', write: false, handler: async (ctx, q) => {
      const ids = idsOf(q); const svcs = await mapSeq(ids, async (i) => await ctx.get(i)); if (!svcs.length || svcs.some((x) => !x || x.entityType !== 'service' || x.data.active === false)) ctx.fail(404, 'NOT_FOUND', 'Service not found');
      const date = String(q.date ?? ''); if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) ctx.fail(400, 'VALIDATION_ERROR', 'date must be YYYY-MM-DD');
      // when the caller proves ownership of a booking (code + phone), that booking's own block is not counted as busy (used for rescheduling)
      const own = q.code ? await ctx.byCode('appointment', String(q.code).toUpperCase()) : undefined; const ownCust = own && await ctx.get(String(own.data.customerId));
      const excludeId = own && ownCust && ownCust.data.phone === normPhone(q.phone) ? own.id : undefined;
      return await computeSlots(ctx, ids, date, q.staffId ? String(q.staffId) : undefined, excludeId);
    } },
    { key: 'reschedule', method: 'POST', write: true, status: 200, handler: async (ctx, b) => {
      const a = await ctx.byCode('appointment', String(b.code ?? '').toUpperCase()); const c = a && await ctx.get(String(a.data.customerId));
      if (!a || !c || c.data.phone !== normPhone(b.phone)) ctx.fail(404, 'NOT_FOUND', 'Booking not found');
      if (!['pending', 'confirmed'].includes(String(a!.data.status))) ctx.fail(409, 'NOT_RESCHEDULABLE', 'This booking can no longer be rescheduled');
      const pol = (await ctx.find('policy', { active: true })).sort((x, y) => y.createdAt.localeCompare(x.createdAt))[0];
      const hoursLeft = await minutesUntilLocal(ctx, String(a!.data.date), String(a!.data.startTime)) / 60;
      if (pol && hoursLeft < Number(pol.data.freeCancelHours ?? 0)) ctx.fail(409, 'TOO_LATE_TO_CHANGE', 'This booking is too close to its start time to be rescheduled online');
      const date = String(b.date ?? ''), time = String(b.startTime ?? ''); if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^\d{2}:\d{2}$/.test(time)) ctx.fail(400, 'VALIDATION_ERROR', 'date and startTime are required');
      await checkRules(ctx, date, time);
      const staffId = b.staffId ? String(b.staffId) : String(a!.data.staffId);
      const ids = (a!.data.items as { serviceId: string }[] | undefined)?.map((i) => i.serviceId) ?? [String(a!.data.serviceId)];
      const v = await planVisit(ctx, { serviceIds: ids, staffId, date, startTime: time, roomId: a!.data.roomId as string | undefined, excludeId: a!.id });
      const next = await ctx.patch(a!.id, { date, startTime: time, staffId, endTime: v.endTime, blockMin: v.block, roomId: v.roomId }); await syncClaims(ctx, next);
      await notifyTenant(ctx.db, ctx.tenantId, 'booking', `Booking ${a!.code} rescheduled`, `${c!.data.name} — ${date} ${time}`);
      return { code: a!.code, status: a!.data.status, date, startTime: time, endTime: v.endTime, staffName: (await ctx.get(staffId))!.data.name };
    } },
    // Reserve a slot for a few minutes while the customer fills in their details; `book` with the returned holdCode turns it into the booking.
    { key: 'hold', method: 'POST', write: true, status: 201, handler: async (ctx, b) => {
      const ids = idsOf(b); const date = String(b.date ?? ''), time = String(b.startTime ?? '');
      if (!ids.length) ctx.fail(400, 'REFERENCE_NOT_FOUND', 'Unknown service');
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^\d{2}:\d{2}$/.test(time)) ctx.fail(400, 'VALIDATION_ERROR', 'date and startTime are required');
      const svcs = await serviceList(ctx, ids); await checkRules(ctx, date, time);
      const staffId = b.staffId ? String(b.staffId) : (await computeSlots(ctx, ids, date)).find((x) => x.slots.includes(time))?.staffId;
      if (!staffId) ctx.fail(409, 'NO_AVAILABILITY', 'No staff member is available at this time');
      const v = await planVisit(ctx, { serviceIds: svcs.map((x) => x.id), staffId: staffId!, date, startTime: time, roomId: b.roomId ? String(b.roomId) : undefined });
      const minutes = Number((await latestRule(ctx))?.data.holdMinutes ?? 10); const expiresAt = new Date(ctx.now.getTime() + minutes * 60_000).toISOString();
      const h = await ctx.create('bookingHold', { holdCode: newHoldCode(), staffId, roomId: v.roomId, date, startTime: time, durationMin: v.dur, blockMin: v.block, serviceIds: v.items.map((i) => ({ serviceId: i.serviceId })), status: 'active', expiresAt });
      await syncHoldClaims(ctx, h);
      return { holdCode: h.data.holdCode, expiresAt, staffName: (await ctx.get(staffId!))!.data.name, price: v.price, endTime: v.endTime };
    } },
    { key: 'book', method: 'POST', write: true, status: 201, handler: async (ctx, b) => {
      const v = validateData({ fields: custFields }, b.customer, { partial: false }); if (Object.keys(v.errors).length) ctx.fail(400, 'VALIDATION_ERROR', Object.entries(v.errors).map(([k, m]) => `${k} ${m}`).join('; '));
      let ids = idsOf(b), date = String(b.date), time = String(b.startTime), staffId = b.staffId ? String(b.staffId) : undefined, roomId = b.roomId ? String(b.roomId) : undefined;
      if (b.holdCode) {
        const h = (await ctx.find('bookingHold', { holdCode: String(b.holdCode) }))[0]; if (!h) ctx.fail(404, 'NOT_FOUND', 'Hold not found');
        if (!holdIsLive(ctx, h!)) ctx.fail(409, 'HOLD_EXPIRED', 'This hold has expired; please pick a time again');
        ids = ((h!.data.serviceIds as { serviceId: string }[]) ?? []).map((x) => x.serviceId); date = String(h!.data.date); time = String(h!.data.startTime); staffId = String(h!.data.staffId); roomId = h!.data.roomId ? String(h!.data.roomId) : undefined;
        await releaseHold(ctx, h!, 'converted');
      }
      const svcs = await mapSeq(ids, async (i) => await ctx.get(i)); if (!svcs.length || svcs.some((x) => !x || x.entityType !== 'service')) ctx.fail(400, 'REFERENCE_NOT_FOUND', 'Unknown service');
      if (!b.holdCode) await checkRules(ctx, date, time);
      if (!staffId) staffId = (await computeSlots(ctx, ids, date)).find((s) => s.slots.includes(time))?.staffId;
      if (!staffId) ctx.fail(409, 'NO_AVAILABILITY', 'No staff member is available at this time');
      const cust = (await ctx.find('customer', { phone: v.data.phone }))[0] ?? await ctx.createFull('customer', v.data);
      const a = await ctx.createFull('appointment', { customerId: cust.id, serviceId: ids[0], extraServices: ids.slice(1).map((serviceId) => ({ serviceId })), staffId, date, startTime: time, branchId: b.branchId, roomId, ...(b.couponCode ? { couponCode: String(b.couponCode).slice(0, 40) } : {}) });
      for (const w of await ctx.find('waitlistEntry', { customerId: cust.id, serviceId: ids[0], date })) if (['waiting', 'notified'].includes(String(w.data.status))) await ctx.patch(w.id, { status: 'booked' });
      await enqueue(ctx.db, ctx.tenantId, 'sms', String(cust.data.phone), 'booking_created', { code: a.code, name: cust.data.name, date, time });
      await notifyTenant(ctx.db, ctx.tenantId, 'booking', `New booking ${a.code}`, `${cust.data.name} — ${date} ${time}`);
      return { code: a.code, status: a.data.status, price: a.data.price, depositDue: a.data.depositDue, staffName: (await ctx.get(staffId!))!.data.name, date, startTime: time, endTime: a.data.endTime };
    } },
    // The customer's own booking history: proven with the phone plus the code of any of their bookings (same proof as status/cancel). Newest first, capped.
    { key: 'history', method: 'GET', write: false, handler: async (ctx, q) => {
      const a = await ctx.byCode('appointment', String(q.code ?? '').toUpperCase()); const c = a && await ctx.get(String(a.data.customerId));
      if (!a || !c || c.data.phone !== normPhone(q.phone)) ctx.fail(404, 'NOT_FOUND', 'Booking not found');
      const list = (await ctx.find('appointment', { customerId: c!.id })).sort((x, y) => `${y.data.date} ${y.data.startTime}`.localeCompare(`${x.data.date} ${x.data.startTime}`)).slice(0, 50);
      const today = (await tenantLocalNow(ctx)).date;
      return { name: c!.data.name, points: Number(c!.data.points ?? 0),
        packages: await mapSeq((await ctx.find('customerPackage', { customerId: c!.id })).filter((p) => p.data.status === 'active' && String(p.data.expiresOn) >= today), async (p) => ({ name: (await ctx.get(String(p.data.packageId)))?.data.name, remaining: p.data.remaining, expiresOn: p.data.expiresOn })),
        bookings: list.map((x) => ({ code: x.code, date: x.data.date, startTime: x.data.startTime, status: x.data.status, price: x.data.price, services: ((x.data.items as { name: string }[] | undefined) ?? []).map((i) => i.name) })) };
    } },
    // Customer asks to be told if a place frees up on a day that is fully booked.
    { key: 'waitlist', method: 'POST', write: true, status: 201, handler: async (ctx, b) => {
      const svc = await ctx.get(String(b.serviceId ?? '')); if (!svc || svc.entityType !== 'service' || svc.data.active === false) ctx.fail(400, 'REFERENCE_NOT_FOUND', 'Unknown service');
      const v = validateData({ fields: custFields }, b.customer, { partial: false }); if (Object.keys(v.errors).length) ctx.fail(400, 'VALIDATION_ERROR', Object.entries(v.errors).map(([k, m]) => `${k} ${m}`).join('; '));
      const date = String(b.date ?? ''); if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) ctx.fail(400, 'VALIDATION_ERROR', 'date must be YYYY-MM-DD');
      if (date < (await tenantLocalNow(ctx)).date) ctx.fail(409, 'PAST_DATE', 'The appointment time is in the past');
      const cust = (await ctx.find('customer', { phone: v.data.phone }))[0] ?? await ctx.createFull('customer', v.data);
      if ((await ctx.find('waitlistEntry', { customerId: cust.id, serviceId: svc!.id, date })).some((w) => ['waiting', 'notified'].includes(String(w.data.status)))) ctx.fail(409, 'CONFLICT', 'You are already on the waitlist for this day');
      const w = await ctx.createFull('waitlistEntry', { customerId: cust.id, serviceId: svc!.id, date, ...(b.staffId ? { staffId: String(b.staffId) } : {}) });
      await notifyTenant(ctx.db, ctx.tenantId, 'booking', `Waitlist ${w.code}`, `${cust.data.name} — ${date}`);
      return { code: w.code, status: w.data.status, date };
    } },
    { key: 'status', method: 'GET', write: false, handler: async (ctx, q) => {
      const a = await ctx.byCode('appointment', String(q.code ?? '').toUpperCase()); const c = a && await ctx.get(String(a.data.customerId));
      if (!a || !c || c.data.phone !== normPhone(q.phone)) ctx.fail(404, 'NOT_FOUND', 'Booking not found');
      const items = (a!.data.items as { serviceId: string; name: string; price: number }[] | undefined) ?? [];
      return { code: a!.code, serviceIds: items.length ? items.map((i) => i.serviceId) : [a!.data.serviceId], status: a!.data.status, date: a!.data.date, startTime: a!.data.startTime, endTime: a!.data.endTime, service: items.length > 1 ? items.map((i) => i.name).join(' + ') : (await ctx.get(String(a!.data.serviceId)))!.data.name, services: items.map((i) => i.name), price: a!.data.price, depositDue: a!.data.depositDue ?? 0, paymentStatus: a!.data.paymentStatus, cancelFee: a!.data.cancelFee };
    } },
    { key: 'cancel', method: 'POST', write: true, status: 200, handler: async (ctx, b) => {
      const a = await ctx.byCode('appointment', String(b.code ?? '').toUpperCase()); const c = a && await ctx.get(String(a.data.customerId));
      if (!a || !c || c.data.phone !== normPhone(b.phone)) ctx.fail(404, 'NOT_FOUND', 'Booking not found');
      if (!['pending', 'confirmed'].includes(String(a!.data.status))) ctx.fail(409, 'NOT_CANCELLABLE', 'This booking can no longer be cancelled');
      const cancelFee = await feeFor(ctx, { date: String(a!.data.date), startTime: String(a!.data.startTime), price: Number(a!.data.price) }, 'cancel');
      const next = await ctx.patch(a!.id, { status: 'cancelled', cancelFee }); await syncClaims(ctx, next); await notifyWaitlist(ctx, next); await releaseBenefits(ctx, next);
      // what the business owes back (paid minus the retained fee). The customer is told, and staff record the refund: it is never automatic or silent.
      return { code: a!.code, status: 'cancelled', cancelFee, refundDue: Math.max(0, Number(a!.data.paidAmount ?? 0) - cancelFee) };
    } },
  ],
  roles: {
    branch_manager: { labelEn: 'Branch manager', labelAr: 'مدير فرع', modules: { appointments: ['read', 'create', 'update'], bookingCustomers: ['read', 'create', 'update'], services: ['read'], serviceCategories: ['read'], staffMembers: ['read', 'create', 'update'], schedules: ['read', 'create', 'update'], timeOff: ['read', 'create', 'update'], branches: ['read'], payments: ['read', 'create'], refunds: ['read', 'create'], rooms: ['read', 'create', 'update'], waitlist: ['read', 'create', 'update'], bookingHolds: ['read'], policies: ['read'], bookingRules: ['read'], staffCommissions: ['read'], products: ['read'], inventory: ['read', 'create'], packages: ['read', 'create', 'update'], customerPackages: ['read', 'create', 'update'], coupons: ['read'], loyalty: ['read'], loyaltyLedger: ['read', 'create'], reports: ['read'], memberships: ['read', 'create', 'update'], campaigns: ['read', 'create'], purchases: ['read', 'create', 'update'] } },
    receptionist: { labelEn: 'Receptionist', labelAr: 'استقبال', modules: { appointments: ['read', 'create', 'update'], bookingCustomers: ['read', 'create', 'update'], services: ['read'], serviceCategories: ['read'], staffMembers: ['read'], branches: ['read'], payments: ['read', 'create'], rooms: ['read'], waitlist: ['read', 'create', 'update'], bookingHolds: ['read'], packages: ['read'], customerPackages: ['read', 'create'], loyaltyLedger: ['read'], memberships: ['read', 'create'] } },
    service_staff: { labelEn: 'Service staff', labelAr: 'موظف خدمة', modules: { appointments: ['read', 'update'], bookingCustomers: ['read'], services: ['read'], serviceCategories: ['read'], rooms: ['read'], products: ['read'], schedules: ['read'], timeOff: ['read'], staffCommissions: ['read'] } },
    accountant: { labelEn: 'Accountant', labelAr: 'محاسب', modules: { payments: ['read', 'create'], refunds: ['read', 'create'], staffCommissions: ['read', 'update'], commissionRules: ['read'], appointments: ['read'], bookingCustomers: ['read'], products: ['read'], inventory: ['read'], customerPackages: ['read'], coupons: ['read'], loyaltyLedger: ['read'], reports: ['read'], memberships: ['read'], purchases: ['read', 'update'] } },
    auditor: { labelEn: 'Auditor', labelAr: 'مدقق', modules: { appointments: ['read'], bookingCustomers: ['read'], services: ['read'], staffMembers: ['read'], payments: ['read'], refunds: ['read'], staffCommissions: ['read'], commissionRules: ['read'], bookingRules: ['read'], policies: ['read'], products: ['read'], inventory: ['read'], rooms: ['read'], waitlist: ['read'], packages: ['read'], customerPackages: ['read'], coupons: ['read'], loyalty: ['read'], loyaltyLedger: ['read'], reports: ['read'], memberships: ['read'], campaigns: ['read'], purchases: ['read'] } },
  },
  employeeModules: { appointments: ['read', 'create', 'update'], bookingCustomers: ['read', 'create', 'update'], services: ['read'], staffMembers: ['read'], serviceCategories: ['read'], branches: ['read'], payments: ['read', 'create'], rooms: ['read'], waitlist: ['read', 'create', 'update'], bookingHolds: ['read'] },
};
export type { Slot };
