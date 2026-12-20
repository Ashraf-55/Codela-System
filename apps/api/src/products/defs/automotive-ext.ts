import { applyBasisPoints } from '@codela/shared';
import type { EntityDef, HookCtx } from '../framework';
import { cashCode, post } from '../shared/books';
import { mapSeq, reduceSeq, everySeq } from '../../async-seq';
import { ledgerSum } from '../shared/stock';

/* Phase 5 (plan 7.3), batch 1: parts catalog (barcodes, OEM, wholesale), car models and fitment, point of sale with
   returns and credit sales, weighted-average part cost. Additions only; the workshop, work orders and warranty are untouched. */

/** Weighted-average cost after receiving `qty` more at `unitCost`. A negative or empty stock does not drag the average. */
export async function weightedPartCost(ctx: HookCtx, partId: string, qty: number, unitCost: number): Promise<number> {
  const p = (await ctx.get(partId))!; const have = Math.max(0, Number(p.data.stock ?? 0)); const cur = Number(p.data.cost ?? 0);
  return have + qty <= 0 ? unitCost : Math.round((have * cur + qty * unitCost) / (have + qty));
}


/* ------------------------------------------------------------------ branch warehouses, transfers, counts, partial receipts */
/** Stock a branch holds. Parts moved with no branch stay "unassigned" (the whole shop), so shops that never use branches keep working exactly as before. */
export const branchBalance = async (ctx: HookCtx, partId: string, branchId: string) => await ledgerSum(ctx, 'partBranchLedger', { partId, branchId });
type TLine = { partId: string; qty: number };
const transfersOf = async (ctx: HookCtx, status: string) => await ctx.find('partTransfer', { status });
/** Promised to a transfer that has been approved but not shipped yet: still on the shelf, but not for sale. */
export const reservedAt = async (ctx: HookCtx, partId: string, branchId: string) => (await transfersOf(ctx, 'approved')).filter((t) => t.data.fromBranchId === branchId).reduce((a, t) => a + ((t.data.lines as TLine[]).find((l) => l.partId === partId)?.qty ?? 0), 0);
/** On a truck between two branches: owned by the shop, but in neither branch. */
export const receivedQtyOf = async (ctx: HookCtx, transferId: string, partId: string) => (await ctx.find('transferReceipt', { transferId })).reduce((a, r) => a + ((r.data.lines as TLine[]).find((l) => l.partId === partId)?.qty ?? 0), 0);
export const inTransitQty = async (ctx: HookCtx, partId: string) => await reduceSeq([...await transfersOf(ctx, 'in_transit'), ...await transfersOf(ctx, 'partially_received')], async (a, t) => a + Math.max(0, ((t.data.lines as TLine[]).find((l) => l.partId === partId)?.qty ?? 0) - await receivedQtyOf(ctx, t.id, partId)), 0);
/** What a branch can actually sell or send now. */
export const availableAt = async (ctx: HookCtx, partId: string, branchId: string) => await branchBalance(ctx, partId, branchId) - await reservedAt(ctx, partId, branchId);
/** Stock not assigned to any branch (and not in transit). */
export const unassignedQty = async (ctx: HookCtx, partId: string) => Number((await ctx.get(partId))?.data.stock ?? 0) - await ledgerSum(ctx, 'partBranchLedger', { partId }) - await inTransitQty(ctx, partId);
/** How much of a part a sale or movement may take: from one branch, or from the unassigned stock. */
export const sellableQty = async (ctx: HookCtx, partId: string, branchId?: string) => (branchId ? await availableAt(ctx, partId, branchId) : await unassignedQty(ctx, partId));
export async function ledgerRow(ctx: HookCtx, partId: string, branchId: string, delta: number, kind: string, refId: string) { await ctx.create('partBranchLedger', { partId, branchId, delta, kind, refId, at: ctx.now.toISOString() }); }

/** One row per change of a branch's stock. Never edited: the balance is the sum. */
export const partBranchLedger: EntityDef = { key: 'partBranchLedger', module: 'partStock', labelEn: 'Branch stock ledger', labelAr: 'دفتر مخزون الفرع', titleField: '$code', subtitleField: 'kind', autoCode: 'PBL-', noCreate: true, noUpdate: true, noDelete: true, filterable: ['partId', 'branchId', 'kind'],
  fields: { partId: { type: 'ref', entity: 'sparePart', readonly: true }, branchId: { type: 'ref', entity: 'branch', readonly: true }, delta: { type: 'int', readonly: true }, kind: { type: 'string', readonly: true }, refId: { type: 'string', readonly: true }, at: { type: 'datetime', readonly: true } } };

