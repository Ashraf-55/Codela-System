import type { EntityDef, HookCtx, RecordRow } from '../framework';
import { post, cashCode } from '../shared/books';
import { receivedSoFar } from './automotive-ext';

/* Phase 5 (plan 7.3), batch 3: more than one supplier per part, supplier bills with partial payments, purchase returns,
   returns without an invoice (special permission), and the stock analytics behind the reorder suggestions. Additions only. */

type Qty = { partId: string; qty: number };
type PoLine = { partId: string; qty: number; unitCost: number };

/** The suppliers that can provide a part, each with its own code and last price. One of them can be marked as the preferred one. */
export const partSupplier: EntityDef = { key: 'partSupplier', module: 'partSuppliers', labelEn: 'Part supplier', labelAr: 'مورد للقطعة', titleField: '$code', subtitleField: 'supplierId', autoCode: 'PSU-', filterable: ['partId', 'supplierId'],
  fields: { partId: { type: 'ref', entity: 'sparePart', required: true }, supplierId: { type: 'ref', entity: 'supplier', required: true }, supplierSku: { type: 'string', max: 60 }, lastCost: { type: 'money', min: 0 }, leadDays: { type: 'int', min: 0, max: 365 }, preferred: { type: 'bool', default: false } },
  beforeSave: async (ctx, { data, existing }) => {
    const others = (await ctx.find('partSupplier', { partId: data.partId })).filter((x) => x.id !== existing?.id);
    if (others.some((x) => x.data.supplierId === data.supplierId)) ctx.fail(409, 'CONFLICT', 'This supplier is already listed for the part');
    if (data.preferred === true && others.some((x) => x.data.preferred === true)) ctx.fail(409, 'PREFERRED_EXISTS', 'This part already has a preferred supplier');
  } };

/* ------------------------------------------------------------------ supplier bills */
type BLine = { description: string; amount: number };
const receivedValue = async (ctx: HookCtx, po: RecordRow) => { const got = await receivedSoFar(ctx, po.id); return (po.data.lines as PoLine[]).reduce((a, l) => a + (got.get(l.partId) ?? 0) * l.unitCost, 0); };
/** A bill from a supplier. It can be tied to a purchase order, and then it cannot be for more than has actually been received. The total, what was paid, credited by returns, and what is left are worked out by the system; payments are never edited. */
export const supplierBill: EntityDef = { key: 'supplierBill', module: 'supplierBills', labelEn: 'Supplier bill', labelAr: 'فاتورة مورد', titleField: '$code', subtitleField: 'status', autoCode: 'SB-', noDelete: true, searchFields: ['billNo'], filterable: ['supplierId', 'status', 'purchaseOrderId', 'dueDate'], immutableWhen: { field: 'status', values: ['paid', 'void'] },
  fields: { supplierId: { type: 'ref', entity: 'supplier', required: true }, purchaseOrderId: { type: 'ref', entity: 'purchaseOrder' }, billNo: { type: 'string', required: true, max: 60 }, billDate: { type: 'date' }, dueDate: { type: 'date' },
    lines: { type: 'lines', required: true, max: 50, fields: { description: { type: 'string', required: true }, amount: { type: 'money', min: 1, required: true } } },
    status: { type: 'enum', values: ['unpaid', 'partial', 'paid', 'void'] }, total: { type: 'money', readonly: true }, paidAmount: { type: 'money', readonly: true }, creditedAmount: { type: 'money', readonly: true }, dueAmount: { type: 'money', readonly: true } },
  beforeSave: async (ctx, { action, data, existing }) => {
    if (action === 'create') {
      if ((await ctx.find('supplierBill', { supplierId: data.supplierId })).some((b) => String(b.data.billNo).toLowerCase() === String(data.billNo).toLowerCase() && b.data.status !== 'void')) ctx.fail(409, 'CONFLICT', 'This supplier bill number was already entered');
      const total = (data.lines as BLine[]).reduce((a, l) => a + Number(l.amount), 0);
      if (data.purchaseOrderId) {
        const po = (await ctx.get(String(data.purchaseOrderId)))!; if (po.data.supplierId !== data.supplierId) ctx.fail(400, 'VALIDATION_ERROR', 'The purchase order belongs to another supplier', 'purchaseOrderId');
        const billed = (await ctx.find('supplierBill', { purchaseOrderId: po.id })).filter((b) => b.data.status !== 'void').reduce((a, b) => a + Number(b.data.total), 0);
        if (billed + total > await receivedValue(ctx, po)) ctx.fail(409, 'BILL_EXCEEDS_RECEIVED', 'The bill is for more than the goods received on this order');
      }
      return { ...data, status: 'unpaid', total, paidAmount: 0, creditedAmount: 0, dueAmount: total };
    }
    const e = existing!.data, out: Record<string, unknown> = { ...e };
    if (JSON.stringify(data.lines ?? null) !== JSON.stringify(e.lines ?? null) || data.supplierId !== e.supplierId || data.purchaseOrderId !== e.purchaseOrderId || data.billNo !== e.billNo) ctx.fail(409, 'IMMUTABLE', 'The lines, supplier and number of a bill cannot change; void it and enter a new one');
    if ('dueDate' in data) out.dueDate = data.dueDate; if ('billDate' in data) out.billDate = data.billDate;
    if (data.status && data.status !== e.status) { if (data.status !== 'void') ctx.fail(409, 'INVALID_TRANSITION', `Cannot change bill from ${e.status} to ${data.status}`); if (Number(e.paidAmount) > 0 || Number(e.creditedAmount) > 0) ctx.fail(409, 'HAS_PAYMENTS', 'A bill with payments or credits cannot be voided'); out.status = 'void'; out.dueAmount = 0; }
    return out;
  } };
