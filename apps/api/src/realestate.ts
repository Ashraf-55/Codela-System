import { Router, type Request } from 'express';
import { runJob } from './jobs';
import { z } from 'zod';
import { releaseExpiredHolds } from './products/defs/realestate-more';
import { hasPermission } from '@codela/shared';
import type { Db } from '@codela/db';
import { HttpError, forbidden, notFound } from './errors';
import { productOf } from './products/routes';
import { repoFor } from './products/repo';
import { createRecord, expiredHolds, getRecord, makeHookCtx, publicRow } from './products/store';
import { tenantLocalNow, type RecordRow } from './products/framework';

// Phase 2 (plan 7.5): building an instalment schedule for a sale deal or a rental contract, and the collections board (due / overdue).
const DATE = /^\d{4}-\d{2}-\d{2}$/;
export { addMonths, splitAmount } from './products/shared/estate-math';

import { withTransaction } from '@codela/db';
import { mapSeq } from './async-seq';
import { addMonths, splitAmount } from './products/shared/estate-math';

const body = z.object({ dealId: z.string().optional(), contractId: z.string().optional(), downPayment: z.number().int().min(0).default(0), count: z.number().int().min(1).max(240).optional(), everyMonths: z.number().int().min(1).max(12).default(1), firstDueDate: z.string().regex(DATE).optional() });