const T_NEXT: Record<string, string[]> = { requested: ['reviewed', 'approved', 'rejected', 'cancelled'], reviewed: ['approved', 'rejected', 'cancelled'], approved: ['in_transit', 'cancelled'], in_transit: ['received', 'cancelled'], partially_received: ['received', 'cancelled'] };
/** A transfer between two branches: requested -> approved (the quantity is held) -> in transit (it leaves the source) -> received (it joins the target). Cancelling in transit sends it back to the source. Lines are fixed once requested. */
export const partTransfer: EntityDef = { key: 'partTransfer', module: 'partTransfers', labelEn: 'Branch transfer', labelAr: 'تحويل بين الفروع', titleField: '$code', subtitleField: 'status', autoCode: 'PT-', noDelete: true, filterable: ['status', 'fromBranchId', 'toBranchId'], immutableWhen: { field: 'status', values: ['received', 'rejected', 'cancelled'] },
  approvals: { field: 'status', values: ['approved', 'rejected'] }, // approving or rejecting needs the module's "approve" permission; a reviewer (update) can only move it to "reviewed"
  fields: { requireReview: { type: 'bool', default: false }, reviewedAt: { type: 'datetime', readonly: true }, reviewedBy: { type: 'string', readonly: true }, fromBranchId: { type: 'ref', entity: 'branch', required: true }, toBranchId: { type: 'ref', entity: 'branch', required: true }, note: { type: 'string', max: 200 },
    lines: { type: 'lines', required: true, max: 100, fields: { partId: { type: 'ref', entity: 'sparePart', required: true }, qty: { type: 'int', min: 1, required: true } } },
    status: { type: 'enum', values: ['requested', 'reviewed', 'approved', 'in_transit', 'partially_received', 'received', 'rejected', 'cancelled'], default: 'requested' },
    requestedAt: { type: 'datetime', readonly: true }, approvedAt: { type: 'datetime', readonly: true }, shippedAt: { type: 'datetime', readonly: true }, receivedAt: { type: 'datetime', readonly: true } },
  beforeSave: async (ctx, { action, data, existing }) => {
    const check = async (d: Record<string, unknown>, selfId?: string) => {
      for (const l of d.lines as TLine[]) { const have = await availableAt(ctx, l.partId, String(d.fromBranchId)) + (selfId ? 0 : 0); if (l.qty > have) ctx.fail(409, 'INSUFFICIENT_STOCK', `Only ${have} in stock at the source branch`); }
    };
    if (action === 'create') {
      if (data.fromBranchId === data.toBranchId) ctx.fail(400, 'VALIDATION_ERROR', 'The source and target branches must differ', 'toBranchId');
      const seen = new Set<string>(); for (const l of data.lines as TLine[]) { if (seen.has(l.partId)) ctx.fail(400, 'VALIDATION_ERROR', 'Each part can appear once in a transfer', 'lines'); seen.add(l.partId); }
      await check(data); return { ...data, status: 'requested', requestedAt: ctx.now.toISOString() };
    }
    const e = existing!.data; const out: Record<string, unknown> = { ...e }; if ('note' in data) out.note = data.note;
    if (JSON.stringify(data.lines ?? null) !== JSON.stringify(e.lines ?? null) || data.fromBranchId !== e.fromBranchId || data.toBranchId !== e.toBranchId) ctx.fail(409, 'IMMUTABLE', 'The branches and lines of a transfer cannot be changed');
    const to = String(data.status); if (to !== e.status) {
      if (!(T_NEXT[String(e.status)] ?? []).includes(to)) ctx.fail(409, 'INVALID_TRANSITION', `Cannot change transfer from ${e.status} to ${to}`);
      if (to === 'approved' && e.requireReview === true && e.status !== 'reviewed') ctx.fail(409, 'REVIEW_REQUIRED', 'This transfer must be reviewed before it is approved');
      if (to === 'approved' && e.requireReview === true && e.reviewedBy === ctx.userId) ctx.fail(409, 'SAME_PERSON', 'The person who reviewed a transfer cannot also approve it');
      if (to === 'approved') await check(e); // the hold is only granted if the stock is there now
      if (to === 'reviewed') { out.reviewedAt = ctx.now.toISOString(); out.reviewedBy = ctx.userId; }
      out.status = to; if (to === 'approved') out.approvedAt = ctx.now.toISOString(); if (to === 'in_transit') out.shippedAt = ctx.now.toISOString(); if (to === 'received') out.receivedAt = ctx.now.toISOString();
    }
    return out;
  },
  afterSave: async (ctx, { action, record, previous }) => {
    if (action === 'create' || !previous || previous.data.status === record.data.status) return; const d = record.data, was = previous.data.status, lines = d.lines as TLine[];
    if (d.status === 'in_transit') for (const l of lines) await ledgerRow(ctx, l.partId, String(d.fromBranchId), -l.qty, 'transfer_out', record.id);
    // what already arrived through partial receipts is in the target; only the rest moves now
    const left = async (l: TLine) => l.qty - await receivedQtyOf(ctx, record.id, l.partId);
    if (d.status === 'received') for (const l of lines) if (await left(l) > 0) await ledgerRow(ctx, l.partId, String(d.toBranchId), await left(l), 'transfer_in', record.id);
    if (d.status === 'cancelled' && (was === 'in_transit' || was === 'partially_received')) for (const l of lines) if (await left(l) > 0) await ledgerRow(ctx, l.partId, String(d.fromBranchId), await left(l), 'transfer_return', record.id);
  } };

