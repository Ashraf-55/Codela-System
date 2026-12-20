import { randomBytes } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { records, runQuery, getOne, isUniqueViolation as isUnique, withTransaction } from '@codela/db';
import { applyBasisPoints } from '@codela/shared';
import { notifyTenant } from '../../notify';
import { enqueue } from '../../outbox';
import { minutesUntilLocal, tenantLocalNow, type EntityDef, type HookCtx, type RecordRow } from '../framework';
import { stockByBranch } from '../store';
import { memberDiscount, membershipOn } from './booking-more';
import { loyaltyEntryDef, loyaltyRule, pointsEntry, pointsFor, redeemValue } from '../shared/loyalty';
export { loyaltyRule, pointsOf } from '../shared/loyalty';

// Phase 3 (plan 7.6): rooms/resources, booking holds, booking rules + deposit, waitlist, staff commissions, and a database-level
// lock per staff/room/5-minute cell so two bookings can never share a moment even if an application check is bypassed.
// Additive only: nothing existing is renamed, removed or migrated.

export const ACTIVE = ['pending', 'confirmed', 'arrived', 'in_progress'];
export const hm = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
export const fmt = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const CELL = 5;

/* ------------------------------------------------------------------ entities */
export const room: EntityDef = { key: 'room', module: 'rooms', labelEn: 'Room / resource', labelAr: 'غرفة / مورد', titleField: 'name', searchFields: ['name'], filterable: ['branchId', 'active', 'kind'],
  fields: { name: { type: 'string', required: true, unique: true }, kind: { type: 'enum', values: ['room', 'device', 'chair'], default: 'room' }, branchId: { type: 'ref', entity: 'branch' }, active: { type: 'bool', default: true } } };

export const bookingRule: EntityDef = { key: 'bookingRule', module: 'bookingRules', labelEn: 'Booking rules', labelAr: 'قواعد الحجز', titleField: 'name',
  fields: { name: { type: 'string', required: true }, minNoticeMin: { type: 'int', min: 0, max: 43200, default: 0 }, maxAdvanceDays: { type: 'int', min: 1, max: 730, default: 90 },
    depositType: { type: 'enum', values: ['none', 'percent', 'fixed'], default: 'none' }, depositBp: { type: 'int', min: 0, max: 10000, default: 0 }, depositAmount: { type: 'money', default: 0 },
    holdMinutes: { type: 'int', min: 1, max: 60, default: 10 }, active: { type: 'bool', default: true } } };

/** A time slot reserved for a few minutes while the customer finishes booking. Expiry is lazy: an expired hold never blocks anything. */
export const bookingHold: EntityDef = { key: 'bookingHold', module: 'bookingHolds', labelEn: 'Booking hold', labelAr: 'حجز مؤقت', titleField: '$code', subtitleField: 'date', autoCode: 'HD-', noCreate: true, noUpdate: true, noDelete: true, filterable: ['status', 'date', 'staffId'],
  fields: { holdCode: { type: 'string', unique: true }, staffId: { type: 'ref', entity: 'staff' }, roomId: { type: 'ref', entity: 'room' }, date: { type: 'date' }, startTime: { type: 'time' }, durationMin: { type: 'int' }, blockMin: { type: 'int' },
    serviceIds: { type: 'lines', max: 10, fields: { serviceId: { type: 'ref', entity: 'service' } } }, status: { type: 'enum', values: ['active', 'converted', 'released'], default: 'active' }, expiresAt: { type: 'datetime' } } };

