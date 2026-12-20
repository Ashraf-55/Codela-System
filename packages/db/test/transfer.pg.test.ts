import { describe, it, expect, afterAll } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { eq } from 'drizzle-orm';
import * as lite from '../src/schema';
import * as pgs from '../src/schema.pg';
import { MIGRATIONS_FOLDER } from '../src/migration-backup';
import { createPgDatabase, dropPgDatabase, withDb, createPgDb } from '../src/client.pg';
import { seedPlatform } from '../src/seed';
import { compareDigests, databaseDigest, transferOrder, transferSqliteToPg, TransferError } from '../src/transfer';
import type { Db } from '../src/client';
import { DIALECT } from '../src/query';

// SQLite -> PostgreSQL transfer, proven per table and per business. Needs TEST_PG_URL (see query.pg.test.ts).
const ADMIN = process.env.TEST_PG_URL;
const made: string[] = [];
const newPg = async () => { const n = `c20t_x_${randomBytes(4).toString('hex')}`; await createPgDatabase(ADMIN!, n); made.push(n); return withDb(ADMIN!, n); };
afterAll(async () => { for (const n of made) await dropPgDatabase(ADMIN!, n); });

/** A SQLite file with the platform seed and two businesses whose rows use JSON (with a deliberate key order), booleans and numbers. */
async function sqliteSource() {
  const file = path.join(mkdtempSync(path.join(tmpdir(), 'codela-xfer-')), 'src.db');
  const s = new Database(file); s.pragma('foreign_keys = ON'); const db = drizzle(s, { schema: lite });
  migrate(db, { migrationsFolder: MIGRATIONS_FOLDER }); await seedPlatform(db as unknown as Db);
  for (const slug of ['alpha', 'beta']) {
    const [t] = db.insert(lite.tenants).values({ slug, name: `Biz ${slug}`, productSlug: 'medical', status: 'active' }).returning().all();
    for (let i = 0; i < 30; i++) db.insert(lite.records).values({ tenantId: t.id, entityType: 'patient', code: `P-${i}`, data: { zeta: i, alpha: `name ${i}`, nested: { b: true, a: null }, list: [3, 1, 2] } }).run();
  }
  s.close(); return file;
}

// the source side uses the SQLite tables, so this runs in the SQLite test run (TEST_PG_URL set, DATABASE_URL not)
describe.skipIf(!ADMIN || DIALECT === 'pg')('SQLite -> PostgreSQL transfer', () => {
  it('orders tables so every foreign key points to a table copied before it, summaries last', () => {
    const order = transferOrder(); expect(order.at(-1)).toBe('rollups');
    expect(order.indexOf('tenants')).toBeLessThan(order.indexOf('records')); expect(order.indexOf('users')).toBeLessThan(order.indexOf('memberships'));
    expect(new Set(order).size).toBe(order.length);
  });

  it('copies every row, and both databases give the same digest per table and per business (key order inside JSON included)', async () => {
    const file = await sqliteSource(); const url = await newPg();
    const r = await transferSqliteToPg(file, url);
    expect(r.tenants).toBe(2); expect(r.digest.tables.records.rows).toBe(60); expect(r.digest.tables.plans.rows).toBe(30);
    const to = await createPgDb(url, { migrate: false });
    try {
      const row = (await to.select().from(pgs.records as unknown as typeof lite.records).where(eq(lite.records.code, 'P-7')).limit(1))[0];
      expect(Object.keys(row.data)).toEqual(['zeta', 'alpha', 'nested', 'list']); expect(row.data).toEqual({ zeta: 7, alpha: 'name 7', nested: { b: true, a: null }, list: [3, 1, 2] });
      // a single changed value in one business is found, and named by business and table
      await to.update(pgs.records as unknown as typeof lite.records).set({ data: { zeta: 7, alpha: 'changed', nested: { b: true, a: null }, list: [3, 1, 2] } }).where(eq(lite.records.id, row.id));
      const s = new Database(file, { readonly: true }); const diff = compareDigests(await databaseDigest(drizzle(s, { schema: lite }) as unknown as Db, lite), await databaseDigest(to, pgs)); s.close();
      expect(diff).toEqual([expect.stringMatching(/^table records: 60 rows/), expect.stringMatching(new RegExp(`^tenant ${row.tenantId} records: 30 vs 30 rows`))]);
    } finally { await to.$client.end(); }
  });

  it('refuses a PostgreSQL database that already holds data, and changes nothing there', async () => {
    const file = await sqliteSource(); const url = await newPg();
    await transferSqliteToPg(file, url);
    await expect(transferSqliteToPg(file, url)).rejects.toThrow(TransferError);
    const to = await createPgDb(url, { migrate: false });
    try { expect((await to.select().from(pgs.records as unknown as typeof lite.records)).length).toBe(60); } finally { await to.$client.end(); }
  });
});
