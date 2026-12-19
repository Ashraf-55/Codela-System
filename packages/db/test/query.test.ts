import { describe, it, expect } from 'vitest';
import { DIALECT } from '../src/query'; // SQLite-specific (PostgreSQL: query.pg.test.ts / migrations-pg)
import { eq } from 'drizzle-orm';
import { createDb } from '../src/client';
import { tenants } from '../src/schema';
import { getOne, rawGet, runQuery, withTransaction } from '../src/query';
import { sql } from 'drizzle-orm';

// The async data-layer primitives (CODELA 2.0 stage 2): same results and the same transaction guarantees as the synchronous driver calls they replace.
const fresh = () => { const db = createDb(':memory:'); return db; };
const add = (db: ReturnType<typeof createDb>, id: string) => db.insert(tenants).values({ id, slug: id, name: id, productSlug: 'medical' });
const count = async (db: ReturnType<typeof createDb>) => (await rawGet<{ c: number }>(db, sql`select count(*) as c from tenants`)).c;

describe.skipIf(DIALECT === 'pg')('async data-layer primitives', () => {
  it('getOne / runQuery / await give what .get() / .run() / .all() gave', async () => {
    const db = fresh(); await add(db, 'a'); await add(db, 'b');
    expect((await getOne(db.select().from(tenants).where(eq(tenants.id, 'a'))))?.slug).toBe(db.select().from(tenants).where(eq(tenants.id, 'a')).get()?.slug);
    expect(await getOne(db.select().from(tenants).where(eq(tenants.id, 'zz')))).toBeUndefined();
    expect((await db.select().from(tenants)).map((t) => t.id).sort()).toEqual(['a', 'b']);
    expect((await runQuery(db.update(tenants).set({ name: 'x' }).where(eq(tenants.id, 'a')))).changes).toBe(1);
    expect((await runQuery(db.update(tenants).set({ name: 'x' }).where(eq(tenants.id, 'zz')))).changes).toBe(0);
  });

  it('a transaction commits, and an error rolls everything back and is re-thrown', async () => {
    const db = fresh();
    await withTransaction(db, async (tx) => { await add(tx, 'a'); await add(tx, 'b'); });
    expect(await count(db)).toBe(2);
    await expect(withTransaction(db, async (tx) => { await add(tx, 'c'); throw new Error('boom'); })).rejects.toThrow('boom');
    expect(await count(db)).toBe(2); expect(db.$client.inTransaction).toBe(false);
  });

  it('a nested transaction is a savepoint: its failure undoes only its own writes', async () => {
    const db = fresh();
    await withTransaction(db, async (tx) => {
      await add(tx, 'outer');
      await expect(withTransaction(tx, async (t2) => { await add(t2, 'inner'); throw new Error('inner fails'); })).rejects.toThrow('inner fails');
      await withTransaction(tx, async (t2) => { await add(t2, 'inner2'); });
    });
    expect((await db.select().from(tenants)).map((t) => t.id).sort()).toEqual(['inner2', 'outer']);
  });

  it('two requests\' transactions never interleave on the one connection', async () => {
    const db = fresh(); const order: string[] = [];
    const run = async (n: string) => await withTransaction(db, async (tx) => { order.push(`${n}:begin`); await add(tx, n); await Promise.resolve(); order.push(`${n}:end`); });
    await Promise.all([run('a'), run('b')]);
    expect(order).toEqual(['a:begin', 'a:end', 'b:begin', 'b:end']); expect(await count(db)).toBe(2);
  });

  it('a body that waits for something other than the database is refused (it would let other requests write inside it)', async () => {
    const db = fresh();
    await expect(withTransaction(db, async (tx) => { await add(tx, 'a'); await new Promise((r) => setTimeout(r, 5)); })).rejects.toThrow(/non-database work/);
    expect(await count(db)).toBe(0);
  });
});
