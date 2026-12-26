import { existsSync } from 'node:fs';
import Database from 'better-sqlite3';
import { createDb, createPgIfEmpty, MigrationsPendingError, openPgDb, pgIsEmpty, pgOf, seedPlatform, type Db } from '@codela/db';
import { databaseFile, postgresUrl } from './env';
import { logLine } from './request-log';
import { ensurePerfIndexes } from './perf';

/**
 * The one way the server and its commands open the live database. DATABASE_URL set: PostgreSQL (what production runs on).
 * Not set: the SQLite file (development, tests, a small single-server install).
 */
export async function openDatabase(o: { migrate?: boolean } = {}): Promise<{ db: Db; name: string }> {
  const url = postgresUrl(); const migrate = o.migrate ?? process.env.MIGRATE_ON_START !== '0';
  if (url) {
    if (await pgIsEmpty(url)) {
      if (!migrate) throw new MigrationsPendingError('the PostgreSQL database is empty and this instance does not set it up (MIGRATE_ON_START=0). Start the instance that migrates first');
      const n = businessesIn(databaseFile());
      if (n) throw new Error(`DATABASE_URL points at an EMPTY database, but ${databaseFile()} holds ${n} business(es). Move them first (npm run db:to-pg -- <that file>), or move that file away to start empty`);
      if (await createPgIfEmpty(url, freshDatabase)) logLine({ level: 'info', msg: 'new PostgreSQL database set up' });
    }
    return { db: await openPgDb(url), name: 'postgresql' };
  }
  const file = databaseFile(); const db = createDb(file, { migrate });
  seedPlatform(db); // idempotent: never overwrites admin edits
  return { db, name: file };
}
export async function closeDatabase(db: Db) { const h = pgOf(db); if (h) await h.pool.end(); else db.$client.close(); }

/** Every migration, the plans and the indexes, and no business: what a new PostgreSQL database starts from. */
function freshDatabase() { const db = createDb(':memory:'); seedPlatform(db); ensurePerfIndexes(db); return db.$client; }
function businessesIn(file: string): number {
  if (!existsSync(file)) return 0;
  const d = new Database(file, { readonly: true });
  try { return d.prepare("select 1 from sqlite_master where name = 'tenants'").get() ? (d.prepare('select count(*) as c from tenants').get() as { c: number }).c : 0; } finally { d.close(); }
}
