import { Router } from 'express';
import { z } from 'zod';
import { and, asc, desc, eq, isNotNull, lte, notInArray } from 'drizzle-orm';
import { auditLogs, customReports, getOne, reportExports, users, withTransaction, type Db, type ReportExportRow, type ReportSchedule } from '@codela/db';
import { fromMinor, hasPermission, minorToNumber } from '@codela/shared';
import { requirePermission } from '../auth';
import { notFound } from '../errors';
import { activeRole } from '../access';
import { advancedReportsOn, requireAdvancedReports } from '../entitlements';
import { notifyTenant } from '../notify';
import { enqueue } from '../outbox';
import { XLSX_TYPE, xlsx, type Cell, type Sheet } from '../xlsx';
import { tenantCurrency, type ProductDef } from './framework';
import { repoFor } from './repo';
import { titles } from './export';
import { asReportDef } from './report-builder';

/* Advanced reports (CODELA 2.0 phase 4): a report the business built can be exported on a schedule. Each run computes the report with the
 * same definition and engine as the reports page (asReportDef + reportGroups), keeps the figures in report_exports, tells the person who set
 * the schedule in the app and by e-mail, and can be downloaded as Excel. It runs with that person's permissions at run time, and only while
 * the business's plan or add-on includes advanced reports (the `advancedReports` entitlement). */

export const EVERY = ['daily', 'weekly', 'monthly'] as const;
export type Every = (typeof EVERY)[number];
export const KEEP_EXPORTS = 30; // per report; older figures are removed when a new run is kept
const BATCH = 100;

/** The next run after `from`: one day, one week or one calendar month later (the end of a shorter month when the day does not exist). */
export function nextRun(every: Every, from: Date): string {
  const d = new Date(from.getTime());
  if (every === 'daily') d.setUTCDate(d.getUTCDate() + 1);
  else if (every === 'weekly') d.setUTCDate(d.getUTCDate() + 7);
  else { const day = d.getUTCDate(); d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() + 1); d.setUTCDate(Math.min(day, new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate())); }
  return d.toISOString();
}

// ---------- data functions ----------
type Row = typeof customReports.$inferSelect;
/** Sets or clears a report's schedule; the first export runs at once (next worker pass). */
export async function setSchedule(db: Db, tenantId: string, actorId: string, id: string, every: Every | null): Promise<Row | undefined> {
  return withTransaction(db, async (tx) => {
    const schedule: ReportSchedule | null = every ? { every, by: actorId } : null;
    const [row] = await tx.update(customReports).set({ schedule, nextRunAt: every ? new Date().toISOString() : null, updatedAt: new Date().toISOString() })
      .where(and(eq(customReports.id, id), eq(customReports.tenantId, tenantId))).returning();
    if (row) await tx.insert(auditLogs).values({ action: every ? 'custom_report.scheduled' : 'custom_report.unscheduled', tenantId, actorId, entity: 'customReport', entityId: id, meta: { name: row.name, ...(every ? { every } : {}) } });
    return row;
  });
}
export async function listExports(db: Db, tenantId: string, reportId?: string) {
  return db.select({ id: reportExports.id, reportId: reportExports.reportId, name: reportExports.name, money: reportExports.money, rows: reportExports.rows, createdAt: reportExports.createdAt }).from(reportExports)
    .where(and(eq(reportExports.tenantId, tenantId), ...(reportId ? [eq(reportExports.reportId, reportId)] : []))).orderBy(desc(reportExports.createdAt)).limit(100);
}
export async function getExport(db: Db, tenantId: string, id: string) {
  return getOne(db.select().from(reportExports).where(and(eq(reportExports.id, id), eq(reportExports.tenantId, tenantId))));
}

