import { applyBasisPoints } from '@codela/shared';
import { enqueue, type Channel } from '../../outbox';
import { customerVisitStats } from '../store';
import { tenantLocalNow, type EntityDef, type HookCtx, type RecordRow } from '../framework';
import { addMonths } from './estate-math';

// Salon gaps (plan 7.6): monthly memberships that discount every visit, customer segments and campaigns sent through the outbox,
// suppliers and purchase orders that bring stock in (per branch), and stock kept per branch.

/* ---- memberships: a plan with a monthly price and a discount on services; a customer's membership covers whole months ---- */
export const membershipPlan: EntityDef = { key: 'membershipPlan', module: 'memberships', labelEn: 'Membership plan', labelAr: 'خطة عضوية', titleField: 'name', searchFields: ['name'], filterable: ['active'],
  fields: { name: { type: 'string', required: true, unique: true, max: 120 }, monthlyPrice: { type: 'money', required: true, min: 1 }, discountBp: { type: 'int', min: 1, max: 10000, required: true, default: 1000 },
    description: { type: 'text', max: 1000 }, active: { type: 'bool', default: true } },
  public: { fields: ['name', 'monthlyPrice', 'discountBp', 'description'], filter: { active: true }, title: ['العضويات', 'Memberships'] } };

/** A membership sold to a customer: price, discount and end date are a snapshot of the plan when sold; it is never edited, only cancelled. */
export const membership: EntityDef = { key: 'membership', module: 'memberships', labelEn: 'Membership', labelAr: 'عضوية', titleField: '$code', subtitleField: 'endDate', autoCode: 'MB-', noDelete: true,
  filterable: ['customerId', 'planId', 'status', 'endDate'], defaultSort: { field: 'createdAt', dir: 'desc' }, flow: { active: ['cancelled'] }, immutableWhen: { field: 'status', values: ['cancelled'] },
  fields: { customerId: { type: 'ref', entity: 'customer', required: true }, planId: { type: 'ref', entity: 'membershipPlan', required: true }, startDate: { type: 'date', essential: true }, months: { type: 'int', min: 1, max: 24, default: 1, essential: true },
    endDate: { type: 'date', readonly: true }, discountBp: { type: 'int', readonly: true }, price: { type: 'money', readonly: true }, paidAmount: { type: 'money', min: 0, default: 0, essential: true },
    method: { type: 'enum', values: ['cash', 'card', 'transfer', 'wallet'], default: 'cash' }, status: { type: 'enum', values: ['active', 'cancelled'], default: 'active' } },
  beforeSave: (ctx, { action, data, existing }) => {
    if (action === 'update') {
      for (const k of ['customerId', 'planId', 'startDate', 'months', 'paidAmount', 'method']) if (String(data[k] ?? '') !== String(existing!.data[k] ?? '')) ctx.fail(409, 'IMMUTABLE', 'A sold membership cannot be edited; cancel it and sell a new one');
      return { ...existing!.data, status: data.status };
    }
    const plan = ctx.get(String(data.planId)); if (!plan || plan.entityType !== 'membershipPlan') ctx.fail(400, 'REFERENCE_NOT_FOUND', 'Unknown membership plan');
    if (plan!.data.active === false) ctx.fail(409, 'NOT_AVAILABLE', 'This membership plan is not available');
    const start = String(data.startDate ?? tenantLocalNow(ctx).date); const months = Number(data.months ?? 1);
    const end = addDays(addMonths(start, months), -1); const price = Number(plan!.data.monthlyPrice) * months;
    if (Number(data.paidAmount ?? 0) > price) ctx.fail(409, 'OVERPAYMENT', 'Payment exceeds the outstanding balance');
    const clash = ctx.find('membership', { customerId: String(data.customerId), status: 'active' }).find((m) => String(m.data.startDate) <= end && start <= String(m.data.endDate));
    if (clash) ctx.fail(409, 'MEMBERSHIP_OVERLAP', `This customer already has a membership for these dates (${clash.code})`);
    return { ...data, startDate: start, months, endDate: end, price, discountBp: Number(plan!.data.discountBp), paidAmount: Number(data.paidAmount ?? 0), status: 'active' };
  } };
const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/** The membership that covers a visit on `date`, if any. */
export function membershipOn(ctx: HookCtx, customerId: string, date: string): RecordRow | undefined {
  return ctx.find('membership', { customerId, status: 'active' }).find((m) => String(m.data.startDate) <= date && date <= String(m.data.endDate));
}
/** What a membership takes off what is left to pay on a visit. */
export const memberDiscount = (m: RecordRow | undefined, left: number) => (m ? Math.min(left, applyBasisPoints(left, Number(m.data.discountBp ?? 0))) : 0);

