import { sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { counters, createDb, inWriterScope, isUniqueViolation, pgOf, plans, rawAll, seedPlatform, tenants, withTransaction, type Db } from '../src';
import { preparedName } from '../src/pg-db';

const createTenant = async (db: Db) => { await db.insert(tenants).values({ id: 'x', slug: 'x', name: 'x', productSlug: 'medical' }); return 'x'; };

it('only a lookup or change of records by id is prepared', () => {
  const sel = 'select "id", "data" from "records" where ("records"."id" = $1 and "records"."tenant_id" = $2)';
  expect(preparedName(sel)).toBeTruthy(); expect(preparedName(sel)).toBe(preparedName(sel));
  expect(preparedName('update "records" set "data" = $1, "updated_at" = $2 where ("records"."id" = $3 and "records"."tenant_id" = $4)')).toBeTruthy();
  for (const other of ['select "id" from "records" where "records"."tenant_id" = $1', 'select "id" from "records" where ("records"."id" = $1 and json_txt(data, \'$.a\') = $2)', 'select count(*) from "records"', 'select "id" from "parties" where "parties"."id" = $1', 'delete from "records" where "records"."id" = $1']) expect(preparedName(other), other).toBeUndefined();
});

// PostgreSQL only: a write, its savepoint and the release travel together, so a failure must still undo that write alone.
describe.skipIf(!process.env.TEST_PG_URL)('writes in one trip on PostgreSQL', () => {
  it('a refused write is undone alone: the transaction goes on, in order, and commits', async () => {
    const db = createDb(':memory:'); seedPlatform(db); const tenantId = await createTenant(db);
    await withTransaction(db, async (tx) => {
      const add = (key: string, value: number) => tx.insert(counters).values({ tenantId, key, value });
      await add('a', 1);
      await expect((async () => await add('a', 2))()).rejects.toSatisfy(isUniqueViolation);
      const all = await Promise.allSettled([add('b', 1), add('b', 2), add('c', 3)].map(async (q) => await q));
      expect(all.map((x) => x.status)).toEqual(['fulfilled', 'rejected', 'fulfilled']);
    });
    expect((await db.select().from(counters)).filter((c) => c.tenantId === tenantId).map((c) => `${c.key}${c.value}`).sort()).toEqual(['a1', 'b1', 'c3']);
  });
  it('a value that cannot be sent fails that write and nothing else', async () => {
    const db = createDb(':memory:'); seedPlatform(db); const tenantId = await createTenant(db);
    const bad = { toPostgres() { throw new Error('cannot be sent'); } } as unknown as string;
    await withTransaction(db, async (tx) => {
      await expect((async () => await tx.insert(counters).values({ tenantId, key: bad, value: 1 }))()).rejects.toThrow();
      await tx.insert(counters).values({ tenantId, key: 'after', value: 1 });
    });
    expect((await db.select().from(counters)).filter((c) => c.tenantId === tenantId).map((c) => c.key)).toEqual(['after']);
  });
  it('a writer whose turn does not come in time fails, and its connection goes back usable', async () => {
    const db = createDb(':memory:'); seedPlatform(db); await db.select().from(plans); const pool = pgOf(db)!.pool;
    let release!: () => void; const held = new Promise<void>((r) => { release = r; }); let entered!: () => void; const inside = new Promise<void>((r) => { entered = r; });
    const first = inWriterScope('a', () => withTransaction(db, async () => { entered(); await held; })); await inside;
    const c = await pool.connect(); await c.query('set statement_timeout = 200'); c.release(); // the next one out of the pool gives up soon
    await expect(inWriterScope('a', () => withTransaction(db, async () => undefined))).rejects.toThrow(/timeout/);
    for (let i = 0; i < 4; i++) expect(await rawAll(db, sql`select 1 as one`)).toEqual([{ one: 1 }]);
    release(); await first;
  });
});