/** A (partial) receipt of a transfer that is on the road: the target branch takes in only what arrived; the rest stays in transit until it arrives or the transfer is cancelled (the rest then goes back to the source). */
export const transferReceipt: EntityDef = { key: 'transferReceipt', module: 'partTransfers', labelEn: 'Transfer receipt', labelAr: 'استلام تحويل', titleField: '$code', subtitleField: 'transferId', autoCode: 'TRR-', noUpdate: true, noDelete: true, filterable: ['transferId'],
  fields: { transferId: { type: 'ref', entity: 'partTransfer', required: true }, note: { type: 'string', max: 200 },
    lines: { type: 'lines', required: true, max: 100, fields: { partId: { type: 'ref', entity: 'sparePart', required: true }, qty: { type: 'int', min: 1, required: true } } } },
  beforeSave: async (ctx, { data }) => {
    const t = (await ctx.get(String(data.transferId)))!; if (!['in_transit', 'partially_received'].includes(String(t.data.status))) ctx.fail(409, 'INVALID_TRANSITION', `A ${String(t.data.status).replace('_', ' ')} transfer cannot be received`);
    const seen = new Set<string>();
    for (const l of data.lines as TLine[]) {
      const ord = (t.data.lines as TLine[]).find((x) => x.partId === l.partId); if (!ord) ctx.fail(409, 'NOT_ORDERED', 'This part is not in the transfer');
      if (seen.has(l.partId)) ctx.fail(400, 'VALIDATION_ERROR', 'Each part can appear once in a receipt', 'lines'); seen.add(l.partId);
      const left = ord!.qty - await receivedQtyOf(ctx, t.id, l.partId); if (l.qty > left) ctx.fail(409, 'RECEIVE_TOO_MANY', `Only ${left} are still on the road`);
    }
  },
  afterSave: async (ctx, { record }) => {
    const t = (await ctx.get(String(record.data.transferId)))!;
    for (const l of record.data.lines as TLine[]) await ledgerRow(ctx, l.partId, String(t.data.toBranchId), l.qty, 'transfer_in', record.id);
    const all = await everySeq((t.data.lines as TLine[]), async (x) => await receivedQtyOf(ctx, t.id, x.partId) >= x.qty);
    await ctx.patch(t.id, all ? { status: 'received', receivedAt: ctx.now.toISOString() } : { status: 'partially_received' });
  } };

/** A physical count of one part (the whole unassigned stock, or one branch). The difference is recorded as an adjustment, so the ledger always explains the stock. */
export const partCount: EntityDef = { key: 'partCount', module: 'partStock', labelEn: 'Part count', labelAr: 'جرد قطعة', titleField: '$code', subtitleField: 'variance', autoCode: 'PCN-', noUpdate: true, noDelete: true, filterable: ['partId', 'branchId'],
  fields: { partId: { type: 'ref', entity: 'sparePart', required: true }, branchId: { type: 'ref', entity: 'branch' }, countedQty: { type: 'int', min: 0, required: true }, note: { type: 'string', max: 200 },
    expectedQty: { type: 'int', readonly: true }, variance: { type: 'int', readonly: true }, unitCost: { type: 'money', readonly: true }, varianceCost: { type: 'money', readonly: true } },
  beforeSave: async (ctx, { data }) => {
    const p = (await ctx.get(String(data.partId)))!; const expected = data.branchId ? await branchBalance(ctx, p.id, String(data.branchId)) : await unassignedQty(ctx, p.id);
    const variance = Number(data.countedQty) - expected, unit = Number(p.data.cost ?? 0); return { ...data, expectedQty: expected, variance, unitCost: unit, varianceCost: variance * unit };
  },
  afterSave: async (ctx, { record }) => { const v = Number(record.data.variance); if (!v) return; const vc = Math.abs(Number(record.data.varianceCost)); await post(ctx, { memo: `count ${record.code}`, source: 'partCount', refId: record.id, lines: v > 0 ? [{ code: '1200', debit: vc }, { code: '5100', credit: vc }] : [{ code: '5100', debit: vc }, { code: '1200', credit: vc }] }); await ctx.createFull('partMovement', { partId: record.data.partId, type: v > 0 ? 'adjust_up' : 'adjust_down', qty: Math.abs(v), reason: `count ${record.code}`, ...(record.data.branchId ? { branchId: record.data.branchId } : {}) }); } };

