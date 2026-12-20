import { describe, it, expect, beforeEach } from 'vitest';
import { eq } from 'drizzle-orm';
import { createDb, jobRuns, seedPlatform } from '@codela/db';
import { runJob } from '../src/jobs';
import { startAddOnScheduler } from '../src/addon-lifecycle';
import { startHoldSweeper } from '../src/realestate';
import { startOutboxWorker } from '../src/scheduler';

/** P1-6 (TD-3): every background job leaves a run record, and the same job never runs twice at once. */
let db: ReturnType<typeof createDb>;
beforeEach(() => { db = createDb(':memory:'); seedPlatform(db); });
const runs = async (name: string) => await db.select().from(jobRuns).where(eq(jobRuns.name, name));
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('job runs', () => {
  it('records each run: start, end, result and how many items it handled', async () => {
    const r = await runJob(db, 'test.count', () => 7);
    expect(r).toMatchObject({ ran: true, status: 'ok', count: 7 });
    const [row] = await runs('test.count'); expect(row).toMatchObject({ status: 'ok', count: 7, error: null });
    expect(row.finishedAt! >= row.startedAt).toBe(true);
  });

  it('a failing job is recorded with its error and does not throw', async () => {
    const r = await runJob(db, 'test.fail', () => { throw new Error('provider down'); });
    expect(r).toMatchObject({ ran: true, status: 'failed' });
    expect((await runs('test.fail'))[0]).toMatchObject({ status: 'failed', error: 'provider down' });
  });

  it('the same job does not start while it is still running; another job does', async () => {
    let release!: () => void; const gate = new Promise<void>((r) => { release = r; });
    const first = runJob(db, 'test.slow', async () => { await gate; return 1; });
    await wait(5);
    expect(await runJob(db, 'test.slow', () => 99)).toMatchObject({ ran: false });
    expect(await runJob(db, 'test.other', () => 2)).toMatchObject({ ran: true, status: 'ok' });
    release(); expect(await first).toMatchObject({ ran: true, status: 'ok', count: 1 });
    expect((await runs('test.slow')).map((r) => r.status)).toEqual(['ok']); // the skipped attempt left no run behind
    expect(await runJob(db, 'test.slow', () => 3)).toMatchObject({ ran: true }); // free again once it finished
  });

  it('a run left "running" by a crashed process is taken over after its time limit', async () => {
    await db.insert(jobRuns).values({ name: 'test.crashed', status: 'running', startedAt: new Date(Date.now() - 60 * 60_000).toISOString() });
    expect(await runJob(db, 'test.crashed', () => 1, { ttlMs: 30 * 60_000 })).toMatchObject({ ran: true, status: 'ok' });
    expect((await runs('test.crashed')).map((r) => r.status).sort()).toEqual(['abandoned', 'ok']);
  });

  it('keeps 14 days of history per job', async () => {
    await db.insert(jobRuns).values({ name: 'test.old', status: 'ok', startedAt: new Date(Date.now() - 15 * 86_400_000).toISOString(), finishedAt: new Date(Date.now() - 15 * 86_400_000).toISOString() });
    await runJob(db, 'test.old', () => 0);
    expect(await runs('test.old')).toHaveLength(1);
  });

  it('the server jobs run through it', async () => {
    clearInterval(startAddOnScheduler(db, 3_600_000)); clearInterval(startHoldSweeper(db, 3_600_000));
    const stop = startOutboxWorker(db, {}, 20);
    const names = ['addons.lifecycle', 'estate.holds', 'outbox.retry', 'outbox.reminders'];
    await wait(120); // at least a few ticks; then wait for the first runs to be recorded (slower on a busy networked database)
    for (let i = 0; i < 100 && (await Promise.all(names.map(async (n) => (await runs(n)).length))).includes(0); i++) await wait(50);
    stop();
    for (const name of names) expect((await runs(name)).length, name).toBeGreaterThan(0);
    expect(await runs('outbox.reminders')).toHaveLength(1); // hourly, not every tick
  });
});
