import { describe, it, expect, beforeEach } from 'vitest';
import { eq } from 'drizzle-orm';
import { notificationOutbox } from '@codela/db';
import { setup, tenantClient } from './_helpers';
import { retryDue, MAX_ATTEMPTS, RETRY_BATCH, type Providers } from '../src/outbox';

/* The worker pass that runs every minute (P0-4): bounded per pass, never re-reads exhausted messages, same back-off as before, indexed. */
let ctx: ReturnType<typeof setup>; let sent: string[]; let providers: Providers;
beforeEach(() => { ctx = setup(); sent = []; providers = { email: { send: async (m) => { sent.push(m.to); } } }; });
const row = (tenantId: string, over: Partial<typeof notificationOutbox.$inferInsert> = {}) => ({ tenantId, channel: 'email', toAddr: `x${Math.random()}@t.test`, template: 'verify_email', payload: { link: 'https://x' }, status: 'queued', ...over });

describe('outbox worker pass', () => {
  it('delivers at most RETRY_BATCH messages per pass, oldest first; the next pass takes the rest', async () => {
    const t = await tenantClient(ctx.app, 'outbox-one', 'medical'); const n = RETRY_BATCH + 50;
    ctx.db.transaction(() => { for (let i = 0; i < n; i++) ctx.db.insert(notificationOutbox).values(row(t.tenantId, { createdAt: new Date(Date.UTC(2026, 0, 1) + i * 1000).toISOString() })).run(); });
    const before = ctx.db.select().from(notificationOutbox).where(eq(notificationOutbox.status, 'queued')).all().length;
    expect(await retryDue(ctx.db, providers)).toBe(RETRY_BATCH);
    expect(await retryDue(ctx.db, providers)).toBe(before - RETRY_BATCH);
    expect(ctx.db.select().from(notificationOutbox).where(eq(notificationOutbox.status, 'queued')).all()).toHaveLength(0);
  });
  it('keeps the back-off (2^attempts minutes from creation) and leaves exhausted messages alone', async () => {
    const t = await tenantClient(ctx.app, 'outbox-two', 'medical'); const now = new Date('2026-12-16T12:00:00Z'); const ago = (min: number) => new Date(now.getTime() - min * 60_000).toISOString();
    const ins = (o: object) => ctx.db.insert(notificationOutbox).values(row(t.tenantId, o)).returning().get().id;
    const notYet = ins({ status: 'failed', attempts: 1, createdAt: ago(1.5) }); // due after 2 minutes
    const due = ins({ status: 'failed', attempts: 1, createdAt: ago(2.5) });
    const due2 = ins({ status: 'failed', attempts: 2, createdAt: ago(4.5) });  // due after 4 minutes
    const dead = ins({ status: 'failed', attempts: MAX_ATTEMPTS, createdAt: ago(600) });
    ctx.db.update(notificationOutbox).set({ status: 'sent' }).where(eq(notificationOutbox.status, 'queued')).run(); // only the four above are pending
    expect(await retryDue(ctx.db, providers, now)).toBe(2);
    const st = (id: string) => ctx.db.select().from(notificationOutbox).where(eq(notificationOutbox.id, id)).get()!;
    expect(st(due).status).toBe('sent'); expect(st(due2).status).toBe('sent'); expect(st(notYet).status).toBe('failed'); expect(st(dead)).toMatchObject({ status: 'failed', attempts: MAX_ATTEMPTS });
  });
  it('finds due messages through an index, not by reading the whole outbox', () => {
    const plan = (ctx.db.$client.prepare("explain query plan select * from notification_outbox where status in ('queued', 'failed') order by created_at limit 10").all() as { detail: string }[]).map((r) => r.detail).join(' | ');
    expect(plan).toContain('outbox_status_ix');
  });
});