type PoLine = { partId: string; qty: number; unitCost: number };
export const receivedSoFar = async (ctx: HookCtx, poId: string) => { const m = new Map<string, number>(); for (const r of await ctx.find('poReceipt', { purchaseOrderId: poId })) for (const l of r.data.lines as TLine[]) m.set(l.partId, (m.get(l.partId) ?? 0) + Number(l.qty)); return m; };
/** Goods received against a purchase order, whole or in part, optionally straight into a branch. It cannot take in more than was ordered; the order becomes "partially received" until everything has arrived. */
export const poReceipt: EntityDef = { key: 'poReceipt', module: 'purchasing', labelEn: 'Goods receipt', labelAr: 'استلام بضاعة', titleField: '$code', subtitleField: 'purchaseOrderId', autoCode: 'GRN-', noUpdate: true, noDelete: true, filterable: ['purchaseOrderId', 'branchId'],
  fields: { purchaseOrderId: { type: 'ref', entity: 'purchaseOrder', required: true }, branchId: { type: 'ref', entity: 'branch' }, note: { type: 'string', max: 200 },
    lines: { type: 'lines', required: true, max: 100, fields: { partId: { type: 'ref', entity: 'sparePart', required: true }, qty: { type: 'int', min: 1, required: true } } } },
  beforeSave: async (ctx, { data }) => {
    const po = (await ctx.get(String(data.purchaseOrderId)))!; if (!['draft', 'approved', 'partially_received'].includes(String(po.data.status))) ctx.fail(409, 'INVALID_TRANSITION', `A ${String(po.data.status).replace('_', ' ')} purchase order cannot receive goods`);
    const done = await receivedSoFar(ctx, po.id); const seen = new Set<string>();
    for (const l of data.lines as TLine[]) {
      const ord = (po.data.lines as PoLine[]).find((x) => x.partId === l.partId); if (!ord) ctx.fail(409, 'NOT_ORDERED', 'This part is not on the purchase order');
      if (seen.has(l.partId)) ctx.fail(400, 'VALIDATION_ERROR', 'Each part can appear once in a receipt', 'lines'); seen.add(l.partId);
      const left = ord!.qty - (done.get(l.partId) ?? 0); if (l.qty > left) ctx.fail(409, 'RECEIVE_TOO_MANY', `Only ${left} are still expected`);
    }
  },
  afterSave: async (ctx, { record }) => {
    const po = (await ctx.get(String(record.data.purchaseOrderId)))!;
    let value = 0;
    for (const l of record.data.lines as TLine[]) { const ord = (po.data.lines as PoLine[]).find((x) => x.partId === l.partId)!; value += l.qty * ord.unitCost; const ps = (await ctx.find('partSupplier', { partId: l.partId, supplierId: po.data.supplierId }))[0]; if (ps) await ctx.patch(ps.id, { lastCost: ord.unitCost }); await ctx.patch(l.partId, { cost: await weightedPartCost(ctx, l.partId, l.qty, ord.unitCost) }); await ctx.createFull('partMovement', { partId: l.partId, type: 'in', qty: l.qty, reason: `receipt ${record.code}`, ...(record.data.branchId ? { branchId: record.data.branchId } : {}) }); }
    await post(ctx, { memo: `goods receipt ${record.code}`, source: 'poReceipt', refId: record.id, lines: [{ code: '1200', debit: value }, { code: '2000', credit: value }] });
    const done = await receivedSoFar(ctx, po.id); const all = (po.data.lines as PoLine[]).every((x) => (done.get(x.partId) ?? 0) >= x.qty);
    await ctx.patch(po.id, all ? { status: 'received', receivedAt: ctx.now.toISOString() } : { status: 'partially_received' });
  } };
/** What a purchase order still has to receive (used when the whole order is marked received at once). */
export const stillExpected = async (ctx: HookCtx, po: { id: string; data: Record<string, unknown> }): Promise<TLine[]> => { const done = await receivedSoFar(ctx, po.id); return (po.data.lines as PoLine[]).map((l) => ({ partId: l.partId, qty: l.qty - (done.get(l.partId) ?? 0) })).filter((l) => l.qty > 0); };

