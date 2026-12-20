import { applyBasisPoints, fromMinor } from '@codela/shared';
import { users, getOne } from '@codela/db';
import { eq } from 'drizzle-orm';
import { tenantArabic, tenantCurrency, type EntityDef, type HookCtx, type RecordRow } from '../framework';
import { teamNotice } from './fleet-incidents';

/*
 * One finance cycle (plan 14.3 "الدورة المالية الواحدة"):
 *   1. a shipment that ends (delivered or returned) bills its own fees to the sender: one issued invoice, no typing;
 *   2. the driver hands over the cash he collected: the counted amount against what the system expects; a difference opens a finance incident;
 *   3. the merchant's settlement = the handed-over cash of his shipments − his open shipping fees − the fees of his returns;
 *      prepared → reviewed by the accountant → approved by management → paid; the one who prepares it never reviews or approves it;
 *   4. a paid settlement is never edited: a reversing settlement (its own review and approval) undoes it and frees its cash for a new one.
 */

const due = (inv: RecordRow) => Number(inv.data.total) - Number(inv.data.paidAmount ?? 0);
const OPEN_INV = ['issued', 'partially_paid'];
const userName = async (ctx: HookCtx) => (ctx.userId ? (await getOne(ctx.db.select({ n: users.name }).from(users).where(eq(users.id, ctx.userId))))?.n : undefined) ?? '';

export function invoiceTotals(ctx: HookCtx, data: Record<string, unknown>) {
  const lines = (data.lines as { qty?: number; unitPrice: number }[]) ?? []; const subtotal = lines.reduce((a, l) => a + (l.qty ?? 1) * l.unitPrice, 0);
  const discount = Number(data.discount ?? 0); if (discount > subtotal) ctx.fail(400, 'VALIDATION_ERROR', 'discount cannot exceed the subtotal', 'discount');
  const tax = applyBasisPoints(subtotal - discount, Number(data.taxBp ?? 0));
  return { ...data, subtotal, tax, total: subtotal - discount + tax };
}
/** Moves an invoice's paid amount by one payment (a negative amount is a reversing entry). */
async function applyPaid(ctx: HookCtx, invoiceId: string, amount: number) {
  const inv = (await ctx.get(invoiceId))!; const paid = Number(inv.data.paidAmount ?? 0) + amount;
  await ctx.patch(inv.id, { paidAmount: paid, status: paid >= Number(inv.data.total) ? 'paid' : paid > 0 ? 'partially_paid' : 'issued' });
}
/** A payment the system writes itself (settlements and their reversals). */
const book = async (ctx: HookCtx, invoiceId: string, amount: number, reference: string) => {
  await ctx.create('payment', { invoiceId, amount, method: 'settlement', reference, paidAt: ctx.now.toISOString() }); await applyPaid(ctx, invoiceId, amount);
};

/** Step 1: the shipment's own invoice (shipping fee, plus the cash-on-delivery fee when the cash was collected). One per shipment. */
export async function invoiceShipment(ctx: HookCtx, s: RecordRow) {
  if ((await ctx.find('invoice', { shipmentId: s.id })).some((i) => i.data.status !== 'cancelled')) return; // already billed by hand
  const ar = await tenantArabic(ctx); const d = s.data;
  const lines = [{ desc: ar ? `رسوم شحن ${s.code}` : `Shipping ${s.code}`, qty: 1, unitPrice: Number(d.fee ?? 0) }];
  if (d.status === 'delivered' && Number(d.codFee) > 0) lines.push({ desc: ar ? 'عمولة التحصيل عند الاستلام' : 'Cash-on-delivery fee', qty: 1, unitPrice: Number(d.codFee) });
  if (!lines.some((l) => l.unitPrice > 0)) return;
  await ctx.create('invoice', { ...invoiceTotals(ctx, { customerId: d.senderId, shipmentId: s.id, lines, discount: 0, taxBp: 0 }), status: 'issued', paidAmount: 0 });
}

