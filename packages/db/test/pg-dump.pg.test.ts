import { describe, it, expect, afterAll } from 'vitest';
import { existsSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { createPgDb, createPgDatabase, dropPgDatabase, withDb } from '../src/client.pg';
import { backupBeforeMigratePg, dumpPg, pgMigrationInfo, restorePg } from '../src/pg-dump';
import { PreMigrationBackupError } from '../src/migration-backup';

// pg_dump / pg_restore for the backup path and the pre-migration copy. Needs TEST_PG_URL and the PostgreSQL client tools.
const ADMIN = process.env.TEST_PG_URL;
const made: string[] = [];
const fresh = async () => { const n = `c20t_d_${randomBytes(4).toString('hex')}`; await createPgDatabase(ADMIN!, n); made.push(n); return withDb(ADMIN!, n); };
afterAll(async () => { for (const n of made) await dropPgDatabase(ADMIN!, n); });
const one = async (url: string, q: string) => { const c = new pg.Client({ connectionString: url }); await c.connect(); try { return (await c.query(q)).rows; } finally { await c.end(); } };

describe.skipIf(!ADMIN)('pg_dump copies', () => {
  it('a dump and its counts describe the same moment, and restore into a new database gives the same rows', async () => {
    const url = await fresh(); const db = await createPgDb(url); await db.$client.end();
    await one(url, "insert into products (slug, name_ar, name_en) values ('medical', 'طبي', 'Medical')");
    await one(url, "insert into tenants (id, slug, name, product_slug) values ('t1', 'a', 'A', 'medical'), ('t2', 'b', 'B', 'medical')");
    await one(url, `insert into records (id, tenant_id, entity_type, data, updated_at) select 'r' || g, case when g % 2 = 0 then 't1' else 't2' end, 'patient', '{"z":1,"a":2}', '2026-01-01T00:00:00.000Z' from generate_series(1, 25) g`);
    const dir = mkdtempSync(path.join(tmpdir(), 'codela-pgd-')); const d = await dumpPg(url, path.join(dir, 'x.pgdump'));
    expect(d.tables.records).toBe(25); expect(d.tenants.t1.records).toBe(12); expect(d.tenants.t2.records).toBe(13); expect(d.lastMigration).toMatch(/^\d{4}_/);
    await expect(dumpPg(url, path.join(dir, 'x.pgdump'))).rejects.toThrow(/exists/);
    const target = withDb(ADMIN!, `c20t_d_${randomBytes(4).toString('hex')}`); made.push(new URL(target).pathname.slice(1));
    const c = await restorePg(path.join(dir, 'x.pgdump'), target);
    expect(c).toEqual({ tables: d.tables, tenants: d.tenants });
    expect((await one(target, "select data::text as t from records where id = 'r1'"))[0].t).toBe('{"z":1,"a":2}'); // json text, key order kept
    await expect(restorePg(path.join(dir, 'x.pgdump'), target)).rejects.toThrow(/exists/);
  }, 60_000);

  it('before a new migration: a copy of a database that has migrations, none for a new one, and a failed copy stops the migration', async () => {
    const url = await fresh(); const db = await createPgDb(url); await db.$client.end();
    expect(await backupBeforeMigratePg(url, { dir: mkdtempSync(path.join(tmpdir(), 'codela-pre-')) })).toBeNull(); // up to date: nothing to apply
    await one(url, 'delete from drizzle.__drizzle_migrations where created_at = (select max(created_at) from drizzle.__drizzle_migrations)'); // the newest one is "new"
    const c = new pg.Client({ connectionString: url }); await c.connect(); const st = await pgMigrationInfo(c); await c.end(); expect(st.pending).toHaveLength(1);
    const dir = mkdtempSync(path.join(tmpdir(), 'codela-pre-')); const pre = await backupBeforeMigratePg(url, { dir });
    expect(pre!.pending).toEqual(st.pending); expect(path.basename(pre!.file)).toMatch(/^codela-premigrate-\d{8}-\d{6}-at-\d{4}\.pgdump$/); expect(readdirSync(dir)).toHaveLength(1);
    const blocked = path.join(dir, 'not-a-dir'); writeFileSync(blocked, 'x');
    await expect(backupBeforeMigratePg(url, { dir: blocked })).rejects.toThrow(PreMigrationBackupError);
    expect(existsSync(path.join(blocked, 'x'))).toBe(false);
    const empty = await fresh(); expect(await backupBeforeMigratePg(empty, { dir })).toBeNull(); // a new database has nothing to lose
  }, 60_000);
});