export const waitlistEntry: EntityDef = { key: 'waitlistEntry', module: 'waitlist', labelEn: 'Waitlist entry', labelAr: 'قائمة انتظار', titleField: '$code', subtitleField: 'date', autoCode: 'WL-', noDelete: true, filterable: ['status', 'date', 'serviceId'],
  fields: { customerId: { type: 'ref', entity: 'customer', required: true }, serviceId: { type: 'ref', entity: 'service', required: true }, staffId: { type: 'ref', entity: 'staff' }, date: { type: 'date', required: true },
    status: { type: 'enum', values: ['waiting', 'notified', 'booked', 'cancelled'], default: 'waiting' }, notes: { type: 'text' }, notifiedAt: { type: 'datetime', readonly: true } },
  beforeSave: (ctx, { action, data, existing }) => {
    if (action === 'create') return { ...data, status: 'waiting' };
    if (data.status !== existing!.data.status && !((existing!.data.status === 'waiting' || existing!.data.status === 'notified') && ['booked', 'cancelled'].includes(String(data.status))))
      ctx.fail(409, 'INVALID_TRANSITION', `Cannot change waitlist entry from ${existing!.data.status} to ${data.status}`);
  } };

export const commissionRule: EntityDef = { key: 'commissionRule', module: 'commissionRules', labelEn: 'Commission rule', labelAr: 'قاعدة عمولة', titleField: 'kind', filterable: ['staffId', 'serviceId', 'active'],
  fields: { staffId: { type: 'ref', entity: 'staff' }, serviceId: { type: 'ref', entity: 'service' }, kind: { type: 'enum', values: ['percent', 'fixed'], required: true }, bp: { type: 'int', min: 0, max: 10000, default: 0 }, amount: { type: 'money', default: 0 }, active: { type: 'bool', default: true } } };

/** Earned when a visit is completed. The amount is a snapshot: later rule changes never rewrite it, and a record is never edited or deleted. */
export const staffCommission: EntityDef = { key: 'staffCommission', module: 'staffCommissions', labelEn: 'Staff commission', labelAr: 'عمولة موظف', titleField: '$code', subtitleField: 'amount', autoCode: 'CM-', noCreate: true, noDelete: true, ownRows: { roles: ['service_staff'], field: 'staffId', from: 'staff' }, filterable: ['staffId', 'status', 'appointmentId'],
  fields: { appointmentId: { type: 'ref', entity: 'appointment', required: true }, staffId: { type: 'ref', entity: 'staff', required: true }, base: { type: 'money' }, amount: { type: 'money' }, status: { type: 'enum', values: ['accrued', 'paid'], default: 'accrued' }, paidAt: { type: 'datetime', readonly: true } },
  beforeSave: (ctx, { data, existing }) => {
    if (!existing) return;
    for (const k of ['appointmentId', 'staffId', 'base', 'amount']) if (data[k] !== existing.data[k]) ctx.fail(409, 'IMMUTABLE', 'A commission amount cannot be edited');
    if (data.status !== existing.data.status && !(existing.data.status === 'accrued' && data.status === 'paid')) ctx.fail(409, 'INVALID_TRANSITION', `Cannot change commission from ${existing.data.status} to ${data.status}`);
    return { ...data, paidAt: ctx.now.toISOString() };
  } };


/* ------------------------------------------------------------------ products + stock (consumed by services) */
/** A product the business uses in services or sells. `stock` is moved only by stock movements, never edited by hand. */
export const product: EntityDef = { key: 'product', module: 'products', labelEn: 'Product', labelAr: 'منتج', titleField: 'name', subtitleField: 'sku', searchFields: ['name', 'sku'], filterable: ['active'],
  fields: { name: { type: 'string', required: true, unique: true }, sku: { type: 'string', max: 60 }, unit: { type: 'string', max: 30 }, price: { type: 'money', default: 0 }, cost: { type: 'money', default: 0 },
    lowStockAt: { type: 'int', min: 0, default: 0 }, stock: { type: 'int', readonly: true }, active: { type: 'bool', default: true } },
  beforeSave: (_ctx, { action, data, existing }) => ({ ...data, stock: action === 'create' ? 0 : existing!.data.stock }) };

