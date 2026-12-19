import { Router, type Request } from 'express';
import { z } from 'zod';
import { hasPermission } from '@codela/shared';
import type { Db } from '@codela/db';
import { HttpError, forbidden, notFound } from './errors';
import { productOf } from './products/routes';
import { createRecord, getRecord, makeHookCtx, publicRow, stockByBranch } from './products/store';
import { segmentCustomers } from './products/defs/booking-more';
import { withTransaction } from '@codela/db';

// Salon (plan 7.6): who a segment reaches before a campaign is sent, stock per branch, and moving stock between branches.
const transfer = z.object({ productId: z.string().min(1), fromBranchId: z.string().optional(), toBranchId: z.string().optional(), qty: z.number().int().min(1).max(100000), note: z.string().max(200).optional() });

export function bookingRouter(db: Db) {
  const r = Router();
  const can = (req: Request, perm: string) => hasPermission(req.auth!.permissions, perm);
  const need = (req: Request, perm: string) => { if (!can(req, perm)) throw forbidden(); };
  const salon = async (req: Request) => { const p = await productOf(db, req.auth!.tenantId); if (p.slug !== 'booking') throw notFound('Route not found'); return p; };
  const ctxOf = (req: Request, p: Awaited<ReturnType<typeof salon>>, d: Db = db) => ({ db: d, tenantId: req.auth!.tenantId, userId: req.auth!.userId, product: p });

  /* ---- the customers a segment matches now (count + the first 200, best customers first) ---- */
  r.get('/segments/:id/customers', async (req, res, next) => { try {
    const p = await salon(req); need(req, 'campaigns.read');
    const seg = await getRecord(db, req.auth!.tenantId, String(req.params.id)); if (!seg || seg.entityType !== 'customerSegment') throw notFound('Segment not found');
    const all = await segmentCustomers(makeHookCtx(ctxOf(req, p), db), seg); const reachable = all.filter((c) => c.acceptsMarketing !== false);
    res.json({ data: { count: all.length, reachable: reachable.length, withEmail: reachable.filter((c) => c.email).length, withPhone: reachable.filter((c) => c.phone).length,
      rows: all.slice(0, 200).map((c) => ({ id: c.id, code: c.code, name: c.name, phone: c.phone ?? null, email: c.email ?? null, optedOut: c.acceptsMarketing === false, visits: c.visits, spend: c.spend, lastVisit: c.lastVisit })) } });
  } catch (e) { next(e); } });

  /* ---- stock per product and branch (the ledger is the only source; "main" = movements with no branch) ---- */
  r.get('/stock', async (req, res, next) => { try {
    const p = await salon(req); need(req, 'inventory.read'); const t = req.auth!.tenantId; const hk = makeHookCtx(ctxOf(req, p), db);
    const rows = await stockByBranch(db, t); const products = (await hk.find('product', {})).slice(0, 1000); const branches = (await hk.find('branch', {})).slice(0, 100);
    res.json({ data: { branches: branches.map((b) => ({ id: b.id, name: b.data.name })), products: products.map((x) => ({ id: x.id, name: x.data.name, unit: x.data.unit ?? null, lowStockAt: Number(x.data.lowStockAt ?? 0), total: Number(x.data.stock ?? 0),
      byBranch: Object.fromEntries(rows.filter((s) => s.productId === x.id).map((s) => [s.branchId ?? 'main', Number(s.qty)])) })).sort((a, b) => String(a.name).localeCompare(String(b.name))) } });
  } catch (e) { next(e); } });

  /* ---- move stock from one branch to another: an "out" there and an "in" here, in one transaction (the total does not change) ---- */
  r.post('/stock/transfer', async (req, res, next) => { try {
    const p = await salon(req); need(req, 'inventory.create'); const b = transfer.parse(req.body);
    if ((b.fromBranchId ?? '') === (b.toBranchId ?? '')) throw new HttpError(400, 'VALIDATION_ERROR', 'Choose two different branches');
    const prod = await getRecord(db, req.auth!.tenantId, b.productId); if (!prod || prod.entityType !== 'product') throw notFound('Product not found');
    for (const id of [b.fromBranchId, b.toBranchId]) if (id) { const x = await getRecord(db, req.auth!.tenantId, id); if (!x || x.entityType !== 'branch') throw notFound('Branch not found'); }
    const def = p.entities.find((e) => e.key === 'stockMovement')!;
    const made = await withTransaction(db, async (tx) => { const k = ctxOf(req, p, tx as unknown as Db); const note = b.note ? ` — ${b.note}` : '';
      const out = await createRecord(k, def, { productId: b.productId, type: 'out', qty: b.qty, ...(b.fromBranchId ? { branchId: b.fromBranchId } : {}), reason: `Transfer${note}` });
      const inn = await createRecord(k, def, { productId: b.productId, type: 'in', qty: b.qty, ...(b.toBranchId ? { branchId: b.toBranchId } : {}), reason: `Transfer ${out.code}${note}` });
      return [out, inn]; });
    res.status(201).json({ data: made.map(publicRow) });
  } catch (e) { next(e); } });
  return r;
}
