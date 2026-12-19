import { AsyncLocalStorage } from 'node:async_hooks';
import { sql, type SQL, type SQLWrapper } from 'drizzle-orm';
import type { Db } from './client';

/*
 * The data layer's async primitives (CODELA 2.0 stage 2, docs/CODELA_2_0/plans/H5_DATABASE_PLAN.md "Stage 2 design").
 * Every query the API runs goes through `await` — a drizzle query builder is itself awaitable — or through one of these helpers.
 * They are the ONLY place that knows the driver runs synchronously (better-sqlite3); the PostgreSQL driver replaces their bodies,
 * not their callers. Outside the data-layer files no code calls `.get()`, `.all()` or `.run()` (apps/api/test/architecture.test.ts).
 */

/** Marks a PostgreSQL database (client.pg.ts). SQLite query builders have `.get()` / `.run()`; PostgreSQL ones are only awaitable. */
export const PG = Symbol.for('codela.db.pg');
/** True for a PostgreSQL database (data-layer files branch on it; everything else uses the primitives). */
export const isPg = (db: unknown) => !!(db as Record<symbol, unknown>)[PG];

/** The first row of a query, or undefined (drizzle's `.get()`). */
export async function getOne<T>(q: { get(): T }): Promise<T> {
  if (typeof (q as { get?: unknown }).get === 'function') return q.get();
  return ((await (q as unknown as PromiseLike<T[]>)) as T[])[0];
}

/** Run a write and report how many rows it changed (drizzle's `.run().changes`; PostgreSQL's rowCount). */
export async function runQuery(q: { run(): { changes: number } }): Promise<{ changes: number }> {
  if (typeof (q as { run?: unknown }).run === 'function') return { changes: q.run().changes };
  return { changes: ((await (q as unknown as PromiseLike<{ rowCount: number | null }>)) as { rowCount: number | null }).rowCount ?? 0 };
}

/** Raw SQL: first row, every row, or a write. The SQL text itself is the caller's (SQLite dialect today; kept inside store-like modules). */
type PgExec = { execute(q: SQL): Promise<{ rows: unknown[]; rowCount: number | null }> };
export async function rawGet<T = unknown>(db: Db, q: SQL): Promise<T> {
  if (isPg(db)) return (await (db as unknown as PgExec).execute(q)).rows[0] as T;
  return db.get<T>(q);
}
export async function rawAll<T = unknown>(db: Db, q: SQL): Promise<T[]> {
  if (isPg(db)) return (await (db as unknown as PgExec).execute(q)).rows as T[];
  return db.all<T>(q);
}
export async function rawRun(db: Db, q: SQL): Promise<{ changes: number }> {
  if (isPg(db)) return { changes: (await (db as unknown as PgExec).execute(q)).rowCount ?? 0 };
  return { changes: db.run(q).changes };
}

/** SQL dialect: a top-level key of a JSON column (SQLite json_extract; PostgreSQL `->>` with a cast). The key is written as a literal
 *  (so an expression index can match it) and must therefore be a plain identifier. The records table's own JSON reads stay in store.ts. */
export function jsonKey(column: SQLWrapper, key: string, dialect: 'sqlite' | 'pg' = DIALECT): SQL {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) throw new Error(`bad JSON key ${key}`);
  if (dialect === 'pg') return sql`(${column} ->> ${sql.raw(`'${key}'`)})`;
  return sql`json_extract(${column}, ${sql.raw(`'$.${key}'`)})`;
}
/** SQL for "now" as the ISO-8601 UTC text the schema's created_at default writes (milliseconds, Z). */
export function nowIso(dialect: 'sqlite' | 'pg' = DIALECT): SQL {
  return dialect === 'pg' ? sql.raw(`(to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))`) : sql.raw(`(strftime('%Y-%m-%dT%H:%M:%fZ','now'))`);
}
/** Which SQL the process speaks: PostgreSQL when DATABASE_URL is a postgres:// URL, otherwise SQLite (DATABASE_FILE). Read once, at start. */
export const DIALECT: 'sqlite' | 'pg' = /^postgres(ql)?:/.test(process.env.DATABASE_URL ?? '') ? 'pg' : 'sqlite';

