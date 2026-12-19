import type { Router } from 'express';
import { z } from 'zod';
import type { Db } from '@codela/db';
import { conflict, notFound } from './errors';
import { assertWritable } from './entitlements';
import { requirePermission } from './auth';
import { productOf } from './products/routes';
import { createRecord, getRecord, listRecords, makeHookCtx } from './products/store';
import { translateMessage } from './messages-ar';

/**
 * Build (plan 14.2) screens that act on several records at once:
 * - a website request (quote, inspection or question) becomes a quotation: the client is found by phone or added, and the quotation form opens filled;
 * - the crew attendance of one site for one day: every worker assigned there, with their hours, saved in one go (each line books its labour cost).
 * All rules stay in the entity hooks; these routes only gather and hand over.
 */
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const attendanceBody = z.object({ projectId: z.string().min(1).max(64), date: day, entries: z.array(z.object({ workerId: z.string().min(1).max(64), hours: z.number().int().min(1).max(24) })).min(1).max(200) });

export function buildRoutes(r: Router, db: Db) {
  const buildOnly = async (tenantId: string) => { const p = await productOf(db, tenantId); if (p.slug !== 'construction') throw notFound('Not available'); return p; };

  r.post('/tenant/build/quote-requests/:id/convert', requirePermission('quotations.create'), async (req, res, next) => {
    try {
      const a = req.auth!; const p = await buildOnly(a.tenantId); await assertWritable(db, a.tenantId); const rq = await getRecord(db, a.tenantId, String(req.params.id));
      if (!rq || rq.entityType !== 'quoteRequest') throw notFound('Request not found'); if (rq.data.quotationId) throw conflict('This request already has a quotation');
      const c = makeHookCtx({ db, tenantId: a.tenantId, userId: a.userId, product: p }, db); const phone = String(rq.data.phone);
      const clientDef = p.entities.find((e) => e.key === 'client')!;
      const clientId = (await c.find('client', { phone }))[0]?.id ?? (await createRecord({ db, tenantId: a.tenantId, userId: a.userId, product: p }, clientDef, { name: rq.data.name, phone, ...(rq.data.email ? { email: rq.data.email } : {}) })).id;
      const title = [rq.data.projectType, rq.data.location].filter(Boolean).join(' — ') || String(rq.data.name);
      res.json({ data: { clientId, prefill: { requestId: rq.id, clientId, title, ...(rq.data.message ? { notes: rq.data.message } : {}) } } });
    } catch (e) { next(e); }
  });

  /** Who should be on this site that day (assigned workers first, then the other active workers) and what is already recorded. */
  r.get('/tenant/build/attendance', requirePermission('workLogs.read'), async (req, res, next) => {
    try {
      const a = req.auth!; const p = await buildOnly(a.tenantId); const projectId = String(req.query.projectId ?? ''); const date = day.parse(req.query.date);
      const pj = await getRecord(db, a.tenantId, projectId); if (!pj || pj.entityType !== 'project') throw notFound('Project not found');
      const def = (k: string) => p.entities.find((e) => e.key === k)!; const page = { page: 1, pageSize: 500, params: {} as Record<string, string> };
      const assigned = new Set((await listRecords(db, a.tenantId, def('assignment'), { forced: { projectId }, ...page })).rows.filter((x) => String(x.data.startDate) <= date && date <= String(x.data.endDate)).map((x) => String(x.data.workerId)));
      const logs = (await listRecords(db, a.tenantId, def('workLog'), { forced: { date }, ...page })).rows;
      const workers = (await listRecords(db, a.tenantId, def('worker'), { forced: { active: true }, ...page, sort: 'name', dir: 'asc' })).rows;
      res.json({ data: { date, project: { id: pj.id, name: pj.data.name, status: pj.data.status },
        workers: workers.map((w) => { const log = logs.find((l) => l.data.workerId === w.id);
          return { id: w.id, name: w.data.name, trade: w.data.trade ?? null, dailyRate: w.data.dailyRate, assigned: assigned.has(w.id), logged: log ? { hours: log.data.hours, cost: log.data.cost, projectId: log.data.projectId, here: log.data.projectId === projectId } : null }; })
          .sort((x, y) => Number(y.assigned) - Number(x.assigned)) } });
    } catch (e) { next(e); }
  });

  /** Saves the day: one work log per worker. Each line on its own, so a worker already recorded that day is reported and the rest still go through. */
  r.post('/tenant/build/attendance', requirePermission('workLogs.create'), async (req, res, next) => {
    try {
      const a = req.auth!; const p = await buildOnly(a.tenantId); await assertWritable(db, a.tenantId); const b = attendanceBody.parse(req.body); const def = p.entities.find((e) => e.key === 'workLog')!;
      const saved: string[] = []; const failed: { workerId: string; error: string; errorAr: string }[] = [];
      for (const it of b.entries) {
        try { await createRecord({ db, tenantId: a.tenantId, userId: a.userId, product: p }, def, { workerId: it.workerId, projectId: b.projectId, date: b.date, hours: it.hours }); saved.push(it.workerId); }
        catch (e) { const m = (e as Error).message; failed.push({ workerId: it.workerId, error: m, errorAr: translateMessage(m) ?? m }); }
      }
      res.status(saved.length ? 201 : 200).json({ data: { saved, failed } });
    } catch (e) { next(e); }
  });
}