const PLUS = ['in', 'adjust_up'];
/** The stock ledger. Records are never edited or deleted (a mistake is fixed with an opposite movement). Services consume stock automatically when a visit is completed. */
export const stockMovement: EntityDef = { key: 'stockMovement', module: 'inventory', labelEn: 'Stock movement', labelAr: 'حركة مخزون', titleField: '$code', subtitleField: 'type', autoCode: 'SM-', noUpdate: true, noDelete: true, filterable: ['productId', 'type', 'appointmentId', 'branchId', 'purchaseOrderId'],
  fields: { productId: { type: 'ref', entity: 'product', required: true }, type: { type: 'enum', values: ['in', 'out', 'adjust_up', 'adjust_down', 'consume'], required: true }, qty: { type: 'int', min: 1, required: true },
    reason: { type: 'string' }, unitCost: { type: 'money', readonly: true }, appointmentId: { type: 'ref', entity: 'appointment', readonly: true },
    branchId: { type: 'ref', entity: 'branch' }, purchaseOrderId: { type: 'ref', entity: 'purchaseOrder', readonly: true } }, // the branch's store (none = the main store)
  beforeSave: async (ctx, { data }) => {
    if (data.type === 'consume') ctx.fail(400, 'VALIDATION_ERROR', 'Service usage is recorded automatically when a visit is completed');
    const p = (await ctx.get(String(data.productId)))!; const cur = Number(p.data.stock ?? 0);
    if (!PLUS.includes(String(data.type))) { const here = (await stockByBranch(ctx.db, ctx.tenantId, p.id)).find((x) => (x.branchId ?? '') === String(data.branchId ?? ''))?.qty ?? 0; if (Number(data.qty) > here) ctx.fail(409, 'INSUFFICIENT_STOCK', `Only ${Math.max(0, here)} in stock for ${p.data.name} in this branch`); }
    if (!PLUS.includes(String(data.type)) && Number(data.qty) > cur) ctx.fail(409, 'INSUFFICIENT_STOCK', `Only ${cur} in stock for ${p.data.name}`);
    return { ...data, unitCost: Number(p.data.cost ?? 0) };
  },
  afterSave: async (ctx, { record }) => {
    const p = (await ctx.get(String(record.data.productId)))!; const q = Number(record.data.qty);
    await ctx.patch(p.id, { stock: Number(p.data.stock ?? 0) + (PLUS.includes(String(record.data.type)) ? q : -q) });
  } };

/** When a visit is completed, take the products its services use out of stock: once per visit, at the cost of that day, never blocking the visit (stock may go below zero and shows as low). */
export async function consumeProducts(ctx: HookCtx, a: RecordRow) {
  if ((await ctx.find('stockMovement', { appointmentId: a.id })).length) return;
  const items = (a.data.items as { serviceId: string }[] | undefined) ?? [{ serviceId: String(a.data.serviceId) }];
  const used = new Map<string, number>();
  for (const it of items) for (const u of (((await ctx.get(it.serviceId))?.data.usage as { productId: string; qty: number }[] | undefined) ?? [])) used.set(u.productId, (used.get(u.productId) ?? 0) + Number(u.qty));
  for (const [productId, qty] of used) {
    const p = await ctx.get(productId); if (!p || p.entityType !== 'product') continue;
    await ctx.create('stockMovement', { productId, type: 'consume', qty, reason: 'Service usage', unitCost: Number(p.data.cost ?? 0), appointmentId: a.id, ...(a.data.branchId ? { branchId: a.data.branchId } : {}) });
    await ctx.patch(p.id, { stock: Number(p.data.stock ?? 0) - qty });
  }
}

