/** H-5 stage 2: the same drizzle schema and queries, answered by PostgreSQL. Production runs on it (DATABASE_URL); SQLite is for development, tests and small installs. */
import { AsyncLocalStorage } from 'node:async_hooks';
import type { SQL } from 'drizzle-orm';
import { SQLiteSyncDialect } from 'drizzle-orm/sqlite-core';
import { drizzle } from 'drizzle-orm/sqlite-proxy';
import pg from 'pg';
import type { Db } from './client';
import { MigrationsPendingError, readJournal } from './migration-backup';
import { toPg } from './pg-dialect';
import { PG_APP_NAME } from './pg-setup';
import * as schema from './schema';

/** SQLite functions the queries use. Booleans read back as 1/0, as SQLite's json_extract does. */
export const PG_FUNCTIONS = `
create or replace function strftime(f text, t text) returns text language sql stable as
  $$ select to_char(case when t = 'now' then now() else t::timestamptz end at time zone 'utc', replace(replace(replace(replace(replace(replace(replace(replace(f, 'T', '"T"'), 'Z', '"Z"'), '%Y', 'YYYY'), '%m', 'MM'), '%d', 'DD'), '%H', 'HH24'), '%M', 'MI'), '%f', 'SS.MS')) $$;
create or replace function json_set(d jsonb, p text, v jsonb) returns jsonb language sql immutable as $$ select jsonb_set(d, string_to_array(substr(p, 3), '.'), v) $$;
create or replace function json_set(d jsonb, p text, v integer) returns jsonb language sql immutable as $$ select jsonb_set(d, string_to_array(substr(p, 3), '.'), to_jsonb(v)) $$;
create or replace function json_set(d jsonb, p text, v text) returns jsonb language sql immutable as $$ select jsonb_set(d, string_to_array(substr(p, 3), '.'), to_jsonb(v)) $$;
create or replace function json_set(d jsonb, p text, v jsonb, p2 text, v2 jsonb) returns jsonb language sql immutable as $$ select json_set(json_set(d, p, v), p2, v2) $$;
create or replace function json_set(d jsonb, p text, v json) returns jsonb language sql immutable as $$ select jsonb_set(d, string_to_array(substr(p, 3), '.'), v::jsonb) $$;
create or replace function json_set(d jsonb, p text, v json, p2 text, v2 json) returns jsonb language sql immutable as $$ select json_set(json_set(d, p, v), p2, v2) $$;
create or replace function json_txt(d jsonb, p text) returns text language sql immutable as
  $$ select case d #>> string_to_array(substr(p, 3), '.') when 'true' then '1' when 'false' then '0' else d #>> string_to_array(substr(p, 3), '.') end $$;
create or replace function json_num(d jsonb, p text) returns numeric language sql immutable as
  $$ select case when json_txt(d, p) ~ '^-?[0-9]+(\\.[0-9]+)?([eE][-+]?[0-9]+)?$' then json_txt(d, p)::numeric end $$;
create or replace function jsonb_each_value(d text) returns table(value jsonb) language sql immutable as
  $$ select e from jsonb_array_elements(case when d is null then '[]'::jsonb else d::jsonb end) e $$;
create or replace function fts_like(q text, i int) returns text language sql immutable as
  $$ select '%' || replace(replace(replace(replace((array(select m[1] from regexp_matches(q, '"((?:[^"]|"")*)"', 'g') m))[i], '""', '"'), '\\', '\\\\'), '%', '\\%'), '_', '\\_') || '%' $$;
create or replace function rollups_invalidate() returns trigger language plpgsql as
  $$ begin delete from rollups where tenant_id = coalesce(new.tenant_id, old.tenant_id) and entity_type = coalesce(new.entity_type, old.entity_type); return null; end $$;
`;

