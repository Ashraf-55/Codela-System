import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { eq, sql } from 'drizzle-orm';
import { createPgDb } from '../src/client.pg';
import { tenants, records } from '../src/schema.pg';
import { DIALECT, getOne, rawGet, runQuery, uniqueViolation, withTransaction } from '../src/query';
import { json } from '../src/json';
import type { Db } from '../src/client';

// The same primitives on PostgreSQL 16 (CODELA 2.0 stage 3). Needs TEST_PG_URL (a server URL whose user may create databases), e.g.
// TEST_PG_URL=postgres://codela@127.0.0.1:5433/postgres; skipped without it.
const ADMIN = process.env.TEST_PG_URL;
const name = `c20_q_${randomBytes(4).toString('hex')}`;
let db: Db & { $client: pg.Pool };
// The tables are the PostgreSQL ones; the API keeps the SQLite-typed builder, so the test does too.
const T = tenants as unknown as typeof import('../src/schema').tenants;
const R = records as unknown as typeof import('../src/schema').records;
const add = (d: Db, id: string) => d.insert(T).values({ id, slug: id, name: id, productSlug: 'medical' });
const count = async () => (await rawGet<{ c: number }>(db, sql`select count(*) as c from tenants`)).c;

describe.skipIf(!ADMIN)('async data-layer primitives on PostgreSQL', () => {
  beforeAll(async () => {
    const admin = new pg.Client({ connectionString: ADMIN }); await admin.connect(); await admin.query(`create database ${name}`); await admin.end();
    const u = new URL(ADMIN!); u.pathname = `/${name}`; db = await createPgDb(u.toString(), { max: 4 });
    await db.$client.query("insert into products (slug, name_ar, name_en) values ('medical', 'طبي', 'Medical')");
  });
  afterAll(async () => {
    await db?.$client.end();
    const admin = new pg.Client({ connectionString: ADMIN }); await admin.connect(); await admin.query(`drop database if exists ${name}`); await admin.end();
  });

  it('getOne / runQuery / await / rawGet give what they give on SQLite (count(*) is a number)', async () => {
    await add(db, 'a'); await add(db, 'b');
    expect((await getOne(db.select().from(T).where(eq(T.id, 'a'))))?.slug).toBe('a');
    expect(await getOne(db.select().from(T).where(eq(T.id, 'zz')))).toBeUndefined();
    expect((await runQuery(db.update(T).set({ name: 'x' }).where(eq(T.id, 'a')))).changes).toBe(1);
    expect((await runQuery(db.update(T).set({ name: 'x' }).where(eq(T.id, 'zz')))).changes).toBe(0);
    expect(await count()).toBe(2);
    const row = await getOne(db.select().from(T).where(eq(T.id, 'a')));
    expect(row?.createdAt).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/); // the same ISO text SQLite's default writes
  });

  it('a transaction commits; an error rolls back everything, including writes made through `db` inside the body', async () => {
    const before = await count();
    await withTransaction(db, async (tx) => { await add(tx, 't1'); await add(db, 't2'); });
    expect(await count()).toBe(before + 2);
    await expect(withTransaction(db, async () => { await add(db, 't3'); throw new Error('boom'); })).rejects.toThrow('boom');
    expect(await count()).toBe(before + 2);
  });

  it('a nested transaction is a savepoint: its failure undoes only its own writes', async () => {
    await withTransaction(db, async (tx) => {
      await add(tx, 'outer');
      await expect(withTransaction(tx, async (t2) => { await add(t2, 'inner'); throw new Error('inner fails'); })).rejects.toThrow('inner fails');
      await withTransaction(tx, async (t2) => { await add(t2, 'inner2'); });
    });
    const ids = (await db.select().from(T)).map((t) => t.id);
    expect(ids).toContain('outer'); expect(ids).toContain('inner2'); expect(ids).not.toContain('inner');
  });

  it('read-then-write transactions running at the same time never lose an update (serializable + retry)', async () => {
    await db.insert(R).values({ id: 'ctr', tenantId: 'a', entityType: 'counter', data: { n: 0 }, code: null });
    const bump = async () => await withTransaction(db, async () => {
      const cur = (await getOne(db.select().from(R).where(eq(R.id, 'ctr'))))!;
      await db.update(R).set({ data: { n: Number(cur.data.n) + 1 } }).where(eq(R.id, 'ctr'));
    });
    await Promise.all(Array.from({ length: 12 }, bump));
    expect((await getOne(db.select().from(R).where(eq(R.id, 'ctr'))))!.data).toEqual({ n: 12 });
  });

  // json.* emits SQL for the database in use (DIALECT), so this one runs in the PostgreSQL test run
  it.skipIf(DIALECT !== 'pg')('json.* reads keys of a JSON column as SQLite does (true is 1, numbers add up, the key order of the stored JSON is kept)', async () => {
    await db.insert(R).values({ id: 'j1', tenantId: 'a', entityType: 'x', data: { kind: 'gold', n: 3, vip: true, b: 1, a: 2 }, code: null });
    await db.insert(R).values({ id: 'j2', tenantId: 'a', entityType: 'x', data: { kind: 'silver', n: '4', vip: false }, code: null });
    const ids = async (cond: ReturnType<typeof sql>) => (await db.select({ id: R.id }).from(R).where(sql`${R.entityType} = 'x' and ${cond}`)).map((r) => r.id).sort();
    expect(await ids(json.eq('kind', 'gold'))).toEqual(['j1']);
    expect(await ids(json.eq('vip', true))).toEqual(['j1']); expect(await ids(json.eq('vip', 1))).toEqual(['j1']); expect(await ids(json.eq('vip', 0))).toEqual(['j2']);
    expect(await ids(json.oneOf('kind', ['gold', 'silver']))).toEqual(['j1', 'j2']); expect(await ids(json.oneOf('kind', []))).toEqual([]);
    expect(await ids(json.cmp('n', '>=', 3))).toEqual(['j1', 'j2']); expect(await ids(json.cmp('kind', '<', 'h'))).toEqual(['j1']);
    expect((await rawGet<{ s: number }>(db, sql`select sum(${json.num('n')}) as s from records where entity_type = 'x'`)).s).toBe(7);
    expect((await getOne(db.select().from(R).where(sql`${R.id} = 'j1'`)))!.data).toEqual({ kind: 'gold', n: 3, vip: true, b: 1, a: 2 });
    expect(Object.keys((await getOne(db.select().from(R).where(sql`${R.id} = 'j1'`)))!.data)).toEqual(['kind', 'n', 'vip', 'b', 'a']);
  });
  it('a duplicate key is reported as the table and columns of the unique index (the 409s of the API)', async () => {
    const e = await add(db, 'dup1').then(() => add(db, 'dup1')).then(() => null, (x: unknown) => x);
    expect(uniqueViolation(e)).toBe('tenants.id'); expect(uniqueViolation(new Error('other'))).toBeNull();
  });
});
