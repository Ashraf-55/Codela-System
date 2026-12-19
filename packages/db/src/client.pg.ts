import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import * as schema from './schema.pg';
import type { Db } from './client';
import { txScope, PG } from './query';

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
