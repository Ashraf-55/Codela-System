import type { Db } from '@codela/db';
import type { EntityDef, KpiDef, ReportDef } from './framework';
import type { RecordRow } from './framework';
import { appointmentCounts, eachRecord, installmentsOpen, kpiValue, kpiValueAsync, listRecords, newRecordsBetween, patientsWithoutFollowUp, paymentsForInvoices, paymentsTotalBetween, reportGroups, sumByBetween, reportGroupsAsync, stockBalances, toothHistory, unpaidInvoices, type ListQuery } from './store';

// The ONE place the rest of the API reads business records through (plan 4.4, "isolated data-access layer").
// Callers ask for lists, summaries and balances; only store.ts / perf.ts know that this is SQLite + JSON columns + FTS5.
// Moving a heavy entity to its own Postgres table, or the whole thing to Postgres, means writing another object that satisfies
// RecordsRepo and swapping it in `repoFor` — the routes, hooks and portals do not change.
export interface RecordsRepo {
  list(def: EntityDef, q: ListQuery): { rows: RecordRow[]; total: number; capped: boolean; hasMore: boolean; nextCursor: string | null };
  each(def: EntityDef, base: { q?: string; params?: Record<string, string>; forced?: Record<string, unknown> }, max: number): RecordRow[];
  kpi(k: KpiDef, now?: Date): number;
  /** same, but a cache miss runs in a worker thread (use from request handlers) */
  kpiAsync(k: KpiDef, now?: Date): Promise<number>;
  reportAsync(r: ReportDef): Promise<{ key: string; value: number }[]>;
  report(r: ReportDef): { key: string; value: number }[];
  stockBalances(plus: string[]): { productId: string; warehouseId: string; qty: number }[];
  /** clinic summaries used by the medical screens (phase 1) */
  paymentsForInvoices(ids: string[]): ReturnType<typeof paymentsForInvoices>;
  toothHistory(patientId: string): ReturnType<typeof toothHistory>;
  appointmentCounts(from: string, to: string): ReturnType<typeof appointmentCounts>;
  newRecordsBetween(entity: string, from: string, dayAfterTo: string): number;
  paymentsTotalBetween(from: string, dayAfterTo: string): number;
  sumByBetween(q: Parameters<typeof sumByBetween>[2]): ReturnType<typeof sumByBetween>;
  unpaidInvoices(): ReturnType<typeof unpaidInvoices>;
  installmentsOpen(q: { before?: string; from?: string; to?: string }): ReturnType<typeof installmentsOpen>;
  patientsWithoutFollowUp(cutoff: string, today: string): ReturnType<typeof patientsWithoutFollowUp>;
}

export function sqliteRecordsRepo(db: Db, tenantId: string): RecordsRepo {
  return {
    list: (def, q) => listRecords(db, tenantId, def, q),
    each: (def, base, max) => eachRecord(db, tenantId, def, base, max),
    kpi: (k, now) => kpiValue(db, tenantId, k, now),
    kpiAsync: (k, now) => kpiValueAsync(db, tenantId, k, now),
    reportAsync: (r) => reportGroupsAsync(db, tenantId, r),
    report: (r) => reportGroups(db, tenantId, r),
    stockBalances: (plus) => stockBalances(db, tenantId, plus),
    paymentsForInvoices: (ids) => paymentsForInvoices(db, tenantId, ids),
    toothHistory: (patientId) => toothHistory(db, tenantId, patientId),
    appointmentCounts: (from, to) => appointmentCounts(db, tenantId, from, to),
    newRecordsBetween: (entity, from, to) => newRecordsBetween(db, tenantId, entity, from, to),
    paymentsTotalBetween: (from, to) => paymentsTotalBetween(db, tenantId, from, to),
    sumByBetween: (q) => sumByBetween(db, tenantId, q),
    unpaidInvoices: () => unpaidInvoices(db, tenantId),
    installmentsOpen: (q) => installmentsOpen(db, tenantId, q),
    patientsWithoutFollowUp: (cutoff, today) => patientsWithoutFollowUp(db, tenantId, cutoff, today),
  };
}
/** The repository for one business. Today always SQLite; the single switch point for a future backend. */
export const repoFor = (db: Db, tenantId: string): RecordsRepo => sqliteRecordsRepo(db, tenantId);