/* ---- segments and campaigns ---- */
export const customerSegment: EntityDef = { key: 'customerSegment', module: 'campaigns', labelEn: 'Customer segment', labelAr: 'شريحة عملاء', titleField: 'name', searchFields: ['name'],
  fields: { name: { type: 'string', required: true, unique: true, max: 120 }, visitedWithinDays: { type: 'int', min: 1, max: 3650 }, notVisitedForDays: { type: 'int', min: 1, max: 3650 },
    minVisits: { type: 'int', min: 0, max: 10000 }, minSpend: { type: 'money', min: 0 }, membership: { type: 'enum', values: ['any', 'members', 'non_members'], default: 'any' }, notes: { type: 'text', max: 500 } } };

export const campaign: EntityDef = { key: 'campaign', module: 'campaigns', labelEn: 'Campaign', labelAr: 'حملة', titleField: 'name', subtitleField: 'status', autoCode: 'CP-', noDelete: true, searchFields: ['name'],
  filterable: ['status', 'segmentId', 'channel'], defaultSort: { field: 'createdAt', dir: 'desc' }, flow: { draft: ['sent'] }, immutableWhen: { field: 'status', values: ['sent'] },
  fields: { name: { type: 'string', required: true, max: 120 }, segmentId: { type: 'ref', entity: 'customerSegment', required: true }, channel: { type: 'enum', values: ['whatsapp', 'sms', 'email'], default: 'whatsapp', required: true },
    message: { type: 'text', required: true, max: 600 }, couponCode: { type: 'string', max: 40 }, status: { type: 'enum', values: ['draft', 'sent'], default: 'draft' },
    sentCount: { type: 'int', readonly: true }, skippedCount: { type: 'int', readonly: true }, sentAt: { type: 'datetime', readonly: true } },
  beforeSave: (ctx, { data }) => {
    if (data.couponCode) { const code = String(data.couponCode).trim().toUpperCase(); if (!ctx.find('coupon', { code }).length) ctx.fail(400, 'COUPON_INVALID', 'This coupon is not valid'); return { ...data, couponCode: code }; }
    return data;
  },
  afterSave: (ctx, { record, previous }) => {
    if (record.data.status !== 'sent' || previous?.data.status === 'sent') return;
    const seg = ctx.get(String(record.data.segmentId))!; const ch = String(record.data.channel) as Channel; let sent = 0, skipped = 0;
    for (const c of segmentCustomers(ctx, seg)) {
      const to = ch === 'email' ? String(c.email ?? '') : String(c.phone ?? '');
      if (!to || c.acceptsMarketing === false) { skipped++; continue; }
      enqueue(ctx.db, ctx.tenantId, ch, to, 'campaign', { name: c.name, message: record.data.message, coupon: record.data.couponCode ?? '' }); sent++;
    }
    ctx.patch(record.id, { sentCount: sent, skippedCount: skipped, sentAt: ctx.now.toISOString() });
  } };

export interface SegmentRow { id: string; code: string | null; name: string; phone?: string; email?: string; acceptsMarketing?: boolean; visits: number; spend: number; lastVisit: string | null }
/** The customers a segment matches today: visits, spend and last visit come from completed bookings (one grouped query). */
export function segmentCustomers(ctx: HookCtx, seg: RecordRow): SegmentRow[] {
  const s = seg.data; const today = tenantLocalNow(ctx).date; const stats = new Map(customerVisitStats(ctx.db, ctx.tenantId).map((x) => [x.customerId, x]));
  const members = s.membership && s.membership !== 'any' ? new Set(ctx.find('membership', { status: 'active' }).filter((m) => String(m.data.endDate) >= today).map((m) => String(m.data.customerId))) : null;
  return ctx.find('customer', {}).map((c) => { const st = stats.get(c.id); return { id: c.id, code: c.code, name: String(c.data.name), phone: c.data.phone as string | undefined, email: c.data.email as string | undefined, acceptsMarketing: c.data.acceptsMarketing as boolean | undefined, visits: st?.visits ?? 0, spend: st?.spend ?? 0, lastVisit: st?.lastDate ?? null }; })
    .filter((c) => (!s.visitedWithinDays || (c.lastVisit !== null && c.lastVisit >= addDays(today, -Number(s.visitedWithinDays))))
      && (!s.notVisitedForDays || c.lastVisit === null || c.lastVisit < addDays(today, -Number(s.notVisitedForDays)))
      && (!s.minVisits || c.visits >= Number(s.minVisits)) && (!s.minSpend || c.spend >= Number(s.minSpend))
      && (!members || (s.membership === 'members' ? members.has(c.id) : !members.has(c.id))))
    .sort((a, b) => b.spend - a.spend || a.name.localeCompare(b.name));
}

