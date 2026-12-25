import { describe, it, expect, beforeEach } from 'vitest';
import { eq } from 'drizzle-orm';
import { notificationOutbox } from '@codela/db';
import { setup, tenantClient } from './_helpers';
import { retryDue, MAX_ATTEMPTS, RETRY_BATCH, type Providers } from '../src/outbox';
import { runQuery, getOne } from '@codela/db';
import { testAll } from './_db';
import { withTransaction } from '@codela/db';

/* The worker pass that runs every minute (P0-4): bounded per pass, never re-reads exhausted messages, same back-off as before, indexed. */
let ctx: ReturnType<typeof setup>; let sent: string[]; let providers: Providers;
beforeEach(() => { ctx = setup(); sent = []; providers = { email: { send: async (m) => { sent.push(m.to); } } }; });
const row = (tenantId: string, over: Partial<typeof notificationOutbox.$inferInsert> = {}) => ({ tenantId, channel: 'email', toAddr: `x${Math.random()}@t.test`, template: 'verify_email', payload: { link: 'https://x' }, status: 'queued', ...over });

describe('outbox worker pass', () => {
  it('delivers at most RETRY_BATCH messages per pass, oldest first; the next pass takes the rest', async () => {
    const t = await tenantClient(ctx.app, 'outbox-one', 'medical'); const n = RETRY_BATCH + 50;
    await withTransaction(ctx.db, async () => { for (let i = 0; i < n; i++) (await runQuery(ctx.db.insert(notificationOutbox).values(row(t.tenantId, { createdAt: new Date(Date.UTC(2026, 0, 1) + i * 1000).toISOString() })))); });
    const before = (await ctx.db.select().from(notificationOutbox).where(eq(notificationOutbox.status, 'queued'))).length;
    expect(await retryDue(ctx.db, providers)).toBe(RETRY_BATCH);
    expect(await retryDue(ctx.db, providers)).toBe(before - RETRY_BATCH);
    expect((await ctx.db.select().from(notificationOutbox).where(eq(notificationOutbox.status, 'queued')))).toHaveLength(0);
  });
  it('keeps the back-off (2^attempts minutes from creation) and leaves exhausted messages alone', async () => {
    const t = await tenantClient(ctx.app, 'outbox-two', 'medical'); const now = new Date('2026-12-16T12:00:00Z'); const ago = (min: number) => new Date(now.getTime() - min * 60_000).toISOString();
    const ins = async (o: object) => (await getOne(ctx.db.insert(notificationOutbox).values(row(t.tenantId, o)).returning())).id;
    const notYet = (await ins({ status: 'failed', attempts: 1, createdAt: ago(1.5) })); // due after 2 minutes
    const due = (await ins({ status: 'failed', attempts: 1, createdAt: ago(2.5) }));
    const due2 = (await ins({ status: 'failed', attempts: 2, createdAt: ago(4.5) }));  // due after 4 minutes
    const dead = (await ins({ status: 'failed', attempts: MAX_ATTEMPTS, createdAt: ago(600) }));
    (await runQuery(ctx.db.update(notificationOutbox).set({ status: 'sent' }).where(eq(notificationOutbox.status, 'queued')))); // only the four above are pending
    expect(await retryDue(ctx.db, providers, now)).toBe(2);
    const st = async (id: string) => (await getOne(ctx.db.select().from(notificationOutbox).where(eq(notificationOutbox.id, id))))!;
    expect((await st(due)).status).toBe('sent'); expect((await st(due2)).status).toBe('sent'); expect((await st(notYet)).status).toBe('failed'); expect((await st(dead))).toMatchObject({ status: 'failed', attempts: MAX_ATTEMPTS });
  });
  it.skipIf(!!process.env.TEST_PG_URL)('finds due messages through an index, not by reading the whole outbox', async () => {
    const plan = ((await testAll(ctx.db, "explain query plan select * from notification_outbox where status in ('queued', 'failed') order by created_at limit 10")) as { detail: string }[]).map((r) => r.detail).join(' | ');
    expect(plan).toContain('outbox_status_ix');
  });
});