/** A barcode (a part can have several). The code is unique across the whole business, so a scan always finds one part. */
export const partBarcode: EntityDef = { key: 'partBarcode', module: 'partBarcodes', labelEn: 'Barcode', labelAr: 'باركود', titleField: 'code', subtitleField: 'partId', searchFields: ['code'], filterable: ['partId'],
  fields: { partId: { type: 'ref', entity: 'sparePart', required: true }, code: { type: 'string', required: true, unique: true, max: 60 } },
  beforeSave: (_c, { data }) => ({ ...data, code: String(data.code).trim() }) };

export const carModel: EntityDef = { key: 'carModel', module: 'carModels', labelEn: 'Car model', labelAr: 'موديل سيارة', titleField: 'name', subtitleField: 'makeId', searchFields: ['name'], filterable: ['makeId', 'active'],
  fields: { makeId: { type: 'ref', entity: 'supportedMake', required: true }, name: { type: 'string', required: true }, yearFrom: { type: 'int', min: 1950, max: 2100 }, yearTo: { type: 'int', min: 1950, max: 2100 }, active: { type: 'bool', default: true } },
  beforeSave: (ctx, { data }) => { if (data.yearFrom && data.yearTo && Number(data.yearFrom) > Number(data.yearTo)) ctx.fail(400, 'VALIDATION_ERROR', 'yearFrom cannot be after yearTo', 'yearTo'); return data; },
  public: { fields: ['makeId', 'name', 'yearFrom', 'yearTo'], filter: { active: true }, filterable: ['makeId'] } };

/** Which cars a part fits: a make, optionally one model, optionally a range of years and an engine. A fit with no model fits every model of the make. */
export const partFit: EntityDef = { key: 'partFit', module: 'partFitments', labelEn: 'Part fitment', labelAr: 'توافق قطعة', titleField: '$code', subtitleField: 'partId', autoCode: 'FIT-', filterable: ['partId', 'makeId', 'modelId'],
  fields: { partId: { type: 'ref', entity: 'sparePart', required: true }, makeId: { type: 'ref', entity: 'supportedMake', required: true }, modelId: { type: 'ref', entity: 'carModel' }, yearFrom: { type: 'int', min: 1950, max: 2100 }, yearTo: { type: 'int', min: 1950, max: 2100 }, engine: { type: 'string', max: 60 } },
  beforeSave: async (ctx, { data }) => {
    if (data.yearFrom && data.yearTo && Number(data.yearFrom) > Number(data.yearTo)) ctx.fail(400, 'VALIDATION_ERROR', 'yearFrom cannot be after yearTo', 'yearTo');
    if (data.modelId && (await ctx.get(String(data.modelId)))?.data.makeId !== data.makeId) ctx.fail(400, 'VALIDATION_ERROR', 'The model does not belong to this make', 'modelId');
    return data;
  } };

/** Active alternative parts (up to 5) with only what a customer may see. */
export async function alternativesOf(ctx: HookCtx, d: Record<string, unknown>) {
  return (await mapSeq(((d.alternatives as { partId: string }[] | undefined) ?? []), async (a) => await ctx.get(a.partId))).filter((p) => p && p.entityType === 'sparePart' && p.data.active !== false).slice(0, 5)
    .map((p) => ({ id: p!.id, sku: p!.data.sku, name: p!.data.name, brand: p!.data.brand, price: p!.data.price, inStock: Number(p!.data.stock ?? 0) > 0 }));
}
/** Parts that fit a car: pick the make, then optionally the model and the year. Only active parts; wholesale prices are never shown. */
export async function partsByCar(ctx: HookCtx, q: Record<string, unknown>) {
  const makeId = String(q.makeId ?? ''); if (!await ctx.get(makeId) || (await ctx.get(makeId))!.entityType !== 'supportedMake') ctx.fail(404, 'NOT_FOUND', 'Make not found');
  const modelId = q.modelId ? String(q.modelId) : ''; const year = q.year ? Number(q.year) : 0; if (q.year && !(year >= 1950 && year <= 2100)) ctx.fail(400, 'VALIDATION_ERROR', 'year must be a valid year');
  const term = String(q.q ?? '').trim().toLowerCase(); const ids = new Set<string>();
  for (const f of await ctx.find('partFit', { makeId })) {
    const d = f.data; if (modelId && d.modelId && d.modelId !== modelId) continue; if (year && ((d.yearFrom && year < Number(d.yearFrom)) || (d.yearTo && year > Number(d.yearTo)))) continue;
    ids.add(String(d.partId));
  }
  return (await mapSeq((await mapSeq([...ids], async (id) => await ctx.get(id))).filter((p) => p && p.entityType === 'sparePart' && p.data.active !== false && (!term || [p.data.name, p.data.sku, p.data.brand, p.data.oemNumber].some((v) => String(v ?? '').toLowerCase().includes(term)))), async (p) => ({ id: p!.id, sku: p!.data.sku, name: p!.data.name, brand: p!.data.brand, oemNumber: p!.data.oemNumber, unit: p!.data.unit, price: p!.data.price, inStock: Number(p!.data.stock ?? 0) > 0, alternatives: await alternativesOf(ctx, p!.data) })))
    .sort((a, b) => String(a.name).localeCompare(String(b.name))).slice(0, 60);
}

