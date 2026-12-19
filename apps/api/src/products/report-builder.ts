import { createHash } from 'node:crypto';
import { Router } from 'express';
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import { auditLogs, customReports, type CustomReportDef, type Db, withTransaction, getOne } from '@codela/db';
import { requirePermission } from '../auth';
import { HttpError, notFound } from '../errors';
import { advancedReportsOn } from '../entitlements';
import { validateData, type ProductDef, type ReportDef } from './framework';

/* Report builder (CODELA 2.0 phase 4): a business builds its own grouped reports. A built report is a ReportDef - the same shape as the
 * built-in reports in the product definitions - and runs through the same route, permission checks, cache and engine (reportGroups).
 * Nothing here computes a report. A report on the dashboard is one with `pinned` set. */

export type CustomReportRow = typeof customReports.$inferSelect;
export const MAX_REPORTS = 50;
export const CUSTOM_PREFIX = 'cr_';

// ---------- data functions (async for the routes; the Now one is read from inside the shared report route) ----------
const rowsNow = async (db: Db, tenantId: string) => await db.select().from(customReports).where(eq(customReports.tenantId, tenantId)).orderBy(customReports.createdAt, customReports.id);
export async function listCustomReports(db: Db, tenantId: string): Promise<CustomReportRow[]> { return await rowsNow(db, tenantId); }
export async function saveCustomReport(db: Db, tenantId: string, actorId: string, id: string | null, v: { name: string; def: CustomReportDef; pinned: boolean }): Promise<CustomReportRow | undefined> {
  return await withTransaction(db, async (tx) => {
    if (!id && (await rowsNow(tx as unknown as Db, tenantId)).length >= MAX_REPORTS) throw new HttpError(409, 'CONFLICT', 'This business has reached the maximum number of reports');
    const row = id ? await getOne(tx.update(customReports).set({ ...v, updatedAt: new Date().toISOString() }).where(and(eq(customReports.id, id), eq(customReports.tenantId, tenantId))).returning())
      : await getOne(tx.insert(customReports).values({ tenantId, createdBy: actorId, ...v }).returning());
    if (row) await tx.insert(auditLogs).values({ action: id ? 'custom_report.updated' : 'custom_report.created', tenantId, actorId, entity: 'customReport', entityId: row.id, meta: { name: row.name } });
    return row;
  });
}
export async function setPinned(db: Db, tenantId: string, actorId: string, id: string, pinned: boolean): Promise<CustomReportRow | undefined> {
  return await withTransaction(db, async (tx) => {
    const row = await getOne(tx.update(customReports).set({ pinned, updatedAt: new Date().toISOString() }).where(and(eq(customReports.id, id), eq(customReports.tenantId, tenantId))).returning());
    if (row) await tx.insert(auditLogs).values({ action: pinned ? 'custom_report.pinned' : 'custom_report.unpinned', tenantId, actorId, entity: 'customReport', entityId: id, meta: { name: row.name } });
    return row;
  });
}
export async function deleteCustomReport(db: Db, tenantId: string, actorId: string, id: string): Promise<boolean> {
  return await withTransaction(db, async (tx) => {
    const row = await getOne(tx.delete(customReports).where(and(eq(customReports.id, id), eq(customReports.tenantId, tenantId))).returning());
    if (row) await tx.insert(auditLogs).values({ action: 'custom_report.deleted', tenantId, actorId, entity: 'customReport', entityId: id, meta: { name: row.name, def: row.def } });
    return !!row;
  });
}

// ---------- as report definitions ----------
/** The ReportDef of a built report. Its key carries a short hash of the definition, so an edited report never reads the old cached figures. */
export function asReportDef(r: Pick<CustomReportRow, 'id' | 'name' | 'def'>): ReportDef {
  const hash = createHash('sha256').update(JSON.stringify(r.def)).digest('hex').slice(0, 8);
  return { key: `${CUSTOM_PREFIX}${r.id}_${hash}`, labelAr: r.name, labelEn: r.name, ...r.def };
}
/** The business's built reports as report definitions (all of them, or only those on the dashboard), for the shared dashboard / report routes. */
export async function customReportDefs(db: Db, tenantId: string, p: ProductDef, opts: { pinnedOnly?: boolean } = {}): Promise<(ReportDef & { pinned: boolean; customId: string })[]> {
  return (await rowsNow(db, tenantId)).filter((r) => (!opts.pinnedOnly || r.pinned) && p.entities.some((e) => e.key === r.def.entity)).map((r) => ({ ...asReportDef(r), pinned: r.pinned, customId: r.id }));
}
/** A built report by its key (`cr_<id>` with or without the hash), or undefined. */
export async function customReportByKey(db: Db, tenantId: string, p: ProductDef, key: string): Promise<ReportDef | undefined> {
  if (!key.startsWith(CUSTOM_PREFIX)) return undefined; const id = key.slice(CUSTOM_PREFIX.length).split('_')[0];
  return (await customReportDefs(db, tenantId, p)).find((r) => r.customId === id);
}

