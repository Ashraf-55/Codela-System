import { describe, expect, it, vi } from 'vitest';
import { createDb, customers, plans, rawRun, records, seedPlatform, subscriptions, tenants, withTransaction } from '@codela/db';
import { sql } from 'drizzle-orm';
import { assertWithinLimit } from '../src/entitlements';

/** Many people saving at the same moment: one of them counts the business's records, the others use that count. Near the limit everybody counts exactly. */
async function business(id: string, limit: number, have: number) {
  const db = createDb(':memory:'); seedPlatform(db);
  await rawRun(db, sql`update plans set limits = json_set(limits, '$.maxRecords', ${sql.raw(String(limit))})`);
  const plan = (await db.select().from(plans))[0]!; const later = new Date(Date.now() + 30 * 86400_000).toISOString();
  await db.insert(tenants).values({ id, slug: id, name: id, productSlug: 'medical' });
  await db.insert(subscriptions).values({ tenantId: id, planId: plan.id, billingPeriod: 'monthly', status: 'active', currentPeriodStart: new Date().toISOString(), currentPeriodEnd: later });
  for (let i = 0; i < have; i++) await db.insert(records).values({ tenantId: id, entityType: 'patient', data: { name: `p${i}` } });
  return db;
}
/** how many times every record of the business was counted */
function counts(db: Awaited<ReturnType<typeof business>>) {
  let n = 0; const select = db.select.bind(db) as (...a: unknown[]) => { from: (t: unknown) => unknown };
  vi.spyOn(db, 'select').mockImplementation(((...a: unknown[]) => { const b = select(...a); const from = b.from.bind(b); b.from = (t) => { if (t === customers) n++; return from(t); }; return b; }) as never);
  return () => n;
}
const burst = async (n: number, run: () => Promise<void>) => (await Promise.allSettled(Array.from({ length: n }, run))).map((r) => r.status);

describe('record limit under many simultaneous saves', () => {
  it('counts once for all of them when the limit is far', async () => {
    const db = await business('far', 1000, 3); const counted = counts(db);
    expect(new Set(await burst(20, () => assertWithinLimit(db, 'far', 'maxRecords')))).toEqual(new Set(['fulfilled']));
    expect(counted()).toBe(1);
  });
  it('a full business refuses every one of them', async () => {
    const db = await business('full', 3, 3);
    expect(new Set(await burst(10, () => assertWithinLimit(db, 'full', 'maxRecords')))).toEqual(new Set(['rejected']));
  });
  it('near the limit each one counts for itself', async () => {
    const db = await business('near', 20, 19); const counted = counts(db);
    await burst(5, () => assertWithinLimit(db, 'near', 'maxRecords')); expect(counted()).toBe(5);
  });
  it('a check inside a transaction never waits for another request', async () => {
    const db = await business('tx', 1000, 1); const counted = counts(db);
    await Promise.all([assertWithinLimit(db, 'tx', 'maxRecords'), withTransaction(db, async (tx) => { await assertWithinLimit(tx, 'tx', 'maxRecords'); })]);
    expect(counted()).toBeGreaterThan(0);
  });
});