export const cashCollection: EntityDef = { key: 'cashCollection', module: 'collections', labelEn: 'Cash collection', labelAr: 'تحصيل نقدي', titleField: '$code', subtitleField: 'status', autoCode: 'CC-', noCreate: true, noDelete: true,
  filterable: ['status', 'driverId', 'senderId', 'handoverId', 'settlementId'],
  immutableWhen: { field: 'status', values: ['settled'] },
  fields: { shipmentId: { type: 'ref', entity: 'shipment', readonly: true, unique: true }, driverId: { type: 'ref', entity: 'driver', readonly: true }, senderId: { type: 'ref', entity: 'customer', readonly: true }, amount: { type: 'money', readonly: true },
    status: { type: 'enum', values: ['collected', 'settled'], default: 'collected' }, collectedAt: { type: 'datetime', readonly: true }, settledAt: { type: 'datetime', readonly: true },
    handoverId: { type: 'ref', entity: 'cashHandover', readonly: true }, settlementId: { type: 'ref', entity: 'merchantSettlement', readonly: true } },
  beforeSave: (ctx, { data, existing }) => { if (data.status !== existing!.data.status) ctx.fail(409, 'HANDOVER_ONLY', 'Cash is settled by recording the driver handover'); return existing!.data; } };

/** Step 2: the driver hands over all the cash he holds. Recorded once, never edited; a difference becomes a finance incident. */
export const cashHandover: EntityDef = { key: 'cashHandover', module: 'collections', labelEn: 'Cash handover', labelAr: 'تسليم عهدة', titleField: '$code', subtitleField: 'status', autoCode: 'HO-', noUpdate: true, noDelete: true, filterable: ['driverId', 'status'],
  fields: { driverId: { type: 'ref', entity: 'driver', required: true }, countedAmount: { type: 'money', min: 0, required: true }, receiptNo: { type: 'string', max: 40 }, note: { type: 'text' },
    expectedAmount: { type: 'money', readonly: true }, difference: { type: 'money', readonly: true }, collections: { type: 'int', readonly: true },
    status: { type: 'enum', values: ['matched', 'mismatch'], readonly: true }, incidentId: { type: 'ref', entity: 'incident', readonly: true } },
  beforeSave: async (ctx, { data }) => {
    const rows = await ctx.find('cashCollection', { driverId: data.driverId, status: 'collected' });
    if (!rows.length) ctx.fail(409, 'NOTHING_TO_HAND_OVER', 'This driver has no collected cash to hand over');
    const expected = rows.reduce((a, r) => a + Number(r.data.amount), 0); const diff = Number(data.countedAmount) - expected;
    return { ...data, expectedAmount: expected, difference: diff, collections: rows.length, status: diff ? 'mismatch' : 'matched' };
  },
  afterSave: async (ctx, { record }) => {
    const d = record.data; const at = ctx.now.toISOString();
    for (const r of await ctx.find('cashCollection', { driverId: d.driverId, status: 'collected' })) await ctx.patch(r.id, { status: 'settled', settledAt: at, handoverId: record.id });
    if (!Number(d.difference)) return;
    const ar = await tenantArabic(ctx); const cur = await tenantCurrency(ctx); const money = (n: number) => fromMinor(Math.round(n), cur); const who = String((await ctx.get(String(d.driverId)))?.data.name ?? '');
    const text = ar ? `فرق في عهدة ${who} (${record.code}): المتوقع ${money(Number(d.expectedAmount))} والمستلم ${money(Number(d.countedAmount))}` : `Cash difference for ${who} (${record.code}): expected ${money(Number(d.expectedAmount))}, received ${money(Number(d.countedAmount))}`;
    const inc = await ctx.createFull('incident', { type: 'cod_mismatch', description: text, amount: Math.abs(Number(d.difference)) });
    await ctx.patch(inc.id, { source: 'auto', driverId: d.driverId }); await ctx.patch(record.id, { incidentId: inc.id });
  } };

