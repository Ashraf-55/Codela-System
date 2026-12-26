import { AsyncLocalStorage } from 'node:async_hooks';
import { sql, type SQL, type SQLWrapper } from 'drizzle-orm';
import type { Db } from './client';
import { pgOf, pgTransaction } from './pg-db';

/*
 * The data layer's async primitives (CODELA 2.0 stage 2, docs/CODELA_2_0/plans/H5_DATABASE_PLAN.md "Stage 2 design").
 * Every query the API runs goes through `await` — a drizzle query builder is itself awaitable — or through one of these helpers.
 * They are the ONLY place that knows the driver runs synchronously (better-sqlite3); the PostgreSQL driver replaces their bodies,
 * not their callers. Outside the data-layer files no code calls `.get()`, `.all()` or `.run()` (apps/api/test/architecture.test.ts).
 */

/** The first row of a query, or undefined (drizzle's `.get()`). */
export async function getOne<T>(q: { get(): T }): Promise<T> {
  return q.get();
}

/** Run a write and report how many rows it changed (drizzle's `.run().changes`). */
export async function runQuery(q: { run(): { changes: number } }): Promise<{ changes: number }> {
  return { changes: (await q.run()).changes };
}

/** Raw SQL: first row, every row, or a write. The SQL text itself is the caller's (SQLite dialect today; kept inside store-like modules). */
export async function rawGet<T = unknown>(db: Db, q: SQL): Promise<T> {
  const h = pgOf(db); if (h) return (await h.raw(q)).rows[0] as T;
  return db.get<T>(q);
}
export async function rawAll<T = unknown>(db: Db, q: SQL): Promise<T[]> {
  const h = pgOf(db); if (h) return (await h.raw(q)).rows as T[];
  return db.all<T>(q);
}
export async function rawRun(db: Db, q: SQL): Promise<{ changes: number }> {
  const h = pgOf(db); if (h) return { changes: (await h.raw(q)).rowCount ?? 0 };
  return { changes: db.run(q).changes };
}

/** SQL dialect: a top-level key of a JSON column (SQLite json_extract; PostgreSQL `->>` with a cast). The key is written as a literal
 *  (so an expression index can match it) and must therefore be a plain identifier. The records table's own JSON reads stay in store.ts. */
export function jsonKey(column: SQLWrapper, key: string): SQL {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) throw new Error(`bad JSON key ${key}`);
  return sql`json_extract(${column}, ${sql.raw(`'$.${key}'`)})`;
}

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
interface TxScope { client: object; depth: number }
const scope = new AsyncLocalStorage<TxScope>();
const queues = new WeakMap<object, Promise<void>>();

export async function withTransaction<T>(db: Db, fn: (tx: Db) => T | Promise<T>): Promise<T> {
  const h = pgOf(db); if (h) return pgTransaction(db, h.pool, fn);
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

/** Is this async call chain inside a withTransaction? Such code must not wait for another request (that one may be waiting for its turn). */
export const inTransaction = (db: Db): boolean => { const h = pgOf(db); return h ? !!h.tx.getStore() : scope.getStore()?.client === db.$client; };

/** A unique-key violation, on either database (the PostgreSQL error arrives wrapped, as the cause). */
export function isUniqueViolation(e: unknown): boolean {
  const x = e as { message?: string; cause?: { code?: string } } | undefined;
  return x?.cause?.code === '23505' || /UNIQUE/.test(String(x?.message));
}
