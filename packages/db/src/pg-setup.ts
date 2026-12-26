import type Database from 'better-sqlite3';
import pg from 'pg';
import { migrateToPg } from './pg-migrate';

/** How the API's connections are named in PostgreSQL, so an upgrade can see that one is still running. */
export const PG_APP_NAME = 'codela-api';

/**
 * First start on a new, empty PostgreSQL database: `make` builds a fresh SQLite database (every migration, the plans, the indexes) and it is
 * copied over with the same verified tool that moves real data. Two servers starting together take turns; the second finds it ready.
 */
export async function createPgIfEmpty(url: string, make: () => Database.Database | Promise<Database.Database>): Promise<boolean> {
  const c = new pg.Client({ connectionString: url }); await c.connect();
  try {
    await c.query("select pg_advisory_lock(hashtext('codela_setup'))"); // released when this connection ends
    if ((await c.query("select to_regclass('tenants') is not null as ok")).rows[0].ok) return false;
    const src = await make();
    try { const r = await migrateToPg(src, c); if (!r.ok) throw new Error('the new PostgreSQL database does not match; nothing was written'); } finally { src.close(); }
    return true;
  } finally { await c.end(); }
}
export async function pgIsEmpty(url: string): Promise<boolean> {
  const c = new pg.Client({ connectionString: url }); await c.connect();
  try { return !(await c.query("select to_regclass('tenants') is not null as ok")).rows[0].ok; } finally { await c.end(); }
}
