import { Router, type Request } from 'express';
import { z } from 'zod';
import { hasPermission } from '@codela/shared';
import type { Db } from '@codela/db';
import { HttpError, forbidden, notFound } from './errors';
import { productOf } from './products/routes';
import { repoFor } from './products/repo';
import { createRecord, getRecord, makeHookCtx, publicRow } from './products/store';
import { tenantLocalNow, type RecordRow } from './products/framework';

// Phase 2 (plan 7.5): building an instalment schedule for a sale deal or a rental contract, and the collections board (due / overdue).
const DATE = /^\d{4}-\d{2}-\d{2}$/;
/** Same day number n months later; a 31st falls on the last day of a shorter month (never rolls into the next month). */
export function addMonths(d: string, n: number): string {
  const [y, m, day] = d.split('-').map(Number); const t = (m - 1) + n; const yy = y + Math.floor(t / 12); const mm = ((t % 12) + 12) % 12;
  const last = new Date(Date.UTC(yy, mm + 1, 0)).getUTCDate();
  return `${String(yy).padStart(4, '0')}-${String(mm + 1).padStart(2, '0')}-${String(Math.min(day, last)).padStart(2, '0')}`;
}
/** Split `total` into `n` parts in minor units; the first parts are equal and the last one absorbs the remainder, so the parts always add up exactly. */
export function splitAmount(total: number, n: number): number[] { const base = Math.floor(total / n); return Array.from({ length: n }, (_, i) => (i === n - 1 ? total - base * (n - 1) : base)); }

const body = z.object({ dealId: z.string().optional(), contractId: z.string().optional(), downPayment: z.number().int().min(0).default(0), count: z.number().int().min(1).max(240).optional(), everyMonths: z.number().int().min(1).max(12).default(1), firstDueDate: z.string().regex(DATE).optional() });

export function realestateRouter(db: Db) {
  const r = Router();
  const can = (req: Request, perm: string) => hasPermission(req.auth!.permissions, perm);
  const need = (req: Request, perm: string) => { if (!can(req, perm)) throw forbidden(); };
  const estate = (req: Request) => { const p = productOf(db, req.auth!.tenantId); if (p.slug !== 'realestate') throw notFound('Route not found'); return p; };
  const ctxOf = (req: Request, p: ReturnType<typeof estate>, d: Db = db) => ({ db: d, tenantId: req.auth!.tenantId, userId: req.auth!.userId, product: p });

  /* ---- generate the schedule: down payment + equal instalments for a sale deal; one rent instalment per month for a contract ---- */
  r.post('/schedule', (req, res, next) => { try {
    const p = estate(req); need(req, 'installments.create'); const b = body.parse(req.body);
    if (!!b.dealId === !!b.contractId) throw new HttpError(400, 'VALIDATION_ERROR', 'Provide exactly one of dealId or contractId');
    const owner = getRecord(db, req.auth!.tenantId, String(b.dealId ?? b.contractId));
    if (!owner || owner.entityType !== (b.dealId ? 'saleDeal' : 'rentalContract')) throw notFound('Deal or contract not found');
    if (['cancelled', 'ended', 'terminated'].includes(String(owner.data.status))) throw new HttpError(409, 'NOT_AVAILABLE', 'This deal or contract is closed');
    const made = db.transaction((tx) => {
      const t = tx as unknown as Db; const k = ctxOf(req, p, t); const hk = makeHookCtx(k, t); const def = p.entities.find((e) => e.key === 'installment')!;
      const ref = b.dealId ? { dealId: owner.id } : { contractId: owner.id };
      if (hk.find('installment', ref).some((i) => i.data.status !== 'cancelled')) throw new HttpError(409, 'SCHEDULE_EXISTS', 'This deal or contract already has an instalment schedule');
      const rows: { kind: string; dueDate: string; amount: number }[] = [];
      if (b.dealId) {
        const total = Number(owner.data.price); const first = b.firstDueDate ?? tenantLocalNow({ db: t, tenantId: k.tenantId, now: new Date() }).date;
        if (b.downPayment > total) throw new HttpError(400, 'VALIDATION_ERROR', 'The down payment cannot be more than the price');
        if (b.downPayment > 0) rows.push({ kind: 'down_payment', dueDate: first, amount: b.downPayment });
        const rest = total - b.downPayment;
        if (rest > 0) { if (!b.count) throw new HttpError(400, 'VALIDATION_ERROR', 'Enter the number of instalments'); splitAmount(rest, b.count).forEach((amount, i) => rows.push({ kind: 'installment', dueDate: addMonths(first, (b.downPayment > 0 ? i + 1 : i) * b.everyMonths), amount })); }
      } else {
        const start = String(owner.data.startDate), end = String(owner.data.endDate); let n = 0; while (addMonths(start, n) < end && n < 240) n++;
        for (let i = 0; i < n; i++) rows.push({ kind: 'rent', dueDate: addMonths(start, i), amount: Number(owner.data.monthlyRent) });
      }
      if (!rows.length) throw new HttpError(400, 'VALIDATION_ERROR', 'Nothing to schedule');
      return rows.map((x, i) => createRecord(k, def, { ...ref, kind: x.kind, seq: i + 1, dueDate: x.dueDate, amount: x.amount }));
    });
    res.status(201).json({ data: made.map(publicRow) });
  } catch (e) { next(e); } });

  /* ---- collections board: what is overdue, what is coming, with the client and the amount still owed ---- */
  r.get('/collections', (req, res, next) => { try {
    const p = estate(req); need(req, 'installments.read'); void p;
    const today = tenantLocalNow({ db, tenantId: req.auth!.tenantId, now: new Date() }).date; const scope = req.query.scope === 'upcoming' ? 'upcoming' : 'overdue';
    const days = Math.min(365, Math.max(1, Number(req.query.days) || 30)); const until = new Date(Date.parse(`${today}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
    const repo = repoFor(db, req.auth!.tenantId); const rows = repo.installmentsOpen(scope === 'overdue' ? { before: today } : { from: today, to: until });
    const cache = new Map<string, RecordRow | undefined>(); const nm = (id: unknown) => { const k = String(id ?? ''); if (!k) return null; if (!cache.has(k)) cache.set(k, getRecord(db, req.auth!.tenantId, k)); return cache.get(k)?.data.name ?? null; };
    const items = rows.map((x) => { const left = Number(x.data.amount) - Number(x.data.paidAmount ?? 0); const due = String(x.data.dueDate);
      return { id: x.id, code: x.code, kind: x.data.kind, dueDate: due, amount: x.data.amount, paidAmount: x.data.paidAmount ?? 0, remaining: left, status: x.data.status, clientId: x.data.clientId ?? null, clientName: nm(x.data.clientId), dealId: x.data.dealId ?? null, contractId: x.data.contractId ?? null,
        daysLate: scope === 'overdue' ? Math.round((Date.parse(today) - Date.parse(due)) / 86_400_000) : 0 }; });
    res.json({ data: { scope, today, items, total: items.reduce((a, i) => a + i.remaining, 0), capped: rows.length >= 200 } });
  } catch (e) { next(e); } });
  return r;
}