/** A manager's OK for a discount above the free limit (10% of the subtotal). The sale must name it; it covers one sale only. Only people with the "discount approvals" permission can create one. */
export const DISCOUNT_FREE_BP = 1000;
export const discountApproval: EntityDef = { key: 'discountApproval', module: 'discountApprovals', labelEn: 'Discount approval', labelAr: 'اعتماد خصم', titleField: '$code', subtitleField: 'amount', autoCode: 'DA-', noUpdate: true, noDelete: true, filterable: ['usedBySaleId'],
  fields: { amount: { type: 'money', min: 1, required: true }, reason: { type: 'string', required: true, max: 200 }, usedBySaleId: { type: 'ref', entity: 'sale', readonly: true } } };

type SItem = { partId: string; name: string; sku: string; qty: number; unitPrice: number; unitCost: number; lineTotal: number };
/** A counter sale. The server prices every line (retail or wholesale), snapshots the cost, refuses more than is in stock and takes the parts out in the same transaction. A sale is permanent; a mistake is fixed with a return. A repeated idempotency key is refused instead of selling twice. */
export const sale: EntityDef = { key: 'sale', module: 'sales', labelEn: 'Sale', labelAr: 'فاتورة بيع', titleField: '$code', subtitleField: 'status', autoCode: 'SL-', noUpdate: true, noDelete: true, searchFields: ['idempotencyKey'], filterable: ['status', 'tier', 'customerId', 'branchId'],
  fields: { branchId: { type: 'ref', entity: 'branch' }, customerId: { type: 'ref', entity: 'customer' }, tier: { type: 'enum', values: ['retail', 'wholesale'], default: 'retail' },
    lines: { type: 'lines', required: true, max: 100, fields: { partId: { type: 'ref', entity: 'sparePart', required: true }, qty: { type: 'int', min: 1, max: 100000, required: true } } },
    discount: { type: 'money', min: 0, default: 0 }, discountApprovalId: { type: 'ref', entity: 'discountApproval' }, taxBp: { type: 'int', min: 0, max: 10000, default: 0 },
    payments: { type: 'lines', max: 6, fields: { method: { type: 'enum', values: ['cash', 'card', 'transfer', 'wallet'], required: true }, amount: { type: 'money', min: 1, required: true } } },
    idempotencyKey: { type: 'string', unique: true, max: 80 }, notes: { type: 'string', max: 300 }, offlineAt: { type: 'datetime' },
    items: { type: 'lines', readonly: true, fields: {} }, subtotal: { type: 'money', readonly: true }, tax: { type: 'money', readonly: true }, total: { type: 'money', readonly: true },
    paidAmount: { type: 'money', readonly: true }, dueAmount: { type: 'money', readonly: true }, returnedTotal: { type: 'money', readonly: true }, status: { type: 'enum', values: ['completed', 'partially_returned', 'returned'], readonly: true }, soldAt: { type: 'datetime', readonly: true } },
  beforeSave: async (ctx, { data }) => {
    const want = new Map<string, number>(); for (const l of data.lines as { partId: string; qty: number }[]) want.set(l.partId, (want.get(l.partId) ?? 0) + Number(l.qty));
    const items: SItem[] = [];
    for (const l of data.lines as { partId: string; qty: number }[]) {
      const p = await ctx.get(l.partId); if (!p || p.entityType !== 'sparePart') ctx.fail(400, 'REFERENCE_NOT_FOUND', 'Unknown part'); if (p!.data.active === false) ctx.fail(409, 'NOT_AVAILABLE', `${p!.data.name} is not available`);
      const have = await sellableQty(ctx, p!.id, data.branchId as string | undefined); if (want.get(p!.id)! > have) ctx.fail(409, 'INSUFFICIENT_STOCK', data.branchId ? `Only ${have} in stock at this branch` : `Only ${have} in stock`);
      const unitPrice = data.tier === 'wholesale' && p!.data.wholesalePrice ? Number(p!.data.wholesalePrice) : Number(p!.data.price);
      items.push({ partId: p!.id, name: String(p!.data.name), sku: String(p!.data.sku), qty: Number(l.qty), unitPrice, unitCost: Number(p!.data.cost ?? 0), lineTotal: unitPrice * Number(l.qty) });
    }
    const subtotal = items.reduce((a, i) => a + i.lineTotal, 0), discount = Number(data.discount ?? 0); if (discount > subtotal) ctx.fail(400, 'VALIDATION_ERROR', 'discount cannot exceed the subtotal', 'discount');
    const free = Math.floor((subtotal * DISCOUNT_FREE_BP) / 10000);
    if (discount > free) { // a bigger discount needs a manager's approval that covers it and was not used before
      const a = data.discountApprovalId ? await ctx.get(String(data.discountApprovalId)) : undefined;
      if (!a || a.entityType !== 'discountApproval' || Number(a.data.amount) < discount) ctx.fail(409, 'DISCOUNT_NEEDS_APPROVAL', `A discount above ${free} needs a manager's approval`);
      if (a!.data.usedBySaleId) ctx.fail(409, 'APPROVAL_USED', 'This discount approval was already used');
    }
    const tax = applyBasisPoints(subtotal - discount, Number(data.taxBp ?? 0)), total = subtotal - discount + tax;
    const paid = ((data.payments as { amount: number }[] | undefined) ?? []).reduce((a, p) => a + Number(p.amount), 0);
    if (paid > total) ctx.fail(409, 'OVERPAYMENT', `Only ${total} is outstanding`);
    if (paid < total && !data.customerId) ctx.fail(409, 'PAYMENT_SHORT', 'The payment is less than the total; pick a customer to sell on credit');
    if (data.offlineAt && (Date.parse(String(data.offlineAt)) > ctx.now.getTime() + 300_000 || Date.parse(String(data.offlineAt)) < ctx.now.getTime() - 14 * 86_400_000)) ctx.fail(400, 'VALIDATION_ERROR', 'An offline sale must be synced within 14 days', 'offlineAt');
    return { ...data, discount, items, subtotal, tax, total, paidAmount: paid, dueAmount: total - paid, returnedTotal: 0, status: 'completed', soldAt: ctx.now.toISOString() };
  },
  afterSave: async (ctx, { record }) => {
    const d = record.data, items = d.items as SItem[];
    for (const i of items) await ctx.createFull('partMovement', { partId: i.partId, type: 'out', qty: i.qty, reason: `sale ${record.code}`, saleId: record.id, ...(d.branchId ? { branchId: d.branchId } : {}) });
    if (d.discountApprovalId) await ctx.patch(String(d.discountApprovalId), { usedBySaleId: record.id });
    const cost = items.reduce((a, i) => a + i.unitCost * i.qty, 0), by = new Map<string, number>(); for (const p of (d.payments as { method: string; amount: number }[] | undefined) ?? []) by.set(cashCode(p.method), (by.get(cashCode(p.method)) ?? 0) + Number(p.amount));
    await post(ctx, { memo: `sale ${record.code}`, source: 'sale', refId: record.id, lines: [...[...by].map(([code, amount]) => ({ code, debit: amount })), { code: '1100', debit: Number(d.dueAmount) }, { code: '4000', credit: Number(d.subtotal) - Number(d.discount) }, { code: '2100', credit: Number(d.tax) },
      { code: '5000', debit: cost }, { code: '1200', credit: cost }] });
  } };

