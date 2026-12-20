import { notifyTenant } from '../../notify';
import { tenantLocalNow, type EntityDef, type HookCtx, type RecordRow } from '../framework';
import { mapSeq } from '../../async-seq';
import { ledgerSum } from '../shared/stock';

/* Phase 4 (plan 7.2), batch 1: menu options (sizes, modifier groups, combos), kitchen stations and tickets,
   weighted-average cost, stock counts. Everything here is an addition; nothing is merged or removed. */

/** Stock of one ingredient at one branch = the sum of that branch's ledger rows. */
export const branchBalance = async (ctx: HookCtx, ingredientId: string, branchId: string) => await ledgerSum(ctx, 'branchStockLedger', { ingredientId, branchId });

/** Weighted-average cost after receiving `qty` more at `unitCost`. A negative or empty stock does not drag the average. */
export async function weightedCost(ctx: HookCtx, ingredientId: string, qty: number, unitCost: number): Promise<number> {
  const ing = (await ctx.get(ingredientId))!; const have = Math.max(0, Number(ing.data.stock ?? 0)); const cur = Number(ing.data.unitCost ?? 0);
  return have + qty <= 0 ? unitCost : Math.round((have * cur + qty * unitCost) / (have + qty));
}
/** One notification when an ingredient falls to or below its reorder level (not on every later movement). */
export async function lowStockAlert(ctx: HookCtx, ing: RecordRow, before: number, after: number) {
  const level = Number(ing.data.reorderLevel ?? 0); if (level > 0 && before > level && after <= level) await notifyTenant(ctx.db, ctx.tenantId, 'stock', `Low stock: ${ing.data.name}`, `${after} ${ing.data.unit} left (reorder at ${level})`);
}

export const station: EntityDef = { key: 'station', module: 'stations', labelEn: 'Prep station', labelAr: 'محطة تحضير', titleField: 'name', subtitleField: 'kind', searchFields: ['name'], filterable: ['kind', 'active'],
  fields: { name: { type: 'string', required: true, unique: true }, kind: { type: 'enum', values: ['hot', 'cold', 'bar', 'dessert', 'packing'], default: 'hot' }, branchId: { type: 'ref', entity: 'branch' }, active: { type: 'bool', default: true } } };

/** A group of options on a menu item (e.g. "Sauce", pick 1 to 2). */
export const modifierGroup: EntityDef = { key: 'modifierGroup', module: 'modifierGroups', labelEn: 'Option group', labelAr: 'مجموعة إضافات', titleField: 'name', searchFields: ['name'], filterable: ['active'],
  fields: { name: { type: 'string', required: true, unique: true }, minSelect: { type: 'int', min: 0, max: 20, default: 0 }, maxSelect: { type: 'int', min: 1, max: 20, default: 1 },
    options: { type: 'lines', required: true, max: 40, fields: { name: { type: 'string', required: true }, price: { type: 'money', default: 0 } } }, active: { type: 'bool', default: true } },
  beforeSave: (ctx, { data }) => { if (Number(data.minSelect ?? 0) > Number(data.maxSelect ?? 1)) ctx.fail(400, 'VALIDATION_ERROR', 'minSelect cannot exceed maxSelect', 'minSelect'); return data; },
  public: { fields: ['name', 'minSelect', 'maxSelect', 'options'], filter: { active: true } } };

export interface OPart { itemId: string; qty: number }
/** What a priced order line carries besides price: chosen size and options, what to cook (a combo expands into its parts), and where. */
export interface LineExtra { size?: string; modifiers: string[]; parts: OPart[]; stationId?: string; prepTimeMin?: number }

