import { randomBytes } from 'node:crypto';
import { enqueue } from '../../outbox';
import { latinDigits, type EntityDef, type HookCtx, type RecordRow } from '../framework';
import { cashCode, post } from '../shared/books';
import { loyaltyEntryDef, loyaltyRule, pointsEntry, pointsFor } from '../shared/loyalty';

/* Phase 11 (plan 7.2 gaps): diners with loyalty points, the waitlist, branch menu prices, supplier returns, and the books (treasury)
   fed by every sale, purchase and stock movement. Additive only: existing records keep working without migration. */

export const normPhone = (p: unknown) => latinDigits(String(p ?? '')).replace(/[\s\-().]/g, '');

/** A diner, found by phone: created by the first order that carries a phone number. Visits, spend and points are kept by the system. */
export const diner: EntityDef = { key: 'customer', module: 'customers', labelEn: 'Customer', labelAr: 'عميل', titleField: 'name', subtitleField: 'phone', searchFields: ['name', 'phone', 'email'], filterable: ['acceptsMarketing'],
  defaultSort: { field: 'createdAt', dir: 'desc' },
  fields: { name: { type: 'string', required: true, max: 120 }, phone: { type: 'phone', required: true, unique: true }, email: { type: 'email' }, acceptsMarketing: { type: 'bool', default: true }, notes: { type: 'text', max: 500 },
    points: { type: 'int', readonly: true }, visits: { type: 'int', readonly: true }, spend: { type: 'money', readonly: true }, lastOrderAt: { type: 'datetime', readonly: true } },
  beforeSave: (_c, { action, data, existing }) => (action === 'create' ? { ...data, phone: normPhone(data.phone), points: 0, visits: 0, spend: 0 } : { ...data, phone: normPhone(data.phone), points: existing!.data.points, visits: existing!.data.visits, spend: existing!.data.spend, lastOrderAt: existing!.data.lastOrderAt }) };

/** The diner of a phone number, created on first use. */
export async function dinerFor(ctx: HookCtx, phone: unknown, name: unknown): Promise<RecordRow | undefined> {
  const p = normPhone(phone); if (!p) return undefined;
  return (await ctx.find('customer', { phone: p }))[0] ?? await ctx.create('customer', { name: String(name ?? '').trim() || p, phone: p, acceptsMarketing: true, points: 0, visits: 0, spend: 0 });
}

const WL_NEXT: Record<string, string[]> = { waiting: ['notified', 'seated', 'left'], notified: ['seated', 'left'] };
/** Walk-in guests waiting for a table: told when it is ready (SMS / WhatsApp through the outbox), then seated on a free table. */
export const waitlistParty: EntityDef = { key: 'waitlistParty', module: 'reservations', labelEn: 'Waiting guests', labelAr: 'قائمة انتظار الصالة', titleField: 'name', subtitleField: '$code', autoCode: 'WL-', noDelete: true,
  searchFields: ['name', 'phone'], filterable: ['status'], defaultSort: { field: 'createdAt', dir: 'asc' }, flow: WL_NEXT, immutableWhen: { field: 'status', values: ['seated', 'left'] },
  fields: { name: { type: 'string', required: true, max: 120 }, phone: { type: 'phone', required: true }, partySize: { type: 'int', min: 1, max: 100, required: true }, quotedMin: { type: 'int', min: 0, max: 300, default: 15 },
    notes: { type: 'string', max: 200 }, status: { type: 'enum', values: ['waiting', 'notified', 'seated', 'left'], default: 'waiting' }, tableId: { type: 'ref', entity: 'restaurantTable' },
    notifiedAt: { type: 'datetime', readonly: true }, seatedAt: { type: 'datetime', readonly: true } },
  beforeSave: async (ctx, { action, data, existing }) => {
    if (action === 'create') return { ...data, phone: normPhone(data.phone), status: 'waiting' };
    const out = { ...data }; if (data.status === existing!.data.status) return out;
    if (data.status === 'notified') out.notifiedAt = ctx.now.toISOString();
    if (data.status === 'seated') {
      if (!data.tableId) ctx.fail(409, 'TABLE_REQUIRED', 'Choose the table to seat the guests at');
      const t = (await ctx.get(String(data.tableId)))!; if (t.data.status !== 'free') ctx.fail(409, 'TABLE_BUSY', 'The target table is not free');
      if (Number(t.data.seats) < Number(data.partySize)) ctx.fail(409, 'TABLE_TOO_SMALL', `Table seats only ${t.data.seats}`);
      out.seatedAt = ctx.now.toISOString();
    }
    return out;
  },
  afterSave: async (ctx, { record, previous }) => {
    if (!previous || previous.data.status === record.data.status) return;
    if (record.data.status === 'notified') await enqueue(ctx.db, ctx.tenantId, 'whatsapp', String(record.data.phone), 'table_ready', { name: record.data.name, code: record.code });
    if (record.data.status === 'seated') await ctx.patch(String(record.data.tableId), { status: 'occupied' });
  } };