/* ------------------------------------------------------------------ repeat bookings */
export function addDays(d: string, n: number): string { const t = new Date(`${d}T00:00:00Z`); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); }
/** A repeating booking: the first visit was just created; create the others. All or none — one taken slot cancels the whole series with a message naming the date. */
export async function createSeries(ctx: HookCtx, first: RecordRow) {
  const every = Number(first.data.repeatEveryDays ?? 0), count = Number(first.data.repeatCount ?? 0); if (!every || !count) return;
  const d = first.data; await ctx.patch(first.id, { seriesId: first.id });
  for (let i = 1; i <= count; i++) {
    const date = addDays(String(d.date), every * i);
    try {
      const c = await ctx.createFull('appointment', { customerId: d.customerId, serviceId: d.serviceId, staffId: d.staffId, branchId: d.branchId, roomId: d.roomId, extraServices: d.extraServices, date, startTime: d.startTime, notes: d.notes });
      await ctx.patch(c.id, { seriesId: first.id });
    } catch (e) { const code = (e as { code?: string }).code; if (['SLOT_TAKEN', 'OUTSIDE_SCHEDULE', 'STAFF_OFF', 'STAFF_INACTIVE', 'ROOM_INACTIVE', 'NO_AVAILABILITY'].includes(String(code))) ctx.fail(409, 'SERIES_CONFLICT', `The repeat on ${date} is not available; nothing was booked`); throw e; }
  }
}

/* ------------------------------------------------------------------ packages, coupons, loyalty (plan 7.6) */
/** A prepaid bundle of sessions of one service. */
export const servicePackage: EntityDef = { key: 'servicePackage', module: 'packages', labelEn: 'Session package', labelAr: 'باقة جلسات', titleField: 'name', searchFields: ['name'], filterable: ['active', 'serviceId'],
  fields: { name: { type: 'string', required: true }, serviceId: { type: 'ref', entity: 'service', required: true }, sessions: { type: 'int', min: 1, max: 200, required: true }, price: { type: 'money', required: true },
    validDays: { type: 'int', min: 1, max: 1825, default: 365 }, active: { type: 'bool', default: true } },
  public: { fields: ['name', 'serviceId', 'sessions', 'price', 'validDays'], filter: { active: true } } };

/** A package sold to a customer. Sessions, price and expiry are a snapshot of the package at the time of sale; sessions are used up only when a visit is completed. */
export const customerPackage: EntityDef = { key: 'customerPackage', module: 'customerPackages', labelEn: 'Customer package', labelAr: 'باقة عميل', titleField: '$code', subtitleField: 'remaining', autoCode: 'PK-', noDelete: true, filterable: ['customerId', 'packageId', 'status'],
  fields: { customerId: { type: 'ref', entity: 'customer', required: true }, packageId: { type: 'ref', entity: 'servicePackage', required: true }, serviceId: { type: 'ref', entity: 'service', readonly: true }, sessions: { type: 'int', readonly: true },
    remaining: { type: 'int', readonly: true }, price: { type: 'money', readonly: true }, paidAmount: { type: 'money', min: 0, default: 0 }, expiresOn: { type: 'date', readonly: true },
    status: { type: 'enum', values: ['active', 'used_up', 'cancelled'], default: 'active' } },
  beforeSave: async (ctx, { action, data, existing }) => {
    if (action === 'create') {
      const pkg = (await ctx.get(String(data.packageId)))!; if (pkg.data.active === false) ctx.fail(409, 'NOT_AVAILABLE', 'This package is not available');
      const price = Number(pkg.data.price); if (Number(data.paidAmount ?? 0) > price) ctx.fail(409, 'OVERPAYMENT', 'Payment exceeds the outstanding balance');
      const exp = new Date(`${(await tenantLocalNow(ctx)).date}T00:00:00Z`); exp.setUTCDate(exp.getUTCDate() + Number(pkg.data.validDays ?? 365));
      return { ...data, serviceId: pkg.data.serviceId, sessions: pkg.data.sessions, remaining: pkg.data.sessions, price, expiresOn: exp.toISOString().slice(0, 10), status: 'active', paidAmount: Number(data.paidAmount ?? 0) };
    }
    const e = existing!.data;
    for (const k of ['customerId', 'packageId', 'paidAmount']) if (data[k] !== e[k]) ctx.fail(409, 'IMMUTABLE', 'A sold package cannot be edited');
    if (data.status !== e.status && !(e.status === 'active' && data.status === 'cancelled')) ctx.fail(409, 'INVALID_TRANSITION', `Cannot change package from ${e.status} to ${data.status}`);
    return { ...e, status: data.status };
  } };