/** Size, options, combo parts, channel price and the hours an item is sold — all checked on the server when an order is priced. */
export async function priceMenuLine(ctx: HookCtx, it: RecordRow, l: { qty: number; size?: string; modifiers?: string }, channel: string): Promise<{ base: number; modifierTotal: number; extra: LineExtra }> {
  const d = it.data; const name = String(d.name);
  if (d.availableFrom && d.availableTo) {
    const m = (await tenantLocalNow(ctx)).minutes, f = hm(String(d.availableFrom)), t = hm(String(d.availableTo));
    if (f <= t ? m < f || m >= t : m < f && m >= t) ctx.fail(409, 'NOT_AVAILABLE', `${name} is only available ${d.availableFrom}–${d.availableTo}`);
  }
  const sizes = (d.sizes as { name: string; price: number }[] | undefined) ?? [];
  let base = Number(d.price), size: string | undefined;
  if (sizes.length) { const s = l.size ? sizes.find((x) => x.name.toLowerCase() === String(l.size).trim().toLowerCase()) : sizes[0]; if (!s) ctx.fail(400, 'VALIDATION_ERROR', `Unknown size "${l.size}" for ${name}`, 'lines'); base = s!.price; size = s!.name; }
  else if (channel === 'online' && d.onlinePrice !== undefined && d.onlinePrice !== null && d.onlinePrice !== '') base = Number(d.onlinePrice);
  const groups = (await mapSeq(((d.groupIds as { groupId: string }[] | undefined) ?? []), async (g) => await ctx.get(g.groupId))).filter((g): g is RecordRow => !!g && g.data.active !== false);
  const chosen = String(l.modifiers ?? '').split(',').map((s) => s.trim()).filter(Boolean); const per = new Map<string, number>(); let modifierTotal = 0; const names: string[] = [];
  for (const c of chosen) {
    const g = groups.find((x) => ((x.data.options as { name: string }[]) ?? []).some((o) => o.name.toLowerCase() === c.toLowerCase()));
    if (!g) ctx.fail(400, 'VALIDATION_ERROR', `Unknown option "${c}" for ${name}`, 'lines');
    const o = (g!.data.options as { name: string; price: number }[]).find((x) => x.name.toLowerCase() === c.toLowerCase())!; per.set(g!.id, (per.get(g!.id) ?? 0) + 1); modifierTotal += Number(o.price ?? 0); names.push(o.name);
  }
  for (const g of groups) {
    const n = per.get(g.id) ?? 0;
    if (n < Number(g.data.minSelect ?? 0)) ctx.fail(400, 'VALIDATION_ERROR', `Choose at least ${g.data.minSelect} from "${g.data.name}" for ${name}`, 'lines');
    if (n > Number(g.data.maxSelect ?? 1)) ctx.fail(400, 'VALIDATION_ERROR', `Choose at most ${g.data.maxSelect} from "${g.data.name}" for ${name}`, 'lines');
  }
  let parts: OPart[] = [{ itemId: it.id, qty: l.qty }];
  if (d.isCombo === true) {
    const comps = (d.comboItems as { itemId: string; qty: number }[] | undefined) ?? []; if (!comps.length) ctx.fail(400, 'VALIDATION_ERROR', `${name} is a combo with no items`, 'lines');
    parts = await mapSeq(comps, async (c) => { const p = await ctx.get(c.itemId); if (!p || p.entityType !== 'menuItem') ctx.fail(400, 'REFERENCE_NOT_FOUND', 'Unknown menu item'); if (p!.data.available === false) ctx.fail(409, 'NOT_AVAILABLE', `${p!.data.name} is not available`); return { itemId: p!.id, qty: Number(c.qty) * l.qty }; });
  }
  return { base, modifierTotal, extra: { ...(size ? { size } : {}), modifiers: names, parts, ...(d.stationId ? { stationId: String(d.stationId) } : {}), ...(d.prepTimeMin ? { prepTimeMin: Number(d.prepTimeMin) } : {}) } };
}
const hm = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));

/** The kitchen's view of an order: one ticket per prep station, with its own status, priority and due time. */
export const kitchenTicket: EntityDef = { key: 'kitchenTicket', module: 'kitchen', labelEn: 'Kitchen ticket', labelAr: 'تذكرة مطبخ', titleField: '$code', subtitleField: 'status', autoCode: 'KT-', noCreate: true, noDelete: true, searchFields: [], filterable: ['status', 'stationId', 'orderId', 'priority'], defaultSort: { field: 'createdAt', dir: 'asc' },
  fields: { orderId: { type: 'ref', entity: 'order', readonly: true }, stationId: { type: 'ref', entity: 'station', readonly: true }, lines: { type: 'lines', readonly: true, fields: {} },
    status: { type: 'enum', values: ['new', 'preparing', 'ready', 'bumped', 'cancelled'], default: 'new' }, priority: { type: 'enum', values: ['normal', 'rush'], default: 'normal' },
    dueAt: { type: 'datetime', readonly: true }, startedAt: { type: 'datetime', readonly: true }, readyAt: { type: 'datetime', readonly: true } },
  immutableWhen: { field: 'status', values: ['bumped', 'cancelled'] },
  beforeSave: (ctx, { data, existing }) => {
    const e = existing!.data, out: Record<string, unknown> = { ...e }; if (data.priority) out.priority = data.priority;
    if (data.status && data.status !== e.status) {
      const ok: Record<string, string[]> = { new: ['preparing'], preparing: ['ready'], ready: ['bumped'] };
      if (!(ok[String(e.status)] ?? []).includes(String(data.status))) ctx.fail(409, 'INVALID_TRANSITION', `Cannot change ticket from ${e.status} to ${data.status}`);
      out.status = data.status; if (data.status === 'preparing') out.startedAt = ctx.now.toISOString(); if (data.status === 'ready') out.readyAt = ctx.now.toISOString();
    }
    return out;
  },
  afterSave: async (ctx, { record, previous }) => { if (previous && previous.data.status !== record.data.status) await syncOrder(ctx, String(record.data.orderId)); } };