/** A branch's own price (or "not sold here") for a menu item. Orders of that branch use it; other branches keep the menu price. */
export const branchPrice: EntityDef = { key: 'branchPrice', module: 'menuItems', labelEn: 'Branch price', labelAr: 'سعر الفرع', titleField: 'itemId', subtitleField: 'branchId', filterable: ['branchId', 'itemId', 'available'],
  fields: { branchId: { type: 'ref', entity: 'branch', required: true }, itemId: { type: 'ref', entity: 'menuItem', required: true }, price: { type: 'money', min: 0 }, available: { type: 'bool', default: true } },
  beforeSave: async (ctx, { data, existing }) => {
    if ((await ctx.find('branchPrice', { branchId: String(data.branchId), itemId: String(data.itemId) })).some((x) => x.id !== existing?.id)) ctx.fail(409, 'DUPLICATE', 'This item already has a price for this branch');
    if (data.available !== false && (data.price === undefined || data.price === null)) ctx.fail(400, 'VALIDATION_ERROR', 'Enter the branch price, or mark the item as not sold at this branch', 'price');
    return data;
  } };
/** The price of an item at a branch: the branch's own row if it has one. Fails when the branch does not sell it. */
export async function branchBase(ctx: HookCtx, item: RecordRow, branchId: unknown, base: number): Promise<number> {
  if (!branchId) return base; const bp = (await ctx.find('branchPrice', { branchId: String(branchId), itemId: item.id }))[0]; if (!bp) return base;
  if (bp.data.available === false) ctx.fail(409, 'NOT_AVAILABLE', `${item.data.name} is not sold at this branch`);
  return Number(bp.data.price);
}

type RLine = { ingredientId: string; qty: number };
/** Goods sent back to a supplier from a received purchase: stock goes out at the purchase cost and the supplier owes us that amount (less to pay). Permanent. */
export const purchaseReturn: EntityDef = { key: 'purchaseReturn', module: 'purchasing', labelEn: 'Return to supplier', labelAr: 'مرتجع للمورد', titleField: '$code', subtitleField: 'purchaseId', autoCode: 'PRT-', noUpdate: true, noDelete: true,
  filterable: ['purchaseId', 'supplierId'], defaultSort: { field: 'createdAt', dir: 'desc' },
  fields: { purchaseId: { type: 'ref', entity: 'purchase', required: true }, reason: { type: 'string', required: true, max: 200 },
    lines: { type: 'lines', required: true, max: 50, fields: { ingredientId: { type: 'ref', entity: 'ingredient', required: true }, qty: { type: 'int', min: 1, required: true } } },
    supplierId: { type: 'ref', entity: 'supplier', readonly: true }, amount: { type: 'money', readonly: true } },
  beforeSave: async (ctx, { data }) => {
    const p = (await ctx.get(String(data.purchaseId)))!; if (p.data.status !== 'received') ctx.fail(409, 'NOT_RECEIVED', 'Only a received purchase can be returned');
    const bought = p.data.lines as { ingredientId: string; qty: number; unitCost: number }[]; const done = new Map<string, number>();
    for (const r of await ctx.find('purchaseReturn', { purchaseId: p.id })) for (const l of r.data.lines as RLine[]) done.set(l.ingredientId, (done.get(l.ingredientId) ?? 0) + l.qty);
    let amount = 0;
    for (const l of data.lines as RLine[]) {
      const b = bought.filter((x) => x.ingredientId === l.ingredientId); if (!b.length) ctx.fail(400, 'VALIDATION_ERROR', 'This ingredient is not on the purchase', 'lines');
      const left = b.reduce((a, x) => a + x.qty, 0) - (done.get(l.ingredientId) ?? 0); if (l.qty > left) ctx.fail(409, 'RETURN_TOO_MUCH', `Only ${left} can still be returned`);
      done.set(l.ingredientId, (done.get(l.ingredientId) ?? 0) + l.qty); amount += l.qty * b[0].unitCost;
    }
    return { ...data, supplierId: p.data.supplierId, amount };
  },
  afterSave: async (ctx, { record }) => {
    const p = (await ctx.get(String(record.data.purchaseId)))!; const bought = p.data.lines as { ingredientId: string; unitCost: number }[];
    for (const l of record.data.lines as RLine[]) await ctx.createFull('ingredientMovement', { ingredientId: l.ingredientId, type: 'out', qty: l.qty, unitCost: bought.find((x) => x.ingredientId === l.ingredientId)!.unitCost, purchaseId: p.id, reason: `return ${record.code}`, ...(p.data.branchId ? { branchId: p.data.branchId } : {}) });
    await ctx.patch(p.id, { returnedAmount: Number(p.data.returnedAmount ?? 0) + Number(record.data.amount) });
  } };