/** The SQLite-only objects of migration 0021: the search table (here a view over search_index) and the rollup triggers. */
export const PG_OBJECTS = [
  'create unique index search_index_rowid on search_index (rowid)', // search joins on rowid
  'create view search_fts as select rowid, tenant_id, entity_type, keywords as fts_keywords from search_index',
  'create trigger rollups_invalidate after insert or update or delete on records for each row execute function rollups_invalidate()',
];

const types = { getTypeParser: (oid: number, format?: 'text' | 'binary') =>
  oid === 20 || oid === 1700 ? Number // bigint, numeric: SQLite returns plain numbers
    : oid === 3802 || oid === 114 ? (v: string) => v // drizzle parses JSON columns itself
      : pg.types.getTypeParser(oid, format) };

/** One statement group at a time on a transaction's connection: parallel writes must not interleave their savepoints. */
const queues = new WeakMap<pg.PoolClient, Promise<unknown>>();
function inTurn<T>(client: pg.PoolClient, job: () => Promise<T>): Promise<T> {
  const next = (queues.get(client) ?? Promise.resolve()).then(job);
  queues.set(client, next.catch(() => undefined));
  return next;
}

/** Every pool uses this: statements already sent do not wait for each other's answers (a write travels with its savepoint in one trip). */
export const PG_POOL = { pipeline: true };

/**
 * `records` carries one partial index per searchable field (hundreds), and planning any query on it looks at all of them (about 2 ms).
 * A lookup or change by id is always the same plan, so it is prepared once per connection. Other queries keep a plan for their own values.
 */
const byId = new Map<string, string>();
export function preparedName(text: string): string | undefined {
  const known = byId.get(text); if (known) return known;
  if (byId.size >= 100 || !/^\s*(select|update)\b/i.test(text) || !/\bwhere \(?"records"\."id" = \$\d+( and "records"\."tenant_id" = \$\d+)?\)?(\s+(limit|returning)\b[^()]*)?\s*$/i.test(text) || !/^\s*(select [^()]* from|update) "records"/i.test(text)) return undefined;
  const name = `rec_${byId.size}`; byId.set(text, name); return name;
}

export function createPgDb(pool: pg.Pool, ready: Promise<unknown> = Promise.resolve()): Db {
  const tx = new AsyncLocalStorage<pg.PoolClient>();
  const send = async (text: string, params: unknown[], array: boolean) => {
    await ready;
    const sqlText = toPg(text, params); const name = preparedName(sqlText);
    const run = (on: pg.Pool | pg.PoolClient) => on.query({ text: sqlText, values: params, types, ...(name ? { name } : {}), ...(array ? { rowMode: 'array' } : {}) } as pg.QueryConfig);
    const client = tx.getStore();
    if (!client) return run(pool);
    if (!/^\s*(insert|update|delete)\b/i.test(text)) return inTurn(client, () => run(client));
    // PostgreSQL aborts the whole transaction on an error the code catches (a duplicate key); SQLite does not
    return inTurn(client, async () => {
      const [, r, released] = await Promise.allSettled([client.query('savepoint w'), run(client), client.query('release savepoint w')]);
      if (released.status === 'rejected') await client.query('rollback to savepoint w');
      if (r.status === 'rejected') throw r.reason;
      return r.value;
    });
  };
  const db = drizzle(async (text, params, method) => {
    const r = await send(text, params, true);
    if (method === 'run') return { rows: [], changes: r.rowCount ?? 0 };
    return { rows: method === 'get' ? (r.rows[0] as unknown[]) : (r.rows as unknown[]) };
  }, { schema });
  const dialect = new SQLiteSyncDialect();
  const raw = async (q: SQL) => { const x = dialect.sqlToQuery(q); return send(x.sql, x.params, false); };
  return Object.assign(db, { $pg: { raw, tx, pool, ready } }) as unknown as Db;
}
/**
 * Whose data the current request works on. A transaction inside a scope takes turns only with that business's writers (and with
 * unscoped ones: public, platform and job writes, which still exclude everybody). Losing the scope therefore only means slower, never unsafe.
 */