/** Customer invoices (shipping charges). Totals are server-side; issued invoices only accept payments or an unpaid cancellation. */
export const invoice: EntityDef = { key: 'invoice', module: 'invoices', labelEn: 'Invoice', labelAr: 'فاتورة', titleField: '$code', subtitleField: 'status', autoCode: 'INV-', noDelete: true, filterable: ['status', 'customerId', 'shipmentId'],
  immutableWhen: { field: 'status', values: ['paid', 'cancelled'] },
  fields: { customerId: { type: 'ref', entity: 'customer', required: true }, shipmentId: { type: 'ref', entity: 'shipment' }, notes: { type: 'text' },
    lines: { type: 'lines', required: true, max: 100, fields: { desc: { type: 'string', required: true }, qty: { type: 'int', min: 1, default: 1 }, unitPrice: { type: 'money', required: true } } },
    discount: { type: 'money', default: 0 }, taxBp: { type: 'int', min: 0, max: 10000, default: 0 }, status: { type: 'enum', values: ['draft', 'issued', 'partially_paid', 'paid', 'cancelled'], default: 'draft' },
    subtotal: { type: 'money', readonly: true }, tax: { type: 'money', readonly: true }, total: { type: 'money', readonly: true }, paidAmount: { type: 'money', readonly: true } },
  beforeSave: (ctx, { action, data, existing }) => {
    if (action === 'create') return { ...invoiceTotals(ctx, data), status: 'draft', paidAmount: 0 };
    const prev = String(existing!.data.status), next = String(data.status);
    if (prev !== 'draft') {
      const changed = Object.keys(data).filter((k) => JSON.stringify(data[k]) !== JSON.stringify(existing!.data[k]));
      if (changed.some((k) => k !== 'status') || (next !== prev && !(next === 'cancelled' && Number(existing!.data.paidAmount) === 0))) ctx.fail(409, 'IMMUTABLE', 'Issued invoices can only be cancelled (when unpaid)');
    } else if (!['draft', 'issued', 'cancelled'].includes(next)) ctx.fail(409, 'INVALID_TRANSITION', 'A draft invoice can only be issued or cancelled');
    return { ...invoiceTotals(ctx, data), paidAmount: existing!.data.paidAmount };
  } };
export const payment: EntityDef = { key: 'payment', module: 'payments', labelEn: 'Payment', labelAr: 'دفعة', titleField: '$code', subtitleField: 'method', autoCode: 'PAY-', noUpdate: true, noDelete: true, filterable: ['invoiceId', 'method'],
  fields: { invoiceId: { type: 'ref', entity: 'invoice', required: true }, amount: { type: 'money', min: 1, required: true }, method: { type: 'enum', values: ['cash', 'card', 'transfer', 'instapay', 'vodafone_cash', 'settlement'], required: true }, reference: { type: 'string', max: 80 }, paidAt: { type: 'datetime' } },
  beforeSave: async (ctx, { data }) => {
    if (data.method === 'settlement') ctx.fail(409, 'SETTLEMENT_ONLY', "Deductions from a merchant's cash are recorded by a merchant settlement");
    const inv = (await ctx.get(String(data.invoiceId)))!;
    if (!OPEN_INV.includes(String(inv.data.status))) ctx.fail(409, 'INVOICE_NOT_PAYABLE', 'Payments can only be recorded on issued invoices');
    if (Number(data.amount) > due(inv)) ctx.fail(409, 'OVERPAYMENT', 'Payment exceeds the outstanding balance');
    return { ...data, paidAt: data.paidAt ?? ctx.now.toISOString() };
  },
  afterSave: async (ctx, { record }) => await applyPaid(ctx, String(record.data.invoiceId), Number(record.data.amount)) };

