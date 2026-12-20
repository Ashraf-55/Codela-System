import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import * as schema from './schema.pg';
import type { Db } from './client';
import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash, randomBytes } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { txScope, PG } from './query';
import { migrationsPending } from './migration-backup';

/*
 * PostgreSQL (CODELA 2.0 stage 3). The API is written against the async primitives in query.ts, so the same code runs here:
 *  - int8 (count(*), sum of bigint) comes back as a JS number, as SQLite returns it (values stay far below 2^53);
 *  - the database handed out routes every query made inside withTransaction to that transaction's client (AsyncLocalStorage), so code
 *    that writes `db.…` inside a transaction body keeps running in the transaction, as it does on SQLite's single connection;
 *  - the type stays `Db` (the SQLite-typed drizzle API both dialects share for select/insert/update/delete/returning/onConflict).
 */
pg.types.setTypeParser(20, (v) => Number(v)); // int8
pg.types.setTypeParser(1700, (v) => Number(v)); // numeric (sum/avg over bigint)

export const PG_MIGRATIONS_FOLDER = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'migrations-pg');

export interface PgDbOptions { max?: number; migrate?: boolean }
export async function createPgDb(url: string, opts: PgDbOptions = {}): Promise<Db & { $client: pg.Pool }> {
  const pool = new pg.Pool({ connectionString: url, max: opts.max ?? Number(process.env.PG_POOL_MAX ?? 10) });
  const base = drizzle(pool, { schema });
  if (opts.migrate !== false) await migrate(base, { migrationsFolder: PG_MIGRATIONS_FOLDER });
  return route(base, pool);
}

/*
 * createDb() on PostgreSQL (DATABASE_URL=postgres://…). It stays synchronous for its callers: the pool waits for the database to be
 * ready (created, migrated, seeded) before its first query — every query is awaited since stage 2, so callers do not notice.
 *  - tests (VITEST): every createDb() is a fresh database copied from a migrated template (CREATE DATABASE … TEMPLATE), dropped by the
 *    global teardown (test/pg-global.ts);
 *  - the server: the database DATABASE_URL names, migrated.
 */
const setupScope = new AsyncLocalStorage<boolean>();
const fileSetups = new Map<string, Promise<void>>();
const READY = Symbol.for('codela.db.pg.ready');
type Gate = { ready: Promise<void> };
export function createPgDbSync(url: string, file = '', opts: { migrate?: boolean; backupDir?: string; backupKeep?: number } = {}): Db {
  const fresh = file === ':memory:'; // what tests ask for; a server (or a second instance) uses the database DATABASE_URL names
  // tests: a file stands for its own database, shared by every createDb() of that path (two instances on one file), in any process
  const perFile = !fresh && !!file && !!process.env.VITEST;
  const name = fresh ? `c20t_${process.pid}_${randomBytes(5).toString('hex')}` : perFile ? `c20t_f_${createHash('sha256').update(path.resolve(file)).digest('hex').slice(0, 20)}` : null;
  const target = name ? withDb(url, name) : url;
  const pool = new pg.Pool({ connectionString: target, max: Number(process.env.PG_POOL_MAX ?? (fresh ? 3 : 10)), idleTimeoutMillis: fresh ? 500 : 10_000, allowExitOnIdle: true });
  const base = drizzle(pool, { schema });
  const gate: Gate = { ready: Promise.resolve() };
  const prev = perFile ? fileSetups.get(name!) : undefined; // two createDb() of one file in this process set up one after the other
  gate.ready = setupScope.run(true, async () => {
    if (fresh) { await copyTemplate(url, name!); return; }
    await prev?.catch(() => {});
    if (perFile) await createPgDatabase(url, name!); // empty, as a new SQLite file is: the instance that migrates fills it
    if (opts.migrate === false) { await assertNoPendingMigrations(pool); return; } // only one instance migrates (MIGRATE_ON_START=0 on the others)
    if (!perFile) { // the server: a database that gets a NEW migration is copied first (plan M-3); if that fails nothing is applied
      const { backupBeforeMigratePg } = await import('./pg-dump');
      const pre = await backupBeforeMigratePg(url, { dir: opts.backupDir, keep: opts.backupKeep });
      if (pre) console.log(JSON.stringify({ time: new Date().toISOString(), level: 'info', msg: 'pre-migration backup written', file: pre.file, pending: pre.pending, ms: pre.ms }));
    }
    await migrate(base, { migrationsFolder: PG_MIGRATIONS_FOLDER });
  });
  if (perFile) fileSetups.set(name!, gate.ready);
  const query = pool.query.bind(pool) as (...a: unknown[]) => unknown; const connect = pool.connect.bind(pool) as (...a: unknown[]) => unknown;
  (pool as unknown as { query: unknown }).query = (...a: unknown[]) => (setupScope.getStore() ? query(...a) : gate.ready.then(() => query(...a)));
  (pool as unknown as { connect: unknown }).connect = (...a: unknown[]) => (setupScope.getStore() ? connect(...a) : gate.ready.then(() => connect(...a)));
  const db = route(base, pool) as Db; (db as unknown as Record<symbol, Gate>)[READY] = gate;
  gate.ready.catch(() => { /* the first query reports it */ });
  return db;
}
/** Runs setup work (the platform seed) before any other query of this database; the caller need not await it. */
export function beforeFirstQuery(db: Db, fn: () => Promise<void>): Promise<void> {
  const gate = (db as unknown as Record<symbol, Gate>)[READY]; if (!gate) return fn();
  gate.ready = gate.ready.then(() => setupScope.run(true, fn)); gate.ready.catch(() => { /* the first query reports it */ });
  return gate.ready;
}
/** A non-migrating instance refuses to start while the migrating one has not applied every migration (same rule as on SQLite). */
async function assertNoPendingMigrations(pool: pg.Pool) {
  const journal = (JSON.parse(readFileSync(path.join(PG_MIGRATIONS_FOLDER, 'meta', '_journal.json'), 'utf8')) as { entries: { when: number; tag: string }[] }).entries;
  const last = await pool.query('select max(created_at) as last from drizzle.__drizzle_migrations').then((r) => Number(r.rows[0]?.last ?? -Infinity), () => -Infinity);
  const pending = journal.filter((e) => e.when > last).map((e) => e.tag);
  if (pending.length) throw migrationsPending(pending);
}
/** PostgreSQL databases on the server `url` points at (tests, the equivalence check, restore): create (no error if it exists), drop. */
export async function createPgDatabase(url: string, name: string) {
  const admin = new pg.Client({ connectionString: url }); await admin.connect();
  try { await admin.query(`create database ${name}`); } catch (e) { if ((e as { code?: string }).code !== '42P04') throw e; } // 42P04: made already (another instance)
  finally { await admin.end(); }
}
export async function dropPgDatabase(url: string, name: string) {
  const admin = new pg.Client({ connectionString: url }); await admin.connect();
  try { await admin.query(`drop database if exists ${name} with (force)`); } finally { await admin.end(); }
}
export const withDb = (url: string, name: string) => { const u = new URL(url); u.pathname = `/${name}`; return u.toString(); };
/** The migrated template for test databases: one per set of migrations, built once (an advisory lock keeps parallel workers in step). */
export const templateName = () => { const h = createHash('sha256').update(readFileSync(path.join(PG_MIGRATIONS_FOLDER, 'meta', '_journal.json')));
  for (const f of readdirSync(PG_MIGRATIONS_FOLDER).filter((x) => x.endsWith('.sql')).sort()) h.update(readFileSync(path.join(PG_MIGRATIONS_FOLDER, f)));
  return `c20tpl_${h.digest('hex').slice(0, 12)}`; };