/** The figures with readable names: list values in both languages, linked records by name and code, empty as "—". */
async function labelled(db: Db, tenantId: string, p: ProductDef, r: Row, groups: { key: string; value: number }[]): Promise<{ rows: ReportExportRow[]; money: boolean }> {
  const def = p.entities.find((e) => e.key === r.def.entity)!; const g = def.fields[r.def.groupBy];
  const names = g?.type === 'ref' ? await titles(db, tenantId, p, groups.map((x) => x.key)) : new Map<string, string>();
  const rows = groups.map(({ key, value }) => {
    const l = g?.type === 'enum' ? g.valueLabels?.[key] : undefined; const n = names.get(key);
    const blank = key === '' || key === 'null' || key === 'undefined';
    return { key, labelAr: blank ? '—' : l?.[0] ?? (g?.type === 'bool' ? (key === '1' || key === 'true' ? 'نعم' : 'لا') : n ?? key), labelEn: blank ? '—' : l?.[1] ?? (g?.type === 'bool' ? (key === '1' || key === 'true' ? 'Yes' : 'No') : n ?? key), value };
  });
  return { rows, money: r.def.agg === 'sum' && def.fields[r.def.field ?? '']?.type === 'money' };
}
export function exportReportSheet(e: { name: string; money: boolean; rows: ReportExportRow[]; createdAt: string }, ar: boolean, currency: string): Sheet {
  const val = (v: number) => (e.money ? minorToNumber(v, currency) : v); // money figures are minor units of the business's own currency
  const rows: Cell[][] = [[ar ? 'البند' : 'Item', ar ? 'القيمة' : 'Value'], ...e.rows.map((x) => [ar ? x.labelAr : x.labelEn, val(x.value)])];
  rows.push([ar ? 'الإجمالي' : 'Total', e.money ? minorToNumber(e.rows.reduce((a, x) => a + x.value, 0), currency) : e.rows.reduce((a, x) => a + x.value, 0)], [], [ar ? `${e.name} · ${e.createdAt.slice(0, 16).replace('T', ' ')}` : `${e.name} · ${e.createdAt.slice(0, 16).replace('T', ' ')} UTC`]);
  return { name: e.name.slice(0, 31) || 'Report', rtl: ar, rows };
}

/** Why a scheduled report did not run for its owner, or null when it may. */
async function blocked(db: Db, tenantId: string, p: ProductDef, r: Row, by: string): Promise<string | null> {
  const def = p.entities.find((e) => e.key === r.def.entity); if (!def) return 'unknown_entity';
  const access = await activeRole(db, by, tenantId); if (!access) return 'owner_inactive';
  if (!hasPermission(access.permissions, `${def.module}.read`)) return `${def.module}.read`;
  if (def.ownRows && (def.ownRows.roles.includes(access.roleName) || def.ownRows.team?.includes(access.roleName))) return 'own_rows_only'; // company-wide totals over rows this person may not see
  return null;
}