export const coupon: EntityDef = { key: 'coupon', module: 'coupons', labelEn: 'Coupon', labelAr: 'كوبون', titleField: 'code', searchFields: ['code'], filterable: ['active'],
  fields: { code: { type: 'string', required: true, unique: true, max: 40 }, kind: { type: 'enum', values: ['percent', 'fixed'], required: true }, bp: { type: 'int', min: 0, max: 10000, default: 0 }, amount: { type: 'money', default: 0 },
    minTotal: { type: 'money', default: 0 }, maxUses: { type: 'int', min: 1 }, usedCount: { type: 'int', readonly: true }, startsOn: { type: 'date' }, endsOn: { type: 'date' }, active: { type: 'bool', default: true } },
  beforeSave: (_ctx, { action, data, existing }) => ({ ...data, code: String(data.code).toUpperCase(), usedCount: action === 'create' ? 0 : existing!.data.usedCount }) };

/** Earn rule: `earnPoints` points for every `earnPer` spent; one point is worth `pointValue` when redeemed. */
export const loyaltyEntry = loyaltyEntryDef('appointmentId', 'appointment');

export interface Benefits { discount: number; cover: number; couponAmount: number; pointsValue: number; memberAmount: number; membershipId?: string; couponId?: string; packageId?: string }
/** What a customer's package, membership, coupon and redeemed points take off a visit worth `gross`. Order: package session, membership, then coupon, then points. Never goes below zero, and each benefit is checked before anything is used. */
export async function planBenefits(ctx: HookCtx, d: { customerId: string; date?: string; customerPackageId?: string; couponCode?: string; redeemPoints?: number; itemIds: string[]; items: { serviceId: string; price: number }[]; gross: number; excludeId?: string }): Promise<Benefits> {
  let left = d.gross, cover = 0, couponAmount = 0, pointsValue = 0, memberAmount = 0, couponId: string | undefined;
  if (d.customerPackageId) {
    const cp = await ctx.get(d.customerPackageId); if (!cp || cp.entityType !== 'customerPackage') ctx.fail(400, 'REFERENCE_NOT_FOUND', 'Unknown package');
    const q = cp!.data; if (q.customerId !== d.customerId) ctx.fail(409, 'PACKAGE_NOT_OWNED', 'This package belongs to another customer');
    if (q.status !== 'active') ctx.fail(409, 'PACKAGE_NOT_ACTIVE', 'This package is not active');
    if (String(q.expiresOn) < (await tenantLocalNow(ctx)).date) ctx.fail(409, 'PACKAGE_EXPIRED', 'This package has expired');
    const reserved = (await ctx.find('appointment', { customerPackageId: cp!.id })).filter((a) => a.id !== d.excludeId && ACTIVE.includes(String(a.data.status))).length;
    if (Number(q.remaining) - reserved < 1) ctx.fail(409, 'PACKAGE_EMPTY', 'No sessions are left in this package');
    const line = d.items.find((i) => i.serviceId === q.serviceId); if (!line) ctx.fail(409, 'PACKAGE_SERVICE_MISMATCH', 'This package does not cover the booked service');
    cover = Math.min(left, line!.price); left -= cover;
  }
  const mem = d.date ? await membershipOn(ctx, d.customerId, d.date) : undefined; memberAmount = memberDiscount(mem, left); left -= memberAmount; // a member's discount, after the package and before a coupon
  if (d.couponCode) {
    const code = String(d.couponCode).trim().toUpperCase(); const c = (await ctx.find('coupon', { code }))[0]; const today = (await tenantLocalNow(ctx)).date;
    if (!c || c.data.active === false) ctx.fail(409, 'COUPON_INVALID', 'This coupon is not valid');
    const q = c!.data; if ((q.startsOn && today < String(q.startsOn)) || (q.endsOn && today > String(q.endsOn))) ctx.fail(409, 'COUPON_INVALID', 'This coupon is not valid');
    if (q.maxUses && Number(q.usedCount ?? 0) >= Number(q.maxUses) && !d.excludeId) ctx.fail(409, 'COUPON_EXHAUSTED', 'This coupon has been used the maximum number of times');
    if (left < Number(q.minTotal ?? 0)) ctx.fail(409, 'COUPON_MIN_TOTAL', 'The booking total is below the coupon minimum');
    couponAmount = Math.min(left, q.kind === 'percent' ? applyBasisPoints(left, Number(q.bp ?? 0)) : Number(q.amount ?? 0)); left -= couponAmount; couponId = c!.id;
  }
  if (d.redeemPoints) {
    pointsValue = await redeemValue(ctx, d.customerId, d.redeemPoints, left);
  }
  return { discount: cover + memberAmount + couponAmount + pointsValue, cover, couponAmount, pointsValue, memberAmount, membershipId: memberAmount ? mem!.id : undefined, couponId, packageId: d.customerPackageId };
}
/** A new visit that used a coupon or points: count the coupon use and take the points. */
export async function useBenefits(ctx: HookCtx, a: RecordRow) {
  const c = a.data.couponCode ? (await ctx.find('coupon', { code: String(a.data.couponCode) }))[0] : undefined; if (c) await ctx.patch(c.id, { usedCount: Number(c.data.usedCount ?? 0) + 1 });
  await pointsEntry(ctx, String(a.data.customerId), 'redeem', Number(a.data.redeemPoints ?? 0), { appointmentId: a.id }, 'Redeemed on a booking');
}
/** The visit was cancelled or missed: the coupon use and the redeemed points go back, once. A package session is only used at completion, so nothing to return. */
export async function releaseBenefits(ctx: HookCtx, a: RecordRow) {
  if (a.data.benefitsReleased) return; const c = a.data.couponCode ? (await ctx.find('coupon', { code: String(a.data.couponCode) }))[0] : undefined;
  if (c && Number(c.data.usedCount ?? 0) > 0) await ctx.patch(c.id, { usedCount: Number(c.data.usedCount) - 1 });
  await pointsEntry(ctx, String(a.data.customerId), 'refund', Number(a.data.redeemPoints ?? 0), { appointmentId: a.id }, 'Booking cancelled'); await ctx.patch(a.id, { benefitsReleased: true });
}
/** Completion: use up one package session (once) and give the loyalty points the customer earned on what they actually pay. */
export async function settleVisit(ctx: HookCtx, a: RecordRow) {
  if (a.data.customerPackageId && !a.data.packageConsumed) {
    const cp = await ctx.get(String(a.data.customerPackageId)); if (cp) { const left = Math.max(0, Number(cp.data.remaining ?? 0) - 1); await ctx.patch(cp.id, { remaining: left, status: left === 0 ? 'used_up' : cp.data.status }); }
    await ctx.patch(a.id, { packageConsumed: true });
  }
  if ((await ctx.find('loyaltyEntry', { appointmentId: a.id, type: 'earn' })).length) return;
  await pointsEntry(ctx, String(a.data.customerId), 'earn', await pointsFor(ctx, Number(a.data.price ?? 0)), { appointmentId: a.id }, 'Earned on a completed visit');
}