/** Step 3: the merchant settlement and its four-eyes flow. */
const MS_FLOW: Record<string, string[]> = { draft: ['reviewed', 'rejected', 'cancelled'], reviewed: ['approved', 'rejected'], approved: ['paid', 'rejected'] };
const MS_OPEN = ['draft', 'reviewed', 'approved'];
type Item = { kind: string; shipmentId?: string | null; invoiceId?: string | null; amount: number };
export const merchantSettlement: EntityDef = { key: 'merchantSettlement', module: 'settlements', labelEn: 'Merchant settlement', labelAr: 'تسوية تاجر', titleField: '$code', subtitleField: 'status', autoCode: 'MS-', noDelete: true,
  filterable: ['status', 'customerId', 'reversalOf'],
  immutableWhen: { field: 'status', values: ['paid', 'reversed', 'rejected', 'cancelled'] },
  approvals: { field: 'status', values: ['approved'] }, flow: MS_FLOW,
  fields: { customerId: { type: 'ref', entity: 'customer', required: true }, status: { type: 'enum', values: ['draft', 'reviewed', 'approved', 'paid', 'reversed', 'rejected', 'cancelled'], default: 'draft' },
    method: { type: 'enum', values: ['transfer', 'instapay', 'vodafone_cash', 'cash'], default: 'transfer' }, reference: { type: 'string', max: 80 }, note: { type: 'text' },
    reversalOf: { type: 'ref', entity: 'merchantSettlement', hidden: true }, // set by the "reverse" button of a paid settlement
    codTotal: { type: 'money', readonly: true }, feesTotal: { type: 'money', readonly: true }, returnsTotal: { type: 'money', readonly: true }, payable: { type: 'money', readonly: true },
    items: { type: 'lines', readonly: true, fields: { kind: { type: 'enum', values: ['cod', 'fees', 'returns'] }, shipmentId: { type: 'ref', entity: 'shipment' }, invoiceId: { type: 'ref', entity: 'invoice' }, amount: { type: 'money' } } },
    preparedBy: { type: 'string', readonly: true }, reviewedBy: { type: 'string', readonly: true }, approvedBy: { type: 'string', readonly: true }, paidBy: { type: 'string', readonly: true },
    reviewedAt: { type: 'datetime', readonly: true }, approvedAt: { type: 'datetime', readonly: true }, paidAt: { type: 'datetime', readonly: true }, reversedBy: { type: 'ref', entity: 'merchantSettlement', readonly: true } },
  beforeSave: async (ctx, { action, data, existing }) => {
    const me = { id: ctx.userId, name: await userName(ctx) };
    if (action === 'create') {
      const base = { ...data, status: 'draft', preparedBy: me.name, preparedById: me.id };
      if (data.reversalOf) {
        const o = await ctx.get(String(data.reversalOf));
        if (!o || o.entityType !== 'merchantSettlement' || o.data.status !== 'paid' || o.data.reversalOf) ctx.fail(409, 'NOT_REVERSIBLE', 'Only a paid settlement can be reversed');
        if ((await ctx.find('merchantSettlement', { customerId: o!.data.customerId })).some((r) => MS_OPEN.includes(String(r.data.status)))) ctx.fail(409, 'SETTLEMENT_OPEN', 'This merchant already has a settlement in progress');
        const neg = (k: string) => -Number(o!.data[k] ?? 0);
        return { ...base, customerId: o!.data.customerId, items: o!.data.items, codTotal: neg('codTotal'), feesTotal: neg('feesTotal'), returnsTotal: neg('returnsTotal'), payable: neg('payable'), method: o!.data.method };
      }
      if ((await ctx.find('merchantSettlement', { customerId: data.customerId })).some((r) => MS_OPEN.includes(String(r.data.status)))) ctx.fail(409, 'SETTLEMENT_OPEN', 'This merchant already has a settlement in progress');
      const cash = (await ctx.find('cashCollection', { senderId: data.customerId, status: 'settled' })).filter((c) => !c.data.settlementId);
      if (!cash.length) ctx.fail(409, 'NOTHING_TO_SETTLE', 'This merchant has no handed-over cash to settle');
      const items: Item[] = cash.map((c) => ({ kind: 'cod', shipmentId: String(c.data.shipmentId), invoiceId: null, amount: Number(c.data.amount) }));
      let left = items.reduce((a, i) => a + i.amount, 0); const codTotal = left;
      // the open fees, oldest first, as far as the cash covers them (what is not covered stays on its invoice)
      for (const inv of (await ctx.find('invoice', { customerId: data.customerId })).filter((i) => OPEN_INV.includes(String(i.data.status))).sort((a, b) => a.createdAt.localeCompare(b.createdAt))) {
        const take = Math.min(due(inv), left); if (take <= 0) break; left -= take;
        const s = inv.data.shipmentId ? await ctx.get(String(inv.data.shipmentId)) : undefined;
        items.push({ kind: s?.data.status === 'returned' ? 'returns' : 'fees', shipmentId: s?.id ?? null, invoiceId: inv.id, amount: take });
      }
      const sum = (k: string) => items.filter((i) => i.kind === k).reduce((a, i) => a + i.amount, 0);
      return { ...base, items, codTotal, feesTotal: sum('fees'), returnsTotal: sum('returns'), payable: left };
    }
    const e = existing!.data; const out: Record<string, unknown> = { ...e }; for (const k of ['status', 'method', 'reference', 'note']) if (k in data) out[k] = data[k];
    const prev = String(e.status), next = String(out.status);
    if (next !== prev) {
      if (!MS_FLOW[prev]?.includes(next)) ctx.fail(409, 'INVALID_TRANSITION', `Cannot change settlement from ${prev} to ${next}`);
      if (next === 'reviewed') { if (e.preparedById === me.id) ctx.fail(409, 'SAME_PERSON', 'The person who prepared a settlement cannot review it'); Object.assign(out, { reviewedBy: me.name, reviewedById: me.id, reviewedAt: ctx.now.toISOString() }); }
      if (next === 'approved') { if (e.preparedById === me.id) ctx.fail(409, 'SAME_PERSON', 'The person who prepared a settlement cannot approve it'); Object.assign(out, { approvedBy: me.name, approvedById: me.id, approvedAt: ctx.now.toISOString() }); }
      if (next === 'paid') {
        if (!e.reversalOf) for (const i of (e.items as Item[]) ?? []) if (i.invoiceId && (!OPEN_INV.includes(String((await ctx.get(i.invoiceId))?.data.status)) || due((await ctx.get(i.invoiceId))!) < i.amount)) ctx.fail(409, 'INVOICE_CHANGED', 'An invoice in this settlement changed after it was prepared: reject it and prepare a new one');
        Object.assign(out, { paidBy: me.name, paidAt: ctx.now.toISOString() });
      }
    }
    return out;
  },
  afterSave: async (ctx, { action, record, previous }) => {
    const d = record.data; const items = (d.items as Item[]) ?? [];
    const release = async (from: string) => { for (const c of await ctx.find('cashCollection', { settlementId: from })) await ctx.patch(c.id, { settlementId: null }); };
    if (action === 'create') { if (!d.reversalOf) for (const i of items) if (i.kind === 'cod') { const c = (await ctx.find('cashCollection', { shipmentId: i.shipmentId }))[0]; if (c) await ctx.patch(c.id, { settlementId: record.id }); } return; }
    if (d.status === previous!.data.status) return;
    if ((d.status === 'rejected' || d.status === 'cancelled') && !d.reversalOf) await release(record.id);
    if (d.status === 'approved') await teamNotice(ctx, 'settlement', `تسوية جاهزة للصرف ${record.code} / Settlement ready to pay ${record.code}`);
    if (d.status !== 'paid') return;
    const ref = String(record.code); const sign = d.reversalOf ? -1 : 1;
    for (const i of items) if (i.invoiceId) await book(ctx, i.invoiceId, sign * i.amount, ref);
    if (d.reversalOf) { await release(String(d.reversalOf)); await ctx.patch(String(d.reversalOf), { status: 'reversed', reversedBy: record.id }); }
  } };