/** Money collected later on a credit sale. */
export const salePayment: EntityDef = { key: 'salePayment', module: 'salePayments', labelEn: 'Credit sale payment', labelAr: 'تحصيل آجل', titleField: '$code', subtitleField: 'method', autoCode: 'SP-', noUpdate: true, noDelete: true, filterable: ['saleId', 'method'],
  fields: { saleId: { type: 'ref', entity: 'sale', required: true }, amount: { type: 'money', min: 1, required: true }, method: { type: 'enum', values: ['cash', 'card', 'transfer', 'wallet'], required: true } },
  beforeSave: async (ctx, { data }) => { const s = (await ctx.get(String(data.saleId)))!; const due = Number(s.data.dueAmount ?? 0); if (due <= 0) ctx.fail(409, 'NOT_PAYABLE', 'This sale has nothing outstanding'); if (Number(data.amount) > due) ctx.fail(409, 'OVERPAYMENT', `Only ${due} is outstanding`); },
  afterSave: async (ctx, { record }) => { const s = (await ctx.get(String(record.data.saleId)))!; await ctx.patch(s.id, { paidAmount: Number(s.data.paidAmount) + Number(record.data.amount), dueAmount: Number(s.data.dueAmount) - Number(record.data.amount) });
    await post(ctx, { memo: `credit collection ${record.code}`, source: 'salePayment', refId: record.id, lines: [{ code: cashCode(record.data.method), debit: Number(record.data.amount) }, { code: '1100', credit: Number(record.data.amount) }] }); } };

