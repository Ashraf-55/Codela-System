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
  cachePrepared(sqlite);
  const db = drizzle(sqlite, { schema });
  migrate(db, { migrationsFolder: MIGRATIONS });
  return db;
}

/** Reuse prepared statements by their SQL text: drizzle prepares every query again, which was about a fifth of a request (plan 4.4).
 *  A statement still being iterated is never handed out twice, and its output mode (raw/pluck/expand) is reset because callers set it per call. */
const PREPARED_MAX = 2000;
function cachePrepared(sqlite: Database.Database) {
  const prepare = sqlite.prepare.bind(sqlite); const cache = new Map<string, Database.Statement>();
  sqlite.prepare = ((source: string) => {
    const hit = cache.get(source);
    if (hit && !hit.busy) { if (hit.reader) { hit.raw(false); hit.pluck(false); hit.expand(false); } return hit; }
    const stmt = prepare(source);
    if (!hit) { if (cache.size >= PREPARED_MAX) cache.clear(); cache.set(source, stmt); }
    return stmt;
  }) as typeof sqlite.prepare;
}