export const supplierBillPayment: EntityDef = { key: 'supplierBillPayment', module: 'supplierBills', labelEn: 'Supplier payment', labelAr: 'سداد مورد', titleField: '$code', subtitleField: 'method', autoCode: 'SBP-', noUpdate: true, noDelete: true, filterable: ['billId', 'method'],
  fields: { billId: { type: 'ref', entity: 'supplierBill', required: true }, amount: { type: 'money', min: 1, required: true }, method: { type: 'enum', values: ['cash', 'card', 'transfer', 'wallet'], required: true }, paidAt: { type: 'datetime' } },
  beforeSave: async (ctx, { data }) => {
    const b = (await ctx.get(String(data.billId)))!; if (b.data.status === 'void') ctx.fail(409, 'NOT_PAYABLE', 'This bill is void'); const due = Number(b.data.dueAmount ?? 0);
    if (due <= 0) ctx.fail(409, 'NOT_PAYABLE', 'This bill has nothing outstanding'); if (Number(data.amount) > due) ctx.fail(409, 'OVERPAYMENT', `Only ${due} is outstanding`);
    return { ...data, paidAt: data.paidAt ?? ctx.now.toISOString() };
  },
  afterSave: async (ctx, { record }) => {
    const b = (await ctx.get(String(record.data.billId)))!; const paid = Number(b.data.paidAmount) + Number(record.data.amount), due = Number(b.data.dueAmount) - Number(record.data.amount);
    await ctx.patch(b.id, { paidAmount: paid, dueAmount: due, status: due === 0 ? 'paid' : 'partial' });
    await post(ctx, { memo: `supplier payment ${record.code}`, source: 'supplierPayment', refId: record.id, lines: [{ code: '2000', debit: Number(record.data.amount) }, { code: cashCode(record.data.method), credit: Number(record.data.amount) }] });
  } };

