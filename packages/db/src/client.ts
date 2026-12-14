import Database from 'better-sqlite3';
import { drizzle, type BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import * as schema from './schema';

export type Db = BetterSQLite3Database<typeof schema> & { $client: Database.Database };

const MIGRATIONS = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'migrations');

/** Open a SQLite database (WAL, FK on, busy timeout) and apply migrations. */
export function createDb(file: string): Db {
  const sqlite = new Database(file);
  sqlite.pragma('foreign_keys = ON');
  sqlite.pragma('busy_timeout = 5000');
  if (file !== ':memory:') {
    sqlite.pragma('journal_mode = WAL');
    // plan 4.4: WAL + synchronous NORMAL (safe with WAL: a power cut can lose the last commit but never corrupt), a bigger page cache,
    // memory-mapped reads, temp tables in memory and a bounded WAL file. Values can be tuned with the SQLITE_* env vars.
    sqlite.pragma('synchronous = NORMAL');
    sqlite.pragma(`cache_size = -${Number(process.env.SQLITE_CACHE_MB ?? 64) * 1024}`);
    sqlite.pragma(`mmap_size = ${Number(process.env.SQLITE_MMAP_MB ?? 256) * 1024 * 1024}`);
    sqlite.pragma('temp_store = MEMORY');
    sqlite.pragma('wal_autocheckpoint = 1000');
    sqlite.pragma('journal_size_limit = 67108864');
  }
  const db = drizzle(sqlite, { schema });
  migrate(db, { migrationsFolder: MIGRATIONS });
  return db;
}