/** One worker pass: every due schedule (oldest first, at most BATCH), each in its own transaction. Returns how many exports were made. */
export async function runReportSchedules(db: Db, productOf: (db: Db, tenantId: string) => Promise<ProductDef>, now = new Date()): Promise<number> {
  const due = await db.select().from(customReports).where(and(isNotNull(customReports.schedule), lte(customReports.nextRunAt, now.toISOString()))).orderBy(asc(customReports.nextRunAt)).limit(BATCH);
  let made = 0;
  for (const r of due) {
    const s = r.schedule!; const next = nextRun(s.every, now);
    try {
      await withTransaction(db, async (d) => {
        await d.update(customReports).set({ nextRunAt: next }).where(eq(customReports.id, r.id)); // the next run is set first: a failing report never runs every minute
        if (!(await advancedReportsOn(d, r.tenantId))) { await d.insert(auditLogs).values({ action: 'custom_report.export_skipped', tenantId: r.tenantId, entity: 'customReport', entityId: r.id, meta: { reason: 'not_included' } }); return; }
        const p = await productOf(d, r.tenantId); const why = await blocked(d, r.tenantId, p, r, s.by);
        if (why) { await d.insert(auditLogs).values({ action: 'custom_report.export_skipped', tenantId: r.tenantId, actorId: s.by, entity: 'customReport', entityId: r.id, meta: { reason: why } }); return; }
        const { rows, money } = await labelled(d, r.tenantId, p, r, await repoFor(d, r.tenantId).report(asReportDef(r)));
        const [e] = await d.insert(reportExports).values({ tenantId: r.tenantId, reportId: r.id, name: r.name, money, rows, createdBy: s.by }).returning();
        const keep = (await d.select({ id: reportExports.id }).from(reportExports).where(eq(reportExports.reportId, r.id)).orderBy(desc(reportExports.createdAt), desc(reportExports.id)).limit(KEEP_EXPORTS)).map((x) => x.id);
        await d.delete(reportExports).where(and(eq(reportExports.tenantId, r.tenantId), eq(reportExports.reportId, r.id), notInArray(reportExports.id, keep)));
        await d.insert(auditLogs).values({ action: 'custom_report.exported', tenantId: r.tenantId, actorId: s.by, entity: 'customReport', entityId: r.id, meta: { exportId: e.id, rows: rows.length } });
        const cur = await tenantCurrency({ db: d, tenantId: r.tenantId }); const fmt = (v: number) => (money ? fromMinor(Math.round(v), cur) : String(v));
        const lines = (ar: boolean) => rows.slice(0, 20).map((x) => `${ar ? x.labelAr : x.labelEn}: ${fmt(x.value)}`).join('\n') + (rows.length > 20 ? (ar ? `\n… و${rows.length - 20} غيرهم` : `\n… and ${rows.length - 20} more`) : '');
        const title = `Scheduled report ready: ${r.name} / تقرير مجدول جاهز: ${r.name}`;
        const body = rows.length ? `${lines(false)}\n\n${lines(true)}` : 'No figures yet / لا توجد أرقام بعد';
        await notifyTenant(d, r.tenantId, 'report_ready', title.slice(0, 200), body.slice(0, 1000), s.by);
        const email = (await getOne(d.select({ e: users.email }).from(users).where(eq(users.id, s.by))))?.e;
        if (email) await enqueue(d, r.tenantId, 'email', email, 'team_alert', { title, body: `${body}\n\nExcel: Reports → My reports / التقارير ← تقاريري` });
        made++;
      });
    } catch (e) { // one broken report never stops the others; it is tried again at its next time
      await db.update(customReports).set({ nextRunAt: next }).where(eq(customReports.id, r.id));
      await db.insert(auditLogs).values({ action: 'custom_report.export_failed', tenantId: r.tenantId, entity: 'customReport', entityId: r.id, meta: { error: String((e as Error)?.message ?? e).slice(0, 300) } });
    }
  }
  return made;
}

// ---------- routes (the reports page, "My reports") ----------
export function reportScheduleRouter(db: Db) {
  const r = Router(); const guard = requirePermission('tenant.settings');
  r.patch('/custom-reports/:id/schedule', guard, async (req, res, next) => {
    try {
      const b = z.object({ every: z.enum(EVERY).nullable() }).parse(req.body); const t = req.auth!.tenantId;
      if (b.every) await requireAdvancedReports(db, t); // switching a schedule off is always allowed
      const row = await setSchedule(db, t, req.auth!.userId, String(req.params.id), b.every); if (!row) throw notFound('Report not found');
      res.json({ data: row });
    } catch (e) { next(e); }
  });
  r.get('/custom-reports/exports', guard, async (req, res, next) => {
    try { res.json({ data: await listExports(db, req.auth!.tenantId, typeof req.query.reportId === 'string' ? req.query.reportId : undefined) }); } catch (e) { next(e); }
  });
  r.get('/custom-reports/exports/:id/xlsx', guard, async (req, res, next) => {
    try {
      const e = await getExport(db, req.auth!.tenantId, String(req.params.id)); if (!e) throw notFound('Export not found'); const ar = req.query.lang !== 'en';
      await db.insert(auditLogs).values({ action: 'report.export', tenantId: req.auth!.tenantId, actorId: req.auth!.userId, entity: 'customReport', entityId: e.reportId, meta: { format: 'xlsx', exportId: e.id } });
      res.setHeader('cache-control', 'no-store'); res.setHeader('content-type', XLSX_TYPE); res.setHeader('content-disposition', `attachment; filename="report-${e.createdAt.slice(0, 10)}.xlsx"`);
      res.send(xlsx([exportReportSheet(e, ar, await tenantCurrency({ db, tenantId: req.auth!.tenantId }))]));
    } catch (e) { next(e); }
  });
  return r;
}