/** A return against a sale: only what was sold and not yet returned, refunded at the price actually paid (discount and tax share included). The part goes back on the shelf or is written off as damaged. It first settles any unpaid balance, the rest is refunded. */
export const saleReturn: EntityDef = { key: 'saleReturn', module: 'saleReturns', labelEn: 'Sale return', labelAr: 'مرتجع بيع', titleField: '$code', subtitleField: 'condition', autoCode: 'SR-', noUpdate: true, noDelete: true, filterable: ['saleId', 'condition'],
  fields: { saleId: { type: 'ref', entity: 'sale', required: true }, lines: { type: 'lines', required: true, max: 100, fields: { partId: { type: 'ref', entity: 'sparePart', required: true }, qty: { type: 'int', min: 1, required: true } } },
    condition: { type: 'enum', values: ['restock', 'damaged'], default: 'restock' }, reason: { type: 'string', required: true, max: 200 },
    refundAmount: { type: 'money', readonly: true }, creditedAmount: { type: 'money', readonly: true }, cashRefund: { type: 'money', readonly: true }, lossCost: { type: 'money', readonly: true } },
  beforeSave: async (ctx, { data }) => {
    const s = (await ctx.get(String(data.saleId)))!; const items = s.data.items as SItem[]; const done = new Map<string, number>();
    for (const r of await ctx.find('saleReturn', { saleId: s.id })) for (const l of r.data.lines as { partId: string; qty: number }[]) done.set(l.partId, (done.get(l.partId) ?? 0) + Number(l.qty));
    const now = new Map<string, number>(); for (const l of data.lines as { partId: string; qty: number }[]) now.set(l.partId, (now.get(l.partId) ?? 0) + Number(l.qty));
    let gross = 0, loss = 0;
    for (const [partId, qty] of now) {
      const it = items.find((i) => i.partId === partId); if (!it) ctx.fail(409, 'NOT_SOLD', 'This part was not on the sale');
      if (qty + (done.get(partId) ?? 0) > it!.qty) ctx.fail(409, 'RETURN_TOO_MANY', `Only ${it!.qty - (done.get(partId) ?? 0)} can still be returned`);
      gross += it!.unitPrice * qty; loss += it!.unitCost * qty;
    }
    const refund = Number(s.data.subtotal) > 0 ? Math.round((gross * Number(s.data.total)) / Number(s.data.subtotal)) : 0; const credited = Math.min(refund, Number(s.data.dueAmount ?? 0));
    return { ...data, refundAmount: refund, creditedAmount: credited, cashRefund: refund - credited, lossCost: data.condition === 'damaged' ? loss : 0 };
  },
  afterSave: async (ctx, { record }) => {
    const s = (await ctx.get(String(record.data.saleId)))!; const items = s.data.items as SItem[];
    if (record.data.condition === 'restock') for (const l of record.data.lines as { partId: string; qty: number }[]) await ctx.createFull('partMovement', { partId: l.partId, type: 'return', qty: l.qty, reason: `return ${record.code}`, saleId: s.id, ...(s.data.branchId ? { branchId: s.data.branchId } : {}) });
    const sold = items.reduce((a, i) => a + i.qty, 0); let back = 0; for (const r of await ctx.find('saleReturn', { saleId: s.id })) for (const l of r.data.lines as { qty: number }[]) back += Number(l.qty);
    await ctx.patch(s.id, { dueAmount: Number(s.data.dueAmount) - Number(record.data.creditedAmount), returnedTotal: Number(s.data.returnedTotal ?? 0) + Number(record.data.refundAmount), status: back >= sold ? 'returned' : 'partially_returned' });
    const refund = Number(record.data.refundAmount), total = Number(s.data.total), vat = total > 0 ? Math.round((refund * Number(s.data.tax ?? 0)) / total) : 0; let cost = 0;
    for (const l of record.data.lines as { partId: string; qty: number }[]) cost += (items.find((i) => i.partId === l.partId)?.unitCost ?? 0) * l.qty;
    await post(ctx, { memo: `sale return ${record.code}`, source: 'saleReturn', refId: record.id, lines: [{ code: '4100', debit: refund - vat }, { code: '2100', debit: vat }, { code: '1100', credit: Number(record.data.creditedAmount) }, { code: '1000', credit: Number(record.data.cashRefund) },
      record.data.condition === 'restock' ? { code: '1200', debit: cost } : { code: '5100', debit: cost }, { code: '5000', credit: cost }] });
  } };

export const AUTOMOTIVE_EXT_ENTITIES: EntityDef[] = [partBarcode, carModel, partFit, discountApproval, sale, salePayment, saleReturn, partBranchLedger, partTransfer, transferReceipt, partCount, poReceipt];