/* ---- suppliers and purchase orders ---- */
export const supplier: EntityDef = { key: 'supplier', module: 'purchases', labelEn: 'Supplier', labelAr: 'مورد', titleField: 'name', subtitleField: 'phone', searchFields: ['name', 'phone', 'email'], filterable: ['active'],
  fields: { name: { type: 'string', required: true, unique: true, max: 160 }, phone: { type: 'phone' }, email: { type: 'email' }, address: { type: 'string', max: 300 }, notes: { type: 'text', max: 1000 }, active: { type: 'bool', default: true } } };

const PO_NEXT = { draft: ['ordered', 'cancelled'], ordered: ['received', 'cancelled'] };
/** A purchase from a supplier. Receiving it brings every line into stock (at the branch it was ordered for) and updates the product's average cost, once. */
export const purchaseOrder: EntityDef = { key: 'purchaseOrder', module: 'purchases', labelEn: 'Purchase order', labelAr: 'أمر شراء', titleField: '$code', subtitleField: 'supplierId', autoCode: 'PO-', noDelete: true,
  filterable: ['supplierId', 'status', 'branchId'], defaultSort: { field: 'createdAt', dir: 'desc' }, flow: PO_NEXT, immutableWhen: { field: 'status', values: ['received', 'cancelled'] },
  fields: { supplierId: { type: 'ref', entity: 'supplier', required: true }, branchId: { type: 'ref', entity: 'branch', essential: true }, expectedOn: { type: 'date' },
    lines: { type: 'lines', max: 50, required: true, fields: { productId: { type: 'ref', entity: 'product', required: true }, qty: { type: 'int', min: 1, max: 100000, required: true }, unitCost: { type: 'money', min: 0, required: true } } },
    total: { type: 'money', readonly: true }, status: { type: 'enum', values: ['draft', 'ordered', 'received', 'cancelled'], default: 'draft' }, receivedAt: { type: 'datetime', readonly: true }, notes: { type: 'text', max: 1000 } },
  beforeSave: (ctx, { action, data, existing }) => {
    const lines = (data.lines as { productId: string; qty: number; unitCost: number }[] | undefined) ?? [];
    if (!lines.length) ctx.fail(400, 'VALIDATION_ERROR', 'Add at least one item');
    if (action === 'update' && existing!.data.status !== 'draft' && JSON.stringify(lines) !== JSON.stringify(existing!.data.lines)) ctx.fail(409, 'IMMUTABLE', 'An ordered purchase cannot be changed; cancel it and make a new one');
    for (const l of lines) { const p = ctx.get(l.productId); if (!p || p.entityType !== 'product') ctx.fail(400, 'REFERENCE_NOT_FOUND', 'Unknown product'); }
    return { ...data, total: lines.reduce((a, l) => a + Number(l.qty) * Number(l.unitCost), 0) };
  },
  afterSave: (ctx, { record, previous }) => {
    if (record.data.status !== 'received' || previous?.data.status === 'received') return;
    for (const l of record.data.lines as { productId: string; qty: number; unitCost: number }[]) {
      const p = ctx.get(l.productId)!; const stock = Math.max(0, Number(p.data.stock ?? 0)); const cost = Number(p.data.cost ?? 0);
      ctx.patch(p.id, { cost: Math.round((stock * cost + Number(l.qty) * Number(l.unitCost)) / (stock + Number(l.qty))) }); // weighted average cost
      const mv = ctx.createFull('stockMovement', { productId: l.productId, type: 'in', qty: l.qty, ...(record.data.branchId ? { branchId: record.data.branchId } : {}), reason: `${record.code}` }); ctx.patch(mv.id, { purchaseOrderId: record.id });
    }
    ctx.patch(record.id, { receivedAt: ctx.now.toISOString() });
  } };

export const BOOKING_MORE_ENTITIES: EntityDef[] = [membershipPlan, membership, customerSegment, campaign, supplier, purchaseOrder];
