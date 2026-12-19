import type { Db } from '@codela/db';
import type { EntityDef, KpiDef, ReportDef } from './framework';
import type { RecordRow } from './framework';
import { appointmentCounts, eachRecord, installmentsOpen, kpiValue, kpiValueAsync, listRecords, newRecordsBetween, patientsWithoutFollowUp, paymentsForInvoices, paymentsTotalBetween, reportGroups, sumByBetween, reportGroupsAsync, stockBalances, toothHistory, unpaidInvoices, type ListQuery } from './store';

// The ONE place the rest of the API reads business records through (plan 4.4, "isolated data-access layer").
// Callers ask for lists, summaries and balances; only store.ts / perf.ts know that this is SQLite + JSON columns + FTS5.
// Moving a heavy entity to its own Postgres table, or the whole thing to Postgres, means writing another object that satisfies
// RecordsRepo and swapping it in `repoFor` — the routes, hooks and portals do not change.
export interface RecordsRepo {
  list(def: EntityDef, q: ListQuery): Promise<{ rows: RecordRow[]; total: number; capped: boolean; hasMore: boolean; nextCursor: string | null }>;
  each(def: EntityDef, base: { q?: string; params?: Record<string, string>; forced?: Record<string, unknown> }, max: number): Promise<RecordRow[]>;
  kpi(k: KpiDef, now?: Date): Promise<number>;
  /** same, but a cache miss runs in a worker thread (use from request handlers) */
  kpiAsync(k: KpiDef, now?: Date): Promise<number>;
  reportAsync(r: ReportDef): Promise<{ key: string; value: number }[]>;
  report(r: ReportDef): Promise<{ key: string; value: number }[]>;
  stockBalances(plus: string[]): Promise<{ productId: string; warehouseId: string; qty: number }[]>;
  /** clinic summaries used by the medical screens (phase 1) */
  paymentsForInvoices(ids: string[]): Promise<Awaited<ReturnType<typeof paymentsForInvoices>>>;
  toothHistory(patientId: string): Promise<Awaited<ReturnType<typeof toothHistory>>>;
  appointmentCounts(from: string, to: string): Promise<Awaited<ReturnType<typeof appointmentCounts>>>;
  newRecordsBetween(entity: string, from: string, dayAfterTo: string): Promise<number>;
  paymentsTotalBetween(from: string, dayAfterTo: string): Promise<number>;
  sumByBetween(q: Parameters<typeof sumByBetween>[2]): Promise<Awaited<ReturnType<typeof sumByBetween>>>;
  unpaidInvoices(): Promise<Awaited<ReturnType<typeof unpaidInvoices>>>;
  installmentsOpen(q: { before?: string; from?: string; to?: string }): Promise<Awaited<ReturnType<typeof installmentsOpen>>>;
  patientsWithoutFollowUp(cutoff: string, today: string): Promise<Awaited<ReturnType<typeof patientsWithoutFollowUp>>>;
}

export function sqliteRecordsRepo(db: Db, tenantId: string): RecordsRepo {
  return {
    list: async (def, q) => await listRecords(db, tenantId, def, q),
    each: async (def, base, max) => await eachRecord(db, tenantId, def, base, max),
    kpi: async (k, now) => await kpiValue(db, tenantId, k, now),
    kpiAsync: (k, now) => kpiValueAsync(db, tenantId, k, now),
    reportAsync: (r) => reportGroupsAsync(db, tenantId, r),
    report: async (r) => await reportGroups(db, tenantId, r),
    stockBalances: async (plus) => await stockBalances(db, tenantId, plus),
    paymentsForInvoices: async (ids) => await paymentsForInvoices(db, tenantId, ids),
    toothHistory: async (patientId) => await toothHistory(db, tenantId, patientId),
    appointmentCounts: async (from, to) => await appointmentCounts(db, tenantId, from, to),
    newRecordsBetween: async (entity, from, to) => await newRecordsBetween(db, tenantId, entity, from, to),
    paymentsTotalBetween: async (from, to) => await paymentsTotalBetween(db, tenantId, from, to),
    sumByBetween: async (q) => await sumByBetween(db, tenantId, q),
    unpaidInvoices: async () => await unpaidInvoices(db, tenantId),
    installmentsOpen: async (q) => await installmentsOpen(db, tenantId, q),
    patientsWithoutFollowUp: async (cutoff, today) => await patientsWithoutFollowUp(db, tenantId, cutoff, today),
  };
}
/** The repository for one business. Today always SQLite; the single switch point for a future backend. */
export const repoFor = (db: Db, tenantId: string): RecordsRepo => sqliteRecordsRepo(db, tenantId);