/** Checks a definition against the business's product: known entity and fields, a number to add up, filter values of each field's own type. */
export function validateReportDef(p: ProductDef, d: CustomReportDef): CustomReportDef {
  const refuse = (path: string, m: string): never => { throw new HttpError(400, 'VALIDATION_ERROR', m, { [path]: [m] }); };
  const def = p.entities.find((e) => e.key === d.entity) ?? refuse('entity', 'Unknown entity');
  const g = def.fields[d.groupBy]; if (!g || g.type === 'lines' || g.type === 'text') refuse('groupBy', 'Choose a field to group by');
  let field: string | undefined;
  if (d.agg === 'sum') { const f = d.field ? def.fields[d.field] : undefined; if (!f || !['int', 'money'].includes(f.type)) refuse('field', 'Choose a number or amount to add up'); field = d.field; }
  const where: CustomReportDef['where'] = {};
  for (const [k, v] of Object.entries(d.where ?? {}).slice(0, 5)) {
    const f = def.fields[k]; if (!f || f.type === 'lines') refuse(`where.${k}`, 'Unknown field');
    const one = (x: unknown) => { const r = validateData({ fields: { [k]: { ...f, required: false, readonly: false } } }, { [k]: x }, { partial: true }); if (r.errors[k] || r.data[k] === undefined || r.data[k] === null) refuse(`where.${k}`, 'Invalid input'); return r.data[k] as string | number | boolean; };
    where[k] = Array.isArray(v) ? (v.length ? v.slice(0, 20).map((x) => one(x) as string | number) : refuse(`where.${k}`, 'Invalid input')) : one(v);
  }
  return { entity: def.key, groupBy: d.groupBy, agg: d.agg, ...(field ? { field } : {}), ...(Object.keys(where).length ? { where } : {}) };
}

// ---------- routes (managed from the reports page) ----------
const scalar = z.union([z.string().max(200), z.number(), z.boolean()]);
const body = z.object({ name: z.string().trim().min(1).max(120), pinned: z.boolean().default(false),
  def: z.object({ entity: z.string().max(60), groupBy: z.string().max(60), agg: z.enum(['count', 'sum']), field: z.string().max(60).optional(), where: z.record(z.string().max(60), z.union([scalar, z.array(z.union([z.string().max(200), z.number()])).max(20)])).optional() }) });
export function reportBuilderRouter(db: Db, productOf: (db: Db, tenantId: string) => Promise<ProductDef>) {
  const r = Router(); const guard = requirePermission('tenant.settings');
  r.get('/custom-reports', guard, async (req, res, next) => { try { res.json({ data: await listCustomReports(db, req.auth!.tenantId), meta: { maxReports: MAX_REPORTS, advancedReports: await advancedReportsOn(db, req.auth!.tenantId) } }); } catch (e) { next(e); } });
  const save = (id: string | null) => async (req: import('express').Request, res: import('express').Response, next: import('express').NextFunction) => {
    try {
      const t = req.auth!.tenantId; const b = body.parse(req.body); const def = validateReportDef(await productOf(db, t), b.def as CustomReportDef);
      const row = await saveCustomReport(db, t, req.auth!.userId, id, { name: b.name, def, pinned: b.pinned }); if (!row) throw notFound('Report not found');
      res.status(id ? 200 : 201).json({ data: { ...row, key: asReportDef(row).key } });
    } catch (e) { next(e); }
  };
  r.post('/custom-reports', guard, save(null));
  r.put('/custom-reports/:id', guard, (req, res, next) => save(String(req.params.id))(req, res, next));
  r.patch('/custom-reports/:id/pin', guard, async (req, res, next) => {
    try { const b = z.object({ pinned: z.boolean() }).parse(req.body); const row = await setPinned(db, req.auth!.tenantId, req.auth!.userId, String(req.params.id), b.pinned); if (!row) throw notFound('Report not found'); res.json({ data: row }); } catch (e) { next(e); }
  });
  r.delete('/custom-reports/:id', guard, async (req, res, next) => {
    try { if (!(await deleteCustomReport(db, req.auth!.tenantId, req.auth!.userId, String(req.params.id)))) throw notFound('Report not found'); res.json({ data: { ok: true } }); } catch (e) { next(e); }
  });
  return r;
}