let template: Promise<string> | null = null;
async function ensureTemplate(url: string): Promise<string> {
  const tpl = templateName();
  const admin = new pg.Client({ connectionString: url }); await admin.connect();
  try {
    await admin.query('select pg_advisory_lock(424242)');
    const has = await admin.query('select 1 from pg_database where datname = $1', [tpl]);
    if (!has.rowCount) { // built under another name and renamed when complete: a run that stops half-way never leaves a broken template
      const building = `${tpl}_building`;
      await admin.query(`drop database if exists ${building} with (force)`); await admin.query(`create database ${building}`);
      const p = new pg.Pool({ connectionString: withDb(url, building), max: 1 });
      try { await migrate(drizzle(p, { schema }), { migrationsFolder: PG_MIGRATIONS_FOLDER }); } finally { await p.end(); }
      await admin.query(`alter database ${building} rename to ${tpl}`);
    }
  } finally { await admin.query('select pg_advisory_unlock(424242)').catch(() => {}); await admin.end(); }
  return tpl;
}
async function copyTemplate(url: string, name: string) {
  const tpl = await (template ??= ensureTemplate(url));
  const admin = new pg.Client({ connectionString: url }); await admin.connect();
  try {
    for (let i = 0; ; i++) {
      try { await admin.query(`create database ${name} template ${tpl}`); return; } catch (e) {
        if ((e as { code?: string }).code !== '55006' || i > 50) throw e; // the template is being copied by another worker
        await new Promise((r) => setTimeout(r, 20 + Math.random() * 40));
      }
    }
  } finally { await admin.end(); }
}

function route(base: ReturnType<typeof drizzle<typeof schema>>, pool: pg.Pool): Db & { $client: pg.Pool } {
  const routed = new Proxy(base, {
    get(target, prop, receiver) {
      if (prop === PG) return true;
      if (prop === '$base') return target;
      if (prop === '$client') return (target as unknown as { $client: pg.Pool }).$client; // the pool, also inside a transaction (nesting is detected by it)
      const s = txScope.getStore(); const on = s && s.client === pool && s.tx ? s.tx : target;
      const v = Reflect.get(on, prop, on === target ? receiver : on);
      return typeof v === 'function' && prop !== 'constructor' ? v.bind(on) : v;
    },
  });
  return routed as unknown as Db & { $client: pg.Pool };
}
/** Drops the databases tests made (test/pg-global.ts, at the end of the run). */
export async function dropTestDatabases(url: string) {
  const admin = new pg.Client({ connectionString: url }); await admin.connect();
  try { for (const r of (await admin.query("select datname from pg_database where datname like 'c20t\\_%'")).rows as { datname: string }[]) await admin.query(`drop database if exists ${r.datname} with (force)`); }
  finally { await admin.end(); }
}
