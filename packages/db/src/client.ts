import Database from 'better-sqlite3';
import { drizzle, type BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import * as schema from './schema';
import { backupBeforeMigrate, migrationStatus, MigrationsPendingError, MIGRATIONS_FOLDER } from './migration-backup';

export type Db = BetterSQLite3Database<typeof schema> & { $client: Database.Database };

const MIGRATIONS = MIGRATIONS_FOLDER;

export interface CreateDbOptions { /** where the pre-migration copy goes (default BACKUP_DIR or data/backups) */ backupDir?: string; backupKeep?: number;
  /** false: never migrate, refuse to start while a migration is pending (the second and later API instances; MIGRATE_ON_START=0). Default true. */ migrate?: boolean }

/** Open a SQLite database (WAL, FK on, busy timeout) and apply migrations. A database that gets a NEW migration is copied first (plan M-3);
 *  if that copy fails this throws PreMigrationBackupError and no migration is applied. */
export function createDb(file: string, opts: CreateDbOptions = {}): Db {
  if (factory) return factory(() => openSqlite(file, opts), file);
  return openSqlite(file, opts);
}
/** Test harness only: run the suite against another database (scripts/pg-test-setup.ts). */
let factory: ((sqlite: () => Db, file: string) => Db) | undefined;
export const setDbFactory = (f: typeof factory) => { factory = f; };
function openSqlite(file: string, opts: CreateDbOptions): Db {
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
  if (opts.migrate === false) { // only one instance applies migrations; the others wait until it has, so two never migrate at once
    const { pending } = migrationStatus(sqlite);
    if (pending.length) { sqlite.close(); throw new MigrationsPendingError(`${pending.length} migration(s) (${pending.join(', ')}) are not applied yet and this instance does not migrate (MIGRATE_ON_START=0). Start the instance that migrates first; this one will start once they are applied.`); }
    return db;
  }
  let pre: ReturnType<typeof backupBeforeMigrate>;
  try { pre = backupBeforeMigrate(sqlite, file, { dir: opts.backupDir, keep: opts.backupKeep }); } catch (e) { sqlite.close(); throw e; }
  if (pre) console.log(JSON.stringify({ time: new Date().toISOString(), level: 'info', msg: 'pre-migration backup written', file: pre.file, pending: pre.pending, ms: pre.ms }));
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
