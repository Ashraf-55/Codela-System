import { Router, type Request } from 'express';
import { z } from 'zod';
import { hasPermission } from '@codela/shared';
import { auditLogs, type Db, withTransaction } from '@codela/db';
import { HttpError, forbidden, notFound } from './errors';
import { productOf } from './products/routes';
import { ingredientUsage, makeHookCtx, publicRow } from './products/store';
import { tenantLocalNow, type HookCtx, type RecordRow } from './products/framework';
import { LIVE, moveStock, orderTotals, type OItem } from './products/defs/restaurant';
import { cancelTickets, createTickets } from './products/defs/restaurant-ext';
import { newQrToken } from './products/defs/restaurant-more';
import { flatMapSeq, mapSeq } from './async-seq';

// Restaurant (plan 7.2 gaps): voiding an item with a reason, merging two bills, joining tables, the floor at a glance,
// theoretical against actual ingredient usage, and the QR codes of the tables. Every change runs in one transaction and is audited.
const voidBody = z.object({ index: z.number().int().min(0).max(59), qty: z.number().int().min(1).max(99), reason: z.string().trim().min(2).max(200) });
const mergeBody = z.object({ fromId: z.string().min(1), intoId: z.string().min(1) });
const tablesBody = z.object({ intoId: z.string().min(1), tableIds: z.array(z.string().min(1)).min(1).max(10) });
const STARTED = ['preparing', 'ready', 'served'];

