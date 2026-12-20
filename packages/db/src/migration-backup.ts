import Database from 'better-sqlite3';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, statfsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

/**
 * Safe migrations (plan M-3): before a migration that is new to this database is applied, a consistent copy of the database is
 * written next to the other backups. If that copy cannot be made the migration is NOT applied and the caller (the API) refuses to start.
 */
export const MIGRATIONS_FOLDER = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'migrations');
export const DB_REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

/** Where backups go: BACKUP_DIR (relative to the repository) or data/backups. The one place both `npm run backup` and the pre-migration copy read it. */
export function defaultBackupDir(): string { return process.env.BACKUP_DIR ? path.resolve(DB_REPO_ROOT, process.env.BACKUP_DIR) : path.join(DB_REPO_ROOT, 'data', 'backups'); }
export function backupKeep(): number { return Number(process.env.BACKUP_KEEP ?? 14) || 14; }

export interface JournalEntry { idx: number; when: number; tag: string }
export function readJournal(folder = MIGRATIONS_FOLDER): JournalEntry[] {
  return (JSON.parse(readFileSync(path.join(folder, 'meta', '_journal.json'), 'utf8')) as { entries: JournalEntry[] }).entries;
}

/** Compares the journal with __drizzle_migrations the same way the drizzle migrator does (a migration is applied when its `when` is not newer than the last applied one). */
export function migrationStatus(sqlite: Database.Database, folder = MIGRATIONS_FOLDER): { applied: number; lastApplied: string | null; pending: string[] } {
  const journal = readJournal(folder);
  const has = sqlite.prepare("select 1 from sqlite_master where type = 'table' and name = '__drizzle_migrations'").get();
  if (!has) return { applied: 0, lastApplied: null, pending: journal.map((e) => e.tag) };
  const row = sqlite.prepare('select count(*) as n, max(created_at) as last from __drizzle_migrations').get() as { n: number; last: number | null };
  const last = row.last ?? -Infinity;
  return { applied: row.n, lastApplied: journal.filter((e) => e.when <= last).at(-1)?.tag ?? null, pending: journal.filter((e) => e.when > last).map((e) => e.tag) };
}

/** A self-contained, consistent copy (VACUUM INTO: one transaction, no -wal/-shm files), then an integrity check of the copy. Synchronous. */
export function snapshotSqlite(src: Database.Database, dest: string): void {
  if (existsSync(dest)) throw new Error(`backup target exists: ${dest}`);
  mkdirSync(path.dirname(dest), { recursive: true });
  src.prepare('vacuum into ?').run(dest);
  const check = new Database(dest, { readonly: true });
  try { const r = check.pragma('integrity_check', { simple: true }); if (r !== 'ok') throw new Error(`copy failed integrity check: ${String(r)}`); }
  catch (e) { check.close(); rmSync(dest, { force: true }); throw e; }
  check.close();
}

export class PreMigrationBackupError extends Error {}
/** An instance started with MIGRATE_ON_START=0 found migrations nobody has applied yet (more than one API instance: only one migrates). */
export class MigrationsPendingError extends Error {}
/** The one wording for both databases: server.ts exits 75 on it, the service manager starts the instance again. */
export const migrationsPending = (pending: string[]) => new MigrationsPendingError(`${pending.length} migration(s) (${pending.join(', ')}) are not applied yet and this instance does not migrate (MIGRATE_ON_START=0). Start the instance that migrates first; this one will start once they are applied.`);

const stampOf = (d: Date) => d.toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, '').replace('T', '-');
const PREMIGRATE = /^codela-premigrate-\d{8}-\d{6}-at-[\w-]+\.(db|pgdump)$/;
/** Where the pre-migration copy goes (`ext`: db for SQLite, pgdump for PostgreSQL); two starts in the same second never collide. */
export function premigrateTarget(dir: string, lastApplied: string | null, ext: 'db' | 'pgdump', now = new Date()): string {
  const base = path.join(dir, `codela-premigrate-${stampOf(now)}-at-${(lastApplied ?? 'none').split('_')[0]}`);
  let dest = `${base}.${ext}`; for (let i = 2; existsSync(dest); i++) dest = `${base}-${i}.${ext}`; return dest;
}
/** Keeps the newest N pre-migration copies (BACKUP_KEEP), never `dest` (the one just written). */
export function prunePremigrate(dir: string, dest: string, keep = backupKeep()) {
  for (const f of readdirSync(dir).filter((n) => PREMIGRATE.test(n)).sort().reverse().slice(Math.max(1, keep))) if (path.join(dir, f) !== dest) rmSync(path.join(dir, f), { force: true });
}
export const premigrateFailed = (e: unknown, pending: string[]) => new PreMigrationBackupError(`pre-migration backup failed: ${(e as Error).message}. ${pending.length} pending migration(s) (${pending.join(', ')}) were NOT applied. Fix BACKUP_DIR or free disk space and start again.`);

/**
 * Called by createDb before migrate(): a database that already has migrations and is about to get new ones is copied first.
 * Returns the copy's path (null when nothing is pending or the database is new). Throws PreMigrationBackupError when the copy fails.
 */
export function backupBeforeMigrate(sqlite: Database.Database, file: string, o: { dir?: string; keep?: number; folder?: string; now?: Date } = {}): { file: string; pending: string[]; ms: number } | null {
  if (file === ':memory:' || file === '') return null;
  const st = migrationStatus(sqlite, o.folder);
  if (st.applied === 0 || st.pending.length === 0) return null; // a new database has nothing to lose; an up-to-date one has nothing to apply
  const dir = o.dir ?? defaultBackupDir(); const t0 = Date.now();
  const dest = premigrateTarget(dir, st.lastApplied, 'db', o.now);
  try {
    mkdirSync(dir, { recursive: true });
    const size = statSync(file).size; const fs = statfsSync(dir); const free = Number(fs.bavail) * Number(fs.bsize);
    if (free < size * 1.1 + 16 * 1024 * 1024) throw new Error(`not enough free disk space in ${dir} (${Math.round(free / 1048576)} MB free, the database is ${Math.round(size / 1048576)} MB)`);
    snapshotSqlite(sqlite, dest);
  } catch (e) {
    throw premigrateFailed(e, st.pending);
  }
  prunePremigrate(dir, dest, o.keep ?? backupKeep());
  return { file: dest, pending: st.pending, ms: Date.now() - t0 };
}