/** Tickets drive the order: the first ticket started moves a new order to "preparing"; when every ticket is ready the order is "ready". Stock is taken the same way as for a manual change. */
export type MoveOrder = (ctx: HookCtx, order: RecordRow, to: 'preparing' | 'ready') => Promise<void>;
let moveOrder: MoveOrder = async () => { throw new Error('moveOrder is not wired'); };
export const wireMoveOrder = (fn: MoveOrder) => { moveOrder = fn; };
async function syncOrder(ctx: HookCtx, orderId: string) {
  const o = await ctx.get(orderId); if (!o) return; const tickets = (await ctx.find('kitchenTicket', { orderId })).filter((t) => t.data.status !== 'cancelled'); if (!tickets.length) return;
  const st = String(o.data.status);
  if (st === 'new' && tickets.some((t) => t.data.status !== 'new')) { await moveOrder(ctx, o, 'preparing'); }
  const o2 = (await ctx.get(orderId))!;
  if (o2.data.status === 'preparing' && tickets.every((t) => ['ready', 'bumped'].includes(String(t.data.status)))) await moveOrder(ctx, o2, 'ready');
}
/** A new order: one ticket for each station that has items to make. Items with no station are left to the manual flow. */
export async function createTickets(ctx: HookCtx, order: RecordRow) {
  const items = (order.data.items as { name: string; qty: number; extras: string[]; modifiers?: string[]; size?: string; note?: string; stationId?: string; prepTimeMin?: number }[]) ?? [];
  const by = new Map<string, typeof items>(); for (const i of items) if (i.stationId) by.set(i.stationId, [...(by.get(i.stationId) ?? []), i]);
  for (const [stationId, list] of by) {
    const mins = Math.max(0, ...list.map((i) => Number(i.prepTimeMin ?? 0)));
    await ctx.create('kitchenTicket', { orderId: order.id, stationId, status: 'new', priority: 'normal', lines: list.map((i) => ({ name: i.name, qty: i.qty, extras: i.extras, modifiers: i.modifiers ?? [], size: i.size, note: i.note })), dueAt: new Date(ctx.now.getTime() + mins * 60_000).toISOString() });
  }
}
export async function cancelTickets(ctx: HookCtx, orderId: string) { for (const t of await ctx.find('kitchenTicket', { orderId })) if (!['bumped', 'cancelled'].includes(String(t.data.status))) await ctx.patch(t.id, { status: 'cancelled' }); }

/** A physical count. The system compares it with the book balance and records the difference as an adjustment, so the ledger always explains the stock. */
export const stockCount: EntityDef = { key: 'stockCount', module: 'stock', labelEn: 'Stock count', labelAr: 'جرد مخزون', titleField: '$code', subtitleField: 'variance', autoCode: 'CNT-', noUpdate: true, noDelete: true, filterable: ['ingredientId', 'branchId'],
  fields: { ingredientId: { type: 'ref', entity: 'ingredient', required: true }, branchId: { type: 'ref', entity: 'branch' }, countedQty: { type: 'int', min: 0, required: true }, note: { type: 'string', max: 200 },
    expectedQty: { type: 'int', readonly: true }, variance: { type: 'int', readonly: true }, unitCost: { type: 'money', readonly: true }, varianceCost: { type: 'money', readonly: true } },
  beforeSave: async (ctx, { data }) => {
    const ing = (await ctx.get(String(data.ingredientId)))!; const expected = data.branchId ? await branchBalance(ctx, ing.id, String(data.branchId)) : Number(ing.data.stock ?? 0);
    const variance = Number(data.countedQty) - expected, unit = Number(ing.data.unitCost ?? 0); return { ...data, expectedQty: expected, variance, unitCost: unit, varianceCost: variance * unit };
  },
  afterSave: async (ctx, { record }) => {
    const v = Number(record.data.variance); if (!v) return;
    await ctx.createFull('ingredientMovement', { ingredientId: record.data.ingredientId, type: v > 0 ? 'adjust_up' : 'adjust_down', qty: Math.abs(v), reason: `stock count ${record.code}`, ...(record.data.branchId ? { branchId: record.data.branchId } : {}) });
  } };

export const RESTAURANT_EXT_ENTITIES: EntityDef[] = [station, modifierGroup, kitchenTicket, stockCount];
