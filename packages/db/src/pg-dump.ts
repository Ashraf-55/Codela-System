import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import pg from 'pg';
import { PG_MIGRATIONS_FOLDER, createPgDatabase, dropPgDatabase, withDb } from './client.pg';
import { defaultBackupDir, premigrateFailed, premigrateTarget, prunePremigrate } from './migration-backup';

/*
 * PostgreSQL copies for the ONE backup path (apps/api/src/backup.ts) and the pre-migration copy: pg_dump in custom format, taken
 * from an exported snapshot so the dump, the row counts and the list of uploaded files describe the same moment. Credentials go to
 * pg_dump / pg_restore through PG* environment variables, never on the command line (where `ps` would show them).
 */
export interface PgCounts { tables: Record<string, number>; tenants: Record<string, Record<string, number>> }
export interface PgDumpResult extends PgCounts { files: { t: string; k: string }[]; lastMigration: string | null; migrationsApplied: number }

const pgEnv = (url: string): NodeJS.ProcessEnv => {
  const u = new URL(url);
  return { ...process.env, PGHOST: u.hostname, PGPORT: u.port || '5432', PGUSER: decodeURIComponent(u.username), PGPASSWORD: decodeURIComponent(u.password), PGDATABASE: decodeURIComponent(u.pathname.slice(1)),
    ...(u.searchParams.get('sslmode') ? { PGSSLMODE: u.searchParams.get('sslmode')! } : {}) };
};
const tool = (name: string) => process.env[`${name.toUpperCase().replace('-', '_')}_BIN`] ?? name; // PG_DUMP_BIN / PG_RESTORE_BIN: a version matching the server
function run(cmd: string, args: string[], env: NodeJS.ProcessEnv): Promise<string> {
  return new Promise((ok, fail) => {
    const p = spawn(cmd, args, { env, stdio: ['ignore', 'pipe', 'pipe'] }); let out = '', err = '';
    p.stdout.on('data', (d) => { out += String(d); }); p.stderr.on('data', (d) => { err += String(d); });
    p.on('error', (e) => fail(new Error(`${cmd}: ${e.message} (install the PostgreSQL client tools, or set ${cmd.toUpperCase().replace('-', '_')}_BIN)`)));
    p.on('exit', (code) => (code === 0 ? ok(out) : fail(new Error(`${cmd} exited ${code}: ${err.trim().slice(0, 500)}`))));
  });
}

type Q = { query: (q: string, v?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }> };
/** Row counts per table and per tenant (tables with a tenant_id column), as databaseCounts gives them for a SQLite file. */
export async function pgCounts(c: Q): Promise<PgCounts> {
  const names = (await c.query("select table_name as n from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE' order by table_name collate \"C\"")).rows.map((r) => String(r.n));
  const withTenant = new Set((await c.query("select table_name as n from information_schema.columns where table_schema = 'public' and column_name = 'tenant_id'")).rows.map((r) => String(r.n)));
  const tables: Record<string, number> = {}; const tenants: Record<string, Record<string, number>> = {};
  for (const t of names) {
    tables[t] = Number((await c.query(`select count(*) as c from "${t}"`)).rows[0].c);
    if (withTenant.has(t)) for (const r of (await c.query(`select tenant_id as t, count(*) as c from "${t}" where tenant_id is not null group by tenant_id order by tenant_id collate "C"`)).rows) (tenants[String(r.t)] ??= {})[t] = Number(r.c);
  }
  return { tables, tenants };
}
/** Applied and pending PostgreSQL migrations (the drizzle journal against drizzle.__drizzle_migrations). */
export async function pgMigrationInfo(c: Q) {
  const journal = (JSON.parse(readFileSync(path.join(PG_MIGRATIONS_FOLDER, 'meta', '_journal.json'), 'utf8')) as { entries: { when: number; tag: string }[] }).entries;
  const r = await c.query('select count(*) as n, max(created_at) as last from drizzle.__drizzle_migrations').then((x) => x.rows[0], () => ({ n: 0, last: null }));
  const last = r.last == null ? -Infinity : Number(r.last);
  return { migrationsApplied: Number(r.n), lastMigration: journal.filter((e) => e.when <= last).at(-1)?.tag ?? null, pending: journal.filter((e) => e.when > last).map((e) => e.tag) };
}
const migrationInfo = async (c: Q) => { const { migrationsApplied, lastMigration } = await pgMigrationInfo(c); return { migrationsApplied, lastMigration }; };