/** Goods sent back to a supplier: only what was received on the order and not yet returned. The stock goes out, the order's open bills are credited, and the books show less owed. */
export const purchaseReturn: EntityDef = { key: 'purchaseReturn', module: 'purchaseReturns', labelEn: 'Purchase return', labelAr: 'مرتجع شراء', titleField: '$code', subtitleField: 'purchaseOrderId', autoCode: 'PR-', noUpdate: true, noDelete: true, filterable: ['purchaseOrderId', 'branchId'],
  fields: { purchaseOrderId: { type: 'ref', entity: 'purchaseOrder', required: true }, branchId: { type: 'ref', entity: 'branch' }, reason: { type: 'string', required: true, max: 200 },
    lines: { type: 'lines', required: true, max: 100, fields: { partId: { type: 'ref', entity: 'sparePart', required: true }, qty: { type: 'int', min: 1, required: true } } }, creditAmount: { type: 'money', readonly: true } },
  beforeSave: async (ctx, { data }) => {
    const po = (await ctx.get(String(data.purchaseOrderId)))!; const got = await receivedSoFar(ctx, po.id); const back = new Map<string, number>();
    for (const r of await ctx.find('purchaseReturn', { purchaseOrderId: po.id })) for (const l of r.data.lines as Qty[]) back.set(l.partId, (back.get(l.partId) ?? 0) + Number(l.qty));
    const seen = new Set<string>(); let value = 0;
    for (const l of data.lines as Qty[]) {
      const ord = (po.data.lines as PoLine[]).find((x) => x.partId === l.partId); if (!ord) ctx.fail(409, 'NOT_ORDERED', 'This part is not on the purchase order');
      if (seen.has(l.partId)) ctx.fail(400, 'VALIDATION_ERROR', 'Each part can appear once in a return', 'lines'); seen.add(l.partId);
      const can = (got.get(l.partId) ?? 0) - (back.get(l.partId) ?? 0); if (l.qty > can) ctx.fail(409, 'RETURN_TOO_MANY', `Only ${can} can still be returned`);
      value += l.qty * ord!.unitCost;
    }
    return { ...data, creditAmount: value };
  },
  afterSave: async (ctx, { record }) => {
    for (const l of record.data.lines as Qty[]) await ctx.createFull('partMovement', { partId: l.partId, type: 'out', qty: l.qty, reason: `purchase return ${record.code}`, ...(record.data.branchId ? { branchId: record.data.branchId } : {}) });
    let left = Number(record.data.creditAmount);
    for (const b of (await ctx.find('supplierBill', { purchaseOrderId: record.data.purchaseOrderId })).sort((x, y) => x.createdAt.localeCompare(y.createdAt))) {
      if (left <= 0) break; const due = Number(b.data.dueAmount ?? 0); if (b.data.status === 'void' || due <= 0) continue; const c = Math.min(due, left); left -= c;
      await ctx.patch(b.id, { creditedAmount: Number(b.data.creditedAmount ?? 0) + c, dueAmount: due - c, status: due - c === 0 ? 'paid' : b.data.status });
    }
    await post(ctx, { memo: `purchase return ${record.code}`, source: 'purchaseReturn', refId: record.id, lines: [{ code: '2000', debit: Number(record.data.creditAmount) }, { code: '1200', credit: Number(record.data.creditAmount) }] });
  } };

/** A customer returns a part with no invoice. Only people with the special "blind returns" permission can record it; the refund is the amount they enter and the part goes back on the shelf or is written off. */
export const blindReturn: EntityDef = { key: 'blindReturn', module: 'blindReturns', labelEn: 'Return without invoice', labelAr: 'مرتجع بلا فاتورة', titleField: '$code', subtitleField: 'condition', autoCode: 'BR-', noUpdate: true, noDelete: true, filterable: ['condition', 'branchId', 'customerId'],
  fields: { customerId: { type: 'ref', entity: 'customer' }, branchId: { type: 'ref', entity: 'branch' }, condition: { type: 'enum', values: ['restock', 'damaged'], default: 'restock' }, method: { type: 'enum', values: ['cash', 'card', 'transfer', 'wallet'], default: 'cash' }, reason: { type: 'string', required: true, max: 200 },
    lines: { type: 'lines', required: true, max: 50, fields: { partId: { type: 'ref', entity: 'sparePart', required: true }, qty: { type: 'int', min: 1, required: true }, unitPrice: { type: 'money', min: 1, required: true } } },
    refundAmount: { type: 'money', readonly: true }, lossCost: { type: 'money', readonly: true } },
  beforeSave: async (ctx, { data }) => {
    const lines = data.lines as (Qty & { unitPrice: number })[]; let refund = 0, cost = 0;
    for (const l of lines) { const p = await ctx.get(l.partId); if (!p || p.entityType !== 'sparePart') ctx.fail(400, 'REFERENCE_NOT_FOUND', 'Unknown part'); refund += l.qty * l.unitPrice; cost += l.qty * Number(p!.data.cost ?? 0); }
    return { ...data, refundAmount: refund, lossCost: data.condition === 'damaged' ? cost : 0 };
  },
  afterSave: async (ctx, { record }) => {
    const d = record.data; const refund = Number(d.refundAmount); let cost = 0; for (const l of d.lines as Qty[]) cost += l.qty * Number((await ctx.get(l.partId))!.data.cost ?? 0);
    if (d.condition === 'restock') for (const l of d.lines as Qty[]) await ctx.createFull('partMovement', { partId: l.partId, type: 'return', qty: l.qty, reason: `blind return ${record.code}`, ...(d.branchId ? { branchId: d.branchId } : {}) });
    await post(ctx, { memo: `return without invoice ${record.code}`, source: 'blindReturn', refId: record.id, lines: [{ code: '4100', debit: refund }, { code: cashCode(d.method), credit: refund },
      ...(d.condition === 'restock' ? [{ code: '1200', debit: cost }, { code: '5000', credit: cost }] : [{ code: '5100', debit: cost }, { code: '5000', credit: cost }])] });
  } };