/* ------------------------------------------------------------------ the books (treasury) */
/** Stock movements in the journal: purchases raise payables, sales are cost of goods sold, waste and count differences are losses, transfers move nothing. */
export async function postMovement(ctx: HookCtx, m: RecordRow) {
  const cost = Number(m.data.cost ?? 0); if (!cost) return; const src = String(m.data.source), type = String(m.data.type);
  const [dr, cr] = src === 'purchase' ? ['1200', '2000'] : src === 'purchase_return' ? ['2000', '1200'] : src === 'order' ? ['5000', '1200'] : src === 'order_return' ? ['1200', '5000']
    : type === 'in' ? ['1200', '3000'] : type === 'adjust_up' ? ['1200', '5100'] : ['5100', '1200'];
  await post(ctx, { memo: `stock ${m.code}`, source: 'stock', refId: m.id, lines: [{ code: dr, debit: cost }, { code: cr, credit: cost }] });
}
/** A paid order: what came into the till and the bank, against sales and the tax owed. */
export async function postSale(ctx: HookCtx, o: RecordRow, reverse = false) {
  const total = Number(o.data.total), tax = Number(o.data.tax ?? 0); if (!total) return;
  const pays = await ctx.find('orderPayment', { orderId: o.id }); const by = new Map<string, number>();
  if (pays.length) for (const p of pays) by.set(cashCode(p.data.method), (by.get(cashCode(p.data.method)) ?? 0) + Number(p.data.amount)); else by.set(cashCode(o.data.paymentMethod), total);
  const money = [...by].map(([code, amt]) => (reverse ? { code, credit: amt } : { code, debit: amt }));
  const sales = reverse ? [{ code: '4100', debit: total - tax }, { code: '2100', debit: tax }] : [{ code: '4000', credit: total - tax }, { code: '2100', credit: tax }];
  await post(ctx, { memo: `${reverse ? 'refund' : 'sale'} ${o.code}`, source: reverse ? 'order_refund' : 'order', refId: o.id, lines: [...money, ...sales] });
}
/** Points, visits and spend for the diner once an order is paid. */
export async function settleDiner(ctx: HookCtx, o: RecordRow) {
  const c = o.data.customerId ? await ctx.get(String(o.data.customerId)) : undefined; if (!c) return;
  await ctx.patch(c.id, { visits: Number(c.data.visits ?? 0) + 1, spend: Number(c.data.spend ?? 0) + Number(o.data.total), lastOrderAt: ctx.now.toISOString() });
  if (!(await ctx.find('loyaltyEntry', { orderId: o.id, type: 'earn' })).length) await pointsEntry(ctx, c.id, 'earn', await pointsFor(ctx, Number(o.data.total)), { orderId: o.id }, 'Earned on a paid order');
}
export const newQrToken = () => randomBytes(9).toString('base64url');

export const RESTAURANT_MORE_ENTITIES: EntityDef[] = [diner, loyaltyRule, loyaltyEntryDef('orderId', 'order'), waitlistParty, branchPrice, purchaseReturn];
