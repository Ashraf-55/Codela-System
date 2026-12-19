import { and, eq, lt, sql } from 'drizzle-orm';
import { jobRuns, type Db, withTransaction, getOne } from '@codela/db';
import { logLine } from './request-log';

/**
 * Background jobs (P1-6, TD-3). Each run is recorded in `job_runs` (start, end, result, how many items it handled), and a
 * job never runs twice at once: the "running" row is the lock (a unique index allows one per job name). A run left
 * "running" by a crashed process is marked "abandoned" once its time limit has passed, so the job is not stuck for ever.
 * History older than 14 days is pruned per job. Jobs keep their own batch limits (the outbox sends at most 200 a run).
 */
export const JOB_HISTORY_DAYS = 14;
export type JobResult = { ran: false } | { ran: true; status: 'ok'; count: number } | { ran: true; status: 'failed'; error: string };

export async function runJob(db: Db, name: string, fn: () => number | void | Promise<number | void>, opts: { ttlMs?: number } = {}): Promise<JobResult> {
  const now = new Date(); const ttl = opts.ttlMs ?? 30 * 60_000;
  const id = await withTransaction(db, async (tx) => {
    await tx.update(jobRuns).set({ status: 'abandoned', finishedAt: now.toISOString(), error: 'did not finish within its time limit' })
      .where(and(eq(jobRuns.name, name), eq(jobRuns.status, 'running'), lt(jobRuns.startedAt, new Date(now.getTime() - ttl).toISOString())));
    const r = await getOne(tx.insert(jobRuns).values({ name, status: 'running', startedAt: now.toISOString() }).onConflictDoNothing().returning({ id: jobRuns.id }));
    return r?.id ?? null;
  });
  if (!id) return { ran: false }; // already running elsewhere
  const finish = async (set: Partial<typeof jobRuns.$inferInsert>) => {
    await db.update(jobRuns).set({ ...set, finishedAt: new Date().toISOString() }).where(eq(jobRuns.id, id));
    await db.delete(jobRuns).where(and(eq(jobRuns.name, name), sql`${jobRuns.status} <> 'running'`, lt(jobRuns.startedAt, new Date(Date.now() - JOB_HISTORY_DAYS * 86_400_000).toISOString())));
  };
  try {
    const count = Number((await fn()) ?? 0) || 0; await finish({ status: 'ok', count }); return { ran: true, status: 'ok', count };
  } catch (e) {
    const error = String((e as Error)?.message ?? e).slice(0, 500); await finish({ status: 'failed', error });
    logLine({ level: 'error', msg: 'job failed', job: name, error }); return { ran: true, status: 'failed', error };
  }
}