export function restaurantRouter(db: Db) {
  const r = Router();
  const need = (req: Request, perm: string) => { if (!hasPermission(req.auth!.permissions, perm)) throw forbidden(); };
  const kitchen = async (req: Request) => { const p = await productOf(db, req.auth!.tenantId); if (p.slug !== 'restaurant') throw notFound('Route not found'); return p; };
  /** Runs `fn` with hook helpers inside one transaction and writes one audit row. */
  const run = async <T>(req: Request, action: string, entity: string, entityId: string, meta: Record<string, unknown>, fn: (ctx: HookCtx) => T | Promise<T>): Promise<T> => {
    const p = await kitchen(req);
    return await withTransaction(db, async (tx) => { const d = tx as unknown as Db; const ctx = makeHookCtx({ db: d, tenantId: req.auth!.tenantId, userId: req.auth!.userId, product: p }, d);
      const out = await fn(ctx); await d.insert(auditLogs).values({ action, tenantId: req.auth!.tenantId, actorId: req.auth!.userId, entity, entityId, meta }); return out; });
  };
  const orderOf = async (ctx: HookCtx, id: string) => { const o = await ctx.get(id); if (!o || o.entityType !== 'order') ctx.fail(404, 'NOT_FOUND', 'Order not found'); return o!; };
  const freeTable = async (ctx: HookCtx, tableId: unknown, except: string) => {
    if (!tableId) return; const busy = (await flatMapSeq(LIVE, async (status) => await ctx.find('order', { tableId: String(tableId), status }))).some((o) => o.id !== except); if (busy) return;
    const t = await ctx.get(String(tableId)); if (t?.data.status === 'occupied') await ctx.patch(t.id, { status: 'free' });
  };

  /* ---- void part of a line with a reason (before payment): totals are worked out again, stock already taken comes back ---- */
  r.post('/orders/:id/void', async (req, res, next) => { try {
    need(req, 'orders.update'); const b = voidBody.parse(req.body); const id = String(req.params.id);
    const out = await run(req, 'order.item_voided', 'order', id, { index: b.index, qty: b.qty, reason: b.reason }, async (ctx) => {
      const o = await orderOf(ctx, id); const d = o.data;
      if (d.paymentStatus === 'paid' || !LIVE.includes(String(d.status))) ctx.fail(409, 'NOT_EDITABLE', 'Items can only be voided on an open, unpaid order');
      const items = [...(d.items as OItem[])]; const line = items[b.index]; if (!line) ctx.fail(404, 'NOT_FOUND', 'Item not found on this order');
      if (b.qty > line.qty) ctx.fail(409, 'VOID_TOO_MANY', `Only ${line.qty} on this line`);
      const left = line.qty - b.qty; const share = b.qty / line.qty;
      const voided = { ...line, qty: b.qty, lineTotal: line.unitPrice * b.qty, ...(line.parts ? { parts: line.parts.map((p) => ({ ...p, qty: Math.round(p.qty * share) })).filter((p) => p.qty > 0) } : {}) };
      if (left) items[b.index] = { ...line, qty: left, lineTotal: line.unitPrice * left, ...(line.parts ? { parts: line.parts.map((p) => ({ ...p, qty: p.qty - Math.round(p.qty * share) })) } : {}) }; else items.splice(b.index, 1);
      if (!items.length) ctx.fail(409, 'LAST_ITEM', 'This is the last item: cancel the order instead');
      const sub = items.reduce((a, i) => a + i.lineTotal, 0); const pts = Number(d.pointsDiscount ?? 0); if (pts > sub) ctx.fail(409, 'REDEEM_TOO_HIGH', 'The redeemed points are worth more than what is left; cancel the order instead');
      const totals = orderTotals(ctx, items, { discount: Math.min(Number(d.discount ?? 0), sub - pts), pointsDiscount: pts, serviceBp: Number(d.serviceBp ?? 0), taxBp: Number(d.taxBp ?? 0) });
      const voids = [...((d.voids as unknown[]) ?? []), { name: line.name, qty: b.qty, amount: voided.lineTotal, reason: b.reason, at: ctx.now.toISOString() }];
      await ctx.patch(o.id, { ...totals, voids });
      if (STARTED.includes(String(d.status))) await moveStock(ctx, { id: o.id, code: o.code, data: { ...d, items: [voided] } }, 'in');
      for (const t of await ctx.find('kitchenTicket', { orderId: o.id })) if (!['bumped', 'cancelled'].includes(String(t.data.status))) { // the kitchen sees the smaller quantity at once
        const lines = (t.data.lines as { name: string; qty: number }[]).map((l) => ({ ...l })); const k = lines.findIndex((l) => l.name === line.name && l.qty >= b.qty);
        if (k >= 0) { lines[k].qty -= b.qty; await ctx.patch(t.id, { lines: lines.filter((l) => l.qty > 0) }); if (!lines.some((l) => l.qty > 0)) await ctx.patch(t.id, { status: 'cancelled' }); }
      }
      return (await ctx.get(o.id))!;
    });
    res.json({ data: publicRow(out) });
  } catch (e) { next(e); } });

  /* ---- merge bill `fromId` into `intoId`: the items move, the first order is closed as merged, the kitchen keeps cooking ---- */
  r.post('/orders/merge', async (req, res, next) => { try {
    need(req, 'orders.update'); const b = mergeBody.parse(req.body); if (b.fromId === b.intoId) throw new HttpError(400, 'VALIDATION_ERROR', 'Choose two different orders');
    const out = await run(req, 'order.merged', 'order', b.intoId, { fromId: b.fromId }, async (ctx) => {
      const from = await orderOf(ctx, b.fromId), into = await orderOf(ctx, b.intoId);
      for (const o of [from, into]) if (o.data.paymentStatus === 'paid' || !LIVE.includes(String(o.data.status))) ctx.fail(409, 'NOT_EDITABLE', 'Only open, unpaid orders can be merged');
      if (from.data.redeemPoints) ctx.fail(409, 'HAS_POINTS', 'An order that used points cannot be merged');
      const fs = STARTED.includes(String(from.data.status)), is = STARTED.includes(String(into.data.status));
      if (fs && !is) ctx.fail(409, 'MERGE_ORDER', 'Merge into the order that is already in the kitchen');
      const items = [...(into.data.items as OItem[]), ...(from.data.items as OItem[])];
      const totals = orderTotals(ctx, items, { discount: Number(into.data.discount ?? 0) + Number(from.data.discount ?? 0), pointsDiscount: Number(into.data.pointsDiscount ?? 0), serviceBp: Number(into.data.serviceBp ?? 0), taxBp: Number(into.data.taxBp ?? 0) });
      await ctx.patch(into.id, totals);
      if (is && !fs) await moveStock(ctx, { id: into.id, code: into.code, data: { ...into.data, items: from.data.items } }, 'out'); // the merged items were not taken from stock yet
      const tickets = await ctx.find('kitchenTicket', { orderId: from.id });
      if (from.data.status === 'held' && into.data.status !== 'held') await createTickets(ctx, { ...from, id: into.id, data: from.data }); // a parked order joins a live one: now it is cooked
      else for (const t of tickets) await ctx.patch(t.id, { orderId: into.id });
      if (from.data.status === 'held' && into.data.status !== 'held') await cancelTickets(ctx, from.id);
      await ctx.patch(from.id, { status: 'cancelled', cancelReason: `merged into ${into.code}`, mergedIntoId: into.id });
      if (from.data.tableId !== into.data.tableId) await freeTable(ctx, from.data.tableId, from.id);
      return (await ctx.get(into.id))!;
    });
    res.json({ data: publicRow(out) });
  } catch (e) { next(e); } });

  /* ---- join tables for a big party (the others follow the first) and split them again ---- */
  r.post('/tables/merge', async (req, res, next) => { try {
    need(req, 'tables.update'); const b = tablesBody.parse(req.body);
    const out = await run(req, 'table.merged', 'restaurantTable', b.intoId, { tableIds: b.tableIds }, async (ctx) => {
      const main = await ctx.get(b.intoId); if (!main || main.entityType !== 'restaurantTable') ctx.fail(404, 'NOT_FOUND', 'Table not found');
      if (main!.data.status === 'out_of_service' || main!.data.mergedIntoId) ctx.fail(409, 'TABLE_UNAVAILABLE', 'This table cannot take others');
      for (const id of b.tableIds) {
        const t = await ctx.get(id); if (!t || t.entityType !== 'restaurantTable' || id === main!.id) ctx.fail(400, 'VALIDATION_ERROR', 'Choose other tables to join');
        if (t!.data.status !== 'free' || t!.data.mergedIntoId) ctx.fail(409, 'TABLE_BUSY', `Table ${t!.data.number} is not free`);
        await ctx.patch(t!.id, { status: 'occupied', mergedIntoId: main!.id });
      }
      if (main!.data.status === 'free') await ctx.patch(main!.id, { status: 'occupied' });
      return (await ctx.find('restaurantTable', { mergedIntoId: main!.id })).length;
    });
    res.json({ data: { joined: out } });
  } catch (e) { next(e); } });
  r.post('/tables/:id/split', async (req, res, next) => { try {
    need(req, 'tables.update'); const id = String(req.params.id);
    const n = await run(req, 'table.split', 'restaurantTable', id, {}, async (ctx) => { const kids = await ctx.find('restaurantTable', { mergedIntoId: id }); if (!kids.length) ctx.fail(409, 'NOT_MERGED', 'No tables are joined to this one');
      for (const k of kids) await ctx.patch(k.id, { mergedIntoId: null, status: 'free' }); return kids.length; });
    res.json({ data: { split: n } });
  } catch (e) { next(e); } });

  /* ---- the floor: tables with what is on them, who is waiting, and today's reservations ---- */
  r.get('/floor', async (req, res, next) => { try {
    const p = await kitchen(req); need(req, 'tables.read'); const t = req.auth!.tenantId; const ctx = makeHookCtx({ db, tenantId: t, userId: req.auth!.userId, product: p }, db);
    const can = (perm: string) => hasPermission(req.auth!.permissions, perm); const today = (await tenantLocalNow(ctx)).date;
    const orders = can('orders.read') ? (await flatMapSeq(LIVE, async (status) => await ctx.find('order', { status }))).filter((o) => o.data.tableId) : [];
    const tables = (await ctx.find('restaurantTable', {})).slice(0, 300).map((x) => ({ id: x.id, number: x.data.number, seats: x.data.seats, zone: x.data.zone ?? '', status: x.data.status, posX: x.data.posX ?? null, posY: x.data.posY ?? null, shape: x.data.shape ?? 'square', mergedIntoId: x.data.mergedIntoId ?? null,
      orders: orders.filter((o) => o.data.tableId === x.id).map((o) => ({ id: o.id, code: o.code, status: o.data.status, total: o.data.total, placedAt: o.data.placedAt, channel: o.data.channel })) }));
    const waiting = can('reservations.read') ? (await flatMapSeq(['waiting', 'notified'], async (status) => await ctx.find('waitlistParty', { status }))).sort((a, b) => a.createdAt.localeCompare(b.createdAt)).map(publicRow) : [];
    const reservations = can('reservations.read') ? (await ctx.find('reservation', { date: today })).filter((x) => ['requested', 'confirmed'].includes(String(x.data.status))).sort((a, b) => String(a.data.time).localeCompare(String(b.data.time))).map(publicRow) : [];
    res.json({ data: { tables: tables.sort((a, b) => String(a.number).localeCompare(String(b.number), undefined, { numeric: true })), waiting, reservations, today } });
  } catch (e) { next(e); } });

  /* ---- the QR code of every table (tables made before codes existed get one now) ---- */
  r.post('/tables/qr', async (req, res, next) => { try {
    need(req, 'tables.update'); const rows = await run(req, 'table.qr_codes', 'restaurantTable', '', {}, async (ctx) => await mapSeq((await ctx.find('restaurantTable', {})).slice(0, 300), async (x) => {
      if (!x.data.qrToken) await ctx.patch(x.id, { qrToken: newQrToken() }); const y = (await ctx.get(x.id))!; return { id: y.id, number: y.data.number, zone: y.data.zone ?? '', token: y.data.qrToken }; }));
    res.json({ data: rows.sort((a, b) => String(a.number).localeCompare(String(b.number), undefined, { numeric: true })) });
  } catch (e) { next(e); } });

  /* ---- theoretical (what the recipes of the orders sold use) against actual (that plus waste and count losses), per ingredient ---- */
  r.get('/usage', async (req, res, next) => { try {
    const p = await kitchen(req); need(req, 'stock.read'); const t = req.auth!.tenantId; const ctx = makeHookCtx({ db, tenantId: t, userId: req.auth!.userId, product: p }, db);
    const day = (v: unknown) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : undefined); const today = (await tenantLocalNow(ctx)).date;
    const to = day(req.query.to) ?? today; const from = day(req.query.from) ?? `${today.slice(0, 7)}-01`; if (from > to) throw new HttpError(400, 'VALIDATION_ERROR', 'The start date is after the end date');
    const next1 = new Date(Date.parse(`${to}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
    const branchId = typeof req.query.branchId === 'string' && req.query.branchId ? req.query.branchId : undefined;
    const rows = await ingredientUsage(db, t, from, next1, branchId); const by = new Map<string, { theoretical: number; waste: number; countLoss: number; purchased: number; theoreticalCost: number; lossCost: number }>();
    const get = (id: string) => by.get(id) ?? (by.set(id, { theoretical: 0, waste: 0, countLoss: 0, purchased: 0, theoreticalCost: 0, lossCost: 0 }), by.get(id)!);
    for (const x of rows) { const g = get(x.ingredientId); const q = Number(x.qty), c = Number(x.cost);
      if (x.source === 'order') { g.theoretical += q; g.theoreticalCost += c; } else if (x.source === 'order_return') { g.theoretical -= q; g.theoreticalCost -= c; }
      else if (x.source === 'purchase') g.purchased += q;
      else if (x.type === 'waste') { g.waste += q; g.lossCost += c; } else if (x.type === 'adjust_down') { g.countLoss += q; g.lossCost += c; } else if (x.type === 'adjust_up') { g.countLoss -= q; g.lossCost -= c; } }
    const ings = new Map((await ctx.find('ingredient', {})).slice(0, 2000).map((i) => [i.id, i] as const));
    const list = [...by].filter(([id]) => ings.has(id)).map(([id, g]) => { const i = ings.get(id)!; const actual = g.theoretical + g.waste + g.countLoss;
      return { ingredientId: id, name: i.data.name, unit: i.data.unit, stock: Number(i.data.stock ?? 0), ...g, actual, variance: actual - g.theoretical, variancePct: g.theoretical > 0 ? Math.round(((actual - g.theoretical) / g.theoretical) * 1000) / 10 : null }; })
      .sort((a, b) => b.lossCost - a.lossCost);
    res.json({ data: { from, to, branchId: branchId ?? null, rows: list, theoreticalCost: list.reduce((a, x) => a + x.theoreticalCost, 0), lossCost: list.reduce((a, x) => a + x.lossCost, 0) } });
  } catch (e) { next(e); } });
  return r;
}
export type { RecordRow };