export function realestateRouter(db: Db) {
  const r = Router();
  const can = (req: Request, perm: string) => hasPermission(req.auth!.permissions, perm);
  const need = (req: Request, perm: string) => { if (!can(req, perm)) throw forbidden(); };
  const estate = async (req: Request) => { const p = await productOf(db, req.auth!.tenantId); if (p.slug !== 'realestate') throw notFound('Route not found'); return p; };
  const ctxOf = (req: Request, p: Awaited<ReturnType<typeof estate>>, d: Db = db) => ({ db: d, tenantId: req.auth!.tenantId, userId: req.auth!.userId, product: p });

  /* ---- generate the schedule: down payment + equal instalments for a sale deal; one rent instalment per month for a contract ---- */
  r.post('/schedule', async (req, res, next) => { try {
    const p = await estate(req); need(req, 'installments.create'); const b = body.parse(req.body);
    if (!!b.dealId === !!b.contractId) throw new HttpError(400, 'VALIDATION_ERROR', 'Provide exactly one of dealId or contractId');
    const owner = await getRecord(db, req.auth!.tenantId, String(b.dealId ?? b.contractId));
    if (!owner || owner.entityType !== (b.dealId ? 'saleDeal' : 'rentalContract')) throw notFound('Deal or contract not found');
    if (['cancelled', 'ended', 'terminated'].includes(String(owner.data.status))) throw new HttpError(409, 'NOT_AVAILABLE', 'This deal or contract is closed');
    const made = await withTransaction(db, async (tx) => {
      const t = tx as unknown as Db; const k = ctxOf(req, p, t); const hk = makeHookCtx(k, t); const def = p.entities.find((e) => e.key === 'installment')!;
      const ref = b.dealId ? { dealId: owner.id } : { contractId: owner.id };
      if ((await hk.find('installment', ref)).some((i) => i.data.status !== 'cancelled')) throw new HttpError(409, 'SCHEDULE_EXISTS', 'This deal or contract already has an instalment schedule');
      const rows: { kind: string; dueDate: string; amount: number }[] = [];
      if (b.dealId) {
        const total = Number(owner.data.price); const first = b.firstDueDate ?? (await tenantLocalNow({ db: t, tenantId: k.tenantId, now: new Date() })).date;
        if (b.downPayment > total) throw new HttpError(400, 'VALIDATION_ERROR', 'The down payment cannot be more than the price');
        if (b.downPayment > 0) rows.push({ kind: 'down_payment', dueDate: first, amount: b.downPayment });
        const rest = total - b.downPayment;
        if (rest > 0) { if (!b.count) throw new HttpError(400, 'VALIDATION_ERROR', 'Enter the number of instalments'); splitAmount(rest, b.count).forEach((amount, i) => rows.push({ kind: 'installment', dueDate: addMonths(first, (b.downPayment > 0 ? i + 1 : i) * b.everyMonths), amount })); }
      } else {
        const start = String(owner.data.startDate), end = String(owner.data.endDate); let n = 0; while (addMonths(start, n) < end && n < 240) n++;
        for (let i = 0; i < n; i++) rows.push({ kind: 'rent', dueDate: addMonths(start, i), amount: Number(owner.data.monthlyRent) });
      }
      if (!rows.length) throw new HttpError(400, 'VALIDATION_ERROR', 'Nothing to schedule');
      return await mapSeq(rows, async (x, i) => await createRecord(k, def, { ...ref, kind: x.kind, seq: i + 1, dueDate: x.dueDate, amount: x.amount }));
    });
    res.status(201).json({ data: made.map(publicRow) });
  } catch (e) { next(e); } });

  /* ---- collections board: what is overdue, what is coming, with the client and the amount still owed ---- */
  r.get('/collections', async (req, res, next) => { try {
    const p = await estate(req); need(req, 'installments.read'); void p;
    const today = (await tenantLocalNow({ db, tenantId: req.auth!.tenantId, now: new Date() })).date; const scope = req.query.scope === 'upcoming' ? 'upcoming' : 'overdue';
    const days = Math.min(365, Math.max(1, Number(req.query.days) || 30)); const until = new Date(Date.parse(`${today}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
    const repo = repoFor(db, req.auth!.tenantId); const rows = await repo.installmentsOpen(scope === 'overdue' ? { before: today } : { from: today, to: until });
    const cache = new Map<string, RecordRow | undefined>(); const nm = async (id: unknown) => { const k = String(id ?? ''); if (!k) return null; if (!cache.has(k)) cache.set(k, await getRecord(db, req.auth!.tenantId, k)); return cache.get(k)?.data.name ?? null; };
    const items = await mapSeq(rows, async (x) => { const left = Number(x.data.amount) - Number(x.data.paidAmount ?? 0); const due = String(x.data.dueDate);
      return { id: x.id, code: x.code, kind: x.data.kind, dueDate: due, amount: x.data.amount, paidAmount: x.data.paidAmount ?? 0, remaining: left, status: x.data.status, clientId: x.data.clientId ?? null, clientName: await nm(x.data.clientId), dealId: x.data.dealId ?? null, contractId: x.data.contractId ?? null,
        daysLate: scope === 'overdue' ? Math.round((Date.parse(today) - Date.parse(due)) / 86_400_000) : 0 }; });
    res.json({ data: { scope, today, items, total: items.reduce((a, i) => a + i.remaining, 0), capped: rows.length >= 200 } });
  } catch (e) { next(e); } });
  /* ---- the month's money in one place: collected (by method), spent (by category), net; what is overdue and the commissions still owed ---- */
  const month = async (req: Request) => { const m = typeof req.query.month === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(req.query.month) ? req.query.month : (await tenantLocalNow({ db, tenantId: req.auth!.tenantId, now: new Date() })).date.slice(0, 7);
    const [y, mo] = m.split('-').map(Number); return { m, from: `${m}-01`, next: mo === 12 ? `${y + 1}-01-01` : `${y}-${String(mo + 1).padStart(2, '0')}-01` }; };
  r.get('/finance', async (req, res, next) => { try {
    const p = await estate(req); void p; if (!can(req, 'installments.read') && !can(req, 'expenses.read')) throw forbidden();
    const { m, from, next: to } = await month(req); const repo = repoFor(db, req.auth!.tenantId); const today = (await tenantLocalNow({ db, tenantId: req.auth!.tenantId, now: new Date() })).date;
    const collected = can(req, 'installments.read') ? await repo.sumByBetween({ entity: 'installmentPayment', sum: 'amount', by: 'method', dateField: 'paidOn', from, dayAfterTo: to }) : [];
    const spent = can(req, 'expenses.read') ? await repo.sumByBetween({ entity: 'expense', sum: 'amount', by: 'category', dateField: 'date', from, dayAfterTo: to }) : [];
    const overdue = can(req, 'installments.read') ? await repo.installmentsOpen({ before: today }) : [];
    const sum = (xs: { total: number }[]) => xs.reduce((a, x) => a + Number(x.total), 0);
    const commissions = can(req, 'commissions.read') ? await repo.kpi({ key: 'c', labelEn: '', labelAr: '', entity: 'commission', agg: 'sum', field: 'amount', where: { status: 'pending' }, money: true }) : null;
    res.json({ data: { month: m, collected, spent, collectedTotal: sum(collected), spentTotal: sum(spent), net: sum(collected) - sum(spent),
      overdueTotal: overdue.reduce((a, x) => a + Number(x.data.amount) - Number(x.data.paidAmount ?? 0), 0), overdueCount: overdue.length, commissionsPending: commissions } });
  } catch (e) { next(e); } });

  /* ---- monthly target per broker against completed deals of that month ---- */
  r.get('/targets', async (req, res, next) => { try {
    const p = await estate(req); need(req, 'brokers.read'); need(req, 'sales.read');
    const { m, from, next: to } = await month(req); const repo = repoFor(db, req.auth!.tenantId); const def = (k: string) => p.entities.find((e) => e.key === k)!;
    const targets = await repo.each(def('salesTarget'), { params: { month: m } }, 500); const brokers = await repo.each(def('broker'), { params: { active: 'true' } }, 500);
    const done = new Map((await repo.sumByBetween({ entity: 'saleDeal', sum: 'price', by: 'brokerId', dateField: 'completedAt', from, dayAfterTo: to, where: { status: 'completed' } })).map((x) => [x.key, x]));
    const rows = brokers.map((b) => { const t = targets.find((x) => x.data.brokerId === b.id); const d = done.get(b.id); const target = Number(t?.data.target ?? 0); const achieved = Number(d?.total ?? 0);
      return { brokerId: b.id, name: b.data.name, target, dealsTarget: t?.data.dealsTarget ?? null, achieved, deals: d?.count ?? 0, pct: target ? Math.round((achieved / target) * 100) : null, targetId: t?.id ?? null }; })
      .sort((a, b) => (b.pct ?? -1) - (a.pct ?? -1) || b.achieved - a.achieved);
    const target = rows.reduce((a, x) => a + x.target, 0), achieved = rows.reduce((a, x) => a + x.achieved, 0);
    res.json({ data: { month: m, rows, target, achieved, pct: target ? Math.round((achieved / target) * 100) : null } });
  } catch (e) { next(e); } });
  return r;
}

/** Ends unit holds whose time is up across all agencies (every few minutes), so a held unit is back on the website without anyone touching it. */
export function startHoldSweeper(db: Db, everyMs = 5 * 60_000) {
  // P1-6: recorded in job_runs (count = businesses whose expired holds were released), never overlapping
  const tick = () => { void runJob(db, 'estate.holds', async () => {
    const due = await expiredHolds(db, new Date().toISOString()); let n = 0;
    for (const { t, p } of due) { const product = await productOf(db, t); if (product.slug !== 'realestate') continue;
      await withTransaction(db, async (tx) => await releaseExpiredHolds(makeHookCtx({ db: tx as unknown as Db, tenantId: t, userId: null, product }, tx as unknown as Db), p)); n++; }
    return n;
  }); };
  tick(); const t = setInterval(tick, everyMs); t.unref?.(); return t;
}