/*
 * Transactions. better-sqlite3's own transactions are synchronous and cannot span an `await`, so on SQLite a transaction is
 * BEGIN IMMEDIATE … COMMIT on the one connection, opened by the first withTransaction in an async call chain:
 *  - top-level transactions take turns (a queue per connection), so two requests can never interleave inside one;
 *  - a withTransaction inside another one (same async call chain, tracked with AsyncLocalStorage) is a SAVEPOINT, as before;
 *  - an error rolls back (the savepoint, or the whole transaction) and is re-thrown.
 * The body must only await database work: awaiting the network or a timer would let other requests' queries run inside the open
 * transaction. That is checked (a setImmediate that must not fire before COMMIT): it throws under tests and is logged otherwise.
 * `tx` is the same connection on SQLite; on PostgreSQL it is the transaction's own client, so bodies should use `tx`.
 */
interface TxScope { client: object; depth: number; tx?: unknown }
const scope = new AsyncLocalStorage<TxScope>();
/** The open transaction of this async call chain (client.pg.ts routes `db.…` to it). */
export const txScope = scope;
const queues = new WeakMap<object, Promise<void>>();

export async function withTransaction<T>(db: Db, fn: (tx: Db) => T | Promise<T>): Promise<T> {
  if (isPg(db)) return pgTransaction(db, fn);
  const client = db.$client;
  const cur = scope.getStore();
  if (cur && cur.client === client) {
    const sp = `sp${cur.depth}`;
    client.exec(`savepoint ${sp}`);
    try {
      const out = await scope.run({ client, depth: cur.depth + 1 }, () => fn(db));
      client.exec(`release savepoint ${sp}`);
      return out;
    } catch (e) {
      client.exec(`rollback to savepoint ${sp}`); client.exec(`release savepoint ${sp}`);
      throw e;
    }
  }
  const before = queues.get(client) ?? Promise.resolve();
  let done!: () => void; const mine = new Promise<void>((r) => { done = r; });
  queues.set(client, before.then(() => mine));
  await before;
  let yielded = false; const probe = setImmediate(() => { yielded = true; });
  try {
    client.exec('begin immediate');
    try {
      const out = await scope.run({ client, depth: 1 }, () => fn(db));
      if (yielded) {
        const msg = 'A transaction body awaited non-database work; other requests could have written inside it';
        if (process.env.VITEST) throw new Error(msg);
        console.error(JSON.stringify({ level: 'warn', msg }));
      }
      client.exec('commit');
      return out;
    } catch (e) {
      if (client.inTransaction) client.exec('rollback');
      throw e;
    }
  } finally {
    clearImmediate(probe); done();
  }
}

/*
 * PostgreSQL: SERIALIZABLE, the isolation that matches SQLite's one-writer-at-a-time (a read-then-write such as the next record code or
 * a stock balance cannot interleave with another request's), retried on a serialization failure or deadlock. Re-running the body is
 * safe because a body only does database work (stage 2; checked by the probe above on SQLite under every test). A nested call is a
 * savepoint of the open transaction.
 */
type PgTx = { transaction<R>(f: (tx: unknown) => Promise<R>, cfg?: { isolationLevel: string }): Promise<R> };
const RETRYABLE = new Set(['40001', '40P01']);
async function pgTransaction<T>(db: Db, fn: (tx: Db) => T | Promise<T>): Promise<T> {
  const pool = db.$client as unknown as object; const cur = scope.getStore();
  if (cur && cur.client === pool && cur.tx) {
    return (cur.tx as PgTx).transaction(async (sp) => scope.run({ client: pool, depth: cur.depth + 1, tx: sp }, async () => fn(db)));
  }
  const base = (db as unknown as { $base: PgTx }).$base;
  for (let attempt = 1; ; attempt++) {
    try {
      return await base.transaction(async (tx) => scope.run({ client: pool, depth: 1, tx }, async () => fn(db)), { isolationLevel: 'serializable' });
    } catch (e) {
      const code = (e as { code?: string; cause?: { code?: string } }).code ?? (e as { cause?: { code?: string } }).cause?.code;
      if (!code || !RETRYABLE.has(code) || attempt >= 8) throw e;
      await new Promise((r) => setTimeout(r, Math.floor(Math.random() * 10 * attempt)));
    }
  }
}