const writerScope = new AsyncLocalStorage<string>();
export const inWriterScope = <T>(tenantId: string, fn: () => T): T => writerScope.run(tenantId, fn);

export interface PgHandle { raw(q: SQL): Promise<pg.QueryResult>; tx: AsyncLocalStorage<pg.PoolClient>; pool: pg.Pool; ready: Promise<unknown> }
export const pgOf = (db: Db): PgHandle | undefined => (db as unknown as { $pg?: PgHandle }).$pg;

/** A transaction on its own pooled connection; nested calls are savepoints. Writers of one business take turns, as SQLite's writers do. */
export async function pgTransaction<T>(db: Db, pool: pg.Pool, fn: (tx: Db) => T | Promise<T>): Promise<T> {
  const h = pgOf(db)!; const cur = h.tx.getStore();
  await h.ready; // the writers' lock below is per schema, so the schema must exist first
  const client = cur ?? await pool.connect();
  const [open, ok, undo] = cur ? ['savepoint s', 'release savepoint s', 'rollback to savepoint s'] : ['begin', 'commit', 'rollback'];
  try {
    try {
      if (cur) await client.query(open);
      else {
        const tenant = writerScope.getStore();
        // one statement: the schema-wide lock (shared inside a scope, exclusive outside), then the business's own lock
        await Promise.all([client.query(open), tenant
          ? client.query('select pg_advisory_xact_lock_shared(hashtext(current_schema()), 0), pg_advisory_xact_lock(hashtext(current_schema()), hashtext($1))', [tenant])
          : client.query('select pg_advisory_xact_lock(hashtext(current_schema()), 0)')]);
      }
      const out = await h.tx.run(client, async () => await fn(db)); await queues.get(client); await client.query(ok); return out;
    } catch (e) { await queues.get(client); await client.query(undo); throw e; } // also when the lock was not granted in time: the connection goes back clean
  } finally { if (!cur) client.release(); }
}

/** Open a PostgreSQL database that `db:to-pg` already filled. It never creates or upgrades a schema (pg-setup.ts and pg-export.ts do). */
export async function openPgDb(url: string): Promise<Db> {
  // connections are kept for half an hour of quiet (the default, 10 seconds, meant a cold connection for most visitors);
  // one bad plan must not hold a connection (and the writers' lock) for minutes
  const pool = new pg.Pool({ ...PG_POOL, application_name: PG_APP_NAME, connectionString: url, statement_timeout: 30_000, idle_in_transaction_session_timeout: 60_000, idleTimeoutMillis: 30 * 60_000, max: Number(process.env.PG_POOL_MAX) || 10 });
  pool.on('error', (e) => console.error('PostgreSQL connection lost:', e.message)); // an idle drop must not crash the API
  const r = await pool.query("select to_regclass('tenants') is not null as ok");
  if (!r.rows[0].ok) { await pool.end(); throw new Error('The PostgreSQL database is empty: copy the data first (npm run db:to-pg)'); }
  // newer code on an older schema would fail at random: refuse to start instead
  const meta = await pool.query("select value from codela_meta where key = 'migrations'");
  const applied = Math.max(0, ...(JSON.parse(meta.rows[0]?.value ?? '[]') as { created_at: number }[]).map((m) => Number(m.created_at)));
  if (readJournal().some((e) => e.when > applied)) { await pool.end(); throw new MigrationsPendingError('PostgreSQL schema is behind this version: stop every API instance and run `npm run db:pg -- upgrade <new-file.db>` (docs/PRODUCTION.md 7)'); }
  // the first statement on a new connection loads what PostgreSQL knows about `records` (hundreds of indexes): done here, not while a user waits
  await Promise.all(Array.from({ length: pool.options.max }, () => pool.query('insert into records select * from records where false'))); // reads and adds nothing
  return createPgDb(pool);
}