/** PostgreSQL side of plan M-3: before new migrations are applied to a database that has some, a pg_dump copy goes to BACKUP_DIR. */
export async function backupBeforeMigratePg(url: string, o: { dir?: string; keep?: number; now?: Date } = {}): Promise<{ file: string; pending: string[]; ms: number } | null> {
  const c = new pg.Client({ connectionString: url }); await c.connect();
  let st; try { st = await pgMigrationInfo(c); } finally { await c.end(); }
  if (st.migrationsApplied === 0 || st.pending.length === 0) return null; // a new database has nothing to lose; an up-to-date one has nothing to apply
  const dir = o.dir ?? defaultBackupDir(); const t0 = Date.now(); const dest = premigrateTarget(dir, st.lastMigration, 'pgdump', o.now);
  try { await dumpPg(url, dest); } catch (e) { throw premigrateFailed(e, st.pending); }
  prunePremigrate(dir, dest, o.keep); return { file: dest, pending: st.pending, ms: Date.now() - t0 };
}

/** pg_dump -Fc of the database `url` names into `dest` (must not exist), with counts and the uploaded-file list of the same snapshot. */
export async function dumpPg(url: string, dest: string): Promise<PgDumpResult> {
  if (existsSync(dest)) throw new Error(`backup target exists: ${dest}`);
  mkdirSync(path.dirname(dest), { recursive: true });
  const c = new pg.Client({ connectionString: url }); await c.connect();
  try {
    await c.query('begin isolation level repeatable read read only');
    const snap = String((await c.query('select pg_export_snapshot() as s')).rows[0].s);
    const counts = await pgCounts(c); const mig = await migrationInfo(c);
    const files = (await c.query('select tenant_id as t, storage_key as k from files order by tenant_id collate "C", storage_key collate "C"')).rows.map((r) => ({ t: String(r.t), k: String(r.k) }));
    await run(tool('pg_dump'), ['--format=custom', '--no-owner', '--no-acl', `--snapshot=${snap}`, `--file=${dest}`], pgEnv(url));
    await c.query('commit');
    await run(tool('pg_restore'), ['--list', dest], process.env); // the archive reads back
    return { ...counts, ...mig, files };
  } finally { await c.end(); }
}

export const isPgUrl = (s: string) => /^postgres(ql)?:\/\//.test(s);
/** Restores a dump into a NEW database (the url's database must not exist yet); it is dropped again if anything fails. Returns its counts. */
export async function restorePg(dump: string, targetUrl: string): Promise<PgCounts> {
  const u = new URL(targetUrl); const name = decodeURIComponent(u.pathname.slice(1));
  if (!/^[a-z_][a-z0-9_]*$/.test(name)) throw new Error(`restore target database name must be lower-case letters, digits and _: ${name}`);
  const server = withDb(targetUrl, 'postgres');
  const admin = new pg.Client({ connectionString: server }); await admin.connect();
  try { if ((await admin.query('select 1 from pg_database where datname = $1', [name])).rowCount) throw new Error(`Restore target exists, refusing to overwrite: database ${name}`); } finally { await admin.end(); }
  await createPgDatabase(server, name);
  try {
    await run(tool('pg_restore'), ['--no-owner', '--no-acl', '--exit-on-error', '--single-transaction', `--dbname=${name}`, dump], pgEnv(targetUrl));
    const c = new pg.Client({ connectionString: targetUrl }); await c.connect();
    try { return await pgCounts(c); } finally { await c.end(); }
  } catch (e) { await dropPgDatabase(server, name).catch(() => {}); throw e; }
}
/** Drops a database restored by restorePg (e.g. after its counts did not match). */
export async function dropRestoredPg(targetUrl: string) { await dropPgDatabase(withDb(targetUrl, 'postgres'), decodeURIComponent(new URL(targetUrl).pathname.slice(1))); }