export const BOOKING_EXT_ENTITIES: EntityDef[] = [room, bookingRule, bookingHold, waitlistEntry, commissionRule, staffCommission, product, stockMovement, servicePackage, customerPackage, coupon, loyaltyRule, loyaltyEntry];

/* ------------------------------------------------------------------ rules */
export const latestRule = async (ctx: HookCtx) => (await ctx.find('bookingRule', { active: true })).sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];

/** Online-booking limits: how soon and how far ahead a customer may book. Staff entering a booking by hand are not held to these. */
export async function checkRules(ctx: HookCtx, date: string, time: string) {
  const r = await latestRule(ctx); if (!r) return;
  const left = await minutesUntilLocal(ctx, date, time);
  if (left < Number(r.data.minNoticeMin ?? 0)) ctx.fail(409, 'TOO_SOON', 'This time is too soon to book online');
  const today = (await tenantLocalNow(ctx)).date; const days = (Date.parse(`${date}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000;
  if (days > Number(r.data.maxAdvanceDays ?? 90)) ctx.fail(409, 'TOO_FAR_AHEAD', 'This date is too far ahead to book online');
}
export async function depositFor(ctx: HookCtx, price: number): Promise<number> {
  const r = await latestRule(ctx); if (!r) return 0;
  if (r.data.depositType === 'percent') return applyBasisPoints(price, Number(r.data.depositBp ?? 0));
  if (r.data.depositType === 'fixed') return Math.min(price, Number(r.data.depositAmount ?? 0));
  return 0;
}

/* ------------------------------------------------------------------ holds */
export const holdIsLive = (ctx: HookCtx, h: RecordRow) => h.data.status === 'active' && Date.parse(String(h.data.expiresAt)) > ctx.now.getTime();
export function newHoldCode() { return randomBytes(6).toString('hex'); }

/* ------------------------------------------------------------------ database-level slot locks */
// One row per staff/room per 5-minute cell, keyed by the records table's unique index (tenant, type, key). A second booking for the same
// cell hits a UNIQUE violation, so a double booking is impossible even if some code path skips the application-level overlap check.
export function claimCells(kind: 'staff' | 'room', id: string, date: string, start: number, block: number): string[] {
  const out: string[] = []; for (let i = Math.floor(start / CELL); i < Math.ceil((start + block) / CELL); i++) out.push(`${kind}:${id}:${date}:${i}`); return out;
}
interface Owner { appointmentId?: string; holdId?: string }
const claimRows = async (ctx: HookCtx, field: 'appointmentId' | 'holdId', id: string) => (await ctx.find('slotClaim', { [field]: id })).map((r) => ({ id: r.id, key: r.data.cell }));
async function dropClaim(ctx: HookCtx, rowId: string) { await ctx.db.delete(records).where(and(eq(records.tenantId, ctx.tenantId), eq(records.id, rowId), eq(records.entityType, 'slotClaim'))); }
async function insertClaim(ctx: HookCtx, cell: string, owner: Owner) {
  const put = async () => await runQuery(ctx.db.insert(records).values({ tenantId: ctx.tenantId, entityType: 'slotClaim', code: null, uniqueKey: cell, data: { cell, ...owner }, createdBy: ctx.userId || null }));
  // the attempt runs in its own savepoint: on PostgreSQL a failed statement would otherwise end the whole transaction
  try { await withTransaction(ctx.db, put); } catch (e) {
    if (!isUnique(e)) throw e;
    const cur = await getOne(ctx.db.select().from(records).where(and(eq(records.tenantId, ctx.tenantId), eq(records.entityType, 'slotClaim'), eq(records.uniqueKey, cell))));
    const holdId = (cur?.data as { holdId?: string } | undefined)?.holdId; const hold = holdId ? await ctx.get(holdId) : undefined;
    // a lock left behind by a hold that has expired (or was released) is stale: reclaim it, otherwise the moment is really taken
    if (cur && holdId && (!hold || !holdIsLive(ctx, hold))) { await dropClaim(ctx, cur.id); await put(); return; }
    ctx.fail(409, 'SLOT_TAKEN', 'This time slot is already booked');
  }
}
async function setClaims(ctx: HookCtx, field: 'appointmentId' | 'holdId', id: string, wanted: string[]) {
  const have = await claimRows(ctx, field, id); const want = new Set(wanted);
  for (const h of have) if (!want.has(String(h.key))) await dropClaim(ctx, h.id);
  const kept = new Set(have.map((h) => h.key)); const owner: Owner = { [field]: id };
  for (const w of wanted) if (!kept.has(w)) await insertClaim(ctx, w, owner);
}
export function visitCells(a: RecordRow): string[] {
  const s = hm(String(a.data.startTime)), b = Number(a.data.blockMin ?? a.data.durationMin ?? 0), date = String(a.data.date);
  return [...claimCells('staff', String(a.data.staffId), date, s, b), ...(a.data.roomId ? claimCells('room', String(a.data.roomId), date, s, b) : [])];
}
/** Make the locks match the booking: active bookings hold their cells, finished/cancelled ones release them. Call after any change to a booking. */
export async function syncClaims(ctx: HookCtx, a: RecordRow) { await setClaims(ctx, 'appointmentId', a.id, ACTIVE.includes(String(a.data.status)) ? visitCells(a) : []); }
export async function syncHoldClaims(ctx: HookCtx, h: RecordRow) {
  const s = hm(String(h.data.startTime)), b = Number(h.data.blockMin), date = String(h.data.date);
  await setClaims(ctx, 'holdId', h.id, holdIsLive(ctx, h) ? [...claimCells('staff', String(h.data.staffId), date, s, b), ...(h.data.roomId ? claimCells('room', String(h.data.roomId), date, s, b) : [])] : []);
}
export async function releaseHold(ctx: HookCtx, h: RecordRow, status: 'converted' | 'released') { const r = await ctx.patch(h.id, { status }); await syncHoldClaims(ctx, r); }

/* ------------------------------------------------------------------ waitlist + commissions */
/** A booking was cancelled: tell the first customer waiting for that service and day that a place may be free. */
export async function notifyWaitlist(ctx: HookCtx, a: RecordRow) {
  const w = (await ctx.find('waitlistEntry', { serviceId: a.data.serviceId, date: a.data.date, status: 'waiting' })).sort((x, y) => x.createdAt.localeCompare(y.createdAt))[0]; if (!w) return;
  const c = await ctx.get(String(w.data.customerId)); await ctx.patch(w.id, { status: 'notified', notifiedAt: ctx.now.toISOString() }); if (!c) return;
  await enqueue(ctx.db, ctx.tenantId, 'sms', String(c.data.phone), 'booking_slot_free', { name: c.data.name, date: a.data.date, time: a.data.startTime });
  await notifyTenant(ctx.db, ctx.tenantId, 'booking', `A place may be free on ${a.data.date}`, `${c.data.name} was notified from the waitlist`);
}
/** Commission per service line: a rule for this staff + service wins, then staff-only, then service-only, then a shop-wide rule (no staff, no service). Computed once, at completion. */
export async function accrueCommission(ctx: HookCtx, a: RecordRow) {
  if ((await ctx.find('staffCommission', { appointmentId: a.id })).length) return;
  const rules = await ctx.find('commissionRule', { active: true }); if (!rules.length) return;
  const staffId = String(a.data.staffId); let base = 0, amount = 0;
  const items = (a.data.items as { serviceId: string; price: number }[] | undefined) ?? [{ serviceId: String(a.data.serviceId), price: Number(a.data.price) }];
  for (const it of items) {
    const pick = (f: (r: RecordRow) => boolean) => rules.filter(f).sort((x, y) => y.createdAt.localeCompare(x.createdAt))[0];
    const r = pick((x) => x.data.staffId === staffId && x.data.serviceId === it.serviceId) ?? pick((x) => x.data.staffId === staffId && !x.data.serviceId) ?? pick((x) => !x.data.staffId && x.data.serviceId === it.serviceId) ?? pick((x) => !x.data.staffId && !x.data.serviceId);
    if (!r) continue; base += Number(it.price); amount += r.data.kind === 'percent' ? applyBasisPoints(Number(it.price), Number(r.data.bp ?? 0)) : Number(r.data.amount ?? 0);
  }
  if (amount > 0) await ctx.create('staffCommission', { appointmentId: a.id, staffId, base, amount, status: 'accrued' });
}