/* ------------------------------------------------------------------ analytics */
type SaleItem = { partId: string; qty: number; unitPrice: number; unitCost: number };
/** What sold, what is slow, what to reorder, and how branches compare, over the last `days` days. A part is flagged when it is at its reorder level or will run out within the supplier's lead time plus a week; the suggested quantity covers the lead time plus two weeks of sales. */
export function stockAnalytics(parts: RecordRow[], sales: RecordRow[], days: number, now: Date, leadDaysOf: (partId: string) => number) {
  const cutoff = new Date(now.getTime() - days * 86_400_000).toISOString(); const sold = new Map<string, { qty: number; revenue: number; cost: number }>(); const branches = new Map<string, { sales: number; revenue: number }>();
  for (const s of sales) {
    if (String(s.data.soldAt) < cutoff) continue; const b = String(s.data.branchId ?? ''); const x = branches.get(b) ?? { sales: 0, revenue: 0 }; x.sales += 1; x.revenue += Number(s.data.total); branches.set(b, x);
    for (const i of (s.data.items as SaleItem[]) ?? []) { const y = sold.get(i.partId) ?? { qty: 0, revenue: 0, cost: 0 }; y.qty += i.qty; y.revenue += i.qty * i.unitPrice; y.cost += i.qty * i.unitCost; sold.set(i.partId, y); }
  }
  const rows = parts.filter((p) => p.data.active !== false).map((p) => {
    const s = sold.get(p.id) ?? { qty: 0, revenue: 0, cost: 0 }; const stock = Number(p.data.stock ?? 0), daily = s.qty / days, cover = daily > 0 ? stock / daily : null; const lead = leadDaysOf(p.id);
    const need = Math.ceil(daily * (lead + 14)), reorder = Number(p.data.reorderLevel ?? 0); const low = stock <= reorder || (cover !== null && cover < lead + 7);
    const avgStockCost = Math.max(1, stock * Number(p.data.cost ?? 0));
    return { partId: p.id, sku: p.data.sku, name: p.data.name, stock, sold: s.qty, revenue: s.revenue, cost: s.cost, margin: s.revenue - s.cost, marginBp: s.revenue > 0 ? Math.round(((s.revenue - s.cost) * 10000) / s.revenue) : null,
      dailyRate: Math.round(daily * 100) / 100, daysOfCover: cover === null ? null : Math.round(cover), turnover: Math.round((s.cost / avgStockCost) * 100) / 100, suggestedReorderQty: low ? Math.max(0, need - stock, reorder - stock) : 0, movement: 'normal' as 'fast' | 'normal' | 'slow' | 'dead' };
  });
  const movers = rows.filter((r) => r.sold > 0).sort((a, b) => b.sold - a.sold); const top = Math.max(1, Math.ceil(movers.length * 0.2));
  movers.slice(0, top).forEach((r) => { r.movement = 'fast'; }); for (const r of rows) { if (r.sold === 0 && r.stock > 0) r.movement = 'dead'; else if (r.sold > 0 && r.movement !== 'fast' && r.sold <= Math.max(1, Math.floor(days / 30))) r.movement = 'slow'; }
  return { days, parts: rows.sort((a, b) => b.sold - a.sold).slice(0, 500), branches: [...branches].map(([branchId, v]) => ({ branchId: branchId || null, ...v })), reorder: rows.filter((r) => r.suggestedReorderQty > 0).length, dead: rows.filter((r) => r.movement === 'dead').length };
}

export const AUTOMOTIVE_EXT2_ENTITIES: EntityDef[] = [partSupplier, supplierBill, supplierBillPayment, purchaseReturn, blindReturn];
